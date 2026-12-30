/**
 * 购物车与下单领域服务（FR-04 / NFR-03 / NFR-05）。
 *
 * 业务接口层：负责登录态要求、请求体形状校验与统一响应视图；所有持久化、库存条件扣减、
 * 按卖家拆单、支付单/审计写入均在 src/data 的 SQLite 写事务（BEGIN IMMEDIATE）中完成，
 * 本模块不保存任何进程内业务状态，也不使用内存集合或应用层锁。
 */
import { AppError, ERROR_CODES, nowIso } from '../shared/index.mjs';
import {
  clear as clearCartRows,
  list as listCartRows,
  removeItem as removeCartRow,
  updateItemQuantity as updateCartRowQuantity,
  upsertItem as upsertCartRow,
} from '../data/cart.mjs';
import { createOrders } from '../data/checkout.mjs';
import { withWriteTransaction } from '../data/tx.mjs';

/** 要求已登录操作者，未登录统一 401（引导至登录入口），不信任调用方传入的角色。 */
function requireActor(actor) {
  const id = typeof actor === 'string' ? actor : actor?.id;
  if (typeof id !== 'string' || id.trim() === '') {
    throw new AppError(ERROR_CODES.AUTH_SESSION_REQUIRED, '请先登录后再操作', {
      details: { loginUrl: '/profile' },
    });
  }
  return id;
}

/** 请求体必须为普通对象（缺省视为空对象）；数组/标量视为非法输入。 */
function requireObject(input, field = 'body') {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体必须为对象', { details: { field } });
  }
  return input;
}

/** productId 必须为非空字符串；非法类型直接 400，避免把数组/对象绑定到 SQLite 语句导致 500。 */
function requireProductId(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'productId 必须为非空字符串', {
      details: { field: 'productId' },
    });
  }
  return value.trim();
}

function requireDb(db) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('购物车与下单服务需要 node:sqlite DatabaseSync 实例');
  }
  return db;
}

/** 读取当前用户的购物车视图：{ items, totalCents, count }，价格/库存实时取 DB 当前值。 */
export function getCart(db, actor) {
  const userId = requireActor(actor);
  return listCartRows(requireDb(db), userId);
}

/** 加购或修改数量（绝对数量 upsert）：数量 1-999，商品须 on_sale 且库存充足。 */
export function addItem(db, actor, input) {
  const userId = requireActor(actor);
  const body = requireObject(input);
  const productId = requireProductId(body.productId);
  return upsertCartRow(requireDb(db), {
    userId,
    productId,
    quantity: body.quantity,
    now: nowIso(),
  });
}

/** 修改已存在购物车项的数量；不存在返回 404 CART_ITEM_NOT_FOUND。存在性检查与写入在同一写事务内，避免与并发移除竞争。 */
export function updateItem(db, actor, productId, input) {
  const userId = requireActor(actor);
  const body = requireObject(input);
  const handle = requireDb(db);
  const now = nowIso();
  return withWriteTransaction(handle, (tx) => updateCartRowQuantity(tx, {
    userId,
    productId: requireProductId(productId),
    quantity: body.quantity,
    now,
  }));
}

/** 移除单个购物车项，返回最新购物车视图与 removed 标记（幂等：不存在时 removed=false）。删除与回读在同一写事务内，视图一致。 */
export function removeItem(db, actor, productId) {
  const userId = requireActor(actor);
  const pid = requireProductId(productId);
  const handle = requireDb(db);
  return withWriteTransaction(handle, (tx) => {
    const removed = removeCartRow(tx, userId, pid);
    return { ok: true, removed, ...listCartRows(tx, userId) };
  });
}

/** 清空当前用户购物车，返回最新购物车视图与本次删除条数 cleared。清空与回读在同一写事务内，视图一致。 */
export function clearCart(db, actor) {
  const userId = requireActor(actor);
  const handle = requireDb(db);
  return withWriteTransaction(handle, (tx) => {
    const cleared = clearCartRows(tx, userId);
    return { ok: true, cleared, ...listCartRows(tx, userId) };
  });
}

/**
 * 提交订单（FR-04）：
 * - 未传 items 时读取购物车全部条目并下单，成功后仅移除已下单的购物车项；
 * - 传入 items 时按显式清单下单，不影响购物车中未下单的条目；
 * - 单事务内按 DB 当前价重新计价、原子预占库存、按卖家拆单并写支付单与审计；
 * - 任一商品下架或库存不足 → 整单回滚并抛 409 ORDER_INSUFFICIENT_STOCK（不静默改量/改价）；
 * - 仅支持校内自提（campus_pickup），其它履约方式 400 ORDER_FULFILLMENT_UNSUPPORTED。
 */
export function placeOrder(db, actor, input = {}) {
  const userId = requireActor(actor);
  const body = requireObject(input);
  const result = createOrders(requireDb(db), {
    buyerId: userId,
    items: body.items,
    fulfillment: body.fulfillment,
    requestId: body.requestId ?? null,
    ip: body.ip ?? null,
    now: nowIso(),
    clearCart: true,
  });
  return {
    orders: result.orders,
    orderIds: result.orderIds,
    order: result.order,
    totalCents: result.totalCents,
  };
}

export const cartService = Object.freeze({
  getCart,
  addItem,
  updateItem,
  removeItem,
  clearCart,
  placeOrder,
});

export default cartService;
