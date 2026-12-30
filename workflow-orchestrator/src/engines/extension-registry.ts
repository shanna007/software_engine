/**
 * 扩展注册中心：发现 plugins/<id>/plugin.json 插件包，校验清单，按需加载入口并执行审计钩子。
 *
 * 设计约束：
 * - 插件是零依赖的纯 ESM 模块（index.mjs 导出 run(ctx) -> finding[]），只读扫描目标目录；
 * - 插件目录默认解析到仓库根 plugins/（可用 BPQ_PLUGINS_DIR 或显式参数覆盖）；
 * - 单个插件加载/执行失败只记录在该插件的运行结果里，不影响其他插件；
 * - 启用/禁用状态由调用方持久化（SQLite extension_states），本模块保持纯函数。
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {
  ExtensionCategory,
  ExtensionFinding,
  ExtensionIssue,
  ExtensionManifest,
  ExtensionRunContext,
  ExtensionRunResult,
  ExtensionRunSummary,
  ExtensionSeverity,
} from '../shared/types.ts';

export const EXTENSION_CATEGORIES: readonly ExtensionCategory[] = [
  'verification',
  'quality',
  'documentation',
  'workflow',
  'integration',
];

export const EXTENSION_SEVERITIES: readonly ExtensionSeverity[] = [
  'blocker',
  'major',
  'minor',
  'info',
];

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const PLUGIN_ENTRY_RE = /^[A-Za-z0-9._-]+\.(?:mjs|js)$/;
const PLUGIN_VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const MAX_FINDINGS_PER_EXTENSION = 200;

export interface ExtensionRecord {
  readonly manifest: ExtensionManifest;
  readonly dir: string;
  readonly entryPath: string;
}

export interface ExtensionDiscovery {
  readonly dir: string;
  readonly extensions: readonly ExtensionRecord[];
  readonly issues: readonly ExtensionIssue[];
}

export interface ExtensionRunContextInput {
  readonly rootDir: string;
  readonly now?: string;
}

/** 解析插件目录：显式参数 > BPQ_PLUGINS_DIR > cwd/plugins > cwd/../plugins > 仓库根 plugins。 */
export function resolvePluginsDir(explicit?: string): string {
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  push(explicit);
  push(process.env['BPQ_PLUGINS_DIR']);
  push(join(process.cwd(), 'plugins'));
  push(join(process.cwd(), '..', 'plugins'));
  push(resolve(import.meta.dirname, '../../../plugins'));
  push(resolve(import.meta.dirname, '../../plugins'));
  for (const candidate of candidates) {
    try {
      const abs = resolve(candidate);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      const hasManifest = readdirSync(abs, {withFileTypes: true}).some(
        entry =>
          entry.isDirectory() &&
          existsSync(join(abs, entry.name, 'plugin.json')),
      );
      if (hasManifest) return abs;
    } catch {
      // 忽略不可读候选，继续下一个
    }
  }
  return resolve(candidates[0] ?? join(process.cwd(), 'plugins'));
}

