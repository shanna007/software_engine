/**
 * Server-rendered catalog / cart / order pages (FR-15). Search is a real GET
 * form whose fields are passed to SQLite; add-to-cart and checkout are real
 * POST forms handled by routes-orders.
 */
import {
  PRODUCT_CATEGORIES,
  PRODUCT_CATEGORY_LABELS,
  PRODUCT_SORT_LABELS,
  PRODUCT_SORTS,
} from '../shared/index.mjs';
import { escapeHtml, renderLayout } from './pages.mjs';

const first = (value) => (Array.isArray(value) ? value[0] : value);

function buildProductsUrl(query = {}, overrides = {}) {
  const params = new URLSearchParams();
  const keys = ['keyword', 'category', 'department', 'campus', 'minPrice', 'maxPrice', 'sort', 'page'];
  const merged = { ...query, ...overrides };
  for (const key of keys) {
    const value = first(merged[key]);
    if (value !== undefined && value !== null && String(value).trim() !== '') params.set(key, String(value).trim());
  }
  const text = params.toString();
  return text ? `/products?${text}` : '/products';
}

function productCard(product, nextUrl) {
  return `<article class="card">
  <h2><a href="/products/${escapeHtml(product.id)}">${escapeHtml(product.title)}</a></h2>
  <p class="price">¥${escapeHtml(product.priceYuan)}</p>
  <p class="muted">${escapeHtml(product.conditionLabel)} · ${escapeHtml(product.categoryLabel)} · ${escapeHtml(product.campus)}${product.department ? ` · ${escapeHtml(product.department)}` : ''}</p>
  <p>库存：${escapeHtml(product.stock)}</p>
  <div class="card-actions">
    <form method="post" action="/cart/items" class="inline">
      <input type="hidden" name="productId" value="${escapeHtml(product.id)}">
      <input type="hidden" name="quantity" value="1">
      <input type="hidden" name="next" value="${escapeHtml(nextUrl)}">
      <button type="submit"${product.stock > 0 ? '' : ' disabled'}>${product.stock > 0 ? '加入购物车' : '暂时缺货'}</button>
    </form>
    <a href="/products/${escapeHtml(product.id)}">查看详情</a>
  </div>
</article>`;
}

export function renderProductsPage({ user, result, query = {} }) {
  const filters = result.filters;
  const currentUrl = buildProductsUrl(query);
  const categoryOptions = [
    `<option value="">全部分类</option>`,
    ...PRODUCT_CATEGORIES.map((value) => `<option value="${value}"${filters.category === value ? ' selected' : ''}>${escapeHtml(PRODUCT_CATEGORY_LABELS[value])}</option>`),
  ].join('');
  const sortOptions = PRODUCT_SORTS.map((value) => `<option value="${value}"${result.sort === value ? ' selected' : ''}>${escapeHtml(PRODUCT_SORT_LABELS[value])}</option>`).join('');
  const cards = result.items.length
    ? result.items.map((product) => productCard(product, currentUrl)).join('\n')
    : '<p class="notice">没有找到符合条件的商品，请调整关键词或筛选条件。</p>';
  let pager = '';
  if (result.totalPages > 1) {
    const prev = result.page > 1 ? `<a href="${escapeHtml(buildProductsUrl(query, { page: result.page - 1 }))}">上一页</a>` : '';
    const next = result.page < result.totalPages ? `<a href="${escapeHtml(buildProductsUrl(query, { page: result.page + 1 }))}">下一页</a>` : '';
    pager = `<p class="muted">第 ${result.page} / ${result.totalPages} 页 ${prev} ${next}</p>`;
  }
  const body = `
<h1>商品列表</h1>
<section class="card">
  <form method="get" action="/products" class="search-form" role="search">
    <label>关键词 <input type="search" name="keyword" value="${escapeHtml(filters.keyword ?? '')}" placeholder="搜索标题或描述"></label>
    <label>分类 <select name="category">${categoryOptions}</select></label>
    <label>院系 <input type="text" name="department" value="${escapeHtml(filters.department ?? '')}" maxlength="60"></label>
    <label>校区 <input type="text" name="campus" value="${escapeHtml(filters.campus ?? '')}" maxlength="60"></label>
    <label>最低价(元) <input type="text" name="minPrice" value="${escapeHtml(first(query.minPrice) ?? '')}" inputmode="decimal"></label>
    <label>最高价(元) <input type="text" name="maxPrice" value="${escapeHtml(first(query.maxPrice) ?? '')}" inputmode="decimal"></label>
    <label>排序 <select name="sort">${sortOptions}</select></label>
    <button type="submit">搜索</button>
  </form>
</section>
<p>共 <strong>${escapeHtml(result.total)}</strong> 件商品</p>
<section class="grid">
${cards}
</section>
${pager}`;
  return renderLayout({ title: '商品列表', user, body });
}

