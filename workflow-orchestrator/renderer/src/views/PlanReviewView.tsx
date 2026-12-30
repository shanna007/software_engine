import {useCallback, useEffect, useMemo, useState, type ReactElement} from 'react';
import {orchApi} from '../api/client';
import {tr, type UiLang} from '../i18n';
import type {
  DefectClosureReport,
  PlanFeedbackCategory,
  PlanFeedbackItem,
  PlanFeedbackSeverity,
  PlanFeedbackStatus,
  PlanReviewReport,
  PlanReviewSnapshot,
  ReviewDefect,
  WorkflowRecord,
  WorkflowRunRecord,
} from '../../../src/shared/types';

interface PlanReviewViewProps {
  readonly lang: UiLang;
  readonly workflows: readonly WorkflowRecord[];
  readonly runs: readonly WorkflowRunRecord[];
  readonly selectedWorkflowId: string | null;
  readonly onSelectWorkflow: (workflowId: string) => void;
  /** 仅用于离线渲染回归：直接以给定数据渲染首屏，跳过网络加载。 */
  readonly initialPreview?: PlanReviewReport | null;
  readonly initialSnapshot?: PlanReviewSnapshot | null;
  readonly initialDefects?:
    | (DefectClosureReport & {readonly gate: {pass: boolean; reason: string}})
    | null;
}

const CATEGORY_LABELS: Readonly<Record<PlanFeedbackCategory, [string, string]>> = {
  requirement_coverage: ['需求覆盖度', 'Requirement coverage'],
  task_granularity: ['任务粒度', 'Task granularity'],
  dependency_parallelism: ['依赖与并行', 'Dependency & parallelism'],
  gate_risk: ['门禁与风险', 'Gate & risk'],
  acceptance_verifiability: ['验收可验证性', 'Acceptance verifiability'],
  scope_boundary: ['范围边界', 'Scope boundary'],
  custom: ['自定义', 'Custom'],
};

const SEVERITY_LABELS: Readonly<Record<PlanFeedbackSeverity, [string, string]>> = {
  blocking: ['阻断', 'Blocking'],
  major: ['重要', 'Major'],
  minor: ['次要', 'Minor'],
  suggestion: ['建议', 'Suggestion'],
};

const STATUS_LABELS: Readonly<Record<PlanFeedbackStatus, [string, string]>> = {
  open: ['待处理', 'Open'],
  accepted: ['已接受', 'Accepted'],
  rejected: ['已驳回', 'Rejected'],
  resolved: ['已落地', 'Resolved'],
  stale: ['已过期', 'Stale'],
};

function severityTagClass(severity: PlanFeedbackSeverity): string {
  if (severity === 'blocking') {
    return 'tag tag-red';
  }
  if (severity === 'major') {
    return 'tag tag-amber';
  }
  if (severity === 'minor') {
    return 'tag tag-indigo';
  }
  return 'tag';
}

function statusTagClass(status: PlanFeedbackStatus): string {
  if (status === 'resolved') {
    return 'tag tag-green';
  }
  if (status === 'accepted') {
    return 'tag tag-teal';
  }
  if (status === 'rejected') {
    return 'tag tag-red';
  }
  if (status === 'stale') {
    return 'tag';
  }
  return 'tag tag-amber';
}

