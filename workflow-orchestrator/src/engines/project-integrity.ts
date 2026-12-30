import {existsSync, lstatSync, readFileSync, readdirSync} from 'node:fs';
import {extname, join, posix as pathPosix, relative, resolve, sep} from 'node:path';
import ts from 'typescript';
import type {GraphNode, GoalSpec} from '../shared/types.ts';

export interface ProjectIntegrityDiagnostic {
  readonly category: 'manifest_invalid' | 'manifest_missing' | 'entry_missing' | 'entry_undefined' |
    'import_missing' | 'export_missing' | 'dependency_missing' | 'style_missing' | 'architecture_conflict';
  readonly path: string;
  readonly relatedPath?: string;
  readonly message: string;
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.scss', '.sass', '.vue', '.svelte'];
const RESOLVABLE_EXTENSIONS = [...SOURCE_EXTENSIONS, '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4'];
const BUILTIN_MODULES = new Set([
  'assert', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'http', 'https',
  'module', 'os', 'path', 'process', 'stream', 'timers', 'url', 'util', 'worker_threads',
  'zlib', 'test', 'node:test',
]);

function safeFile(root: string, candidate: string): string | null {
  const absolute = resolve(root, candidate);
  const rel = relative(resolve(root), absolute);
  if (rel === '..' || rel.startsWith(`..${sep}`) || absolute === resolve(root, '..')) return null;
  return absolute;
}

function normalizeProjectPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\/+/, '');
}

function listSourceFiles(root: string, directory = ''): string[] {
  const absolute = join(root, directory);
  if (!existsSync(absolute)) return [];
  const result: string[] = [];
  for (const entry of readdirSync(absolute, {withFileTypes: true})) {
    if (entry.isSymbolicLink() || ['node_modules', '.git', 'dist', 'coverage'].includes(entry.name)) continue;
    const rel = directory ? join(directory, entry.name) : entry.name;
    if (entry.isDirectory()) result.push(...listSourceFiles(root, rel));
    else if (entry.isFile() && SOURCE_EXTENSIONS.includes(extname(entry.name))) result.push(rel.replace(/\\/g, '/'));
  }
  return result;
}

function hasExactPathCase(root: string, candidate: string): boolean {
  const rootPath = resolve(root);
  const absolute = resolve(candidate);
  const rel = relative(rootPath, absolute);
  if (rel === '..' || rel.startsWith(`..${sep}`) || absolute === resolve(rootPath, '..')) return false;
  let current = rootPath;
  for (const segment of rel.split(sep).filter(Boolean)) {
    let entries: string[];
    try { entries = readdirSync(current); } catch { return false; }
    if (!entries.includes(segment)) return false;
    current = join(current, segment);
  }
  return true;
}

function resolveLocalImport(root: string, importer: string, specifier: string): string | null {
  const cleanSpecifier = specifier.split(/[?#]/)[0] ?? specifier;
  const aliasPath = cleanSpecifier.startsWith('@/') || cleanSpecifier.startsWith('~/')
    ? join('src', cleanSpecifier.slice(2))
    : cleanSpecifier;
  const normalized = aliasPath.startsWith('/')
    ? aliasPath.slice(1)
    : aliasPath.startsWith('src/')
      ? aliasPath
      : join(importer, '..', aliasPath).replace(/\\/g, '/');
  const base = safeFile(root, normalized);
  if (!base) return null;
  // TypeScript projects commonly write runtime .js specifiers in .ts source
  // (NodeNext/Node16 output convention). TypeScript resolves those specifiers
  // against source .ts/.tsx files before falling back to emitted JavaScript.
  // Without this substitution the preflight reports valid imports as missing.
  const explicitExtension = extname(base).toLowerCase();
  const sourceSubstitutions: Record<string, string[]> = {
    '.js': ['.ts', '.tsx', '.d.ts'],
    '.jsx': ['.tsx', '.ts', '.d.ts'],
    '.mjs': ['.mts', '.d.mts'],
    '.cjs': ['.cts', '.d.cts'],
  };
  const isTypeScriptImporter = ['.ts', '.tsx', '.mts', '.cts']
    .includes(extname(importer).toLowerCase());
  const substituted = (isTypeScriptImporter ? sourceSubstitutions[explicitExtension] ?? [] : [])
    .map(extension => base.slice(0, -explicitExtension.length) + extension);
  const candidates = [base, ...substituted,
    ...RESOLVABLE_EXTENSIONS.map(ext => base + ext),
    ...RESOLVABLE_EXTENSIONS.map(ext => join(base, 'index' + ext))];
  return candidates.find(candidate => {
    try {
      return lstatSync(candidate).isFile() && hasExactPathCase(root, candidate);
    } catch { return false; }
  }) ?? null;
}

function declaredReactPackage(manifest: {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}): boolean {
  return Boolean(manifest.dependencies?.react || manifest.devDependencies?.react);
}

function packageName(specifier: string): string | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') ||
      specifier.startsWith('#') || specifier.startsWith('node:')) return null;
  const root = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0] ?? '';
  return BUILTIN_MODULES.has(root) ? null : root;
}

