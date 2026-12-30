/**
 * 通用 Web 契约回归（规格驱动）：
 * 1) `## Web 契约` 章节解析为 GoalSpec.webContract，不污染需求/约束；
 * 2) 执行提示词按契约生成门禁要求（去校园硬编码）；
 * 3) 独立浏览器门禁按契约驱动真实 Edge 走跨领域主旅程，并按契约检查种子商品数量；
 * 4) 无契约时保持原有默认行为（由 browser-gate.verify.ts 覆盖）。
 */

import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseRequirementsMarkdown} from '../src/core/spec-parser.ts';
import {
  evaluateNodeEvidence,
  planRequiresBrowserUi,
  planRequiresPersistentSqlite,
} from '../src/core/verification.ts';
import {formatVerificationContract} from '../src/engines/agent-prompt.ts';
import {
  findBrowserExecutable,
  runBrowserGate,
} from '../src/engines/browser-gate.ts';
import type {GoalSpec, GraphNode} from '../src/shared/types.ts';

const COURSE_SPEC = `# 设计规格：在线课程平台

## 背景与目标
构建一个在线课程平台：浏览课程、按关键词搜索、报名课程并查看我的课程。

## 需求
- FR-01 课程浏览：首页与课程列表展示课程
- FR-02 课程报名：登录后可将课程加入选课单并确认报名

## 验收标准
- AC-01 课程浏览与报名测试通过 \`node --test test/courses.test.mjs\`

## 约束
- 必须交付可运行实现，使用 node:sqlite 与 DB_PATH 持久化。

## Web 契约
- 入口: src/web/server.mjs
- 页面: / | 首页 | 学习平台|课程|首页
- 页面: /courses | 课程列表 | 课程
- 页面: /cart | 选课单 | 选课单|登录
- 页面: /orders | 我的课程 | 我的课程|登录
- 页面: /login | 登录 | 登录
- 登录页: /login
- 登录字段: account, passcode
- 已登录标识: 退出登录
- 搜索: /courses | q
- 加购: /courses | 报名|加入学习
- 购物车页: /cart
- 下单: /cart | 确认报名|提交
- 订单页: /orders
- 会话页: /cart, /orders
- 种子商品最少: 12
- 商品图片最少: 12
- 禁用文案: A4 组, 技术栈, node:sqlite
- 持久化: 是
`;

function assertContract(goalSpec: GoalSpec): void {
  const contract = goalSpec.webContract;
  assert.ok(contract, '`## Web 契约` 必须解析为 goalSpec.webContract');
  assert.equal(contract.entry, 'src/web/server.mjs');
  assert.deepEqual(
    contract.pages.map(page => page.path),
    ['/', '/courses', '/cart', '/orders', '/login'],
  );
  assert.deepEqual(contract.pages[1]?.markers, ['课程']);
  assert.equal(contract.loginPage, '/login');
  assert.deepEqual(contract.loginFields, ['account', 'passcode']);
  assert.equal(contract.loggedInPattern, '退出登录');
  assert.deepEqual(contract.search, {path: '/courses', field: 'q'});
  assert.deepEqual(contract.addToCart, {
    path: '/courses',
    labelPattern: '报名|加入学习',
  });
  assert.deepEqual(contract.placeOrder, {
    path: '/cart',
    labelPattern: '确认报名|提交',
  });
  assert.equal(contract.cartPath, '/cart');
  assert.equal(contract.ordersPath, '/orders');
  assert.deepEqual(contract.authGuardedPages, ['/cart', '/orders']);
  assert.equal(contract.minSeedProducts, 12);
  assert.equal(contract.minProductImages, 12);
  assert.deepEqual(contract.forbiddenText, ['A4 组', '技术栈', 'node:sqlite']);
  assert.equal(contract.persistentSqlite, true);

  // 契约行不能泄漏到需求列表或验收标准里。
  assert.equal(
    goalSpec.requirements.some(requirement =>
      requirement.description.includes('登录字段'),
    ),
    false,
    'Web 契约行不得进入需求列表',
  );
  assert.deepEqual(
    goalSpec.requirements.map(requirement => requirement.code),
    ['FR-01', 'FR-02'],
  );
  assert.equal(goalSpec.constraints.some(item => item.includes('页面:')), false);

  // 验收标准正文先出现 `/healthz` 这类接口反引号时，验收命令仍应取真正的 node --test 命令。
  const healthSpec = parseRequirementsMarkdown({
    workflowId: 'wf-ac-command-verify',
    rawMarkdown: '# 健康检查\n## 需求\n- FR-01 服务健康检查\n## 验收标准\n- AC-10: FR-01 健康检查 `/healthz` `/readyz` 与重启恢复 `node --test test/health-restart.test.mjs`\n',
  });
  assert.equal(healthSpec.acceptanceCriteria[0]?.verifyCommand, 'node --test test/health-restart.test.mjs');
}

