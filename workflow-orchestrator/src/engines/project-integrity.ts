import {existsSync, lstatSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, extname, join, normalize, relative, resolve, sep} from 'node:path';
import type {GraphNode, GoalSpec} from '../shared/types.ts';

export interface ProjectIntegrityDiagnostic {
  readonly category: 'manifest_invalid' | 'manifest_missing' | 'entry_missing' | 'entry_undefined' |
    'import_missing' | 'dependency_missing' | 'style_missing' | 'architecture_conflict' | 'design_token_missing' | 'config_invalid';
  readonly path: string;
  readonly relatedPath?: string;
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


function parseJsonc(source: string): Record<string, unknown> {
  let out = '', quoted = false, escaped = false;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i]!, n = source[i + 1];
    if (quoted) { out += c; if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') { quoted = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < source.length && source[i] !== '\n') i += 1; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) { if (source[i] === '\n') out += '\n'; i += 1; } i += 1; continue; }
    out += c;
  }
  let clean = ''; quoted = false; escaped = false;
  for (let i = 0; i < out.length; i += 1) {
    const c = out[i]!;
    if (quoted) { clean += c; if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') { quoted = true; clean += c; continue; }
    if (c === ',') { let j = i + 1; while (/\s/.test(out[j] ?? '')) j += 1; if (out[j] === '}' || out[j] === ']') continue; }
    clean += c;
  }
  const value: unknown = JSON.parse(clean);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('根配置必须是对象');
  return value as Record<string, unknown>;
}
function typeReferencePackage(name: string): string | null {
  const known: Record<string, string> = {node: '@types/node', jest: '@types/jest', mocha: '@types/mocha', chai: '@types/chai'};
  return known[name] ?? (name.startsWith('@types/') ? name : packageName(name));
}
function inspectTypeScriptConfig(root: string, declared: ReadonlySet<string>, diagnostics: ProjectIntegrityDiagnostic[]): void {
  const rootConfig = join(root, 'tsconfig.json');
  if (!existsSync(rootConfig)) return;
  const visited = new Set<string>();
  const typeRoots: Array<{path: string; roots: unknown[]}> = [];
  const packageExtends: string[] = [];
  const visit = (configPath: string): Record<string, unknown> => {
    const absolute = resolve(configPath);
    if (visited.has(absolute)) throw new Error('tsconfig extends 循环引用');
    visited.add(absolute);
    const config = parseJsonc(readFileSync(absolute, 'utf8'));
    const options = config.compilerOptions && typeof config.compilerOptions === 'object' && !Array.isArray(config.compilerOptions)
      ? config.compilerOptions as Record<string, unknown> : {};
    if (Array.isArray(options.typeRoots)) typeRoots.push({path: absolute, roots: options.typeRoots});
    let parentOptions: Record<string, unknown> = {};
    if (typeof config.extends === 'string' && config.extends.trim()) {
      const ext = config.extends;
      if (ext.startsWith('.') || ext.startsWith('/')) {
        const base = resolve(absolute, '..', ext);
        const parent = [base, base + '.json', join(base, 'tsconfig.json')].find(p => existsSync(p) && lstatSync(p).isFile());
        if (!parent) addDiagnostic(diagnostics, {category: 'config_invalid', path: relative(root, absolute).replace(/\\/g, '/'),
          relatedPath: ext, message: 'tsconfig extends 本地配置不存在：' + ext});
        else parentOptions = visit(parent);
      } else { const pkg = packageName(ext); if (pkg) packageExtends.push(pkg); }
    }
    return {...parentOptions, ...options};
  };
  let options: Record<string, unknown>;
  try { options = visit(rootConfig); }
  catch (error) { addDiagnostic(diagnostics, {category: 'config_invalid', path: 'tsconfig.json',
    message: 'TypeScript 配置 JSONC/extends 无法解析：' + (error instanceof Error ? error.message : String(error))}); return; }
  for (const pkg of packageExtends) if (!declared.has(pkg)) addDiagnostic(diagnostics, {
    category: 'dependency_missing', path: 'tsconfig.json', relatedPath: pkg,
    message: 'tsconfig extends 外部配置包 ' + pkg + ' 未在 package.json 声明。'});
  if (options.types !== undefined && (!Array.isArray(options.types) || options.types.some(x => typeof x !== 'string'))) {
    addDiagnostic(diagnostics, {category: 'config_invalid', path: 'tsconfig.json', relatedPath: 'compilerOptions.types',
      message: 'compilerOptions.types 必须是字符串数组。'});
  } else if (Array.isArray(options.types)) for (const typeName of options.types as string[]) {
    const pkg = typeReferencePackage(typeName);
    if (pkg && !declared.has(pkg)) addDiagnostic(diagnostics, {category: 'dependency_missing',
      path: 'tsconfig.json', relatedPath: pkg,
      message: 'tsconfig compilerOptions.types 引用了 ' + typeName + '，但对应包 ' + pkg +
        ' 未在 package.json 声明。请按当前框架兼容版本补齐依赖，禁止直接安装 latest。'});
  }
  for (const item of typeRoots) for (const value of item.roots) {
    if (typeof value !== 'string') { addDiagnostic(diagnostics, {category: 'config_invalid',
      path: relative(root, item.path).replace(/\\/g, '/'), relatedPath: 'compilerOptions.typeRoots',
      message: 'compilerOptions.typeRoots 必须是字符串数组。'}); continue; }
    // node_modules type roots are populated by the later locked install; do not flag them before bootstrap.
    if (value.split(/[\\/]/).includes('node_modules')) continue;
    const absolute = resolve(item.path, '..', value), rel = relative(resolve(root), absolute);
    if (rel === '..' || rel.startsWith('..' + sep) || !existsSync(absolute) || !lstatSync(absolute).isDirectory()) {
      addDiagnostic(diagnostics, {category: 'config_invalid', path: relative(root, item.path).replace(/\\/g, '/'),
        relatedPath: value, message: 'compilerOptions.typeRoots 路径不存在或超出工程目录：' + value});
    }
  }
}

function addDiagnostic(
  diagnostics: ProjectIntegrityDiagnostic[],
  item: ProjectIntegrityDiagnostic,
): void {
  if (!diagnostics.some(existing => existing.category === item.category &&
      existing.path === item.path && existing.relatedPath === item.relatedPath)) diagnostics.push(item);
}

export function inspectProjectStructure(
  worktreePath: string,
  goalSpec?: GoalSpec,
): ProjectIntegrityDiagnostic[] {
  const root = resolve(worktreePath);
  const packagePath = join(root, 'package.json');
  const htmlPath = join(root, 'index.html');
  const blueprint = goalSpec?.engineeringBlueprint;
  const staticNoBuild = blueprint?.productType === 'static_web' &&
    blueprint.architecture.buildTool === 'none' && blueprint.architecture.packageManager === 'none';
  const context = [goalSpec?.title, goalSpec?.goal, goalSpec?.rawMarkdown,
    ...(goalSpec?.constraints ?? [])].filter(Boolean).join(' ').toLowerCase();
  const webIntent = blueprint
    ? ['static_web', 'lightweight_app', 'complex_web', 'fullstack_app'].includes(blueprint.productType)
    : /网页|网站|web端|web app|website|browser|浏览器|前端|react|vue|vite/.test(context);
  const hasPackage = existsSync(packagePath);
  if (!hasPackage && !webIntent && !existsSync(htmlPath) &&
      !existsSync(join(root, 'vite.config.ts'))) return [];
  const diagnostics: ProjectIntegrityDiagnostic[] = [];
  if (staticNoBuild && hasPackage) addDiagnostic(diagnostics, {
    category: 'architecture_conflict', path: 'package.json',
    message: '已确认蓝图为无构建工具的静态网页，但工程中出现 package.json。请确认是否误套用了 Node/Vite 模板；除非先更新蓝图，否则不要依赖包管理器。',
  });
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
  } else if (!staticNoBuild) {
    addDiagnostic(diagnostics, {
      category: 'manifest_missing', path: 'package.json',
      message: '当前工程蓝图要求包管理/构建工程，但缺少 package.json。请按已确认蓝图补齐，不得自行更换技术栈。',
    });
  }
  const scripts = manifest.scripts ?? {};
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {}),
  ]);
  inspectTypeScriptConfig(root, declared, diagnostics);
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
    const entryScripts = staticNoBuild ? scriptTags.filter(match => /\bsrc\s*=\s*["'][^"']+["']/i.test(match[1] ?? '')) : moduleScripts;
    if (entryScripts.length === 0 && !staticNoBuild) {
      addDiagnostic(diagnostics, {
        category: 'entry_undefined', path: 'index.html',
        message: 'index.html 未声明 type="module" 的应用入口脚本。请确认唯一的浏览器启动入口，并让 HTML 指向真实文件。',
      });
    }
    for (const tag of entryScripts) {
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
        // Prefer an existing conventional bootstrap over asking an Agent to
        // create a duplicate entry. The candidate is evidence, not an automatic
        // replacement: the repair Agent must inspect whether it actually mounts UI.
        const candidatePaths = [
          'src/main.tsx', 'src/main.ts', 'src/index.tsx', 'src/index.ts',
          'src/main.jsx', 'src/main.js', 'src/index.jsx', 'src/index.js',
        ].filter(candidate => {
          const candidateAbsolute = safeFile(root, candidate);
          try { return Boolean(candidateAbsolute && lstatSync(candidateAbsolute).isFile()); } catch { return false; }
        });
        addDiagnostic(diagnostics, {
          category: 'entry_missing', path: entryPath,
          relatedPath: 'index.html',
          ...(candidatePaths.length > 0 ? {candidatePaths} : {}),
          message: `HTML 入口引用 ${src}，但对应文件不存在。${candidatePaths.length > 0
            ? `发现现有候选入口：${candidatePaths.join(', ')}。必须先检查其是否真正挂载应用，再决定修正 index.html 引用或补齐入口。`
            : '未发现常见入口文件；请检查现有应用组件与构建配置后补齐唯一真实挂载入口。'} 不要盲目创建重复入口。`,
        });
      }
      else if (!staticNoBuild && /\.(tsx|jsx)$/.test(entryPath) &&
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

  if (blueprint) for (const file of blueprint.files) {
    const absolute = safeFile(root, file.path);
    if (!absolute || (file.required && !existsSync(absolute))) {
      addDiagnostic(diagnostics, {
        category: 'entry_missing', path: file.path,
        message: `工程蓝图要求的${file.path}不存在或超出工程根目录（模块 ${file.ownerModuleId}）。请由对应文件所有者补齐合法的工程内文件，不得创建替代目录结构。`,
      });
    }
  }

  const files = listSourceFiles(root);
  if (blueprint?.designSystem.colorTokens.length) {
    const styles = files.filter(file => /\.(?:css|scss|sass)$/i.test(file))
      .map(file => readFileSync(join(root, file), 'utf8'));
    for (const token of blueprint.designSystem.colorTokens) {
      const tokenName = token.split(':', 1)[0]?.trim();
      if (tokenName && !styles.some(source => source.includes(tokenName))) {
        addDiagnostic(diagnostics, {
          category: 'design_token_missing', path: 'engineeringBlueprint.designSystem.colorTokens',
          relatedPath: tokenName,
          message: `设计系统要求颜色 Token ${tokenName}，但 CSS/SCSS 样式文件中没有对应自定义属性声明。请在共享样式入口定义并让组件引用该 Token。`,
        });
      }
    }
  }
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
  return diagnostics;
}

