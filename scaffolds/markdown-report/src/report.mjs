/** 生成 Markdown 验收报告文本。 */
const cell = value => String(value ?? '').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
export function renderReport({title, summary = '', columns, rows}) {
  const lines = ['# ' + title, ''];
  if (summary) lines.push(summary, '');
  lines.push('| ' + columns.map(cell).join(' | ') + ' |');
  lines.push('| ' + columns.map(() => '---').join(' | ') + ' |');
  for (const row of rows) lines.push('| ' + row.map(cell).join(' | ') + ' |');
  return lines.join('\n') + '\n';
}
