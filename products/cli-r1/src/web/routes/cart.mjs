/** 购物车 API 路由（FR-04 / NFR-07）：SQLite 持久化、绝对数量 upsert、删除单项/清空。 */
import { sendJson } from '../../shared/http.mjs';
import { clear, list, removeItem, upsertItem } from '../../data/cart.mjs';
import { bodyOf, requireUser } from '../context.mjs';

export const routes = [
  {
    method: 'GET',
    path: '/api/cart',
    handler(ctx) {
      const user = requireUser(ctx);
      sendJson(ctx.res, 200, list(ctx.db, user.id));
    },
  },
  {
    method: 'POST',
    path: '/api/cart/items',
    handler(ctx) {
      const user = requireUser(ctx);
      const body = bodyOf(ctx);
      const cart = upsertItem(ctx.db, { userId: user.id, productId: body.productId, quantity: body.quantity });
      sendJson(ctx.res, 201, cart);
    },
  },
  {
    method: 'DELETE',
    path: '/api/cart/items/:productId',
    handler(ctx) {
      const user = requireUser(ctx);
      const removed = removeItem(ctx.db, user.id, ctx.params.productId);
      sendJson(ctx.res, 200, { ok: true, removed, ...list(ctx.db, user.id) });
    },
  },
  {
    method: 'DELETE',
    path: '/api/cart',
    handler(ctx) {
      const user = requireUser(ctx);
      const cleared = clear(ctx.db, user.id);
      sendJson(ctx.res, 200, { ok: true, cleared, ...list(ctx.db, user.id) });
    },
  },
];

export default { routes };
