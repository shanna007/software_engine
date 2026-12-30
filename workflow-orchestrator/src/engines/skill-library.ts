/**
 * 技能库加载器：从仓库根 skills/<slug>/SKILL.md 读取 Markdown 技能卡（frontmatter + 正文）。
 *
 * - frontmatter（--- 包围）声明 title / category / stabilityHours / timesUsed；
 * - 正文为技能要点，写入 skills 表（按 slug 幂等 upsert，保留更大的使用次数与稳定时长）；
 * - 非法技能卡记入 issues，不阻断启动；目录解析顺序：显式参数 > BPQ_SKILLS_DIR > cwd/skills
 *   > cwd/../skills > 仓库根 skills/。
 */
import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import type {SkillEntry} from '../shared/types.ts';
import type {OrchestratorStore} from '../store/database.ts';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SKILL_CATEGORIES: readonly SkillEntry['category'][] = [
  'pm_plan',
  'backend',
  'frontend',
  'qa',
  'governance',
];

export interface SkillCard {
  readonly slug: string;
  readonly title: string;
  readonly category: SkillEntry['category'];
  readonly content: string;
  readonly stabilityHours: number;
  readonly timesUsed: number;
}

export interface SkillLibraryIssue {
  readonly dir: string;
  readonly error: string;
}

export interface SkillLibraryDiscovery {
  readonly dir: string;
  readonly skills: readonly SkillCard[];
  readonly issues: readonly SkillLibraryIssue[];
}

export interface SkillLibrarySeedResult {
  readonly dir: string;
  readonly total: number;
  readonly seeded: number;
  readonly issues: readonly SkillLibraryIssue[];
}

export function resolveSkillsDir(explicit?: string): string {
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  push(explicit);
  push(process.env['BPQ_SKILLS_DIR']);
  push(resolve(process.cwd(), 'skills'));
  push(resolve(process.cwd(), '..', 'skills'));
  push(resolve(import.meta.dirname, '../../../skills'));
  push(resolve(import.meta.dirname, '../../skills'));
  for (const candidate of candidates) {
    try {
      const abs = resolve(candidate);
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue;
      const hasCard = readdirSync(abs, {withFileTypes: true}).some(
        entry => entry.isDirectory() && existsSync(resolve(abs, entry.name, 'SKILL.md')),
      );
      if (hasCard) return abs;
    } catch {
      // 忽略不可读候选，继续下一个
    }
  }
  return resolve(candidates[0] ?? resolve(process.cwd(), 'skills'));
}

export function parseSkillCard(
  raw: string,
  dirName?: string,
):
  | {readonly ok: true; readonly card: SkillCard}
  | {readonly ok: false; readonly error: string} {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    return {ok: false, error: '缺少 --- 包围的 frontmatter'};
  }
  const end = text.indexOf('\n---', 4);
  if (end < 0) return {ok: false, error: 'frontmatter 未闭合（缺少结束 ---）'};
  const head = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, '').trim();
  const fields: Record<string, string> = {};
  for (const line of head.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(':');
    if (idx <= 0) return {ok: false, error: `frontmatter 行格式错误：${trimmed.slice(0, 40)}`};
    fields[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  const slug = (dirName ?? fields['slug'] ?? '').trim();
  if (!SLUG_RE.test(slug)) {
    return {ok: false, error: `slug 非法：${slug || '（缺失）'}`};
  }
  if (dirName && fields['slug'] && fields['slug'] !== dirName) {
    return {ok: false, error: `frontmatter slug（${fields['slug']}）与目录名（${dirName}）不一致`};
  }
  const title = (fields['title'] ?? '').trim();
  if (title.length < 2 || title.length > 120) {
    return {ok: false, error: 'title 需为 2–120 字符'};
  }
  const category = (fields['category'] ?? '').trim() as SkillEntry['category'];
  if (!SKILL_CATEGORIES.includes(category)) {
    return {
      ok: false,
      error: `category 非法：${fields['category'] ?? '（缺失）'}（允许 ${SKILL_CATEGORIES.join(' / ')}）`,
    };
  }
  const stabilityHours =
    fields['stabilityHours'] !== undefined ? Number(fields['stabilityHours']) : 48;
  if (!Number.isFinite(stabilityHours) || stabilityHours < 1 || stabilityHours > 720) {
    return {ok: false, error: `stabilityHours 需在 1–720 之间：${fields['stabilityHours']}`};
  }
  const timesUsed = fields['timesUsed'] !== undefined ? Number(fields['timesUsed']) : 0;
  if (!Number.isFinite(timesUsed) || timesUsed < 0 || timesUsed > 1_000_000) {
    return {ok: false, error: `timesUsed 非法：${fields['timesUsed']}`};
  }
  if (body.length < 20 || body.length > 4000) {
    return {ok: false, error: `正文长度需在 20–4000 字符之间（当前 ${body.length}）`};
  }
  return {
    ok: true,
    card: {
      slug,
      title,
      category,
      content: body,
      stabilityHours: Math.round(stabilityHours),
      timesUsed: Math.round(timesUsed),
    },
  };
}

export function discoverSkillLibrary(dir: string): SkillLibraryDiscovery {
  const absDir = resolve(dir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return {dir: absDir, skills: [], issues: [{dir: absDir, error: '技能目录不存在'}]};
  }
  const skills: SkillCard[] = [];
  const issues: SkillLibraryIssue[] = [];
  const entries = readdirSync(absDir, {withFileTypes: true}).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const cardPath = resolve(absDir, entry.name, 'SKILL.md');
    if (!existsSync(cardPath)) {
      issues.push({dir: entry.name, error: '缺少 SKILL.md'});
      continue;
    }
    let raw = '';
    try {
      raw = readFileSync(cardPath, 'utf8');
    } catch (error) {
      issues.push({
        dir: entry.name,
        error: `无法读取 SKILL.md：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const parsed = parseSkillCard(raw, entry.name);
    if (!parsed.ok) {
      issues.push({dir: entry.name, error: parsed.error});
      continue;
    }
    skills.push(parsed.card);
  }
  return {dir: absDir, skills, issues};
}

/** 把技能库写入 skills 表（幂等：slug 冲突时更新内容并保留更大的使用次数/稳定时长）。 */
export function seedSkillLibrary(
  store: OrchestratorStore,
  explicitDir?: string,
): SkillLibrarySeedResult {
  const discovery = discoverSkillLibrary(resolveSkillsDir(explicitDir));
  let seeded = 0;
  for (const card of discovery.skills) {
    store.upsertSkill({
      slug: card.slug,
      title: card.title,
      category: card.category,
      content: card.content,
      stabilityHours: card.stabilityHours,
      timesUsed: card.timesUsed,
    });
    seeded += 1;
  }
  return {
    dir: discovery.dir,
    total: discovery.skills.length,
    seeded,
    issues: discovery.issues,
  };
}
