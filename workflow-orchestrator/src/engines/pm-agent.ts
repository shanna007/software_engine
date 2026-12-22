/**
 * PM Agent Task Decomposer.
 *
 * Transforms any Design Spec (`GoalSpec` + extracted architecture modules) into
 * modular, non-overlapping SE development task slices with DDD glossary bindings,
 * SkillsBank context injection, and optional hybrid LLM decomposition fallback.
 */

import {randomUUID} from 'node:crypto';
import type {ProviderSecretLookup} from '../adapters/contracts.ts';
import {postJsonWithOptionalProxy} from '../adapters/native-api.ts';
import {
  buildStructuralPmSlices,
  resolveWorkflowCustomization,
} from '../core/pm-planner.ts';
import {renderUbiquitousLanguageSection} from '../core/ddd.ts';
import type {
  DesignSpecModule,
  GoalSpec,
  PmDecompositionReport,
  PmDecompositionSlice,
  WorkflowCustomization,
} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';
import {OrchestratorError} from '../shared/errors.ts';

export class PmAgentDecomposer {
  private readonly store: OrchestratorStore;
  private readonly resolveProvider?: ProviderSecretLookup;

  constructor(
    store: OrchestratorStore,
    resolveProvider?: ProviderSecretLookup,
  ) {
    this.store = store;
    this.resolveProvider = resolveProvider;
  }

  decomposeStructural(input: {
    readonly workflowId: string;
    readonly goalSpec: GoalSpec;
    readonly customization?: Partial<WorkflowCustomization>;
    readonly permissionTier: 'turbo' | 'supervised' | 'strict';
  }): {
    readonly report: PmDecompositionReport;
    readonly customization: WorkflowCustomization;
  } {
    const resolved = resolveWorkflowCustomization(
      input.customization,
      input.permissionTier,
    );
    const domainTerms = this.store.listDomainTerms();
    const skills = this.store.listSkills().slice(0, 3);

    const slices = buildStructuralPmSlices({
      goalSpec: input.goalSpec,
      customization: resolved,
      domainTerms: resolved.dddStrictCheck ? domainTerms : [],
    });

    const moduleCount = input.goalSpec.modules?.length ?? 0;
    const pmNarrative = [
      `项目管理智能体已分析 "${input.goalSpec.title}"，使用模板 "${resolved.templatePreset}"`,
      `(${moduleCount > 0 ? `${moduleCount} 个明确的设计规格模块` : '根据功能需求推导的模块'} -> ${slices.length} 个并行阶段 2 任务切片，最大执行者数量=${resolved.maxParallelWorkers}).`,
      resolved.includeHumanGate
        ? '并行修改前已启用人工签核门禁。'
        : '已启用阶段 1 → 阶段 2 自动交接。',
      resolved.includeSecurityPass
        ? '已启用合并前安全与约束扫描。'
        : '采用精简集成流程，不单独执行安全检查。',
    ].join(' ');

    const report: PmDecompositionReport = {
      id: `pm-${randomUUID().slice(0, 8)}`,
      workflowId: input.workflowId,
      mode: 'structural_pm',
      templatePreset: resolved.templatePreset,
      detectedModules: input.goalSpec.modules ?? [],
      slices,
      pmNarrative,
      skillsApplied: skills.map(s => s.slug),
      createdAt: new Date().toISOString(),
    };

    return {report, customization: resolved};
  }

