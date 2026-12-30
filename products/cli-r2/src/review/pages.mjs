/**
 * Server-rendered HTML for FR-09/FR-10 (mobile-friendly, zero JS):
 *  - /complaints        complaint form + the caller's own tickets
 *  - /complaints/admin  operations SLA queue with resolve/reject/close forms
 *  - /orders/:id/reviews  both sides' reviews + the caller's review form
 * Every dynamic value is escaped with escapeHtml before interpolation.
 */
import { escapeHtml, renderLayout } from '../web/pages.mjs';
import { COMPLAINT_STATUS_LABELS, REVIEW_REASON_LABELS } from './policy.mjs';

export const PAGE_NOTICES = Object.freeze({
  created: '投诉工单已创建，超过 24 小时处理时限将自动升级至运营管理员',
  resolved: '投诉工单已处理',
  review_created: '评价已提交，被评人信用分已按评分规则更新',
});

export function noticeText(code) {
  if (!code) return undefined;
  return PAGE_NOTICES[code] ?? code;
}

const ACTIVE_STATUSES = ['open', 'processing', 'escalated'];
const TARGET_LABELS = { product: '商品', seller: '卖家' };
const ROLE_LABELS = { buyer: '买家评价卖家', seller: '卖家评价买家' };

function errorBlock(error) {
  return error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
}

function statusBadge(status) {
  return `${escapeHtml(COMPLAINT_STATUS_LABELS[status] ?? status)}（${escapeHtml(status)}）`;
}

function renderComplaintCard(complaint) {
  const extra = [];
  if (complaint.escalatedAt) extra.push(`<p class="muted">升级时间：${escapeHtml(complaint.escalatedAt)}（超时自动升级至运营管理员）</p>`);
  if (complaint.resolution) extra.push(`<p>处理结果：${escapeHtml(complaint.resolution)}</p>`);
  return `<article class="card">
  <h2>${escapeHtml(complaint.complaintNo)} · ${statusBadge(complaint.status)}</h2>
  <p><strong>${escapeHtml(complaint.subject)}</strong>（对象：${escapeHtml(TARGET_LABELS[complaint.targetType] ?? complaint.targetType)}）</p>
  <p>${escapeHtml(complaint.description)}</p>
  <p class="muted">处理时限：${escapeHtml(complaint.dueAt)} · 创建时间：${escapeHtml(complaint.createdAt)}</p>
  ${extra.join('\n  ')}
</article>`;
}

export function renderComplaintsPage({ user, complaints, notice, error, form = {} }) {
  const list = complaints.length
    ? complaints.map(renderComplaintCard).join('\n')
    : '<section class="card"><p>还没有投诉工单。</p></section>';
  const target = form.targetType || 'product';
  const body = `<h1>投诉工单</h1>
${errorBlock(error)}
<section class="card">
  <h2>发起投诉</h2>
  <p class="muted">可对商品或卖家发起投诉；工单超过 24 小时未处理会自动升级至运营管理员。</p>
  <form method="post" action="/complaints">
    <label>投诉对象
      <select name="targetType">
        <option value="product"${target === 'product' ? ' selected' : ''}>商品</option>
        <option value="seller"${target === 'seller' ? ' selected' : ''}>卖家</option>
      </select>
    </label>
    <label>商品编号（投诉商品时填写）<input type="text" name="productId" inputmode="numeric" value="${escapeHtml(form.productId ?? '')}"></label>
    <label>卖家用户编号（投诉卖家时填写）<input type="text" name="sellerId" inputmode="numeric" value="${escapeHtml(form.sellerId ?? '')}"></label>
    <label>主题 <input type="text" name="subject" required maxlength="120" value="${escapeHtml(form.subject ?? '')}"></label>
    <label>详细描述 <textarea name="description" required maxlength="2000" rows="4">${escapeHtml(form.description ?? '')}</textarea></label>
    <button type="submit">发起投诉</button>
  </form>
</section>
<section class="card"><h2>我的投诉工单</h2>${user?.role === 'admin' ? '<p><a href="/complaints/admin">进入运营投诉队列</a></p>' : ''}</section>
${list}`;
  return renderLayout({ title: '投诉工单', user, body, notice: noticeText(notice) });
}

function renderResolveForm(complaint) {
  if (!ACTIVE_STATUSES.includes(complaint.status)) return '<span class="muted">工单已结束</span>';
  return `<form method="post" action="/complaints/admin/${escapeHtml(complaint.id)}/resolve">
    <label>处理动作
      <select name="action">
        <option value="resolve">resolve · 已解决</option>
        <option value="reject">reject · 驳回</option>
        <option value="close">close · 关闭</option>
      </select>
    </label>
    <label>处理说明 <input type="text" name="resolution" maxlength="500" placeholder="向双方说明处理结果"></label>
    <button type="submit">处理工单</button>
  </form>`;
}

