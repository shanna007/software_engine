/** 个人中心与登录页面（FR-01 / FR-02 / FR-15）：浏览器登录表单（studentId/name）、发布商品、我的商品与投诉。 */
import {
  COMPLAINT_STATUS_LABELS, PRODUCT_STATUS_LABELS, escapeHtml, formatYuan,
} from '../../shared/index.mjs';
import { layout } from './layout.mjs';

/** 未登录时的登录页面：`POST /auth/login`，必填 studentId、name（校园统一身份认证沙箱，不新建密码体系）。 */
export function renderLoginPage({ next = '/profile', error = null, message = null, values = {} } = {}) {
  const target = typeof next === 'string' && next.startsWith('/') && next !== '/profile' ? next : null;
  const hint = target
    ? `<p class="hint" role="status">请先登录再继续操作；登录成功后将自动返回你刚才访问的页面（<code>${escapeHtml(target)}</code>）。</p>`
    : '<p class="hint">登录后可在个人中心发布商品、查看订单与投诉处理进度。</p>';
  const body = `<div class="card">
  <h1>个人中心 · 校园统一身份认证登录</h1>
  ${hint}
  <p class="muted">使用学号 + 姓名登录（首次登录自动注册，不设独立密码）；学号与手机号加密存储。</p>
  <form method="post" action="/auth/login">
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <p><label>学号 <input type="text" name="studentId" required value="${escapeHtml(values.studentId ?? '')}" autocomplete="username" inputmode="numeric" autocapitalize="off" spellcheck="false"></label></p>
    <p><label>姓名 <input type="text" name="name" required value="${escapeHtml(values.name ?? '')}" autocomplete="name"></label></p>
    <p><label>手机号（可选） <input type="tel" name="phone" value="" autocomplete="tel"></label></p>
    <button type="submit">登录</button>
  </form>
  <p class="muted">登录遇到问题？请确认学号与姓名与校园统一身份认证一致。你也可以先 <a href="/products">浏览商品</a>。</p>
</div>`;
  return layout({ title: '登录', error, message, body });
}

function publishForm() {
  return `<div class="card">
  <h2>发布商品</h2>
  <form method="post" action="/products" enctype="multipart/form-data">
    <p><label>标题 <input type="text" name="title" required maxlength="80"></label></p>
    <p><label>描述 <textarea name="description" required rows="3" cols="50"></textarea></label></p>
    <p><label>成色 <select name="condition">
      <option value="brand_new">全新</option><option value="like_new">几乎全新</option>
      <option value="good" selected>轻微使用痕迹</option><option value="fair">明显使用痕迹</option>
    </select></label>
    <label>价格（元） <input type="text" name="price" required placeholder="19.90"></label>
    <label>校区 <input type="text" name="campus" required placeholder="东校区"></label></p>
    <p><label>分类 <input type="text" name="category" placeholder="教材"></label>
    <label>院系 <input type="text" name="department" placeholder="计算机"></label>
    <label>库存 <input type="number" name="stock" value="1" min="1" max="9999"></label></p>
    <p><label>图片（最多 9 张，JPEG/PNG/WebP，单张 ≤ 5 MB，自动压缩） <input type="file" name="images" multiple accept="image/jpeg,image/png,image/webp"></label></p>
    <button type="submit">发布商品（提交审核）</button>
  </form>
</div>`;
}

export function renderProfilePage({ user, products = [], complaints = [], error = null, message = null } = {}) {
  const productRows = products.length > 0
    ? `<ul>${products.map((p) => `<li><a href="/products/${encodeURIComponent(p.id)}">${escapeHtml(p.title)}</a> · ${escapeHtml(formatYuan(p.priceCents))} · 库存 ${Number(p.stock)} · 状态：${escapeHtml(PRODUCT_STATUS_LABELS[p.status] ?? p.status)}${p.reviewReason ? ` · 审核原因：${escapeHtml(p.reviewReason)}` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">尚未发布商品。</p>';
  const complaintRows = complaints.length > 0
    ? `<ul>${complaints.map((c) => `<li>${escapeHtml(c.reason)} · 状态：${escapeHtml(COMPLAINT_STATUS_LABELS[c.status] ?? c.status)} · 处理时限：${escapeHtml(c.slaDueAt)}${c.resolution ? ` · 处理结果：${escapeHtml(c.resolution)}` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">暂无投诉记录。</p>';
  const body = `<div class="card">
  <h1>个人中心</h1>
  <p>姓名：${escapeHtml(user.name)} · 角色：${user.role === 'admin' ? '运营管理员' : '学生'}</p>
  <p class="muted">学号：${escapeHtml(user.studentIdMasked)} · 手机号：${escapeHtml(user.phoneMasked ?? '未绑定')} · 信用分：${escapeHtml(user.creditScore ?? '')}</p>
  <form method="post" action="/auth/logout"><button type="submit" class="secondary">退出登录</button></form>
  <p class="muted"><a href="/products">浏览商品</a> · <a href="/cart">我的购物车</a> · <a href="/orders">我的订单</a></p>
</div>
${publishForm()}
<div class="card"><h2>我的商品</h2>${productRows}</div>
<div class="card"><h2>我的投诉</h2>${complaintRows}</div>`;
  return layout({ title: '个人中心', user, error, message, body });
}