export function formatProjectIntegrityDiagnostics(
  diagnostics: readonly ProjectIntegrityDiagnostic[],
): string {
  return diagnostics.map(item => `[PROJECT_INTEGRITY] ${JSON.stringify(item)}`).join('\n');
}

function scopeMatches(scope: string, path: string): boolean {
  const normalizedPath = path.replaceAll('\\\\', '/');
  const normalized = normalizedPath.startsWith('./') ? normalizedPath.slice(2) : normalizedPath;
  const normalizedScope = scope.replaceAll('\\\\', '/');
  const pattern = normalizedScope.startsWith('./') ? normalizedScope.slice(2) : normalizedScope;
  if (pattern === '**' || pattern === normalized) return true;
  // Support **/ at the root as well as nested paths (e.g. **/*.setup.ts).
  let expression = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { expression += '(?:.*/)?'; i += 2; }
      else { expression += '.*'; i += 1; }
    } else if (char === '*') expression += '[^/]*';
    else if ('.+^$()|[]\\\\'.includes(char)) expression += '\\\\' + char;
    else expression += char;
  }
  return new RegExp(expression + '$').test(normalized);
}

/** Resolve a module named by a TypeScript diagnostic to its owning source paths. */
function addReferencedModulePaths(paths: Set<string>, sourcePath: string, specifier: string): void {
  let basePath: string;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    basePath = normalize(join(dirname(sourcePath), specifier)).replaceAll('\\', '/');
  } else if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    basePath = normalize(join('src', specifier.slice(2))).replaceAll('\\', '/');
  } else return;
  paths.add(basePath);
  if (extname(basePath)) return;
  for (const extension of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.d.ts']) paths.add(basePath + extension);
  for (const extension of ['.ts', '.tsx', '.js', '.jsx']) paths.add(join(basePath, 'index' + extension).replaceAll('\\', '/'));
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
        const item = JSON.parse(marker[1]!) as {category?: string; path?: string; relatedPath?: string; candidatePaths?: string[]};
        if (item.path) paths.add(item.path);
        for (const candidate of item.candidatePaths ?? []) paths.add(candidate);
        if (item.category === 'dependency_missing') {
          // The importer is not the only owner: the package manifest must be
          // edited by its own module so the declared dependency can be added.
          paths.add('package.json');
        }
        if (item.relatedPath && (item.relatedPath.startsWith('.') || item.relatedPath.includes('/'))) {
          paths.add(item.relatedPath);
          if (item.path && item.relatedPath.startsWith('.')) {
            const resolvedImport = normalize(join(dirname(item.path), item.relatedPath)).replaceAll('\\', '/');
            paths.add(resolvedImport);
          }
        }
      } catch { /* ignore malformed diagnostic lines */ }
    }
    for (const match of line.matchAll(/(?:^|[\s("'\/])((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/gim)) {
      paths.add(match[1]!);
    }
    const diagnosticPath = /((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/i.exec(line)?.[1];
    if (diagnosticPath) paths.add(diagnosticPath);
    if (diagnosticPath) {
      const missingModule = /Cannot find module ['"]([^'"]+)['"]/i.exec(line)?.[1];
      const exportModule = /Module\s+['"](?:"([^"]+)"|'([^']+)')['"]\s+(?:has no exported member|declares\b)/i.exec(line);
      const specifier = missingModule ?? exportModule?.[1] ?? exportModule?.[2];
      if (specifier) addReferencedModulePaths(paths, diagnosticPath, specifier);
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
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  if (scored.length > 0) return scored.map(item => item.node);
  const fallback = candidates.filter(node => node.fileScope.some(scope =>
    ['package.json', 'index.html', 'src/main.ts', 'src/main.tsx'].includes(scope)));
  if (fallback.length > 0) return fallback;
  const integration = candidates.filter(node => /integrat|scaffold|frontend|前端|脚手架|集成/i.test(
    [node.title, node.assignedRole, node.planningRationale].join(' ')));
  return integration.length > 0 ? integration : candidates;
}

/** Backward-compatible single-owner selector for callers that need one node. */
export function selectProjectRepairNode(
  nodes: readonly GraphNode[], diagnosticOutput: string,
): GraphNode | undefined {
  return selectProjectRepairNodes(nodes, diagnosticOutput)[0];
}
).test(normalized);
}

/** Resolve a module named by a TypeScript diagnostic to its owning source paths. */
function addReferencedModulePaths(paths: Set<string>, sourcePath: string, specifier: string): void {
  let basePath: string;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    basePath = normalize(join(dirname(sourcePath), specifier)).replaceAll('\\', '/');
  } else if (specifier.startsWith('@/') || specifier.startsWith('~/')) {
    basePath = normalize(join('src', specifier.slice(2))).replaceAll('\\', '/');
  } else return;
  paths.add(basePath);
  if (extname(basePath)) return;
  for (const extension of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.d.ts']) paths.add(basePath + extension);
  for (const extension of ['.ts', '.tsx', '.js', '.jsx']) paths.add(join(basePath, 'index' + extension).replaceAll('\\', '/'));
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
        const item = JSON.parse(marker[1]!) as {category?: string; path?: string; relatedPath?: string; candidatePaths?: string[]};
        if (item.path) paths.add(item.path);
        for (const candidate of item.candidatePaths ?? []) paths.add(candidate);
        if (item.category === 'dependency_missing') {
          // The importer is not the only owner: the package manifest must be
          // edited by its own module so the declared dependency can be added.
          paths.add('package.json');
        }
        if (item.relatedPath && (item.relatedPath.startsWith('.') || item.relatedPath.includes('/'))) {
          paths.add(item.relatedPath);
          if (item.path && item.relatedPath.startsWith('.')) {
            const resolvedImport = normalize(join(dirname(item.path), item.relatedPath)).replaceAll('\\', '/');
            paths.add(resolvedImport);
          }
        }
      } catch { /* ignore malformed diagnostic lines */ }
    }
    for (const match of line.matchAll(/(?:^|[\s("'\/])((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/gim)) {
      paths.add(match[1]!);
    }
    const diagnosticPath = /((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/i.exec(line)?.[1];
    if (diagnosticPath) paths.add(diagnosticPath);
    if (diagnosticPath) {
      const missingModule = /Cannot find module ['"]([^'"]+)['"]/i.exec(line)?.[1];
      const exportModule = /Module\s+['"](?:"([^"]+)"|'([^']+)')['"]\s+(?:has no exported member|declares\b)/i.exec(line);
      const specifier = missingModule ?? exportModule?.[1] ?? exportModule?.[2];
      if (specifier) addReferencedModulePaths(paths, diagnosticPath, specifier);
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
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  if (scored.length > 0) return scored.map(item => item.node);
  const fallback = candidates.filter(node => node.fileScope.some(scope =>
    ['package.json', 'index.html', 'src/main.ts', 'src/main.tsx'].includes(scope)));
  if (fallback.length > 0) return fallback;
  const integration = candidates.filter(node => /integrat|scaffold|frontend|前端|脚手架|集成/i.test(
    [node.title, node.assignedRole, node.planningRationale].join(' ')));
  return integration.length > 0 ? integration : candidates;
}

/** Backward-compatible single-owner selector for callers that need one node. */
export function selectProjectRepairNode(
  nodes: readonly GraphNode[], diagnosticOutput: string,
): GraphNode | undefined {
  return selectProjectRepairNodes(nodes, diagnosticOutput)[0];
}
