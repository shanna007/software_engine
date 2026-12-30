/** 浏览器页面路由（GET）：/、/products、/products/:id、/cart、/orders、/profile、/admin。 */
import { AppError, redirect, sendHtml } from '../../shared/index.mjs';
import { list as listCart } from '../../data/cart.mjs';
import { listBySeller, loadView, loadViews } from '../../data/products.mjs';
import { searchProducts } from '../../search/index.mjs';
import { listForUser } from '../../data/orders.mjs';
import { listMessages } from '../../data/messages.mjs';
import { listByOrder as listReviews } from '../../data/reviews.mjs';
import { listByUser as listComplaints } from '../../data/complaints.mjs';
import { listAuditLogs } from '../../data/audit.mjs';
import { buildDashboard } from '../admin/dashboard.mjs';
import { requireAdmin, safeNext } from '../context.mjs';
import { layout } from '../pages/layout.mjs';
import { renderHomePage, renderProductsPage, renderProductDetailPage } from '../pages/catalog.mjs';
import { renderCartPage } from '../pages/cart.mjs';
import { renderOrdersPage } from '../pages/orders.mjs';
import { renderLoginPage, renderProfilePage } from '../pages/profile.mjs';
import { renderAdminPage } from '../pages/admin.mjs';

const LOGIN_COOKIE = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

function filterValues(ctx) {
  const values = {};
  for (const key of ['keyword', 'category', 'department', 'minPrice', 'maxPrice', 'sort']) {
    values[key] = ctx.query.get(key) ?? '';
  }
  return values;
}

function sendPage(ctx, status, html, headers = {}) {
  sendHtml(ctx.res, status, html, headers);
}

export const routes = [
  {
    method: 'GET',
    path: '/',
    handler(ctx) {
      const latest = searchProducts(ctx.db, { pageSize: 6, sort: 'newest' });
      sendPage(ctx, 200, renderHomePage({ latest, user: ctx.user }));
    },
  },
  {
    method: 'GET',
    path: '/products',
    handler(ctx) {
      const values = filterValues(ctx);
      try {
        const result = searchProducts(ctx.db, Object.fromEntries(ctx.url.searchParams.entries()));
        sendPage(ctx, 200, renderProductsPage({ result, values, user: ctx.user }));
      } catch (error) {
        if (!(error instanceof AppError) || error.status !== 400) throw error;
        sendPage(ctx, 400, renderProductsPage({ result: null, values, user: ctx.user, error: error.message }));
      }
    },
  },
  {
    method: 'GET',
    path: '/products/:id',
    handler(ctx) {
      const product = loadView(ctx.db, ctx.params.id);
      const user = ctx.user;
      const visible = product && (product.status === 'on_sale' || (user && (user.id === product.sellerId || user.role === 'admin')));
      if (!visible) {
        sendPage(ctx, 404, layout({
          title: '商品不存在', user,
          body: '<div class="card"><h1>商品不存在或已下架</h1><p><a href="/products">返回商品列表</a></p></div>',
        }));
        return;
      }
      sendPage(ctx, 200, renderProductDetailPage({ product, user }));
    },
  },
  {
    method: 'GET',
    path: '/cart',
    handler(ctx) {
      if (!ctx.user) {
        redirect(ctx.res, '/profile?next=/cart', 303, ctx.authError ? { 'set-cookie': LOGIN_COOKIE } : {});
        return;
      }
      sendPage(ctx, 200, renderCartPage({ cart: listCart(ctx.db, ctx.user.id), user: ctx.user }));
    },
  },
  {
    method: 'GET',
    path: '/orders',
    handler(ctx) {
      if (!ctx.user) {
        redirect(ctx.res, '/profile?next=/orders', 303, ctx.authError ? { 'set-cookie': LOGIN_COOKIE } : {});
        return;
      }
      const buyerOrders = listForUser(ctx.db, { userId: ctx.user.id, role: 'buyer' });
      const sellerOrders = listForUser(ctx.db, { userId: ctx.user.id, role: 'seller' });
      const messagesByOrder = new Map();
      const reviewsByOrder = new Map();
      const seen = new Set();
      for (const order of [...buyerOrders, ...sellerOrders]) {
        if (seen.has(order.id)) continue;
        seen.add(order.id);
        messagesByOrder.set(order.id, listMessages(ctx.db, order.id));
        reviewsByOrder.set(order.id, listReviews(ctx.db, order.id));
      }
      sendPage(ctx, 200, renderOrdersPage({
        buyerOrders, sellerOrders, user: ctx.user, messagesByOrder, reviewsByOrder,
      }));
    },
  },
  {
    method: 'GET',
    path: '/profile',
    handler(ctx) {
      if (!ctx.user) {
        const next = safeNext(ctx.query.get('next') ?? '/profile', '/profile');
        sendPage(ctx, 200, renderLoginPage({ next }), ctx.authError ? { 'set-cookie': LOGIN_COOKIE } : {});
        return;
      }
      sendPage(ctx, 200, renderProfilePage({
        user: ctx.user,
        products: listBySeller(ctx.db, ctx.user.id),
        complaints: listComplaints(ctx.db, ctx.user.id),
      }));
    },
  },
  {
    method: 'GET',
    path: '/admin',
    handler(ctx) {
      const user = requireAdmin(ctx);
      const from = ctx.query.get('from') ?? undefined;
      const to = ctx.query.get('to') ?? undefined;
      const dashboard = buildDashboard(ctx.db, { from, to });
      const pendingRows = ctx.db.prepare(`
        SELECT p.*, u.name AS seller_name, u.credit_score AS seller_credit_score FROM products p
        JOIN users u ON u.id = p.seller_id WHERE p.status = 'pending_review' ORDER BY p.created_at ASC LIMIT 100`).all();
      const onSaleRows = ctx.db.prepare(`
        SELECT p.*, u.name AS seller_name, u.credit_score AS seller_credit_score FROM products p
        JOIN users u ON u.id = p.seller_id WHERE p.status = 'on_sale' ORDER BY p.published_at DESC, p.id DESC LIMIT 100`).all();
      sendPage(ctx, 200, renderAdminPage({
        user, dashboard,
        pendingProducts: loadViews(ctx.db, pendingRows),
        onSaleProducts: loadViews(ctx.db, onSaleRows),
        auditLogs: listAuditLogs(ctx.db, { limit: 20 }),
      }));
    },
  },
];

export default { routes };
