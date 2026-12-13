/**
 * Design Spec & Requirements Document (Markdown) Parser + Customizable
 * Twin-Graph Compiler.
 */

import {randomUUID} from 'node:crypto';
import {OrchestratorError} from '../shared/errors.ts';
import type {
  AcceptanceCriterion,
  CapabilityAdapterManifest,
  CapabilityHealthProfile,
  DesignSpecModule,
  DomainTermEntry,
  GoalAssumption,
  GoalRequirement,
  GoalSpec,
  GraphEdge,
  GraphNode,
  PermissionTier,
  PmDecompositionSlice,
  WorkflowCustomization,
} from '../shared/types.ts';
import {planCustomizableTwinGraph} from './pm-planner.ts';

type SectionKey =
  | 'goal'
  | 'modules'
  | 'inputs'
  | 'outputs'
  | 'constraints'
  | 'domainRules'
  | 'requirements'
  | 'acceptance'
  | 'assumptions'
  | 'other';

function classifyHeading(heading: string): SectionKey {
  const h = heading.toLowerCase();
  if (/goal|objective|summary|概述|目标|背景/.test(h)) {
    return 'goal';
  }
  if (
    /module|architecture|component|subsystem|service|模块|架构|组件|子系统/.test(
      h,
    )
  ) {
    return 'modules';
  }
  if (/input|输入|前置/.test(h)) {
    return 'inputs';
  }
  if (/output|deliverable|artifact|输出|交付/.test(h)) {
    return 'outputs';
  }
  if (/constraint|non-functional|limit|约束|限制/.test(h)) {
    return 'constraints';
  }
  if (/domain|rule|invariant|glossary|领域|规则|不变量/.test(h)) {
    return 'domainRules';
  }
  if (/requirement|feature|scope|fr-|功能|需求/.test(h)) {
    return 'requirements';
  }
  if (/acceptance|criteria|test|verify|ac-|验收|测试/.test(h)) {
    return 'acceptance';
  }
  if (/assumption|假设|前提/.test(h)) {
    return 'assumptions';
  }
  return 'other';
}

function cleanBullet(line: string): string {
  return line.replace(/^\s*(?:[-*+]|\d+[.)]|\[[ xX]\])\s+/, '').trim();
}

function inferModuleLayer(text: string): DesignSpecModule['layer'] {
  if (/security|auth|rbac|合规|安全|权限/i.test(text)) {
    return 'security';
  }
  if (/ui|portal|frontend|view|canvas|界面|前端|可视化/i.test(text)) {
    return 'frontend';
  }
  if (
    /store|db|sqlite|postgres|ledger|schema|persistence|持久化|账本/i.test(text)
  ) {
    return 'data';
  }
  if (/api|webhook|reconcile|adapter|gateway|接入|网关/i.test(text)) {
    return 'integration';
  }
  if (/contract|schema|spec|契约/i.test(text)) {
    return 'contract';
  }
  return 'backend';
}

