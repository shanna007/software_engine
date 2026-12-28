import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, extname, isAbsolute, join, posix as pathPosix, relative, resolve, sep, win32} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {OrchestratorError} from '../shared/errors.ts';
import type {GoalSpec, GraphNode, NodeAttemptRecord} from '../shared/types.ts';

export interface ProductTaskSummary {
  nodeId: string;
  code: string;
  title: string;
  status: string;
  executorKind: string;
  gateCommand?: string;
}

export interface ProductAcResult {
  id: string;
  criterion: string;
  status: 'passed' | 'failed' | 'unverified';
  nodeCode?: string;
  gateCommand?: string;
  evidence?: string;
}

export interface ProductManifest {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  versionLabel?: string;
  tasks: ProductTaskSummary[];
  acResults: ProductAcResult[];
  readmePath: string | null;
  startCommand: string | null;
  /** 可在浏览器打开的产物入口（相对 files/）；null 表示快照时未找到浏览器入口。 */
  previewPath: string | null;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
}

export interface ProductTreeNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size: number;
  children?: ProductTreeNode[];
}

export interface ProductFileContent {
  path: string;
  size: number;
  content: string;
  encoding: 'utf8';
}

export interface ProductListEntry {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
  acPassed: number;
  acTotal: number;
  readmePath: string | null;
  startCommand: string | null;
}

export interface SnapshotProductInput {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  versionLabel?: string;
  worktreePath: string;
  nodes: GraphNode[];
  attempts: NodeAttemptRecord[];
  goalSpec?: GoalSpec | null;
}

// 接线阶段可直接使用新增字段；旧的执行记录仍然可以读取。
type ProductAttempt = NodeAttemptRecord & {
  readonly gatePassed?: boolean | null;
  readonly gateOutput?: string | null;
};

const excludedNames = new Set([
  '.git', 'node_modules', '.orchestrator', '.DS_Store', '.env', 'secrets.json',
]);

function forbiddenPath(): never {
  throw new OrchestratorError('FORBIDDEN_PATH', '非法文件路径，禁止路径穿越', 400);
}

function validateId(id: string): void {
  if (!id || id === '.' || id.includes('..') || /[\\/\0:]/.test(id)) {
    forbiddenPath();
  }
}

function isDirectory(path: string): boolean {
  return lstatIfPresent(path)?.isDirectory() ?? false;
}

function ensureDirectory(path: string): void {
  const info = lstatIfPresent(path);
  if (info) {
    if (!info.isDirectory()) forbiddenPath();
  } else {
    mkdirSync(path, {recursive: true});
  }
}

function lstatIfPresent(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function excluded(name: string): boolean {
  return excludedNames.has(name) || name.startsWith('.env.') ||
    /\.sqlite(?:-wal|-shm)?$/i.test(name);
}

function collectFiles(tree: ProductTreeNode[]): ProductTreeNode[] {
  return tree.flatMap(node =>
    node.kind === 'file' ? [node] : collectFiles(node.children ?? []),
  );
}

function makeTree(root: string, prefix = ''): ProductTreeNode[] {
  return readdirSync(root, {withFileTypes: true})
    .filter(entry => entry.isFile() || entry.isDirectory())
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) ||
      compareNames(a.name, b.name))
    .map(entry => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const children = makeTree(join(root, entry.name), path);
        return {
          name: entry.name, path, kind: 'directory' as const,
          size: children.reduce((sum, child) => sum + child.size, 0), children,
        };
      }
      return {
        name: entry.name, path, kind: 'file' as const,
        size: lstatSync(join(root, entry.name)).size,
      };
    });
}

/** Only an AC's own explicit verifier can certify that AC; project build gates are not substitutes. */
function resolveAcceptanceVerificationCommand(
  criterion: GoalSpec['acceptanceCriteria'][number],
  _worktreePath: string,
): string | null {
  const command = criterion.verifyCommand?.trim();
  return command || null;
}

