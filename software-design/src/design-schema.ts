import {array, boolean, choice, identifier, integer, object, string, type Validated} from '../../requirements-engineering/src/schema.ts';

const text = string(6000);
const texts = array(text, 0, 100);
const refs = array(identifier, 1, 100);
const baseGenerationRequestSchema = object({
  expectedHash: string(64, 64, /^[a-f0-9]{64}$/), providerId: identifier, model: string(120), feedback: string(6000, 0),
});
export type GenerationRequest = Validated<typeof baseGenerationRequestSchema> & {maxAttempts?: number};
export const generationRequestSchema = {
  parse(value: unknown): GenerationRequest {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'maxAttempts')) {
      const {maxAttempts, ...base} = value as Record<string, unknown>;
      return {...baseGenerationRequestSchema.parse(base), maxAttempts: integer(1, 20).parse(maxAttempts)};
    }
    return baseGenerationRequestSchema.parse(value);
  },
};

export const designCheckSchema = object({
  id: string(80, 1, /^DC-[A-Za-z0-9_-]+$/),
  source: object({kind: choice('decision', 'interface', 'quality'), id: identifier}),
  rationale: text, requirementIds: refs, moduleIds: refs, method: text, expectedEvidence: text,
});
export type DesignCheck = Validated<typeof designCheckSchema>;
const designChecksSchema = array(designCheckSchema, 0, 100);
const blueprintInterfaceSchema = object({
  id: identifier,
  name: string(160),
  providerModuleId: identifier,
  consumerModuleIds: array(identifier, 1, 100),
  kind: choice('function', 'cli', 'http', 'file', 'event'),
  sourceFile: string(512),
  input: text,
  result: text,
  failure: text,
  sideEffects: text,
});
const blueprintNamingSchema = object({
  fileNaming: string(120),
  functionNaming: string(120),
  typeNaming: string(120),
  componentNaming: string(120),
  cssClassNaming: string(120),
  cssTokenNaming: string(120),
  apiPathNaming: string(120),
  jsonFieldNaming: string(120),
});
const baseEngineeringBlueprintSchema = object({
  productType: choice('static_web', 'lightweight_app', 'complex_web', 'fullstack_app', 'cli_tool', 'library', 'automation', 'desktop_app', 'mobile_app', 'unknown'),
  complexity: choice('simple', 'moderate', 'complex'), rationale: text,
  architecture: object({
    frontendFramework: choice('none', 'vanilla_html_css_js', 'react', 'vue', 'svelte'),
    backendFramework: choice('none', 'node', 'python', 'java', 'go', 'dotnet', 'rust', 'other'),
    database: choice('none', 'sqlite', 'postgresql', 'mysql', 'mongodb', 'other'),
    buildTool: choice('none', 'vite', 'webpack', 'other'),
    packageManager: choice('none', 'npm', 'pnpm', 'yarn', 'other'),
    runtime: choice('browser', 'node', 'python', 'desktop', 'mobile', 'mixed'),
    startCommand: string(500, 0), buildCommand: string(500, 0), testCommand: string(500, 0),
  }),
  files: array(object({path: string(512), purpose: text, required: boolean, ownerModuleId: identifier,
    action: choice('create', 'modify', 'reuse')}), 1, 200),
  designSystem: object({visualDirection: text, colorTokens: texts, typography: texts, spacing: texts, layout: text,
    components: texts, interactionStates: texts, responsiveRules: texts, accessibility: texts}),
  rules: object({must: texts, mustNot: texts}),
});
export type EngineeringBlueprint = Validated<typeof baseEngineeringBlueprintSchema> & {
  interfaces?: Array<Validated<typeof blueprintInterfaceSchema>>;
  namingConventions?: Validated<typeof blueprintNamingSchema>;
};
/** Legacy frozen blueprints remain readable; every new design must provide both extensions. */
export const engineeringBlueprintSchema = {
  json: {...baseEngineeringBlueprintSchema.json,
    required: [...((baseEngineeringBlueprintSchema.json as {required: string[]}).required), 'interfaces', 'namingConventions'],
    properties: {...((baseEngineeringBlueprintSchema.json as {properties: Record<string, unknown>}).properties),
      interfaces: array(blueprintInterfaceSchema, 0, 200).json,
      namingConventions: blueprintNamingSchema.json}},
  parse(value: unknown, path = '$'): EngineeringBlueprint {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return baseEngineeringBlueprintSchema.parse(value, path) as EngineeringBlueprint;
    }
    const record = value as Record<string, unknown>;
    const {interfaces, namingConventions, ...base} = record;
    return {
      ...baseEngineeringBlueprintSchema.parse(base, path),
      ...(interfaces !== undefined ? {interfaces: array(blueprintInterfaceSchema, 0, 200).parse(interfaces, path + '.interfaces')} : {}),
      ...(namingConventions !== undefined ? {namingConventions: blueprintNamingSchema.parse(namingConventions, path + '.namingConventions')} : {}),
    };
  },
};
const baseDesignBodySchema = object({
  schemaVersion: integer(1, 1), title: string(160), goal: text,
  inputs: array(text, 1, 100), outputs: array(text, 1, 100),
  modules: array(object({
    id: identifier, name: string(160), layer: choice('frontend', 'backend', 'data', 'integration', 'contract', 'security'),
    responsibility: text, inputs: texts, outputs: texts, requirementIds: refs, dependsOn: array(identifier, 0, 100),
    files: array(object({path: string(512), action: choice('create', 'modify', 'reuse')}), 1, 100),
  }), 1, 100),
  interfaces: array(object({
    id: identifier, provider: identifier, consumers: refs, kind: choice('function', 'cli', 'http', 'file', 'event'),
    input: text, result: text, failure: text, sideEffects: text,
  }), 0, 100),
  dataRules: texts, constraints: texts,
  quality: array(object({requirementId: identifier, moduleIds: refs, method: text, passCondition: text}), 0, 100),
  decisions: array(object({id: identifier, decision: text, rationale: text, alternatives: texts, requirementIds: refs, evidence: array(string(512), 1, 100)}), 1, 100),
  assumptions: array(object({id: identifier, text, requirementIds: refs, evidence: array(string(512), 0, 100), verification: text}), 0, 100),
  trace: array(object({
    requirementId: identifier, moduleIds: refs,
    acceptance: array(object({acceptanceId: identifier, method: text, expectedEvidence: text}), 1, 100),
  }), 1, 100),
  unresolved: array(object({id: identifier, question: text, owner: string(160), requirementIds: refs, blocking: boolean}), 0, 100),
});
export type DesignBody = Validated<typeof baseDesignBodySchema> & {designChecks?: DesignCheck[]; engineeringBlueprint?: EngineeringBlueprint};
/** Optional extension: old frozen bodies keep their exact representation and digest. */
export const designBodySchema = {
  json: {...baseDesignBodySchema.json, properties: {
    ...(baseDesignBodySchema.json as {properties: Record<string, unknown>}).properties,
    designChecks: designChecksSchema.json,
    engineeringBlueprint: engineeringBlueprintSchema.json,
  }},
  parse(value: unknown, path = '$'): DesignBody {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        (Object.hasOwn(value, 'designChecks') || Object.hasOwn(value, 'engineeringBlueprint'))) {
      const {designChecks, engineeringBlueprint, ...base} = value as Record<string, unknown>;
      return {
        ...baseDesignBodySchema.parse(base, path),
        ...(designChecks !== undefined ? {designChecks: designChecksSchema.parse(designChecks, `${path}.designChecks`)} : {}),
        ...(engineeringBlueprint !== undefined ? {engineeringBlueprint: engineeringBlueprintSchema.parse(engineeringBlueprint, `${path}.engineeringBlueprint`)} : {}),
      };
    }
    return baseDesignBodySchema.parse(value, path);
  },
};
export interface DesignDiagnostic {path: string; code: string; message: string; severity: 'error' | 'warning'}
): EngineeringBlueprint {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return baseEngineeringBlueprintSchema.parse(value, path) as EngineeringBlueprint;
    const record = value as Record<string, unknown>;
    const {interfaces, namingConventions, ...base} = record;
    return {
      ...baseEngineeringBlueprintSchema.parse(base, path),
      ...(interfaces !== undefined ? {interfaces: array(blueprintInterfaceSchema, 0, 200).parse(interfaces, `${path}.interfaces`)} : {}),
      ...(namingConventions !== undefined ? {namingConventions: blueprintNamingSchema.parse(namingConventions, `${path}.namingConventions`)} : {}),
    };
  },
};
const baseDesignBodySchema = object({
  schemaVersion: integer(1, 1), title: string(160), goal: text,
  inputs: array(text, 1, 100), outputs: array(text, 1, 100),
  modules: array(object({
    id: identifier, name: string(160), layer: choice('frontend', 'backend', 'data', 'integration', 'contract', 'security'),
    responsibility: text, inputs: texts, outputs: texts, requirementIds: refs, dependsOn: array(identifier, 0, 100),
    files: array(object({path: string(512), action: choice('create', 'modify', 'reuse')}), 1, 100),
  }), 1, 100),
  interfaces: array(object({
    id: identifier, provider: identifier, consumers: refs, kind: choice('function', 'cli', 'http', 'file', 'event'),
    input: text, result: text, failure: text, sideEffects: text,
  }), 0, 100),
  dataRules: texts, constraints: texts,
  quality: array(object({requirementId: identifier, moduleIds: refs, method: text, passCondition: text}), 0, 100),
  decisions: array(object({id: identifier, decision: text, rationale: text, alternatives: texts, requirementIds: refs, evidence: array(string(512), 1, 100)}), 1, 100),
  assumptions: array(object({id: identifier, text, requirementIds: refs, evidence: array(string(512), 0, 100), verification: text}), 0, 100),
  trace: array(object({
    requirementId: identifier, moduleIds: refs,
    acceptance: array(object({acceptanceId: identifier, method: text, expectedEvidence: text}), 1, 100),
  }), 1, 100),
  unresolved: array(object({id: identifier, question: text, owner: string(160), requirementIds: refs, blocking: boolean}), 0, 100),
});
export type DesignBody = Validated<typeof baseDesignBodySchema> & {designChecks?: DesignCheck[]; engineeringBlueprint?: EngineeringBlueprint};
/** Optional extension: old frozen bodies keep their exact representation and digest. */
export const designBodySchema = {
  json: {...baseDesignBodySchema.json, properties: {
    ...(baseDesignBodySchema.json as {properties: Record<string, unknown>}).properties,
    designChecks: designChecksSchema.json,
    engineeringBlueprint: engineeringBlueprintSchema.json,
  }},
  parse(value: unknown, path = '$'): DesignBody {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        (Object.hasOwn(value, 'designChecks') || Object.hasOwn(value, 'engineeringBlueprint'))) {
      const {designChecks, engineeringBlueprint, ...base} = value as Record<string, unknown>;
      return {
        ...baseDesignBodySchema.parse(base, path),
        ...(designChecks !== undefined ? {designChecks: designChecksSchema.parse(designChecks, `${path}.designChecks`)} : {}),
        ...(engineeringBlueprint !== undefined ? {engineeringBlueprint: engineeringBlueprintSchema.parse(engineeringBlueprint, `${path}.engineeringBlueprint`)} : {}),
      };
    }
    return baseDesignBodySchema.parse(value, path);
  },
};
export interface DesignDiagnostic {path: string; code: string; message: string; severity: 'error' | 'warning'}
