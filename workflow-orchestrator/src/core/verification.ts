/**
 * Node-level verification contracts.
 *
 * Plans now carry a verification class and the evidence each node must
 * produce. The final gate evaluates the contracts against host-observed
 * artifacts, AC command results and the independent browser gate; a node
 * without its required evidence cannot silently count as delivered.
 */

import {fileMatchesScope} from '../shared/file-scope.ts';
import type {
  EvidenceKind,
  EvidenceRequirement,
  GoalSpec,
  GraphNode,
  NodeEvidenceResult,
  NodeVerificationClass,
} from '../shared/types.ts';

const BROWSER_WEB_ENTRY = 'src/web/server.mjs';
const BROWSER_UI_PATTERN = /浏览器|Web 页面|Web 服务/iu;
const HIGH_RISK_PATTERN =
  /security|auth|permission|payment|admin|审计|支付|权限|认证|安全|管理后台/iu;
const TEST_FILE_PATTERN =
  /[A-Za-z0-9_.@/\\-]+\.test\.(?:mjs|cjs|js|ts|tsx)/giu;

const CONTROL_NODE_KINDS = new Set([
  'phase_container',
  'start',
  'join',
  'decision',
  'checkpoint',
  'restore',
  'ghost',
  'done',
]);

function allGoalText(goalSpec: GoalSpec): string {
  return [
    ...(goalSpec.constraints ?? []),
    ...(goalSpec.requirements ?? []).flatMap(requirement => [
      requirement.title,
      requirement.description,
    ]),
    ...(goalSpec.acceptanceCriteria ?? []).map(criterion => criterion.label),
  ]
    .filter((text): text is string => typeof text === 'string')
    .join('\n');
}

export function planRequiresBrowserUi(goalSpec: GoalSpec): boolean {
  if (goalSpec.webContract) return true;
  return (
    allGoalText(goalSpec).includes(BROWSER_WEB_ENTRY) &&
    BROWSER_UI_PATTERN.test(allGoalText(goalSpec))
  );
}

export function planRequiresPersistentSqlite(goalSpec: GoalSpec): boolean {
  if (goalSpec.webContract?.persistentSqlite === true) return true;
  const text = allGoalText(goalSpec);
  return text.includes('node:sqlite') && text.includes('DB_PATH');
}

export function classifyNodeVerification(
  node: GraphNode,
): NodeVerificationClass {
  if (node.executorKind === 'agent-coder') return 'exploratory';
  if (
    node.kind === 'human_gate' ||
    HIGH_RISK_PATTERN.test(
      `${node.code} ${node.title} ${node.description} ${node.fileScope.join(' ')}`,
    )
  ) {
    return 'high_risk';
  }
  return 'deterministic';
}

export function evidenceRequirementsForNode(
  node: GraphNode,
  goalSpec: GoalSpec,
): EvidenceRequirement[] {
  if (CONTROL_NODE_KINDS.has(node.kind)) return [];
  const browserUi = planRequiresBrowserUi(goalSpec);
  const requirements: EvidenceRequirement[] = [];
  const add = (kind: EvidenceKind, description: string): void => {
    if (!requirements.some(requirement => requirement.kind === kind)) {
      requirements.push({kind, required: true, description});
    }
  };
  const hasTestScope = node.fileScope.some(scope =>
    /^(?:test|tests)(?:\/|$)/iu.test(scope),
  );
  const hasWebScope = node.fileScope.some(scope =>
    /^src\/web(?:\/|$)/iu.test(scope),
  );

  if (node.kind === 'task') {
    if (node.fileScope.length > 0) {
      add('artifact', 'fileScope 内存在可核验的产出文件');
    }
    if (
      node.requirementOwnership === 'verifies' &&
      hasTestScope &&
      (goalSpec.acceptanceCriteria?.length ?? 0) > 0
    ) {
      add('tests', 'AC 测试文件存在且对应命令通过');
    }
    if (browserUi && hasWebScope) {
      add('browser', '真实浏览器渲染并通过登录表单检查');
    }
    if (node.gateCommand) {
      add('gate', '节点声明的命令门禁通过');
    }
  } else if (node.kind === 'gate_shell') {
    add('gate', '命令门禁通过');
    if ((goalSpec.acceptanceCriteria?.length ?? 0) > 0) {
      add('tests', '所有 AC 测试文件存在且对应命令通过');
    }
    if (browserUi) {
      add('browser', '真实浏览器渲染并通过登录表单检查');
    }
  } else if (node.kind === 'selfcheck') {
    add('selfcheck', '自检节点通过');
  } else if (node.kind === 'qa_audit') {
    add('qa', '独立质量审校通过');
  } else if (node.kind === 'human_gate') {
    add('human', '人工签核完成');
  }
  return requirements;
}

export function applyVerificationContracts(
  nodes: readonly GraphNode[],
  goalSpec: GoalSpec,
): GraphNode[] {
  return nodes.map(node => ({
    ...node,
    verificationClass: classifyNodeVerification(node),
    evidenceRequirements: evidenceRequirementsForNode(node, goalSpec),
  }));
}

