/**
 * 执行期缺陷台账（Defect Ledger）。
 *
 * 解决「REVIEW 节点返回混合缺陷时如何返工」这个问题：
 * 整包回退会把同一批已通过的任务重复跑一遍，既放大上下文也放大成本，还会
 * 让不相关的模块反复重写。这里采用逐条核销：
 *
 *   1. 把审校结论里的自由文本缺陷规范化成结构化条目（分类 / 严重度 / 指向 / 证据）；
 *   2. 按文件范围与需求引用把每条缺陷派单到唯一的责任节点；
 *   3. 只回退「责任节点及其下游」，其余已通过节点保留成果；
 *   4. 每轮返回的缺陷与上一轮做签名比对：没再出现即视为已核销，
 *      再次出现则累加复现次数并升级，避免同一缺陷被反复"修好"。
 *
 * 全部为纯函数，便于离线回归；模型只负责产出缺陷文本，判定与核销由规则完成。
 */

import {createHash} from 'node:crypto';
import type {
  DefectCategory,
  DefectClosureReport,
  DefectSeverity,
  DefectStatus,
  GoalSpec,
  GraphEdge,
  GraphNode,
  ReviewDefect,
  TargetedRewindPlan,
} from '../shared/types.ts';
import {fileMatchesScope, normalizeScopedPath} from '../shared/file-scope.ts';
import {
  computeRewindSet,
  isRequirementOwner,
  isRequirementVerifier,
} from './twin-graph.ts';

/** 单轮最多建档缺陷数：防止审校报告洪水直接灌进台账。 */
export const MAX_DEFECTS_PER_ROUND = 12;
/** 派给单个节点的缺陷简报字符上限，避免把一个节点的上下文撑爆。 */
export const MAX_BRIEF_CHARS = 1400;

const CODE_PATTERN = /\b([A-Z]{2,4}-\d+)\b/;
const PATH_PATTERN =
  /([\w@./\\-]+\.(?:tsx|ts|jsx|json|js|mjs|cjs|md|css|html|py|java|go))(?![a-z0-9])(?::(\d+))?/iu;
const TEST_COMMAND_PATTERN =
  /((?:npm|pnpm|yarn|node|python|pytest|go)\s+[A-Za-z0-9@:/._-]+(?:\s+[A-Za-z0-9@:/._-]+)*)/;
const TEST_FILE_REFERENCE_PATTERN =
  /[A-Za-z0-9_.@/\\-]+\.test\.(?:mjs|cjs|js|ts|tsx)/giu;

function normSpace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** 缺陷签名：跨轮次判定"同一缺陷是否复发"的稳定键。 */
export function defectSignature(input: {
  category: DefectCategory;
  target: string;
  title: string;
}): string {
  const title = normSpace(input.title).toLowerCase().slice(0, 80);
  const target = normSpace(input.target).toLowerCase();
  return createHash('sha1')
    .update(`${input.category}|${target}|${title}`)
    .digest('hex')
    .slice(0, 16);
}

