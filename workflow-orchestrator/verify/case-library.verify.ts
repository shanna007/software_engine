/**
 * 案例库加载器回归（离线）：
 *   1) 元数据校验：合法通过；id 与目录不一致 / domain 缺失 / scale 非正 / specFile 非法被拒绝；
 *   2) 目录发现：有效案例入列，缺 meta / 缺规格 / 非法 JSON 记入 issues；
 *   3) 真实仓库 cases/：29 个案例全部有效，meta.scale 与 Markdown 规格解析结果一致
 *      （parseRequirementsMarkdown：需求数、验收标准数、模块数逐项核对），代码编号唯一；
 *   4) 目录解析顺序：显式参数 > BPQ_CASES_DIR > 仓库根 cases/。
 */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {
  discoverCaseLibrary,
  resolveCasesDir,
  validateCaseMeta,
} from '../src/engines/case-library.ts';
import {parseRequirementsMarkdown} from '../src/core/spec-parser.ts';

const REPO_CASES_DIR = resolve(import.meta.dirname, '..', '..', 'cases');

function writeFile(path: string, content: string): void {
  mkdirSync(resolve(path, '..'), {recursive: true});
  writeFileSync(path, content, 'utf8');
}

function metaRaw(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: '夹具案例',
    domain: '夹具领域',
    summary: '用于验证案例库加载器的夹具规格模板。',
    scale: {requirements: 3, acceptance: 2, modules: 1},
    tags: ['fixture'],
    specFile: 'case.md',
    ...overrides,
  };
}

