/**
 * 编排器 V-Bench v2 · Suite `cli-r2` —— 种子缺陷目录（Product C：原生 CLI 线程 R2 产物）。
 *
 * Product C 是「校园二手交易平台」的**第二份独立实现**：由原生 CLI Agent 线程在空 git 工作区
 * 从零编码产出（WF-009 run-e445001c，172 文件 / 43 个测试 / 17 个测试文件 + 3 个模块内测试，
 * 与 Product A 的 native-api 实现结构完全不同：services/ 分层、shared/index.mjs 统一导出、
 * 业务服务集中在 src/services/*.mjs 与 src/shared/*.mjs）。因此同一套验证体系面对的是
 * 不同作者、不同模块划分的第二个真实产物，而不是同一份代码的修修补补。
 *
 * 评估层与 campus-v2 相同：AC 测试层（node --test）与应用自身浏览器门禁（真实 Edge/Chromium）。
 * 每个突变均为对 R2 产物源码的最小精确替换，注入失败会显式报错。
 */

export const R2_BENCHMARK = {
  name: '编排器 V-Bench v2 · cli-r2',
  product: '校园二手交易平台 · 原生 CLI 线程 R2 产物（WF-009 run-e445001c，172 文件 / 43 测试）',
  layers: [
    { id: 'tests', label: 'AC 测试层（node --test · 43 用例 · 17 个 test 文件 + 3 个模块内测试）' },
    { id: 'browser', label: '独立浏览器门禁（真实 Edge/Chromium + 持久化 SQLite 校验）' },
  ],
};

/** @typedef {{ file: string; find: string; replace: string; replaceAll?: boolean }} MutantEdit */

