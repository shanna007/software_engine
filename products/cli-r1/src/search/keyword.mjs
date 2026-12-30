/**
 * 搜索关键词分类与匹配模式（FR-03 / NFR-01）。
 *
 * products_fts 使用 FTS5 trigram 分词器：每个 token 为 3 个字符，
 * 因此短语 MATCH 至少需要 3 个字符才能命中；1–2 个字符的关键词改走
 * 参数化 `LIKE ? ESCAPE '\'`，通配符由 `likeContains` 转义为字面量。
 */
import { likeContains } from '../shared/query.mjs';

/** FTS5 trigram 能命中的最短关键词长度（按 Unicode 码点计数，中文 1 字 = 1 字符）。 */
export const FTS_MIN_CHARS = 3;

export const KEYWORD_MODES = Object.freeze({
  NONE: 'none',
  FTS: 'fts',
  LIKE: 'like',
});

/** 按 Unicode 码点计算关键词长度（避免代理对字符被算成 2）。 */
export function keywordLength(keyword) {
  return Array.from(String(keyword ?? '')).length;
}

/**
 * 把规范化后的关键词归类为 none / fts / like。
 * @param {unknown} keyword
 * @returns {{ mode: 'none'|'fts'|'like', keyword: string, chars: number }}
 */
export function classifyKeyword(keyword) {
  const text = typeof keyword === 'string' ? keyword.trim() : '';
  if (!text) return Object.freeze({ mode: KEYWORD_MODES.NONE, keyword: '', chars: 0 });
  const chars = keywordLength(text);
  const mode = chars >= FTS_MIN_CHARS ? KEYWORD_MODES.FTS : KEYWORD_MODES.LIKE;
  return Object.freeze({ mode, keyword: text, chars });
}

/**
 * 构造 FTS5 短语匹配串：整段关键词包成双引号短语（避免被解析为 AND/OR/NEAR/列过滤等语法），
 * 内部双引号按 FTS5 字符串规则双写转义。返回值绑定到 `products_fts MATCH ?`。
 */
export function ftsPhraseMatch(keyword) {
  return `"${String(keyword ?? '').replace(/"/g, '""')}"`;
}

/** 构造 LIKE 包含模式（%keyword%），`%` `_` `\` 已转义，配合 `ESCAPE '\'` 使用。 */
export function likeMatch(keyword) {
  return likeContains(keyword);
}
