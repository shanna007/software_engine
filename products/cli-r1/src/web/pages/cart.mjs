/** 购物车页面（FR-04 / FR-15）：明细、改数量/删除表单与提交订单按钮。 */
import { escapeHtml, formatYuan } from '../../shared/index.mjs';
import { layout } from './layout.mjs';

function cartItemRow(item) {
  const id = encodeURIComponent(item.productId);
  const stockText = item.available ? `库存 ${Number(item.stock)}` : `当前不可购买（库存 ${Number(item.stock)}）`;
  const image = item.imageUrl ? `<img class="thumb" src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.title)}">` : '';
  return `<div class="card">
  <div class="item-head"><h3><a href="/products/${id}">${escapeHtml(item.title)}</a></h3>${image}</div>
  <p class="price">${escapeHtml(formatYuan(item.priceCents))} × ${Number(item.quantity)} = ${escapeHtml(formatYuan(item.subtotalCents))}</p>
  <p class="muted">卖家：${escapeHtml(item.sellerName)} · 自提校区：${escapeHtml(item.campus)} · ${stockText}</p>
  <form class="inline" method="post" action="/cart/items/${id}/update">
    <label>数量 <input type="number" name="quantity" value="${Number(item.quantity)}" min="1" max="999" inputmode="numeric"></label>
    <button type="submit">更新数量</button>
  </form>
  <form class="inline" method="post" action="/cart/items/${id}/remove">
    <button type="submit" class="danger">移除</button>
  </form>
</div>`;
}

export function renderCartPage({ cart, user, error = null, message = null } = {}) {
  const items = cart.items ?? [];
  const listHtml = items.length > 0
    ? items.map(cartItemRow).join('\n')
    : '<div class="card"><p>购物车为空，去 <a href="/products">商品列表</a> 逛逛吧。</p></div>';
  const submit = items.length > 0
    ? `<div class="card">
  <p><strong>合计：${escapeHtml(formatYuan(cart.totalCents))}（共 ${Number(cart.count)} 件）</strong></p>
  <p class="muted">下单时按 SQLite 当前价格计价并在事务内预占库存，库存不足会整单拒绝。</p>
  <form method="post" action="/orders">
    <button type="submit">提交订单</button>
  </form>
  <form class="inline" method="post" action="/cart/clear">
    <button type="submit" class="secondary">清空购物车</button>
  </form>
</div>`
    : '';
  const body = `<h1>购物车</h1>
${listHtml}
${submit}
<p><a href="/products">← 继续选购</a></p>`;
  return layout({ title: '购物车', user, error, message, body });
}