export function validateExtensionManifest(
  raw: unknown,
  dirName?: string,
):
  | {readonly ok: true; readonly manifest: ExtensionManifest}
  | {readonly ok: false; readonly error: string} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {ok: false, error: 'plugin.json 必须是 JSON 对象'};
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
  if (!PLUGIN_ID_RE.test(id)) {
    return {ok: false, error: `id 非法：${id || '（缺失）'}（需匹配 ${PLUGIN_ID_RE}）`};
  }
  if (dirName && id !== dirName) {
    return {ok: false, error: `id（${id}）必须与目录名（${dirName}）一致`};
  }
  const name = typeof rec['name'] === 'string' ? rec['name'].trim() : '';
  if (!name || name.length > 60) {
    return {ok: false, error: 'name 缺失或超过 60 字符'};
  }
  const version =
    typeof rec['version'] === 'string' ? rec['version'].trim() : '';
  if (!PLUGIN_VERSION_RE.test(version)) {
    return {ok: false, error: `version 需为 x.y.z 语义化版本：${version || '（缺失）'}`};
  }
  const category =
    typeof rec['category'] === 'string' ? rec['category'].trim() : '';
  if (!EXTENSION_CATEGORIES.includes(category as ExtensionCategory)) {
    return {
      ok: false,
      error: `category 非法：${category || '（缺失）'}（允许 ${EXTENSION_CATEGORIES.join(' / ')}）`,
    };
  }
  const description =
    typeof rec['description'] === 'string' ? rec['description'].trim() : '';
  if (description.length < 2 || description.length > 400) {
    return {ok: false, error: 'description 需为 2–400 字符'};
  }
  const entry =
    typeof rec['entry'] === 'string' && rec['entry'].trim()
      ? rec['entry'].trim()
      : 'index.mjs';
  if (!PLUGIN_ENTRY_RE.test(entry)) {
    return {ok: false, error: `entry 非法：${entry}（只允许同目录 .mjs/.js 文件）`};
  }
  const defaultEnabled =
    typeof rec['defaultEnabled'] === 'boolean' ? rec['defaultEnabled'] : true;
  const tags: string[] = [];
  if (rec['tags'] !== undefined) {
    if (!Array.isArray(rec['tags'])) {
      return {ok: false, error: 'tags 必须是字符串数组'};
    }
    for (const tag of rec['tags']) {
      if (typeof tag !== 'string' || !tag.trim()) {
        return {ok: false, error: 'tags 只能包含非空字符串'};
      }
      tags.push(tag.trim().slice(0, 24));
    }
  }
  let rules: string[] | undefined;
  if (rec['rules'] !== undefined) {
    if (!Array.isArray(rec['rules'])) {
      return {ok: false, error: 'rules 必须是字符串数组'};
    }
    rules = rec['rules']
      .filter((rule): rule is string => typeof rule === 'string' && Boolean(rule.trim()))
      .map(rule => rule.trim().slice(0, 64));
  }
  return {
    ok: true,
    manifest: {
      id,
      name,
      version,
      category: category as ExtensionCategory,
      description,
      entry,
      defaultEnabled,
      tags,
      ...(rules && rules.length > 0 ? {rules} : {}),
    },
  };
}

