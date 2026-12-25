import type {DesignInputDraft} from './contracts.ts';
import type {DesignBody, DesignDiagnostic} from './design-schema.ts';

export function designEvidenceIds(input: DesignInputDraft): string[] {
  return [input.baseline.id, input.baseline.approval.id, input.baseline.confirmation.id,
    input.baseline.prd.proposal.id, ...input.baseline.prd.requirements.map(r => r.id), ...input.workspace.existingPaths,
    ...input.baseline.prd.trace.flatMap(t => [...t.issueIds, ...t.ideaAndDocumentIds, ...t.acceptanceIds])];
}

export function validateDesign(body: DesignBody, input: DesignInputDraft): DesignDiagnostic[] {
  const issues: DesignDiagnostic[] = [];
  const add = (path: string, code: string, message: string, severity: 'error' | 'warning' = 'error') => issues.push({path, code, message, severity});
  const requirements = new Map(input.baseline.prd.requirements.map(r => [r.id, r]));
  const modules = new Map(body.modules.map(m => [m.id, m]));
  const existing = new Set(input.workspace.existingPaths);
  const evidence = new Set(designEvidenceIds(input));
  const unique = (ids: string[], path: string) => {if (new Set(ids).size !== ids.length) add(path, 'duplicate', '编号或引用重复');};
  if (body.engineeringBlueprint) {
    const blueprint = body.engineeringBlueprint;
    unique(blueprint.files.map(f => f.path), 'engineeringBlueprint.files.path');
    blueprint.designSystem.colorTokens.forEach((token, i) => {
      if (!/^--[a-z][a-z0-9-]*\s*:\s*\S+/i.test(token)) {
        add(`engineeringBlueprint.designSystem.colorTokens[${i}]`, 'invalid_color_token',
          '颜色 Token 必须采用 CSS 自定义属性声明格式，例如 --color-primary: #e76f51，便于各 Agent 共享并由工程检查验证');
      }
    });
    for (const [i, file] of blueprint.files.entries()) {
      const owner = modules.get(file.ownerModuleId);
      if (!owner) add(`engineeringBlueprint.files[${i}].ownerModuleId`, 'unknown_file_owner', `文件 ${file.path} 指向不存在的模块 ${file.ownerModuleId}`);
      else if (!owner.files.some(f => f.path === file.path && f.action === file.action)) add(`engineeringBlueprint.files[${i}]`, 'file_contract_mismatch', `文件 ${file.path} 的蓝图归属/动作必须与模块 ${file.ownerModuleId} 的文件清单一致`);
    }
    for (const module of body.modules) for (const file of module.files) {
      if (!blueprint.files.some(f => f.path === file.path && f.ownerModuleId === module.id && f.action === file.action)) add('engineeringBlueprint.files', 'file_contract_missing', `模块 ${module.id} 的文件 ${file.path} 未进入统一工程蓝图`);
    }
    if (blueprint.productType === 'static_web') {
      const a = blueprint.architecture;
      if (a.backendFramework !== 'none' || a.database !== 'none' || a.buildTool !== 'none' || a.packageManager !== 'none' ||
          !['vanilla_html_css_js', 'none'].includes(a.frontendFramework)) {
        add('engineeringBlueprint.architecture', 'static_web_overengineered', 'static_web 必须采用无后端、无数据库、无构建工具、无包管理器的原生前端架构；若确有复杂工程需求，应重新分类为 lightweight_app 或 complex_web');
      }
      if (!blueprint.files.some(f => f.path === 'index.html')) add('engineeringBlueprint.files', 'static_entry_missing', '静态网页蓝图必须包含 index.html');
    }
    if (!blueprint.interfaces || !blueprint.namingConventions) {
      add('engineeringBlueprint', 'incomplete_engineering_contract',
        '新设计必须显式提供 interfaces 与 namingConventions；旧版已确认快照可继续读取，但不得作为新设计确认稿。');
    }
    if (blueprint.interfaces) {
      unique(blueprint.interfaces.map(item => item.id), 'engineeringBlueprint.interfaces.id');
      const declaredInterfaces = new Map(body.interfaces.map(item => [item.id, item]));
      for (const [i, item] of blueprint.interfaces.entries()) {
        const path = `engineeringBlueprint.interfaces[${i}]`;
        const provider = modules.get(item.providerModuleId);
        if (!provider) add(`${path}.providerModuleId`, 'unknown_interface_provider', `接口 ${item.id} 的提供模块 ${item.providerModuleId} 不存在`);
        else if (!provider.files.some(file => file.path === item.sourceFile)) {
          add(`${path}.sourceFile`, 'interface_source_not_owned',
            `接口 ${item.id} 的实现文件 ${item.sourceFile} 必须属于提供模块 ${item.providerModuleId} 的文件清单`);
        }
        if (!blueprint.files.some(file => file.path === item.sourceFile && file.ownerModuleId === item.providerModuleId)) {
          add(`${path}.sourceFile`, 'interface_source_missing_from_blueprint',
            `接口 ${item.id} 的实现文件必须进入工程蓝图并由提供模块唯一拥有`);
        }
        unique(item.consumerModuleIds, `${path}.consumerModuleIds`);
        for (const consumerId of item.consumerModuleIds) if (consumerId !== 'external' && !modules.has(consumerId)) {
          add(`${path}.consumerModuleIds`, 'unknown_module', `接口 ${item.id} 的消费模块 ${consumerId} 不存在`);
        }
        if (item.kind === 'function' && !/^[a-z][A-Za-z0-9]*$/.test(item.name)) {
          add(`${path}.name`, 'invalid_function_name', '函数接口导出名称必须使用 camelCase，例如 loadTaskList');
        }
        if (item.kind === 'http' && !/^\/api(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/.test(item.name)) {
          add(`${path}.name`, 'invalid_api_path', 'HTTP API 路径必须使用 /api + kebab-case，例如 /api/task-items');
        }
        if (item.kind === 'type' && !/^[A-Z][A-Za-z0-9]*$/.test(item.name)) {
          add(`${path}.name`, 'invalid_type_name', '类型接口名称必须使用 PascalCase，例如 TaskRecord');
        }
        if (item.kind === 'function' && !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(item.name)) {
          add(`${path}.name`, 'invalid_export_symbol', '函数接口必须提供合法 JavaScript/TypeScript 导出标识符');
        }
        if (item.kind === 'http' && blueprint.productType === 'fullstack_app' &&
            provider && !['backend', 'integration'].includes(provider.layer)) {
          add(`${path}.providerModuleId`, 'http_provider_layer_mismatch',
            '全栈 HTTP API 必须由 backend 或 integration 模块提供，不能由纯 UI 模块冒充服务端接口');
        }
        const sourceContract = declaredInterfaces.get(item.id);
        if (!sourceContract) add(path, 'interface_body_mismatch', `接口 ${item.id} 未在顶层 interfaces 中定义`);
        else {
          const expectedConsumers = [...sourceContract.consumers].sort();
          const actualConsumers = [...item.consumerModuleIds].sort();
          if (sourceContract.provider !== item.providerModuleId ||
              sourceContract.kind !== item.kind ||
              JSON.stringify(expectedConsumers) !== JSON.stringify(actualConsumers) ||
              sourceContract.input !== item.input || sourceContract.result !== item.result ||
              sourceContract.failure !== item.failure || sourceContract.sideEffects !== item.sideEffects) {
            add(path, 'interface_body_mismatch', `接口 ${item.id} 与顶层 interfaces 契约不一致；provider、consumers、kind、input、result、failure、sideEffects 必须完全一致`);
          }
        }
      }
      for (const item of body.interfaces) if (!blueprint.interfaces.some(contract => contract.id === item.id)) {
        add('engineeringBlueprint.interfaces', 'interface_contract_missing', `顶层接口 ${item.id} 未进入工程蓝图的正式接口清单`);
      }
    }
    if (blueprint.namingConventions) {
      const expected = {
        fileNaming: 'kebab-case', functionNaming: 'camelCase', typeNaming: 'PascalCase',
        componentNaming: 'PascalCase', cssClassNaming: 'kebab-case', cssTokenNaming: '--kebab-case',
        apiPathNaming: '/api + kebab-case', jsonFieldNaming: 'camelCase',
      };
      for (const [key, value] of Object.entries(expected)) {
        if (blueprint.namingConventions[key as keyof typeof expected] !== value) {
          add(`engineeringBlueprint.namingConventions.${key}`, 'naming_convention_mismatch',
            `${key} 必须统一为 ${value}，不允许各 Agent 自行选择命名风格`);
        }
      }
    }
    if (blueprint.productType === 'static_web') {
      const a = blueprint.architecture;
      if (!['none', 'vanilla_html_css_js'].includes(a.frontendFramework) ||
          a.backendFramework !== 'none' || a.database !== 'none' ||
          a.buildTool !== 'none' || a.packageManager !== 'none' || a.runtime !== 'browser') {
        add('engineeringBlueprint.architecture', 'static_web_architecture_conflict',
          'static_web 必须使用浏览器原生 HTML/CSS/JS；不得引入框架、构建工具、包管理器、后端或数据库');
      }
    }
    if (blueprint.productType === 'complex_web' &&
        (blueprint.architecture.backendFramework !== 'none' || blueprint.architecture.database !== 'none')) {
      add('engineeringBlueprint.architecture', 'complex_web_backend_conflict',
        'complex_web 表示复杂前端应用；如果确实需要自建后端和数据库，应改为 fullstack_app');
    }
    const nativeFrontend = ['none', 'vanilla_html_css_js'].includes(blueprint.architecture.frontendFramework);
    if (nativeFrontend) {
      for (const file of blueprint.files) {
        const owner = modules.get(file.ownerModuleId);
        if (owner?.layer === 'frontend' && /\\.(?:ts|tsx|jsx|vue|svelte)$/i.test(file.path)) {
          add('engineeringBlueprint.files', 'frontend_framework_file_mismatch',
            `原生 HTML/CSS/JS 前端模块 ${owner.id} 不应生成 ${file.path}；请统一产品类型、前端框架和文件扩展名，不能一边声明 vanilla 一边生成 TSX/React 入口。`);
        }
      }
    }
    if (blueprint.productType === 'lightweight_app') {
      const a = blueprint.architecture;
      if (a.backendFramework !== 'none' || a.database !== 'none' || a.runtime !== 'browser') {
        add('engineeringBlueprint.architecture', 'lightweight_app_overengineered',
          'lightweight_app 默认是浏览器端轻量交互应用，不应引入后端或数据库；LocalStorage/IndexedDB 不属于后端数据库服务');
      }
      if (['react', 'vue', 'svelte'].includes(a.frontendFramework) &&
          (a.buildTool === 'none' || a.packageManager === 'none')) {
        add('engineeringBlueprint.architecture', 'lightweight_framework_toolchain_missing',
          '选择 React/Vue/Svelte 时必须同时明确构建工具与包管理器；若不需要工具链，请选择原生前端架构');
      }
    }
    if (blueprint.productType === 'complex_web') {
      const a = blueprint.architecture;
      if (!['react', 'vue', 'svelte'].includes(a.frontendFramework) ||
          a.buildTool === 'none' || a.packageManager === 'none') {
        add('engineeringBlueprint.architecture', 'complex_web_toolchain_missing',
          'complex_web 必须明确 React/Vue/Svelte、构建工具和包管理器；后端与数据库仍可为 none');
      }
    }
    if (blueprint.productType === 'fullstack_app') {
      const a = blueprint.architecture;
      if (a.backendFramework === 'none' || a.database === 'none' ||
          !['vanilla_html_css_js', 'react', 'vue', 'svelte'].includes(a.frontendFramework)) {
        add('engineeringBlueprint.architecture', 'fullstack_stack_incomplete',
          'fullstack_app 必须明确浏览器前端（原生或框架均可）、后端框架和数据库；不能仅因为网页需要数据就漏掉服务端与数据层设计');
      }
      if (!blueprint.interfaces?.some(item => item.kind === 'http')) {
        add('engineeringBlueprint.interfaces', 'fullstack_http_contract_missing',
          'fullstack_app 必须至少定义一条 HTTP API 契约，包含路径/名称、请求、响应、失败语义和副作用');
      }
    }
    if (blueprint.productType === 'fullstack_app' && blueprint.architecture.backendFramework === 'none') add('engineeringBlueprint.architecture.backendFramework', 'fullstack_backend_missing', '全栈产品必须明确后端技术栈');
    if (blueprint.productType === 'cli_tool' && blueprint.architecture.frontendFramework !== 'none') add('engineeringBlueprint.architecture.frontendFramework', 'cli_frontend_unexpected', 'CLI 工具不应无需求地引入前端框架');
  }
  const reqRefs = (ids: string[], path: string) => ids.forEach(id => {if (!requirements.has(id)) add(path, 'unknown_requirement', `未知原始需求 ${id}`);});
  const modRefs = (ids: string[], path: string) => ids.forEach(id => {if (!modules.has(id)) add(path, 'unknown_module', `未知模块 ${id}`);});
  unique(body.modules.map(m => m.id), 'modules.id');
  unique(body.modules.map(m => m.name), 'modules.name');
  unique(body.interfaces.map(i => i.id), 'interfaces.id');
  unique(body.trace.map(t => t.requirementId), 'trace.requirementId');
  const writers = new Map<string, string>();
  body.modules.forEach((m, i) => {
    const path = `modules[${i}]`;
    reqRefs(m.requirementIds, `${path}.requirementIds`); unique(m.requirementIds, `${path}.requirementIds`);
    modRefs(m.dependsOn, `${path}.dependsOn`); unique(m.dependsOn, `${path}.dependsOn`);
    unique(m.files.map(f => f.path), `${path}.files`);
    m.files.forEach((f, j) => {
      const p = `${path}.files[${j}]`;
      if (/[\\:*?"<>|`\x00-\x1f]/.test(f.path) || f.path.split('/').some(s => !s || s === '.' || s === '..' || s.toLowerCase() === '.git') || f.path.startsWith('/')) add(p, 'unsafe_path', '文件必须为工程内具体相对路径，不接受通配符、绝对路径、Git 元数据或目录跳转');
      if (f.action === 'create' ? existing.has(f.path) : !existing.has(f.path)) add(p, 'file_action', 'create 必须是拟新增文件，modify/reuse 必须指向选定提交内已有文件');
      if (f.action !== 'reuse') {
        const key = f.path.toLowerCase();
        const owner = [...writers].find(([other]) => other === key || other.startsWith(`${key}/`) || key.startsWith(`${other}/`));
        if (owner) add(p, 'overlapping_write', `文件写入责任与模块 ${owner[1]} 重叠`);
        writers.set(key, m.id);
      }
    });
  });
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string) => {
    if (visiting.has(id)) {add(`modules.${id}.dependsOn`, 'dependency_cycle', '模块依赖形成环'); return;}
    if (visited.has(id)) return;
    visiting.add(id); modules.get(id)?.dependsOn.forEach(visit); visiting.delete(id); visited.add(id);
  };
  modules.forEach(m => visit(m.id));
  body.interfaces.forEach((c, i) => {
    modRefs([c.provider, ...c.consumers.filter(id => id !== 'external')], `interfaces[${i}]`);
    for (const id of c.consumers) if (id !== 'external' && id !== c.provider && !modules.get(id)?.dependsOn.includes(c.provider)) add(`interfaces[${i}].consumers`, 'missing_dependency', `${id} 消费 ${c.provider} 的接口但未声明依赖`);
  });
  body.modules.forEach((m, i) => m.dependsOn.forEach(id => {
    if (!body.interfaces.some(c => c.provider === id && c.consumers.includes(m.id))) add(`modules[${i}].dependsOn`, 'missing_interface', `${m.id} 与 ${id} 缺少跨模块契约`);
  }));
  for (const r of requirements.values()) {
    const t = body.trace.find(t => t.requirementId === r.id);
    if (!t) {add('trace', 'uncovered_requirement', `${r.id} 缺少实现及验收追踪`); continue;}
    modRefs(t.moduleIds, `trace.${r.id}.moduleIds`); unique(t.moduleIds, `trace.${r.id}.moduleIds`);
    const owners = body.modules.filter(m => m.requirementIds.includes(r.id)).map(m => m.id);
    if (!owners.length || owners.length !== t.moduleIds.length || owners.some(id => !t.moduleIds.includes(id))) add(`trace.${r.id}`, 'ownership_mismatch', `需求的模块归属与追踪表不一致；trace.moduleIds 必须等于声明此需求的模块：${owners.join(', ')}；收到：${t.moduleIds.join(', ')}`);
    unique(t.acceptance.map(a => a.acceptanceId), `trace.${r.id}.acceptance`);
    for (const a of r.acceptance) if (!t.acceptance.some(v => v.acceptanceId === a.id)) add(`trace.${r.id}.acceptance`, 'uncovered_ac', `${a.id} 缺少验证方法和预期证据`);
    t.acceptance.forEach(a => {if (!r.acceptance.some(v => v.id === a.acceptanceId)) add(`trace.${r.id}.acceptance`, 'unknown_ac', `${a.acceptanceId} 不属于原始需求`);});
    if (r.kind === 'nonfunctional' && owners.some(id => !body.quality.some(q => q.requirementId === r.id && q.moduleIds.includes(id)))) add('quality', 'uncovered_nfr', `${r.id} 缺少适用模块的观测及判定条件`);
    for (const dep of r.dependencies) {
      const targets = body.modules.filter(m => m.requirementIds.includes(dep));
      if (!owners.some(id => targets.some(target => target.id === id || modules.get(id)?.dependsOn.includes(target.id)))) add(`trace.${r.id}`, 'requirement_dependency', `未体现对需求 ${dep} 的依赖`);
    }
  }
  body.trace.forEach((t, i) => reqRefs([t.requirementId], `trace[${i}]`));
  body.quality.forEach((q, i) => {
    reqRefs([q.requirementId], `quality[${i}]`); modRefs(q.moduleIds, `quality[${i}].moduleIds`);
    if (q.moduleIds.some(id => !modules.get(id)?.requirementIds.includes(q.requirementId))) add(`quality[${i}]`, 'quality_ownership', '质量要求未关联到适用模块');
  });
  for (const group of ['decisions', 'assumptions'] as const) {
    unique(body[group].map(item => item.id), `${group}.id`);
    body[group].forEach((item, i) => {
      reqRefs(item.requirementIds, `${group}[${i}].requirementIds`);
      item.evidence.forEach(id => {if (!evidence.has(id)) add(`${group}[${i}].evidence`, 'unknown_evidence', `证据 ${id} 不在 allowedEvidenceIds 中，请使用给定的有效证据 ID`);});
      if (!item.evidence.length) add(`${group}[${i}].evidence`, 'unsupported_assumption', '假设缺少证据，需要人工确认', 'warning');
    });
  }
  body.unresolved.forEach((u, i) => reqRefs(u.requirementIds, `unresolved[${i}].requirementIds`));
  unique((body.designChecks ?? []).map(c => c.id), 'designChecks.id');
  const upstreamAcIds = new Set(input.baseline.prd.requirements.flatMap(r => r.acceptance.map(a => a.id)));
  (body.designChecks ?? []).forEach((c, i) => {
    const path = `designChecks[${i}]`;
    if (upstreamAcIds.has(c.id)) add(`${path}.id`, 'upstream_ac_collision', '设计补充检查不得使用上游 AC 编号');
    reqRefs(c.requirementIds, `${path}.requirementIds`); modRefs(c.moduleIds, `${path}.moduleIds`);
    unique(c.requirementIds, `${path}.requirementIds`); unique(c.moduleIds, `${path}.moduleIds`);
    const origin = c.source.kind === 'decision' ? body.decisions.find(d => d.id === c.source.id)?.requirementIds
      : c.source.kind === 'quality' ? body.quality.filter(q => q.requirementId === c.source.id).map(q => q.requirementId)
      : body.interfaces.filter(api => api.id === c.source.id).flatMap(api => [api.provider, ...api.consumers]
        .flatMap(id => modules.get(id)?.requirementIds ?? []));
    if (!origin?.length) add(`${path}.source`, 'unknown_check_source', '补充检查必须引用本修订的真实决策、接口或质量要求');
    else if (c.requirementIds.some(id => !origin.includes(id))) add(`${path}.requirementIds`, 'check_source_mismatch', '关联需求与补充检查的来源不一致');
    const sourceModules = c.source.kind === 'interface' ? body.interfaces.filter(api => api.id === c.source.id).flatMap(api => [api.provider, ...api.consumers])
      : c.source.kind === 'quality' ? body.quality.filter(q => q.requirementId === c.source.id).flatMap(q => q.moduleIds) : null;
    if (sourceModules && c.moduleIds.some(id => !sourceModules.includes(id))) add(`${path}.moduleIds`, 'check_source_modules', '检查模块超出来源接口或质量要求的适用模块');
    if (c.moduleIds.some(id => !modules.get(id)?.requirementIds.some(r => c.requirementIds.includes(r))) ||
      c.requirementIds.some(r => !c.moduleIds.some(id => modules.get(id)?.requirementIds.includes(r)))) add(`${path}.moduleIds`, 'check_ownership', '补充检查的模块和关联需求缺少实现归属');
  });
  return issues;
}