export function renderAdminComplaintsPage({ user, complaints, stats, notice, error }) {
  const summary = `<section class="card"><h2>工单概览</h2>
  <p>总计 ${escapeHtml(stats.total)} · 待处理 ${escapeHtml(stats.open)} · 处理中 ${escapeHtml(stats.processing)} · 已升级 ${escapeHtml(stats.escalated)} · 已解决 ${escapeHtml(stats.resolved)} · 超时未升级 ${escapeHtml(stats.overdueOpen)}</p></section>`;
  const list = complaints.length
    ? complaints.map((complaint) => `<article class="card">
  <h2>${escapeHtml(complaint.complaintNo)} · ${statusBadge(complaint.status)}</h2>
  <p><strong>${escapeHtml(complaint.subject)}</strong>（对象：${escapeHtml(TARGET_LABELS[complaint.targetType] ?? complaint.targetType)} · 投诉人 #${escapeHtml(complaint.complainantId)}）</p>
  <p>${escapeHtml(complaint.description)}</p>
  <p class="muted">商品 #${escapeHtml(complaint.productId ?? '-')} · 卖家 #${escapeHtml(complaint.sellerId ?? '-')} · 处理时限 ${escapeHtml(complaint.dueAt)}${complaint.escalatedAt ? ` · 升级于 ${escapeHtml(complaint.escalatedAt)}` : ''}</p>
  ${complaint.resolution ? `<p>处理结果：${escapeHtml(complaint.resolution)}</p>` : ''}
  ${renderResolveForm(complaint)}
</article>`).join('\n')
    : '<section class="card"><p>暂无投诉工单。</p></section>';
  const body = `<h1>运营投诉队列</h1>
${errorBlock(error)}
${summary}
${list}`;
  return renderLayout({ title: '运营投诉队列', user, body, notice: noticeText(notice) });
}

function renderReviewItem(review) {
  const delta = Number(review.creditDelta) > 0 ? `+${review.creditDelta}` : String(review.creditDelta);
  return `<article class="card">
  <h2>${escapeHtml(ROLE_LABELS[review.reviewerRole] ?? review.reviewerRole)} · ${escapeHtml(review.rating)} 星</h2>
  <p>${review.comment ? escapeHtml(review.comment) : '<span class="muted">未填写文字评价</span>'}</p>
  <p class="muted">信用分变化：${escapeHtml(delta)} · 评价时间：${escapeHtml(review.createdAt)}</p>
</article>`;
}

export function renderOrderReviewsPage({ user, overview, notice, error, form = {} }) {
  const { items, eligibility } = overview;
  const list = items.length
    ? items.map(renderReviewItem).join('\n')
    : '<section class="card"><p>双方尚未评价。</p></section>';
  let actionBlock;
  if (eligibility.canReview) {
    const rating = String(form.rating ?? '5');
    const options = [5, 4, 3, 2, 1].map((value) => `<option value="${value}"${rating === String(value) ? ' selected' : ''}>${value} 星</option>`).join('');
    actionBlock = `<section class="card">
  <h2>提交评价</h2>
  <p class="muted">同一订单每人只能评价一次；评分将直接影响对方信用分（5 星 +2、4 星 +1、3 星 0、2 星 -1、1 星 -2）。</p>
  <form method="post" action="/orders/${escapeHtml(overview.orderId)}/reviews">
    <label>评分 <select name="rating">${options}</select></label>
    <label>评价内容 <textarea name="comment" maxlength="500" rows="3" placeholder="描述本次交易的体验">${escapeHtml(form.comment ?? '')}</textarea></label>
    <button type="submit">提交评价</button>
  </form>
</section>`;
  } else if (eligibility.reason === 'already_reviewed') {
    actionBlock = '<section class="card"><p class="notice" role="status">你已评价过该订单，同一订单每人只能评价一次。</p></section>';
  } else {
    actionBlock = `<section class="card"><p class="muted">${escapeHtml(REVIEW_REASON_LABELS[eligibility.reason] ?? '当前不可评价')}</p></section>`;
  }
  const body = `<h1>订单评价 · ${escapeHtml(overview.orderNo)}</h1>
${errorBlock(error)}
<p class="muted">订单状态：${escapeHtml(overview.orderStatus)} · <a href="/orders">返回我的订单</a></p>
${actionBlock}
${list}`;
  return renderLayout({ title: '订单评价', user, body, notice: noticeText(notice) });
}