function parseModuleBullet(
  rawLine: string,
  index: number,
  allRequirements: readonly GoalRequirement[],
): DesignSpecModule {
  const scopeMatches = Array.from(rawLine.matchAll(/`([^`]+)`/g))
    .map(m => m[1]!.trim())
    .filter(s => s.includes('/') || s.includes('*') || s.includes('.'));

  const stripped = rawLine
    .replace(/\((?:`[^`]+`(?:,\s*`[^`]+`)*)\)/g, '')
    .replace(/\*\*/g, '')
    .trim();

  const colonIdx = stripped.search(/[:：]\s+/);
  const name =
    colonIdx > 0
      ? stripped.slice(0, colonIdx).trim()
      : stripped.slice(0, 48).trim();
  const summary = colonIdx > 0 ? stripped.slice(colonIdx + 1).trim() : stripped;

  const explicitRefs = Array.from(
    summary.matchAll(/\b(FR-\d+|REQ-\d+)\b/gi),
  ).map(m => m[1]!.toUpperCase());

  const distributedRefs =
    explicitRefs.length > 0
      ? explicitRefs
      : allRequirements
          .filter((_, rIdx) => rIdx % Math.max(1, index + 1) === 0)
          .slice(0, 2)
          .map(r => r.code);

  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 20) || `module-${index + 1}`;

  return {
    name: name || `模块 ${index + 1}`,
    layer: inferModuleLayer(`${name} ${summary} ${scopeMatches.join(' ')}`),
    summary: summary || name,
    artifacts: scopeMatches.length > 0 ? scopeMatches : [`src/${slug}/**`],
    relatedFrCodes:
      distributedRefs.length > 0
        ? distributedRefs
        : [allRequirements[0]?.code ?? 'FR-01'],
  };
}

// JSON keeps the actual PM goal projection; it never creates a formal handoff receipt.
function parseGoalJson(raw: string, workflowId: string): GoalSpec {
  try {
    const packet = JSON.parse(raw);
    const goal = packet?.goalSpec ?? packet;
    const text = (v: unknown): v is string => typeof v === 'string';
    const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);
    if (!goal || !text(goal.title) || !goal.title.trim() || !text(goal.goal) || !goal.goal.trim() ||
        !['inputs', 'outputs', 'constraints', 'domainRules'].every(k => texts(goal[k])) ||
        !Array.isArray(goal.requirements) || !goal.requirements.length ||
        !goal.requirements.every((r: GoalRequirement) => r && [r.id, r.code, r.title, r.description, r.verifyHint].every(text) && ['must', 'should'].includes(r.priority)) ||
        !Array.isArray(goal.acceptanceCriteria) || !goal.acceptanceCriteria.length ||
        !goal.acceptanceCriteria.every((a: AcceptanceCriterion) => a && [a.id, a.code, a.label].every(text) &&
          (a.requirementId === undefined || goal.requirements.some((r: GoalRequirement) => r.id === a.requirementId)) &&
          (a.verifyCommand === undefined || text(a.verifyCommand))) ||
        !Array.isArray(goal.assumptions) || !goal.assumptions.every((a: GoalAssumption) => a &&
          [a.id, a.text, a.rationale].every(text) && ['doc', 'suggested', 'user_confirmed'].includes(a.source)) ||
        (goal.modules !== undefined && (!Array.isArray(goal.modules) || !goal.modules.every((m: DesignSpecModule) => m &&
          [m.name, m.summary].every(text) && ['contract', 'backend', 'frontend', 'data', 'security', 'integration'].includes(m.layer) &&
          texts(m.artifacts) && texts(m.relatedFrCodes) && m.relatedFrCodes.every(code => goal.requirements.some((r: GoalRequirement) => r.code === code)))))) {
      throw new Error('GoalSpec 必须包含字段：title、goal、inputs、outputs、constraints、domainRules、requirements、acceptanceCriteria、assumptions；modules 可选。');
    }
    if (new Set(goal.requirements.map((r: GoalRequirement) => r.code)).size !== goal.requirements.length ||
        new Set(goal.requirements.map((r: GoalRequirement) => r.id)).size !== goal.requirements.length ||
        new Set(goal.acceptanceCriteria.map((a: AcceptanceCriterion) => a.id)).size !== goal.acceptanceCriteria.length) throw new Error('需求或验收标准 ID 重复。');
    return {id: `spec-${randomUUID().slice(0, 8)}`, workflowId, rawMarkdown: text(goal.rawMarkdown) ? goal.rawMarkdown : raw,
      title: goal.title, goal: goal.goal, inputs: goal.inputs, outputs: goal.outputs, constraints: goal.constraints,
      domainRules: goal.domainRules, modules: goal.modules, requirements: goal.requirements,
      acceptanceCriteria: goal.acceptanceCriteria.map((a: AcceptanceCriterion) => ({...a, verified: false, evidenceNodeId: undefined})),
      assumptions: goal.assumptions, updatedAt: new Date().toISOString()};
  } catch (error) {
    throw new OrchestratorError('SPEC_INVALID', `JSON 规格无效，请粘贴 PM 输入的 goalSpec 或完整 GoalSpec： ${(error as Error).message}`, 422);
  }
}

export function parseRequirementsMarkdown(input: {
  readonly workflowId: string;
  readonly rawMarkdown: string;
  readonly titleHint?: string;
  readonly defaultVerifyCommand?: string;
}): GoalSpec {
  const raw = input.rawMarkdown.trim().replace(/^```(?:json|markdown|md)\s*\n([\s\S]*?)\n```$/i, '$1');
  if (/^[{\[]/.test(raw)) return parseGoalJson(raw, input.workflowId);
  if (!raw || !/[\p{L}\p{N}]/u.test(raw) || /^```|^<(!doctype|html)/i.test(raw)) {
    throw new OrchestratorError('SPEC_INVALID', '无法识别规格，请输入 Markdown、纯文本需求或 PM JSON。', 422);
  }
  const now = new Date().toISOString();
  const lines = raw.split(/\r?\n/);

  let parsedTitle = input.titleHint?.trim() ?? '';
  let activeSection: SectionKey = 'goal';

  const buckets: Record<SectionKey, string[]> = {
    goal: [],
    modules: [],
    inputs: [],
    outputs: [],
    constraints: [],
    domainRules: [],
    requirements: [],
    acceptance: [],
    assumptions: [],
    other: [],
  };

  const prdRequirements: GoalRequirement[] = [];
  const prdAcceptance: AcceptanceCriterion[] = [];
  let currentPrd: GoalRequirement | undefined;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    const prdHeading = /^###\s+((?:FR|NFR)-[A-Za-z0-9_-]+)\s+·\s+(.+)$/.exec(trimmed);
    if (prdHeading) {
      currentPrd = {id: prdHeading[1]!, code: prdHeading[1]!, title: prdHeading[2]!, description: '',
        priority: 'must', verifyHint: input.defaultVerifyCommand ?? 'echo Verification gate passed'};
      prdRequirements.push(currentPrd);
      continue;
    }
    if (/^##\s/.test(trimmed)) currentPrd = undefined;
    if (currentPrd) {
      const ac = /^-\s+\*\*(AC-[A-Za-z0-9_-]+)\*\*\s+(.+)$/.exec(trimmed);
      if (ac) prdAcceptance.push({id: ac[1]!, code: ac[1]!, label: ac[2]!, requirementId: currentPrd.id, verified: false});
      else if (trimmed.startsWith('优先级 ')) {
        currentPrd = {...currentPrd, priority: /^优先级 must/.test(trimmed) ? 'must' : 'should'};
        prdRequirements[prdRequirements.length - 1] = currentPrd;
      } else {
        currentPrd = {...currentPrd, description: [currentPrd.description, cleanBullet(trimmed)].filter(Boolean).join('\n')};
        prdRequirements[prdRequirements.length - 1] = currentPrd;
      }
      continue;
    }
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1 && !parsedTitle) {
      parsedTitle = h1[1]!.trim();
      continue;
    }
    const h2 = /^#{2,4}\s+(.+)$/.exec(trimmed);
    if (h2) {
      if (h2[1] === '背景与目标' && /###\s+(FR|NFR)-/.test(raw)) buckets.goal.length = 0;
      activeSection = classifyHeading(h2[1]!);
      continue;
    }
    buckets[activeSection].push(cleanBullet(trimmed));
  }

  const title = parsedTitle || '未命名设计规格';
  const goal =
    buckets.goal.join(' ').trim() ||
    buckets.other[0] ||
    `交付经过验证的实现：${title}`;

  const rawReqLines =
    buckets.requirements.length > 0
      ? buckets.requirements
      : buckets.other.length > 0
        ? buckets.other
        : [goal];

  const requirements: GoalRequirement[] = prdRequirements.length ? prdRequirements : rawReqLines.map((line, index) => {
    const codeMatch = /^(?:\*\*)?(FR-\d+|REQ-\d+)(?:\*\*)?[:：\s-]+(.+)$/i.exec(
      line,
    );
    const code = codeMatch
      ? codeMatch[1]!.toUpperCase()
      : `FR-${String(index + 1).padStart(2, '0')}`;
    const body = codeMatch ? codeMatch[2]!.trim() : line;
    const colonSplit = body.split(/[:：]\s+/);
    const shortTitle =
      colonSplit[0] && colonSplit[0].length <= 64
        ? colonSplit[0].trim()
        : body.slice(0, 56);
    const shouldFlag = /\bshould\b|optional|可选|建议/i.test(body);
    return {
      id: `req-${index + 1}-${randomUUID().slice(0, 6)}`,
      code,
      title: shortTitle,
      description: body,
      priority: shouldFlag ? 'should' : 'must',
      verifyHint: input.defaultVerifyCommand ?? 'echo Verification gate passed',
    };
  });

  const modules: DesignSpecModule[] = buckets.modules.map((line, idx) =>
    parseModuleBullet(line, idx, requirements),
  );

  const acceptanceCriteria: AcceptanceCriterion[] = prdRequirements.length ? prdAcceptance : (
    buckets.acceptance.length > 0
      ? buckets.acceptance
      : requirements.slice(0, 3).map(r => `验证 ${r.code}: ${r.title}`)
  ).map((line, index) => {
    const codeMatch = /^(?:\*\*)?(AC-\d+)(?:\*\*)?[:：\s-]+(.+)$/i.exec(line);
    const code = codeMatch
      ? codeMatch[1]!.toUpperCase()
      : `AC-${String(index + 1).padStart(2, '0')}`;
    const label = codeMatch ? codeMatch[2]!.trim() : line;
    const cmdMatch = /`([^`]+)`/.exec(label);
    return {
      id: `ac-${index + 1}-${randomUUID().slice(0, 6)}`,
      code,
      label,
      verifyCommand: cmdMatch?.[1] ?? input.defaultVerifyCommand,
      verified: false,
    };
  });

  const assumptions: GoalAssumption[] = buckets.assumptions.map(
    (text, idx) => ({
      id: `asm-doc-${idx + 1}`,
      text,
      source: 'doc',
      rationale: '直接从设计规格中提取。',
    }),
  );

  if (buckets.inputs.length === 0) {
    assumptions.push({
      id: 'asm-sug-inputs',
      text: '以工作区仓库源码树作为主要输入状态。',
      source: 'suggested',
      rationale:
        'Markdown 中没有明确的输入章节，因此提出此建议。',
    });
  }
  if (buckets.outputs.length === 0) {
    assumptions.push({
      id: 'asm-sug-outputs',
      text: '交付物包括已验证的提交差异、门禁退出报告及工作分解结构审计包。',
      source: 'suggested',
      rationale: '未指定明确的输出章节，因此提出此建议。',
    });
  }
  if (buckets.acceptance.length === 0 && !prdAcceptance.length) {
    assumptions.push({
      id: 'asm-sug-ac',
      text: '已根据主要功能需求自动生成验收标准。',
      source: 'suggested',
      rationale:
        '锁定工作流版本用于正式运行前，请审查建议的验收标准。',
    });
  }

  return {
    id: `spec-${randomUUID().slice(0, 8)}`,
    workflowId: input.workflowId,
    rawMarkdown: input.rawMarkdown,
    title,
    goal,
    modules,
    inputs:
      buckets.inputs.length > 0
        ? buckets.inputs
        : [
            '已确认的设计规格（Markdown）',
            '目标 Git 仓库',
          ],
    outputs:
      buckets.outputs.length > 0
        ? buckets.outputs
        : [
            '已实现并测试的源码改动',
            '验证与审计包',
          ],
    constraints:
      buckets.constraints.length > 0
        ? buckets.constraints
        : [
            '所有文件改动必须限定在分配的 Git 隔离工作目录内。',
            '验证门禁失败时必须阻断执行。',
          ],
    domainRules: buckets.domainRules,
    requirements,
    acceptanceCriteria,
    assumptions,
    updatedAt: now,
  };
}

export interface PlannedTwinGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly resolvedCustomization?: WorkflowCustomization;
  readonly slices?: readonly PmDecompositionSlice[];
}

export function planTwinGraphFromGoalSpec(input: {
  readonly scopeId: string;
  readonly goalSpec: GoalSpec;
  readonly capabilities: readonly CapabilityAdapterManifest[];
  readonly healthProfiles: readonly CapabilityHealthProfile[];
  readonly permissionTier: PermissionTier;
  readonly verifyCommand: string;
  readonly customization?: Partial<WorkflowCustomization>;
  readonly pmSlices?: readonly PmDecompositionSlice[];
  readonly domainTerms?: readonly DomainTermEntry[];
}): PlannedTwinGraph {
  return planCustomizableTwinGraph(input);
}