export function classifyDefect(text: string): {
  category: DefectCategory;
  target: string;
  regressionTests: string[];
} {
  const raw = normSpace(text);
  const code = CODE_PATTERN.exec(raw)?.[1]?.toUpperCase();
  const paths = Array.from(raw.matchAll(new RegExp(PATH_PATTERN.source, 'g')))
    .map(m => m[1]!.replace(/\\/g, '/'))
    .filter(Boolean);
  const test = TEST_COMMAND_PATTERN.exec(raw)?.[1]?.trim();
  const regressionTests = test ? [test] : [];

  // 文档/注释类问题一律不阻塞：避免"措辞不合规"把执行卡死。
  // 但"缺少 package.json / README 启动命令"属于交付包可用性问题，不能被降级为文档细节。
  const packagingDemand =
    /package\.json|交付包|一键运行|一键启动|启动脚本|启动命令|启动说明/i.test(raw);
  if (
    !packagingDemand &&
    /文档|注释|readme|文档化|说明缺失|doc(s|umentation)?\b/i.test(raw)
  ) {
    return {category: 'documentation_evidence', target: paths[0] ?? code ?? 'graph', regressionTests};
  }
  // 自动验收要求「每条 AC 都有真实测试文件」；这类缺失应由测试/验收切片补齐，
  // 不能把「测试文件缺失」误派给被测业务实现节点。
  if (
    /\bAC-\d+\b/iu.test(raw) &&
    /(?:缺少|缺失|不存在|未包含)/u.test(raw) &&
    /(?:验收测试|测试文件|测试用例)/u.test(raw)
  ) {
    return {category: 'verification_gap', target: paths[0] ?? code ?? 'graph', regressionTests};
  }
  // 测试文件忘记 import {test} 之类的错误属于测试自身，不应派给被实现切片。
  if (
    /ReferenceError:\s*(?:test|it|describe|beforeEach|afterEach|beforeAll|afterAll)\s+is not defined/iu.test(raw)
  ) {
    return {category: 'verification_gap', target: paths[0] ?? code ?? 'graph', regressionTests};
  }
  if (/\bcontext\b|上下文|信息不足|缺少输入|依赖未提供|上游缺失/iu.test(raw)) {
    return {category: 'context_gap', target: paths[0] ?? code ?? 'graph', regressionTests};
  }
  if (!paths.length && code && /验收|验收标准|ac\b|缺少测试|未覆盖|verify|gap/i.test(raw)) {
    return {category: 'verification_gap', target: code, regressionTests};
  }
  return {
    category: 'code_defect',
    target: paths[0] ?? code ?? 'graph',
    regressionTests,
  };
}

export function classifySeverity(
  text: string,
  category: DefectCategory,
): DefectSeverity {
  const raw = normSpace(text);
  // 确定性规则：文档证据类缺陷永不阻塞。
  if (category === 'documentation_evidence') {
    return 'detail';
  }
  if (
    /阻塞|阻断|blocking|致命|crash|崩溃|安全|越权|注入|sql|鉴权|数据丢失|不一致/i.test(raw)
  ) {
    return 'blocking';
  }
  if (/建议|可选|优化|命名|风格|提示|nit\b|advisory/i.test(raw)) {
    return 'minor';
  }
  if (/严重|重大|无法运行|失败|超时|异常|未实现|缺失/i.test(raw)) {
    return 'major';
  }
  return 'major';
}

export interface NormalizeDefectsInput {
  readonly runId: string;
  readonly workflowId: string;
  readonly sourceNodeCode: string;
  readonly round: number;
  readonly findings: readonly string[];
  readonly nodes: readonly GraphNode[];
  readonly goalSpec: GoalSpec;
  readonly now?: string;
}

