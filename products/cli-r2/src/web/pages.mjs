/**
 * Server-rendered HTML pages (FR-15). Every dynamic value passes through
 * escapeHtml; pages contain real links, forms and buttons usable without JS.
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

const STYLE = `
:root{color-scheme:light;--bd:#d9dee7;--muted:#5b6474;--brand:#155eef;--bg:#f6f8fb}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:var(--bg);color:#18202c;line-height:1.55;overflow-wrap:anywhere}
img{max-width:100%;height:auto}
header{background:#fff;border-bottom:1px solid var(--bd);padding:.65rem 1rem;display:flex;flex-wrap:wrap;gap:.5rem .75rem;align-items:center;justify-content:space-between}
.nav{display:flex;flex-wrap:wrap;gap:.25rem .9rem}.nav a{color:#18202c;text-decoration:none;font-weight:600;display:inline-block;padding:.4rem 0}.nav a:hover{color:var(--brand)}
main{max-width:1040px;margin:0 auto;padding:1rem}
.card{background:#fff;border:1px solid var(--bd);border-radius:10px;padding:1rem;margin-bottom:1rem}
.card h2{font-size:1.15rem;line-height:1.35}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:1rem}
label{display:block;margin:.4rem 0;font-size:.92rem}
input,select,textarea{font:inherit;padding:.5rem .55rem;border:1px solid var(--bd);border-radius:6px;max-width:100%;min-height:2.5rem;background:#fff;color:inherit}
button,.btn{font:inherit;cursor:pointer;background:var(--brand);color:#fff;border:0;border-radius:6px;padding:.55rem .9rem;min-height:2.5rem}
button.secondary{background:#475467}button.danger{background:#b42318}button:disabled{opacity:.55;cursor:not-allowed}
a{color:var(--brand)}
form.inline{display:inline-flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.25rem .5rem .25rem 0}
.search-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5rem .75rem;align-items:end}
.search-form label{margin:0}.search-form input,.search-form select,.search-form button{width:100%}
.card-actions{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center}
.notice{background:#fff4e5;border:1px solid #fec84b;padding:.6rem .8rem;border-radius:8px}.error{background:#fee4e2;border:1px solid #fda29b;padding:.6rem .8rem;border-radius:8px}
.muted{color:var(--muted);font-size:.9rem}.price{font-weight:700;color:#b54708}.nav .who{color:var(--muted)}
.table-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.5rem .45rem;border-bottom:1px solid var(--bd);vertical-align:middle}
@media (max-width:640px){
header{flex-direction:column;align-items:flex-start;padding:.6rem .8rem}
.nav{width:100%;gap:.1rem .85rem}.nav a{padding:.55rem 0}
main{padding:.75rem}
.card{padding:.85rem;border-radius:8px}
.grid,.search-form{grid-template-columns:1fr}
input,select,textarea{font-size:16px;width:100%}
form.inline{display:flex;width:100%;margin-right:0}
form.inline input[type=text],form.inline input[type=number]{flex:1 1 6rem;min-width:0}
button,.btn{min-height:2.75rem;padding:.6rem 1rem}
th,td{padding:.45rem .4rem;font-size:.92rem;white-space:nowrap}
td:first-child{white-space:normal;min-width:8rem}
}
`;

export function renderLayout({ title, user, body, notice }) {
  const noticeText = notice === 'login_required' ? '请先登录后再继续操作' : notice;
  const who = user ? `已登录：${escapeHtml(user.name)}` : '未登录';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · 校园二手集市</title>
<style>${STYLE}</style>
</head>
<body>
<header>
  <nav class="nav" aria-label="主导航">
    <a href="/">首页</a>
    <a href="/products">商品</a>
    <a href="/cart">购物车</a>
    <a href="/orders">订单</a>
    <a href="/profile">个人中心</a>
  </nav>
  <span class="who">${who}</span>
</header>
<main>
${noticeText ? `<p class="notice" role="status">${escapeHtml(noticeText)}</p>` : ''}
${body}
</main>
</body>
</html>`;
}

export function renderHomePage({ user }) {
  const body = `
<h1>校园二手集市</h1>
<p>校内自提、绿色循环。所有商品、购物车与订单均实时来自 SQLite 持久化数据。</p>
<div class="grid">
  <section class="card"><h2><a href="/products">浏览商品</a></h2><p>按关键词、分类、院系、校区与价格区间筛选。</p></section>
  <section class="card"><h2><a href="/cart">购物车</a></h2><p>批量加入心仪商品，一次提交订单按卖家拆单。</p></section>
  <section class="card"><h2><a href="/orders">我的订单</a></h2><p>查看订单状态，支持模拟支付与取消。</p></section>
  <section class="card"><h2><a href="/profile">${user ? '个人中心' : '登录 / 个人中心'}</a></h2><p>${user ? '查看脱敏学号、角色与信用分。' : '使用学号与姓名通过校园统一身份认证登录。'}</p></section>
</div>`;
  return renderLayout({ title: '首页', user, body });
}

export function renderProfilePage({ user, next = '/profile', notice, error, form = {} }) {
  if (user) {
    const body = `
<h1>个人中心</h1>
<section class="card">
  <dl>
    <dt>姓名</dt><dd>${escapeHtml(user.name)}</dd>
    <dt>学号（脱敏）</dt><dd>${escapeHtml(user.student_id_masked)}</dd>
    <dt>角色</dt><dd>${escapeHtml(user.role === 'admin' ? '运营管理员' : '学生')}</dd>
    <dt>信用分</dt><dd>${escapeHtml(user.credit_score)}</dd>
  </dl>
  <form method="post" action="/auth/logout">
    <button type="submit">退出登录</button>
  </form>
</section>`;
    return renderLayout({ title: '个人中心', user, body, notice });
  }
  const errorBlock = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
  const body = `
<h1>登录</h1>
<section class="card">
  <p class="muted">使用校园统一身份认证（学号 + 姓名）登录，无需密码。</p>
  ${errorBlock}
  <form method="post" action="/auth/login">
    <label>学号 <input type="text" name="studentId" value="${escapeHtml(form.studentId ?? '')}" required autocomplete="username" maxlength="32"></label>
    <label>姓名 <input type="text" name="name" value="${escapeHtml(form.name ?? '')}" required autocomplete="name" maxlength="60"></label>
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <button type="submit">登录</button>
  </form>
</section>`;
  return renderLayout({ title: '登录', user: null, body, notice });
}

export function renderReservedPage({ title, user, message }) {
  const body = `<h1>${escapeHtml(title)}</h1><section class="card"><p>${escapeHtml(message)}</p></section>`;
  return renderLayout({ title, user, body });
}

export function renderNotFoundPage({ user, path }) {
  const body = `
<h1>404 · 页面不存在</h1>
<section class="card">
  <p>未找到路径：<code>${escapeHtml(path)}</code></p>
  <p><a href="/">返回首页</a> · <a href="/products">浏览商品</a></p>
</section>`;
  return renderLayout({ title: '页面不存在', user, body });
}

export function renderErrorPage({ title = '请求失败', message = '请求未能完成', requestId, user }) {
  const body = `
<h1>${escapeHtml(title)}</h1>
<section class="card">
  <p class="error" role="alert">${escapeHtml(message)}</p>
  ${requestId ? `<p class="muted">请求号：<code>${escapeHtml(requestId)}</code></p>` : ''}
  <p><a href="/">返回首页</a> · <a href="/products">浏览商品</a> · <a href="/profile">个人中心</a></p>
</section>`;
  return renderLayout({ title, user, body });
}