function buildAcResults(input: SnapshotProductInput, nodes: GraphNode[]): ProductAcResult[] {
  const latest = new Map<string, ProductAttempt>();
  for (const attempt of input.attempts) {
    if (attempt.runId !== input.runId) continue;
    const previous = latest.get(attempt.nodeId);
    if (!previous || attempt.attemptNumber > previous.attemptNumber ||
      (attempt.attemptNumber === previous.attemptNumber &&
        attempt.startedAt > previous.startedAt)) {
      latest.set(attempt.nodeId, attempt);
    }
  }
  return (input.goalSpec?.acceptanceCriteria ?? []).map(ac => {
    const direct = nodes.filter(node => node.id === ac.evidenceNodeId ||
      node.requirementRefs.includes(ac.id) || node.requirementRefs.includes(ac.code));
    const requirement = input.goalSpec?.requirements.find(item =>
      item.id === ac.requirementId || item.code === ac.requirementId,
    );
    const refs = [ac.requirementId, requirement?.id, requirement?.code]
      .filter((value): value is string => Boolean(value));
    const linked = direct.length ? direct : nodes.filter(node =>
      node.requirementRefs.some(ref => refs.includes(ref)),
    );
    const results = linked.map(node => {
      const attempt = latest.get(node.id);
      // A node/build gate is engineering evidence only. AC status becomes
      // passed exclusively after verifyProductAcceptance runs its own command.
      const status: ProductAcResult['status'] =
        node.status === 'failed' || attempt?.status === 'failed' ||
        attempt?.gatePassed === false ? 'failed' : 'unverified';
      return {node, attempt, status};
    });
    const status = results.some(result => result.status === 'failed') ? 'failed' : 'unverified';
    const evidence = results.map(({node, attempt}) => {
      const text = attempt?.gateOutput || attempt?.errorMessage || attempt?.outputSummary;
      return text ? `${node.code}: ${text}` : '';
    }).filter(Boolean).join('\n');
    return {
      id: ac.id,
      criterion: ac.label,
      status,
      nodeCode: linked.length ? linked.map(node => node.code).join(', ') : undefined,
      // Do not display a generic module gate as though it were AC-specific.
      gateCommand: resolveAcceptanceVerificationCommand(ac, input.worktreePath) || undefined,
      evidence: evidence || undefined,
    };
  });
}

// 标准 IEEE CRC-32，与 ZIP 文件格式的校验算法一致。
const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

/** 产物预览站点支持的 MIME 类型（未知类型按二进制下载处理）。 */
const SITE_MIME: Record<string, string> = {
  '.html': 'text/html', '.htm': 'text/html',
  '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2',
};