function assertPrompt(goalSpec: GoalSpec): void {
  const node = {
    code: 'P2.T1',
    title: '课程平台 Web 实现',
    description: '实现课程平台页面与报名流程',
    fileScope: ['src/web/**', 'test/**'],
    inputContract: '',
    outputContract: '完成 Web 实现',
    requirementRefs: ['FR-01', 'FR-02'],
  } as unknown as GraphNode;
  const prompt = formatVerificationContract(goalSpec, node);
  assert.match(prompt, /src\/web\/server\.mjs/u);
  assert.match(prompt, /\/courses（课程列表）/u);
  assert.match(prompt, /name="account"/u);
  assert.match(prompt, /name="q"/u);
  assert.match(prompt, /报名\|加入学习/u);
  assert.match(prompt, /至少 12 件已发布/u, '提示词必须带出契约要求的种子商品数量');
  assert.match(prompt, /至少渲染 12 张商品图片/u, '提示词必须带出契约要求的商品图片数量');
  assert.match(prompt, /文案禁忌：.*「A4 组」.*「技术栈」.*「node:sqlite」/u, '提示词必须带出禁用文案');
  assert.match(prompt, /会话页|\/cart、\/orders/u);
  assert.equal(
    prompt.includes('学号/姓名登录表单'),
    false,
    '声明契约后不得再回退到校园硬编码提示',
  );
  assert.equal(
    prompt.includes('商品列表/详情有可用的「加入购物车」按钮'),
    false,
    '声明契约后不得再出现校园默认按钮文案',
  );

  // verification 规划：契约本身就代表浏览器 Web 界面与持久化要求。
  assert.equal(planRequiresBrowserUi(goalSpec), true);
  assert.equal(planRequiresPersistentSqlite(goalSpec), true);

  const evidence = evaluateNodeEvidence({
    nodes: [
      {
        ...node,
        kind: 'task',
        requirementOwnership: 'verifies',
        evidenceRequirements: [
          {kind: 'browser', required: true, description: '真实浏览器渲染'},
        ],
        requirementRefs: ['FR-01'],
        status: 'succeeded',
      } as unknown as GraphNode,
    ],
    goalSpec,
    changedFiles: ['src/web/server.mjs'],
    commandsPassed: true,
    browserPassed: false,
    testFileExists: () => true,
  });
  assert.ok(
    evidence.gaps.some(gap => gap.message.includes('src/web/server.mjs')),
    '浏览器证据缺口应指向契约入口',
  );
}