function addDiagnostic(
  diagnostics: ProjectIntegrityDiagnostic[],
  item: ProjectIntegrityDiagnostic,
): void {
  if (!diagnostics.some(existing => existing.category === item.category &&
      existing.path === item.path && existing.relatedPath === item.relatedPath)) diagnostics.push(item);
}

/**
 * Use the TypeScript compiler's module graph and checker for symbol contracts.
 * This resolves re-export chains (including export * barrels) instead of
 * guessing exports with regular expressions.
 */
function inspectImportExportContracts(
  root: string,
  files: readonly string[],
  diagnostics: ProjectIntegrityDiagnostic[],
): void {
  const programFiles = files
    .filter(file => /\.(?:tsx?|mts|cts|jsx?|mjs|cjs)$/i.test(file))
    .map(file => resolve(root, file));
  if (programFiles.length === 0) return;

  // Respect the generated project's own compiler configuration (especially
  // paths/baseUrl, moduleResolution, JSX and interop flags). Fall back to a
  // browser-friendly resolver only when the project has no tsconfig.
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
  let configured: ts.CompilerOptions = {};
  if (configPath) {
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (!configFile.error) {
      const parsed = ts.parseJsonConfigFileContent(
        configFile.config, ts.sys, root, undefined, configPath,
      );
      configured = parsed.options;
    }
  }
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    baseUrl: root,
    ...configured,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
  };
  const program = ts.createProgram({rootNames: programFiles, options});
  const contractCodes = new Set([2305, 2306, 1192, 2613, 2614, 2459]);
  for (const sourceFile of program.getSourceFiles()) {
    const absolute = resolve(sourceFile.fileName);
    const rel = relative(root, absolute).replace(/\\/g, '/');
    if (!programFiles.includes(absolute) || rel.startsWith('..')) continue;
    for (const item of program.getSemanticDiagnostics(sourceFile)) {
      if (!contractCodes.has(item.code)) continue;
      const message = ts.flattenDiagnosticMessageText(item.messageText, '\n');
      const position = item.start ?? 0;
      let relatedPath: string | undefined;
      const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) &&
            node.getStart(sourceFile) <= position && position <= node.end) {
          relatedPath = node.moduleSpecifier.text;
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
      addDiagnostic(diagnostics, {
        category: 'export_missing',
        path: rel,
        ...(relatedPath ? {relatedPath} : {}),
        message: `模块导入/导出契约不匹配：${message}。请检查目标模块的真实导出、Barrel re-export 链及符号名称；修复后重新执行结构检查与 build。`,
      });
    }
  }
}

