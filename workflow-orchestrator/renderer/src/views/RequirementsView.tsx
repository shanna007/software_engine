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
  const [issue, setIssue] = useState('');
  const board = dataOf<{issues: Issue[]}>(view.artifacts, 'issue_board');
  const target = view.artifacts.find(a => a.id === gate.target.id);
  const questions = gate.kind === 'clarification' ? (target?.data as {intake: Intake} | undefined)?.intake.questions : undefined;
  const needsFeedback = action !== 'approve' && action !== 'confirm';
  return <form className="card hama-card hama-stack hama-gate" onSubmit={event => {
    event.preventDefault();
    if (action) submit({actor, feedback, action, scope, issueIds: issue ? [issue] : [],
      targetId: gate.target.id, targetHash: gate.target.hash});
  }}>
    <div className="hama-row"><h2>{gateTitles(lang)[gate.kind]}</h2><span className="tag tag-amber">v{gate.target.revision}</span></div>
    <p>{gate.question}</p>
    {questions && <ul>{questions.filter(row => row.critical).map(row =>
      <li key={row.id}>{row.question} {row.reason}</li>)}</ul>}
    {gate.kind === 'conditions' && <p>{tr(lang, "待处理条件：", "Pending conditions: ")}{view.decisions.findLast(d =>
      d.targetId === gate.target.id && d.action === 'conditional_approve')?.feedback}</p>}
    {target && <Details title={tr(lang, "查看此审批绑定的工件", "Inspect artifact bound to this approval")} data={target.data} />}
    <div className="hama-fields">
      <label>{tr(lang, "审批人", "Reviewer")}<input required maxLength={120} value={actor} onChange={event => setActor(event.target.value)} /></label>
      <label>{tr(lang, "决定", "Decision")}<select required value={action} onChange={event => setAction(event.target.value as DecisionInput['action'])}>
        <option value="">{tr(lang, "选择决定", "Select a decision")}</option>
        {gate.options.map(option => <option key={option} value={option}>{labels(lang)[option]}</option>)}
      </select></label>
      {gate.kind === 'confirmation' && action === 'request_changes' && <label>{tr(lang, "变更范围", "Change scope")}<select value={scope}
        onChange={event => setScope(event.target.value as DecisionInput['scope'])}>
        <option value="local">{tr(lang, "局部文字或验收", "Local wording or acceptance criteria")}</option><option value="proposal">{tr(lang, "方案方向或重大约束", "Solution direction or major constraints")}</option>
      </select></label>}
      {((action === 'request_changes' && (gate.kind !== 'confirmation' || scope === 'proposal')) || action === 'retry_review') && board &&
        <label>{tr(lang, "相关议题", "Related issue")}<select value={issue} onChange={e => setIssue(e.target.value)}>
          <option value="">{tr(lang, "使用评价建议或全量讨论", "Use review suggestions or discuss all issues")}</option>
          {board.issues.map(row => <option value={row.id} key={row.id}>{row.title}</option>)}
        </select></label>}
    </div>
    <label>{needsFeedback ? tr(lang, "原因、答复或核验证据", "Reason, answer or verification evidence") : tr(lang, "审批意见（可选）", "Approval feedback (optional)")}
      <textarea rows={3} value={feedback} required={needsFeedback} maxLength={6000} onChange={e => setFeedback(e.target.value)} />
    </label>
    <button className="btn btn-primary hama-start" disabled={disabled || !action}>{tr(lang, "记录人工决定", "Record human decision")}</button>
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
          <Discussions key={id} view={selected} lang={lang} />
          {activePrd && <section className="card hama-card hama-stack">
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
              <label>{tr(lang, "下游工作区", "Downstream workspace")}<select value={targetWorkspace} onChange={event => setTargetWorkspace(event.target.value)}>
                <option value="">{tr(lang, "选择工作区", "Select workspace")}</option>
                {workspaces.filter(w => w.description !== 'hama-document-workspace').map(w =>
                  <option value={w.id} key={w.id}>{w.name}</option>)}
              </select></label>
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