/** 把审校返回的自由文本缺陷规范化为可核销的结构化条目。 */
export function normalizeDefects(input: NormalizeDefectsInput): ReviewDefect[] {
  const now = input.now ?? new Date().toISOString();
  const seen = new Set<string>();
  const defects: ReviewDefect[] = [];
  const evidenceNodes = input.nodes.filter(
    n => n.kind === 'task' || n.kind === 'qa_audit' || n.kind === 'gate_shell',
  );
  const requirementByCode = new Map(
    input.goalSpec.requirements.map(r => [r.code.toUpperCase(), r]),
  );
  const requirementByTestFile = new Map<string, string>();
  for (const criterion of input.goalSpec.acceptanceCriteria ?? []) {
    const explicit = /\b(?:FR|NFR|REQ)-\d+\b/iu.exec(criterion.label)?.[0]?.toUpperCase();
    const requirement =
      input.goalSpec.requirements.find(r => r.id === criterion.requirementId) ??
      (explicit ? requirementByCode.get(explicit) : undefined);
    if (!requirement) {
      continue;
    }
    for (const match of (criterion.verifyCommand ?? '').matchAll(TEST_FILE_REFERENCE_PATTERN)) {
      requirementByTestFile.set(normalizeScopedPath(match[0]), requirement.code);
    }
  }

  for (const finding of input.findings) {
    if (defects.length >= MAX_DEFECTS_PER_ROUND) {
      break;
    }
    const text = normSpace(finding);
    if (!text) {
      continue;
    }
    const {category, target, regressionTests} = classifyDefect(text);
    const severity = classifySeverity(text, category);
    const title = text.slice(0, 160);
    const signature = defectSignature({category, target, title});
    if (seen.has(signature)) {
      continue;
    }
    seen.add(signature);
    const seq = defects.length + 1;
    const owner = resolveOwner({
      category,
      target,
      nodes: evidenceNodes,
      requirementByCode,
      requirementByTestFile,
    });
    defects.push({
      id: `dfx-${createHash('sha1').update(`${input.runId}|${input.round}|${signature}`).digest('hex').slice(0, 10)}`,
      bugId: `BUG-R${input.round}-${String(seq).padStart(2, '0')}`,
      runId: input.runId,
      workflowId: input.workflowId,
      sourceNodeCode: input.sourceNodeCode,
      round: input.round,
      seq,
      category,
      severity,
      status: owner ? 'dispatched' : 'open',
      target,
      title,
      detail: text.slice(0, 1200),
      evidence: [
        `来源节点：${input.sourceNodeCode}`,
        `第 ${input.round} 轮审校`,
        `签名：${signature}`,
      ],
      ownerNodeCode: owner,
      regressionTests,
      attempts: 1,
      waivedBy: '',
      waiverReason: '',
      firstSeenAt: now,
      updatedAt: now,
    });
  }
  return defects;
}

function resolveOwner(input: {
  category: DefectCategory;
  target: string;
  nodes: readonly GraphNode[];
  requirementByCode: ReadonlyMap<string, {id: string; code: string}>;
  requirementByTestFile: ReadonlyMap<string, string>;
}): string | null {
  const {target} = input;
  // Windows 门禁/测试输出的路径使用反斜杠，统一成 / 才能与 fileScope 对齐。
  const normalized = normalizeScopedPath(target);
  // 派单只认显式的「实施责任节点」：共享契约、安全检查、汇聚屏障即便引用了
  // 全部需求，也不代表它实现这些需求（requirementRefs 是上下文引用，不是归属）。
  const allTasks = input.nodes.filter(n => n.kind === 'task');
  const owners = allTasks.filter(isRequirementOwner);
  const fallbackTasks = allTasks.filter(n => !/^P1\./u.test(n.code));
  const candidates = owners.length > 0 ? owners : fallbackTasks;
  const tester =
    allTasks.find(n =>
      isRequirementVerifier(n) &&
      n.fileScope.some(scope =>
        /^test(?:\/|$)/iu.test(normalizeScopedPath(scope)),
      ),
    ) ?? allTasks.find(n => isRequirementVerifier(n));

  // 自动验收测试文件缺失应由验收/测试切片补齐；测试断言失败则应追到对应实现者。
  if (input.category === 'verification_gap' && tester) {
    return tester.code;
  }
  if (input.category !== 'verification_gap' && input.requirementByTestFile.size > 0) {
    let mappedRequirement: string | null = null;
    let mappedLength = 0;
    for (const [file, requirementCode] of input.requirementByTestFile) {
      if (
        (normalized === file || normalized.endsWith(`/${file}`)) &&
        file.length > mappedLength
      ) {
        mappedRequirement = requirementCode;
        mappedLength = file.length;
      }
    }
    if (mappedRequirement) {
      const owner = owners.find(n =>
        n.requirementRefs.some(ref => ref.toUpperCase() === mappedRequirement),
      );
      if (owner) {
        return owner.code;
      }
    }
  }

  // 1) 文件路径命中某个任务的文件范围（按路径后缀匹配，忽略 worktree 绝对前缀）。
  if (normalized.includes('/') || /\.[a-z]{2,5}$/i.test(normalized)) {
    const pickByScope = (pool: readonly GraphNode[]): GraphNode | undefined =>
      pool
        .filter(n => n.fileScope.length > 0)
        .filter(n =>
          n.fileScope.some(scope => {
            const base = normalizeScopedPath(scope)
              .replace(/\*+.*$/u, '')
              .replace(/\/+$/u, '');
            if (!base) {
              return false;
            }
            return (
              normalized === base ||
              normalized.startsWith(`${base}/`) ||
              normalized.includes(`/${base}/`)
            );
          }),
        )
        // 匹配更长的范围更具体，优先派给它。
        .sort((a, b) => longestScope(b) - longestScope(a))[0];
    const byScope = pickByScope(candidates);
    if (byScope) {
      return byScope.code;
    }
    if (candidates !== fallbackTasks) {
      // 交付包 / 测试 / 集成任务的路径不一定落在需求实现 owner 的范围内，
      // 第二轮只做路径匹配，避免把这类可定位缺陷退回整包回退。
      const byFallbackScope = pickByScope(fallbackTasks);
      if (byFallbackScope) {
        return byFallbackScope.code;
      }
    }
  }

  // 2) 需求/验收编号命中任务的需求引用。
  const code = CODE_PATTERN.exec(target)?.[1]?.toUpperCase();
  if (code) {
    const direct = candidates.find(n =>
      n.requirementRefs.some(r => r.toUpperCase() === code),
    );
    if (direct) {
      return direct.code;
    }
  }

  // 3) 无明确指向：不派单，交由整包回退兜底，避免误派。
  return null;
}