/** 扫描插件目录，返回有效插件与清单问题（无效插件不抛出，记录在 issues）。 */
export function discoverExtensions(dir: string): ExtensionDiscovery {
  const absDir = resolve(dir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return {
      dir: absDir,
      extensions: [],
      issues: [{dir: absDir, error: '插件目录不存在'}],
    };
  }
  const extensions: ExtensionRecord[] = [];
  const issues: ExtensionIssue[] = [];
  const entries = readdirSync(absDir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    if (entry.name === 'node_modules') continue;
    const pluginDir = join(absDir, entry.name);
    const manifestPath = join(pluginDir, 'plugin.json');
    if (!existsSync(manifestPath)) {
      issues.push({dir: entry.name, error: '缺少 plugin.json'});
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      issues.push({
        dir: entry.name,
        error: `plugin.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const validated = validateExtensionManifest(raw, entry.name);
    if (!validated.ok) {
      issues.push({dir: entry.name, error: validated.error});
      continue;
    }
    const entryPath = join(pluginDir, validated.manifest.entry);
    if (!existsSync(entryPath)) {
      issues.push({
        dir: entry.name,
        error: `入口文件不存在：${validated.manifest.entry}`,
      });
      continue;
    }
    extensions.push({
      manifest: validated.manifest,
      dir: pluginDir,
      entryPath,
    });
  }
  const catRank = (c: ExtensionCategory): number =>
    EXTENSION_CATEGORIES.indexOf(c);
  extensions.sort((a, b) => {
    const byCat = catRank(a.manifest.category) - catRank(b.manifest.category);
    return byCat !== 0 ? byCat : a.manifest.name.localeCompare(b.manifest.name);
  });
  return {dir: absDir, extensions, issues};
}

export function normalizeExtensionFinding(
  raw: unknown,
  extensionId: string,
): ExtensionFinding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rule =
    typeof rec['rule'] === 'string' && rec['rule'].trim()
      ? rec['rule'].trim().slice(0, 80)
      : 'rule';
  const severity = EXTENSION_SEVERITIES.includes(
    rec['severity'] as ExtensionSeverity,
  )
    ? (rec['severity'] as ExtensionSeverity)
    : 'minor';
  const message =
    typeof rec['message'] === 'string' && rec['message'].trim()
      ? rec['message'].trim().slice(0, 600)
      : '（无说明）';
  const finding: {
    extensionId: string;
    rule: string;
    severity: ExtensionSeverity;
    message: string;
    path?: string;
    line?: number;
    hint?: string;
  } = {extensionId, rule, severity, message};
  if (typeof rec['path'] === 'string' && rec['path'].trim()) {
    finding.path = rec['path'].trim().replaceAll('\\', '/').slice(0, 240);
  }
  if (typeof rec['line'] === 'number' && Number.isFinite(rec['line'])) {
    finding.line = Math.max(1, Math.round(rec['line']));
  }
  if (typeof rec['hint'] === 'string' && rec['hint'].trim()) {
    finding.hint = rec['hint'].trim().slice(0, 300);
  }
  return finding;
}

type ExtensionRunHook = (
  ctx: ExtensionRunContext,
) => readonly unknown[] | Promise<readonly unknown[]>;

// 原生 dynamic import：绕过打包器对 import() 的转换，同时支持 file:// URL + mtime 查询串破缓存。
const nativeImport = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<Record<string, unknown>>;

export function makeExtensionRunContext(
  input: ExtensionRunContextInput,
): ExtensionRunContext {
  return {
    rootDir: resolve(input.rootDir),
    now: input.now ?? new Date().toISOString(),
  };
}

export async function runExtension(
  record: ExtensionRecord,
  ctx: ExtensionRunContext,
): Promise<ExtensionRunResult> {
  const started = performance.now();
  const base = {
    extensionId: record.manifest.id,
    name: record.manifest.name,
    category: record.manifest.category,
  };
  if (!existsSync(ctx.rootDir) || !statSync(ctx.rootDir).isDirectory()) {
    return {
      ...base,
      ok: false,
      error: `目标目录不存在：${ctx.rootDir}`,
      findings: [],
      durationMs: Math.round(performance.now() - started),
    };
  }
  try {
    const stamp = Math.round(statSync(record.entryPath).mtimeMs);
    const url = `${pathToFileURL(record.entryPath).href}?t=${stamp}`;
    const mod = await nativeImport(url);
    const hook = mod['run'];
    if (typeof hook !== 'function') {
      throw new Error('入口模块必须导出 run(ctx) 函数');
    }
    const raw = await (hook as ExtensionRunHook)(ctx);
    if (!Array.isArray(raw)) {
      throw new Error('run(ctx) 必须返回 finding 数组');
    }
    const findings: ExtensionFinding[] = [];
    for (const item of raw) {
      const normalized = normalizeExtensionFinding(item, record.manifest.id);
      if (normalized) findings.push(normalized);
      if (findings.length >= MAX_FINDINGS_PER_EXTENSION) break;
    }
    return {
      ...base,
      ok: true,
      findings,
      durationMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    return {
      ...base,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      findings: [],
      durationMs: Math.round(performance.now() - started),
    };
  }
}

export async function runExtensions(
  records: readonly ExtensionRecord[],
  ctx: ExtensionRunContext,
): Promise<ExtensionRunResult[]> {
  const results: ExtensionRunResult[] = [];
  for (const record of records) {
    results.push(await runExtension(record, ctx));
  }
  return results;
}

export function summarizeExtensionRun(
  results: readonly ExtensionRunResult[],
): ExtensionRunSummary {
  let blockers = 0;
  let majors = 0;
  let minors = 0;
  let infos = 0;
  let findings = 0;
  let succeeded = 0;
  let durationMs = 0;
  for (const result of results) {
    if (result.ok) succeeded += 1;
    durationMs += result.durationMs;
    for (const finding of result.findings) {
      findings += 1;
      if (finding.severity === 'blocker') blockers += 1;
      else if (finding.severity === 'major') majors += 1;
      else if (finding.severity === 'minor') minors += 1;
      else infos += 1;
    }
  }
  return {
    extensions: results.length,
    succeeded,
    failed: results.length - succeeded,
    findings,
    blockers,
    majors,
    minors,
    infos,
    durationMs,
  };
}

export function extensionLabel(record: ExtensionRecord): string {
  return `${basename(record.dir)} · ${record.manifest.name}`;
}
