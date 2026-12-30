/**
 * 购物车与下单 HTTP 路由定义（FR-04 / NFR-03）：与 src/web/router.mjs 的 { method, path, handler } 契约一致。
 * 鉴权由 requireUser 统一完成（未登录 401），业务规则与 SQLite 事务由 ./service.mjs 执行。
 */
import { AppError, ERROR_CODES, sendJson } from '../shared/index.mjs';
import { bodyOf, requireUser } from '../web/context.mjs';
import { logOrderCreated } from '../web/order-service.mjs';
import {
  addItem, clearCart, getCart, removeItem, updateItem, placeOrder,
} from './service.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/api/cart',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, getCart(ctx.db, user));
    },
  },
  {
    method: 'POST',
    path: '/api/cart/items',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 201, addItem(ctx.db, user, bodyOf(ctx)));
    },
  },
  {
    method: 'POST',
    path: '/api/cart/items/:productId',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, updateItem(ctx.db, user, ctx.params.productId, bodyOf(ctx)));
    },
  },
  {
    method: 'DELETE',
    path: '/api/cart/items/:productId',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, removeItem(ctx.db, user, ctx.params.productId));
    },
  },
  {
    method: 'DELETE',
    path: '/api/cart',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, clearCart(ctx.db, user));
    },
  },
  {
    method: 'POST',
    path: '/api/orders',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      // 请求体必须为普通对象；数组/标量若被解构会丢失形状并误触发“使用购物车下单”，因此在此显式 400。
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体必须为对象', { details: { field: 'body' } });
      }
      const result = placeOrder(ctx.db, user, {
        ...body,
        requestId: ctx.requestId ?? null,
        ip: ctx.clientIp ?? null,
      });
      logOrderCreated(ctx, result);
      sendJson(ctx.res, 201, result);
    },
  },
];

export default { routes };