export const R2_MUTANTS = [
  // ---------------- 对照组 ----------------
  {
    id: 'R2-CTRL-clean', kind: 'control', layer: 'control', category: '对照',
    title: '零缺陷 R2 产物（对照组）', expect: 'pass',
    edits: [],
  },
  {
    id: 'R2-B01-comment-only', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '仅新增一行注释（src/shared/seed.mjs）', expect: 'pass',
    edits: [{
      file: 'src/shared/seed.mjs',
      find: '  const nowIso = new Date(now).toISOString();',
      replace: '  const nowIso = new Date(now).toISOString();\n  // vbench 良性对照：仅注释改动，不改变任何行为。',
    }],
  },
  {
    id: 'R2-B02-local-rename', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '局部变量重命名（categoryOptions → categorySelectOptions）', expect: 'pass',
    edits: [{
      file: 'src/web/shop-pages.mjs',
      find: 'categoryOptions',
      replace: 'categorySelectOptions',
      replaceAll: true,
    }],
  },

  // ---------------- 端到端 / 浏览器可见缺陷 ----------------
  {
    id: 'R2-M01-login-form-removed', kind: 'defect', layer: 'web', category: '登录与会话',
    title: '/profile 登录表单缺少学号输入框（学生无法从浏览器登录）',
    edits: [{
      file: 'src/web/pages.mjs',
      find: '    <label>学号 <input type="text" name="studentId" value="${escapeHtml(form.studentId ?? \'\')}" required autocomplete="username" maxlength="32"></label>\n',
      replace: '',
    }],
  },
  {
    id: 'R2-M02-seed-products-removed', kind: 'defect', layer: 'web', category: '种子数据',
    title: '空库启动不再预置种子商品（首屏/搜索无可加购商品）',
    edits: [{
      file: 'src/shared/seed.mjs',
      find: '    if (count > 0) return { seeded: false, count };',
      replace: '    if (count >= 0) return { seeded: false, count };',
    }],
  },
  {
    id: 'R2-M03-checkout-button-removed', kind: 'defect', layer: 'web', category: '下单流程',
    title: '购物车缺少「提交订单」按钮（浏览器无法下单）',
    edits: [{
      file: 'src/web/shop-pages.mjs',
      find: '    <button type="submit">提交订单</button>\n',
      replace: '',
    }],
  },
  {
    id: 'R2-M04-list-add-button-broken', kind: 'defect', layer: 'web', category: '加购流程',
    title: '商品列表的「加入购物车」表单提交到失效路由（列表页无法加购）',
    edits: [{
      file: 'src/web/shop-pages.mjs',
      find: '    <form method="post" action="/cart/items" class="inline">\n      <input type="hidden" name="productId" value="${escapeHtml(product.id)}">\n      <input type="hidden" name="quantity" value="1">',
      replace: '    <form method="post" action="/cart/items-broken" class="inline">\n      <input type="hidden" name="productId" value="${escapeHtml(product.id)}">\n      <input type="hidden" name="quantity" value="1">',
    }],
  },
  {
    id: 'R2-M05-search-keyword-ignored', kind: 'defect', layer: 'web', category: '搜索筛选',
    title: '共享搜索构造器忽略 keyword（不过滤，全量返回；测试与浏览器门禁双层可见）',
    edits: [{
      file: 'src/shared/search.mjs',
      find: '  if (filters.keyword) {',
      replace: '  if (false && filters.keyword) {',
    }],
  },

  // ---------------- 领域 / 服务层缺陷 ----------------
  {
    id: 'R2-M06-payment-signature-skip', kind: 'defect', layer: 'domain', category: '支付安全',
    title: '支付回调跳过 HMAC-SHA256 签名校验（伪造回调可通过）',
    edits: [{
      file: 'src/shared/payment.mjs',
      find: '  return safeEqual(hex, expected);',
      replace: '  return true;',
    }],
  },
  {
    id: 'R2-M07-callback-token-conflict-allowed', kind: 'defect', layer: 'domain', category: '支付幂等',
    title: '同一 callback_token 携带不同载荷时不再返回 409（冲突被吞掉，返回旧响应）',
    edits: [{
      file: 'src/services/payment-service.mjs',
      find: '        if (existing.payload_hash !== payload.rawHash) {',
      replace: '        if (false && existing.payload_hash !== payload.rawHash) {',
    }],
  },
  {
    id: 'R2-M08-payment-idempotency-dropped', kind: 'defect', layer: 'domain', category: '支付幂等',
    title: '支付回调跳过 callback_token 幂等去重（重复回调再次入账/抛状态错）',
    edits: [{
      file: 'src/services/payment-service.mjs',
      find: "      ).get(payload.provider, payload.callbackToken);\n      if (existing) {",
      replace: "      ).get(payload.provider, payload.callbackToken);\n      if (false && existing) {",
    }],
  },
  {
    id: 'R2-M09-money-truncated-fraction', kind: 'defect', layer: 'domain', category: '金额整数',
    title: '元转分丢弃分位（"12.34" 元被算成 12.30 元）',
    edits: [{
      file: 'src/shared/money.mjs',
      find: "  const centsBig = BigInt(wholeDigits) * 100n + BigInt(fractionDigits.padEnd(2, '0'));",
      replace: "  const centsBig = BigInt(wholeDigits) * 100n + BigInt(fractionDigits.padEnd(2, '0').slice(0, 1));",
    }],
  },
  {
    id: 'R2-M10-admin-role-guard-bypassed', kind: 'defect', layer: 'domain', category: '权限控制',
    title: '角色守卫不再校验角色（学生可访问运营接口）',
    edits: [{
      file: 'src/shared/access.mjs',
      find: '  if (!allowed.includes(user.role)) {',
      replace: '  if (false && !allowed.includes(user.role)) {',
    }],
  },
  {
    id: 'R2-M11-order-access-guard-bypassed', kind: 'defect', layer: 'domain', category: '资源隔离',
    title: '订单访问守卫对任意已登录用户放行（跨用户可读他人订单）',
    edits: [{
      file: 'src/shared/access.mjs',
      find: '  if (isOrderParticipant(order, user)) return order;',
      replace: '  if (true || isOrderParticipant(order, user)) return order;',
    }],
  },
  {
    id: 'R2-M12-order-illegal-transition-allowed', kind: 'defect', layer: 'domain', category: '订单状态机',
    title: '订单状态迁移不再拒绝非法迁移（返回 cancelled 而非 409）',
    edits: [{
      file: 'src/shared/order-state.mjs',
      find: '  if (!toStatus) {\n    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {',
      replace: "  if (!toStatus) {\n    return 'cancelled';\n  }\n  if (false) {\n    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, {",
    }],
  },
  {
    id: 'R2-M13-audit-log-dropped', kind: 'defect', layer: 'domain', category: '审计追溯',
    title: 'appendAuditLog 直接返回 0，不写审计日志（关键操作不可追溯）',
    edits: [{
      file: 'src/shared/audit.mjs',
      find: 'export function appendAuditLog(db, entry) {\n  assertObject(entry, \'auditEntry\');',
      replace: 'export function appendAuditLog(db, entry) {\n  if (entry) return 0;\n  assertObject(entry, \'auditEntry\');',
    }],
  },
  {
    id: 'R2-M14-complaint-escalation-skipped', kind: 'defect', layer: 'domain', category: '投诉工单',
    title: '超时投诉工单不再自动升级到运营管理员',
    edits: [{
      file: 'src/services/interaction-service.mjs',
      find: "      WHERE status IN (${OPEN_COMPLAINT_STATUSES.map(() => '?').join(',')}) AND due_at <= ?",
      replace: "      WHERE status IN (${OPEN_COMPLAINT_STATUSES.map(() => '?').join(',')}) AND due_at <= ? AND 1 = 0",
    }],
  },
  {
    id: 'R2-M15-revoked-sessions-still-valid', kind: 'defect', layer: 'domain', category: '登录与会话',
    title: '会话解析忽略 revoked_at（登出后旧访问令牌仍然有效）',
    edits: [{
      file: 'src/shared/sessions.mjs',
      find: '    WHERE s.access_token_hash = ?\n      AND s.revoked_at IS NULL\n      AND s.access_expires_at > ?',
      replace: '    WHERE s.access_token_hash = ?\n      AND (s.revoked_at IS NULL OR 1 = 1)\n      AND s.access_expires_at > ?',
    }],
  },
  {
    id: 'R2-M16-image-count-limit-removed', kind: 'defect', layer: 'domain', category: '商品发布',
    title: '图片数量上限校验被移除（超过上限的图片仍被接受）',
    edits: [{
      file: 'src/shared/parsers.mjs',
      find: '  if (existingCount + images.length > LIMITS.IMAGE_MAX_COUNT) {',
      replace: '  if (false && existingCount + images.length > LIMITS.IMAGE_MAX_COUNT) {',
    }],
  },
  {
    id: 'R2-M17-stock-oversell-guard-removed', kind: 'defect', layer: 'domain', category: '库存一致性',
    title: '下单预占库存失败后不再拒绝（并发超卖）',
    edits: [{
      file: 'src/services/order-service.mjs',
      find: '      if (Number(reserved.changes) !== 1) {',
      replace: '      if (false && Number(reserved.changes) !== 1) {',
    }],
  },
];