const SERVER_SOURCE = `
import http from 'node:http';
const port = Number(process.env.PORT);
const seedCount = Number(process.env.SEED_COUNT || '12');
const sessions = new Map();
function sessionFor(request) {
  const parts = String(request.headers.cookie || '').split(';');
  const pair = parts.map((part) => part.trim()).find((part) => part.startsWith('sid='));
  return pair ? sessions.get(pair.slice(4)) : null;
}
function readBody(request) {
  return new Promise((resolve) => {
    let data = '';
    request.on('data', (chunk) => { data += chunk; });
    request.on('end', () => resolve(data));
  });
}
function page(response, body, status) {
  response.writeHead(status || 200, {'content-type': 'text/html; charset=utf-8'});
  response.end('<!doctype html><html><head><meta charset="utf-8"><title>学习平台</title></head><body>' + body + '</body></html>');
}
function courseCards(keyword) {
  const cards = [];
  for (let index = 1; index <= seedCount; index += 1) {
    const title = '课程' + index;
    if (keyword && !title.includes(keyword)) continue;
    cards.push(
      '<div class="card"><img src="/cover/' + index + '.svg" alt="' + title + '" width="40" height="24">' +
      '<h3><a href="/courses/c' + index + '">' + title + '</a></h3>' +
      '<form method="POST" action="/cart/add"><input type="hidden" name="id" value="c' + index + '">' +
      '<button type="submit">报名</button></form></div>'
    );
  }
  return cards.length > 0 ? cards.join('') : '<p>没有匹配课程</p>';
}
http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const session = sessionFor(request);
  if (path.startsWith('/cover/')) {
    response.writeHead(200, {'content-type': 'image/svg+xml'});
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" fill="#2563eb"/></svg>');
    return;
  }
  if (request.method === 'POST' && path === '/login') {
    const params = new URLSearchParams(await readBody(request));
    const sid = 'sid' + Math.random().toString(36).slice(2);
    sessions.set(sid, {name: params.get('passcode') || '', cart: [], orders: []});
    response.writeHead(302, {Location: '/login', 'Set-Cookie': 'sid=' + sid + '; Path=/'});
    response.end();
    return;
  }
  if (request.method === 'POST' && path === '/cart/add') {
    const params = new URLSearchParams(await readBody(request));
    if (!session) {
      response.writeHead(302, {Location: '/login'});
      response.end();
      return;
    }
    const id = params.get('id') || 'c1';
    session.cart.push('课程' + id.replace(/^c/, ''));
    response.writeHead(302, {Location: '/cart'});
    response.end();
    return;
  }
  if (request.method === 'POST' && path === '/orders/place') {
    if (!session) {
      response.writeHead(302, {Location: '/login'});
      response.end();
      return;
    }
    if (session.cart.length > 0) {
      session.orders.push(...session.cart);
      session.cart = [];
    }
    response.writeHead(302, {Location: '/orders'});
    response.end();
    return;
  }
  if (path === '/') {
    return page(response, '<h1>学习平台</h1><p>浏览课程并在线报名</p>');
  }
  if (path === '/courses') {
    const keyword = (url.searchParams.get('q') || '').trim();
    return page(response,
      '<h1>课程列表</h1><form method="GET" action="/courses"><input type="text" name="q"><button type="submit">搜索</button></form>' +
      courseCards(keyword));
  }
  if (path === '/login') {
    if (!session) {
      return page(response, '<h1>登录</h1><form method="POST" action="/login"><input name="account"><input name="passcode" type="password"><button type="submit">登录</button></form>');
    }
    return page(response, '<h1>登录</h1><p>欢迎：' + session.name + '</p><form method="POST" action="/logout"><button>退出登录</button></form>');
  }
  if (path === '/cart') {
    if (!session) return page(response, '<h1>选课单</h1><p>请先登录</p>');
    const items = session.cart.length > 0
      ? '<div class="card"><h3>' + session.cart[0] + '</h3></div><form method="POST" action="/orders/place"><button type="submit">确认报名</button></form>'
      : '<p>选课单为空</p>';
    return page(response, '<h1>选课单</h1>' + items);
  }
  if (path === '/orders') {
    if (!session) return page(response, '<h1>我的课程</h1><p>请先登录</p>');
    const rows = session.orders.length > 0
      ? session.orders.map((title, index) => '<div class="card"><h3>' + title + '</h3><div>订单号：order-' + (index + 1) + '</div></div>').join('')
      : '<p>暂无订单</p>';
    return page(response, '<h1>我的课程</h1>' + rows);
  }
  page(response, '<h1>404</h1>', 404);
}).listen(port, '127.0.0.1');
`;

