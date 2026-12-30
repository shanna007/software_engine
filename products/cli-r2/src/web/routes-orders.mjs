/**
 * Cart / order / payment / refund pages and JSON API (FR-04..FR-07, FR-15).
 * Unauthenticated page actions redirect to the campus login entry; all API
 * routes require a valid SQLite-backed session.
 */
import {
  getHeader,
  ok,
  readBody,
  readFormBody,
  readJsonBody,
  redirect,
  sendHtml,
  sendJson,
} from '../shared/index.mjs';
import {
  addCartItem,
  getCart,
  removeCartItem,
  updateCartItem,
} from '../services/cart-service.mjs';
import {
  applyOrderAction,
  createOrders,
  getOrderForUser,
  listOrdersForUser,
} from '../services/order-service.mjs';
import { processPaymentCallback, sandboxPay } from '../services/payment-service.mjs';
import { refundOrder } from '../services/refund-service.mjs';
import { renderCartPage, renderOrdersPage } from './shop-pages.mjs';
import { loginRedirect, requireApiUser, requirePageUser, safeNextPath } from './session-guard.mjs';

function emptyIfBlank(value) {
  return value === undefined || value === null || value === '' ? undefined : value;
}

export default function register(router, ctx) {
  // ----- Pages -----
  router.get('/cart', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/cart')) return;
    const cart = getCart(ctx.db, rc.user.id);
    sendHtml(res, 200, renderCartPage({ user: rc.user, cart, notice: rc.query.notice }));
  });

  router.get('/orders', (req, res, rc) => {
    if (!requirePageUser(rc, res, '/orders')) return;
    const orders = listOrdersForUser(ctx.db, { user: rc.user });
    sendHtml(res, 200, renderOrdersPage({ user: rc.user, orders, notice: rc.query.notice }));
  });

  router.post('/cart/items', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, safeNextPath(form.next, '/cart'));
      return;
    }
    const quantity = emptyIfBlank(form.quantity) ?? 1;
    addCartItem(ctx.db, { userId: rc.user.id, input: { productId: form.productId, quantity } });
    redirect(res, safeNextPath(form.next, '/cart'), 303);
  });

  router.post('/cart/items/:productId/quantity', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/cart');
      return;
    }
    updateCartItem(ctx.db, {
      userId: rc.user.id, productId: rc.params.productId, quantity: form.quantity,
    });
    redirect(res, '/cart', 303);
  });

  router.post('/cart/items/:productId/remove', async (req, res, rc) => {
    await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/cart');
      return;
    }
    removeCartItem(ctx.db, { userId: rc.user.id, productId: rc.params.productId });
    redirect(res, '/cart', 303);
  });

  router.post('/orders/checkout', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/cart');
      return;
    }
    createOrders(ctx.db, {
      user: rc.user,
      input: {
        useCart: true,
        pickupCampus: emptyIfBlank(form.pickupCampus),
        pickupNote: emptyIfBlank(form.pickupNote),
        shippingMethod: 'campus_pickup',
      },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    redirect(res, '/orders', 303);
  });

  router.post('/orders/:id/action', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/orders');
      return;
    }
    applyOrderAction(ctx.db, {
      user: rc.user,
      idOrOrderNo: rc.params.id,
      input: { action: form.action, reason: emptyIfBlank(form.reason) },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    redirect(res, '/orders', 303);
  });

  router.post('/orders/:id/sandbox-pay', (req, res, rc) => {
    if (!rc.user) {
      loginRedirect(res, '/orders');
      return;
    }
    sandboxPay(ctx.db, {
      user: rc.user, idOrOrderNo: rc.params.id, env: ctx.env, requestId: rc.requestId,
    });
    redirect(res, '/orders', 303);
  });

  router.post('/orders/:id/refund', async (req, res, rc) => {
    const form = await readFormBody(req);
    if (!rc.user) {
      loginRedirect(res, '/orders');
      return;
    }
    refundOrder(ctx.db, {
      user: rc.user,
      idOrOrderNo: rc.params.id,
      input: {
        reason: emptyIfBlank(form.reason),
        amountCents: emptyIfBlank(form.amountCents),
        amount: emptyIfBlank(form.amount),
      },
      requestId: rc.requestId,
      ip: rc.ip,
    });
    redirect(res, '/orders', 303);
  });

  // ----- JSON API -----
  router.get('/api/cart', (req, res, rc) => {
    const user = requireApiUser(rc);
    sendJson(res, 200, ok(getCart(ctx.db, user.id)));
  });

  router.post('/api/cart/items', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const result = addCartItem(ctx.db, { userId: user.id, input: body });
    sendJson(res, 201, ok({ item: result.item, cart: result.cart }));
  });

  router.patch('/api/cart/items/:productId', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const result = updateCartItem(ctx.db, {
      userId: user.id, productId: rc.params.productId, quantity: body?.quantity,
    });
    sendJson(res, 200, ok({ item: result.item, cart: result.cart }));
  });

  router.delete('/api/cart/items/:productId', (req, res, rc) => {
    const user = requireApiUser(rc);
    const result = removeCartItem(ctx.db, { userId: user.id, productId: rc.params.productId });
    sendJson(res, 200, ok({ removed: true, cart: result.cart }));
  });

  router.post('/api/orders', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const result = createOrders(ctx.db, {
      user, input: body ?? {}, requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 201, ok(result));
  });

  router.get('/api/orders', (req, res, rc) => {
    const user = requireApiUser(rc);
    const items = listOrdersForUser(ctx.db, { user, role: rc.query.role });
    sendJson(res, 200, ok({ items }));
  });

  router.get('/api/orders/:idOrOrderNo', (req, res, rc) => {
    const user = requireApiUser(rc);
    const order = getOrderForUser(ctx.db, { user, idOrOrderNo: rc.params.idOrOrderNo });
    sendJson(res, 200, ok({ order }));
  });

  router.post('/api/orders/:idOrOrderNo/actions', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req);
    const result = applyOrderAction(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body,
      requestId: rc.requestId, ip: rc.ip,
    });
    if (result.refundResult) {
      sendJson(res, 200, ok({
        order: result.order,
        refund: result.refundResult.refund,
        compensationQueued: result.refundResult.compensationQueued,
        alert: result.refundResult.alert,
      }));
      return;
    }
    sendJson(res, 200, ok({ order: result.order }));
  });

  router.post('/api/orders/:idOrOrderNo/sandbox-pay', (req, res, rc) => {
    const user = requireApiUser(rc);
    const outcome = sandboxPay(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, env: ctx.env, requestId: rc.requestId,
    });
    const { httpStatus, ...data } = outcome;
    sendJson(res, httpStatus ?? 200, ok(data));
  });

  router.post('/api/payments/callback', async (req, res, rc) => {
    const rawBody = await readBody(req);
    const signature = getHeader(req.headers, 'x-payment-signature');
    const outcome = processPaymentCallback(ctx.db, {
      rawBody, signature, env: ctx.env, requestId: rc.requestId,
    });
    const { httpStatus, ...data } = outcome;
    sendJson(res, httpStatus ?? 200, ok(data));
  });

  router.post('/api/orders/:idOrOrderNo/refund', async (req, res, rc) => {
    const user = requireApiUser(rc);
    const body = await readJsonBody(req, { defaultValue: {} });
    const result = refundOrder(ctx.db, {
      user, idOrOrderNo: rc.params.idOrOrderNo, input: body ?? {},
      requestId: rc.requestId, ip: rc.ip,
    });
    sendJson(res, 200, ok(result));
  });
}