export function renderProductDetailPage({ user, product, nextUrl }) {
  const images = (product.images ?? []).map((image) => (
    `<img src="${escapeHtml(image.url)}" alt="${escapeHtml(product.title)}" style="max-width:100%;border-radius:8px;margin:.25rem 0">`
  )).join('');
  const sellerLine = product.seller
    ? `<p class="muted">卖家：${escapeHtml(product.seller.name)}（信用分 ${escapeHtml(product.seller.creditScore)}）</p>`
    : '';
  const body = `
<p><a href="/products">← 返回商品列表</a></p>
<article class="card">
  <h1>${escapeHtml(product.title)}</h1>
  ${images}
  <p class="price">¥${escapeHtml(product.priceYuan)}</p>
  <p>成色：${escapeHtml(product.conditionLabel)} · 分类：${escapeHtml(product.categoryLabel)}</p>
  <p>校区：${escapeHtml(product.campus)}${product.department ? ` · 院系：${escapeHtml(product.department)}` : ''}</p>
  <p>库存：${escapeHtml(product.stock)}</p>
  ${sellerLine}
  <p>${escapeHtml(product.description)}</p>
  <form method="post" action="/cart/items" class="inline">
    <input type="hidden" name="productId" value="${escapeHtml(product.id)}">
    <input type="hidden" name="next" value="${escapeHtml(nextUrl)}">
    <label>数量 <input type="number" name="quantity" value="1" min="1" max="${Math.max(1, Math.min(99, product.stock))}"></label>
    <button type="submit"${product.stock > 0 ? '' : ' disabled'}>${product.stock > 0 ? '加入购物车' : '暂时缺货'}</button>
  </form>
</article>`;
  return renderLayout({ title: product.title, user, body });
}

export function renderCartPage({ user, cart, notice, error }) {
  const noticeBlock = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
  let body;
  if (!cart.items.length) {
    body = `
<h1>购物车</h1>
${noticeBlock}
<section class="card">
  <p>购物车还是空的。</p>
  <p><a href="/products">去挑选商品</a></p>
</section>`;
    return renderLayout({ title: '购物车', user, body, notice });
  }
  const rows = cart.items.map((item) => `<tr>
  <td><a href="/products/${escapeHtml(item.productId)}">${escapeHtml(item.title)}</a>${item.available ? '' : '<div class="muted">库存不足或已下架</div>'}</td>
  <td>¥${escapeHtml(item.priceYuan)}</td>
  <td>
    <form method="post" action="/cart/items/${escapeHtml(item.productId)}/quantity" class="inline">
      <input type="number" name="quantity" value="${escapeHtml(item.quantity)}" min="1" max="99" aria-label="数量">
      <button type="submit" class="secondary">更新数量</button>
    </form>
  </td>
  <td>¥${escapeHtml(item.subtotalYuan)}</td>
  <td>
    <form method="post" action="/cart/items/${escapeHtml(item.productId)}/remove" class="inline">
      <button type="submit" class="danger">删除</button>
    </form>
  </td>
</tr>`).join('\n');
  body = `
<h1>购物车</h1>
${noticeBlock}
<section class="card">
  <div class="table-wrap">
    <table>
      <thead><tr><th>商品</th><th>单价</th><th>数量</th><th>小计</th><th>操作</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <p class="price">合计：¥${escapeHtml(cart.totalYuan)}</p>
  <form method="post" action="/orders/checkout">
    <label>自提校区 <input type="text" name="pickupCampus" value="主校区" maxlength="60" required></label>
    <label>自提备注 <input type="text" name="pickupNote" maxlength="200" placeholder="例如：工作日中午"></label>
    <button type="submit">提交订单</button>
  </form>
</section>`;
  return renderLayout({ title: '购物车', user, body, notice });
}