  async decomposeHybrid(input: {
    readonly workflowId: string;
    readonly goalSpec: GoalSpec;
    readonly customization?: Partial<WorkflowCustomization>;
    readonly permissionTier: 'turbo' | 'supervised' | 'strict';
    readonly requireDeepSeek?: boolean;
    readonly maxAttempts?: number;
  }): Promise<{
    readonly report: PmDecompositionReport;
    readonly customization: WorkflowCustomization;
  }> {
    const baseline = this.decomposeStructural(input);
    if (input.requireDeepSeek) {
      const provider = this.resolveProvider?.('deepseek');
      if (!provider?.apiKey || provider.protocol !== 'openai-compatible' ||
          provider.baseUrl.replace(/\/$/, '') !== 'https://api.deepseek.com/v1') {
        throw new OrchestratorError('CAPABILITY_UNAVAILABLE', '正式 PM 需要 DeepSeek 密钥、OpenAI 兼容协议及 https://api.deepseek.com/v1', 422);
      }
      const messages = [
        {role: 'system', content: '你是软件工程 PM。只输出 JSON，完整保留原始 FR/AC 与模块文件范围，不得新增文件或遗漏覆盖。'},
        {role: 'user', content: `根据确认设计生成任务切片。若存在工程蓝图，必须每个设计模块恰好生成一个切片，切片数等于模块数；并行 worker 上限只限制同时运行数，不限制任务总数。每个切片必须输出 moduleId、该模块全部蓝图文件的精确路径和全部 relatedFrCodes，不得跨模块分配文件。若无工程蓝图，切片数为 1..${baseline.customization.maxParallelWorkers}。rationale 写明实现步骤、相关 AC 与验证方法。\n${JSON.stringify(input.goalSpec)}\n严格返回 {"narrative": string, "slices": [{"moduleId": string, "title": string, "layer": "backend"|"frontend"|"data"|"security"|"integration"|"contract", "fileScope": string[], "requirementRefs": string[], "rationale": string}]}`},
      ];
      let failure = '';
      const maxAttempts = input.maxAttempts ?? 3;
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) throw new OrchestratorError('VALIDATION_ERROR', 'maxAttempts必须为1..3');
      const modelAttempts: NonNullable<PmDecompositionReport['modelAttempts']>[number][] = [];
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const started = Date.now();
        const record = {attempt, startedAt: new Date(started).toISOString(), durationMs: 0, outcome: 'failed',
          model: null as string | null, inputTokens: null as number | null, outputTokens: null as number | null, diagnostic: ''};
        modelAttempts.push(record);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 60_000);
        try {
          const response = await postJsonWithOptionalProxy(
            'https://api.deepseek.com/v1/chat/completions',
            {'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}`},
            {model: 'deepseek-flash', response_format: {type: 'json_object'}, thinking: {type: 'disabled'},
              max_tokens: 8192, temperature: 0.2, messages},
            controller.signal, 1,
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = response.json() as Record<string, unknown>;
          record.model = typeof data.model === 'string' ? data.model : null;
          const usage = data.usage as Record<string, unknown> | undefined;
          record.inputTokens = typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : null;
          record.outputTokens = typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null;
          let parsed: unknown;
          try {parsed = JSON.parse(extractLlmText(data, false));}
          catch {throw new Error('响应不是有效 JSON 对象');}
          const slices = validateStrictPmOutput(parsed, input.goalSpec, baseline.customization.maxParallelWorkers);
          record.outcome = 'completed';
          return {customization: baseline.customization, report: {...baseline.report, mode: 'llm_assisted',
            slices, pmNarrative: (parsed as {narrative: string}).narrative, modelAttempts}};
        } catch (error) {
          // Never expose provider bodies, transport errors or model output, which may echo credentials.
          failure = controller.signal.aborted ? '请求超过 60000ms' :
            error instanceof PmOutputError ? error.message :
            error instanceof Error && /^(HTTP \d{3}|响应不是有效 JSON 对象)$/.test(error.message) ? error.message : '模型网络请求失败';
          messages.push({role: 'user', content: `第 ${attempt} 次未通过：${failure}。请修正并重新输出完整 JSON。`});
          record.diagnostic = failure;
        } finally {clearTimeout(timer); record.durationMs = Date.now() - started;}
      }
      throw new OrchestratorError('SPEC_INVALID', `正式 PM 在 ${maxAttempts} 次尝试后失败：${failure}；未创建工作流，未回退结构化生成`, 422, {modelAttempts});
    }
    if (
      baseline.customization.pmAgentMode !== 'hybrid_llm' ||
      !this.resolveProvider
    ) {
      return baseline;
    }

