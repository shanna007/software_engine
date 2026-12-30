/** 运营后台页面（FR-11 / FR-12 / FR-15）：日维度看板、CSV 导出、商品审核/下架与最近审计。 */
import { PRODUCT_STATUS_LABELS, escapeHtml, formatYuan } from '../../shared/index.mjs';
import { layout } from './layout.mjs';

function reviewForm(product, action, label, needReason) {
  const id = encodeURIComponent(product.id);
  return `<form class="inline" method="post" action="/admin/products/${id}/${action}">
  ${needReason ? '<input type="text" name="reason" required placeholder="操作原因">' : '<input type="hidden" name="reason" value="审核通过">'}
  <button type="submit"${action === 'delist' || action === 'reject' ? ' class="danger"' : ''}>${label}</button>
</form>`;
}

function productLine(product, actions) {
  return `<li>${escapeHtml(product.title)}（卖家 ${escapeHtml(product.seller?.name ?? '')}，${escapeHtml(formatYuan(product.priceCents))}，库存 ${Number(product.stock)}）${actions}</li>`;
}

export function renderAdminPage({ user, dashboard, pendingProducts = [], onSaleProducts = [], auditLogs = [], error = null, message = null } = {}) {
  const { from, to } = dashboard.range;
  const dayRows = dashboard.days.map((d) => `<tr><td>${escapeHtml(d.date)}</td><td>${Number(d.orderCount)}</td><td>${Number(d.activeUsers)}</td><td>${Number(d.gmvCents)}</td><td>${escapeHtml(formatYuan(d.gmvCents))}</td><td>${Number(d.resolvedComplaints)}</td><td>${d.avgComplaintHandlingMs === null ? '-' : Number(d.avgComplaintHandlingMs)}</td></tr>`).join('');
  const t = dashboard.totals;
  const pending = pendingProducts.length > 0
    ? `<ul>${pendingProducts.map((p) => productLine(p, `${reviewForm(p, 'approve', '通过', false)} ${reviewForm(p, 'reject', '驳回', true)}`)).join('')}</ul>`
    : '<p class="muted">没有待审核商品。</p>';
  const onSale = onSaleProducts.length > 0
    ? `<ul>${onSaleProducts.map((p) => productLine(p, reviewForm(p, 'delist', '下架', true))).join('')}</ul>`
    : '<p class="muted">没有在售商品。</p>';
  const audits = auditLogs.length > 0
    ? `<div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th><th>订单号</th><th>原因</th></tr></thead><tbody>${auditLogs.map((log) => `<tr><td>${escapeHtml(log.createdAt)}</td><td>${escapeHtml(log.actorId ?? '-')}</td><td>${escapeHtml(log.action)}</td><td>${escapeHtml(`${log.objectType}:${log.objectId ?? ''}`)}</td><td>${escapeHtml(log.orderNo ?? '-')}</td><td>${escapeHtml(log.reason ?? '-')}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">暂无审计记录。</p>';
  const body = `<h1>运营后台</h1>
<div class="card">
  <h2>日维度经营看板</h2>
  <form method="get" action="/admin">
    <label>开始日期 <input type="date" name="from" value="${escapeHtml(from)}"></label>
    <label>结束日期 <input type="date" name="to" value="${escapeHtml(to)}"></label>
    <button type="submit">查看</button>
    <a href="/api/admin/reports/daily.csv?from=${encodeURIComponent(from)}&amp;to=${encodeURIComponent(to)}">导出日报 CSV</a>
  </form>
  <p class="muted">区间 ${escapeHtml(from)} ~ ${escapeHtml(to)}：成交 ${Number(t.orderCount)} 单，GMV ${escapeHtml(formatYuan(t.gmvCents))}，活跃用户峰值 ${Number(t.peakActiveUsers)}，已处理投诉 ${Number(t.resolvedComplaints)} 件${t.avgComplaintHandlingMs === null ? '' : `，平均处理时长 ${Number(t.avgComplaintHandlingMs)} ms`}</p>
  <div class="table-wrap"><table><thead><tr><th>日期</th><th>成交量</th><th>活跃用户</th><th>GMV(分)</th><th>GMV(元)</th><th>已处理投诉</th><th>平均处理时长(ms)</th></tr></thead><tbody>${dayRows}</tbody></table></div>
</div>
<div class="card"><h2>待审核商品（${pendingProducts.length}）</h2>${pending}</div>
<div class="card"><h2>在售商品（${onSaleProducts.length}）</h2>${onSale}</div>
<div class="card"><h2>最近审计日志</h2>${audits}</div>`;
  return layout({ title: '运营后台', user, error, message, body });
}

export { PRODUCT_STATUS_LABELS };