function longestScope(node: GraphNode): number {
  return node.fileScope.reduce((max, scope) => {
    const base = scope.replace(/\*+.*$/, '').replace(/\/+$/, '');
    return Math.max(max, base.length);
  }, 0);
}

/**
 * 计算局部回退方案。
 *
 * 责任节点一旦重跑，其在边界节点（审校节点）之前的所有下游产物都失效，
 * 因此需一并重置；但与该缺陷无关的兄弟分支保持 `succeeded` 不动。
 */
export function computeTargetedRewind(input: {
  readonly owners: readonly string[];
  readonly unassignedBugIds: readonly string[];
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly boundaryNodeId: string;
  readonly fullRewindTargetNodeId: string;
}): TargetedRewindPlan {
  const {nodes, edges, boundaryNodeId} = input;
  const byCode = new Map(nodes.map(n => [n.code, n]));
  const byId = new Map(nodes.map(n => [n.id, n]));
  const fullSet = computeRewindSet(nodes, edges, input.fullRewindTargetNodeId);

  const ownerIds = input.owners
    .map(code => byCode.get(code)?.id)
    .filter((id): id is string => typeof id === 'string');

  if (ownerIds.length === 0) {
    return {
      applicable: false,
      owners: input.owners,
      targetedNodeIds: [],
      fullNodeIds: Array.from(fullSet),
      savedNodeCount: 0,
      unassignedBugIds: input.unassignedBugIds,
      reason: '没有可派单的责任节点，只能整包回退。',
    };
  }

  // 从责任节点出发沿前向边扩散，但只在「到审校节点为止」的范围内重置。
  const forward = new Map<string, string[]>();
  for (const node of nodes) {
    forward.set(node.id, []);
  }
  for (const edge of edges) {
    if (edge.kind === 'loop') {
      continue;
    }
    forward.get(edge.sourceNodeId)?.push(edge.targetNodeId);
  }
  const reachable = new Set<string>(ownerIds);
  const queue = [...ownerIds];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of forward.get(current) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  // 责任节点自身必须重跑；其下游中凡是「会在审校前再次执行」的节点也要重跑。
  const targeted = new Set<string>();
  for (const id of reachable) {
    const node = byId.get(id);
    if (!node) {
      continue;
    }
    if (node.kind === 'phase_container' || node.kind === 'done') {
      continue;
    }
    targeted.add(id);
  }
  targeted.add(boundaryNodeId);

  const savedNodeCount = Math.max(0, fullSet.size - targeted.size);
  const applicable =
    ownerIds.length > 0 &&
    input.unassignedBugIds.length === 0 &&
    savedNodeCount > 0;

  return {
    applicable,
    owners: input.owners,
    targetedNodeIds: Array.from(targeted),
    fullNodeIds: Array.from(fullSet),
    savedNodeCount,
    unassignedBugIds: input.unassignedBugIds,
    reason: applicable
      ? `逐条核销：仅重置 ${targeted.size} 个节点（含责任节点 ${ownedCodes(input.owners).join(', ')}），`
        + `比整包回退少重跑 ${savedNodeCount} 个节点。`
      : input.unassignedBugIds.length > 0
        ? `存在 ${input.unassignedBugIds.length} 条无法派单的缺陷（${input.unassignedBugIds.join(', ')}），回退整包。`
        : '局部回退没有带来收益，沿用整包回退。',
  };
}