function actionForm(order, action, label, { withReason = false, style = '' } = {}) {
  const cls = style ? ` class="${style}"` : '';
  return `<form method="post" action="/orders/${escapeHtml(order.id)}/action" class="inline">
    <input type="hidden" name="action" value="${escapeHtml(action)}">
    ${withReason ? '<input type="text" name="reason" maxlength="300" placeholder="原因（可选）">' : ''}
    <button type="submit"${cls}>${escapeHtml(label)}</button>
  </form>`;
}

function orderActions(order, user) {
  const isBuyer = Number(order.buyerId) === Number(user.id);
  const isSeller = Number(order.sellerId) === Number(user.id);
  const isAdmin = user.role === 'admin';
  const forms = [];
  if (isBuyer && order.status === 'pending_payment') {
    forms.push(`<form method="post" action="/orders/${escapeHtml(order.id)}/sandbox-pay" class="inline"><button type="submit">模拟支付</button></form>`);
    forms.push(actionForm(order, 'cancel', '取消订单', { withReason: true, style: 'danger' }));
  }
  if (isSeller && order.status === 'paid') forms.push(actionForm(order, 'prepare', '确认备货待自提'));
  if (isBuyer && order.status === 'awaiting_delivery') forms.push(actionForm(order, 'complete', '确认完成自提'));
  if (isBuyer && ['paid', 'awaiting_delivery', 'completed'].includes(order.status)) {
    forms.push(actionForm(order, 'open_after_sale', '申请售后', { withReason: true, style: 'secondary' }));
  }
  if (isAdmin && order.status === 'after_sale') forms.push(actionForm(order, 'resolve_after_sale', '处理售后'));
  if ((isBuyer || isAdmin) && ['paid', 'awaiting_delivery', 'completed', 'after_sale'].includes(order.status)) {
    forms.push(`<form method="post" action="/orders/${escapeHtml(order.id)}/refund" class="inline"><input type="text" name="reason" maxlength="300" placeholder="退款原因"><button type="submit" class="secondary">申请退款</button></form>`);
  }
  return forms.join('\n') || '<span class="muted">当前无可执行操作</span>';
}

export function renderOrdersPage({ user, orders, notice, error }) {
  const noticeBlock = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
  const list = orders.length
    ? orders.map((order) => {
      const items = order.items.map((item) => (
        `<li>${escapeHtml(item.title)} × ${escapeHtml(item.quantity)}（¥${escapeHtml(item.subtotalYuan)}）</li>`
      )).join('');
      return `<article class="card">
  <h2>订单 ${escapeHtml(order.orderNo)} <span class="muted">[${escapeHtml(order.statusLabel)}]</span></h2>
  <p class="price">合计 ¥${escapeHtml(order.totalAmountYuan)}</p>
  <p class="muted">自提校区：${escapeHtml(order.pickupCampus)} · 下单时间：${escapeHtml(order.createdAt)}</p>
  <ul>${items}</ul>
  <div>${orderActions(order, user)}</div>
</article>`;
    }).join('\n')
    : '<section class="card"><p>还没有订单。</p><p><a href="/products">去挑选商品</a></p></section>';
  const body = `<h1>我的订单</h1>\n${noticeBlock}\n${list}`;
  return renderLayout({ title: '我的订单', user, body, notice });
}
