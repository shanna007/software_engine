/**
 * 技能库加载器回归（离线夹具）：
 *   1) frontmatter 解析：合法卡片、缺 frontmatter / 未闭合 / category 非法 / slug 与目录不一致 / 正文过短被拒绝；
 *   2) 目录发现：有效卡片入列，缺文件与非法卡片进入 issues，忽略文件与 _ 前缀目录；
 *   3) 真实仓库 skills/：200 张技能卡全部有效、5 个分类齐备、标题唯一；
 *   4) SQLite 幂等写入：DB 内置 4 条 + 200 张技能卡 = 172 条；重复写入不新增、id 不变、使用次数保留较大值；
 *   5) HTTP 端到端：runtime 启动后 /api/skills 返回 204 条，含技能库条目与分类覆盖。
 */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  discoverSkillLibrary,
  parseSkillCard,
  resolveSkillsDir,
  seedSkillLibrary,
} from '../src/engines/skill-library.ts';
import {createOrchestratorRuntime} from '../src/server/runtime.ts';
import {OrchestratorStore} from '../src/store/database.ts';

const REPO_SKILLS_DIR = resolve(import.meta.dirname, '..', '..', 'skills');

function writeFile(path: string, content: string): void {
  mkdirSync(resolve(path, '..'), {recursive: true});
  writeFileSync(path, content, 'utf8');
}