export function inspectProjectStructure(
  worktreePath: string,
  goalSpec?: GoalSpec,
): ProjectIntegrityDiagnostic[] {
  const root = resolve(worktreePath);
  const packagePath = join(root, 'package.json');
  const htmlPath = join(root, 'index.html');
  const context = [goalSpec?.title, goalSpec?.goal, goalSpec?.rawMarkdown,
    ...(goalSpec?.constraints ?? [])].filter(Boolean).join(' ').toLowerCase();
  const webIntent = /网页|网站|web端|web app|website|browser|浏览器|前端|react|vue|vite/.test(context);
  const hasPackage = existsSync(packagePath);
  if (!hasPackage && !webIntent && !existsSync(htmlPath) &&
      !existsSync(join(root, 'vite.config.ts'))) return [];
  const diagnostics: ProjectIntegrityDiagnostic[] = [];
  let manifest: {dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown>;
    peerDependencies?: Record<string, unknown>; optionalDependencies?: Record<string, unknown>;
    scripts?: Record<string, unknown>} = {};
  if (hasPackage) {
    try {
      manifest = JSON.parse(readFileSync(packagePath, 'utf8')) as typeof manifest;
    } catch (error) {
      return [{
        category: 'manifest_invalid', path: 'package.json',
        message: `package.json 不是有效 JSON：${error instanceof Error ? error.message : String(error)}。请修复原文件，不要通过重装依赖绕过。`,
      }];
    }
  } else {
    addDiagnostic(diagnostics, {
      category: 'manifest_missing', path: 'package.json',
      message: '检测到 Web 工程需求但缺少 package.json。请依据现有源码和技术栈补齐依赖与 dev/build/test 脚本。',
    });
  }
  const scripts = manifest.scripts ?? {};
  const webProject = existsSync(htmlPath) || existsSync(join(root, 'vite.config.ts')) ||
    webIntent ||
    Object.values(scripts).some(value => typeof value === 'string' && /\bvite\b/.test(value));
  if (!webProject) return diagnostics;

  if (!existsSync(htmlPath)) {
    addDiagnostic(diagnostics, {
      category: 'entry_missing', path: 'index.html',
      message: '检测到 Web 工程配置，但项目根目录缺少 index.html，Vite 等浏览器构建工具无法确定 HTML 入口。',
    });
  } else {
    const html = readFileSync(htmlPath, 'utf8');
    for (const link of html.matchAll(/<link\b([^>]*)>/gi)) {
      const attrs = link[1] ?? '';
      if (!/rel\s*=\s*["']stylesheet["']/i.test(attrs)) continue;
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      if (!href || /^(?:https?:|data:|\/\/)/i.test(href)) continue;
      const rawStylePath = href.split(/[?#]/)[0]!;
      const stylePath = rawStylePath.startsWith('/') ? rawStylePath.slice(1) :
        rawStylePath.startsWith('./') ? rawStylePath.slice(2) : rawStylePath;
      const absoluteStylePath = safeFile(root, stylePath);
      if (!absoluteStylePath || !existsSync(absoluteStylePath)) {
        addDiagnostic(diagnostics, {
          category: 'style_missing', path: 'index.html', relatedPath: href,
          message: `HTML 样式表 ${href} 无法解析，请补齐样式文件或修正链接。`,
        });
      }
    }
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>/gi)];
    const moduleScripts = scriptTags.filter(match => /type\s*=\s*["']module["']/i.test(match[1] ?? ''));
    if (moduleScripts.length === 0) {
      addDiagnostic(diagnostics, {
        category: 'entry_undefined', path: 'index.html',
        message: 'index.html 未声明 type="module" 的应用入口脚本。请确认唯一的浏览器启动入口，并让 HTML 指向真实文件。',
      });
    }
    for (const tag of moduleScripts) {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag[1] ?? '')?.[1];
      if (!src) {
        addDiagnostic(diagnostics, {
          category: 'entry_undefined', path: 'index.html',
          message: 'index.html 中存在没有 src 的 module script；请明确应用入口文件。',
        });
        continue;
      }
      const rawEntryPath = src.split(/[?#]/)[0]!;
      const entryPath = rawEntryPath.startsWith('./') ? rawEntryPath.slice(2) :
        rawEntryPath.startsWith('/') ? rawEntryPath.slice(1) : rawEntryPath;
      const absolute = safeFile(root, entryPath);
      if (!absolute || !existsSync(absolute) || !lstatSync(absolute).isFile()) {
        addDiagnostic(diagnostics, {
          category: 'entry_missing', path: entryPath,
          relatedPath: 'index.html',
          message: `HTML 入口引用 ${src}，但对应文件不存在。请结合现有 src/index.ts、src/main.tsx 等实现确认架构后，修正引用或补齐真正的挂载入口；不要盲目创建重复入口。`,
        });
      }
      else if (/\.(tsx|jsx)$/.test(entryPath) &&
          (declaredReactPackage(manifest))) {
        const entrySource = readFileSync(absolute, 'utf8');
        if (!/(?:createRoot|hydrateRoot|ReactDOM\.render)\s*\(/.test(entrySource)) {
          addDiagnostic(diagnostics, {
            category: 'architecture_conflict', path: entryPath,
            relatedPath: 'index.html',
            message: 'React/TSX HTML 入口未发现 createRoot、hydrateRoot 或 ReactDOM.render 挂载调用。请检查 React 页面与实际运行入口是否属于同一套架构，避免只生成 App.tsx 却没有 React 挂载逻辑。',
          });
        } else {
          const mountId = /getElementById\(\s*['"]([^'"]+)['"]\s*\)/.exec(entrySource)?.[1];
          if (mountId && !html.includes(`id="${mountId}"`) && !html.includes(`id='${mountId}'`)) {
            addDiagnostic(diagnostics, {
              category: 'architecture_conflict', path: entryPath,
              relatedPath: 'index.html',
              message: `React 入口尝试挂载到 #${mountId}，但 index.html 中不存在对应 DOM 容器。`,
            });
          }
        }
      }
    }
  }

  const files = listSourceFiles(root);
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {}),
  ]);
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    const importPattern = /(?:\bimport\s+(?:[^'";]*?\s+from\s*)?|\bexport\s+[^'";]*?\s+from\s*|\bimport\s*\(|\brequire\s*\()(['"])([^'"]+)\1/g;
    for (const match of source.matchAll(importPattern)) {
      const specifier = match[2] ?? '';
      if (specifier.startsWith('.') || specifier.startsWith('/') ||
          specifier.startsWith('@/') || specifier.startsWith('~/')) {
        const resolved = resolveLocalImport(root, file, specifier);
        if (!resolved) {
          const css = /\.(css|scss|sass)(?:$|\?)/i.test(specifier);
          addDiagnostic(diagnostics, {
            category: css ? 'style_missing' : 'import_missing',
            path: file,
            relatedPath: specifier,
            message: css
              ? `样式导入 ${specifier} 无法解析。请补齐真实样式文件或修正导入路径。`
              : `本地模块导入 ${specifier} 无法解析。请检查路径、文件扩展名、大小写及 index 模块，不要重复安装 npm 依赖。`,
          });
        }
      } else {
        const name = packageName(specifier);
        if (name && !declared.has(name)) {
          addDiagnostic(diagnostics, {
            category: 'dependency_missing', path: file, relatedPath: name,
            message: `源码直接导入外部包 ${name}，但 package.json 未声明该依赖。请核对技术栈并补齐依赖清单及锁文件。`,
          });
        }
      }
    }
  }
  inspectImportExportContracts(root, files, diagnostics);
  return diagnostics;
}

export function formatProjectIntegrityDiagnostics(
  diagnostics: readonly ProjectIntegrityDiagnostic[],
): string {
  return diagnostics.map(item => `[PROJECT_INTEGRITY] ${JSON.stringify(item)}`).join('\n');
}

function resolveDiagnosticImportPath(importer: string, specifier: string): string | null {
  const clean = specifier.split(/[?#]/)[0] ?? '';
  if (!clean) return null;
  if (clean.startsWith('@/') || clean.startsWith('~/')) {
    return normalizeProjectPath(pathPosix.join('src', clean.slice(2)));
  }
  if (clean.startsWith('/')) return normalizeProjectPath(clean.slice(1));
  if (clean.startsWith('.')) {
    return normalizeProjectPath(pathPosix.join(pathPosix.dirname(importer), clean));
  }
  return null;
}

function diagnosticPathVariants(path: string): string[] {
  const extension = extname(path).toLowerCase();
  const substitutions: Record<string, string[]> = {
    '.js': ['.ts', '.tsx'],
    '.jsx': ['.tsx', '.ts'],
    '.mjs': ['.mts'],
    '.cjs': ['.cts'],
  };
  if (!extension) {
    // Extensionless imports such as "./App" must route to the owner of
    // App.tsx/App.jsx, not only to the importer whose path was diagnosed.
    return [path, ...['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts'].map(ext => path + ext)];
  }
  return [path, ...(substitutions[extension] ?? []).map(
    candidate => path.slice(0, -extension.length) + candidate,
  )];
}

function scopeMatches(scope: string, path: string): boolean {
  const normalizedPath = normalizeProjectPath(path);
  const normalized = normalizedPath.startsWith('./') ? normalizedPath.slice(2) : normalizedPath;
  const normalizedScope = normalizeProjectPath(scope);
  const pattern = normalizedScope.startsWith('./') ? normalizedScope.slice(2) : normalizedScope;
  if (pattern === '**' || pattern === normalized) return true;
  if (pattern.endsWith('/**')) return normalized.startsWith(pattern.slice(0, -2));
  if (pattern.startsWith('*.')) return normalized.endsWith(pattern.slice(1));
  return false;
}

export function selectProjectRepairNodes(
  nodes: readonly GraphNode[],
  diagnosticOutput: string,
): GraphNode[] {
  const paths = new Set<string>();
  for (const line of diagnosticOutput.split('\n')) {
    const marker = line.match(/\[PROJECT_INTEGRITY\]\s+(\{.*\})/);
    if (marker) {
      try {
        const item = JSON.parse(marker[1]!) as {category?: string; path?: string; relatedPath?: string};
        if (item.path) paths.add(normalizeProjectPath(item.path));
        if (item.category === 'dependency_missing') paths.add('package.json');
        if (item.path && item.relatedPath) {
          const resolvedTarget = resolveDiagnosticImportPath(item.path, item.relatedPath);
          if (resolvedTarget) {
            for (const candidate of diagnosticPathVariants(resolvedTarget)) paths.add(candidate);
          }
        }
        if (item.relatedPath && (item.relatedPath.startsWith('.') || item.relatedPath.includes('/'))) {
          paths.add(normalizeProjectPath(item.relatedPath));
        }
      } catch { /* ignore malformed diagnostic lines */ }
    }
    for (const match of line.matchAll(/(?:^|[\s("'\/])((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/gim)) {
      paths.add(normalizeProjectPath(match[1]!));
    }
    const rootFile = /\b(index\.html|package\.json|tsconfig\.json|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)(?::|\()/i.exec(line)?.[1];
    if (rootFile) paths.add(rootFile);
    const viteImport = /Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/i.exec(line);
    if (viteImport?.[2]) paths.add(viteImport[2]);
  }
  const candidates = nodes.filter(node =>
    node.code.startsWith('P2.') &&
    (node.executorKind === 'agent' || node.executorKind === 'agent-coder') &&
    node.status === 'succeeded' && node.fileScope.length > 0,
  );
  const scored = candidates.map(node => {
    const matching = node.fileScope.filter(scope => [...paths].some(path => scopeMatches(scope, path)));
    return {node, score: matching.reduce((best, scope) => Math.max(best, scope.length), 0)};
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score ||
    a.node.code.localeCompare(b.node.code));
  if (scored.length > 0) return scored.map(item => item.node);
  const fallback = candidates.find(node => node.fileScope.some(scope =>
    ['package.json', 'index.html', 'src/main.ts', 'src/main.tsx'].includes(scope))) ??
    candidates.find(node => /integrat|scaffold|frontend|前端|脚手架|集成/i.test(
      [node.title, node.assignedRole, node.planningRationale].join(' '))) ??
    candidates[0];
  return fallback ? [fallback] : [];
}

export function selectProjectRepairNode(
  nodes: readonly GraphNode[],
  diagnosticOutput: string,
): GraphNode | undefined {
  return selectProjectRepairNodes(nodes, diagnosticOutput)[0];
}
