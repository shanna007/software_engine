/**
 * 验收契约对齐回归（2026-12-28，整案 CLI 线程 run-1a9e8c24 之后）：
 *   - CLI 线程（agent-coder）的提示词必须携带「宿主门禁契约」：交付形态、package.json
 *     test 安全标志、验收测试直接 import 生产模块、空库种子商品、浏览器 Web 契约、SQLite 契约；
 *   - 验收测试完整性启发式接受「黑盒 HTTP 集成测试」与「helper 封装启动/请求」的合法形态，
 *     同时继续拒绝 stub/fake/mock、test/ 辅助实现、只调用 render 的假 UI 测试与未启动服务的假集成测试。
 * 只用本机夹具，不访问外网。
 */
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {buildAgentTaskPrompt} from '../src/engines/agent-prompt.ts';
import {detectAcceptanceGaps} from '../src/engines/certifier.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

const root = resolve(import.meta.dirname, '..');
const rolesDir = resolve(root, '..', '.claude', 'agents');

const webGoal = {
  constraints: [
    '**必须交付可运行实现与可执行的 `node --test` 用例；不得以设计文档或 `*.deliverable.md` 代替实现。**',
    '必须交付可在浏览器中操作的 Web 页面：`npm start` 必须启动 `src/web/server.mjs`。',
    '所有核心业务状态必须持久化到 SQLite（node:sqlite，尊重 DB_PATH），使用 SQLite 写事务。',
    '商品列表页提供 `keyword` 搜索并真实过滤 SQLite 结果。',
    '交付包必须可一键运行：根目录提供 `package.json`（含 `start` 与 `test` 脚本）和写明启动命令的 `README.md`。',
  ],
  requirements: [
    {id: 'r-1', code: 'FR-01', title: '学号登录', description: '注册登录并签发会话令牌，会话持久化。'},
    {id: 'r-15', code: 'FR-15', title: '前端页面', description: '浏览器页面由 src/web/server.mjs 提供五个可操作页面。'},
  ],
  acceptanceCriteria: [
    {id: 'ac-1', code: 'AC-01', label: 'FR-01 学号登录与令牌签发', requirementId: 'r-1', verifyCommand: 'node --test test/auth.test.mjs'},
    {id: 'ac-11', code: 'AC-11', label: 'FR-15 五个浏览器可操作页面与登录表单', requirementId: 'r-15', verifyCommand: 'node --test test/ui-smoke.test.mjs'},
  ],
} as unknown as GoalSpec;

const authNode = {
  code: 'P2.T1', title: '账号与身份认证模块', description: '实现登录与会话持久化。',
  kind: 'task', assignedRole: 'backend', requirementRefs: ['FR-01', 'AC-01'],
  fileScope: ['src/auth/**'], inputContract: '已冻结接口', outputContract: '登录与会话实现',
  gateCommand: 'node --test test/auth.test.mjs',
} as unknown as GraphNode;

const testNode = {
  code: 'P2.T15', title: '自动化验收与交付包', description: '编写 test/*.test.mjs、package.json 与 README。',
  kind: 'task', assignedRole: 'tester', requirementRefs: ['FR-15', 'AC-11'],
  fileScope: ['test/**', 'package.json', 'README.md', 'scripts/**'], inputContract: '各模块实现', outputContract: '验收测试与交付包',
  gateCommand: 'node --test',
} as unknown as GraphNode;

