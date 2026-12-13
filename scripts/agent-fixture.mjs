#!/usr/bin/env node
import {constants, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {basename, dirname, isAbsolute, relative, resolve, sep, win32} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

if (process.argv.includes('--version')) {
  console.log('agent-fixture 1.0.0');
  process.exit(0);
}

// 提示词声明不能改变沙箱边界；实际进程工作目录是唯一写入根目录。
const root = realpathSync(process.cwd());
function safePath(path) {
  if (win32.isAbsolute(path) && !isAbsolute(path)) throw new Error(`拒绝跨平台绝对路径：${path}`);
  const target = resolve(root, path.replaceAll('\\', '/'));
  const local = relative(root, target);
  if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
    throw new Error(`拒绝越出工作目录：${path}`);
  }
  const parts = local.split(sep);
  if (parts.includes('.git')) throw new Error(`拒绝写入 Git 元数据：${path}`);
  let current = root;
  for (const part of parts) {
    current = resolve(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) {
      throw new Error(`拒绝通过链接写入：${path}`);
    }
  }
  return target;
}

function writeArtifact(path, content) {
  const target = safePath(path);
  mkdirSync(dirname(target), {recursive: true});
  const descriptor = openSync(safePath(path), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o644);
  try {
    writeFileSync(descriptor, content, 'utf8');
  } finally {
    closeSync(descriptor);
  }
}

function field(prompt, label) {
  const match = prompt.match(new RegExp(`(?:^|\\n)${label}[：:]\\s*([^\\n]*(?:\\n(?![^\\n：:]+[：:])[^\\n]*)*)`));
  return match?.[1]?.trim() ?? '';
}

function pathsFrom(value) {
  return value.split(/[\s,，、;；：:"'`[\]{}()（）<>]+/u)
    .map(path => path.replace(/[。]+$/, ''))
    .filter(path => !/[*?]/.test(path) && (/\.[a-zA-Z0-9]+$/.test(path) || path === '.gitignore'));
}

function source(ok) {
  return `import assert from 'node:assert/strict';\nexport const ok = ${ok};\nexport function run() { return {ok, message: '确定性编码夹具产物'}; }\nassert.equal(ok, true, '夹具验收失败：FIXTURE_AC_FAIL=1');\nconsole.log(JSON.stringify(run()));\n`;
}

async function main() {
  let prompt = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) prompt += chunk;
  // 角色正文也可能包含“任务：”，取最后一段节点任务上下文。
  const taskSections = [...prompt.matchAll(/(?:^|\n)任务[：:]/g)];
  const context = taskSections.length ? prompt.slice(taskSections.at(-1).index).trimStart() : prompt;
  const task = field(context, '任务').split('\n')[0] || '未命名任务';
  const output = field(context, '输出契约');
  const scope = context.match(/文件范围[：:]\s*([^\n）]*)/)?.[1] ?? '';
  const requested = pathsFrom(scope || output);
  const paths = [...new Set(requested.length ? requested : ['README.md', 'package.json', 'src/index.mjs', 'agent-output.txt'])];
  paths.forEach(safePath);
  const ok = process.env.FIXTURE_AC_FAIL !== '1';
  console.log(`夹具开始：${task}`);
  console.log(`工作目录：${root}`);
  const declaredDirectory = field(context, '工作目录');
  if (declaredDirectory) console.log(`提示词工作目录声明：${declaredDirectory}`);
  console.log(`输出契约：${output || '默认零依赖工程'}`);
  const sleep = Number(process.env.FIXTURE_SLEEP_MS || 0);
  if (Number.isFinite(sleep) && sleep > 0) {
    console.log(`夹具等待：${sleep} 毫秒`);
    await delay(sleep);
  }

  let fail = process.env.FIXTURE_FAIL === '1';
  const until = Number(process.env.FIXTURE_FAIL_UNTIL || 0);
  if (Number.isSafeInteger(until) && until > 0) {
    const key = createHash('sha256').update(task).digest('hex').slice(0, 16);
    const statePath = `.agent-fixture-attempt-${key}.txt`;
    const target = safePath(statePath);
    const attempt = (existsSync(target) ? Number(readFileSync(target, 'utf8')) || 0 : 0) + 1;
    writeArtifact(statePath, `${attempt}\n`);
    console.log(`夹具尝试：${attempt}/${until}`);
    fail ||= attempt < until;
  }

  const entry = paths.find(path => /\.(?:mjs|js)$/.test(path));
  function content(path) {
    if (basename(path) === 'package.json') {
      const localEntry = entry ? relative(dirname(resolve(root, path)), resolve(root, entry)).split(sep).join('/') : null;
      return `${JSON.stringify({
        name: 'agent-fixture-product', version: '1.0.0', private: true, type: 'module',
        scripts: {
          start: localEntry ? `node ${JSON.stringify(localEntry)}` : 'node -e "console.log(\'确定性编码夹具产物\')"',
          test: localEntry ? `node --test ${JSON.stringify(localEntry)}` : `node -e "require('node:assert/strict').equal(${ok},true)"`,
        },
        dependencies: {},
      }, null, 2)}\n`;
    }
    if (/\.(?:mjs|js)$/.test(path)) return source(ok);
    if (path.endsWith('.json')) return `${JSON.stringify({ok, task}, null, 2)}\n`;
    if (basename(path) === '.gitignore') return 'node_modules/\n.env\ndata/\n';
    if (/\.md$/i.test(path)) {
      return `# 确定性编码夹具产物\n\n任务：${task}\n\n本产物用于执行器测试，不代表真实模型生成的业务实现。\n\n启动：\`npm start\`；测试：\`npm test\`（包含 package.json 时）。\n\n验收状态：${ok ? '通过' : '失败（FIXTURE_AC_FAIL=1）'}。\n`;
    }
    if (/\.html?$/i.test(path)) {
      return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>夹具产物</title><body><h1>确定性编码夹具产物</h1><p>${ok ? '通过' : '验收失败'}</p></body></html>\n`;
    }
    if (path.endsWith('.css')) return 'body { font-family: system-ui, sans-serif; }\n';
    return `确定性编码夹具产物\n任务：${task}\n状态：${ok ? '通过' : '验收失败'}\n`;
  }

  const count = fail ? Math.ceil(paths.length / 2) : paths.length;
  for (const path of paths.slice(0, count)) {
    writeArtifact(path, content(path));
    console.log(`已写入：${path}`);
    // 分段发送日志，便于验证 stdout → session.chunk 的实时转发。
    await delay(10);
  }
  if (fail) {
    console.error(`夹具模拟执行失败：已写入 ${count}/${paths.length} 个文件。`);
    process.exitCode = 1;
    return;
  }
  const marker = 'agent-ac-failed.test.mjs';
  if (!ok || existsSync(resolve(root, marker))) {
    writeArtifact(marker, `import assert from 'node:assert/strict';\nimport test from 'node:test';\ntest('夹具验收状态', () => assert.equal(${ok}, true, 'FIXTURE_AC_FAIL=1'));\n`);
  }
  console.log(ok ? '夹具完成：执行成功，验收状态通过。' : '夹具完成：执行成功，已注入验收失败；npm test / node --test 可检测。');
}

main().catch(error => {
  console.error(`夹具失败：${error.message}`);
  process.exitCode = 1;
});
