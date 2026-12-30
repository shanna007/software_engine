/**
 * 案例库加载器：从仓库根 cases/<slug>/（meta.json + case.md）读取可复用复杂案例规格模板。
 *
 * - meta.json 声明 id / title / domain / summary / scale{requirements, acceptance, modules} / tags / specFile；
 * - case.md 为标准设计规格 Markdown（目标 / 模块 / 需求 / 验收标准 / 假设），可被 parseRequirementsMarkdown 解析；
 * - 目录解析顺序：显式参数 > BPQ_CASES_DIR > cwd/cases > cwd/../cases > 仓库根 cases/。
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;

export interface CaseScale {
  readonly requirements: number;
  readonly acceptance: number;
  readonly modules: number;
}

export interface CaseMeta {
  readonly id: string;
  readonly title: string;
  readonly domain: string;
  readonly summary: string;
  readonly scale: CaseScale;
  readonly tags: readonly string[];
  readonly specFile: string;
}

export interface CaseRecord {
  readonly meta: CaseMeta;
  readonly dir: string;
  readonly markdownPath: string;
  readonly markdown: string;
}

export interface CaseLibraryIssue {
  readonly dir: string;
  readonly error: string;
}

export interface CaseLibraryDiscovery {
  readonly dir: string;
  readonly cases: readonly CaseRecord[];
  readonly issues: readonly CaseLibraryIssue[];
}

export function resolveCasesDir(explicit?: string): string {
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  push(explicit);
  push(process.env['BPQ_CASES_DIR']);
  push(resolve(process.cwd(), 'cases'));
  push(resolve(process.cwd(), '..', 'cases'));
  push(resolve(import.meta.dirname, '../../../cases'));
  push(resolve(import.meta.dirname, '../../cases'));
  for (const candidate of candidates) {
    try {
      const abs = resolve(candidate);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      const hasCase = readdirSync(abs, {withFileTypes: true}).some(
        entry => entry.isDirectory() && existsSync(join(abs, entry.name, 'meta.json')),
      );
      if (hasCase) return abs;
    } catch {
      // 忽略不可读候选
    }
  }
  return resolve(candidates[0] ?? join(process.cwd(), 'cases'));
}

export function validateCaseMeta(
  raw: unknown,
  dirName?: string,
):
  | {readonly ok: true; readonly meta: CaseMeta}
  | {readonly ok: false; readonly error: string} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {ok: false, error: 'meta.json 必须是 JSON 对象'};
  }
  const rec = raw as Record<string, unknown>;
  const id = typeof rec['id'] === 'string' ? rec['id'].trim() : '';
  if (!SLUG_RE.test(id)) return {ok: false, error: `id 非法：${id || '（缺失）'}`};
  if (dirName && id !== dirName) return {ok: false, error: `id（${id}）必须与目录名（${dirName}）一致`};
  const title = typeof rec['title'] === 'string' ? rec['title'].trim() : '';
  if (title.length < 2 || title.length > 80) return {ok: false, error: 'title 需为 2–80 字符'};
  const domain = typeof rec['domain'] === 'string' ? rec['domain'].trim() : '';
  if (domain.length < 2 || domain.length > 40) return {ok: false, error: 'domain 需为 2–40 字符'};
  const summary = typeof rec['summary'] === 'string' ? rec['summary'].trim() : '';
  if (summary.length < 8 || summary.length > 300) return {ok: false, error: 'summary 需为 8–300 字符'};
  const scaleRaw = rec['scale'];
  if (!scaleRaw || typeof scaleRaw !== 'object') return {ok: false, error: 'scale 必须是对象'};
  const scaleRec = scaleRaw as Record<string, unknown>;
  const readCount = (key: string): number => {
    const value = scaleRec[key];
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
  };
  const scale: CaseScale = {
    requirements: readCount('requirements'),
    acceptance: readCount('acceptance'),
    modules: readCount('modules'),
  };
  if (scale.requirements < 1 || scale.acceptance < 1 || scale.modules < 1) {
    return {ok: false, error: 'scale.requirements / acceptance / modules 必须为正整数'};
  }
  const tags: string[] = [];
  if (rec['tags'] !== undefined) {
    if (!Array.isArray(rec['tags'])) return {ok: false, error: 'tags 必须是字符串数组'};
    for (const tag of rec['tags']) {
      if (typeof tag !== 'string' || !tag.trim()) return {ok: false, error: 'tags 只能包含非空字符串'};
      tags.push(tag.trim().slice(0, 24));
    }
  }
  const specFile =
    typeof rec['specFile'] === 'string' && rec['specFile'].trim()
      ? rec['specFile'].trim()
      : 'case.md';
  if (!/^[A-Za-z0-9._-]+\.md$/.test(specFile)) {
    return {ok: false, error: `specFile 非法：${specFile}`};
  }
  return {ok: true, meta: {id, title, domain, summary, scale, tags, specFile}};
}

export function discoverCaseLibrary(dir: string): CaseLibraryDiscovery {
  const absDir = resolve(dir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return {dir: absDir, cases: [], issues: [{dir: absDir, error: '案例目录不存在'}]};
  }
  const cases: CaseRecord[] = [];
  const issues: CaseLibraryIssue[] = [];
  const entries = readdirSync(absDir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const caseDir = join(absDir, entry.name);
    const metaPath = join(caseDir, 'meta.json');
    if (!existsSync(metaPath)) {
      issues.push({dir: entry.name, error: '缺少 meta.json'});
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(metaPath, 'utf8'));
    } catch (error) {
      issues.push({
        dir: entry.name,
        error: `meta.json 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const validated = validateCaseMeta(raw, entry.name);
    if (!validated.ok) {
      issues.push({dir: entry.name, error: validated.error});
      continue;
    }
    const markdownPath = join(caseDir, validated.meta.specFile);
    if (!existsSync(markdownPath)) {
      issues.push({dir: entry.name, error: `规格文件不存在：${validated.meta.specFile}`});
      continue;
    }
    let markdown = '';
    try {
      markdown = readFileSync(markdownPath, 'utf8');
    } catch (error) {
      issues.push({
        dir: entry.name,
        error: `无法读取 ${validated.meta.specFile}：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    cases.push({meta: validated.meta, dir: caseDir, markdownPath, markdown});
  }
  return {dir: absDir, cases, issues};
}
