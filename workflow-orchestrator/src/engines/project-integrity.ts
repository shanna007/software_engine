import {existsSync, lstatSync, readFileSync, readdirSync} from 'node:fs';
import {extname, join, relative, resolve, sep} from 'node:path';
import type {GraphNode, GoalSpec} from '../shared/types.ts';

export interface ProjectIntegrityDiagnostic {
  readonly category: 'manifest_invalid' | 'manifest_missing' | 'entry_missing' | 'entry_undefined' |
    'import_missing' | 'export_missing' | 'dependency_missing' | 'style_missing' | 'architecture_conflict';
  readonly path: string;
  readonly relatedPath?: string;
  readonly targetPath?: string;
  readonly candidatePaths?: readonly string[];
  readonly message: string;
}

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.css', '.scss', '.sass', '.vue', '.svelte'];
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

function resolveLocalImport(root: string, importer: string, specifier: string): string | null {
  const aliasPath = specifier.startsWith('@/') || specifier.startsWith('~/')
    ? join('src', specifier.slice(2))
    : specifier;
  const normalized = aliasPath.startsWith('/')
    ? aliasPath.slice(1)
    : aliasPath.startsWith('src/')
      ? aliasPath
      : join(importer, '..', aliasPath).replace(/\\/g, '/');
  const base = safeFile(root, normalized);
  if (!base) return null;
  const candidates = [base, ...RESOLVABLE_EXTENSIONS.map(ext => base + ext),
    ...RESOLVABLE_EXTENSIONS.map(ext => join(base, 'index' + ext))];
  return candidates.find(candidate => {
    try { return lstatSync(candidate).isFile(); } catch { return false; }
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

function moduleExports(source: string): {defaultExport: boolean; named: Set<string>; hasStarReExport: boolean} {
  const named = new Set<string>();
  let defaultExport = /\bexport\s+default\b/.test(source);
  const hasStarReExport = /\bexport\s+\*\s+from\s*['"]/.test(source);
  for (const match of source.matchAll(/\bexport\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) {
    named.add(match[1]!);
  }
  for (const match of source.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
    for (const item of (match[1] ?? '').split(',')) {
      const parts = item.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
      const exported = (parts[1] ?? parts[0] ?? '').trim();
      if (exported === 'default') defaultExport = true;
      else if (exported) named.add(exported);
    }
  }
  return {defaultExport, named, hasStarReExport};
}

function inspectImportExportContract(root: string, importer: string, matchText: string, specifier: string, resolvedPath: string): ProjectIntegrityDiagnostic[] {
  if (!/\.(?:[cm]?[jt]sx?)$/i.test(resolvedPath)) return [];
  const clause = /^\s*import\s+(?!\()([\s\S]*?)\s+from\s*['"][^'"]+['"]/.exec(matchText)?.[1]?.trim();
  if (!clause || clause.startsWith('type ')) return [];
  const exports = moduleExports(readFileSync(resolvedPath, 'utf8'));
  if (exports.hasStarReExport) return [];
  const diagnostics: ProjectIntegrityDiagnostic[] = [];
  const namedClause = /\{([^}]+)\}/.exec(clause)?.[1];
  if (namedClause) {
    for (const raw of namedClause.split(',')) {
      const imported = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]?.trim();
      if (!imported || imported === 'type' || exports.named.has(imported) || (imported === 'default' && exports.defaultExport)) continue;
      diagnostics.push({
        category: 'export_missing', path: importer, relatedPath: specifier,
        targetPath: relative(root, resolvedPath).replace(/\\\\/g, '/'),
        message: '模块 ' + specifier + ' 未提供命名导出 ' + imported + '，但当前文件正在导入该名称。请统一 import/export 契约；不要仅修改一侧。',
      });
    }
  }
  const defaultClause = clause.split('{')[0]?.trim().replace(/,$/, '').trim() ?? '';
  if (defaultClause && !defaultClause.startsWith('*') && /^[A-Za-z_$][\w$]*$/.test(defaultClause) && !exports.defaultExport) {
    diagnostics.push({
      category: 'export_missing', path: importer, relatedPath: specifier,
      targetPath: relative(root, resolvedPath).replace(/\\\\/g, '/'),
      message: '模块 ' + specifier + ' 未提供 default export，但当前文件正在以默认导入 ' + defaultClause + ' 引用它。请统一 import/export 契约。',
    });
  }
  return diagnostics;
}

function addDiagnostic(
  diagnostics: ProjectIntegrityDiagnostic[],
  item: ProjectIntegrityDiagnostic,
): void {
  if (!diagnostics.some(existing => existing.category === item.category &&
      existing.path === item.path && existing.relatedPath === item.relatedPath &&
      existing.targetPath === item.targetPath && existing.message === item.message)) diagnostics.push(item);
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
        const candidatePaths = [
          'src/main.tsx', 'src/main.ts', 'src/index.tsx', 'src/index.ts',
          'src/main.jsx', 'src/main.js', 'src/index.jsx', 'src/index.js',
          'main.tsx', 'main.ts', 'index.tsx', 'index.ts',
        ].filter(candidate => {
          const absoluteCandidate = safeFile(root, candidate);
          if (!absoluteCandidate) return false;
          try { return lstatSync(absoluteCandidate).isFile(); } catch { return false; }
        });
        addDiagnostic(diagnostics, {
          category: 'entry_missing', path: entryPath,
          relatedPath: 'index.html',
          candidatePaths,
          message: `HTML 入口引用 ${src}，但对应文件不存在。${candidatePaths.length
            ? `已发现可核对的入口候选：${candidatePaths.join(', ')}。`
            : '未发现现成入口候选。'}请优先核对现有入口的挂载逻辑，再修正 HTML 引用或补齐真正的挂载入口；不要盲目创建重复入口。`,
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
        } else {
          for (const diagnostic of inspectImportExportContract(root, file, match[0], specifier, resolved)) {
            addDiagnostic(diagnostics, diagnostic);
          }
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
  return diagnostics;
}

export function formatProjectIntegrityDiagnostics(
  diagnostics: readonly ProjectIntegrityDiagnostic[],
): string {
  return diagnostics.map(item => `[PROJECT_INTEGRITY] ${JSON.stringify(item)}`).join('\n');
}

function normalizeRepairPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').toLowerCase();
}

function scopeMatches(scope: string, path: string): boolean {
  const candidate = normalizeRepairPath(path);
  const pattern = normalizeRepairPath(scope);
  if (!candidate || !pattern) return false;
  if (pattern === '**' || pattern === candidate) return true;
  if (pattern.endsWith('/**')) return candidate.startsWith(pattern.slice(0, -2));
  if (pattern.startsWith('**/')) return candidate.endsWith(pattern.slice(3));
  if (!pattern.includes('*')) return false;

  const parts = pattern.split('*');
  let offset = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    if (!part) continue;
    const found = candidate.indexOf(part, offset);
    if (found < 0 || (index === 0 && !pattern.startsWith('*') && found !== 0)) return false;
    offset = found + part.length;
  }
  return pattern.endsWith('*') || offset === candidate.length;
}

/**
 * Route every distinct failing file to its most specific completed P2 owner.
 * A diagnostic batch may require several independent owners.
 */
export function selectProjectRepairNodes(
  nodes: readonly GraphNode[],
  diagnosticOutput: string,
): GraphNode[] {
  const paths = new Set<string>();
  for (const line of diagnosticOutput.split('\n')) {
    const marker = line.match(/\[PROJECT_INTEGRITY\]\s+(\{.*\})/);
    if (marker) {
      try {
        const item = JSON.parse(marker[1]!) as {
          path?: string; relatedPath?: string; targetPath?: string; candidatePaths?: string[]; category?: string;
        };
        if (item.category !== 'dependency_missing' && item.path) paths.add(item.path);
        if (item.targetPath) paths.add(item.targetPath);
        for (const candidate of item.candidatePaths ?? []) paths.add(candidate);
        if (item.relatedPath && item.relatedPath.includes('/') && !item.relatedPath.startsWith('./')) {
          paths.add(item.relatedPath);
        }
        if (item.category === 'dependency_missing' || item.category === 'manifest_invalid' ||
            item.category === 'manifest_missing') {
          // The missing package is fixed in the dependency manifest/lockfile,
          // not by rewriting the importing test or source file.
          paths.add('package.json');
          paths.add('package-lock.json');
        }
        if (item.category === 'entry_missing' || item.category === 'entry_undefined') paths.add('index.html');
      } catch { /* ignore malformed diagnostic lines */ }
    }
    for (const match of line.matchAll(/(?:^|[\s("'\/])((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/gim)) {
      paths.add(match[1]!);
    }
    const rootFile = /\b(index\.html|package\.json|package-lock\.json|tsconfig\.json|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)(?::|\()/i.exec(line)?.[1];
    if (rootFile) paths.add(rootFile);
    const viteImport = /Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/i.exec(line);
    if (viteImport?.[2]) paths.add(viteImport[2]);
  }

  const candidates = nodes.filter(node =>
    node.code.startsWith('P2.') &&
    (node.executorKind === 'agent' || node.executorKind === 'agent-coder') &&
    node.status === 'succeeded' && node.fileScope.length > 0,
  );
  if (candidates.length === 0) return [];

  const selected = new Map<string, GraphNode>();
  const fallback = candidates.find(node => node.fileScope.some(scope =>
    ['package.json', 'package-lock.json', 'index.html', 'src/main.ts', 'src/main.tsx'].includes(normalizeRepairPath(scope)))) ??
    candidates.find(node => /integrat|scaffold|frontend|前端|脚手架|集成/i.test(
      [node.title, node.assignedRole, node.planningRationale].join(' ')));

  for (const path of paths) {
    const scored = candidates.map(node => {
      const matching = node.fileScope.filter(scope => scopeMatches(scope, path))
        .map(scope => normalizeRepairPath(scope).length);
      return {node, score: matching.length ? Math.max(...matching) : 0};
    }).filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || a.node.code.localeCompare(b.node.code));
    const owner = scored[0]?.node ?? fallback;
    if (owner) selected.set(owner.id, owner);
  }

  if (selected.size > 0) return [...selected.values()];
  return fallback ? [fallback] : [candidates[0]!];
}

export function selectProjectRepairNode(
  nodes: readonly GraphNode[],
  diagnosticOutput: string,
): GraphNode | undefined {
  return selectProjectRepairNodes(nodes, diagnosticOutput)[0];
}
