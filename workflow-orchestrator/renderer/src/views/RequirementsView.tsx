import {formatDisplayValue} from '../i18n';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {
  campusDemo, dimensions, rolesDefault, type ApprovedRequirementsBaseline, type Artifact, type Intake,
  type Decision, type LocalConsensus, type DecisionInput, type Evaluation, type Issue, type Prd, type Proposal, type RunSummary, type RunView, type StartInput,
} from '../../../../requirements-engineering/src/contracts.ts';
import {renderPrd} from '../../../../requirements-engineering/src/markdown.ts';
import type {ModelProviderConfig, WorkspaceEntry} from '../../../src/shared/types';
import {orchApi} from '../api/client';
import {TwinGraphCanvas} from '../components/TwinGraphCanvas';
import {DesignStart} from '../components/DesignStart';
import {formatRunStatus, tr, type UiLang} from '../i18n';

const labels = (lang: UiLang): Record<DecisionInput['action'], string> => ({
  clarify: tr(lang, "提交澄清", "Submit clarification"), resolve_issue: tr(lang, "裁决议题", "Resolve issue"), approve: tr(lang, "批准方案", "Approve proposal"), conditional_approve: tr(lang, "附条件批准", "Approve with conditions"),
  release_conditions: tr(lang, "确认条件已满足", "Confirm conditions met"), request_changes: tr(lang, "退回修改", "Request changes"), confirm: tr(lang, "确认需求并发布基线", "Confirm requirements and publish baseline"),
  reject: tr(lang, "否决并结束", "Reject and end"), escalate: tr(lang, "移交人工处理", "Escalate to human"), retry_review: tr(lang, "退回整改并重新评价", "Request fixes and reevaluation"),
});
const gateTitles = (lang: UiLang): Record<NonNullable<RunView['gate']>['kind'], string> => ({
  clarification: tr(lang, "关键事实澄清", "Clarify key facts"),
  discussion: tr(lang, "讨论议题裁决", "Resolve discussion issues"),
  evaluation: tr(lang, "评价风险处置", "Handle evaluation risks"),
  approval: tr(lang, "建设方案审批", "Approve solution"),
  conditions: tr(lang, "批准条件核验", "Verify approval conditions"),
  confirmation: tr(lang, "最终需求确认", "Confirm final requirements"),
  limit: tr(lang, "返工上限处置", "Handle rework limit"),
});
const nodeLabels = (lang: UiLang): Record<string, string> => ({
  pending: tr(lang, "待执行", "Pending"), ready: tr(lang, "就绪", "Ready"), running: tr(lang, "运行中", "Running"), succeeded: tr(lang, "已完成", "Completed"), failed: tr(lang, "执行失败", "Failed"),
  skipped: tr(lang, "跳过", "Skipped"), waiting_human: tr(lang, "等待人工", "Waiting for human"), rewound: tr(lang, "返工", "Rework"), waived: tr(lang, "已豁免", "Waived"),
});
const verdicts = (lang: UiLang): Record<string, string> => ({
  pass: tr(lang, "通过", "Passed"), conditional_pass: tr(lang, "有条件通过", "Conditionally passed"), revision_required: tr(lang, "需要返工", "Rework required"), escalation: tr(lang, "需要人工介入", "Human intervention required"),
});
const issueLabels = (lang: UiLang): Record<Issue['state'], string> => ({
  open: tr(lang, "待讨论", "Open"), discussing: tr(lang, "讨论中", "Discussing"), resolved: tr(lang, "已形成候选方案", "Candidate ready"), blocked: tr(lang, "等待人工裁决", "Awaiting human decision"), escalated: tr(lang, "已由人工裁决", "Resolved by human"),
});

const blank: StartInput = {
  projectId: '', title: '', ideas: [''], background: '', problem: '', goals: '', constraints: '', preferences: '',
  documents: [], mode: 'live', providerId: '', model: '', roles: rolesDefault, maxDiscussionRounds: 2,
  maxRevisions: 3, parentBaselineId: '',
};