function rewritePreviewAssetUrls(
  source: string,
  mime: string,
  requestPath: string,
  previewPath: string | null,
): string {
  const previewDirectory = previewPath ? pathPosix.dirname(previewPath) : '.';
  const routePrefix = previewDirectory !== '.' &&
    (requestPath === previewPath || requestPath.startsWith(`${previewDirectory}/`))
    ? previewDirectory
    : '';
  const baseDirectory = pathPosix.dirname(requestPath || 'index.html');

  const rewrite = (url: string): string => {
    if (!url.startsWith('/') || url.startsWith('//') || /^\/api(?:\/|$)/i.test(url)) {
      return url;
    }
    const suffixIndex = url.search(/[?#]/);
    const pathname = suffixIndex >= 0 ? url.slice(0, suffixIndex) : url;
    const suffix = suffixIndex >= 0 ? url.slice(suffixIndex) : '';
    const target = pathPosix.join(routePrefix, pathname.replace(/^\/+/, ''));
    const relativeUrl = pathPosix.relative(baseDirectory, target) || '.';
    return `${relativeUrl.startsWith('.') ? relativeUrl : `./${relativeUrl}`}${suffix}`;
  };

  if (mime === 'text/html') {
    return source
      .replace(/\b(src|href|poster|action)\s*=\s*(["'])(\/[^"']*)\2/gi,
        (_match, attribute: string, quote: string, url: string) =>
          `${attribute}=${quote}${rewrite(url)}${quote}`)
      .replace(/url\(\s*(["']?)(\/[^)'"]+)\1\s*\)/gi,
        (_match, quote: string, url: string) => `url(${quote}${rewrite(url)}${quote})`);
  }
  if (mime === 'text/css') {
    return source
      .replace(/url\(\s*(["']?)(\/[^)'"]+)\1\s*\)/gi,
        (_match, quote: string, url: string) => `url(${quote}${rewrite(url)}${quote})`)
      .replace(/@import\s+(["'])(\/[^"']+)\1/gi,
        (_match, quote: string, url: string) => `@import ${quote}${rewrite(url)}${quote}`);
  }
  if (mime === 'text/javascript') {
    return source.replace(/(["'])(\/(?!\/)[^"']+)\1/g,
      (_match, quote: string, url: string) => `${quote}${rewrite(url)}${quote}`);
  }
  return source;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

/**
 * 预览页顶部横幅：展示运行任务与逐条 AC 状态。
 * 数据以 JSON 注入并由脚本用 textContent 渲染，防止产物内容注入 HTML。
 */
function bannerBlock(manifest: ProductManifest): string {
  const data = JSON.stringify({
    workflowCode: manifest.workflowCode ?? '',
    workflowTitle: manifest.workflowTitle,
    runId: manifest.runId,
    versionNumber: manifest.versionNumber,
    versionLabel: manifest.versionLabel ?? '',
    generatedAt: manifest.generatedAt,
    tasks: manifest.tasks,
    acResults: manifest.acResults,
  }).replace(/</g, '\\u003c');
  return `<style>
#__bpq-preview-banner{position:fixed;top:0;left:0;right:0;z-index:2147483000;background:#1f2328;color:#e6e8eb;font:12px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.35)}
#__bpq-preview-banner .b-inner{padding:8px 12px;display:flex;gap:10px;align-items:flex-start}
#__bpq-preview-banner .b-title{font-weight:600;white-space:nowrap}
#__bpq-preview-banner .b-ac{display:flex;flex-wrap:wrap;gap:4px 12px;flex:1;min-width:0}
#__bpq-preview-banner .b-ac span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:360px}
#__bpq-preview-banner .b-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:baseline}
#__bpq-preview-banner .passed{color:#7ee2a8}
#__bpq-preview-banner .failed{color:#ff8f8f}
#__bpq-preview-banner .unverified{color:#a8b0ba}
#__bpq-preview-banner .b-btn{background:none;border:1px solid #454c55;color:#c8cdd3;border-radius:4px;cursor:pointer;padding:1px 8px;font-size:11px}
#__bpq-preview-banner.collapsed .b-ac{display:none}
</style>
<div id="__bpq-preview-banner"><div class="b-inner">
<span class="b-title">产物预览</span>
<div class="b-ac" id="__bpq-preview-ac"></div>
<button type="button" class="b-btn" id="__bpq-preview-toggle">收起</button>
</div></div>
<script>
window.__BPQ_PREVIEW__ = ${data};
(function () {
  var acBox = document.getElementById('__bpq-preview-ac');
  var data = window.__BPQ_PREVIEW__;
  var legend = document.createElement('span');
  var succeeded = data.tasks.filter(function (t) { return t.status === 'succeeded'; }).length;
  legend.textContent = (data.workflowCode ? data.workflowCode + ' · ' : '') + data.workflowTitle + ' · 运行 ' + data.runId + ' · 任务 ' + succeeded + '/' + data.tasks.length;
  acBox.appendChild(legend);
  var labels = {passed: '通过', failed: '失败', unverified: '未验证'};
  var colors = {passed: '#2da44e', failed: '#cf222e', unverified: '#6e7681'};
  (data.acResults || []).forEach(function (ac) {
    var item = document.createElement('span');
    item.className = ac.status === 'passed' ? 'passed' : ac.status === 'failed' ? 'failed' : 'unverified';
    var dot = document.createElement('span');
    dot.className = 'b-dot';
    dot.style.background = colors[ac.status] || colors.unverified;
    item.appendChild(dot);
    item.appendChild(document.createTextNode(ac.id + ' ' + labels[ac.status] + ' · ' + ac.criterion));
    acBox.appendChild(item);
  });
  if ((data.acResults || []).length === 0) {
    var empty = document.createElement('span');
    empty.className = 'unverified';
    empty.textContent = '无逐条 AC 记录';
    acBox.appendChild(empty);
  }
  var banner = document.getElementById('__bpq-preview-banner');
  document.getElementById('__bpq-preview-toggle').addEventListener('click', function () {
    var collapsed = banner.classList.toggle('collapsed');
    this.textContent = collapsed ? '展开' : '收起';
  });
})();
</script>`;
}

/** 在既有 HTML 页面（产物自带入口）中注入横幅，不触碰其余内容。 */
function injectPreviewBanner(html: string, manifest: ProductManifest): string {
  const block = bannerBlock(manifest);
  const bodyClose = html.toLowerCase().lastIndexOf('</body>');
  if (bodyClose >= 0) {
    return html.slice(0, bodyClose) + block + html.slice(bodyClose);
  }
  return html + block;
}

/** 为打包产物生成自包含预览页（横幅 + #app 挂载点 + 打包脚本）。 */
function buildPreviewShell(bundledJs: string, manifest: ProductManifest): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>产物预览 · ${escapeHtml(manifest.workflowTitle)}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f0f2f5;font-family:system-ui,"Segoe UI","Microsoft YaHei",sans-serif}
</style></head><body>
${bannerBlock(manifest)}
<div id="root"></div><div id="app"></div>
<script>${bundledJs}</script>
</body></html>`;
}

export class ProductManager {
  constructor(private readonly dataDir: string) {}

  async snapshotRunProduct(input: SnapshotProductInput): Promise<ProductManifest> {
    validateId(input.workflowId);
    validateId(input.runId);
    const source = resolve(input.worktreePath);
    if (!isDirectory(source)) {
      throw new OrchestratorError('NOT_FOUND', '产物工作目录不存在', 404);
    }
    const productsRoot = resolve(this.dataDir, 'products');
    const workflowDir = join(productsRoot, input.workflowId);
    const runDir = join(workflowDir, input.runId);
    const filesDir = join(runDir, 'files');
    // 禁止源目录位于快照目录内，避免重建快照时删除源文件。
    const sourceRelative = relative(runDir, source);
    if (!sourceRelative || (!sourceRelative.startsWith(`..${sep}`) &&
      sourceRelative !== '..' && !isAbsolute(sourceRelative))) forbiddenPath();
    for (const directory of [productsRoot, workflowDir, runDir, filesDir]) {
      ensureDirectory(directory);
    }
    rmSync(filesDir, {recursive: true});
    mkdirSync(filesDir);
    const copyDirectory = (from: string, to: string): void => {
      for (const entry of readdirSync(from, {withFileTypes: true})) {
        if (excluded(entry.name) || entry.isSymbolicLink()) continue;
        const sourcePath = join(from, entry.name);
        if (sourcePath === productsRoot) continue;
        const targetPath = join(to, entry.name);
        if (entry.isDirectory()) {
          mkdirSync(targetPath);
          copyDirectory(sourcePath, targetPath);
        } else if (entry.isFile()) {
          copyFileSync(sourcePath, targetPath);
        }
      }
    };
    copyDirectory(source, filesDir);
    // The requirements handoff already carries the approved PRD Markdown in GoalSpec.rawMarkdown.
    // Preserve an agent-authored README; otherwise surface that upstream document as the product README.
    const copiedFiles = collectFiles(makeTree(filesDir));
    const hasReadme = copiedFiles.some(file => file.name.toLowerCase() === 'readme.md' && file.size > 0);
    if (!hasReadme) {
      const projectContext = [input.goalSpec?.title, input.goalSpec?.goal, input.goalSpec?.rawMarkdown].filter(Boolean).join(' ').toLowerCase();
      const sourceMarkdown = input.goalSpec?.rawMarkdown?.trim() ||
        `# ${input.workflowTitle}\n\n${input.goalSpec?.goal ?? '项目交付说明'}`;
      const runGuide = /网页|网站|web|browser|浏览器|前端|react|vue|typescript|vite/.test(projectContext)
        ? ['对于 Vite 前端项目：', '', '```bash', 'npm install', 'npm run dev', 'npm run build', 'npm test', '```']
        : /python|fastapi|django|flask/.test(projectContext)
          ? ['对于 Python 项目，请先创建虚拟环境并安装 requirements.txt / pyproject.toml 中的依赖，再运行项目入口。', '', '```bash', 'python -m venv .venv', 'pip install -r requirements.txt', 'python main.py', 'python -m pytest', '```']
          : /golang|go 语言/.test(projectContext)
            ? ['对于 Go 项目：', '', '```bash', 'go mod download', 'go run .', 'go test ./...', '```']
            : /java|spring boot|maven/.test(projectContext)
              ? ['对于 Maven 项目：', '', '```bash', './mvnw spring-boot:run', './mvnw test', '```']
              : /rust|cargo/.test(projectContext)
                ? ['对于 Rust 项目：', '', '```bash', 'cargo run', 'cargo test', '```']
                : /\.net|csharp|c#|asp\.net/.test(projectContext)
                  ? ['对于 .NET 项目：', '', '```bash', 'dotnet run', 'dotnet test', '```']
                  : ['请按项目依赖清单安装依赖，并使用工程配置中声明的启动、构建和测试命令。'];
      const quickStart = ['', '## 本地运行', '', ...runGuide, '', '请以本项目实际入口、README 及工程配置为准。', ''].join('\n');
      writeFileSync(join(filesDir, 'README.md'), sourceMarkdown + quickStart, 'utf8');
    }
    const files = collectFiles(makeTree(filesDir));
    const readmePath = files.find(file => file.path.toLowerCase() === 'readme.md')?.path ??
      files.find(file => file.name.toLowerCase() === 'readme.md')?.path ?? null;
    let startCommand: string | null = null;
    for (const [path, commands] of [
      ['package.json', ['npm run dev', 'npm start']],
      ['product/package.json', ['cd product && npm run dev', 'cd product && npm start']],
    ] as const) {
      if (!files.some(file => file.path === path)) continue;
      try {
        const pkg = JSON.parse(readFileSync(join(filesDir, path), 'utf8'));
        const selected = commands.find(command => command.endsWith('npm run dev')
          ? typeof pkg?.scripts?.dev === 'string' && pkg.scripts.dev.trim()
          : typeof pkg?.scripts?.start === 'string' && pkg.scripts.start.trim());
        if (selected) {
          startCommand = selected;
          break;
        }
      } catch {
        // 无法解析的包配置不构成可用的启动命令。
      }
    }
    if (!startCommand) {
      if (files.some(file => file.path === 'main.py')) startCommand = 'python main.py';
      else if (files.some(file => file.path === 'app.py')) startCommand = 'python app.py';
      else if (files.some(file => file.path === 'go.mod')) startCommand = 'go run .';
      else if (files.some(file => file.path === 'pom.xml')) startCommand = files.some(file => file.path === 'mvnw') ? './mvnw spring-boot:run' : 'mvn spring-boot:run';
      else if (files.some(file => file.path === 'Cargo.toml')) startCommand = 'cargo run';
      else if (files.some(file => file.path.endsWith('.csproj'))) startCommand = `dotnet run --project ${files.find(file => file.path.endsWith('.csproj'))!.path}`;
    }
    const nodes = input.nodes.filter(node =>
      !['start', 'done', 'phase_container', 'ghost'].includes(node.kind),
    );
    const manifest: ProductManifest = {
      workflowId: input.workflowId,
      workflowCode: input.workflowCode,
      workflowTitle: input.workflowTitle,
      runId: input.runId,
      versionNumber: input.versionNumber,
      versionLabel: input.versionLabel,
      tasks: nodes.map(node => ({
        nodeId: node.id, code: node.code, title: node.title, status: node.status,
        executorKind: node.executorKind, gateCommand: node.gateCommand ?? undefined,
      })),
      acResults: buildAcResults(input, nodes),
      readmePath,
      startCommand,
      previewPath: null,
      generatedAt: new Date().toISOString(),
      fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    };
    // 浏览器预览：TS/JS 单文件入口会被打包为自包含页面；HTML 入口在访问时注入横幅。
    const previewPath = await this.buildPreviewPage(filesDir, manifest, input.worktreePath);
    const finalFiles = collectFiles(makeTree(filesDir));
    const finalManifest: ProductManifest = {
      ...manifest,
      previewPath,
      fileCount: finalFiles.length,
      totalBytes: finalFiles.reduce((sum, file) => sum + file.size, 0),
    };
    const manifestPath = join(runDir, 'product-manifest.json');
    if (lstatIfPresent(manifestPath)?.isSymbolicLink()) forbiddenPath();
    writeFileSync(manifestPath, `${JSON.stringify(finalManifest, null, 2)}\n`, 'utf8');
    return finalManifest;
  }

  findRunProductDir(runId: string): string | null {
    validateId(runId);
    const root = resolve(this.dataDir, 'products');
    if (!isDirectory(root)) return null;
    for (const entry of readdirSync(root, {withFileTypes: true})
      .sort((a, b) => compareNames(a.name, b.name))) {
      if (!entry.isDirectory()) continue;
      const runDir = join(root, entry.name, runId);
      if (isDirectory(runDir)) return runDir;
    }
    return null;
  }

  getManifest(runId: string): ProductManifest {
    const directory = this.findRunProductDir(runId);
    const path = directory && join(directory, 'product-manifest.json');
    if (!path || !lstatIfPresent(path)?.isFile()) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    return JSON.parse(readFileSync(path, 'utf8')) as ProductManifest;
  }

  async updateAcceptanceResults(runId: string, acResults: ProductAcResult[]): Promise<ProductManifest> {
    const directory = this.findRunProductDir(runId);
    if (!directory) throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    const manifest = this.getManifest(runId);
    const expectedIds = manifest.acResults.map(item => item.id);
    const receivedIds = acResults.map(item => item.id);
    if (new Set(receivedIds).size !== receivedIds.length ||
        expectedIds.length !== receivedIds.length ||
        expectedIds.some(id => !receivedIds.includes(id))) {
      throw new OrchestratorError('VALIDATION_ERROR',
        '验收结果必须与产品清单中的 AC 一一对应，不能遗漏、重复或新增验收项。', 400);
    }
    if (acResults.some(item => item.status === 'passed' &&
        (!item.gateCommand?.trim() || !item.evidence?.trim()))) {
      throw new OrchestratorError('VALIDATION_ERROR',
        'AC 只有在提供独立验收命令和非空执行证据后才能标记为通过。', 400);
    }
    const filesDir = this.getFilesDir(runId);
    const updated = {...manifest, acResults, generatedAt: new Date().toISOString()};
    const previewPath = await this.buildPreviewPage(filesDir, updated);
    const files = collectFiles(makeTree(filesDir));
    const finalManifest = {...updated, previewPath, fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0)};
    writeFileSync(join(directory, 'product-manifest.json'), `${JSON.stringify(finalManifest, null, 2)}\n`, 'utf8');
    return finalManifest;
  }

  private getFilesDir(runId: string): string {
    const runDir = this.findRunProductDir(runId);
    if (!runDir) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    const filesDir = join(runDir, 'files');
    const info = lstatIfPresent(filesDir);
    if (info?.isSymbolicLink()) forbiddenPath();
    if (!info?.isDirectory()) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    return filesDir;
  }

  /**
   * 生成浏览器可运行入口：
   * - 产物自带 HTML → 直接以其为入口（横幅在访问时注入）；
   * - 有 TS/JS 单文件入口 → esbuild 打包成自包含 `_preview/index.html`；
   * - 都没有 → 返回 null（面板按钮禁用并提示原因）。
   */
  private async buildPreviewPage(
    filesDir: string,
    manifest: ProductManifest,
    dependencyRoot?: string,
  ): Promise<string | null> {
    const allFiles = collectFiles(makeTree(filesDir));
    const htmlEntry =
      allFiles.find(file => file.path === 'dist/index.html') ??
      allFiles.find(file => /(^|\/)index\.html$/i.test(file.path)) ??
      allFiles.find(file => /\.html?$/i.test(file.path));
    // A source Vite HTML entry that points at TS/TSX is not browser-runnable
    // as-is. Bundle that exact entry while preserving the original HTML shell.
    const htmlSource = htmlEntry
      ? readFileSync(join(filesDir, ...htmlEntry.path.split('/')), 'utf8')
      : '';
    const sourceModuleTag = htmlSource.match(/<script\b(?=[^>]*\btype\s*=\s*["']module["'])([^>]*)\bsrc\s*=\s*["']([^"']+\.(?:tsx?|jsx?)(?:[?#][^"']*)?)["'][^>]*>\s*<\/script>/i);
    const sourceModulePath = sourceModuleTag?.[2]?.split(/[?#]/)[0]?.replace(/^\/+/, '').replace(/^\.\//, '');
    const htmlModuleEntry = sourceModulePath
      ? allFiles.find(file => file.path === sourceModulePath)
      : undefined;
    if (htmlEntry && (htmlEntry.path === 'dist/index.html' || !htmlModuleEntry)) return htmlEntry.path;

    const previewDir = join(filesDir, '_preview');
    const cachedBundlePath = join(previewDir, 'bundle.js');
    let bundledJs = '';
    if (existsSync(cachedBundlePath)) {
      bundledJs = readFileSync(cachedBundlePath, 'utf8');
    } else {
      const scriptEntry = htmlModuleEntry ??
        ['src/main.tsx', 'src/index.tsx', 'main.tsx', 'index.tsx',
          'src/main.jsx', 'src/index.jsx', 'main.jsx', 'index.jsx',
          'src/index.ts', 'index.ts', 'src/main.ts', 'main.ts',
          'src/index.mjs', 'index.mjs', 'src/index.js', 'index.js']
          .map(candidate => allFiles.find(file => file.path === candidate))
          .find((file): file is ProductTreeNode => Boolean(file));
      if (!scriptEntry) return null;
      try {
        const esbuild = await import('esbuild');
        const result = await esbuild.build({
          entryPoints: [join(filesDir, ...scriptEntry.path.split('/'))],
          absWorkingDir: dependencyRoot ?? filesDir,
          nodePaths: dependencyRoot ? [join(dependencyRoot, 'node_modules')] : [],
          bundle: true,
          platform: 'browser',
          format: 'iife',
          target: 'es2020',
          jsx: 'automatic',
          jsxImportSource: 'react',
          write: false,
          logLevel: 'silent',
        });
        bundledJs = result.outputFiles?.[0]?.text ?? '';
      } catch {
        // Keep the product snapshot usable even when optional preview bundling cannot resolve dependencies.
        return null;
      }
      if (!bundledJs) return null;
      mkdirSync(previewDir, {recursive: true});
      writeFileSync(cachedBundlePath, bundledJs, 'utf8');
    }
    if (htmlEntry && sourceModuleTag) {
      const inlineModule = '<script type="module">' + bundledJs + '</script>';
      const runnableHtml = htmlSource.replace(sourceModuleTag[0], inlineModule);
      writeFileSync(join(filesDir, ...htmlEntry.path.split('/')), runnableHtml, 'utf8');
      return htmlEntry.path;
    }
    writeFileSync(
      join(previewDir, 'index.html'),
      buildPreviewShell(bundledJs, manifest),
      'utf8',
    );
    return '_preview/index.html';
  }
  /**
   * 预览站点读取：默认文档为 manifest.previewPath（缺失时回退 index.html），
   * HTML 响应按需注入 AC 横幅；路径穿越与符号链接一律拒绝。
   */
  readSiteFile(
    runId: string,
    relPath: string,
  ): {readonly content: Buffer; readonly mime: string} | null {
    const manifest = this.getManifest(runId);
    const root = this.getFilesDir(runId);
    const cleaned = relPath.replace(/^\/+/, '');
    const previewDirectory = manifest.previewPath
      ? dirname(manifest.previewPath)
      : '';
    // Vite commonly emits root-absolute URLs such as /assets/app.js even when
    // the selected entry is dist/index.html. Resolve those URLs relative to the
    // selected build directory as a fallback, while keeping the requested path
    // rooted and applying traversal/symlink checks to every candidate.
    const requestedPaths = cleaned === ''
      ? [manifest.previewPath ?? 'index.html', 'index.html']
      : previewDirectory && previewDirectory !== '.' &&
          !cleaned.startsWith(`${previewDirectory}/`)
        ? [join(previewDirectory, cleaned), cleaned]
        : [cleaned];
    let resolved: string | null = null;
    for (const requestedPath of requestedPaths) {
      const candidate = resolve(root, requestedPath);
      const normalized = relative(root, candidate);
      if (!normalized || normalized === '..' ||
        normalized.startsWith(`..${sep}`) || isAbsolute(normalized)) forbiddenPath();
      let current = root;
      for (const part of normalized.split(sep)) {
        current = join(current, part);
        if (lstatIfPresent(current)?.isSymbolicLink()) forbiddenPath();
      }
      if (lstatIfPresent(candidate)?.isFile()) {
        resolved = candidate;
        break;
      }
    }
    if (!resolved) return null;
    const mime = SITE_MIME[extname(resolved).toLowerCase()] ??
      'application/octet-stream';
    let content = readFileSync(resolved);
    if (mime === 'text/html' && !content.includes('__bpq-preview-banner')) {
      content = Buffer.from(
        injectPreviewBanner(content.toString('utf8'), manifest),
        'utf8',
      );
    }
    if (mime === 'text/html' || mime === 'text/css' || mime === 'text/javascript') {
      content = Buffer.from(
        rewritePreviewAssetUrls(content.toString('utf8'), mime, cleaned, manifest.previewPath),
        'utf8',
      );
    }
    return {
      content,
      mime: mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime,
    };
  }

  getTree(runId: string): {
    runId: string; workflowId: string; totalFiles: number;
    totalBytes: number; tree: ProductTreeNode[];
  } {
    const manifest = this.getManifest(runId);
    const tree = makeTree(this.getFilesDir(runId));
    const files = collectFiles(tree);
    return {
      runId, workflowId: manifest.workflowId, totalFiles: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0), tree,
    };
  }

  readFile(runId: string, relPath: string, maxBytes = 512 * 1024): ProductFileContent {
    if (!relPath || relPath.includes('..') || /[\\\0]/.test(relPath) ||
      isAbsolute(relPath) || win32.isAbsolute(relPath)) forbiddenPath();
    const root = this.getFilesDir(runId);
    const path = resolve(root, relPath);
    const normalized = relative(root, path);
    if (!normalized || normalized === '..' || normalized.startsWith(`..${sep}`) ||
      isAbsolute(normalized)) forbiddenPath();
    let current = root;
    for (const part of normalized.split(sep)) {
      current = join(current, part);
      if (lstatIfPresent(current)?.isSymbolicLink()) forbiddenPath();
    }
    const info = lstatIfPresent(path);
    if (!info?.isFile()) {
      throw new OrchestratorError('NOT_FOUND', '产物文件不存在', 404);
    }
    if (info.size > maxBytes) {
      throw new OrchestratorError(
        'VALIDATION_ERROR', '文件体积超过在线预览上限，请下载 ZIP 查看', 400,
      );
    }
    const buffer = readFileSync(path);
    let content: string;
    try {
      if (buffer.includes(0)) throw new Error('检测到二进制字节');
      content = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
    } catch {
      throw new OrchestratorError('VALIDATION_ERROR', '仅支持查看文本类文件', 400);
    }
    return {path: normalized.split(sep).join('/'), size: buffer.length, content, encoding: 'utf8'};
  }

  buildZip(runId: string): {filename: string; buffer: Buffer} {
    const manifest = this.getManifest(runId);
    const notPassed = manifest.acResults.filter(item => item.status !== 'passed');
    if (manifest.acResults.length === 0 || notPassed.length > 0) {
      throw new OrchestratorError(
        'CONFLICT',
        manifest.acResults.length === 0
          ? '产品暂不可下载：当前需求没有定义 AC，无法完成逐条验收。'
          : `产品暂不可下载：${notPassed.length}/${manifest.acResults.length} 条 AC 尚未全部通过，请完成逐条验收后再下载 ZIP。`,
        409,
      );
    }
    const root = this.getFilesDir(runId);
    const files = collectFiles(makeTree(root));
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    let centralSize = 0;
    const zipLimit = (): never => {
      throw new OrchestratorError('VALIDATION_ERROR', '产物大小超过标准 ZIP 归档上限', 400);
    };
    if (files.length >= 0xffff) zipLimit();
    for (const file of files) {
      const name = Buffer.from(file.path, 'utf8');
      const content = readFileSync(join(root, file.path));
      const compressed = deflateRawSync(content);
      if (name.length > 0xffff || content.length >= 0xffffffff ||
        compressed.length >= 0xffffffff) zipLimit();
      const checksum = crc32(content);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(8, 8);
      local.writeUInt16LE(0x0021, 12); // 有效的 DOS 日期：1980 年 1 月 1 日。
      local.writeUInt32LE(checksum, 14);
      local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(content.length, 22);
      local.writeUInt16LE(name.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0800, 8);
      central.writeUInt16LE(8, 10);
      central.writeUInt16LE(0x0021, 14);
      central.writeUInt32LE(checksum, 16);
      central.writeUInt32LE(compressed.length, 20);
      central.writeUInt32LE(content.length, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      localParts.push(local, name, compressed);
      centralParts.push(central, name);
      offset += local.length + name.length + compressed.length;
      centralSize += central.length + name.length;
      if (offset >= 0xffffffff || centralSize >= 0xffffffff) zipLimit();
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    return {
      filename: `${runId}-product.zip`,
      buffer: Buffer.concat([...localParts, ...centralParts, end]),
    };
  }

  listProducts(): ProductListEntry[] {
    const root = resolve(this.dataDir, 'products');
    if (!isDirectory(root)) return [];
    const results: ProductListEntry[] = [];
    for (const workflow of readdirSync(root, {withFileTypes: true})) {
      if (!workflow.isDirectory()) continue;
      for (const run of readdirSync(join(root, workflow.name), {withFileTypes: true})) {
        if (!run.isDirectory()) continue;
        const path = join(root, workflow.name, run.name, 'product-manifest.json');
        if (!lstatIfPresent(path)?.isFile()) continue;
        const manifest = JSON.parse(readFileSync(path, 'utf8')) as ProductManifest;
        results.push({
          workflowId: manifest.workflowId, workflowCode: manifest.workflowCode,
          workflowTitle: manifest.workflowTitle, runId: manifest.runId,
          versionNumber: manifest.versionNumber, generatedAt: manifest.generatedAt,
          fileCount: manifest.fileCount, totalBytes: manifest.totalBytes,
          acPassed: manifest.acResults.filter(ac => ac.status === 'passed').length,
          acTotal: manifest.acResults.length,
          readmePath: manifest.readmePath, startCommand: manifest.startCommand,
        });
      }
    }
    return results.sort((a, b) => compareNames(b.generatedAt, a.generatedAt));
  }
}
