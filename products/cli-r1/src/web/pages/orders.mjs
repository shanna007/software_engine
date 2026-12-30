/** 订单页面（FR-05 / FR-08 / FR-09 / FR-15）：按买家/卖家分组显示订单、状态、操作表单、消息与评价。 */
import { escapeHtml, formatYuan } from '../../shared/index.mjs';
import { layout } from './layout.mjs';

function actionForm(order, action, label, { danger = false, reason = false } = {}) {
  return `<form class="inline" method="post" action="/orders/${encodeURIComponent(order.id)}/actions">
  <input type="hidden" name="action" value="${action}">
  ${reason ? '<input type="text" name="reason" placeholder="原因（可选）">' : ''}
  <button type="submit"${danger ? ' class="danger"' : ''}>${label}</button>
</form>`;
}

function orderActions(order, role) {
  const forms = [];
  const id = encodeURIComponent(order.id);
  if (role === 'buyer' && order.status === 'pending_payment') {
    forms.push(`<form class="inline" method="post" action="/orders/${id}/pay"><button type="submit">去支付（沙箱）</button></form>`);
    forms.push(actionForm(order, 'cancel', '取消订单', { danger: true, reason: true }));
  }
  if (role === 'seller' && order.status === 'paid') forms.push(actionForm(order, 'start_delivery', '确认备货（待自提）'));
  if (role === 'buyer' && order.status === 'pending_delivery') forms.push(actionForm(order, 'confirm_receipt', '确认自提完成'));
  if (role === 'buyer' && ['paid', 'pending_delivery', 'completed'].includes(order.status)) {
    forms.push(actionForm(order, 'open_after_sale', '发起售后', { reason: true }));
  }
  if (role === 'seller' && order.status === 'after_sale') forms.push(actionForm(order, 'close_after_sale', '关闭售后'));
  if (role === 'buyer' && ['paid', 'pending_delivery', 'completed', 'after_sale'].includes(order.status)) {
    forms.push(`<form class="inline" method="post" action="/orders/${id}/refunds">
  <input type="text" name="reason" placeholder="退款原因（可选）">
  <label class="checkbox"><input type="checkbox" name="simulateFailure" value="true"> 模拟沙箱退款失败</label>
  <button type="submit" class="secondary">申请退款</button>
</form>`);
  }
  return forms.join('\n');
}

function messagesBlock(order, messages) {
  const id = encodeURIComponent(order.id);
  const list = messages.length > 0
    ? `<ul>${messages.map((m) => `<li><span class="muted">[${m.senderRole === 'buyer' ? '买家' : '卖家'} ${escapeHtml(m.createdAt)}]</span> ${escapeHtml(m.body)}</li>`).join('')}</ul>`
    : '<p class="muted">暂无订单消息。</p>';
  return `<div><h4>站内消息会商</h4>${list}
  <form method="post" action="/orders/${id}/messages">
    <label>消息 <input type="text" name="body" maxlength="1000" required placeholder="协商自提时间/地点"></label>
    <button type="submit" class="secondary">发送消息</button>
  </form></div>`;
}

function reviewsBlock(order, reviews) {
  const id = encodeURIComponent(order.id);
  const list = reviews.length > 0
    ? `<ul>${reviews.map((r) => `<li>${'★'.repeat(Number(r.rating))}${'☆'.repeat(5 - Number(r.rating))} ${escapeHtml(r.comment ?? '')} <span class="muted">（${r.reviewerRole === 'buyer' ? '买家评价' : '卖家评价'}，信用分变化 ${Number(r.creditDelta)}）</span></li>`).join('')}</ul>`
    : '<p class="muted">暂无评价。</p>';
  const form = order.status === 'completed'
    ? `<form method="post" action="/orders/${id}/reviews">
    <label>评分 <select name="rating"><option value="5">5 星</option><option value="4">4 星</option><option value="3">3 星</option><option value="2">2 星</option><option value="1">1 星</option></select></label>
    <label>评论 <input type="text" name="comment" maxlength="500"></label>
    <button type="submit" class="secondary">提交评价</button>
  </form>`
    : '<p class="muted">订单完成后可评价。</p>';
  return `<div><h4>评价</h4>${list}${form}</div>`;
}

function orderCard(order, role, context) {
  const items = order.items.map((item) => {
    const label = item.productId
      ? `<a href="/products/${encodeURIComponent(item.productId)}">${escapeHtml(item.title)}</a>`
      : escapeHtml(item.title);
    return `<li>${label} × ${Number(item.quantity)}（${escapeHtml(formatYuan(item.unitPriceCents))} / 件，小计 ${escapeHtml(formatYuan(item.subtotalCents))}）</li>`;
  }).join('');
  const messages = context.messagesByOrder.get(order.id) ?? [];
  const reviews = context.reviewsByOrder.get(order.id) ?? [];
  return `<article class="card order" data-order-id="${escapeHtml(order.id)}">
  <h3>订单 ${escapeHtml(order.orderNo)} <span class="status">[${escapeHtml(order.statusLabel)}]</span></h3>
  <p>金额 <span class="price">${escapeHtml(formatYuan(order.totalCents))}</span> · 共 ${Number(order.itemCount)} 件 · 自提校区：${escapeHtml(order.pickupCampus ?? '-')}</p>
  <ul>${items}</ul>
  <div class="actions">${orderActions(order, role)}</div>
  ${messagesBlock(order, messages)}
  ${reviewsBlock(order, reviews)}
</article>`;
}

export function renderOrdersPage({ buyerOrders = [], sellerOrders = [], user, messagesByOrder = new Map(), reviewsByOrder = new Map(), error = null, message = null } = {}) {
  const context = { messagesByOrder, reviewsByOrder };
  const buyerHtml = buyerOrders.length > 0
    ? buyerOrders.map((order) => orderCard(order, 'buyer', context)).join('\n')
    : '<div class="card"><p class="muted">还没有作为买家的订单。</p></div>';
  const sellerHtml = sellerOrders.length > 0
    ? sellerOrders.map((order) => orderCard(order, 'seller', context)).join('\n')
    : '<div class="card"><p class="muted">还没有作为卖家的订单。</p></div>';
  const body = `<h1>我的订单</h1><h2>我买到的（买家）</h2>${buyerHtml}<h2>我卖出的（卖家）</h2>${sellerHtml}`;
  return layout({ title: '我的订单', user, error, message, body });
}
