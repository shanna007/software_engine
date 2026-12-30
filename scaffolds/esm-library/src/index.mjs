/** 零依赖 ESM 工具库入口。 */
export function slugify(text) {
  return String(text).trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
}
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}
export function sum(list) {
  return list.reduce((acc, n) => acc + n, 0);
}
