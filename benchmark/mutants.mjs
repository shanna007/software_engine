/**
 * 编排器 V-Bench —— 验证基准（seeded-defect benchmark）：种子缺陷目录。
 *
 * 每个突变体都是对「校园二手交易平台 v2」产物的一处小而真实的语义缺陷，模拟
 * 智能体常见的偷懒/回归类型（去掉鉴权、跳过签名校验、会话只放内存、搜索忽略关键词…）。
 * 评估对象是 编排器的两层独立验证：
 *   1) AC 测试层  —— 产物自带 16 个测试文件 / 73 个用例（node --test）
 *   2) 浏览器门禁层 —— workflow-orchestrator/src/engines/browser-gate.ts
 *                      （真实 Chromium/Edge 打开页面、登录、搜索、加购、下单、重启后校验持久化）
 *
 * 另有 3 个对照：CTRL-clean（零缺陷）与 2 个良性改动（注释 / 局部变量重命名），
 * 用于衡量「误报率」——验证系统不应把无害改动判成失败。
 *
 * 字段说明：
 *   kind: 'control' | 'benign' | 'defect'
 *   layer: 'web'（浏览器可见的端到端流程）| 'domain'（领域/服务层约束）
 *   edits: [{ file, find, replace, replaceAll? }] —— 精确字符串替换；find 未命中或命中次数
 *          不符合预期时运行器直接报错（避免「突变体没生效」的假结果）。
 */

export const BENCHMARK = {
  name: '编排器 V-Bench v2 · campus-v2',
  product: '校园二手交易平台 v2（wf-002 run-c8fb557e 加厚演示版）',
  layers: [
    { id: 'tests', label: 'AC 测试层（node --test · 16 文件 / 73 用例）' },
    { id: 'browser', label: '独立浏览器门禁（真实 Edge/Chromium + 持久化 SQLite 校验）' },
  ],
};

/** @typedef {{ file: string; find: string; replace: string; replaceAll?: boolean }} MutantEdit */

