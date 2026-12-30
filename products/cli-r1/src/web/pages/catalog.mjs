/** 商品列表（搜索筛选表单 + SQLite 结果）与商品详情页面（FR-03 / FR-15）。 */
import { escapeHtml, formatYuan } from '../../shared/index.mjs';
import { layout } from './layout.mjs';

const FILTER_KEYS = ['keyword', 'category', 'department', 'minPrice', 'maxPrice', 'sort'];
const SORT_OPTIONS = [
  ['newest', '最新发布'], ['price_asc', '价格从低到高'], ['price_desc', '价格从高到低'],
];

function pageHref(values, page) {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = values?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') params.set(key, String(value).trim());
  }
  if (page > 1) params.set('page', String(page));
  const qs = params.toString();
  return qs ? `/products?${qs}` : '/products';
}

function searchForm(results, values) {
  const value = (key) => escapeHtml(values?.[key] ?? '');
  const selectedSort = results?.sort ?? values?.sort ?? 'newest';
  const options = SORT_OPTIONS.map(([key, label]) => `<option value="${key}"${selectedSort === key ? ' selected' : ''}>${label}</option>`).join('');
  return `<form method="get" action="/products" class="card" role="search">
  <label>关键词 <input type="search" name="keyword" value="${value('keyword')}" placeholder="教材 / 自行车 / 耳机"></label>
  <label>分类 <input type="text" name="category" value="${value('category')}" placeholder="教材"></label>
  <label>院系 <input type="text" name="department" value="${value('department')}" placeholder="计算机"></label>
  <label>最低价（元） <input type="text" name="minPrice" value="${value('minPrice')}" placeholder="0"></label>
  <label>最高价（元） <input type="text" name="maxPrice" value="${value('maxPrice')}" placeholder="100"></label>
  <label>排序 <select name="sort">${options}</select></label>
  <button type="submit">搜索</button>
  <a href="/products">清空条件</a>
</form>`;
}

function productCard(product) {
  const image = product.images?.[0]?.url;
  return `<article class="product">
  ${image ? `<img class="thumb" src="${escapeHtml(image)}" alt="${escapeHtml(product.title)}">` : ''}
  <h3><a href="/products/${encodeURIComponent(product.id)}">${escapeHtml(product.title)}</a></h3>
  <p class="price">${escapeHtml(formatYuan(product.priceCents))}</p>
  <p class="muted">${escapeHtml(product.conditionLabel)} · ${escapeHtml(product.campus)} · ${escapeHtml(product.category)} / ${escapeHtml(product.department)}</p>
  <p class="muted">卖家：${escapeHtml(product.seller?.name ?? '')} · 库存 ${Number(product.stock)}</p>
</article>`;
}

/** 首页：导航链接、可见的搜索入口与最新上架商品（真实 HTML 页面，不依赖前端框架）。 */
export function renderHomePage({ latest = { items: [] }, user = null } = {}) {
  const cards = latest.items.length > 0
    ? `<div class="grid">${latest.items.map(productCard).join('\n')}</div>`
    : '<div class="card"><p class="muted">暂无在售商品，去 <a href="/profile">个人中心</a> 发布第一件商品吧。</p></div>';
  const body = `<div class="card">
  <h1>校园二手交易平台</h1>
  <p class="muted">校内自提 · 真实 SQLite 持久化 · 搜索筛选 / 购物车 / 订单 / 站内消息一站式</p>
  <form method="get" action="/products" role="search">
    <label>搜索商品 <input type="search" name="keyword" placeholder="教材 / 键盘 / 耳机"></label>
    <button type="submit">搜索</button>
  </form>
  <p><a href="/products">全部商品</a> · <a href="/cart">购物车</a> · <a href="/orders">我的订单</a> · <a href="/profile">个人中心</a></p>
</div>
<h2>最新上架</h2>
${cards}`;
  return layout({ title: '首页', user, body });
}

/** 商品列表页：始终包含可见且可提交的 GET 搜索表单（字段名 keyword/category/department/minPrice/maxPrice/sort）。 */
export function renderProductsPage({ result = null, values = {}, user = null, error = null } = {}) {
  const form = searchForm(result, values);
  if (!result) {
    return layout({ title: '商品搜索', user, error, body: form });
  }
  const cards = result.items.length > 0
    ? `<div class="grid">${result.items.map(productCard).join('\n')}</div>`
    : '<div class="card"><p>未找到符合条件的商品，请调整关键词或筛选条件。</p></div>';
  const pager = [];
  if (result.page > 1) pager.push(`<a href="${escapeHtml(pageHref(values, result.page - 1))}">上一页</a>`);
  pager.push(`<span class="muted">第 ${result.page} / ${Math.max(1, result.totalPages)} 页，共 ${result.total} 件</span>`);
  if (result.page < result.totalPages) pager.push(`<a href="${escapeHtml(pageHref(values, result.page + 1))}">下一页</a>`);
  const body = `${form}<div class="card pager">${pager.join(' ')}</div>${cards}`;
  return layout({ title: '商品搜索', user, error, body });
}

/** 商品详情页：展示图片、字段与加购/立即购买表单（POST /cart/items 或 /orders；未登录提交后由服务端跳转登录页）。 */
export function renderProductDetailPage({ product, user = null, message = null, error = null } = {}) {
  const images = (product.images ?? []).map((img) => `<img class="thumb" src="${escapeHtml(img.url)}" alt="${escapeHtml(product.title)}">`).join('');
  const purchasable = product.status === 'on_sale' && product.stock > 0;
  const loginNext = encodeURIComponent(`/products/${product.id}`);
  const guestHint = !user
    ? `<p class="hint">你当前未登录：可以正常浏览商品；点击“加入购物车”或“立即购买”后会先引导你登录，登录成功再继续。<a href="/profile?next=${loginNext}">现在去登录</a></p>`
    : '';
  const addForm = purchasable
    ? `${guestHint}<form method="post" action="/cart/items">
  <input type="hidden" name="productId" value="${escapeHtml(product.id)}">
  <label>数量 <input type="number" name="quantity" value="1" min="1" inputmode="numeric" max="${Math.min(999, Number(product.stock))}"></label>
  <button type="submit">加入购物车</button>
  <button type="submit" formaction="/orders" class="secondary">立即购买</button>
</form>`
    : `<p class="muted">该商品当前不可购买（状态：${escapeHtml(product.status)}，库存：${Number(product.stock)}）。</p>`;
  const body = `<div class="card">
  <p class="muted"><a href="/products">← 返回商品列表</a></p>
  <h1>${escapeHtml(product.title)}</h1>
  <p class="price">${escapeHtml(formatYuan(product.priceCents))}</p>
  <p>${escapeHtml(product.description)}</p>
  <p class="muted">成色：${escapeHtml(product.conditionLabel)} · 校区：${escapeHtml(product.campus)} · 分类：${escapeHtml(product.category)} · 院系：${escapeHtml(product.department)}</p>
  <p class="muted">库存：${Number(product.stock)} · 状态：${escapeHtml(product.status)} · 卖家：${escapeHtml(product.seller?.name ?? '')}（信用分 ${escapeHtml(product.seller?.creditScore ?? '')}）</p>
  <p class="muted">履约方式：校内自提 · 下单后与卖家在站内消息中约定自提时间与地点</p>
  <div>${images}</div>
  ${addForm}
  <p><a href="/products">返回商品列表</a></p>
</div>`;
  return layout({ title: product.title, user, message, error, body });
}