function main(): void {
  const work = mkdtempSync(join(tmpdir(), 'orch-cases-verify-'));
  const previousEnv = process.env['BPQ_CASES_DIR'];
  try {
    // 1) 元数据校验
    assert.equal(validateCaseMeta(metaRaw('good-case'), 'good-case').ok, true);
    const invalid: Array<[string, unknown, string?]> = [
      ['非对象', 'x'],
      ['id 与目录不一致', metaRaw('other-id'), 'dir-name'],
      ['domain 缺失', metaRaw('good-case', {domain: ''}), 'good-case'],
      ['scale 非正', metaRaw('good-case', {scale: {requirements: 0, acceptance: 2, modules: 1}}), 'good-case'],
      ['specFile 非法', metaRaw('good-case', {specFile: '../evil.md'}), 'good-case'],
      ['summary 过短', metaRaw('good-case', {summary: '短'}), 'good-case'],
      ['tags 非数组', metaRaw('good-case', {tags: 'x'}), 'good-case'],
    ];
    for (const [label, raw, dir] of invalid) {
      assert.equal(validateCaseMeta(raw, dir).ok, false, `应拒绝：${label}`);
    }

    // 2) 目录发现
    const fixture = join(work, 'cases');
    const spec = '# 夹具\n## 目标\n夹具\n## 模块\n- **甲模块** (`src/a/**`): 说明书。\n## 需求\n- **FR-01**: 甲。\n- **FR-02**: 乙。\n- **NFR-01**: 丙。\n## 验收标准\n- **AC-01**: 丁。 `node --test test/a.test.mjs`\n- **AC-02**: 戊。 `node --test test/b.test.mjs`\n';
    writeFile(join(fixture, 'good-case', 'meta.json'), JSON.stringify(metaRaw('good-case')));
    writeFile(join(fixture, 'good-case', 'case.md'), spec);
    writeFile(join(fixture, 'bad-id', 'meta.json'), JSON.stringify(metaRaw('other-id')));
    writeFile(join(fixture, 'bad-id', 'case.md'), spec);
    writeFile(join(fixture, 'missing-spec', 'meta.json'), JSON.stringify(metaRaw('missing-spec')));
    writeFile(join(fixture, 'bad-json', 'meta.json'), '{ not json');
    writeFile(join(fixture, 'no-meta', 'case.md'), spec);
    writeFile(join(fixture, '_skip', 'meta.json'), JSON.stringify(metaRaw('_skip')));
    writeFile(join(fixture, 'notes.txt'), 'ignored');
    const found = discoverCaseLibrary(fixture);
    assert.equal(found.cases.length, 1);
    assert.equal(found.cases[0]?.meta.id, 'good-case');
    assert.equal(found.cases[0]?.markdown, spec);
    assert.equal(found.issues.length, 4);
    assert.deepEqual(found.issues.map(i => i.dir).sort(), ['bad-id', 'bad-json', 'missing-spec', 'no-meta']);
    const missing = discoverCaseLibrary(join(work, 'nope'));
    assert.equal(missing.cases.length, 0);
    assert.match(missing.issues[0]?.error ?? '', /案例目录不存在/);

    // 3) 真实仓库 cases/
    assert.equal(resolveCasesDir(REPO_CASES_DIR), REPO_CASES_DIR, '显式案例目录优先');
    delete process.env['BPQ_CASES_DIR'];
    assert.equal(resolveCasesDir(), REPO_CASES_DIR, '默认应解析到仓库根 cases/');
    process.env['BPQ_CASES_DIR'] = REPO_CASES_DIR;
    assert.equal(resolveCasesDir(), REPO_CASES_DIR, '环境变量 BPQ_CASES_DIR 生效');
    delete process.env['BPQ_CASES_DIR'];

    const repo = discoverCaseLibrary(REPO_CASES_DIR);
    assert.equal(repo.issues.length, 0, `案例元数据应全部有效：${JSON.stringify(repo.issues)}`);
    assert.equal(repo.cases.length, 29, '仓库案例库应为 29 个');
    const domains = new Set<string>();
    const ids = new Set<string>();
    for (const entry of repo.cases) {
      const {meta} = entry;
      assert.ok(!ids.has(meta.id), `案例 id 重复：${meta.id}`);
      ids.add(meta.id);
      domains.add(meta.domain);
      const parsed = parseRequirementsMarkdown({
        workflowId: `wf-case-${meta.id}`,
        rawMarkdown: entry.markdown,
        titleHint: meta.title,
      });
      assert.equal(
        parsed.requirements.length,
        meta.scale.requirements,
        `${meta.id}: 需求数不符（meta ${meta.scale.requirements} vs 解析 ${parsed.requirements.length}）`,
      );
      assert.equal(
        parsed.acceptanceCriteria.length,
        meta.scale.acceptance,
        `${meta.id}: 验收标准数不符（meta ${meta.scale.acceptance} vs 解析 ${parsed.acceptanceCriteria.length}）`,
      );
      const moduleLines = entry.markdown.split(/\r?\n/).filter(l => /^- \*\*.+模块\*\* \(`[^`]+`\): /.test(l)).length;
      assert.equal(moduleLines, meta.scale.modules, `${meta.id}: 模块数不符（meta ${meta.scale.modules} vs 解析 ${moduleLines}）`);
      assert.ok(parsed.requirements.length >= 8, `${meta.id}: 需求数应 >= 8`);
      assert.ok(parsed.acceptanceCriteria.length >= 4, `${meta.id}: 验收标准应 >= 4`);
      assert.ok(parsed.requirements.some(r => r.code.startsWith('FR-')), `${meta.id}: 应包含 FR-* 需求`);
      assert.ok(parsed.requirements.some(r => r.code.startsWith('NFR-')), `${meta.id}: 应包含 NFR-* 需求`);
      const codes = [...parsed.requirements.map(r => r.code), ...parsed.acceptanceCriteria.map(a => a.code)];
      assert.equal(new Set(codes).size, codes.length, `${meta.id}: 需求/验收编号应唯一`);
      assert.ok(parsed.acceptanceCriteria.every(a => Boolean(a.verifyCommand)), `${meta.id}: 每条 AC 应有可执行命令`);
    }
    assert.ok(domains.size >= 15, `案例领域应足够多样（当前 ${domains.size} 个）`);

    console.log(
      `[PASS] case-library: 元数据校验（7 类非法拒绝）· 目录发现（1 有效 / 4 问题）· 仓库案例库 ${repo.cases.length} 个案例 / ${domains.size} 个领域 · 需求与验收标准逐条可被 parseRequirementsMarkdown 解析且计数一致 · 目录解析顺序`,
    );
  } finally {
    if (previousEnv === undefined) delete process.env['BPQ_CASES_DIR'];
    else process.env['BPQ_CASES_DIR'] = previousEnv;
    rmSync(work, {recursive: true, force: true});
  }
}

main();
