#!/usr/bin/env node
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';

const runDir = process.argv[2];
if (!runDir) {
  console.error('参数不足：用法 node scripts/orchestration/render-dashboard.mjs <RUN_DIR>');
  process.exit(1);
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function text(value, fallback = '无数据') {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') {
    if (Object.keys(value).length === 0) return fallback;
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

function escapeHtml(value) {
  return text(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function entries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [String(index + 1), item]);
  if (value && typeof value === 'object') return Object.entries(value);
  return value == null || value === '' ? [] : [['摘要', value]];
}

function table(value) {
  const rows = entries(value);
  if (!rows.length) return '<p class="empty">无数据</p>';
  return `<table><thead><tr><th>编号</th><th>状态与证据</th></tr></thead><tbody>${
    rows.map(([key, item]) => {
      const id = item && typeof item === 'object'
        ? item.id ?? item.taskId ?? item.acId ?? item.code ?? key : key;
      return `<tr><th scope="row">${escapeHtml(id)}</th><td><pre>${escapeHtml(item)}</pre></td></tr>`;
    }).join('')
  }</tbody></table>`;
}

const directory = resolve(runDir);
const parsed = parseJson(readText(join(directory, 'summary.json')), {});
const summary = parsed && typeof parsed === 'object' ? parsed : {};
const logs = readText(join(directory, 'logs.jsonl')).split(/\r?\n/)
  .filter(line => line.trim())
  .map(line => parseJson(line, null))
  .filter(event => event && typeof event === 'object' && !Array.isArray(event))
  .sort((left, right) => (Date.parse(left.ts) || 0) - (Date.parse(right.ts) || 0));
const phaseNames = [
  '输入与链路准备', '需求分析', '软件设计', '编排方案与补全', '逐任务执行',
  '集成与部署', '全链路自测', '评审', '整改循环', '可视化', '推送',
];
const phases = phaseNames.map((name, index) => {
  const id = String.fromCharCode(65 + index);
  const phase = Array.isArray(summary.phases)
    ? summary.phases.find(item => item?.phase === id || item?.id === id || item?.code === id)
    : summary.phases?.[id];
  const status = phase && typeof phase === 'object' ? phase.status : phase;
  return `<li><h3>${id} ${name}</h3><p>${escapeHtml(text(status, '未开始'))}</p>${
    phase && typeof phase === 'object' ? `<pre>${escapeHtml(phase)}</pre>` : ''
  }</li>`;
}).join('');
const timeline = logs.length ? `<ol class="timeline">${logs.map(event =>
  `<li><p><time>${escapeHtml(event.ts)}</time> · ${escapeHtml(event.phase)} · ${escapeHtml(event.event)}</p><pre>${escapeHtml(event)}</pre></li>`
).join('')}</ol>` : '<p class="empty">无数据</p>';
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>编排运行看板</title>
<style>
:root{font-family:system-ui,sans-serif;color:#172533;background:#f3f6f8}
body{max-width:1120px;margin:0 auto;padding:24px}
header,section{background:white;padding:20px;margin-bottom:20px;border:1px solid #dbe3e8;border-radius:12px}
h1,h2,h3{margin-top:0}h3{font-size:1rem}
.phases{list-style:none;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;padding:0}
.phases li{border:1px solid #dbe3e8;border-radius:8px;padding:12px;min-width:0}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th,td{padding:12px;text-align:left;vertical-align:top;border-bottom:1px solid #dbe3e8;overflow-wrap:anywhere}
th:first-child{width:25%}pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font:inherit;font-size:.9rem}
.empty{color:#657482}.timeline{padding-left:24px}.timeline li{margin-bottom:20px}
@media(max-width:600px){body{padding:10px}header,section{padding:14px}}
</style>
</head>
<body>
<header><h1>编排运行看板</h1><p>本地轻量编排运行记录</p></header>
<main>
<section><h2>阶段 A–K 总览</h2><ul class="phases">${phases}</ul></section>
<section><h2>任务状态</h2>${table(summary.tasks)}</section>
<section><h2>逐条 AC 测试结果</h2>${table(summary.testResults)}</section>
<section><h2>全链路自测</h2>${table(summary.selfcheck)}</section>
<section><h2>评审摘要</h2>${table(summary.review)}</section>
<section><h2>人工门禁</h2>${table(summary.gates)}</section>
<section><h2>时间线</h2>${timeline}</section>
</main>
</body>
</html>
`;

try {
  mkdirSync(directory, {recursive: true});
  writeFileSync(join(directory, 'dashboard.html'), html, 'utf8');
  console.log(`看板已生成：${join(directory, 'dashboard.html')}`);
} catch (error) {
  console.error(`无法写入看板：${error.message}`);
  process.exitCode = 1;
}
