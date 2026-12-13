import {formatDisplayValue, formatExecutorKind} from '../i18n';
import {useEffect, useState} from 'react';
import type {ExportWorkflowPlanResponse, WorkflowDetailSnapshot} from '../../../src/shared/api';
import type {BuiltinDesignSpecPreset, WorkflowRecord, WorkspaceEntry} from '../../../src/shared/types';
import {orchApi} from '../api/client';
import {TwinGraphCanvas} from '../components/TwinGraphCanvas';
import {formatWorkflowStatus, tr, type UiLang} from '../i18n';

export function IndependentDebugView({lang, workspaces, presets, workflows, selectedWorkflowId, onSelectWorkflow, onRefresh, onOpenFull, onStartedRun}: {
  lang: UiLang; workspaces: readonly WorkspaceEntry[]; presets: readonly BuiltinDesignSpecPreset[];
  workflows: readonly WorkflowRecord[]; selectedWorkflowId: string | null;
  onSelectWorkflow: (id: string) => void; onRefresh: () => Promise<void>;
  onOpenFull: () => void; onStartedRun: (id: string) => void;
}) {
  const targets = workspaces.filter(w => w.description !== 'hama-document-workspace');
  const [workspaceId, setWorkspaceId] = useState(targets[0]?.id ?? '');
  const [presetId, setPresetId] = useState(presets[0]?.id ?? '');
  const [text, setText] = useState(presets[0]?.markdown ?? '');
  const [verifyCommand, setVerifyCommand] = useState('echo Verification gate passed');
  const [detail, setDetail] = useState<WorkflowDetailSnapshot | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [plan, setPlan] = useState<ExportWorkflowPlanResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resultId, setResultId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (resultId) void orchApi.getWorkflowDetail(resultId).then(value => {
      if (active) setDetail(value);
    }).catch(e => {if (active) setError(e.message);});
    return () => {active = false;};
  }, [resultId]);
  const action = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try {await fn();} catch (e) {setError(e instanceof Error ? e.message : String(e));}
    finally {setBusy(false);}
  };
  const download = (format: 'markdown' | 'mermaid' | 'json') => {
    if (!plan) return;
    const content = format === 'json' ? JSON.stringify(plan.json, null, 2) : plan[format];
    const url = URL.createObjectURL(new Blob([content], {type: 'text/plain;charset=utf-8'}));
    const link = document.createElement('a'); link.href = url;
    link.download = `${plan.code}-plan.${format === 'markdown' ? 'md' : format === 'mermaid' ? 'mmd' : 'json'}`;
    link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const node = detail?.nodes.find(n => n.id === selectedNodeId);
  return <div className="page-scroll hama-page">
    <header className="hama-row hama-title">
      <div><span className="tag tag-indigo">{tr(lang, '设计规格 → 编排成果', 'Design specification → Orchestration')}</span>
        <h1>{tr(lang, '独立调试 · 第二部分', 'Independent Debug · Part Two')}</h1>
        <p>{tr(lang, '从讨论后的设计规格直接开始。粘贴、上传或载入示例，即可查看任务分解与分配图。', 'Start directly from a post-discussion specification. Paste, upload or load an example to inspect tasks and assignments.')}</p></div>
      <button className="btn" onClick={onOpenFull}>{tr(lang, '返回完整流程 / 编排设计台', 'Return to full workflow / Design Studio')}</button>
    </header>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="hama-layout hama-debug-layout">
      <form className="card hama-card hama-stack" onSubmit={e => {
        e.preventDefault();
        void action(async () => {
          const preset = presets.find(p => p.id === presetId);
          const created = await orchApi.importRequirements({workspaceId, markdown: text, permissionTier: 'supervised',
            verifyCommand: verifyCommand.trim() || undefined,
            customization: {templatePreset: preset?.recommendedTemplate ?? 'fullstack_se', pmAgentMode: 'structural'}});
          setDetail(created); setResultId(created.workflow.id); setPlan(null); setSelectedNodeId(null);
          onSelectWorkflow(created.workflow.id); await onRefresh();
        });
      }}>
        <h2>{tr(lang, '1. 输入设计规格', '1. Supply a design specification')}</h2>
        <label>{tr(lang, '目标工作区', 'Target workspace')}<select required value={workspaceId} onChange={e => setWorkspaceId(e.target.value)}>
          {targets.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>
        <label>{tr(lang, '内置示例', 'Built-in example')}<select value={presetId} onChange={e => setPresetId(e.target.value)}>
          <option value="">{tr(lang, '自定义规格', 'Custom specification')}</option>
          {presets.map(p => <option key={p.id} value={p.id}>{lang === 'ZH' ? p.nameZh : p.nameEn}</option>)}
        </select></label>
        <button type="button" className="btn" disabled={!presetId} onClick={() => setText(presets.find(p => p.id === presetId)?.markdown ?? '')}>
          {tr(lang, '载入示例规格', 'Load example specification')}</button>
        <label>{tr(lang, '上传规格文件', 'Upload specification file')}<input type="file" accept=".md,.markdown,.txt,.json" onChange={e => {
          const file = e.target.files?.[0];
          if (file) void action(async () => {const value = await file.text();
            if (!value.trim()) throw new Error(tr(lang, '文件为空，请选择包含规格的 UTF-8 文本文件。', 'The file is empty. Select a UTF-8 specification file.'));
            setText(value); setPresetId('');});
        }} /></label>
        <label>{tr(lang, '规格正文（Markdown / JSON）', 'Specification (Markdown / JSON)')}
          <textarea required rows={15} value={text} onChange={e => {setText(e.target.value); setPresetId('');}} /></label>
        <p className="hama-muted">{tr(lang, '兼容手工文本、第一部分 PRD Markdown、PM 交接 JSON（goalSpec）。导入结果作为普通工作流保存。', 'Accepts plain text, Part One PRD Markdown and PM handoff JSON (goalSpec). Results are saved as ordinary workflows.')}</p>
        <label>{tr(lang, '执行验证命令', 'Execution verification command')}<input value={verifyCommand} onChange={e => setVerifyCommand(e.target.value)} /></label>
        <p className="hama-muted">{tr(lang, '默认 echo 只演练编排。验证业务代码时请填写项目真实测试命令。', 'The default echo only exercises orchestration. Use the project test command to verify business code.')}</p>
        <button className="btn btn-primary" disabled={busy || !workspaceId || !text.trim()}>
          {busy ? tr(lang, '正在处理…', 'Processing…') : tr(lang, '导入并编排', 'Import & orchestrate')}</button>
      </form>
      <div className="hama-stack">
        <section className="card hama-card hama-stack">
          <div className="hama-row"><h2>{tr(lang, '2. 编排结果', '2. Orchestration results')}</h2>
            <label>{tr(lang, '继续已有工作流', 'Continue a saved workflow')}<select value={resultId ?? ''} disabled={busy} onChange={e => {
              const id = e.target.value; setResultId(id || null); setDetail(null); setPlan(null); setSelectedNodeId(null);
              if (id) onSelectWorkflow(id);
            }}><option value="">{tr(lang, '选择工作流', 'Select workflow')}</option>
              {workflows.filter(w => !w.id.startsWith('wf-hama-')).map(w => <option key={w.id} value={w.id}>{w.code} · {w.title}</option>)}
            </select></label></div>
          {!detail && <p>{tr(lang, '选择示例，点击「导入并编排」。PM 分解、Twin-Graph 和校验报告会直接出现在这里。', 'Select an example and click Import & orchestrate. PM tasks, Twin-Graph and validation will appear here.')}</p>}
          {detail && <>
            <h3>{detail.workflow.code} · {detail.workflow.title} <span className="tag">{formatWorkflowStatus(lang, detail.workflow.status)}</span></h3>
            <p>{detail.pmReport?.pmNarrative}</p>
            <div className="hama-proposals">{detail.pmReport?.slices.map(s => <article className="hama-finding" key={s.code}>
              <strong>{s.code} · {s.title}</strong><p>{formatDisplayValue(lang, s.assignedRole)} · {formatExecutorKind(lang, s.executorKind)}</p>
              <p>{s.fileScope.join(', ')}</p><p>{s.requirementRefs.join(', ')}</p><p>{s.rationale}</p>
            </article>)}</div>
            <details className="hama-details"><summary>{tr(lang, '查看 PM 分解 JSON', 'Inspect PM decomposition JSON')}</summary><pre>{JSON.stringify(detail.pmReport, null, 2)}</pre></details>
          </>}
        </section>
        {detail && <>
          <section className="card hama-card hama-stack">
            <h2>{tr(lang, '任务图与智能体分配', 'Task graph & agent assignments')}</h2>
            <div style={{height: 560, display: 'flex'}}><TwinGraphCanvas key={detail.workflow.id} nodes={detail.nodes} edges={detail.edges}
              lang={lang} mode="design" selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId} /></div>
            {node && <article className="hama-finding"><strong>{node.code} · {node.title}</strong>
              <p>{formatDisplayValue(lang, node.assignedRole)} · {node.capabilityId}</p>
              <p>{tr(lang, '输入', 'Input')}: {node.inputContract}</p><p>{tr(lang, '输出', 'Output')}: {node.outputContract}</p>
              <p>{tr(lang, '校验', 'Verification')}: {node.gateCommand || node.planningRationale}</p></article>}
          </section>
          <section className="card hama-card hama-stack">
            <h2>{tr(lang, '3. 校验、试运行与发布', '3. Validation, trial & release')}</h2>
            <p className={`tag ${detail.validation.valid ? 'tag-green' : 'tag-red'}`}>
              {tr(lang, '错误', 'Errors')}: {detail.validation.errorCount} · {tr(lang, '警告', 'Warnings')}: {detail.validation.warningCount}</p>
            {detail.validation.issues.map((issue, i) => <p key={i}>{issue.level} · {issue.message}</p>)}
            {detail.latestTrial && <details className="hama-details" open><summary>{tr(lang, '隔离试运行报告', 'Isolated trial report')}</summary><pre>{JSON.stringify(detail.latestTrial, null, 2)}</pre></details>}
            <div className="hama-actions">
              <button className="btn" disabled={busy} onClick={() => void action(async () => {setDetail(await orchApi.getWorkflowDetail(detail.workflow.id));})}>{tr(lang, '刷新校验', 'Refresh validation')}</button>
              <button className="btn" disabled={busy || !detail.validation.valid} onClick={() => void action(async () => {setDetail(await orchApi.runTrial(detail.workflow.id)); await onRefresh();})}>{tr(lang, '隔离试运行', 'Isolated trial')}</button>
              <button className="btn" disabled={busy || !detail.latestTrial?.passed} onClick={() => void action(async () => {setDetail((await orchApi.confirmVersion(detail.workflow.id)).workflow); await onRefresh();})}>{tr(lang, '锁定不可变版本', 'Lock immutable version')}</button>
              <button className="btn btn-primary" disabled={busy || detail.workflow.status !== 'locked'} onClick={() => void action(async () => {
                const run = await orchApi.startRun({workflowId: detail.workflow.id}); await onRefresh(); onStartedRun(run.run.id);
              })}>{tr(lang, '发布并实时执行', 'Publish & run live')}</button>
              <button className="btn" disabled={busy} onClick={() => void action(async () => {setPlan(await orchApi.exportWorkflowPlan(detail.workflow.id));})}>{tr(lang, '导出编排方案', 'Export orchestration plan')}</button>
              <button className="btn" onClick={() => {onSelectWorkflow(detail.workflow.id); onOpenFull();}}>{tr(lang, '在完整流程中继续', 'Continue in full workflow')}</button>
            </div>
          </section>
          {plan && <section className="card hama-card hama-stack">
            <h2>{tr(lang, '4. 方案文档与图表预览', '4. Plan document & diagram preview')}</h2>
            <p>{tr(lang, '上方 Twin-Graph 是此工作流的交互图表预览；以下导出包含相同任务和依赖的 Mermaid 源码。', 'The Twin-Graph above previews this workflow interactively. Exports include Mermaid source for the same tasks and dependencies.')}</p>
            <div className="hama-actions">{(['markdown', 'mermaid', 'json'] as const).map(format =>
              <button key={format} className="btn" onClick={() => download(format)}>{tr(lang, '下载', 'Download')} {format === 'markdown' ? 'Markdown' : format === 'mermaid' ? 'Mermaid' : 'JSON'}</button>)}</div>
            <details className="hama-details" open><summary>Markdown</summary><pre>{plan.markdown}</pre></details>
            <details className="hama-details"><summary>Mermaid</summary><pre>{plan.mermaid}</pre></details>
          </section>}
        </>}
        {!detail && selectedWorkflowId && <button className="btn" onClick={() => setResultId(selectedWorkflowId)}>{tr(lang, '载入当前工作流', 'Load current workflow')}</button>}
      </div>
    </div>
  </div>;
}