function ownedCodes(owners: readonly string[]): string[] {
  return owners.slice(0, 6);
}

/**
 * 轮次结转：上一轮的缺陷与本轮新缺陷做签名比对。
 * 再次出现 → attempts+1 并保持 open；未再出现 → verified（核销）。
 */
export function carryForwardDefects(input: {
  readonly previous: readonly ReviewDefect[];
  readonly fresh: readonly ReviewDefect[];
  readonly round: number;
  readonly now?: string;
}): ReviewDefect[] {
  const now = input.now ?? new Date().toISOString();
  const freshBySignature = new Map(
    input.fresh.map(defect => [
      defectSignature({
        category: defect.category,
        target: defect.target,
        title: defect.title,
      }),
      defect,
    ]),
  );
  const result: ReviewDefect[] = [];

  for (const previous of input.previous) {
    const signature = defectSignature({
      category: previous.category,
      target: previous.target,
      title: previous.title,
    });
    const recurring = freshBySignature.get(signature);
    if (recurring) {
      freshBySignature.delete(signature);
    }
    if (previous.status === 'waived') {
      result.push(previous);
      continue;
    }
    if (recurring) {
      // 复发：沿用稳定 bugId，累加复现次数，严重度只升不降。
      result.push({
        ...recurring,
        bugId: previous.bugId,
        attempts: previous.attempts + 1,
        severity: escalate(previous.severity, recurring.severity),
        status: recurring.ownerNodeCode ? 'dispatched' : 'open',
        firstSeenAt: previous.firstSeenAt,
        updatedAt: now,
      });
      continue;
    }
    // 本轮未再出现：若曾派单并重跑过，则判定为已核销；否则保持原状。
    if (
      previous.status === 'dispatched' ||
      previous.status === 'fixed' ||
      previous.status === 'open'
    ) {
      result.push({
        ...previous,
        status: 'verified',
        updatedAt: now,
      });
      continue;
    }
    result.push(previous);
  }

  for (const defect of freshBySignature.values()) {
    result.push(defect);
  }
  return result;
}

const SEVERITY_ORDER: readonly DefectSeverity[] = [
  'detail',
  'minor',
  'major',
  'blocking',
];

function escalate(
  previous: DefectSeverity,
  current: DefectSeverity,
): DefectSeverity {
  return SEVERITY_ORDER.indexOf(current) > SEVERITY_ORDER.indexOf(previous)
    ? current
    : previous;
}

/**
 * 生成派给某个责任节点的「逐条核销清单」，长度受限以避免上下文爆炸。
 *
 * 除了 ownerNodeCode 命中的主责缺陷，`fileScope` 命中的缺陷也会一并告知：
 * 例如 AC 测试文件里的失败（seed 重复插入、worker 并发 PRAGMA 顺序）需求归属
 * 指向实现节点，但实现节点的 fileScope 不包含 test/**，只有验收/测试切片能真正
 * 修改该文件；共担简报让测试切片在同一轮返工里能看到并修复测试自身的问题。
 */
