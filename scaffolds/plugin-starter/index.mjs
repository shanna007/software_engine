/** 起步检查插件：目录缺少 README.md 时提示。 */
import {existsSync} from 'node:fs';
import {join} from 'node:path';
export function run(ctx) {
  const readme = join(ctx.rootDir, 'README.md');
  if (existsSync(readme)) return [];
  return [{rule: 'starter-readme', severity: 'minor', message: '目标目录缺少 README.md', hint: '补充项目说明与运行方式'}];
}