async function run(): Promise<void> {
  const goalSpec = parseRequirementsMarkdown({
    workflowId: 'wf-web-contract-verify',
    rawMarkdown: COURSE_SPEC,
  });
  assertContract(goalSpec);
  console.log('[PASS] web-contract: 规格解析出通用 Web 契约且不污染需求');

  assertPrompt(goalSpec);
  console.log('[PASS] web-contract: 提示词与验证规划按契约生成');

  // 登录表单断言检查：契约登录字段为 account/name 时，测试里断言 name="account" 应通过，
  // 不写登录表单断言则仍报缺口；旧校园字段（studentId）继续兼容。
  const {detectAcceptanceGaps} = await import('../src/engines/certifier.ts');
  const uiGoalSpec = JSON.parse(JSON.stringify(goalSpec)) as GoalSpec;
  (uiGoalSpec as any).acceptanceCriteria = [
    {id: 'ac-ui', code: 'AC-UI', label: '浏览器页面：首页与登录表单', verifyCommand: 'node --test test/ui-smoke.test.mjs', verified: false},
  ];
  const uiTest =
    "import {createServer} from '../src/web/server.mjs';\n" +
    "test('登录页表单', async () => { const server = createServer((req, res) => res.end('ok')); await fetch(base + '/profile'); const html = await (await fetch(base + '/profile')).text(); assert.match(html, /name=\"account\"/); server.close(); });\n";
  const gapsFor = (content: string | null) =>
    detectAcceptanceGaps({
      goalSpec: uiGoalSpec,
      fileExists: p => p === 'test/ui-smoke.test.mjs',
      readText: p => (p === 'test/ui-smoke.test.mjs' ? content : null),
    }).map(gap => gap.message);
  const okGaps = gapsFor(uiTest);
  assert.equal(
    okGaps.some(message => message.includes('缺少真实浏览器页面验证')),
    false,
    `契约登录字段 account 的登录表单断言应被识别：${okGaps.join(' | ')}`,
  );
  const missingGaps = gapsFor(
    "import {createServer} from '../src/web/server.mjs';\ntest('只 POST 登录', async () => { const server = createServer((req, res) => res.end('ok')); await fetch(base + '/api/login', {method: 'POST'}); server.close(); });\n",
  );
  assert.ok(
    missingGaps.some(message => message.includes('缺少真实浏览器页面验证')),
    '缺少登录表单断言时仍应报告缺口',
  );

  // 无契约的规格不应凭空产生 webContract，也不应触发 Web 浏览器门禁。
  const plainSpec = parseRequirementsMarkdown({
    workflowId: 'wf-web-contract-plain',
    rawMarkdown: '# 普通需求\n## 需求\n- FR-01 计算器核心逻辑\n## 验收标准\n- AC-01 `node --test test/calc.test.mjs`\n',
  });
  assert.equal(plainSpec.webContract, undefined);
  assert.equal(planRequiresBrowserUi(plainSpec), false);
  assert.equal(
    formatVerificationContract(plainSpec, {
      code: 'P2.T1',
      title: '计算器',
      description: '实现计算器',
      fileScope: ['src/**'],
      inputContract: '',
      outputContract: '',
      requirementRefs: [],
    } as unknown as GraphNode).includes('浏览器 Web 契约'),
    false,
  );

  if (!findBrowserExecutable()) {
    console.log('[SKIP] web-contract: 当前环境未找到 Edge/Chrome，跳过真实浏览器部分');
    return;
  }

  const worktree = mkdtempSync(join(tmpdir(), 'web-contract-verify-'));
  try {
    mkdirSync(join(worktree, 'src', 'web'), {recursive: true});
    writeFileSync(join(worktree, 'src', 'web', 'server.mjs'), SERVER_SOURCE);
    delete process.env.SEED_COUNT;
    // 夹具用内存会话验证「契约驱动」；持久化要求由 planRequiresPersistentSqlite 断言覆盖。
    const browserContract = {...goalSpec.webContract!, persistentSqlite: false};
    const passed = await runBrowserGate(worktree, {
      contract: browserContract,
    });
    assert.equal(
      passed?.passed,
      true,
      `跨领域契约夹具应通过浏览器门禁：${passed?.output ?? ''}`,
    );
    assert.match(
      passed?.output ?? '',
      /\/ PASS.*\/courses PASS.*\/cart auth-guard PASS.*\/orders auth-guard PASS.*\/login PASS.*login-form PASS.*login PASS.*images PASS\(12\).*seed PASS\(12\).*search PASS.*add-to-cart PASS.*order PASS/u,
      '门禁应按契约访问自定义页面、登录页、搜索字段、按钮文案并核对种子商品/图片数量',
    );
    assert.equal(passed?.output.includes('[browser-gate] PASS'), true);

    process.env.SEED_COUNT = '1';
    const failed = await runBrowserGate(worktree, {
      contract: browserContract,
    });
    assert.equal(
      failed?.passed,
      false,
      '商品数量少于契约要求时浏览器门禁必须失败',
    );
    assert.ok(
      failed?.findings.some(
        finding =>
          finding.includes('可加购商品') &&
          finding.includes('少于契约要求的 12 件种子商品'),
      ),
      `门禁必须报告种子商品数量不足：${failed?.output ?? ''}`,
    );
    assert.ok(
      failed?.findings.some(finding => finding.includes('商品图片')),
      '门禁必须报告商品图片数量不足',
    );
    console.log(
      '[PASS] web-contract: 独立浏览器门禁按契约驱动跨领域主旅程并拦截种子/图片不达标',
    );
  } finally {
    delete process.env.SEED_COUNT;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(worktree, {recursive: true, force: true});
        break;
      } catch {
        await new Promise<void>(resolveWait => setTimeout(resolveWait, 200));
      }
    }
  }
}

void run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