    const providers = this.store.listModelProviders(() => ({
      hasApiKey: false,
      maskedKeyHint: '',
    }));
    const orderedProviders = [...providers].sort((a, b) =>
      a.id === 'deepseek' ? -1 : b.id === 'deepseek' ? 1 : 0,
    );
    const activeProvider = orderedProviders
      .map(p => this.resolveProvider!(p.id))
      .find(p => p && p.apiKey && p.apiKey.trim().length > 0);

    if (!activeProvider?.apiKey) {
      return baseline;
    }

    const fallback = (reason: string) => ({...baseline, report: {...baseline.report,
      pmNarrative: `${baseline.report.pmNarrative} 在线 PM 未完成，已显示结构化分解；检查模型配置后可重新导入 (${reason})`,
    }});
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const skillsText = this.store
        .listSkills()
        .slice(0, 3)
        .map(s => `- ${s.slug}: ${s.content}`)
        .join('\n');
      const dddText = renderUbiquitousLanguageSection(
        this.store.listDomainTerms().slice(0, 6),
      );
      const userPrompt = [
        `拆解设计规格 "${input.goalSpec.title}"，生成 2..${baseline.customization.maxParallelWorkers} 个并行软件工程任务切片。`,
        `目标：${input.goalSpec.goal}`,
        `模块：${(input.goalSpec.modules ?? []).map(m => `${m.name} (${m.artifacts.join(',')})`).join('; ') || '根据功能需求生成'}`,
        `需求：${input.goalSpec.requirements.map(r => `${r.code}: ${r.title}`).join('; ')}`,
        dddText,
        skillsText ? `可复用技能：\n${skillsText}` : '',
        '严格返回 JSON：{"narrative": string, "slices": [{"title": string, "layer": "backend"|"frontend"|"data"|"security"|"integration"|"contract", "fileScope": string[], "requirementRefs": string[], "rationale": string}]}',
      ]
        .filter(Boolean)
        .join('\n\n');

