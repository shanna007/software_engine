import {formatDisplayValue} from '../i18n';
import {tr, type UiLang} from '../i18n';
import {useEffect, useState} from 'react';
import type {ApprovedRequirementsBaseline} from '../../../../requirements-engineering/src/contracts.ts';
import type {DesignInputDraft, WorkspaceInventory} from '../../../../software-design/src/contracts.ts';
import type {WorkspaceEntry, ModelProviderConfig} from '../../../src/shared/types';
import type {DesignGeneration} from '../../../../software-design/src/generator.ts';
import {orchApi} from '../api/client';
import {DesignReviewPanel} from './DesignReviewPanel';
import type {DesignRevision} from '../../../../software-design/src/reviews.ts';

export function DesignStart({lang, baseline, workspaces, providers, onReturnToHama, onOpenWorkflow}: {
  lang: UiLang; baseline: ApprovedRequirementsBaseline; workspaces: readonly WorkspaceEntry[]; providers: readonly ModelProviderConfig[];
  onReturnToHama: (revision: DesignRevision) => void;
  onOpenWorkflow: (id: string) => void;
}) {
  const [workspaceId, setWorkspaceId] = useState('');
  const [registeredWorkspaces, setRegisteredWorkspaces] = useState<readonly WorkspaceEntry[]>(workspaces);
  const [inventory, setInventory] = useState<WorkspaceInventory | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<DesignInputDraft | null>(null);
  const [providerId, setProviderId] = useState('');
  const [model, setModel] = useState('');
  const [feedback, setFeedback] = useState('');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [resumeId, setResumeId] = useState('');
  const [generation, setGeneration] = useState<DesignGeneration | null>(null);
  const validProviders = providers.filter(p => p.hasApiKey);
  useEffect(() => setRegisteredWorkspaces(workspaces), [workspaces]);
  const chooseLocalWorkspace = async () => {
    const picker = window.workflowOrchestrator?.selectDirectory;
    if (!picker) {
      setError(tr(lang, '本地目录选择仅在桌面版可用；网页端请使用已登记工作区。', 'Local folder selection is available in the desktop app; use a registered workspace on the web.'));
      return;
    }
    setBusy(true); setError('');
    try {
      const rootPath = await picker();
      if (!rootPath) return;
      const name = rootPath.split(/[\\/]/).filter(Boolean).at(-1) || rootPath;
      const {workspace} = await orchApi.createWorkspace({name, rootPath, description: 'User-selected local project workspace'});
      setRegisteredWorkspaces(current => [...current.filter(item => item.id !== workspace.id), workspace]);
      setWorkspaceId(workspace.id); setInventory(null); setDraft(null); setGeneration(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    let active = true;
    setInventory(null);
    setError('');
    if (workspaceId) void orchApi.designWorkspace(workspaceId).then(value => {
      if (active) setInventory(value);
    }).catch(e => {if (active) setError((e as Error).message);});
    return () => {active = false;};
  }, [workspaceId, refresh]);
  return <div className="hama-stack">
    <h3>{tr(lang, "生成软件设计", "Generate software design")}</h3>
    <p>{tr(lang, "来源项目 ", "Source project ")}{baseline.projectId} {tr(lang, " · 基线 ", " · Baseline ")}{baseline.id} · v{baseline.revision} · {baseline.sha256}</p>
    <label>{tr(lang, "目标工程工作区", "Target project workspace")}<select value={workspaceId} disabled={busy} onChange={e => {
      setWorkspaceId(e.target.value); setInventory(null); setDraft(null); setGeneration(null);
    }}>
      <option value="">{tr(lang, "请显式选择目标工程", "Select the target project explicitly")}</option>
      {registeredWorkspaces.filter(w => w.description !== 'hama-document-workspace').map(w =>
        <option key={w.id} value={w.id}>{w.name} · {w.rootPath}</option>)}
    </select></label>
    <button className="btn" type="button" disabled={busy} onClick={() => void chooseLocalWorkspace()}>{tr(lang, '浏览本地文件夹并添加工作区', 'Browse local folder and add workspace')}</button>
    {inventory && <p>{tr(lang, "目标提交：", "Target commit: ")}{inventory.sourceCommit ?? tr(lang, "尚无提交（概念设计）", "No commit yet (conceptual design)")} {tr(lang, " · 已有文件 ", " · Existing files: ")}{inventory.existingPaths.length} {tr(lang, " 个", " files")}</p>}
    {baseline.mode === 'demo' && <p>{tr(lang, "演示基线仅供演练，正式交接需要真实模型生成的基线。", "Demo baselines are for rehearsal only. Formal handoff requires a live baseline.")}</p>}
    {inventory?.notes.map(note => <p key={note}>{note}</p>)}
    <div className="hama-actions">
      <button className="btn" disabled={!workspaceId || busy} onClick={() => setRefresh(n => n + 1)}>{tr(lang, "刷新目标提交", "Refresh target commit")}</button>
      <button className="btn btn-primary" disabled={busy || !inventory || inventory.workspaceId !== workspaceId}
        onClick={() => {
          if (!inventory) return;
          setBusy(true); setError('');
          void orchApi.createDesign({baselineId: baseline.id, workspaceId, sourceCommit: inventory.sourceCommit})
            .then(value => {setDraft(value); setGeneration(null);}).catch(e => setError((e as Error).message)).finally(() => setBusy(false));
        }}>{busy ? tr(lang, "正在创建设计草案…", "Creating design draft…") : tr(lang, "生成软件设计", "Generate software design")}</button>
    </div>
    <p className="hama-muted">{tr(lang, "先保存基线与工程输入，再选择模型起草设计正文。", "Save the baseline and project inputs, then select a model to draft the design.")}</p>
    <label>{tr(lang, "恢复设计输入 ID", "Resume design input ID")}<input value={resumeId} disabled={busy} onChange={e => setResumeId(e.target.value)} /></label>
    <button className="btn" disabled={busy || !resumeId.trim() || !workspaceId} onClick={() => {
      setBusy(true); setError('');
      void orchApi.designInput(resumeId.trim()).then(value => {
        if (value.baselineRef.id !== baseline.id || value.workspace.workspaceId !== workspaceId) throw new Error('设计输入与当前基线或工作区不匹配');
        setDraft(value); setGeneration(null);
      }).catch(e => setError((e as Error).message)).finally(() => setBusy(false));
    }}>{tr(lang, "恢复已有设计输入", "Resume existing design input")}</button>
    {error && <p role="alert">{error}</p>}
      <label>{tr(lang, "设计模型提供商", "Design model provider")}<select value={providerId} disabled={busy} onChange={e => {setProviderId(e.target.value); setModel('');}}>
        <option value="">{tr(lang, "选择已配置提供商", "Select a configured provider")}</option>
        {validProviders.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
      </select></label>
      <label>{tr(lang, "模型 ID", "Model ID")}<input value={model} disabled={busy} onChange={e => setModel(e.target.value)} list="design-models" />
        <datalist id="design-models">{validProviders.find(p => p.id === providerId)?.models.map(m => <option value={m.id} key={m.id} />)}</datalist>
      </label>
      <label>{tr(lang, "本次设计反馈", "Feedback for this design")}<textarea value={feedback} disabled={busy} maxLength={6000} onChange={e => setFeedback(e.target.value)} /></label>
    <label>{tr(lang, "本次最多模型请求次数", "Maximum model requests")}<input type="number" min={1} max={20} step={1} value={maxAttempts} disabled={busy} onChange={e => {
      const value = Number(e.target.value);
      if (Number.isFinite(value)) setMaxAttempts(Math.min(20, Math.max(1, Math.trunc(value))));
    }} /></label>
    {draft && <div className="hama-stack" role="status">
      <p>{tr(lang, "已保存设计输入草案 ", "Saved design input draft ")}{draft.designId} {tr(lang, " · 修订 ", " · Revision ")}{draft.revision} · {draft.contentSha256}</p>
      {draft.blockers.map(b => <p key={b}>{b}</p>)}
      <button className="btn btn-primary" disabled={busy || !model.trim() || !validProviders.some(p => p.id === providerId)} onClick={() => {
        setBusy(true); setError(''); setGeneration(null);
        void orchApi.generateDesign(draft.designId, {expectedHash: draft.contentSha256, providerId, model, feedback, maxAttempts})
          .then(setGeneration).catch(async e => {
            setError((e as Error).message);
            try {setGeneration((await orchApi.designGenerations(draft.designId)).at(-1) ?? null);} catch { /* keep the original error */ }
          }).finally(() => setBusy(false));
      }}>{busy ? tr(lang, "正在处理…", "Processing…") : tr(lang, "生成正文 / 按反馈重新起草", "Generate content / redraft from feedback")}</button>
      {generation && <>
        <p>{generation.status === 'ready' ? tr(lang, "设计草案已生成", "Design draft generated") : tr(lang, "本次生成未通过校验", "Generation failed validation")} · {generation.generationId}</p>
        {generation.diagnostics.map((d, i) => <p key={i}>{formatDisplayValue(lang, d.severity)} · {d.path} · {d.message}</p>)}
        {generation.body?.unresolved.map(u => <p key={u.id}>{u.blocking ? tr(lang, "待解决", "To resolve") : tr(lang, "待确认", "To confirm")}：{u.question} {tr(lang, " · 责任人 ", " · Owner ")}{u.owner}</p>)}
        {generation.status === 'ready' && <>
          <p>{tr(lang, "草案摘要：", "Draft hash: ")}{generation.contentSha256} · {generation.reviewEligible ? tr(lang, "可供后续评审", "Ready for review") : tr(lang, "需先处理概念设计、演练限制或待确认项", "Resolve conceptual design, demo restrictions or open items first")}</p>
          <details className="hama-details"><summary>{tr(lang, "结构化设计正文", "Structured design content")}</summary><pre>{JSON.stringify(generation.body, null, 2)}</pre></details>
          <details className="hama-details"><summary>{tr(lang, "设计评审稿（含原始追踪编号）", "Design review draft (with original trace IDs)")}</summary><pre>{generation.reviewMarkdown}</pre></details>
          <details className="hama-details"><summary>{tr(lang, "项目管理导入文档预览", "PM import Markdown preview")}</summary><pre>{generation.pmMarkdown}</pre></details>
          <button className="btn" onClick={() => {
            const url = URL.createObjectURL(new Blob([generation.reviewMarkdown], {type: 'text/markdown;charset=utf-8'}));
            const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${generation.generationId}.md`; anchor.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>{tr(lang, "导出设计评审稿", "Export design review draft")}</button>
          <button className="btn" onClick={() => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(generation, null, 2)], {type: 'application/json'}));
            const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${generation.generationId}.json`; anchor.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>{tr(lang, "导出完整草案记录", "Export full draft record")}</button>
        </>}
      </>}
      <details className="hama-details"><summary>{tr(lang, "基线引用、目标提交与需求 / 验收标准清单", "Baseline reference, target commit and requirements / AC")}</summary>
        <pre>{JSON.stringify({baselineRef: draft.baselineRef, workspace: draft.workspace,
          requirements: draft.baseline.prd.requirements, trace: draft.baseline.prd.trace}, null, 2)}</pre>
      </details>
      <button className="btn" onClick={() => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], {type: 'application/json'}));
        const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${draft.designId}.json`; anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>{tr(lang, "导出设计输入记录", "Export design input record")}</button>
    </div>}
    <DesignReviewPanel lang={lang} baselineId={baseline.id} generation={generation} onReturnToHama={onReturnToHama} modelSettings={{providerId, model, feedback}} onOpenWorkflow={onOpenWorkflow} />
  </div>;
}
