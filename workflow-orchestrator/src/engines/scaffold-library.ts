/**
 * 项目脚手架库：从仓库根 scaffolds/<id>/（template.json + 源码/测试）读取可直接运行的项目模板。
 *
 * template.json 声明 id / name / version / category / description / entry / engine / testCommand / tags；
 * 每个模板自包含 package.json 与 node:test 用例，复制到空目录即可独立运行。
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';

export const SCAFFOLD_CATEGORIES = [
  'cli',
  'library',
  'service',
  'web',
  'extension',
  'docs',
] as const;

export type ScaffoldCategory = (typeof SCAFFOLD_CATEGORIES)[number];

const SCAFFOLD_ID_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export interface ScaffoldMeta {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: ScaffoldCategory;
  readonly description: string;
  readonly entry: string;
  readonly engine: string;
  readonly testCommand: string;
  readonly tags: readonly string[];
}

export interface ScaffoldRecord {
  readonly meta: ScaffoldMeta;
  readonly dir: string;
}

export interface ScaffoldIssue {
  readonly dir: string;
  readonly error: string;
}

export interface ScaffoldDiscovery {
  readonly dir: string;
  readonly scaffolds: readonly ScaffoldRecord[];
  readonly issues: readonly ScaffoldIssue[];
}

export function resolveScaffoldsDir(explicit?: string): string {
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  push(explicit);
  push(process.env['BPQ_SCAFFOLDS_DIR']);
  push(resolve(process.cwd(), 'scaffolds'));
  push(resolve(process.cwd(), '..', 'scaffolds'));
  push(resolve(import.meta.dirname, '../../../scaffolds'));
  push(resolve(import.meta.dirname, '../../scaffolds'));
  for (const candidate of candidates) {
    try {
      const abs = resolve(candidate);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      const hasTemplate = readdirSync(abs, {withFileTypes: true}).some(
        entry => entry.isDirectory() && existsSync(join(abs, entry.name, 'template.json')),
      );
      if (hasTemplate) return abs;
    } catch {
      // 忽略不可读候选
    }
  }
  return resolve(candidates[0] ?? join(process.cwd(), 'scaffolds'));
}

export function validateScaffoldMeta(
  raw: unknown,
  dirName?: string,
):
  | {readonly ok: true; readonly meta: ScaffoldMeta}
  | {readonly ok: false; readonly error: string} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {ok: false, error: 'template.json 必须是 JSON 对象'};
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
  if (!SCAFFOLD_ID_RE.test(id)) return {ok: false, error: `id 非法：${id || '（缺失）'}`};
  if (dirName && id !== dirName) return {ok: false, error: `id（${id}）必须与目录名（${dirName}）一致`};
  const name = typeof rec['name'] === 'string' ? rec['name'].trim() : '';
  if (name.length < 2 || name.length > 80) return {ok: false, error: 'name 需为 2–80 字符'};
  const version = typeof rec['version'] === 'string' ? rec['version'].trim() : '';
  if (!SEMVER_RE.test(version)) return {ok: false, error: `version 非法：${version || '（缺失）'}`};
  const category = typeof rec['category'] === 'string' ? rec['category'].trim() : '';
  if (!SCAFFOLD_CATEGORIES.includes(category as ScaffoldCategory)) {
    return {ok: false, error: `category 非法：${category || '（缺失）'}`};
  }
  const description = typeof rec['description'] === 'string' ? rec['description'].trim() : '';
  if (description.length < 4 || description.length > 300) return {ok: false, error: 'description 需为 4–300 字符'};
  const entry = typeof rec['entry'] === 'string' ? rec['entry'].trim() : '';
  if (!entry || entry.includes('..') || entry.startsWith('/') || entry.includes('\\')) {
    return {ok: false, error: `entry 非法：${entry || '（缺失）'}`};
  }
  const engine = typeof rec['engine'] === 'string' && rec['engine'].trim() ? rec['engine'].trim() : 'node>=24';
  const testCommand =
    typeof rec['testCommand'] === 'string' && rec['testCommand'].trim()
      ? rec['testCommand'].trim()
      : 'node --test';
  if (testCommand !== 'node --test') {
    return {ok: false, error: `testCommand 目前只支持 node --test：${testCommand}`};
  }
  const tags: string[] = [];
  if (rec['tags'] !== undefined) {
    if (!Array.isArray(rec['tags'])) return {ok: false, error: 'tags 必须是字符串数组'};
    for (const tag of rec['tags']) {
      if (typeof tag !== 'string' || !tag.trim()) return {ok: false, error: 'tags 只能包含非空字符串'};
      tags.push(tag.trim().slice(0, 24));
    }
  }
  return {ok: true, meta: {id, name, version, category: category as ScaffoldCategory, description, entry, engine, testCommand, tags}};
}

export function discoverScaffolds(dir: string): ScaffoldDiscovery {
  const absDir = resolve(dir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return {dir: absDir, scaffolds: [], issues: [{dir: absDir, error: '脚手架目录不存在'}]};
  }
  const scaffolds: ScaffoldRecord[] = [];
  const issues: ScaffoldIssue[] = [];
  const entries = readdirSync(absDir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const templateDir = join(absDir, entry.name);
    const templatePath = join(templateDir, 'template.json');
    if (!existsSync(templatePath)) {
      issues.push({dir: entry.name, error: '缺少 template.json'});
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(templatePath, 'utf8'));
    } catch (error) {
      issues.push({
        dir: entry.name,
        error: `template.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const validated = validateScaffoldMeta(raw, entry.name);
    if (!validated.ok) {
      issues.push({dir: entry.name, error: validated.error});
      continue;
    }
    if (!existsSync(join(templateDir, validated.meta.entry))) {
      issues.push({dir: entry.name, error: `入口文件不存在：${validated.meta.entry}`});
      continue;
    }
    scaffolds.push({meta: validated.meta, dir: templateDir});
  }
  return {dir: absDir, scaffolds, issues};
}