      const isAnthropic = activeProvider.protocol === 'anthropic-messages';
      const url = isAnthropic
        ? `${activeProvider.baseUrl.replace(/\/$/, '')}/messages`
        : `${activeProvider.baseUrl.replace(/\/$/, '')}/chat/completions`;
      const providerRow = orderedProviders.find(
        p => p.id === activeProvider.providerId,
      );
      const modelId =
        providerRow?.models[0]?.id ??
        (activeProvider.providerId === 'opencode-go'
          ? 'deepseek-v4.1-flash'
          : 'gpt-4o-mini');

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(isAnthropic
          ? {
              'x-api-key': activeProvider.apiKey,
              'anthropic-version': '2023-06-01',
            }
          : {Authorization: `Bearer ${activeProvider.apiKey}`}),
      };
      if (activeProvider.providerId === 'opencode-go') {
        headers['x-opencode-session'] = `ses-pm-${input.workflowId}`;
      }

      const lowerModel = modelId.toLowerCase();
      const useLowReasoning =
        lowerModel.includes('deepseek-v4') ||
        lowerModel.includes('dsv4') ||
        lowerModel.includes('flash');

      const bodyPayload = isAnthropic
        ? {
            model: modelId,
            max_tokens: 2048,
            messages: [{role: 'user', content: userPrompt}],
          }
        : {
            model: modelId,
            max_tokens: 2048,
            temperature: 0.2,
            ...(activeProvider.providerId === 'deepseek' ? {thinking: {type: 'disabled'}} : useLowReasoning ? {reasoning_effort: 'low'} : {}),
            messages: [
              {
                role: 'system',
                content:
                  '你是资深软件工程项目管理智能体。仅输出有效 JSON。',
              },
              {role: 'user', content: userPrompt},
            ],
          };

      const res = await postJsonWithOptionalProxy(
        url,
        headers,
        bodyPayload,
        controller.signal,
      );

      if (!res.ok) {
        return fallback(`HTTP ${res.status}`);
      }

      const data = res.json() as Record<string, unknown>;
      const rawText = extractLlmText(data, isAnthropic);
      const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
      if (!jsonMatch) {
        return fallback('JSON 无效');
      }
      const parsed = JSON.parse(jsonMatch[0]) as {
        narrative?: unknown;
        slices?: unknown;
      };
      if (!Array.isArray(parsed.slices) || parsed.slices.length < 2) {
        return fallback('缺少任务切片');
      }

      const validLayers = new Set<DesignSpecModule['layer']>([
        'contract',
        'backend',
        'frontend',
        'data',
        'security',
        'integration',
      ]);

      const llmSlices: PmDecompositionSlice[] = parsed.slices
        .slice(0, baseline.customization.maxParallelWorkers)
        .map((item, idx) => {
          const obj = item as Record<string, unknown>;
          const fallback =
            baseline.report.slices[idx] ?? baseline.report.slices[0]!;
          const rawScopes = Array.isArray(obj['fileScope'])
            ? obj['fileScope'].map(String).filter(Boolean)
            : fallback.fileScope;
          const rawRefs = Array.isArray(obj['requirementRefs'])
            ? obj['requirementRefs'].map(String).filter(Boolean)
            : fallback.requirementRefs;
          const layerStr = String(obj['layer'] ?? fallback.layer);
          const layer = validLayers.has(layerStr as DesignSpecModule['layer'])
            ? (layerStr as DesignSpecModule['layer'])
            : fallback.layer;
          return {
            ...fallback,
            code: `P2.T${idx + 1}`,
            title: String(obj['title'] ?? fallback.title).slice(0, 46),
            layer,
            fileScope: rawScopes.length > 0 ? rawScopes : fallback.fileScope,
            requirementRefs:
              rawRefs.length > 0 ? rawRefs : fallback.requirementRefs,
            rationale: String(obj['rationale'] ?? fallback.rationale),
          };
        });

      return {
        customization: baseline.customization,
        report: {
          ...baseline.report,
          mode: 'llm_assisted',
          slices: llmSlices,
          pmNarrative:
            typeof parsed.narrative === 'string' && parsed.narrative.trim()
              ? parsed.narrative.trim()
              : baseline.report.pmNarrative,
        },
      };
    } catch (error) {
      return fallback(error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
}

class PmOutputError extends Error {}

export function validateStrictPmOutput(value: unknown, goal: GoalSpec, max: number): PmDecompositionSlice[] {
  const fail = (message: string): never => {throw new PmOutputError(message);};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('要求 JSON 对象');
  const data = value as Record<string, unknown>;
  if (typeof data['narrative'] !== 'string' || !data['narrative'].trim()) return fail('narrative 必须为非空文本');
  const blueprint = goal.engineeringBlueprint;
  const modules = goal.modules ?? [];
  const sliceLimit = blueprint ? Math.max(1, modules.length) : max;
  if (!Array.isArray(data['slices']) || !data['slices'].length || data['slices'].length > sliceLimit) return fail(`slices 数量必须为 1..${sliceLimit}`);
  if (blueprint && data['slices'].length !== modules.length) return fail(`工程蓝图要求每个设计模块恰好一个切片（应为 ${modules.length} 个）`);
  const required = new Set(goal.requirements.map(r => r.code));
  const files = new Set(blueprint ? blueprint.files.map(f => f.path) : modules.flatMap(m => [...m.artifacts]));
  const layers = new Set(['contract', 'backend', 'frontend', 'data', 'security', 'integration']);
  const seenModules = new Set<string>();
  const slices = data['slices'].map((entry: unknown, index): PmDecompositionSlice => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return fail(`slices[${index}] 必须是对象`);
    const s = entry as Record<string, unknown>;
    for (const field of ['title', 'rationale']) if (typeof s[field] !== 'string' || !(s[field] as string).trim()) fail(`slices[${index}].${field} 必须非空`);
    if (typeof s['layer'] !== 'string' || !layers.has(s['layer'])) fail(`slices[${index}].layer 无效`);
    for (const [field, allowed] of [['fileScope', files], ['requirementRefs', required]] as const) {
      if (!Array.isArray(s[field]) || !s[field].length || s[field].some((v: unknown) => typeof v !== 'string' || !allowed.has(v))) fail(`slices[${index}].${field} 必须非空且仅包含确认设计中的值`);
    }
    let moduleId: string | undefined;
    if (blueprint) {
      if (typeof s['moduleId'] !== 'string') fail(`slices[${index}].moduleId 必须引用唯一设计模块`);
      moduleId = s['moduleId'] as string;
      const module = modules.find(m => m.id === moduleId);
      if (!module || seenModules.has(moduleId)) fail(`slices[${index}].moduleId 不存在或重复`);
      seenModules.add(moduleId);
      if (s['layer'] !== module.layer) fail(`模块 ${moduleId} 的任务层级必须与设计一致`);
      const owned = blueprint.files.filter(file => file.ownerModuleId === moduleId).map(file => file.path).sort();
      const actual = [...(s['fileScope'] as string[])].sort();
      if (!owned.length || JSON.stringify(actual) !== JSON.stringify(owned)) fail(`模块 ${moduleId} 的 fileScope 必须且只能包含全部所属蓝图文件：${owned.join(', ')}`);
      if (module.relatedFrCodes.some(code => !(s['requirementRefs'] as string[]).includes(code))) fail(`模块 ${moduleId} 的关联需求必须全部由同一切片覆盖`);
    }
    return {...(moduleId ? {moduleId} : {}), code: `P2.T${index + 1}`, phase: 'P2', assignedRole: 'worker', executorKind: 'agent', dependsOnCodes: [],
      title: s['title'] as string, rationale: s['rationale'] as string, layer: s['layer'] as DesignSpecModule['layer'],
      fileScope: s['fileScope'] as string[], requirementRefs: s['requirementRefs'] as string[]};
  });
  for (const code of required) if (!slices.some(s => s.requirementRefs.includes(code))) fail(`需求 ${code} 未覆盖`);
  if (blueprint && seenModules.size !== modules.length) fail('工程蓝图中的每个模块必须且只能对应一个任务切片');
  for (const [index, module] of modules.entries()) {
    if (blueprint) {
      if (!slices.some(s => s.moduleId === module.id && module.artifacts.every(file => s.fileScope.includes(file) && module.relatedFrCodes.every(r => s.requirementRefs.includes(r))))) fail(`modules[${index}] 的文件与关联 FR 未被所属切片完整覆盖`);
    } else if (module.artifacts.some(file => !slices.some(s => s.fileScope.includes(file) && module.relatedFrCodes.every(r => s.requirementRefs.includes(r))))) fail(`modules[${index}] 的文件与关联 FR 未被同一切片覆盖`);
  }
  return slices;
}

function extractLlmText(
  data: Record<string, unknown>,
  isAnthropic: boolean,
): string {
  if (isAnthropic && Array.isArray(data['content'])) {
    return data['content']
      .map(c =>
        typeof (c as {text?: unknown}).text === 'string'
          ? (c as {text: string}).text
          : '',
      )
      .join('\n');
  }
  const choices = data['choices'];
  if (Array.isArray(choices) && choices[0]) {
    const msg = (
      choices[0] as {message?: {content?: unknown; reasoning_content?: unknown}}
    ).message;
    if (typeof msg?.content === 'string' && msg.content.trim()) {
      return msg.content;
    }
    if (typeof msg?.reasoning_content === 'string') {
      return msg.reasoning_content;
    }
  }
  return '';
}