function card(fields: Record<string, string>, body: string): string {
  const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}\n`;
}

async function main(): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'orch-skill-verify-'));
  const previousSkillsEnv = process.env['BPQ_SKILLS_DIR'];
  try {
    // 1) 解析：合法
    const valid = parseSkillCard(
      card({title: '夹具技能', category: 'qa', stabilityHours: '36', timesUsed: '3'}, '这是一段足够长的技能说明正文，用来验证解析与种子写入。'),
      'fixture-skill',
    );
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.card.slug, 'fixture-skill');
      assert.equal(valid.card.title, '夹具技能');
      assert.equal(valid.card.category, 'qa');
      assert.equal(valid.card.stabilityHours, 36);
      assert.equal(valid.card.timesUsed, 3);
      assert.match(valid.card.content, /足够长的技能说明正文/);
    }
    const defaults = parseSkillCard(
      card({title: '缺省字段', category: 'backend'}, '只写标题与分类，其余字段使用默认值（48 小时 / 0 次）。'),
      'default-fields',
    );
    assert.equal(defaults.ok, true);
    if (defaults.ok) {
      assert.equal(defaults.card.stabilityHours, 48);
      assert.equal(defaults.card.timesUsed, 0);
    }
    const invalidCases: Array<[string, string, string]> = [
      ['缺 frontmatter', '# 只有标题\n\n没有 frontmatter 的正文内容超过二十个字符。', 'dir-a'],
      ['frontmatter 未闭合', '---\ntitle: 未闭合\ncategory: qa\n\n正文内容超过二十个字符。', 'dir-b'],
      ['category 非法', card({title: '分类错误', category: 'unknown'}, '正文内容超过二十个字符，用来触发分类校验失败。'), 'dir-c'],
      ['slug 与目录不一致', card({title: 'slug 冲突', category: 'qa', slug: 'other-slug'}, '正文内容超过二十个字符，用来触发 slug 校验失败。'), 'dir-d'],
      ['正文过短', card({title: '正文过短', category: 'qa'}, '太短'), 'dir-e'],
      ['title 缺失', card({category: 'qa'}, '正文内容超过二十个字符，但标题缺失应该被拒绝。'), 'dir-f'],
      ['stabilityHours 越界', card({title: '时长越界', category: 'qa', stabilityHours: '9999'}, '正文内容超过二十个字符，用来触发稳定时长越界。'), 'dir-g'],
    ];
    for (const [label, raw, dir] of invalidCases) {
      assert.equal(parseSkillCard(raw, dir).ok, false, `应拒绝：${label}`);
    }

    // 2) 目录发现
    const fixtureDir = join(work, 'fixture-skills');
    writeFile(join(fixtureDir, 'good-a', 'SKILL.md'), card({title: '好技能甲', category: 'frontend'}, '好技能甲的正文内容足够长，用于目录发现与写入测试。'));
    writeFile(join(fixtureDir, 'good-b', 'SKILL.md'), card({title: '好技能乙', category: 'governance', slug: 'good-b'}, '好技能乙的正文内容足够长，用于目录发现与写入测试。'));
    writeFile(join(fixtureDir, 'bad-card', 'SKILL.md'), card({title: '坏技能', category: 'nope'}, '坏技能正文内容足够长，但分类非法。'));
    writeFile(join(fixtureDir, 'no-file', 'README.md'), 'not a skill');
    writeFile(join(fixtureDir, '_skip', 'SKILL.md'), card({title: '跳过', category: 'qa'}, '下划线目录应该被跳过，不计入发现结果。'));
    writeFile(join(fixtureDir, 'notes.txt'), 'ignored');
    const discovery = discoverSkillLibrary(fixtureDir);
    assert.equal(discovery.skills.length, 2);
    assert.deepEqual(discovery.skills.map(s => s.slug), ['good-a', 'good-b']);
    assert.equal(discovery.issues.length, 2);
    assert.deepEqual(discovery.issues.map(i => i.dir).sort(), ['bad-card', 'no-file']);
    const missing = discoverSkillLibrary(join(work, 'no-such-skills'));
    assert.equal(missing.skills.length, 0);
    assert.match(missing.issues[0]?.error ?? '', /技能目录不存在/);

    // 3) 真实仓库 skills/
    assert.equal(resolveSkillsDir(REPO_SKILLS_DIR), REPO_SKILLS_DIR, '显式技能目录优先');
    delete process.env['BPQ_SKILLS_DIR'];
    assert.equal(resolveSkillsDir(), REPO_SKILLS_DIR, '默认应解析到仓库根 skills/');
    const repo = discoverSkillLibrary(REPO_SKILLS_DIR);
    assert.equal(repo.issues.length, 0, `技能卡应全部有效：${JSON.stringify(repo.issues)}`);
    assert.equal(repo.skills.length, 200, '仓库技能库应为 200 张卡片');
    const byCategory: Record<string, number> = {};
    const titles = new Set<string>();
    for (const skill of repo.skills) {
      byCategory[skill.category] = (byCategory[skill.category] ?? 0) + 1;
      assert.ok(!titles.has(skill.title), `技能标题重复：${skill.title}`);
      titles.add(skill.title);
      assert.ok(skill.stabilityHours >= 1 && skill.stabilityHours <= 720);
      assert.ok(skill.timesUsed >= 0);
      assert.ok(skill.content.length >= 20 && skill.content.length <= 4000);
    }
    assert.deepEqual(byCategory, {pm_plan: 40, backend: 40, frontend: 40, qa: 40, governance: 40});

    // 4) SQLite 幂等写入
    const store = new OrchestratorStore(join(work, 'skills.sqlite'));
    assert.equal(store.listSkills().length, 4, '内置技能 4 条');
    const first = seedSkillLibrary(store, REPO_SKILLS_DIR);
    assert.equal(first.total, 200);
    assert.equal(first.seeded, 200);
    assert.equal(first.issues.length, 0);
    const afterFirst = store.listSkills();
    assert.equal(afterFirst.length, 204, '内置 4 + 技能库 200 = 204');
    const cardBefore = afterFirst.find(s => s.slug === 'empty-state-design');
    assert.ok(cardBefore, '应写入 empty-state-design');
    assert.equal(cardBefore.category, 'frontend');
    assert.match(cardBefore.content, /空状态/);
    assert.equal(cardBefore.timesUsed, 3);
    assert.equal(cardBefore.stabilityHours, 36);
    const second = seedSkillLibrary(store, REPO_SKILLS_DIR);
    assert.equal(second.seeded, 200);
    const afterSecond = store.listSkills();
    assert.equal(afterSecond.length, 204, '重复写入不新增记录');
    const cardAfter = afterSecond.find(s => s.slug === 'empty-state-design');
    assert.equal(cardAfter?.id, cardBefore.id, '重复写入保留原 id');
    assert.ok((cardAfter?.timesUsed ?? 0) >= (cardBefore.timesUsed ?? 0));
    // 夹具种子：timesUsed 取较大值
    const fixtureSeed = seedSkillLibrary(store, fixtureDir);
    assert.equal(fixtureSeed.seeded, 2);
    const merged = store.listSkills();
    assert.equal(merged.length, 206);
    assert.equal(merged.find(s => s.slug === 'good-a')?.category, 'frontend');
    store.close();

    // 5) HTTP 端到端
    process.env['BPQ_SKILLS_DIR'] = REPO_SKILLS_DIR;
    const runtime = await createOrchestratorRuntime({dataDir: join(work, 'runtime-data'), port: 0, staticDir: null, seedSample: false});
    try {
      const res = await fetch(`${runtime.baseUrl}/api/skills`, {headers: {Authorization: `Bearer ${runtime.sessionToken}`}});
      assert.equal(res.status, 200);
      const body = (await res.json()) as {skills: Array<{slug: string; category: string; timesUsed: number}>};
      assert.equal(body.skills.length, 204, '/api/skills 应返回内置 4 + 技能库 200');
      const slugs = new Set(body.skills.map(s => s.slug));
      for (const sample of ['fail-closed-gates', 'empty-state-design', 'idempotent-write-endpoints', 'release-artifact-manifest']) {
        assert.ok(slugs.has(sample), `/api/skills 缺少 ${sample}`);
      }
      assert.equal(body.skills.find(s => s.slug === 'empty-state-design')?.timesUsed, 3);
    } finally {
      await runtime.stop();
    }

    console.log(
      `[PASS] skill-library: 解析校验（7 类非法拒绝）· 目录发现（2 有效 / 2 问题）· 仓库技能库 ${repo.skills.length} 张卡（pm_plan ${byCategory['pm_plan']} · backend ${byCategory['backend']} · frontend ${byCategory['frontend']} · qa ${byCategory['qa']} · governance ${byCategory['governance']}）· SQLite 幂等写入 4+200=204 · HTTP /api/skills 204 条`,
    );
  } finally {
    if (previousSkillsEnv === undefined) delete process.env['BPQ_SKILLS_DIR'];
    else process.env['BPQ_SKILLS_DIR'] = previousSkillsEnv;
    rmSync(work, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
