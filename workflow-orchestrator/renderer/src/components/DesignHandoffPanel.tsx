import {formatWorkflowStatus} from '../i18n';
import {tr, type UiLang} from '../i18n';
import {useEffect, useState} from 'react';
import type {DesignRevision} from '../../../../software-design/src/reviews.ts';
import type {DesignHandoffReceipt} from '../../../../software-design/src/handoff.ts';
import {orchApi} from '../api/client';

export function DesignHandoffPanel({lang, snapshot, onOpenWorkflow}: {lang: UiLang; snapshot: DesignRevision; onOpenWorkflow: (id: string) => void}) {
  const [receipt, setReceipt] = useState<DesignHandoffReceipt | null>(null);
  const [knownAbsent, setKnownAbsent] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [pmMode, setPmMode] = useState<'deepseek' | 'structural'>('deepseek');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const {designId, revision, contentSha256} = snapshot;
  const workspaceId = snapshot.input.workspace.workspaceId;
  const query = () => orchApi.designHandoff(designId, revision, workspaceId, contentSha256);
  const errorText = (e: unknown) => {
    const err = e as Error & {details?: unknown};
    return `${err.message}${err.details ? `\n${JSON.stringify(err.details, null, 2)}` : ''}`;
  };
  useEffect(() => {
    let active = true;
    void query().then(value => {if (active) setReceipt(value);}).catch(e => {
      if (!active) return;
      if (e.status === 404) setKnownAbsent(true); else setError(errorText(e));
    }).finally(() => {if (active) setBusy(false);});
    return () => {active = false;};
  }, [designId, revision, contentSha256]);
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const value = await orchApi.handoffDesign(designId, revision, {workspaceId, expectedHash: contentSha256, pmMode, maxAttempts});
      setReceipt(value); setKnownAbsent(false);
      if (value.status === 'received') onOpenWorkflow(value.workflowId);
    } catch (e) {
      setError(errorText(e));
      // A lost response or server error may follow a successful commit. Always recover by the original key.
      if (!(e as {status?: number}).status || (e as {status: number}).status >= 500) {
        try {
          const value = await query(); setReceipt(value); setKnownAbsent(false);
          setError(tr(lang, "已按原交接键找回结果。", "Recovered the result using the original handoff key."));
          if (value.status === 'received') onOpenWorkflow(value.workflowId);
        } catch (lookupError) {setKnownAbsent((lookupError as {status?: number}).status === 404);}
      }
    } finally {setBusy(false);}
  };
  return <div className="hama-stack">
    <h4>{tr(lang, "交接现有项目管理智能体", "Hand off to the existing PM Agent")}</h4>
    <p>{tr(lang, "目标：", "Target: ")}{snapshot.input.workspace.name} · {workspaceId} · {snapshot.input.workspace.sourceCommit}</p>
    {error && <pre role="alert">{error}</pre>}
    <div className="hama-actions">
      {!receipt && <label>{tr(lang, 'PM 最多请求次数', 'PM maximum requests')}<select disabled={busy} value={maxAttempts} onChange={e => setMaxAttempts(Number(e.target.value))}>
        {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
      </select></label>}
      {!receipt && <label>{tr(lang, 'PM 生成方式', 'PM generation')}
        <select disabled={busy} value={pmMode} onChange={e => setPmMode(e.target.value as 'deepseek' | 'structural')}>
          <option value="deepseek">{tr(lang, '真实 DeepSeek · deepseek-flash（失败不回退）', 'Live DeepSeek · deepseek-flash (no fallback)')}</option>
          <option value="structural">{tr(lang, '显式结构化拆分', 'Explicit structural decomposition')}</option>
        </select>
      </label>}
      {!receipt && <button className="btn btn-primary" disabled={busy || !knownAbsent} onClick={() => void submit()}>{tr(lang, "交接项目管理智能体并打开工作流", "Hand off to PM and open workflow")}</button>}
      <button className="btn" disabled={busy} onClick={() => {
        setBusy(true); setError('');
        void query().then(value => {setReceipt(value); setKnownAbsent(false);}).catch(e => {
          if (e.status === 404) {setKnownAbsent(true); setError(tr(lang, "尚无交接记录，可提交本次确认设计。", "No handoff recorded. You can submit this confirmed design."));}
          else setError(errorText(e));
        }).finally(() => setBusy(false));
      }}>{tr(lang, "按原键查询交接", "Look up original handoff")}</button>
    </div>
    {receipt && <>
      <p>{receipt.status === 'received' ? tr(lang, "项目管理智能体已签收", "Received by PM") : tr(lang, "交接待核查", "Handoff pending review")} {tr(lang, " · 工作流 ", " · Workflow ")}{receipt.workflowId} {tr(lang, " · 报告 ", " · Report ")}{receipt.pmReportId ?? tr(lang, "待核对", "Pending verification")}</p>
      {receipt.diagnostics.map((d, i) => <p key={i}>{d.path} · {d.message}</p>)}
      {receipt.workflow && <p>{tr(lang, "工作流状态 ", "Workflow status ")}{formatWorkflowStatus(lang, receipt.workflow.workflow.status)} {tr(lang, " · 校验阻断 ", " · Blocking errors ")}{receipt.workflow.validation.errorCount} {tr(lang, " 项、警告 ", "; warnings ")}{receipt.workflow.validation.warningCount} {tr(lang, " 项", " items")}</p>}
      <details className="hama-details"><summary>{tr(lang, "交接回执、项目管理报告与校验诊断", "Handoff receipt, PM report and validation diagnostics")}</summary><pre>{JSON.stringify(receipt, null, 2)}</pre></details>
      <button className="btn" disabled={busy} onClick={() => onOpenWorkflow(receipt.workflowId)}>{tr(lang, "打开此工作流", "Open this workflow")}</button>
    </>}
  </div>;
}