function verdictTagClass(verdict: PlanReviewReport['verdict']): string {
  if (verdict === 'ready') {
    return 'tag tag-green';
  }
  if (verdict === 'needs_review') {
    return 'tag tag-amber';
  }
  return 'tag tag-red';
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function saveTextFile(filename: string, text: string): void {
  const blob = new Blob([text], {type: 'text/markdown;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function PlanReviewView(props: PlanReviewViewProps): ReactElement {
  const {
    lang,
    workflows,
    runs,
    selectedWorkflowId,
    onSelectWorkflow,
    initialPreview,
    initialSnapshot,
    initialDefects,
  } = props;
  const [preview, setPreview] = useState<PlanReviewReport | null>(
    initialPreview ?? null,
  );
  const [snapshot, setSnapshot] = useState<PlanReviewSnapshot | null>(
    initialSnapshot ?? null,
  );
  const [defects, setDefects] = useState<
    (DefectClosureReport & {readonly gate: {pass: boolean; reason: string}}) | null
  >(initialDefects ?? null);
  const [waiveReason, setWaiveReason] = useState('');
  const [invalidation, setInvalidation] = useState<{
    readonly summary: string;
    readonly runs: readonly unknown[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [reviewer, setReviewer] = useState(
    tr(lang, '课程验收评审员', 'Course reviewer'),
  );
  const [note, setNote] = useState('');
  const [filter, setFilter] = useState<'all' | PlanFeedbackStatus>('all');

  const [draftCategory, setDraftCategory] =
    useState<PlanFeedbackCategory>('custom');
  const [draftSeverity, setDraftSeverity] =
    useState<PlanFeedbackSeverity>('major');
  const [draftTarget, setDraftTarget] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDetail, setDraftDetail] = useState('');
  const [draftRecommendation, setDraftRecommendation] = useState('');

  const activeWorkflowId = useMemo(() => {
    if (selectedWorkflowId && workflows.some(w => w.id === selectedWorkflowId)) {
      return selectedWorkflowId;
    }
    return workflows[0]?.id ?? null;
  }, [selectedWorkflowId, workflows]);

  const load = useCallback(async () => {
    if (!activeWorkflowId) {
      setPreview(null);
      setSnapshot(null);
      setDefects(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [nextPreview, nextSnapshot] = await Promise.all([
        orchApi.getPlanReviewPreview(activeWorkflowId),
        orchApi.getPlanFeedbackSnapshot(activeWorkflowId),
      ]);
      setPreview(nextPreview);
      setSnapshot(nextSnapshot);
      const run = runs
        .filter(item => item.workflowId === activeWorkflowId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (run) {
        try {
          setDefects(await orchApi.getRunDefects(run.id));
        } catch {
          setDefects(null);
        }
      } else {
        setDefects(null);
      }
      try {
        const report = await orchApi.getInvalidations(activeWorkflowId);
        setInvalidation({summary: report.summary, runs: report.runs});
      } catch {
        setInvalidation(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [activeWorkflowId, runs]);

  useEffect(() => {
    if (initialPreview !== undefined && initialSnapshot !== undefined) {
      return;
    }
    void load();
  }, [load, initialPreview, initialSnapshot]);

  const runAction = async (
    action: () => Promise<void>,
    successMessage: string,
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(successMessage);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const createReview = (): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      await orchApi.createPlanReview(activeWorkflowId, {
        reviewer,
        note,
        adoptFindings: true,
      });
      setNote('');
    }, tr(lang, '已生成正式评审并同步评审发现为反馈条目', 'Formal review created and findings adopted as feedback'));

  const addFeedback = (): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId || !draftTitle.trim()) {
        throw new Error(tr(lang, '请填写反馈标题', 'Feedback title is required'));
      }
      await orchApi.addPlanFeedback(activeWorkflowId, {
        createdBy: reviewer,
        items: [
          {
            category: draftCategory,
            severity: draftSeverity,
            target: draftTarget.trim(),
            title: draftTitle.trim(),
            detail: draftDetail.trim(),
            recommendation: draftRecommendation.trim(),
          },
        ],
      });
      setDraftTitle('');
      setDraftDetail('');
      setDraftRecommendation('');
      setDraftTarget('');
    }, tr(lang, '已记录人工反馈', 'Human feedback recorded'));

  const applyFeedback = (): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      const result = await orchApi.applyPlanFeedback(activeWorkflowId, {
        actor: reviewer,
        autoReview: true,
      });
      setNotice(result.rework.summary);
    }, tr(lang, '返工已应用并自动复评', 'Rework applied and re-reviewed'));

  const ingestFromRun = (): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      const latestRun = runs
        .filter(run => run.workflowId === activeWorkflowId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (!latestRun) {
        throw new Error(
          tr(lang, '该方案还没有执行记录', 'No run exists for this plan yet'),
        );
      }
      const result = await orchApi.ingestRunPlanFeedback(latestRun.id, {
        actor: tr(lang, '执行结果回收', 'Run result ingest'),
      });
      setNotice(
        tr(
          lang,
          `已从运行 ${latestRun.id} 回收 ${result.added} 条反馈`,
          `Ingested ${result.added} feedback items from run ${latestRun.id}`,
        ),
      );
    }, tr(lang, '执行结果已转为方案反馈', 'Run results converted to plan feedback'));

  const exportReport = (): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      const markdown = await orchApi.downloadPlanFeedbackReport(activeWorkflowId);
      const workflow = workflows.find(w => w.id === activeWorkflowId);
      saveTextFile(
        `方案反馈报告-${workflow?.code ?? activeWorkflowId}.md`,
        markdown,
      );
    }, tr(lang, '报告已导出', 'Report exported'));

  const setStatus = (item: PlanFeedbackItem, status: PlanFeedbackStatus) =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      await orchApi.setPlanFeedbackStatus(activeWorkflowId, item.id, {
        status,
        resolution:
          status === 'rejected'
            ? tr(lang, '人工判断无需修改', 'Rejected by reviewer')
            : '',
      });
    }, tr(lang, '反馈状态已更新', 'Feedback status updated'));

  const waiveDefect = (defect: ReviewDefect): Promise<void> =>
    runAction(async () => {
      if (!activeWorkflowId) {
        return;
      }
      const run = runs
        .filter(item => item.workflowId === activeWorkflowId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (!run) {
        throw new Error(tr(lang, '该方案还没有执行记录', 'No run for this plan'));
      }
      if (!waiveReason.trim()) {
        throw new Error(
          tr(lang, '请填写豁免理由（会写入审计）', 'Waiver reason is required'),
        );
      }
      await orchApi.waiveRunDefect(run.id, defect.bugId, {
        actor: reviewer,
        reason: waiveReason.trim(),
      });
      setWaiveReason('');
    }, tr(lang, '缺陷已人工豁免并写入审计', 'Defect waived and audited'));

  const visibleFeedback = useMemo(() => {
    const items = snapshot?.feedback ?? [];
    return filter === 'all' ? items : items.filter(i => i.status === filter);
  }, [snapshot, filter]);

  const latestRun = useMemo(
    () =>
      runs
        .filter(run => run.workflowId === activeWorkflowId)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0],
    [runs, activeWorkflowId],
  );

  const cardStyle = {
    padding: '14px 16px',
    borderRadius: 12,
    background: 'white',
    border: '1px solid var(--border-hairline)',
  } as const;

  return (
    <div className="page-scroll" style={{display: 'flex', flexDirection: 'column', gap: 14}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap'}}>
        <span className="tag tag-indigo">
          {tr(lang, '方案评审 → 反馈 → 返工 → 复评', 'Review → Feedback → Rework → Re-review')}
        </span>
        <h1 style={{margin: 0, fontSize: 20}}>
          {tr(lang, '方案反馈闭环', 'Plan Feedback Loop')}
        </h1>
        <select
          value={activeWorkflowId ?? ''}
          onChange={event => onSelectWorkflow(event.target.value)}
          style={{minWidth: 320}}
        >
          {workflows.map(workflow => (
            <option key={workflow.id} value={workflow.id}>
              {workflow.code} · {workflow.title}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void load()}>
          {tr(lang, '刷新', 'Refresh')}
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {notice && (
        <div className="card" style={{borderColor: 'var(--tag-teal, #0f766e)', fontSize: 13}}>
          {notice}
        </div>
      )}

      {!activeWorkflowId && (
        <div className="card">
          {tr(
            lang,
            '当前没有可评审的编排方案。请先在「独立调试第二部分」或「编排设计台」导入规格并编排。',
            'No orchestration plan to review. Import a specification first.',
          )}
        </div>
      )}

      {preview && (
        <div style={{display: 'grid', gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)', gap: 14}}>
          <div style={cardStyle}>
            <div style={{display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap'}}>
              <strong style={{fontSize: 15}}>{tr(lang, '方案评审', 'Plan review')}</strong>
              <span className="tag tag-indigo">
                {tr(lang, '综合', 'Overall')} {preview.overallScore} · {preview.grade}
              </span>
              <span className={verdictTagClass(preview.verdict)}>
                {preview.verdict === 'ready'
                  ? tr(lang, '可进入执行', 'Ready')
                  : preview.verdict === 'needs_review'
                    ? tr(lang, '建议人工复核', 'Needs review')
                    : tr(lang, '需先返工', 'Needs rework')}
              </span>
              <span className="tag tag-teal">
                {tr(lang, '复杂度', 'Complexity')} {preview.complexity.tier} ·{' '}
                {preview.complexity.score}
              </span>
            </div>
            <p style={{fontSize: 12.5, color: 'var(--text-muted, #4b5563)', margin: '8px 0'}}>
              {preview.summary}
            </p>
            <table style={{width: '100%', fontSize: 12.5, borderCollapse: 'collapse'}}>
              <thead>
                <tr style={{textAlign: 'left', color: 'var(--text-muted, #6b7280)'}}>
                  <th style={{padding: '4px 6px'}}>{tr(lang, '维度', 'Dimension')}</th>
                  <th style={{padding: '4px 6px', width: 56}}>{tr(lang, '得分', 'Score')}</th>
                  <th style={{padding: '4px 6px'}}>{tr(lang, '依据', 'Evidence')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.scores.map(score => (
                  <tr key={score.dimension} style={{borderTop: '1px solid var(--border-hairline)'}}>
                    <td style={{padding: '6px'}}>{score.label}</td>
                    <td style={{padding: '6px', fontWeight: 600}}>{score.score}</td>
                    <td style={{padding: '6px', color: 'var(--text-muted, #4b5563)'}}>
                      {score.summary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={cardStyle}>
            <strong style={{fontSize: 15}}>{tr(lang, '复杂度画像', 'Complexity profile')}</strong>
            <div style={{display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 8, marginTop: 10}}>
              {[
                [tr(lang, '需求', 'Requirements'), preview.complexity.requirementCount],
                [tr(lang, '模块', 'Modules'), preview.complexity.moduleCount],
                [tr(lang, '切片', 'Slices'), preview.complexity.sliceCount],
                [tr(lang, '波次', 'Waves'), preview.complexity.waveCount],
                [tr(lang, '节点', 'Nodes'), preview.complexity.nodeCount],
                [tr(lang, '验收', 'ACs'), preview.complexity.acceptanceCount],
              ].map(([label, value]) => (
                <div key={String(label)} style={{background: '#f8fafc', borderRadius: 8, padding: '8px 10px'}}>
                  <div style={{fontSize: 11, color: 'var(--text-muted, #6b7280)'}}>{label}</div>
                  <div style={{fontSize: 18, fontWeight: 700}}>{value as number}</div>
                </div>
              ))}
            </div>
            <ul style={{margin: '10px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--text-muted, #4b5563)'}}>
              {preview.complexity.drivers.map(driver => (
                <li key={driver}>{driver}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {snapshot && (
        <div style={cardStyle}>
          <div style={{display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap'}}>
            <strong style={{fontSize: 15}}>{tr(lang, '反馈闭环度量', 'Feedback metrics')}</strong>
            <span className="tag">
              {tr(lang, '反馈', 'Feedback')} {snapshot.metrics.total}
            </span>
            <span className="tag tag-amber">
              {tr(lang, '待处理', 'Open')} {snapshot.metrics.open}
            </span>
            <span className="tag tag-green">
              {tr(lang, '已落地', 'Resolved')} {snapshot.metrics.resolved}
            </span>
            <span className="tag tag-teal">
              {tr(lang, '采纳率', 'Adoption')} {percent(snapshot.metrics.adoptionRate)}
            </span>
            <span className="tag tag-indigo">
              {tr(lang, '闭环率', 'Closure')} {percent(snapshot.metrics.closureRate)}
            </span>
            <span className="tag">
              {tr(lang, '评审次数', 'Reviews')} {snapshot.metrics.reviewCount}
            </span>
          </div>
          {snapshot.metrics.comparison && (
            <p style={{fontSize: 12.5, margin: '8px 0 0'}}>
              {tr(lang, '反馈前后对比', 'Before/after')}：#
              {snapshot.metrics.comparison.beforeReviewNo} → #
              {snapshot.metrics.comparison.afterReviewNo} ·{' '}
              {tr(lang, '得分', 'score')}{' '}
              {snapshot.metrics.comparison.scoreDelta >= 0 ? '+' : ''}
              {snapshot.metrics.comparison.scoreDelta} ·{' '}
              {tr(lang, '问题', 'findings')}{' '}
              {snapshot.metrics.comparison.findingsDelta >= 0 ? '+' : ''}
              {snapshot.metrics.comparison.findingsDelta} ·{' '}
              {tr(lang, '节点', 'nodes')}{' '}
              {snapshot.metrics.comparison.nodeDelta >= 0 ? '+' : ''}
              {snapshot.metrics.comparison.nodeDelta} ·{' '}
              {tr(lang, '已覆盖需求', 'covered')}{' '}
              {snapshot.metrics.comparison.coveredRequirementDelta >= 0 ? '+' : ''}
              {snapshot.metrics.comparison.coveredRequirementDelta}
            </p>
          )}
          {snapshot.metrics.scoreTrend.length > 0 && (
            <div style={{marginTop: 8, fontSize: 12, color: 'var(--text-muted, #4b5563)'}}>
              {tr(lang, '得分演进', 'Score trend')}：
              {snapshot.metrics.scoreTrend
                .map(item => `#${item.reviewNo} ${item.overallScore}(${item.grade})`)
                .join(' → ')}
            </div>
          )}
          <div style={{display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap'}}>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void createReview()}>
              {tr(lang, '生成正式评审（同步评审发现为反馈）', 'Run formal review (adopt findings)')}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void applyFeedback()}>
              {tr(lang, '应用反馈并返工 + 自动复评', 'Apply feedback, rework & re-review')}
            </button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void ingestFromRun()}>
              {tr(lang, '从执行结果回收反馈', 'Ingest run results')}
              {latestRun ? ` (${latestRun.id})` : ''}
            </button>
            <button type="button" className="btn btn-soft btn-sm" disabled={busy} onClick={() => void exportReport()}>
              {tr(lang, '导出方案反馈报告', 'Export feedback report')}
            </button>
            <button
              type="button"
              className="btn btn-soft btn-sm"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  if (!activeWorkflowId) {
                    return;
                  }
                  const markdown = await orchApi.downloadAcceptanceOnePager(activeWorkflowId);
                  const workflow = workflows.find(w => w.id === activeWorkflowId);
                  saveTextFile(`一页纸验收报告-${workflow?.code ?? activeWorkflowId}.md`, markdown);
                }, tr(lang, '一页纸验收报告已导出', 'One-pager exported'))
              }
            >
              {tr(lang, '导出一页纸验收报告', 'Export acceptance one-pager')}
            </button>
            <button
              type="button"
              className="btn btn-soft btn-sm"
              disabled={busy}
              onClick={() =>
                void runAction(async () => {
                  if (!activeWorkflowId) {
                    return;
                  }
                  const report = await orchApi.scanInvalidations(activeWorkflowId, {
                    actor: reviewer,
                  });
                  setInvalidation({summary: report.summary, runs: report.runs});
                }, tr(lang, '变更失效传播已扫描并登记', 'Invalidation scanned and recorded'))
              }
            >
              {tr(lang, '扫描变更失效', 'Scan invalidation')}
            </button>
          </div>
          <div style={{display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap'}}>
            <input
              value={reviewer}
              onChange={event => setReviewer(event.target.value)}
              placeholder={tr(lang, '评审人', 'Reviewer')}
              style={{width: 180}}
            />
            <input
              value={note}
              onChange={event => setNote(event.target.value)}
              placeholder={tr(lang, '评审备注（写入审计）', 'Review note (audited)')}
              style={{flex: 1, minWidth: 240}}
            />
          </div>
        </div>
      )}

      {defects && (
        <div style={cardStyle}>
          <div style={{display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap'}}>
            <strong style={{fontSize: 15}}>
              {tr(lang, '执行期缺陷核销', 'Run defect ledger')}
            </strong>
            <span className="tag">
              {tr(lang, '第', 'round')} {defects.round} {tr(lang, '轮', '')}
            </span>
            <span className="tag tag-indigo">
              {tr(lang, '缺陷', 'defects')} {defects.total}
            </span>
            <span className="tag tag-amber">
              {tr(lang, '待核销', 'pending')} {defects.open + defects.dispatched}
            </span>
            <span className="tag tag-green">
              {tr(lang, '已核销', 'verified')} {defects.verified}
            </span>
            <span className="tag">
              {tr(lang, '豁免', 'waived')} {defects.waived}
            </span>
            <span className="tag tag-teal">
              {tr(lang, '核销率', 'closure')} {percent(defects.closureRate)}
            </span>
            <span className={defects.gate.pass ? 'tag tag-green' : 'tag tag-red'}>
              {defects.gate.pass
                ? tr(lang, '审校可关闭', 'Review closable')
                : tr(lang, '仍有阻塞缺陷', 'Blocking remains')}
            </span>
          </div>
          <p style={{fontSize: 12, color: 'var(--text-muted, #4b5563)', margin: '6px 0'}}>
            {defects.gate.reason}
            {' '}
            {tr(
              lang,
              '逐条核销：每条缺陷只派给责任节点局部返工，未受影响的分支不重跑。',
              'Per-item closure: each defect reworks only its owner node.',
            )}
          </p>
          {defects.perOwner.length > 0 && (
            <div style={{fontSize: 12, color: 'var(--text-muted, #4b5563)'}}>
              {tr(lang, '派单分布', 'Per owner')}：
              {defects.perOwner
                .map(row => `${row.nodeCode} ${row.verified}/${row.total}`)
                .join(' · ')}
            </div>
          )}
          <div style={{display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap'}}>
            <input
              value={waiveReason}
              onChange={event => setWaiveReason(event.target.value)}
              placeholder={tr(lang, '人工豁免理由（写入审计）', 'Waiver reason (audited)')}
              style={{flex: 1, minWidth: 260}}
            />
          </div>
          <table style={{width: '100%', fontSize: 12.5, borderCollapse: 'collapse', marginTop: 8}}>
            <thead>
              <tr style={{textAlign: 'left', color: 'var(--text-muted, #6b7280)'}}>
                <th style={{padding: '4px 6px', width: 96}}>{tr(lang, '编号', 'Bug')}</th>
                <th style={{padding: '4px 6px', width: 74}}>{tr(lang, '严重度', 'Sev')}</th>
                <th style={{padding: '4px 6px', width: 128}}>{tr(lang, '分类', 'Category')}</th>
                <th style={{padding: '4px 6px'}}>{tr(lang, '缺陷', 'Defect')}</th>
                <th style={{padding: '4px 6px', width: 96}}>{tr(lang, '责任节点', 'Owner')}</th>
                <th style={{padding: '4px 6px', width: 72}}>{tr(lang, '状态', 'Status')}</th>
                <th style={{padding: '4px 6px', width: 96}}>{tr(lang, '操作', 'Action')}</th>
              </tr>
            </thead>
            <tbody>
              {defects.defects.map(defect => (
                <tr key={defect.bugId} style={{borderTop: '1px solid var(--border-hairline)'}}>
                  <td style={{padding: '5px 6px'}} className="mono">{defect.bugId}</td>
                  <td style={{padding: '5px 6px'}}>
                    <span className={severityTagClass(
                      defect.severity === 'blocking'
                        ? 'blocking'
                        : defect.severity === 'major'
                          ? 'major'
                          : defect.severity === 'minor'
                            ? 'minor'
                            : 'suggestion',
                    )}>
                      {defect.severity}
                    </span>
                  </td>
                  <td style={{padding: '5px 6px'}}>{defect.category}</td>
                  <td style={{padding: '5px 6px'}}>
                    <span className="mono" style={{fontSize: 11.5}}>{defect.target}</span>{' '}
                    {defect.title}
                    {defect.attempts > 1 && (
                      <span className="tag tag-red" style={{marginLeft: 6}}>
                        {tr(lang, '复发', 'recurring')} ×{defect.attempts}
                      </span>
                    )}
                  </td>
                  <td style={{padding: '5px 6px'}} className="mono">
                    {defect.ownerNodeCode ?? '—'}
                  </td>
                  <td style={{padding: '5px 6px'}}>
                    <span className={statusTagClass(
                      defect.status === 'verified'
                        ? 'resolved'
                        : defect.status === 'waived'
                          ? 'stale'
                          : defect.status === 'dispatched'
                            ? 'accepted'
                            : 'open',
                    )}>
                      {defect.status}
                    </span>
                  </td>
                  <td style={{padding: '5px 6px'}}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy || defect.status === 'verified' || defect.status === 'waived'}
                      onClick={() => void waiveDefect(defect)}
                    >
                      {tr(lang, '人工豁免', 'Waive')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {invalidation && (
        <div style={cardStyle}>
          <div style={{display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap'}}>
            <strong style={{fontSize: 15}}>
              {tr(lang, '变更失效传播', 'Change invalidation')}
            </strong>
            <span className="tag tag-indigo">
              {tr(lang, '历史运行', 'runs')} {invalidation.runs.length}
            </span>
          </div>
          <p style={{fontSize: 12.5, margin: '6px 0', color: 'var(--text-muted, #4b5563)'}}>
            {invalidation.summary}
          </p>
          <p style={{fontSize: 12, margin: 0, color: 'var(--text-muted, #6b7280)'}}>
            {tr(
              lang,
              '需求或契约一改，旧产物不自动作废；这里按「当前方案 vs 运行时锁定的方案」逐项对齐，给出必须重跑的节点与可复用的节点。',
              'Requirements change, old artifacts do not expire by themselves. This compares the current plan against each run’s frozen plan.',
            )}
          </p>
        </div>
      )}

      {preview && preview.coverage.rows.length > 0 && (
        <div style={cardStyle}>
          <strong style={{fontSize: 15}}>{tr(lang, '需求覆盖矩阵', 'Requirement coverage matrix')}</strong>
          <table style={{width: '100%', fontSize: 12.5, borderCollapse: 'collapse', marginTop: 8}}>
            <thead>
              <tr style={{textAlign: 'left', color: 'var(--text-muted, #6b7280)'}}>
                <th style={{padding: '4px 6px'}}>{tr(lang, '需求', 'Requirement')}</th>
                <th style={{padding: '4px 6px', width: 56}}>{tr(lang, '优先级', 'Priority')}</th>
                <th style={{padding: '4px 6px'}}>{tr(lang, '承接节点', 'Nodes')}</th>
                <th style={{padding: '4px 6px'}}>{tr(lang, '验收', 'ACs')}</th>
                <th style={{padding: '4px 6px', width: 72}}>{tr(lang, '状态', 'Status')}</th>
              </tr>
            </thead>
            <tbody>
              {preview.coverage.rows.map(row => (
                <tr key={row.code} style={{borderTop: '1px solid var(--border-hairline)'}}>
                  <td style={{padding: '5px 6px'}}>
                    <span className="mono" style={{fontSize: 11.5}}>{row.code}</span> {row.title}
                  </td>
                  <td style={{padding: '5px 6px'}}>{row.priority}</td>
                  <td style={{padding: '5px 6px'}} className="mono">{row.nodeCodes.join(', ') || '—'}</td>
                  <td style={{padding: '5px 6px'}} className="mono">{row.acceptanceCodes.join(', ') || '—'}</td>
                  <td style={{padding: '5px 6px'}}>
                    <span className={row.covered ? 'tag tag-green' : 'tag tag-red'}>
                      {row.covered ? tr(lang, '已覆盖', 'Covered') : tr(lang, '未覆盖', 'Missing')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {preview && preview.findings.length > 0 && (
        <div style={cardStyle}>
          <strong style={{fontSize: 15}}>
            {tr(lang, '评审发现', 'Review findings')}（{preview.findings.length}）
          </strong>
          <div style={{display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8}}>
            {preview.findings.map(finding => (
              <div key={finding.id} style={{background: '#f9fafb', borderRadius: 8, padding: '8px 10px'}}>
                <div style={{display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap'}}>
                  <span className={severityTagClass(finding.severity)}>{finding.severity}</span>
                  <span className="tag">{CATEGORY_LABELS[finding.category][lang === 'ZH' ? 0 : 1]}</span>
                  <span className="mono" style={{fontSize: 11.5}}>{finding.target}</span>
                  <strong style={{fontSize: 13}}>{finding.title}</strong>
                </div>
                <div style={{fontSize: 12.5, marginTop: 4, color: 'var(--text-muted, #4b5563)'}}>
                  {finding.detail}
                </div>
                <div style={{fontSize: 12.5, marginTop: 2}}>
                  <strong>{tr(lang, '建议', 'Recommendation')}：</strong>
                  {finding.recommendation}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={cardStyle}>
        <div style={{display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap'}}>
          <strong style={{fontSize: 15}}>{tr(lang, '反馈清单', 'Feedback items')}</strong>
          <select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
            <option value="all">{tr(lang, '全部', 'All')}</option>
            <option value="open">{tr(lang, '待处理', 'Open')}</option>
            <option value="accepted">{tr(lang, '已接受', 'Accepted')}</option>
            <option value="resolved">{tr(lang, '已落地', 'Resolved')}</option>
            <option value="rejected">{tr(lang, '已驳回', 'Rejected')}</option>
          </select>
          <span className="tag">{visibleFeedback.length}</span>
        </div>

        <div style={{marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8}}>
          {visibleFeedback.length === 0 && (
            <div style={{fontSize: 12.5, color: 'var(--text-muted, #6b7280)'}}>
              {tr(lang, '暂无反馈条目：可先「生成正式评审」自动采纳评审发现，或在下方手工新增。', 'No feedback yet: run a formal review or add one below.')}
            </div>
          )}
          {visibleFeedback.map(item => (
            <div key={item.id} style={{border: '1px solid var(--border-hairline)', borderRadius: 8, padding: '8px 10px'}}>
              <div style={{display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap'}}>
                <span className={severityTagClass(item.severity)}>
                  {SEVERITY_LABELS[item.severity][lang === 'ZH' ? 0 : 1]}
                </span>
                <span className="tag">{CATEGORY_LABELS[item.category][lang === 'ZH' ? 0 : 1]}</span>
                <span className="tag">{item.origin}</span>
                <span className="mono" style={{fontSize: 11.5}}>{item.target || '—'}</span>
                <strong style={{fontSize: 13}}>{item.title}</strong>
                <span className={statusTagClass(item.status)}>
                  {STATUS_LABELS[item.status][lang === 'ZH' ? 0 : 1]}
                </span>
                {item.appliedReviewNo !== null && (
                  <span className="tag tag-green">#{item.appliedReviewNo}</span>
                )}
              </div>
              {item.detail && (
                <div style={{fontSize: 12, marginTop: 4, color: 'var(--text-muted, #4b5563)'}}>
                  {item.detail}
                </div>
              )}
              {item.recommendation && (
                <div style={{fontSize: 12, marginTop: 2}}>
                  <strong>{tr(lang, '建议', 'Suggestion')}：</strong>{item.recommendation}
                </div>
              )}
              {item.resolution && (
                <div style={{fontSize: 12, marginTop: 2, color: 'var(--text-muted, #0f766e)'}}>
                  {tr(lang, '处理结果', 'Resolution')}：{item.resolution}
                </div>
              )}
              <div style={{display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap'}}>
                <button type="button" className="btn btn-sm" disabled={busy || item.status === 'accepted'} onClick={() => void setStatus(item, 'accepted')}>
                  {tr(lang, '接受', 'Accept')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy || item.status === 'rejected'} onClick={() => void setStatus(item, 'rejected')}>
                  {tr(lang, '驳回', 'Reject')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy || item.status === 'resolved'} onClick={() => void setStatus(item, 'resolved')}>
                  {tr(lang, '标记已落地', 'Mark resolved')}
                </button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void setStatus(item, 'open')}>
                  {tr(lang, '重置为待处理', 'Reset to open')}
                </button>
              </div>
            </div>
          ))}
        </div>

        <div style={{marginTop: 14, borderTop: '1px solid var(--border-hairline)', paddingTop: 12}}>
          <strong style={{fontSize: 14}}>{tr(lang, '新增人工反馈', 'Add human feedback')}</strong>
          <div style={{display: 'grid', gridTemplateColumns: '160px 140px 180px', gap: 8, marginTop: 8}}>
            <select value={draftCategory} onChange={event => setDraftCategory(event.target.value as PlanFeedbackCategory)}>
              {(Object.keys(CATEGORY_LABELS) as PlanFeedbackCategory[]).map(category => (
                <option key={category} value={category}>
                  {CATEGORY_LABELS[category][lang === 'ZH' ? 0 : 1]}
                </option>
              ))}
            </select>
            <select value={draftSeverity} onChange={event => setDraftSeverity(event.target.value as PlanFeedbackSeverity)}>
              {(Object.keys(SEVERITY_LABELS) as PlanFeedbackSeverity[]).map(severity => (
                <option key={severity} value={severity}>
                  {SEVERITY_LABELS[severity][lang === 'ZH' ? 0 : 1]}
                </option>
              ))}
            </select>
            <input
              value={draftTarget}
              onChange={event => setDraftTarget(event.target.value)}
              placeholder={tr(lang, '对象（FR-03 / P2.T2 / graph）', 'Target (FR-03 / P2.T2 / graph)')}
            />
          </div>
          <input
            value={draftTitle}
            onChange={event => setDraftTitle(event.target.value)}
            placeholder={tr(lang, '反馈标题（必填）', 'Feedback title (required)')}
            style={{marginTop: 8, width: '100%'}}
          />
          <textarea
            value={draftDetail}
            onChange={event => setDraftDetail(event.target.value)}
            placeholder={tr(lang, '问题描述', 'Problem detail')}
            rows={2}
            style={{marginTop: 8, width: '100%'}}
          />
          <textarea
            value={draftRecommendation}
            onChange={event => setDraftRecommendation(event.target.value)}
            placeholder={tr(lang, '修改建议', 'Recommendation')}
            rows={2}
            style={{marginTop: 8, width: '100%'}}
          />
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void addFeedback()} style={{marginTop: 8}}>
            {tr(lang, '提交反馈', 'Submit feedback')}
          </button>
        </div>
      </div>
    </div>
  );
}
