/**
 * .editorconfig 缺失检查（editorconfig-missing · documentation）
 *
 * 存在 package.json 但根目录缺少 .editorconfig 时提醒统一缩进与换行风格。
 * 契约：export function run(ctx) -> finding[]；ctx.rootDir 为待审计目录，只读扫描。
 * 规则：editorconfig-missing
 */
import {existsSync, readdirSync} from 'node:fs';
export function run(ctx) {
  let entries;
  try { entries = readdirSync(ctx.rootDir); } catch { return []; }
  if (!entries.includes('package.json') || entries.includes('.editorconfig')) return [];
  return [{rule: 'editorconfig-missing', severity: 'minor', message: '存在 package.json 但缺少 .editorconfig', path: 'package.json', hint: '添加统一缩进 / 换行 / 字符集的 .editorconfig'}];
}