function download(markdown: string, name: string): void {
  const url = URL.createObjectURL(new Blob([markdown], {type: 'text/markdown;charset=utf-8'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function dataOf<T>(artifacts: Artifact[], kind: string): T | undefined {
  return artifacts.findLast(a => a.kind === kind)?.data as T | undefined;
}
function Details({title, data}: {title: string; data: unknown}) {
  return <details className="hama-details">
    <summary>{title}</summary>
    <pre>{JSON.stringify(data, null, 2)}</pre>
  </details>;
}

function IntakeForm({lang, providers, busy, onStart, history, initial}: {
  lang: UiLang; providers: readonly ModelProviderConfig[]; busy: boolean; onStart: (input: StartInput) => void;
  history: ApprovedRequirementsBaseline[];
  initial: StartInput | null;
}) {
  const extraFields = [['background', tr(lang, "背景", "Background")], ['problem', tr(lang, "待解决的问题", "Problem to solve")], ['goals', tr(lang, "预期目标", "Expected goals")],
  ['constraints', tr(lang, "已知约束", "Known constraints")], ['preferences', tr(lang, "用户偏好", "User preferences")]] as const;
  const [input, setInput] = useState(initial ?? blank);
  const [ideas, setIdeas] = useState(initial?.ideas.join('\n\n') ?? '');
  const [docs, setDocs] = useState(initial?.documents.map(d => `${d.title}\n${d.content}`).join('\n\n') ?? '');
  const validProviders = providers.filter(p => p.hasApiKey);
  const provider = validProviders.find(p => p.id === input.providerId);
  const set = <K extends keyof StartInput>(key: K, value: StartInput[K]) =>
    setInput(current => ({...current, [key]: value}));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onStart({...input, ideas: ideas.split(/\r?\n\s*\r?\n/).map(s => s.trim()).filter(Boolean),
      documents: docs.trim() ? [{title: tr(lang, "补充资料", "Additional context"), content: docs.trim()}] : []});
  };
  const parents = history.filter(row => row.projectId === input.projectId && row.mode === input.mode);
  return <form className="card hama-card hama-stack" onSubmit={submit}>
    <div className="hama-row">
      <h2>{tr(lang, "创建需求工程运行", "Create requirements run")}</h2>
      <button type="button" className="btn" onClick={() => {
        setInput(current => ({...current, ...campusDemo, projectId: 'campus-demo', mode: 'demo', parentBaselineId: ''}));
        setIdeas(campusDemo.ideas.join('\n\n'));
      }}>{tr(lang, "载入校园演示", "Load campus demo")}</button>
    </div>
    <div className="hama-fields">
      <label>{tr(lang, "项目 ID", "Project ID")}<input required pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" value={input.projectId}
        onChange={e => setInput(current => ({...current, projectId: e.target.value, parentBaselineId: ''}))} /></label>
      <label>{tr(lang, "项目名称", "Project name")}<input required value={input.title} onChange={e => set('title', e.target.value)} /></label>
      <label>{tr(lang, "运行模式", "Run mode")}<select value={input.mode} onChange={e => setInput(current => ({...current,
        mode: e.target.value === 'demo' ? 'demo' : 'live', parentBaselineId: ''}))}>
        <option value="live">{tr(lang, "真实模型", "Live model")}</option><option value="demo">{tr(lang, "校园演示（模拟智能体）", "Campus demo (simulated agents)")}</option>
      </select></label>
      <label>{tr(lang, "基线版本来源", "Source baseline version")}<select value={input.parentBaselineId} onChange={e => set('parentBaselineId', e.target.value)}>
        <option value="">{tr(lang, "首次建立基线", "Create first baseline")}</option>
        {parents.slice(0, 1).map(b => <option key={b.id} value={b.id}>v{b.revision} · {b.prd.title}</option>)}
      </select></label>
    </div>
    {input.mode === 'live' && <>
      <div className="hama-fields">
        <label>{tr(lang, "模型提供商", "Model provider")}<select required value={input.providerId} onChange={e => set('providerId', e.target.value)}>
          <option value="">{tr(lang, "选择已配置提供商", "Select a configured provider")}</option>
          {validProviders.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label>{tr(lang, "模型 ID", "Model ID")}<input required value={input.model} onChange={e => set('model', e.target.value)} list="hama-models" />
          <datalist id="hama-models">{provider?.models.map(m => <option key={m.id} value={m.id} />)}</datalist>
        </label>
      </div>
      {validProviders.length === 0 && <p className="hama-muted">{tr(lang, "请先在「基础设施与模型池」配置模型提供商密钥。", "Configure a provider API key in Infra & Models first.")}</p>}
    </>}
    <label>{tr(lang, "初始想法", "Initial ideas")}<textarea required rows={4} value={ideas} onChange={e => setIdeas(e.target.value)}
      placeholder={tr(lang, "描述你的想法，多个想法用空行分隔。", "Describe your ideas. Separate multiple ideas with a blank line.")} /></label>
    <details className="hama-details">
      <summary>{tr(lang, "背景、补充资料与运行设置", "Background, context and run settings")}</summary>
      <div className="hama-fields">
        {extraFields.map(([key,label]) => <label key={key}>{label}
          <textarea rows={2} value={input[key]} onChange={e => set(key, e.target.value)} /></label>)}
        <label>{tr(lang, "补充文档内容", "Additional document content")}<textarea rows={2} value={docs} onChange={e => setDocs(e.target.value)} /></label>
        <label>{tr(lang, "单议题讨论轮次上限", "Maximum discussion rounds per issue")}<input type="number" min="1" max="5" required value={input.maxDiscussionRounds}
          onChange={e => set('maxDiscussionRounds', e.target.valueAsNumber)} /></label>
        <label>{tr(lang, "方案及产品需求文档返工总上限", "Maximum total proposal and PRD reworks")}<input type="number" min="0" max="5" required value={input.maxRevisions}
          onChange={e => set('maxRevisions', e.target.valueAsNumber)} /></label>
      </div>
      <h3>{tr(lang, "讨论角色", "Discussion roles")}</h3>
      {input.roles.map((role, i) => <div className="hama-role" key={i}>
        <label>ID<input aria-label={tr(lang, `角色 ${i + 1} ID`, `Role ${i + 1} ID`)} required value={role.id}
          onChange={e => set('roles', input.roles.map((r, j) => j === i ? {...r, id: e.target.value} : r))} /></label>
        <label>{tr(lang, "名称", "Name")}<input required value={role.name}
          onChange={e => set('roles', input.roles.map((r, j) => j === i ? {...r, name: e.target.value} : r))} /></label>
        <label>{tr(lang, "职责", "Responsibilities")}<input required value={role.instructions}
          onChange={e => set('roles', input.roles.map((r, j) => j === i ? {...r, instructions: e.target.value} : r))} /></label>
        <button type="button" className="btn" disabled={input.roles.length <= 2}
          onClick={() => set('roles', input.roles.filter((_, j) => j !== i))}>{tr(lang, "移除", "Remove")}</button>
      </div>)}
      <button type="button" className="btn" disabled={input.roles.length >= 10}
        onClick={() => set('roles', [...input.roles, {id: '', name: '', instructions: ''}])}>{tr(lang, "添加角色", "Add role")}</button>
    </details>
    <button type="submit" className="btn btn-primary hama-start" disabled={busy || (input.mode === 'live' && !provider)}>
      {tr(lang, "启动 HAMA-Loop", "Start HAMA-Loop")}</button>
  </form>;
}

function GateForm({lang, gate, view, disabled, submit}: {
  lang: UiLang; gate: NonNullable<RunView['gate']>; view: RunView; disabled: boolean; submit: (body: DecisionInput) => void;
}) {
  const [actor, setActor] = useState(view.decisions.at(-1)?.actor ?? '');
  const [action, setAction] = useState<DecisionInput['action'] | ''>('');
  const [feedback, setFeedback] = useState('');
  const [scope, setScope] = useState<DecisionInput['scope']>('local');
  const [issueIds, setIssueIds] = useState<string[]>([]);
  const board = dataOf<{issues: Issue[]}>(view.artifacts, 'issue_board');
  const target = view.artifacts.find(a => a.id === gate.target.id);
  const questions = gate.kind === 'clarification' ? (target?.data as {intake: Intake} | undefined)?.intake.questions : undefined;
  const proposal = dataOf<Proposal>(view.artifacts, 'proposal');
  const latestProposal = view.artifacts.findLast(a => a.kind === 'proposal');
  const currentEvaluations = view.artifacts.filter(a => a.kind === 'evaluation' &&
    (a.data as {proposal?: {id: string}}).proposal?.id === latestProposal?.id);
  const findings = currentEvaluations.flatMap(a => {
    const review = (a.data as {review: Evaluation}).review;
    const dimension = dimensions[a.subject as keyof typeof dimensions];
    return review.findings.map(f => ({...f, dimension: dimension?.name ?? a.subject}));
  });
  const needsFeedback = action !== 'approve' && action !== 'confirm';
  const canSelectIssues = (action === 'request_changes' && (gate.kind !== 'confirmation' || scope === 'proposal')) || action === 'retry_review';
  const toggleIssue = (id: string, checked: boolean) => setIssueIds(current =>
    checked ? [...new Set([...current, id])] : current.filter(value => value !== id));
  return <form className="card hama-card hama-stack hama-gate" onSubmit={event => {
    event.preventDefault();
    if (action) submit({actor, feedback, action, scope, issueIds,
      targetId: gate.target.id, targetHash: gate.target.hash});
  }}>
    <div className="hama-row"><h2>{gateTitles(lang)[gate.kind]}</h2><span className="tag tag-amber">v{gate.target.revision}</span></div>
    <p>{gate.question}</p>
    {questions && <ul>{questions.filter(row => row.critical).map(row =>
      <li key={row.id}>{row.question} {row.reason}</li>)}</ul>}
    {gate.kind === 'conditions' && <p>{tr(lang, "待处理条件：", "Pending conditions: ")}{view.decisions.findLast(d =>
      d.targetId === gate.target.id && d.action === 'conditional_approve')?.feedback}</p>}

    {proposal && <section className="hama-feedback-context">
      <div className="hama-row"><h3>{tr(lang, '本轮候选方案', 'Current candidate proposal')}</h3>
        {latestProposal && <span className="tag">v{latestProposal.revision}</span>}</div>
      <p>{proposal.summary}</p>
      {proposal.goals.length > 0 && <div><strong>{tr(lang, '目标', 'Goals')}</strong><ul>{proposal.goals.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
      {proposal.approach.length > 0 && <div><strong>{tr(lang, '技术 / 实施路径', 'Approach')}</strong><ul>{proposal.approach.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
      {proposal.scope.length > 0 && <div><strong>{tr(lang, '方案范围', 'Scope')}</strong><ul>{proposal.scope.map(item =>
        <li key={item.key}><b>{item.title}</b> · {item.decision}</li>)}</ul></div>}
      {(proposal.risks.length > 0 || proposal.unresolved.length > 0) && <div className="hama-proposals">
        {proposal.risks.length > 0 && <div><strong>{tr(lang, '已识别风险', 'Identified risks')}</strong><ul>{proposal.risks.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
        {proposal.unresolved.length > 0 && <div><strong>{tr(lang, '未决事项', 'Open questions')}</strong><ul>{proposal.unresolved.map((item, i) => <li key={i}>{item}</li>)}</ul></div>}
      </div>}
    </section>}

    {findings.length > 0 && <section className="hama-feedback-context">
      <div className="hama-row"><h3>{tr(lang, '本轮评价与修改建议', 'Evaluation findings and recommendations')}</h3>
        <span className="tag">{findings.length} {tr(lang, '项发现', 'findings')}</span></div>
      {findings.map((finding, index) => <article className="hama-finding" key={`${finding.dimension}-${index}`}>
        <div className="hama-row"><strong>{finding.problem}</strong><span className={`tag ${['blocking', 'veto'].includes(finding.severity) ? 'tag-amber' : ''}`}>{formatDisplayValue(lang, finding.severity)}</span></div>
        <p className="hama-muted">{finding.dimension} · {formatDisplayValue(lang, finding.category)}</p>
        <p>{finding.reason}</p>
        {finding.evidence.length > 0 && <p><strong>{tr(lang, '证据：', 'Evidence: ')}</strong>{finding.evidence.join('、')}</p>}
        <p><strong>{tr(lang, '修改建议：', 'Recommendation: ')}</strong>{finding.recommendation}</p>
        {finding.owner && <p className="hama-muted">{tr(lang, '建议责任方：', 'Suggested owner: ')}{finding.owner}{finding.verification ? ` · ${tr(lang, '验证方式：', 'Verification: ')}${finding.verification}` : ''}</p>}
      </article>)}
    </section>}

    {target && <Details title={tr(lang, "查看此审批绑定的工件原始数据", "Inspect raw artifact bound to this approval")} data={target.data} />}
    <div className="hama-fields">
      <label>{tr(lang, "审批人", "Reviewer")}<input required maxLength={120} value={actor} onChange={event => setActor(event.target.value)} /></label>
      <label>{tr(lang, "决定", "Decision")}<select required value={action} onChange={event => {setAction(event.target.value as DecisionInput['action']); setIssueIds([]);}}>
        <option value="">{tr(lang, "选择决定", "Select a decision")}</option>
        {gate.options.map(option => <option key={option} value={option}>{labels(lang)[option]}</option>)}
      </select></label>
      {gate.kind === 'confirmation' && action === 'request_changes' && <label>{tr(lang, "变更范围", "Change scope")}<select value={scope}
        onChange={event => {setScope(event.target.value as DecisionInput['scope']); setIssueIds([]);}}>
        <option value="local">{tr(lang, "局部文字或验收", "Local wording or acceptance criteria")}</option><option value="proposal">{tr(lang, "方案方向或重大约束", "Solution direction or major constraints")}</option>
      </select></label>}
    </div>
    {canSelectIssues && board && <fieldset className="hama-issue-picker">
      <legend>{tr(lang, '选择需要处理的议题（可多选）', 'Select issues to address (multiple)')}</legend>
      <p className="hama-muted">{tr(lang, '不选择议题时，系统沿用现有逻辑，根据评价建议或全量讨论确定返工范围。', 'If no issue is selected, the existing workflow determines the rework scope from review suggestions or all issues.')}</p>
      <div className="hama-issue-options">{board.issues.map(row => <label key={row.id} className="hama-issue-option">
        <input type="checkbox" checked={issueIds.includes(row.id)} onChange={event => toggleIssue(row.id, event.target.checked)} />
        <span><strong>{row.title}</strong><small>{issueLabels(lang)[row.state]} · {row.owner}</small></span>
      </label>)}</div>
      {issueIds.length > 0 && <button type="button" className="btn" onClick={() => setIssueIds([])}>{tr(lang, '清空选择', 'Clear selection')} ({issueIds.length})</button>}
    </fieldset>}
    <label>{needsFeedback ? tr(lang, "整体修改意见 / 原因 / 答复或核验证据", "Overall revision instructions / reason / response or verification evidence") : tr(lang, "审批意见（可选）", "Approval feedback (optional)")}
      <textarea rows={4} value={feedback} required={needsFeedback} maxLength={6000} onChange={e => setFeedback(e.target.value)}
        placeholder={tr(lang, '请明确指出需要修改什么、期望达到什么结果，以及不能改变的约束。', 'Describe what should change, the expected outcome, and constraints that must remain unchanged.')} />
    </label>
    <div className="hama-row hama-feedback-footer">
      <p className="hama-muted">{tr(lang, '提交后将沿用现有返工流程，反馈会进入后续 Agent 的上下文。', 'After submission, feedback enters the existing rework flow and is passed into subsequent Agent context.')}</p>
      <button className="btn btn-primary hama-start" disabled={disabled || !action || (needsFeedback && !feedback.trim())}>{tr(lang, "提交人工决定", "Submit human decision")}</button>
    </div>
  </form>;
}

type RoleDraft = {roleId: string; proposal: string; rationale: string; assumptions: string[]; sources: string[]};
type DiscussionData = {round: number; issueId: string; proposals: {id: string};
  critiques: Array<{roleId: string; objections: Array<{roleId: string; issue: string; reason: string; suggestion: string}>}>;
  conclusion: LocalConsensus};

function Discussions({view, lang}: {view: RunView; lang: UiLang}) {
  const {artifacts, decisions, input} = view;
  const board = dataOf<{issues: Issue[]}>(artifacts, 'issue_board');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [step, setStep] = useState<number | null>(null);
  const rounds = artifacts.filter(a => a.kind === 'discussion') as Artifact<DiscussionData>[];
  const visible = step === null ? rounds : rounds.slice(0, step);
  const roleName = (id: string) => input.roles.find(r => r.id === id)?.name ?? id;
  const stateName = (state: Issue['state']) => issueLabels(lang)[state];
  const sources = dataOf<{source: Array<{id: string; text: string}>}>(artifacts, 'intake')?.source ?? [];
  const decisionCard = (d: Decision) => <article className="hama-finding" key={d.id}>
    <strong>{d.actor} · {gateTitles(lang)[d.gateKind]} · {labels(lang)[d.action]}</strong>
    <p>{new Date(d.decidedAt).toLocaleString()} · {d.targetId} / v{d.targetRevision}</p>
    <p>{d.feedback || tr(lang, '无补充意见', 'No additional feedback')}</p>
    <Details title={tr(lang, '查看人工决定 JSON', 'Inspect decision JSON')} data={d} />
  </article>;
  if (!board) return null;
  return <section className="card hama-card hama-stack" aria-label={tr(lang, '多角色讨论过程', 'Multi-role discussion')}>
    <div className="hama-row">
      <h2>{tr(lang, '多角色讨论 · 议题 × 轮次', 'Multi-role discussion · Issue × Round')}</h2>
      <div className="hama-actions">
        <button className="btn" disabled={!rounds.length} onClick={() => setStep(1)}>{tr(lang, '分步回看', 'Review step by step')}</button>
        {step !== null && <>
          <span>{step} / {rounds.length}</span>
          <button className="btn" disabled={step <= 1} onClick={() => setStep(step - 1)}>{tr(lang, '上一轮', 'Previous round')}</button>
          <button className="btn" disabled={step >= rounds.length} onClick={() => setStep(step + 1)}>{tr(lang, '下一轮', 'Next round')}</button>
          <button className="btn" onClick={() => setStep(null)}>{tr(lang, '回到实时', 'Back to live')}</button>
        </>}
      </div>
    </div>
    <p className="hama-muted">{tr(lang, '实时工件按议题归档。展开角色卡片查看原始提案；历史回看不影响上方人工门禁。', 'Live artifacts grouped by issue. Expand a role card to inspect its proposal. Reviewing history does not change the human gate above.')}</p>
    {board.issues.map(issue => {
      const history = visible.filter(a => a.subject === issue.id);
      const states = artifacts.filter(a => a.kind === 'issue_board').flatMap(a => {
        const item = (a.data as {issues: Issue[]}).issues.find(i => i.id === issue.id);
        return item ? [item.state] : [];
      }).filter((v, i, a) => i === 0 || v !== a[i - 1]);
      return <details key={issue.id} className="hama-details" open={expanded[issue.id] ?? true}
        onToggle={e => {const open = e.currentTarget.open; setExpanded(prev => prev[issue.id] === open ? prev : {...prev, [issue.id]: open});}}>
        <summary>{issue.title} <span className={`tag ${issue.state === 'blocked' ? 'tag-amber' : 'tag-green'}`}>
          {stateName(issue.state)} · {issue.round} {tr(lang, '轮', 'rounds')}</span></summary>
        <p className="hama-muted">{tr(lang, '责任角色', 'Owner')}: {roleName(issue.owner)} · {tr(lang, '状态轨迹', 'State history')}: {states.map(stateName).join(' → ')}</p>
        {issue.pendingDecisionBy && <p>{tr(lang, '等待裁决', 'Awaiting decision')}: {issue.pendingDecisionBy}</p>}
        {issue.convergence && <p className="hama-muted">
          {tr(lang, '收敛控制', 'Convergence')}: {
            issue.convergence.reason === 'core_goal_satisfied' ? tr(lang, '核心目标已满足', 'Core goal satisfied')
              : issue.convergence.reason === 'explicit_blocker' ? tr(lang, '存在明确阻断项', 'Explicit blocker')
              : issue.convergence.reason === 'discussion_budget_exhausted' ? tr(lang, '讨论轮数已达上限', 'Discussion budget exhausted')
              : issue.convergence.reason === 'no_substantive_progress' ? tr(lang, '连续讨论无实质进展', 'No substantive progress')
              : tr(lang, '继续讨论', 'Discussion continues')
          } · {tr(lang, '停滞轮数', 'Stagnant rounds')}: {issue.convergence.stagnantRounds}
        </p>}
        {issue.blockers.map((b, i) => <p className="hama-finding" key={i}>{b}</p>)}
        {history.map((artifact, index) => {
          const d = artifact.data;
          const proposal = artifacts.find(a => a.id === d.proposals.id) as Artifact<{drafts: RoleDraft[]}> | undefined;
          const previous = history[index - 1]?.data.conclusion.candidate;
          return <details className="hama-details hama-round" key={artifact.id}
            open={expanded[artifact.id] ?? index === history.length - 1}
            onToggle={e => {const open = e.currentTarget.open; setExpanded(prev => prev[artifact.id] === open ? prev : {...prev, [artifact.id]: open});}}>
            <summary>{tr(lang, '第', 'Round')} {d.round} {tr(lang, '轮', '')} · {stateName(d.conclusion.state)} · {new Date(artifact.createdAt).toLocaleTimeString()}</summary>
            <div className="hama-proposals">{proposal?.data.drafts.map(draft => <article className="hama-finding" key={draft.roleId}>
              <details className="hama-details"><summary>{roleName(draft.roleId)} · {tr(lang, '提案', 'Proposal')}</summary>
                <pre>{JSON.stringify(draft, null, 2)}</pre></details>
              <p><strong>{tr(lang, '方案', 'Proposal')}: </strong>{draft.proposal}</p>
              <p><strong>{tr(lang, '理由', 'Rationale')}: </strong>{draft.rationale}</p>
              <p><strong>{tr(lang, '依据来源', 'Sources')}: </strong>{draft.sources.map(id => `${id}: ${sources.find(s => s.id === id)?.text ?? id}`).join('；')}</p>
              <p><strong>{tr(lang, '待确认假设', 'Assumptions')}: </strong>{draft.assumptions.join('；') || tr(lang, '无', 'None')}</p>
            </article>)}</div>
            <h3>{tr(lang, '交叉质疑', 'Cross-role critiques')}</h3>
            {d.critiques.map(c => <div key={c.roleId}>
              {c.objections.length === 0 && <p>{roleName(c.roleId)}: {tr(lang, '无具体质疑', 'No specific objections')}</p>}
              {c.objections.map((o, i) => <article className="hama-finding" key={i}>
                <strong>{roleName(c.roleId)} → {roleName(o.roleId)}: {o.issue}</strong>
                <p>{tr(lang, '原因', 'Reason')}: {o.reason}</p><p>{tr(lang, '建议', 'Suggestion')}: {o.suggestion}</p>
              </article>)}
            </div>)}
            <div className="hama-consensus">
              <h3>{tr(lang, '本轮共识候选', 'Consensus candidate')} · {stateName(d.conclusion.state)}</h3>
              <p>{d.conclusion.candidate || tr(lang, '尚无候选方案', 'No candidate yet')}</p>
              <p>{d.conclusion.rationale}</p>
              <p>{tr(lang, '阻塞项', 'Blockers')}: {d.conclusion.blockers.join('；') || tr(lang, '无', 'None')}</p>
              {previous !== undefined && <div><strong>{previous === d.conclusion.candidate ? tr(lang, '候选方案未变', 'Candidate unchanged') : tr(lang, '候选方案已更新', 'Candidate updated')}</strong>
                {previous !== d.conclusion.candidate && <p>{tr(lang, '上一轮', 'Previous')}: {previous}</p>}</div>}
              {d.conclusion.rejected.map((r, i) => <p key={i}>{tr(lang, '未采纳', 'Not adopted')}: {r.opinion} — {r.reason}</p>)}
            </div>
            <Details title={tr(lang, '查看本轮完整工件 JSON', 'Inspect full round artifacts JSON')} data={{discussion: artifact, proposals: proposal}} />
          </details>;
        })}
        {decisions.filter(d => d.gateKind === 'discussion' && (d.issueIds.includes(issue.id) ||
          (artifacts.find(a => a.id === d.targetId)?.data as {issues?: Issue[]})?.issues?.some(i => i.id === issue.id && i.state === 'blocked'))).map(decisionCard)}
      </details>;
    })}
    <h3>{tr(lang, '人工裁决与审批', 'Human decisions & approvals')}</h3>
    {decisions.map(decisionCard)}
    <h3>{tr(lang, '返工回路', 'Rework loops')}</h3>
    {artifacts.filter(a => a.kind === 'rework').map(a => {
      const r = a.data as {loop: string; round: number; reason: string; actor: string; target: string; issueIds: string[]};
      return <article key={a.id} className="hama-finding"><strong>{r.loop} · {tr(lang, '回路', 'loop')} · {r.actor} → {r.target}</strong>
        <p>{r.reason}</p><p>{r.issueIds.join(', ') || tr(lang, '全部议题 / 当前方案', 'All issues / current proposal')} · {new Date(a.createdAt).toLocaleString()}</p>
        <Details title={tr(lang, '返工前后工件', 'Rework artifacts before / after')} data={{before: a,
          results: artifacts.filter(result => result.kind === 'rework_result' && (result.data as {trigger?: {id: string}}).trigger?.id === a.id)}} />
      </article>;
    })}
    {!artifacts.some(a => a.kind === 'rework') && <p className="hama-muted">{tr(lang, '当前没有返工记录', 'No rework recorded')}</p>}
    <Details title={tr(lang, '依赖关系图与冲突', 'Dependencies & conflicts')} data={dataOf(artifacts, 'dependency_map')} />
  </section>;
}


type ProposalSectionKey = keyof Proposal;
const proposalSections: Array<{key: ProposalSectionKey; zh: string; en: string}> = [
  {key: 'summary', zh: '方案摘要', en: 'Summary'},
  {key: 'goals', zh: '目标', en: 'Goals'},
  {key: 'approach', zh: '技术 / 实施路径', en: 'Approach'},
  {key: 'scope', zh: '方案范围', en: 'Scope'},
  {key: 'outOfScope', zh: '范围外事项', en: 'Out of scope'},
  {key: 'constraints', zh: '约束条件', en: 'Constraints'},
  {key: 'tradeoffs', zh: '权衡取舍', en: 'Trade-offs'},
  {key: 'risks', zh: '风险', en: 'Risks'},
  {key: 'unresolved', zh: '未决事项', en: 'Open questions'},
  {key: 'businessRules', zh: '业务规则', en: 'Business rules'},
  {key: 'externalDependencies', zh: '外部依赖', en: 'External dependencies'},
];

type ProposalChange = {status: 'added' | 'removed' | 'changed'; before: string; after: string};
function proposalValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value, null, 2);
}
function compareProposalValue(before: unknown, after: unknown): ProposalChange[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const beforeCounts = new Map<string, number>();
    const afterCounts = new Map<string, number>();
    before.forEach(value => {const key = proposalValue(value); beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);});
    after.forEach(value => {const key = proposalValue(value); afterCounts.set(key, (afterCounts.get(key) ?? 0) + 1);});
    const removed: string[] = [];
    const added: string[] = [];
    for (const [key, count] of beforeCounts) {
      for (let i = 0; i < Math.max(0, count - (afterCounts.get(key) ?? 0)); i++) removed.push(key);
    }
    for (const [key, count] of afterCounts) {
      for (let i = 0; i < Math.max(0, count - (beforeCounts.get(key) ?? 0)); i++) added.push(key);
    }
    return [
      ...removed.map(value => ({status: 'removed' as const, before: value, after: ''})),
      ...added.map(value => ({status: 'added' as const, before: '', after: value})),
    ];
  }
  return [{status: 'changed', before: proposalValue(before), after: proposalValue(after)}];
}

function ProposalComparison({artifacts, lang}: {artifacts: Artifact[]; lang: UiLang}) {
  const proposals = artifacts.filter(a => a.kind === 'proposal') as Artifact<Proposal>[];
  const latest = proposals.at(-1);
  const previous = proposals.slice(0, -1);
  const [baselineId, setBaselineId] = useState('');
  useEffect(() => {
    if (previous.length && !previous.some(item => item.id === baselineId)) {
      setBaselineId(previous.at(-1)!.id);
    }
  }, [latest?.id, previous.length, baselineId]);
  if (!latest || previous.length === 0) return null;
  const baseline = previous.find(item => item.id === baselineId) ?? previous.at(-1)!;
  const oldProposal = baseline.data;
  const newProposal = latest.data;
  const changes = proposalSections.map(section => ({
    ...section,
    entries: compareProposalValue(oldProposal[section.key], newProposal[section.key]),
  })).filter(section => section.entries.length > 0);
  const counts = changes.reduce((total, section) => {
    for (const entry of section.entries) total[entry.status]++;
    return total;
  }, {added: 0, removed: 0, changed: 0});
  return <section className="hama-version-compare">
    <div className="hama-row">
      <div>
        <h3>{tr(lang, '方案版本差异', 'Proposal version comparison')}</h3>
        <p className="hama-muted">{tr(lang, '逐项比较候选方案内容，确认本轮反馈是否落实。', 'Compare proposal sections to verify whether the latest feedback was addressed.')}</p>
      </div>
      <label className="hama-version-select">{tr(lang, '对比基准', 'Compare against')}
        <select value={baseline.id} onChange={event => setBaselineId(event.target.value)}>
          {previous.map(item => <option key={item.id} value={item.id}>
            {`v${item.revision} · ${new Date(item.createdAt).toLocaleString()}`}
          </option>)}
        </select>
      </label>
    </div>
    <div className="hama-version-summary">
      <span className="tag">{`v${baseline.revision} → v${latest.revision}`}</span>
      <span className="tag tag-green">{tr(lang, `新增 ${counts.added}`, `Added ${counts.added}`)}</span>
      <span className="tag tag-amber">{tr(lang, `移除 ${counts.removed}`, `Removed ${counts.removed}`)}</span>
      <span className="tag">{tr(lang, `变更 ${counts.changed}`, `Changed ${counts.changed}`)}</span>
    </div>
    {changes.length === 0 ? <p className="hama-muted">{tr(lang, '两个版本的方案内容完全一致。', 'The two proposal versions are identical.')}</p> :
      changes.map(section => <article className="hama-version-section" key={section.key}>
        <h4>{lang === 'ZH' ? section.zh : section.en}</h4>
        {section.entries.map((entry, index) => <div className="hama-version-change" key={`${entry.status}-${index}`}>
          <span className={`hama-change-label is-${entry.status}`}>
            {entry.status === 'added' ? tr(lang, '新增', 'Added') : entry.status === 'removed' ? tr(lang, '移除', 'Removed') : tr(lang, '修改前', 'Before')}
          </span>
          {entry.status !== 'added' && <pre>{entry.before}</pre>}
          {entry.status === 'changed' && <span className="hama-change-label is-added">{tr(lang, '修改后', 'After')}</span>}
          {entry.status !== 'removed' && <pre>{entry.after}</pre>}
        </div>)}
      </article>)}
  </section>;
}


function FeedbackTrace({view, lang}: {view: RunView; lang: UiLang}) {
  const reworkDecisions = view.decisions.filter(d => ['request_changes', 'retry_review'].includes(d.action));
  const proposals = view.artifacts.filter(a => a.kind === 'proposal') as Artifact<Proposal>[];
  if (reworkDecisions.length === 0) return null;
  const rows = reworkDecisions.map(decision => {
    const next = proposals.find(p =>
      new Date(p.createdAt).getTime() >= new Date(decision.decidedAt).getTime());
    const linked = next ? next.data.scope.flatMap(item => item.issueIds) : [];
    const matched = decision.issueIds.filter(issueId => linked.includes(issueId));
    const state = !next ? 'pending' : decision.issueIds.length === 0 ? 'manual' :
      matched.length === decision.issueIds.length ? 'linked' : matched.length > 0 ? 'partial' : 'unlinked';
    return {decision, next, matched, state};
  });
  const stateText: Record<string, [string, string]> = {
    pending: ['尚无后续方案', 'No follow-up proposal yet'],
    manual: ['需人工核验（未指定议题）', 'Manual review needed (no issues selected)'],
    linked: ['所选议题均关联到后续方案', 'All selected issues linked to follow-up proposal'],
    partial: ['部分议题关联到后续方案', 'Some selected issues linked to follow-up proposal'],
    unlinked: ['未发现所选议题关联', 'No selected issue links found'],
  };
  return <section className="card hama-card hama-stack hama-p2-panel">
    <div className="hama-row"><h2>{tr(lang, '反馈落实追踪', 'Feedback fulfillment tracking')}</h2>
      <span className="tag">{rows.length} {tr(lang, '条返工反馈', 'rework decisions')}</span></div>
    <p className="hama-muted">{tr(lang,
      '根据人工决定与后续方案的议题关联自动追踪。议题关联不代表反馈已被完整采纳，请结合版本差异人工核验。',
      'Automatically tracks issue links between human rework decisions and later proposals. Issue linkage does not prove that feedback was fully implemented; verify it against the version diff.')}</p>
    {rows.map(({decision, next, matched, state}) => <article className="hama-p2-row" key={decision.id}>
      <div className="hama-row">
        <strong>{labels(lang)[decision.action]} · {decision.gateKind === 'confirmation' ? 'PRD' : tr(lang, '方案', 'Proposal')} v{decision.targetRevision}</strong>
        <span className={`tag ${state === 'linked' ? 'tag-green' : state === 'unlinked' ? 'tag-amber' : ''}`}>
          {tr(lang, stateText[state]?.[0] ?? '待核验', stateText[state]?.[1] ?? 'Pending review')}
        </span>
      </div>
      <p className="hama-muted">{decision.actor} · {new Date(decision.decidedAt).toLocaleString()}</p>
      <p>{decision.feedback || tr(lang, '未填写文字反馈', 'No written feedback')}</p>
      {decision.issueIds.length > 0 && <p className="hama-muted">
        {tr(lang, '指定议题：', 'Selected issues: ')}{decision.issueIds.join('、')}
        {next && ` · ${tr(lang, '已关联：', 'Linked: ')}${matched.join('、') || tr(lang, '无', 'None')}`}
      </p>}
      <p className="hama-muted">{next
        ? tr(lang, `对应后续方案：v${next.revision}（${new Date(next.createdAt).toLocaleString()}）`,
          `Follow-up proposal: v${next.revision} (${new Date(next.createdAt).toLocaleString()})`)
        : tr(lang, '尚未生成高于目标版本的后续方案。', 'No proposal newer than the target revision has been generated yet.')}</p>
    </article>)}
  </section>;
}

function EvaluationTrend({artifacts, lang}: {artifacts: Artifact[]; lang: UiLang}) {
  const proposals = artifacts.filter(a => a.kind === 'proposal') as Artifact<Proposal>[];
  const rows = proposals.map(proposal => {
    const reports = artifacts.filter(a => a.kind === 'evaluation' &&
      (a.data as {proposal?: {id: string}}).proposal?.id === proposal.id);
    const reviews = reports.map(a => (a.data as {review: Evaluation}).review);
    return {
      proposal, reviewers: reviews.length,
      findings: reviews.reduce((sum, review) => sum + review.findings.length, 0),
      blocking: reviews.reduce((sum, review) => sum + review.findings.filter(f =>
        ['blocking', 'veto'].includes(f.severity)).length, 0),
      verdicts: reviews.map(review => review.verdict),
    };
  }).filter(row => row.reviewers > 0);
  if (rows.length === 0) return null;
  const latest = rows.at(-1)!;
  const previous = rows.at(-2);
  const delta = (value: number, old: number) => value - old;
  return <section className="card hama-card hama-stack hama-p2-panel">
    <div className="hama-row"><h2>{tr(lang, '多角色评价变化', 'Evaluation trend')}</h2>
      <span className="tag">{rows.length} {tr(lang, '个已评价版本', 'reviewed versions')}</span></div>
    {previous && <div className="hama-version-summary">
      <span className="tag">{`v${previous.proposal.revision} → v${latest.proposal.revision}`}</span>
      <span className={`tag ${delta(latest.blocking, previous.blocking) < 0 ? 'tag-green' : delta(latest.blocking, previous.blocking) > 0 ? 'tag-amber' : ''}`}>
        {tr(lang, '阻断/否决发现变化：', 'Blocking/veto findings: ')}{delta(latest.blocking, previous.blocking) > 0 ? '+' : ''}{delta(latest.blocking, previous.blocking)}
      </span>
      <span className="tag">{tr(lang, '全部发现变化：', 'All findings: ')}{delta(latest.findings, previous.findings) > 0 ? '+' : ''}{delta(latest.findings, previous.findings)}</span>
    </div>}
    <p className="hama-muted">{tr(lang,
      '发现数量减少不必然代表质量提升；需同时查看评价结论、问题内容及版本差异。',
      'Fewer findings do not necessarily mean better quality; review verdicts, finding details and version diffs together.')}</p>
    <div className="hama-p2-table">
      {rows.map(row => <div className="hama-p2-metric" key={row.proposal.id}>
        <strong>v{row.proposal.revision}</strong>
        <span>{tr(lang, '评价角色', 'Reviews')}: {row.reviewers}</span>
        <span>{tr(lang, '发现总数', 'Findings')}: {row.findings}</span>
        <span>{tr(lang, '阻断/否决', 'Blocking/veto')}: {row.blocking}</span>
        <span>{tr(lang, '结论', 'Verdicts')}: {row.verdicts.map(v => verdicts(lang)[v]).join('、')}</span>
      </div>)}
    </div>
  </section>;
}

function Evaluations({artifacts, lang}: {lang: UiLang; artifacts: Artifact[]}) {
  const proposal = dataOf<Proposal>(artifacts, 'proposal');
  if (!proposal) return null;
  const current = artifacts.findLast(a => a.kind === 'proposal')!;
  const reports = artifacts.filter(a => a.kind === 'evaluation' &&
    (a.data as {proposal: {id: string}}).proposal.id === current.id);
  const report = artifacts.findLast(a => a.kind === 'report' &&
    (a.data as {proposal: {id: string}}).proposal.id === current.id)?.data as {verdict: string} | undefined;
  return <section className="card hama-card">
    <div className="hama-row"><h2>{tr(lang, "候选方案 v", "Candidate proposal v")}{current.revision}</h2>{report && <span className="tag">{verdicts(lang)[report.verdict]}</span>}</div>
    <p>{proposal.summary}</p>
    <Details title={tr(lang, "当前方案的范围、技术路径、风险和未决事项", "Current scope, approach, risks and open items")} data={proposal} />
    <ProposalComparison artifacts={artifacts} lang={lang} />
    <h3>{tr(lang, "独立评价", "Independent evaluation")}</h3>
    {reports.map(a => {
      const dim = dimensions[a.subject as keyof typeof dimensions];
      const review = (a.data as {review: Evaluation}).review;
      return <details className="hama-details" key={a.id}>
        <summary>{formatDisplayValue(lang, dim.name)} <span className="tag">{verdicts(lang)[review.verdict]}</span></summary>
        <p>{review.summary}</p>
        {review.findings.map((f, i) => <article className="hama-finding" key={i}>
          <strong>{f.problem}</strong> <span className="tag">{formatDisplayValue(lang, f.severity)}</span>
          <p>{f.reason}</p><p>{tr(lang, "证据 ", "Evidence ")}{f.evidence.join('、')} {tr(lang, " · 建议 ", " · Recommendation ")}{f.recommendation}</p>
          {f.owner && <p>{tr(lang, "责任人 ", "Owner ")}{f.owner} {tr(lang, " · 核验 ", " · Verification ")}{f.verification}</p>}
        </article>)}
      </details>;
    })}
  </section>;
}

export function RequirementsView({lang, refreshTick, providers, workspaces, onOpenWorkflow}: {
  refreshTick: number; lang: UiLang; providers: readonly ModelProviderConfig[]; workspaces: readonly WorkspaceEntry[];
  onOpenWorkflow: (id: string) => void;
}) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [id, setId] = useState('');
  const [view, setView] = useState<RunView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [history, setHistory] = useState<ApprovedRequirementsBaseline[]>([]);
  const [pendingHamaInput, setPendingHamaInput] = useState<StartInput | null>(null);
  const [targetWorkspace, setTargetWorkspace] = useState('');
  const [availableWorkspaces, setAvailableWorkspaces] = useState<readonly WorkspaceEntry[]>(workspaces);
  useEffect(() => setAvailableWorkspaces(workspaces), [workspaces]);
  const chooseDownstreamWorkspace = async () => {
    const picker = window.workflowOrchestrator?.selectDirectory;
    if (!picker) {setError(tr(lang, '本地目录选择仅在桌面版可用；网页端请先使用已登记工作区。', 'Local folder selection is available in the desktop app; on web, use a registered workspace.')); return;}
    setBusy(true); setError('');
    try {
      const rootPath = await picker();
      if (!rootPath) return;
      const name = rootPath.split(/[\\\\/]/).filter(Boolean).at(-1) || rootPath;
      const {workspace} = await orchApi.createWorkspace({name, rootPath, description: 'User-selected downstream project workspace'});
      setAvailableWorkspaces(current => [...current.filter(item => item.id !== workspace.id), workspace]);
      setTargetWorkspace(workspace.id);
    } catch (e) {setError((e as Error).message);}
    finally {setBusy(false);}
  };
  const baselineCardRef = useRef<HTMLElement | null>(null);
  const previousBaselineId = useRef('');
  const refresh = useRef<() => void>(() => {});
  const mutation = useRef(0);
  const actionBusy = useRef(false);
  const projectKey = [...new Set(runs.map(run => run.projectId))].sort().join(',');
  const newestBaseline = view?.baseline?.id ?? '';

  useEffect(() => {
    let active = true;
    let loading = false;
    let pending = false;
    const load = async () => {
      if (loading) {pending = true; return;}
      loading = true;
      const version = mutation.current;
      try {
        const [list, result] = await Promise.all([orchApi.hamaRuns(), id ? orchApi.hamaRun(id) : null]);
        if (active && version === mutation.current && !actionBusy.current) {
          setRuns(list);
          setView(result);
        }
      } catch (e) {
        if (active && version === mutation.current) setError((e as Error).message);
      } finally {
        loading = false;
        if (pending && active) {pending = false; void load();}
      }
    };
    refresh.current = () => {void load();};
    void load();
    const timer = window.setInterval(load, 1500);
    return () => {active = false; window.clearInterval(timer);};
  }, [id]);
  useEffect(() => {
    let active = true;
    void Promise.all(projectKey.split(',').filter(Boolean).map(key => orchApi.hamaBaselines(key)))
      .then(values => {if (active) setHistory(values.flat());})
      .catch(e => {if (active) setError((e as Error).message);});
    return () => {active = false;};
  }, [projectKey, newestBaseline]);

  const action = async (fn: () => Promise<unknown>) => {
    if (actionBusy.current) return;
    actionBusy.current = true; mutation.current++;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      actionBusy.current = false; mutation.current++;
      setBusy(false); refresh.current();
    }
  };
  useEffect(() => {refresh.current();}, [refreshTick]);
  const selected = view?.detail.run.id === id ? view : null;
  const run = selected?.detail.run;
  const prd = selected?.baseline?.prd ?? (selected ? dataOf<Prd>(selected.artifacts, 'prd') : undefined);
  // Hide stale drafts while another proposal or PRD revision is under preparation.
  const activePrd = prd && selected && (selected.baseline || selected.detail.nodes.find(n => n.code === 'prd')?.status === 'succeeded') ? prd : undefined;
  const baseline = selected?.baseline;
  useEffect(() => {
    if (!baseline?.id || previousBaselineId.current === baseline.id) return;
    previousBaselineId.current = baseline.id;
    window.requestAnimationFrame(() => baselineCardRef.current?.scrollIntoView({behavior: 'smooth', block: 'center'}));
  }, [baseline?.id]);
  const activeNode = selected?.detail.nodes.find(n => n.id === focus)
    ?? selected?.detail.nodes.find(n => ['waiting_human', 'failed', 'running'].includes(n.status));
  return <div className="page-scroll hama-page">
    <header className="hama-row hama-title">
      <div><h1>{tr(lang, "HAMA-Loop 需求工程", "HAMA-Loop Requirements Engineering")}</h1><p>{tr(lang, "从初始想法出发，协同评审方案与需求，发布正式需求基线。", "Develop ideas through collaborative reviews into a published requirements baseline.")}</p></div>
      <button type="button" className="btn" onClick={() => {setPendingHamaInput(null); setId(''); setFocus(null);}} disabled={!id || busy}>{tr(lang, "新建运行", "New run")}</button>
    </header>
    {error && <div className="error-banner" role="alert">{error}<button className="btn" onClick={() => setError('')}>{tr(lang, "关闭", "Close")}</button></div>}
    <div className="hama-layout">
      <aside className="card hama-card hama-stack hama-sidebar">
        <h2>{tr(lang, "需求运行", "Requirements runs")}</h2>
        {runs.length === 0 && <p className="hama-muted">{tr(lang, "暂无需求运行", "No requirements runs yet")}</p>}
        {runs.map(row => <button className={`hama-run ${id === row.id ? 'selected' : ''}`} key={row.id}
          onClick={() => {setId(row.id); setFocus(null); setError('');}} disabled={busy}>
          <strong>{row.title}</strong><small>{row.projectId} · {row.mode === 'demo' ? tr(lang, "演示", "Demo") : tr(lang, "真实模型", "Live model")}</small>
          <span className="tag">{formatRunStatus(lang, row.status)}</span>
        </button>)}
      </aside>
      <div className="hama-stack">
        {!id && <IntakeForm lang={lang} providers={providers} busy={busy} history={history} initial={pendingHamaInput} onStart={input => void action(async () => {
          const result = await orchApi.startHamaRun(input);
          setId(result.detail.run.id);
          setView(result);
        })} />}
        {id && !selected && <p className="hama-muted">{tr(lang, "正在加载运行…", "Loading run…")}</p>}
        {selected && run && <>
          <section className="card hama-card hama-stack">
            <div className="hama-row">
              <div><h2>{selected.input.title}</h2><p className="hama-muted">{run.id} · {selected.input.mode === 'demo' ? tr(lang, "模拟智能体", "Simulated agents") : selected.input.model}</p></div>
              <div className="hama-actions">
                <span className="tag">{formatRunStatus(lang, run.status)}</span>
                {run.reworkCount > 0 && <span className="tag tag-amber">{tr(lang, "返工 ", "Rework ")}{run.reworkCount} {tr(lang, " 次", " times")}</span>}
                {['running', 'waiting_human'].includes(run.status) && <button className="btn" disabled={busy}
                  onClick={() => void action(() => orchApi.pauseRun(id))}>{tr(lang, "暂停", "Pause")}</button>}
                {run.status === 'paused' && <button className="btn" disabled={busy}
                  onClick={() => void action(() => orchApi.resumeRun(id))}>{tr(lang, "恢复", "Resume")}</button>}
              </div>
            </div>
            <div className="hama-graph">
              <TwinGraphCanvas nodes={selected.detail.nodes} edges={selected.detail.edges} lang={lang} mode="run"
                selectedNodeId={activeNode?.id ?? null} onSelectNode={setFocus} />
            </div>
            {activeNode && <p className="hama-muted">{activeNode.title} · {nodeLabels(lang)[activeNode.status]} {tr(lang, " · 尝试 ", " · Attempts ")}{activeNode.attemptCount} {tr(lang, " 次", " times")}</p>}
            {selected.detail.nodes.filter(n => n.status === 'failed').map(node => <div className="hama-finding" key={node.id}>
              <p>{node.title} · {node.outputSummary}</p>
              <button className="btn" disabled={busy || run.status !== 'failed'}
                onClick={() => void action(() => orchApi.retryNode(id, node.id))}>{tr(lang, "重试此节点", "Retry this node")}</button>
            </div>)}
            {run.status === 'failed' && <button className="btn hama-start" disabled={busy}
              onClick={() => void action(() => orchApi.cancelRun(id))}>{tr(lang, "结束失败运行", "End failed run")}</button>}
          </section>
          {selected.gate && <GateForm lang={lang} key={selected.gate.id} gate={selected.gate} view={selected} disabled={busy} submit={body => {
            const gate = selected.gate;
            if (gate) void action(async () => setView(await orchApi.decideHamaGate(id, gate.id, body)));
          }} />}
          <Evaluations lang={lang} artifacts={selected.artifacts} />
          <FeedbackTrace view={selected} lang={lang} />
          <EvaluationTrend artifacts={selected.artifacts} lang={lang} />
          <Discussions key={id} view={selected} lang={lang} />
          {activePrd && <section ref={baselineCardRef} className="card hama-card hama-stack">
            <div className="hama-row"><h2>{baseline ? tr(lang, `已确认基线 v${baseline.revision}`, `Confirmed baseline v${baseline.revision}`) : tr(lang, `待确认产品需求文档 v${activePrd.revision}`, `PRD pending confirmation v${activePrd.revision}`)}</h2>
              <button className="btn" onClick={() => download(renderPrd(activePrd, baseline ?? undefined),
                `${baseline?.id ?? `prd-${id}-v${activePrd.revision}`}.md`)}>{tr(lang, "导出 Markdown", "Export Markdown")}</button></div>
            {baseline && <p>{tr(lang, "由 ", "Confirmed by ")}{baseline.confirmation.actor} {tr(lang, " 于 ", " at ")}{new Date(baseline.confirmation.decidedAt).toLocaleString()} {tr(lang, " 确认", " ")}</p>}
            <details className="hama-details"><summary>{tr(lang, "查看产品需求文档", "View PRD")}</summary>
              <pre>{renderPrd(activePrd, baseline ?? undefined)}</pre></details>
            <Details title={tr(lang, "需求追踪关系", "Requirements traceability")} data={activePrd.trace} />
            {baseline && <Details title={tr(lang, "基线版本、摘要与审批记录", "Baseline version, hash and approvals")} data={{
              id: baseline.id, parentId: baseline.parentId, revision: baseline.revision, sha256: baseline.sha256,
              approval: baseline.approval, confirmation: baseline.confirmation,
            }} />}
            {baseline && <DesignStart lang={lang} key={baseline.id} baseline={baseline} workspaces={workspaces} providers={providers} onOpenWorkflow={onOpenWorkflow} onReturnToHama={revision => {
              setPendingHamaInput({...selected.input, projectId: revision.input.baselineRef.projectId,
                title: revision.input.baseline.prd.title, mode: revision.input.baseline.mode, parentBaselineId: revision.input.baselineRef.id,
                ideas: [...selected.input.ideas, ...revision.decisions.filter(d => d.action === 'request_changes' && d.scope === 'requirements')
                  .flatMap(d => d.findings.map(f => tr(lang, `设计评审反馈（待需求确认）：${f.evidence}`, `Design review feedback (requirements confirmation pending): ${f.evidence}`)))]});
              setId(''); setView(null); setFocus(null); setError('');
            }} />}
            {baseline?.mode === 'live' && <div className="hama-actions">
              <label>
                {tr(lang, "下游工作区", "Downstream project workspace")} <span aria-hidden="true" style={{color: 'var(--red)', fontWeight: 700}}>*</span>
                <select required aria-required="true" value={targetWorkspace} onChange={event => setTargetWorkspace(event.target.value)}>
                  <option value="">{tr(lang, "请选择代码生成与运行目录", "Select where project files will be created and run")}</option>
                  {availableWorkspaces.filter(w => w.description !== 'hama-document-workspace').map(w =>
                    <option value={w.id} key={w.id}>{w.name} · {w.rootPath}</option>)}
                </select>
              </label>
              <button className="btn" type="button" disabled={busy} onClick={() => void chooseDownstreamWorkspace()}>
                {tr(lang, '浏览本地文件夹并设为下游工作区', 'Browse local folder and set as downstream workspace')}
              </button>
              <p className="hama-muted">{tr(lang,
                "必填。下游工作区就是你的目标工程文件夹：Agent 会在这里创建/修改代码，运行测试并保存最终项目。它不是账本，也不会自动创建示例业务数据。请选择一个你希望保存项目的本地工程目录。",
                "Required. This is the target project folder where agents create and modify code, run tests, and save the deliverable. It is not a ledger. Choose the local project directory you want to use.")}</p>
              <button className="btn btn-primary" disabled={busy || !targetWorkspace} onClick={() => void action(async () => {
                const workflow = await orchApi.importHamaBaseline({workspaceId: targetWorkspace, baselineId: baseline.id});
                onOpenWorkflow(workflow.goalSpec.workflowId);
              })}>{tr(lang, "导入下游编排", "Import into downstream orchestration")}</button>
            </div>}
          </section>}
          <section className="card hama-card">
            <h2>{tr(lang, "过程与版本记录", "Process and version history")}</h2>
            <Details title={tr(lang, "想法分解与澄清问题", "Idea decomposition and clarification questions")} data={dataOf(selected.artifacts, 'intake')} />
            <Details title={tr(lang, "返工、前后版本与重新评价", "Rework, version comparison and reevaluation")} data={selected.artifacts.filter(a => a.kind.startsWith('rework'))} />
            <Details title={tr(lang, "历次候选方案与评价报告", "Proposal and evaluation history")} data={selected.artifacts.filter(a => ['proposal', 'report', 'evaluation'].includes(a.kind))} />
            <Details title={tr(lang, "人工决定", "Human decisions")} data={selected.decisions} />
            <Details title={tr(lang, "模型调用与技术错误", "Model calls and technical errors")} data={selected.artifacts.filter(a => a.kind === 'model_call')} />
            <Details title={tr(lang, "项目基线版本", "Project baseline versions")} data={history.filter(b => b.projectId === selected.input.projectId).map(b =>
              ({id: b.id, revision: b.revision, mode: b.mode, sha256: b.sha256, confirmation: b.confirmation}))} />
          </section>
        </>}
      </div>
    </div>
  </div>;
}