async function run(): Promise<void> {
  // 1) CLI 线程提示词携带宿主门禁契约
  const authPrompt = buildAgentTaskPrompt({
    node: authNode, goalSpec: webGoal, upstreamLines: [], worktreePath: root, rolesDir, roleName: 'backend',
  }).prompt;
  for (const text of [
    '宿主门禁契约',
    '交付形态：每个实施切片必须在 fileScope 内写入真实源码/配置/测试文件',
    'P2.STD 的 `src/index.ts` 必须是真实可运行或可被 import 的入口',
    'scripts.test` 必须写成 `node --test --test-force-exit --test-timeout=30000`',
    '测试文件顶部必须直接 `import` 至少一个已存在的生产模块',
    '空库种子商品',
    'SELECT COUNT(*) FROM products',
    "status='published'",
    '浏览器 Web 契约',
    'SQLite 持久化',
    'keyword',
  ]) {
    assert.ok(authPrompt.includes(text), `CLI 线程提示词缺少门禁契约：${text}`);
  }
  assert.ok(authPrompt.includes('宿主门禁契约（必须同时遵守'), '契约段标题缺失');
  const testPrompt = buildAgentTaskPrompt({
    node: testNode, goalSpec: webGoal, upstreamLines: [], worktreePath: root, rolesDir, roleName: 'tester',
  }).prompt;
  assert.match(testPrompt, /浏览器验收测试/u, '验收切片提示词必须包含浏览器验收测试契约');
  assert.match(testPrompt, /child_process/u);
  // 非可运行规格不应被塞入交付形态/测试契约。
  const demoPrompt = buildAgentTaskPrompt({
    node: {...authNode, fileScope: ['docs/**'], requirementRefs: []} as unknown as GraphNode,
    goalSpec: {constraints: ['仅做方案设计演示'], requirements: [], acceptanceCriteria: []} as unknown as GoalSpec,
    upstreamLines: [], worktreePath: root, rolesDir, roleName: 'backend',
  }).prompt;
  assert.ok(!demoPrompt.includes('宿主门禁契约'), '非可运行规格不应附加门禁契约');
  console.log('[PASS] cli-contract: CLI 线程提示词包含交付形态 / package.json / 验收测试导入 / 空库种子商品 / 浏览器 / SQLite 契约');

  // 2) 黑盒 HTTP 集成测试（不直接 import 生产模块）应被接受
  const authGoal = {
    constraints: [webGoal.constraints[0]!],
    acceptanceCriteria: [{id: 'ac-1', code: 'AC-01', label: 'FR-01 登录', verifyCommand: 'node --test test/auth.test.mjs'}],
  } as unknown as GoalSpec;
  const blackBoxAuth = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {spawn} from 'node:child_process';",
    "import {DatabaseSync} from 'node:sqlite';",
    "const SERVER = new URL('../src/web/server.mjs', import.meta.url).pathname;",
    "test('login', async () => {",
    "  const child = spawn(process.execPath, [SERVER], {env: {PORT: '41001'}});",
    "  const res = await fetch('http://127.0.0.1:41001/login', {method: 'POST'});",
    "  assert.equal(res.status, 302);",
    '  child.kill();',
    '});',
  ].join('\n');
  const files = new Map<string, string>([
    ['test/auth.test.mjs', blackBoxAuth],
    ['src/web/server.mjs', '// real server\n'],
  ]);
  const blackBoxGaps = detectAcceptanceGaps({
    goalSpec: authGoal,
    fileExists: relative => files.has(relative),
    readText: relative => files.get(relative) ?? null,
  });
  assert.equal(blackBoxGaps.length, 0, `黑盒 HTTP 集成测试应通过：${blackBoxGaps.map(g => g.message).join(' | ')}`);

  // 2b) 只写 fetch 但没有启动服务/引用真实入口的假集成测试仍被拒绝
  const fakeIntegration = authGoal?.acceptanceCriteria && {
    goalSpec: authGoal,
    fileExists: () => true,
    readText: () => "import {test} from 'node:test';\ntest('x', async () => { await fetch('http://127.0.0.1:1/x'); });\n",
  };
  const fakeGaps = detectAcceptanceGaps(fakeIntegration!);
  assert.ok(fakeGaps.some(gap => gap.message.includes('未导入任何已存在的生产模块')), '未启动真实服务的假集成测试仍应报缺少真实实现导入');

  // 3) helper 封装启动/请求（ui-smoke.test.mjs → ../test-support/harness.mjs）应被接受
  const browserGoal = {
    constraints: [webGoal.constraints[0]!, webGoal.constraints[1]!],
    requirements: [{id: 'r-15', code: 'FR-15', title: '前端页面', description: '浏览器页面由 src/web/server.mjs 提供。'}],
    acceptanceCriteria: [{id: 'ac-11', code: 'AC-11', label: 'FR-15 五个浏览器可操作页面、登录表单与移动端交互', requirementId: 'r-15', verifyCommand: 'node --test test/ui-smoke.test.mjs'}],
  } as unknown as GoalSpec;
  const harness = [
    "import {spawn} from 'node:child_process';",
    "const SERVER = new URL('../src/web/server.mjs', import.meta.url).pathname;",
    'export function startServer() { return spawn(process.execPath, [SERVER]); }',
    'export async function call(base, path) { const r = await fetch(base + path); return {status: r.status, text: await r.text()}; }',
  ].join('\n');
  const uiTest = [
    "import {test} from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {startServer, call} from '../test-support/harness.mjs';",
    "test('pages', async () => {",
    "  const html = (await call(BASE, '/profile')).text;",
    "  assert.match(html, /name=\"studentId\"/);",
    "  assert.match(html, /name=\"name\"/);",
    "  assert.match(html, /登录/);",
    "  assert.ok(startServer);",
    '});',
  ].join('\n');
  const uiFiles = new Map<string, string>([
    ['test/ui-smoke.test.mjs', uiTest],
    ['test-support/harness.mjs', harness],
    ['src/web/server.mjs', '// real server\n'],
  ]);
  const harnessGaps = detectAcceptanceGaps({
    goalSpec: browserGoal,
    fileExists: relative => uiFiles.has(relative),
    readText: relative => uiFiles.get(relative) ?? null,
  });
  assert.equal(harnessGaps.length, 0, `helper 封装的浏览器验收测试应通过：${harnessGaps.map(g => g.message).join(' | ')}`);

  // 3b) helper 里没有启动服务/HTTP 或测试没有断言登录表单 → 仍被拒绝
  const noLoginHarness = new Map(uiFiles);
  noLoginHarness.set('test/ui-smoke.test.mjs', "import {test} from 'node:test';\nimport {startServer, call} from '../test-support/harness.mjs';\ntest('x', async () => { await call(BASE, '/products'); assert.ok(startServer); });\n");
  const noLoginGaps = detectAcceptanceGaps({
    goalSpec: browserGoal,
    fileExists: relative => noLoginHarness.has(relative),
    readText: relative => noLoginHarness.get(relative) ?? null,
  });
  assert.ok(noLoginGaps.some(gap => gap.message.includes('浏览器登录表单')), '缺少浏览器登录表单断言的 UI 测试仍应被拒绝');

  // 4) stub 与 test/ 辅助实现仍被拒绝
  const stubGaps = detectAcceptanceGaps({
    goalSpec: authGoal,
    fileExists: () => true,
    readText: () => "import {test} from 'node:test';\nimport fake from './_auth-stub.mjs';\ntest('x', () => { fake(); });\n",
  });
  assert.ok(stubGaps.some(gap => gap.message.includes('stub')), 'stub/fake/mock 仍应被拒绝');
  const testHelperContent = "import {test} from 'node:test';\nimport {helper} from './test/helper.mjs';\ntest('x', () => { helper(); });\n";
  const testHelperFiles = new Map<string, string>([
    ['test/auth.test.mjs', testHelperContent],
    ['test/helper.mjs', "import {ok} from '../src/auth/impl.mjs';\nexport const helper = () => ok;\n"],
    ['src/auth/impl.mjs', 'export const ok = true;\n'],
  ]);
  const testHelperGaps = detectAcceptanceGaps({
    goalSpec: authGoal,
    fileExists: relative => testHelperFiles.has(relative),
    readText: relative => testHelperFiles.get(relative) ?? null,
  });
  assert.ok(testHelperGaps.some(gap => gap.message.includes('test/ 下的辅助实现')), '依赖 test/ 下辅助实现仍应被拒绝');

  console.log('[PASS] cli-contract: 黑盒 HTTP 测试 / helper 封装浏览器测试被接受，假集成测试 / 无登录表单断言 / stub / test-helper 仍被拒绝');
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