export function renderOwnerBrief(
  defects: readonly ReviewDefect[],
  ownerNodeCode: string,
  maxChars = MAX_BRIEF_CHARS,
  fileScope: readonly string[] = [],
): string {
  const mine = defects.filter(defect => {
    if (defect.status !== 'open' && defect.status !== 'dispatched') {
      return false;
    }
    if (defect.ownerNodeCode === ownerNodeCode) {
      return true;
    }
    return (
      fileScope.length > 0 &&
      Boolean(defect.target) &&
      fileScope.some(scope =>
        fileMatchesScope(normalizeScopedPath(defect.target), normalizeScopedPath(scope)),
      )
    );
  });
  if (mine.length === 0) {
    return '';
  }
  const lines: string[] = [
    `本次返工必须逐条修复并核销以下 ${mine.length} 条缺陷（修好一条即视为核销一条，不要重写无关文件）：`,
  ];
  let used = lines[0]!.length;
  for (const defect of mine) {
    const shared = defect.ownerNodeCode !== ownerNodeCode
      ? `（主责 ${defect.ownerNodeCode ?? '未派单'}；目标文件在本节点 fileScope 内，请先判断是测试自身问题还是实现缺陷：测试自身问题直接修复，实现缺陷保留失败断言并在总结中说明）`
      : '';
    const line = `- [${defect.bugId}][${defect.severity}][${defect.category}] 指向 ${defect.target}：${defect.title}${shared}`
      + (defect.regressionTests.length > 0
        ? `（补测：${defect.regressionTests[0]!.slice(0, 80)}）`
        : '');
    if (used + line.length > maxChars) {
      lines.push(`- 其余 ${mine.length - (lines.length - 1)} 条缺陷请在本轮一并按同样口径修复。`);
      break;
    }
    lines.push(line);
    used += line.length;
  }
  return lines.join('\n');
}

export function computeDefectClosure(
  runId: string,
  round: number,
  defects: readonly ReviewDefect[],
): DefectClosureReport {
  const count = (status: DefectStatus) =>
    defects.filter(defect => defect.status === status).length;
  const perOwnerMap = new Map<string, {total: number; open: number; verified: number}>();
  for (const defect of defects) {
    const key = defect.ownerNodeCode ?? '(未派单)';
    const row = perOwnerMap.get(key) ?? {total: 0, open: 0, verified: 0};
    row.total += 1;
    if (defect.status === 'open' || defect.status === 'dispatched') {
      row.open += 1;
    }
    if (defect.status === 'verified') {
      row.verified += 1;
    }
    perOwnerMap.set(key, row);
  }
  const verified = count('verified');
  return {
    runId,
    round,
    total: defects.length,
    open: count('open'),
    dispatched: count('dispatched'),
    fixed: count('fixed'),
    verified,
    waived: count('waived'),
    blockingOpen: defects.filter(
      defect =>
        defect.severity === 'blocking' &&
        (defect.status === 'open' || defect.status === 'dispatched'),
    ).length,
    closureRate: defects.length === 0 ? 0 : Math.round((verified / defects.length) * 100) / 100,
    perOwner: Array.from(perOwnerMap.entries())
      .map(([nodeCode, row]) => ({nodeCode, ...row}))
      .sort((a, b) => b.total - a.total),
    defects: [...defects].sort((a, b) => a.bugId.localeCompare(b.bugId)),
  };
}

/** 审校通过的门槛：没有未核销的阻塞缺陷（文档类缺陷按规则不阻塞）。 */
export function canCloseReview(defects: readonly ReviewDefect[]): {
  pass: boolean;
  reason: string;
} {
  const blocking = defects.filter(
    defect =>
      defect.severity === 'blocking' &&
      defect.status !== 'verified' &&
      defect.status !== 'waived',
  );
  if (blocking.length === 0) {
    return {
      pass: true,
      reason:
        defects.length === 0
          ? '本轮审校未发现缺陷。'
          : `全部 ${defects.length} 条缺陷已核销或豁免。`,
    };
  }
  return {
    pass: false,
    reason: `仍有 ${blocking.length} 条阻塞缺陷未核销：${blocking
      .map(defect => defect.bugId)
      .slice(0, 8)
      .join(', ')}`,
  };
}
