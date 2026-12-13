#!/usr/bin/env node
import {readFileSync} from 'node:fs';

const [prdPath, designPath] = process.argv.slice(2);
if (!prdPath || !designPath) {
  console.error('参数不足：用法 node scripts/orchestration/check-coverage.mjs <PRD路径> <设计规格路径>');
  process.exit(1);
}

function readMarkdown(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    console.error(`无法读取文件：${path}（${error.code === 'ENOENT' ? '文件不存在' : error.message}）`);
    process.exit(1);
  }
}

const identifiers = text => [...new Set(text.match(/\b(?:NFR|FR|AC)-\d+\b/g) ?? [])];
const requirements = identifiers(readMarkdown(prdPath));
const covered = new Set(identifiers(readMarkdown(designPath)));
const missing = requirements.filter(id => !covered.has(id));
if (missing.length) {
  console.error(`缺失覆盖: ${missing.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log(`覆盖检查通过：${requirements.length} 个 FR/NFR/AC 编号全部覆盖。`);
}
