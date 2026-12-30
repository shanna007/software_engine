/**
 * 浏览器页面公共布局（FR-15）：原生 HTML + 表单，无前端框架；所有动态内容经 escapeHtml 转义。
 */
import { escapeHtml } from '../../shared/http.mjs';

export const PAGE_CSS = `
*,*::before,*::after{box-sizing:border-box}
body{font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:0;color:#1f2933;background:#f6f8fa;line-height:1.5;overflow-wrap:anywhere;-webkit-text-size-adjust:100%}
a{color:#1f4e79}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:3px solid #f59f00;outline-offset:2px}
header{background:#1f4e79;color:#fff;padding:10px max(16px,env(safe-area-inset-right)) 10px max(16px,env(safe-area-inset-left));display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;position:sticky;top:0;z-index:10;box-shadow:0 1px 3px rgba(0,0,0,.18)}
header .brand{font-size:1.05em;white-space:nowrap}
header nav{display:flex;flex-wrap:wrap;gap:2px 12px;align-items:center;min-width:0}
header a{color:#fff;text-decoration:none;display:inline-flex;align-items:center;min-height:32px;padding:4px 2px}header a:hover{text-decoration:underline}
header .account{margin-left:auto;display:inline-flex;flex-wrap:wrap;gap:4px 10px;align-items:center;background:rgba(255,255,255,.14);padding:3px 10px;border-radius:999px;max-width:100%}
header .account a{min-height:28px}
main{max-width:1040px;margin:0 auto;padding:16px max(16px,env(safe-area-inset-right)) calc(28px + env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
.skip{position:absolute;left:-9999px;top:0;z-index:30;background:#fff;color:#1f4e79;padding:8px 12px;border-radius:0 0 6px 0}.skip:focus{left:0}
.card{background:#fff;border:1px solid #d9e2ec;border-radius:8px;padding:12px 14px;margin-bottom:12px}
.muted{color:#627d98;font-size:0.9em}.error{background:#ffe3e3;border:1px solid #ffa8a8;color:#a61b1b;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.notice{background:#e3f9e5;border:1px solid #8ce99a;color:#1b6b2c;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.hint{background:#e7f5ff;border:1px solid #a5d8ff;color:#1864ab;padding:8px 12px;border-radius:6px;margin:10px 0}
.item-head{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}.item-head h3{margin:0}
.status{font-weight:400;font-size:0.9em;color:#486581}
form.inline{display:inline-flex;flex-wrap:wrap;gap:6px;align-items:center;margin:2px 8px 4px 0;max-width:100%}
label{display:inline-flex;flex-wrap:wrap;gap:4px 6px;align-items:center;margin:4px 8px 4px 0;max-width:100%}
input,select,textarea{padding:6px 8px;border:1px solid #bcccdc;border-radius:4px;font:inherit;max-width:100%}textarea{width:100%}
button{padding:6px 12px;min-height:34px;border:0;border-radius:4px;background:#1f4e79;color:#fff;cursor:pointer;touch-action:manipulation}
button:active{transform:translateY(1px)}
button.secondary{background:#627d98}button.danger{background:#c92a2a}
.grid{display:flex;flex-wrap:wrap;gap:12px}.product{flex:1 1 260px;min-width:0;background:#fff;border:1px solid #d9e2ec;border-radius:8px;padding:12px}
.product h3{margin-top:0}
.price{color:#c92a2a;font-weight:700}
.pager{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
.pager a{display:inline-flex;align-items:center;min-height:34px;padding:4px 12px;border:1px solid #bcccdc;border-radius:4px;background:#fff;text-decoration:none}
.table-wrap{width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;min-width:520px;background:#fff}th,td{border:1px solid #d9e2ec;padding:6px 8px;text-align:left}
img.thumb{max-width:160px;max-height:160px;border-radius:6px;border:1px solid #d9e2ec;margin:4px;object-fit:cover}
@media (max-width:640px){
header{padding:8px max(12px,env(safe-area-inset-right)) 8px max(12px,env(safe-area-inset-left));gap:4px 10px;position:static}
header nav{width:100%;gap:0 14px}
header a{min-height:44px;padding:8px 2px}
header .account{margin-left:0;width:100%;justify-content:center;border-radius:8px;padding:4px 8px}
header .account a{min-height:36px}
main{padding:10px max(10px,env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) max(10px,env(safe-area-inset-left))}
.card{padding:10px 12px}
label{display:flex;flex-direction:column;align-items:stretch;gap:4px;width:100%;margin:6px 0}
label.checkbox{flex-direction:row;align-items:center}
input,select,textarea{width:100%;min-height:44px;font-size:16px}input[type=checkbox],input[type=radio]{width:auto;min-height:0}
button{min-height:44px;padding:8px 14px}
form.inline{display:flex;width:100%;margin:4px 0}form.inline button{flex:1 1 auto}
form.inline input[type=text],form.inline input[type=search],form.inline input[type=number]{flex:1 1 140px;width:auto}
.pager a{min-height:44px}
.grid{gap:10px}.product{flex:1 1 100%}
th,td{padding:5px 6px;font-size:0.9em}
img.thumb{max-width:100%;height:auto}
}
`;

function navHtml(user) {
  const links = [
    '<a href="/products">商品搜索</a>', '<a href="/cart">购物车</a>', '<a href="/orders">我的订单</a>',
    '<a href="/profile">个人中心</a>',
  ];
  if (user && user.role === 'admin') links.push('<a href="/admin">运营后台</a>');
  const account = user
    ? `<span>你好，${escapeHtml(user.name)}（${user.role === 'admin' ? '管理员' : '学生'}）</span><a href="/profile">个人中心</a>`
    : '<a href="/profile">登录 / 个人中心</a>';
  return `<header><strong class="brand">校园二手交易</strong><nav aria-label="主导航">${links.join(' ')}</nav><div class="account">${account}</div></header>`;
}

/** 渲染完整 HTML 文档。 */
export function layout({ title = '校园二手交易', user = null, body = '', error = null, message = null } = {}) {
  const alerts = `${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ''}${message ? `<div class="notice">${escapeHtml(message)}</div>` : ''}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - 校园二手交易</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<a class="skip" href="#main">跳到主要内容</a>
${navHtml(user)}
<main id="main" tabindex="-1">
${alerts}
${body}
</main>
</body>
</html>`;
}

/** 表单动作失败时的通用错误页（保留 HTTP 状态码，提供返回链接）。 */
export function renderErrorPage({ status = 400, title = '操作失败', error = '请求无法完成', back = '/products', user = null } = {}) {
  return {
    status,
    html: layout({
      title, user, error: `${error}（错误码：${title}）`,
      body: `<div class="card"><p><a href="${escapeHtml(back)}">返回继续操作</a></p></div>`,
    }),
  };
}