export const MUTANTS = [
  // ---------------- 对照组 ----------------
  {
    id: 'CTRL-clean', kind: 'control', layer: 'control', category: '对照',
    title: '零缺陷产物（对照组）', expect: 'pass',
    edits: [],
  },
  {
    id: 'B01-comment-only', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '仅新增一行注释', expect: 'pass',
    edits: [{
      file: 'src/web/server.mjs',
      find: '// 健康检查：/healthz、/readyz；数据全部落 SQLite（node:sqlite，尊重 DB_PATH），启动幂等迁移 + 空库种子商品。',
      replace: '// 健康检查：/healthz、/readyz；数据全部落 SQLite（node:sqlite，尊重 DB_PATH），启动幂等迁移 + 空库种子商品。\n// vbench 良性对照：仅注释改动，不改变任何行为。',
    }],
  },
  {
    id: 'B02-local-rename', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '局部变量重命名（productsHtml → productGridHtml）', expect: 'pass',
    edits: [{
      file: 'src/web/pages.mjs', find: 'productsHtml', replace: 'productGridHtml', replaceAll: true,
    }],
  },

  // ---------------- 端到端 / 浏览器可见缺陷 ----------------
  {
    id: 'M01-login-form-removed', kind: 'defect', layer: 'web', category: '登录与会话',
    title: '/profile 登录表单缺少学号输入框（学生无法从浏览器登录）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: '<label>学号 <input type="text" name="studentId" required placeholder="请输入学号"></label>',
      replace: '',
    }],
  },
  {
    id: 'M02-seed-products-removed', kind: 'defect', layer: 'web', category: '种子数据',
    title: '空库启动不再预置种子商品（首屏/搜索无可加购商品）',
    edits: [{
      file: 'src/web/server.mjs', find: 'if (c > 0) return;', replace: 'if (c >= 0) return;',
    }],
  },
  {
    id: 'M03-cart-auth-guard-removed', kind: 'defect', layer: 'web', category: '登录与会话',
    title: '未登录访问 /cart 不再引导登录（直接显示空购物车）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: "  if (!account) return layout('购物车', '<div class=\"alert err\">请先登录后查看购物车。 <a href=\"/profile\">前往登录</a></div>', null);",
      replace: "  if (!account) return layout('购物车', '<div class=\"alert err\">购物车为空。</div>', null);",
    }],
  },
  {
    id: 'M04-checkout-button-removed', kind: 'defect', layer: 'web', category: '下单流程',
    title: '购物车缺少「提交订单」按钮（浏览器无法下单）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: '<form method="POST" action="/orders/place" style="margin:0"><button class="btn" type="submit">提交订单</button></form>',
      replace: '',
    }],
  },
  {
    id: 'M05-orders-list-empty', kind: 'defect', layer: 'web', category: '订单展示',
    title: '「我的订单」页面始终渲染空列表（订单已入库但用户看不到）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: "const orders = db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY created_at DESC').all(account.account_id);",
      replace: 'const orders = [];',
    }],
  },
  {
    id: 'M06-sessions-in-memory', kind: 'defect', layer: 'web', category: 'SQLite 持久化',
    title: '会话令牌只存进程内 Map，不落 SQLite（服务重启后登录态丢失）',
    edits: [
      { file: 'src/web/server.mjs', find: 'function now() { return Date.now(); }', replace: 'const memSessions = new Map();\nfunction now() { return Date.now(); }' },
      { file: 'src/web/server.mjs', find: "  db.prepare('INSERT INTO sessions(token, account_id, created_at, expires_at) VALUES(?,?,?,?)')\n    .run(token, accountId, now(), expiresAt);", replace: '  memSessions.set(token, { account_id: accountId, expires_at: expiresAt });' },
      { file: 'src/web/server.mjs', find: "  const sess = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);", replace: '  const sess = memSessions.get(token);' },
      { file: 'src/web/server.mjs', find: "    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);", replace: '    memSessions.delete(token);' },
    ],
  },
  {
    id: 'M07-keyword-search-ignored', kind: 'defect', layer: 'web', category: '搜索筛选',
    title: '商品列表页忽略 keyword 参数（搜索框形同虚设，返回全部商品）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: "  if (keyword) { conditions.push('(p.title LIKE ? OR p.description LIKE ?)'); args.push(`%${keyword}%`, `%${keyword}%`); }",
      replace: "  if (false && keyword) { conditions.push('(p.title LIKE ? OR p.description LIKE ?)'); args.push(`%${keyword}%`, `%${keyword}%`); }",
    }],
  },
  {
    id: 'M08-readyz-status-wrong', kind: 'defect', layer: 'web', category: '健康检查',
    title: '/readyz 无论数据库是否可用都返回 {status:"ok"}（就绪探针失约）',
    edits: [{
      file: 'src/web/server.mjs',
      find: "res.end(JSON.stringify({ status: ready ? 'ready' : 'not_ready' }));",
      replace: "res.end(JSON.stringify({ status: 'ok' }));",
    }],
  },
  {
    id: 'M09-payment-idempotency-dropped', kind: 'defect', layer: 'domain', category: '支付幂等',
    title: '支付回调跳过 callback_token 幂等去重（重复回调再次处理）',
    edits: [{
      file: 'src/data/payments.mjs',
      find: "  const existing = db.prepare('SELECT * FROM payments WHERE callback_token = ?').get(callbackToken);\n  if (existing) {",
      replace: "  const existing = db.prepare('SELECT * FROM payments WHERE callback_token = ?').get(callbackToken);\n  if (false && existing) {",
    }],
  },

  // ---------------- 领域 / 服务层缺陷（AC 测试主战场） ----------------
  {
    id: 'M10-money-truncated-fraction', kind: 'defect', layer: 'domain', category: '金额整数',
    title: '元转分只取角位、丢弃分位（"12.34" 元被算成 12.30 元）',
    edits: [{
      file: 'src/shared/money.mjs',
      find: "const cents = Number(whole) * CENTS_PER_YUAN + Number((frac + '00').slice(0, 2));",
      replace: "const cents = Number(whole) * CENTS_PER_YUAN + Number((frac + '00').slice(0, 1));",
    }],
  },
  {
    id: 'M11-payment-signature-skip', kind: 'defect', layer: 'domain', category: '支付安全',
    title: '支付回调跳过 HMAC-SHA256 签名校验（伪造回调可通过）',
    edits: [{
      file: 'src/data/payments.mjs',
      find: '  return a.length === b.length && crypto.timingSafeEqual(a, b);',
      replace: '  return true;',
    }],
  },
  {
    id: 'M12-admin-authz-bypass', kind: 'defect', layer: 'domain', category: '权限控制',
    title: '学生访问运营接口不再返回 403（角色鉴权被绕过）',
    edits: [
      { file: 'src/security/p2-t11-impl.mjs', find: "  return !ADMIN_ONLY_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));", replace: '  return true;' },
      { file: 'src/security/p2-t11-impl.mjs', find: '  if (requiredRole === ROLES.ADMIN && user.role !== ROLES.ADMIN) {', replace: '  if (false && requiredRole === ROLES.ADMIN && user.role !== ROLES.ADMIN) {' },
    ],
  },
  {
    id: 'M13-order-illegal-transition', kind: 'defect', layer: 'domain', category: '订单状态机',
    title: '订单状态迁移不再校验合法性（任意非法状态迁移都放行）',
    edits: [{
      file: 'src/data/orders.mjs', find: '  if (!isValidTransition(from, to)) {', replace: '  if (false && !isValidTransition(from, to)) {',
    }],
  },
  {
    id: 'M14-inventory-overbooking', kind: 'defect', layer: 'domain', category: '库存一致性',
    title: '下单预占库存不做余量校验与原子扣减（并发超卖）',
    edits: [
      { file: 'src/data/orders.mjs', find: '      if (available < qty) {', replace: '      if (false && available < qty) {' },
      { file: 'src/data/orders.mjs', find: '      if (Number(info.changes) === 0) {', replace: '      if (false && Number(info.changes) === 0) {' },
    ],
  },
  {
    id: 'M15-audit-log-dropped', kind: 'defect', layer: 'domain', category: '审计追溯',
    title: 'appendAudit 直接返回 0，不写审计日志（关键操作不可追溯）',
    edits: [{
      file: 'src/shared/audit.mjs',
      find: 'export function appendAudit(db, entry) {\n  const stmt = db.prepare(',
      replace: 'export function appendAudit(db, entry) {\n  if (entry) return 0;\n  const stmt = db.prepare(',
    }],
  },
  {
    id: 'M16-review-duplicate-overwritten', kind: 'defect', layer: 'domain', category: '评价约束',
    title: '同一订单重复评价改为覆盖写入（不再拒绝重复评价，信用分可被刷）',
    edits: [{
      file: 'src/data/reviews.mjs',
      find: "'INSERT INTO reviews (order_id, reviewer_id, reviewee_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)'",
      replace: "'INSERT OR REPLACE INTO reviews (order_id, reviewer_id, reviewee_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)'",
    }],
  },
  {
    id: 'M17-image-count-limit-removed', kind: 'defect', layer: 'domain', category: '商品发布',
    title: '商品发布取消「最多 9 张图片」上限校验（服务层与数据层两道防线同时缺失）',
    edits: [
      { file: 'src/catalog/p2-t2-impl.mjs', find: '    if (images.length > MAX_IMAGES) {', replace: '    if (false && images.length > MAX_IMAGES) {' },
      { file: 'src/data/catalog.mjs', find: '  if (!Array.isArray(images) || images.length > IMAGE_LIMITS.MAX_IMAGES_PER_PRODUCT) {', replace: '  if (!Array.isArray(images)) {' },
    ],
  },
  {
    id: 'M18-search-keyword-ignored', kind: 'defect', layer: 'domain', category: '搜索筛选',
    title: '搜索模块 buildSearchPlan 忽略 keyword（不过滤，全量返回）',
    edits: [{
      file: 'src/search/p2-t3-impl.mjs',
      find: "  const kw = normalizeText(keyword);\n  if (kw !== '') {", replace: "  const kw = normalizeText(keyword);\n  if (false && kw !== '') {",
    }],
  },
  {
    id: 'M19-complaint-escalation-skipped', kind: 'defect', layer: 'domain', category: '投诉工单',
    title: '超时投诉工单不再自动升级到运营管理员',
    edits: [{
      file: 'src/data/reviews.mjs',
      find: "    'SELECT * FROM complaints WHERE status = ? AND sla_deadline <= ?'",
      replace: "    'SELECT * FROM complaints WHERE status = ? AND sla_deadline <= ? AND 1 = 0'",
    }],
  },
  {
    id: 'M20-list-add-button-broken', kind: 'defect', layer: 'web', category: '加购流程',
    title: '商品列表的「加入购物车」按钮提交到失效路由（列表页无法加购）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: '<form method="POST" action="/cart/add" class="add-form" style="margin:0">',
      replace: '<form method="POST" action="/cart/add-broken" class="add-form" style="margin:0">',
    }],
  },

  // ---------------- v2 扩容：M21–M31（覆盖评价、会话、状态机、搜索、图片、消息隔离与下架约束） ----------------
  {
    id: 'M21-review-credit-delta-zeroed', kind: 'defect', layer: 'domain', category: '评价与信用',
    title: '评价对信用分的权重全部归零（好评不再加分、差评不再扣分）',
    edits: [{
      file: 'src/data/reviews.mjs',
      find: 'const REVIEW_WEIGHT = Object.freeze({ 1: -5, 2: -2, 3: 0, 4: 1, 5: 2 });',
      replace: 'const REVIEW_WEIGHT = Object.freeze({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });',
    }],
  },
  {
    id: 'M22-review-uncompleted-order-allowed', kind: 'defect', layer: 'domain', category: '评价约束',
    title: '未完成订单也可以评价（交易完成前置条件失效）',
    edits: [{
      file: 'src/data/reviews.mjs',
      find: "  if (order.status !== ORDER_STATUS.COMPLETED) {\n    throw new DomainError(ErrorCode.REVIEW_NOT_ALLOWED, '订单完成后才可评价');\n  }",
      replace: "  if (false && order.status !== ORDER_STATUS.COMPLETED) {\n    throw new DomainError(ErrorCode.REVIEW_NOT_ALLOWED, '订单完成后才可评价');\n  }",
    }],
  },
  {
    id: 'M23-logout-does-not-revoke', kind: 'defect', layer: 'domain', category: '登录与会话',
    title: '登出不再撤销会话（旧令牌仍可通过校验）',
    edits: [{
      file: 'src/data/accounts.mjs',
      find: "    'UPDATE sessions SET revoked = 1 WHERE token_hash = ? AND revoked = 0'",
      replace: "    'UPDATE sessions SET revoked = 0 WHERE token_hash = ? AND revoked = 0'",
    }],
  },
  {
    id: 'M24-refresh-keeps-old-session', kind: 'defect', layer: 'domain', category: '登录与会话',
    title: '刷新令牌签发新会话后不撤销旧会话（旧令牌仍有效）',
    edits: [{
      file: 'src/data/accounts.mjs',
      find: "  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(row.id);\n  const { token, refreshToken: rt, expiresAt } = issueSession(db, Number(row.account_id));",
      replace: "  const { token, refreshToken: rt, expiresAt } = issueSession(db, Number(row.account_id));",
    }],
  },
  {
    id: 'M25-student-id-mask-removed', kind: 'defect', layer: 'domain', category: '隐私脱敏',
    title: '学号脱敏失效（接口原样返回完整学号）',
    edits: [{
      file: 'src/data/accounts.mjs',
      find: "  return '****' + s.slice(-4);",
      replace: '  return s;',
    }],
  },
  {
    id: 'M26-order-transition-check-inverted', kind: 'defect', layer: 'domain', category: '订单状态机',
    title: '状态迁移判定 canTransition 恒为 false（合法迁移链全部被判非法）',
    edits: [{
      file: 'src/order/p2-t5-impl.mjs',
      find: 'export function canTransition(from, to) {\n  return isValidTransition(from, to);\n}',
      replace: 'export function canTransition(from, to) {\n  return false && isValidTransition(from, to);\n}',
    }],
  },
  {
    id: 'M27-search-max-price-ignored', kind: 'defect', layer: 'domain', category: '搜索筛选',
    title: '搜索忽略最高价上限（maxCents 过滤失效）',
    edits: [{
      file: 'src/search/p2-t3-impl.mjs',
      find: "  if (maxCents !== undefined && maxCents !== null && maxCents !== '') {\n    where.push('p.price_cents <= ?');\n    bindings.push(Number(maxCents));\n  }",
      replace: "  if (false && maxCents !== undefined && maxCents !== null && maxCents !== '') {\n    where.push('p.price_cents <= ?');\n    bindings.push(Number(maxCents));\n  }",
    }],
  },
  {
    id: 'M28-search-price-asc-reversed', kind: 'defect', layer: 'domain', category: '搜索排序',
    title: '价格升序排序写反（price_asc 实际按价格降序）',
    edits: [{
      file: 'src/search/p2-t3-impl.mjs',
      find: "  price_asc: 'p.price_cents ASC, p.id ASC',",
      replace: "  price_asc: 'p.price_cents DESC, p.id DESC',",
    }],
  },
  {
    id: 'M29-image-mime-whitelist-removed', kind: 'defect', layer: 'domain', category: '商品发布',
    title: '图片 MIME 白名单校验被移除（非白名单类型图片可入库）',
    edits: [{
      file: 'src/catalog/p2-t2-impl.mjs',
      find: '  if (!IMAGE_MIME_ALLOWLIST.includes(image.mime)) {',
      replace: '  if (false && !IMAGE_MIME_ALLOWLIST.includes(image.mime)) {',
    }],
  },
  {
    id: 'M30-message-participant-bypass', kind: 'defect', layer: 'domain', category: '消息隔离',
    title: '站内消息会话不再校验参与人（非买卖双方可查看他人订单会话）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: 'function isParticipant(db, orderId, account) {\n  if (!account) return false;',
      replace: 'function isParticipant(db, orderId, account) {\n  if (true) return true;\n  if (!account) return false;',
    }],
  },
  {
    id: 'M31-offshelf-add-to-cart-allowed', kind: 'defect', layer: 'domain', category: '下架约束',
    title: '已下架商品仍可加入购物车（/cart/add 不再校验 published 状态）',
    edits: [{
      file: 'src/web/server.mjs',
      find: "    if (!p || p.status !== 'published') {\n      return sendHtml(res, 404, layout('错误', '<div class=\"card\">商品不存在或已下架。</div>', account));",
      replace: "    if (!p) {\n      return sendHtml(res, 404, layout('错误', '<div class=\"card\">商品不存在或已下架。</div>', account));",
    }],
  },
];