function linkedCriteria(node: GraphNode, goalSpec: GoalSpec) {
  const criteria = goalSpec.acceptanceCriteria ?? [];
  if (node.kind === 'gate_shell') return criteria;
  if (node.requirementOwnership === 'verifies' && criteria.length > 0) {
    // The automation acceptance slice carries the AC requirement refs.
    return criteria.filter(criterion => {
      const requirement = goalSpec.requirements.find(
        item => item.id === criterion.requirementId,
      );
      return Boolean(
        requirement &&
          node.requirementRefs.some(
            ref => ref.toUpperCase() === requirement.code.toUpperCase(),
          ),
      );
    });
  }
  return [];
}

function testFilesForCriteria(
  criteria: ReturnType<typeof linkedCriteria>,
): string[] {
  const files = new Set<string>();
  for (const criterion of criteria) {
    for (const match of criterion.verifyCommand?.matchAll(TEST_FILE_PATTERN) ?? []) {
      files.add(match[0]);
    }
  }
  return Array.from(files);
}

export interface NodeEvidenceGap {
  readonly nodeCode: string;
  readonly kind: EvidenceKind;
  readonly message: string;
}

export interface NodeEvidenceEvaluation {
  readonly results: readonly NodeEvidenceResult[];
  readonly gaps: readonly NodeEvidenceGap[];
  readonly summaryLines: readonly string[];
}

export function evaluateNodeEvidence(input: {
  readonly nodes: readonly GraphNode[];
  readonly goalSpec: GoalSpec;
  readonly changedFiles: readonly string[];
  readonly commandsPassed: boolean;
  readonly browserPassed: boolean | null;
  readonly testFileExists: (relativePath: string) => boolean;
}): NodeEvidenceEvaluation {
  const results: NodeEvidenceResult[] = [];
  const gaps: NodeEvidenceGap[] = [];
  const summaryLines: string[] = [];

  for (const node of input.nodes) {
    if (!node.evidenceRequirements?.length) continue;
    if (
      CONTROL_NODE_KINDS.has(node.kind) ||
      node.status === 'skipped' ||
      (node.status !== 'succeeded' && node.kind !== 'gate_shell')
    ) {
      continue;
    }
    const criteria = linkedCriteria(node, input.goalSpec);
    const testFiles = testFilesForCriteria(criteria);
    let nodeFailed = false;
    for (const requirement of node.evidenceRequirements) {
      if (!requirement.required) continue;
      let passed = false;
      let summary = '';
      switch (requirement.kind) {
        case 'artifact': {
          const matches = input.changedFiles.filter(file =>
            (node.fileScope ?? []).some(scope => fileMatchesScope(file, scope)),
          );
          passed = matches.length > 0;
          summary = passed
            ? `fileScope 内命中 ${matches.length} 个产物`
            : `fileScope 内没有产物（${node.fileScope.join(', ') || '空范围'}）`;
          break;
        }
        case 'tests': {
          const existing = testFiles.filter(file => input.testFileExists(file));
          const missing = testFiles.filter(file => !input.testFileExists(file));
          passed =
            input.commandsPassed &&
            testFiles.length > 0 &&
            missing.length === 0;
          summary = passed
            ? `AC 测试 ${existing.length} 个文件通过`
            : !input.commandsPassed
              ? 'AC 测试命令未全部通过'
              : missing.length > 0
                ? `缺少 AC 测试文件：${missing.join(', ')}`
                : '未关联任何 AC 测试文件';
          break;
        }
        case 'browser': {
          passed = input.browserPassed === true;
          summary = passed
            ? '真实浏览器渲染与登录表单检查通过'
            : input.browserPassed === false
              ? '真实浏览器渲染或登录表单检查失败'
              : '独立浏览器检查未执行';
          break;
        }
        case 'gate': {
          passed = input.commandsPassed;
          summary = passed ? '命令门禁通过' : '命令门禁未通过';
          break;
        }
        case 'human':
        case 'qa':
        case 'selfcheck': {
          passed = node.status === 'succeeded';
          summary = passed
            ? `${requirement.kind} 节点已成功`
            : `${requirement.kind} 节点尚未成功`;
          break;
        }
        case 'rollback': {
          passed = false;
          summary = '回滚证据校验尚未实现';
          break;
        }
      }
      results.push({
        nodeCode: node.code,
        kind: requirement.kind,
        status: passed ? 'passed' : 'missing',
        summary,
      });
      if (!passed) {
        nodeFailed = true;
        const concreteScope = node.fileScope.find(scope =>
          /\.[A-Za-z0-9]+$/u.test(scope),
        );
        const target =
          requirement.kind === 'browser'
            ? input.goalSpec.webContract?.entry ?? BROWSER_WEB_ENTRY
            : concreteScope ?? node.requirementRefs[0] ?? node.code;
        gaps.push({
          nodeCode: node.code,
          kind: requirement.kind,
          message:
            `✖ ${node.code} 缺少必需验收证据（${requirement.kind}：${requirement.description}），` +
            `目标 ${target}：${summary}` +
            (node.requirementRefs.length > 0
              ? `；需求 ${node.requirementRefs.join(', ')}`
              : ''),
        });
      }
    }
    summaryLines.push(
      `[evidence] ${node.code} ${node.verificationClass ?? 'deterministic'} ` +
        `${nodeFailed ? 'MISSING' : 'PASS'} ` +
        `${results
          .filter(result => result.nodeCode === node.code)
          .map(result => `${result.kind}=${result.status}`)
          .join(',')}`,
    );
  }
  return {results, gaps, summaryLines};
}
