import {tr, type UiLang} from '../i18n';
import {useEffect, useState} from 'react';
import type {DesignRevision, ReviewRequest} from '../../../../software-design/src/reviews.ts';
import type {DesignGeneration} from '../../../../software-design/src/generator.ts';
import type {DesignPmInput} from '../../../../software-design/src/pm-input.ts';
import {orchApi} from '../api/client';
import {DesignHandoffPanel} from './DesignHandoffPanel';

export function DesignReviewPanel({lang, baselineId, generation, onReturnToHama, modelSettings, onOpenWorkflow}: {lang: UiLang; baselineId: string; generation: DesignGeneration | null; onReturnToHama: (revision: DesignRevision) => void; modelSettings: {providerId: string; model: string; feedback: string}; onOpenWorkflow: (id: string) => void}) {
  const states = {draft: tr(lang, "草案", "Draft"), in_review: tr(lang, "评审中", "In review"), changes_requested: tr(lang, "已退回", "Changes requested"), confirmed: tr(lang, "已确认（正文冻结）", "Confirmed (content frozen)")};
  const [heads, setHeads] = useState<DesignRevision[]>([]);
  const [versions, setVersions] = useState<DesignRevision[]>([]);
  const [current, setCurrent] = useState<DesignRevision | null>(null);
  const [pmInput, setPmInput] = useState<DesignPmInput | null>(null);
  const [actor, setActor] = useState('');
  const [reason, setReason] = useState('');
  const [scope, setScope] = useState<ReviewRequest['scope']>('technical');
  const [findings, setFindings] = useState('[]');
  const [body, setBody] = useState('');
  const [resolutions, setResolutions] = useState('[]');
  const [sourceCommit, setSourceCommit] = useState('');
  const [previousDesign, setPreviousDesign] = useState('');
  const [previousCandidates, setPreviousCandidates] = useState<DesignRevision[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const select = async (id: string, revision?: number) => {
    setPmInput(null);
    const rows = await orchApi.designRevisions(id); setVersions(rows);
    const selected = revision ? rows.find(r => r.revision === revision) : rows.at(-1);
    setCurrent(selected ?? null); setBody(JSON.stringify(selected?.body, null, 2));
    setFindings('[]'); setScope('technical');
    setSourceCommit(selected?.input.workspace.sourceCommit ?? '');
    setResolutions(JSON.stringify(selected?.decisions.flatMap(d => d.findings.filter(f => f.severity === 'blocking' && !f.resolution)
      .map(f => ({decisionId: d.decisionId, target: f.target, resolution: ''}))) ?? [], null, 2));
  };
  const refresh = async () => setHeads(await orchApi.designHeads(baselineId));
  useEffect(() => {
    let active = true;
    void orchApi.designHeads(baselineId).then(rows => {if (active) setHeads(rows);}).catch(e => {if (active) setError((e as Error).message);});
    return () => {active = false;};
  }, [baselineId, generation?.generationId]);
  useEffect(() => {
    let active = true;
    if (generation?.status === 'ready') void orchApi.designHeads().then(rows => {
      if (active) setPreviousCandidates(rows.filter(r => r.input.baselineRef.projectId === generation.input.baselineRef.projectId &&
        r.input.workspace.workspaceId === generation.input.workspace.workspaceId && r.input.baselineRef.revision < generation.input.baselineRef.revision &&
        ['changes_requested', 'confirmed'].includes(r.state)));
    }).catch(e => {if (active) setError((e as Error).message);});
    else setPreviousCandidates([]);
    return () => {active = false;};
  }, [generation?.generationId]);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try {await fn(); await refresh();}
    catch (e) {const error = e as Error & {details?: unknown}; setError(`${error.message}${error.details ? `\n${JSON.stringify(error.details, null, 2)}` : ''}`);}
    finally {setBusy(false);}
  };
  const review = (action: ReviewRequest['action']) => void act(async () => {
    if (!current) return;
    const updated = await orchApi.reviewDesignRevision(current.designId, current.revision,
      {expectedHash: current.contentSha256, actor, action, scope, findings: JSON.parse(findings)});
    await select(updated.designId, updated.revision);
  });
  return <section className="hama-stack">
    <h3>{tr(lang, "设计修订与评审", "Design revisions and review")}</h3>
    <label>{tr(lang, "操作人", "Operator")}<input value={actor} maxLength={120} onChange={e => setActor(e.target.value)} disabled={busy} /></label>
    <label>{tr(lang, "修订原因 / 处理说明", "Revision reason / resolution notes")}<textarea value={reason} maxLength={6000} onChange={e => setReason(e.target.value)} disabled={busy} /></label>
    <label>{tr(lang, "新基线的来源设计（可选 JSON）", "Source design for the new baseline (optional JSON)")}<textarea rows={2} value={previousDesign} onChange={e => setPreviousDesign(e.target.value)}
      placeholder={'{"designId":"design-…","revision":1,"contentSha256":"…"}'} disabled={busy} /></label>
    {previousCandidates.length > 0 && <label>{tr(lang, "选择新基线对应的旧设计", "Select the previous design for this baseline")}<select disabled={busy} defaultValue="" onChange={e => {
      const old = previousCandidates.find(r => r.designId === e.target.value);
      setPreviousDesign(old ? JSON.stringify({designId: old.designId, revision: old.revision, contentSha256: old.contentSha256}) : '');
    }}><option value="">{tr(lang, "选择来源以保存需求与验收标准版本对比", "Select a source to compare requirement / AC versions")}</option>{previousCandidates.map(r => <option value={r.designId} key={r.designId}>
      {r.body.title} {tr(lang, " · 基线 v", " · Baseline v")}{r.input.baselineRef.revision} {tr(lang, " · 修订 ", " · Revision ")}{r.revision} · {r.designId}</option>)}</select></label>}
    {generation?.status === 'ready' && <button className="btn" disabled={busy || !actor.trim() || !reason.trim() || heads.some(h => h.designId === generation.designId)} onClick={() => void act(async () => {
      const saved = await orchApi.createDesignRevision(generation.designId, {generationId: generation.generationId, actor, reason,
        ...(previousDesign.trim() ? {previousDesign: JSON.parse(previousDesign)} : {})});
      await select(saved.designId, saved.revision);
    })}>{tr(lang, "将本次生成保存为评审修订", "Save generation as a review revision")}</button>}
    <div className="hama-actions">
      <label>{tr(lang, "已保存的设计", "Saved designs")}<select disabled={busy} value={current?.designId ?? ''} onChange={e => {
        const id = e.target.value; if (id) void act(() => select(id)); else {setCurrent(null); setVersions([]);}
      }}><option value="">{tr(lang, "选择设计（服务重启后可继续）", "Select a design (resumable after restart)")}</option>{heads.map(h => <option key={h.designId} value={h.designId}>
        {h.body.title} · {h.input.workspace.name} · {h.designId} · v{h.revision} {states[h.state]}</option>)}</select></label>
      <button className="btn" disabled={busy} onClick={() => void act(async () => {await refresh(); if (current) await select(current.designId);})}>{tr(lang, "刷新当前版本", "Refresh current version")}</button>
    </div>
    {error && <pre role="alert">{error}</pre>}
    {current && <>
      <label>{tr(lang, "历史修订", "Revision history")}<select disabled={busy} value={current.revision} onChange={e => void act(() => select(current.designId, Number(e.target.value)))}>
        {versions.map(r => <option key={r.revision} value={r.revision}>v{r.revision} · {states[r.state]}</option>)}
      </select></label>
      <p>{states[current.state]} · {current.designId} / v{current.revision} · {current.contentSha256}</p>
      <p>{tr(lang, "基线 ", "Baseline ")}{current.input.baselineRef.id} · v{current.input.baselineRef.revision} · {current.input.baselineRef.sha256}</p>
      <p>{tr(lang, "工作区 ", "Workspace ")}{current.input.workspace.name} {tr(lang, " · 提交 ", " · Commit ")}{current.input.workspace.sourceCommit ?? tr(lang, "尚无提交（概念设计）", "No commit yet (conceptual design)")}</p>
      <details className="hama-details"><summary>{tr(lang, "需求到模块与验收标准追踪", "Requirement to module / AC traceability")}</summary><pre>{JSON.stringify(current.body.trace, null, 2)}</pre></details>
      {!!current.body.designChecks?.length && <details className="hama-details"><summary>{tr(lang, "设计补充检查（非上游验收标准）", "Additional design checks (not upstream AC)")}</summary><pre>{JSON.stringify(current.body.designChecks, null, 2)}</pre></details>}
      <details className="hama-details"><summary>{tr(lang, "未决项与校验", "Open items and validation")}</summary><pre>{JSON.stringify({unresolved: current.body.unresolved, diagnostics: current.diagnostics}, null, 2)}</pre></details>
      <details className="hama-details"><summary>{tr(lang, "与父修订的差异 / 新基线对比", "Parent revision diff / new baseline comparison")}</summary><pre>{JSON.stringify({diff: current.diff, metadata: current.metadata}, null, 2)}</pre></details>
      <details className="hama-details"><summary>{tr(lang, "此修订的决定记录", "Decisions for this revision")}</summary><pre>{JSON.stringify(current.decisions, null, 2)}</pre></details>
      <details className="hama-details"><summary>{tr(lang, "此修订评审稿", "Review draft for this revision")}</summary><pre>{current.reviewMarkdown}</pre></details>
      {current.state === 'confirmed' && <>
        <DesignHandoffPanel lang={lang} key={`${current.designId}-${current.revision}-${current.contentSha256}`} snapshot={current} onOpenWorkflow={onOpenWorkflow} />
        <button className="btn" disabled={busy} onClick={() => void act(async () => setPmInput(await orchApi.designPmInput(current.designId, current.revision, current.contentSha256)))}>{tr(lang, "查看项目管理结构化输入", "View structured PM input")}</button>
        {pmInput && <>
          <p>{tr(lang, "来源：", "Source: ")}{pmInput.designRef.designId} / v{pmInput.designRef.revision} · {pmInput.designRef.contentSha256}</p>
          <details className="hama-details"><summary>{tr(lang, "原始需求、验收标准与项目管理字段", "Original requirements / AC and PM fields")}</summary><pre>{JSON.stringify(pmInput.goalSpec, null, 2)}</pre></details>
          <details className="hama-details"><summary>{tr(lang, "设计补充检查及模块依赖", "Additional design checks and module dependencies")}</summary><pre>{JSON.stringify({designChecks: pmInput.designChecks, moduleDependencies: pmInput.moduleDependencies}, null, 2)}</pre></details>
          <button className="btn" onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(pmInput, null, 2)], {type: 'application/json'}));
            const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${pmInput.designRef.designId}-v${pmInput.designRef.revision}-pm-input.json`; anchor.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>{tr(lang, "导出项目管理结构化输入", "Export structured PM input")}</button>
        </>}
      </>}
      <label>{tr(lang, "反馈范围", "Feedback scope")}<select value={scope} disabled={busy} onChange={e => setScope(e.target.value as ReviewRequest['scope'])}>
        <option value="technical">{tr(lang, "技术方案（同基线修订）", "Technical design (same baseline)")}</option><option value="requirements">{tr(lang, "用户目标 / 验收标准（返回需求工程）", "User goals / acceptance criteria (return to HAMA)")}</option>
      </select></label>
      <label>{tr(lang, "逐项评审意见（JSON）", "Review findings (JSON)")}<textarea rows={5} value={findings} disabled={busy} onChange={e => setFindings(e.target.value)}
        placeholder={tr(lang, "[{\"target\":\"interfaces.count\",\"severity\":\"blocking\",\"evidence\":\"缺少失败语义\",\"resolution\":\"\"}]", "[{\"target\":\"interfaces.count\",\"severity\":\"blocking\",\"evidence\":\"Missing failure semantics\",\"resolution\":\"\"}]")} /></label>
      <div className="hama-actions">
        <button className="btn" disabled={busy || !actor.trim() || current.state !== 'draft'} onClick={() => review('submit')}>{tr(lang, "提交评审", "Submit for review")}</button>
        <button className="btn" disabled={busy || !actor.trim() || current.state !== 'in_review'} onClick={() => review('request_changes')}>{tr(lang, "退回修改", "Request changes")}</button>
        <button className="btn btn-primary" disabled={busy || !actor.trim() || current.state !== 'in_review'} onClick={() => review('confirm')}>{tr(lang, "确认并冻结正文", "Confirm and freeze content")}</button>
      </div>
      {current.decisions.some(d => d.action === 'request_changes' && d.scope === 'requirements') && <>
        <p>{tr(lang, "此变更涉及需求范围。新基线发布后启动新设计，并填写上方来源设计引用以保留对比关系。", "This change affects requirements. Start a new design after publishing the new baseline, and reference the source design above to preserve the comparison.")}</p>
        <button className="btn" disabled={busy} onClick={() => onReturnToHama(current)}>{tr(lang, "返回需求工程填写需求变更", "Return to HAMA to enter requirement changes")}</button>
      </>}
      <details className="hama-details"><summary>{tr(lang, "追加技术修订 / 为概念设计绑定初始提交", "Add technical revision / bind an initial commit")}</summary>
        <p>{tr(lang, "填写新的完整正文及阻断意见处理结果。确认版和退回版保持原样。", "Enter the complete new content and resolutions for blocking findings. Confirmed and returned revisions remain unchanged.")}</p>
        {generation?.status === 'ready' && generation.designId === current.designId && <button className="btn" disabled={busy} onClick={() => setBody(JSON.stringify(generation.body, null, 2))}>{tr(lang, "使用本次生成的正文", "Use the generated content")}</button>}
        <label>{tr(lang, "新正文（JSON）", "New content (JSON)")}<textarea rows={14} value={body} disabled={busy} onChange={e => setBody(e.target.value)} /></label>
        <label>{tr(lang, "目标提交（变更时请先核对工程当前提交）", "Target commit (verify the project commit before changing)")}<input value={sourceCommit} disabled={busy} onChange={e => setSourceCommit(e.target.value)} /></label>
        <label>{tr(lang, "逐项处理结果（JSON）", "Finding resolutions (JSON)")}<textarea rows={4} value={resolutions} disabled={busy} onChange={e => setResolutions(e.target.value)} /></label>
        <button className="btn" disabled={busy || !actor.trim() || !reason.trim() || current.state === 'in_review'} onClick={() => void act(async () => {
          const saved = await orchApi.createDesignRevision(current.designId, {parentRevision: current.revision, expectedHash: current.contentSha256,
            actor, reason, body: JSON.parse(body), resolutions: JSON.parse(resolutions),
            ...(sourceCommit !== current.input.workspace.sourceCommit && sourceCommit.trim() ? {sourceCommit} : {})});
          await select(saved.designId, saved.revision);
        })}>{tr(lang, "保存下一修订", "Save next revision")}</button>
        <button className="btn" disabled={busy || !actor.trim() || !reason.trim() || !modelSettings.providerId || !modelSettings.model.trim() || current.state === 'in_review'} onClick={() => void act(async () => {
          const saved = await orchApi.createDesignRevision(current.designId, {parentRevision: current.revision, expectedHash: current.contentSha256,
            actor, reason, ...modelSettings, feedback: modelSettings.feedback || reason, resolutions: JSON.parse(resolutions),
            ...(sourceCommit !== current.input.workspace.sourceCommit && sourceCommit.trim() ? {sourceCommit} : {})});
          await select(saved.designId, saved.revision);
        })}>{tr(lang, "按本修订反馈生成并保存下一修订", "Generate and save next revision from this feedback")}</button>
      </details>
    </>}
  </section>;
}
