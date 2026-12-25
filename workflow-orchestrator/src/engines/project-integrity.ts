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
const RESOLVABLE_EXTENSIONS = [...SOURCE_EXTENSIONS, '.d.ts', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4'];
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

function inspectDomIdContracts(
  root: string,
  html: string,
  files: readonly string[],
  diagnostics: ProjectIntegrityDiagnostic[],
): void {
  const htmlIds = [...html.matchAll(/\bid\s*=\s*(['"])([^'"]+)\1/gi)].map(match => match[2] ?? '');
  const declaredIds = new Set(htmlIds);
  for (const file of files) {
    if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(file) ||
        /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./i.test(file)) continue;
    const source = readFileSync(join(root, file), 'utf8');
    for (const match of source.matchAll(/(?:\bid\s*=\s*|\bid\s*:\s*|\.id\s*=\s*|setAttribute\s*\(\s*['"]id['"]\s*,\s*)['"]([A-Za-z][\w:.-]*)['"]/g)) {
      if (match[1]) declaredIds.add(match[1]);
    }
  }

  const duplicateIds = htmlIds.filter((id, index) => htmlIds.indexOf(id) !== index);
  for (const id of new Set(duplicateIds)) addDiagnostic(diagnostics, {
    category: 'architecture_conflict',
    path: 'index.html',
    relatedPath: id,
    message: 'HTML 中存在重复 DOM id="' + id + '"。同一页面的控件 ID 必须唯一，否则运行时可能绑定到错误控件。',
  });

  for (const file of files) {
    if (!/\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(file) ||
        /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./i.test(file)) continue;
    const source = readFileSync(join(root, file), 'utf8');
    const references = [
      ...[...source.matchAll(/\bgetElementById\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match => match[1] ?? ''),
      ...[...source.matchAll(/\bquerySelector(?:All)?\s*\(\s*['"]#([A-Za-z][\w:.-]*)['"]\s*\)/g)].map(match => match[1] ?? ''),
    ];
    for (const id of new Set(references)) {
      if (!declaredIds.has(id)) addDiagnostic(diagnostics, {
        category: 'architecture_conflict',
        path: file,
        relatedPath: id,
        message: '模块 ' + file + ' 查询 DOM #' + id +
          '，但 index.html 和可静态识别的动态 DOM 创建代码均未声明该 ID。请统一页面与运行时入口的 DOM 契约，避免 bootstrap 因空选择器提前退出。',
      });
    }
  }
}

function inspectAcceptanceTestCoverage(
  root: string,
  goalSpec: GoalSpec | undefined,
  manifest: {scripts?: Record<string, unknown>},
  hasPackage: boolean,
  files: readonly string[],
  diagnostics: ProjectIntegrityDiagnostic[],
): void {
  const criteria = goalSpec?.acceptanceCriteria?.filter(item => item.verifyCommand?.trim()) ?? [];
  if (criteria.length === 0) return;
  const testFiles = files.filter(file =>
    /(?:^|\/)(?:tests?|__tests__)(?:\/|$)|\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i.test(file),
  );
  const testSources = testFiles.map(file => ({file, source: readFileSync(join(root, file), 'utf8')}));
  for (const criterion of criteria) {
    const command = criterion.verifyCommand ?? '';
    const testScript = typeof manifest.scripts?.test === 'string' ? manifest.scripts.test : '';
    if (/\bnpm\s+test\b/.test(command) && /\bnode\s+--test\b/.test(testScript) &&
        /(?:^|\s)-t(?:\s|=)/.test(command)) {
      addDiagnostic(diagnostics, {
        category: 'config_invalid',
        path: 'package.json',
        relatedPath: 'scripts.test',
        message: criterion.code + ' 使用 Node 原生测试运行器，但 verifyCommand 使用了 Vitest/Jest 风格的 -t 参数。Node --test 应使用 --test-name-pattern，命令筛选语法必须与实际运行器一致。',
      });
    }
    if (/\bnpm\s+test\b/.test(command) && /\bvitest\b/.test(testScript) &&
        /--test-name-pattern/.test(command)) {
      addDiagnostic(diagnostics, {
        category: 'config_invalid',
        path: 'package.json',
        relatedPath: 'scripts.test',
        message: criterion.code + ' 使用 Vitest 测试运行器，却传入 Node 原生 --test-name-pattern 参数。请使用 Vitest 支持的 -t/--testNamePattern 筛选语法。',
      });
    }
    if (/\bnode\s+--test\b/.test(testScript) &&
        testSources.some(({source}) => /from\s+['"]vitest['"]/.test(source))) {
      addDiagnostic(diagnostics, {
        category: 'config_invalid',
        path: testFiles[0] ?? 'tests',
        relatedPath: 'scripts.test',
        message: 'package.json 使用 node --test，但测试文件导入了 Vitest API；测试代码与测试运行器不一致。',
      });
    }
    if (/\bvitest\b/.test(testScript) &&
        testSources.some(({source}) => /from\s+['"]node:test['"]/.test(source))) {
      addDiagnostic(diagnostics, {
        category: 'config_invalid',
        path: testFiles[0] ?? 'tests',
        relatedPath: 'scripts.test',
        message: 'package.json 使用 Vitest，但测试文件导入了 node:test API；测试代码与测试运行器不一致。',
      });
    }
    if (/\bnpm\s+test\b/.test(command) &&
        (!hasPackage || typeof manifest.scripts?.test !== 'string' || !manifest.scripts.test.trim())) {
      addDiagnostic(diagnostics, {
        category: 'config_invalid',
        path: 'package.json',
        relatedPath: 'scripts.test',
        message: criterion.code + ' 指定了 npm test 验收命令，但 package.json 未提供可执行的 scripts.test。请让验证命令与真实测试运行器保持一致。',
      });
    }
    const hasNamedTest = testSources.some(({source}) =>
      [...source.matchAll(/\b(?:test|it)\s*\(\s*(['"`])([\s\S]*?)\1/g)]
        .some(match => (match[2] ?? '').includes(criterion.code)),
    );
    if (!hasNamedTest) addDiagnostic(diagnostics, {
      category: 'architecture_conflict',
      path: testFiles[0] ?? ('tests/' + criterion.code + '.test.ts'),
      relatedPath: criterion.code,
      message: criterion.code + ' 没有对应的真实测试用例标题。每条 AC 必须出现在 test()/it() 的测试名称中，且 verifyCommand 必须能筛选并执行该用例；不能以零测试或仅有实现代码作为通过证据。',
    });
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
  const staticNoBuild = Boolean(blueprint &&
    ['static_web', 'lightweight_app'].includes(blueprint.productType) &&
    ['none', 'vanilla_html_css_js'].includes(blueprint.architecture.frontendFramework) &&
    blueprint.architecture.backendFramework === 'none' && blueprint.architecture.database === 'none' &&
    blueprint.architecture.buildTool === 'none' && blueprint.architecture.packageManager === 'none');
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
    message: '已确认蓝图为无构建工具的浏览器原生工程，但工程中出现 package.json。请确认是否误套用了 Node/Vite 模板；除非先更新蓝图，否则不要引入包管理器。',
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

    if (staticNoBuild) {
      const scriptSources = scriptTags.map(tag =>
        /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag[1] ?? '')?.[1] ?? '',
      ).filter(Boolean);
      const typescriptEntry = scriptSources.find(src => /\.tsx?(?:$|[?#])/i.test(src));
      if (typescriptEntry) {
        addDiagnostic(diagnostics, {
          category: 'architecture_conflict', path: 'index.html', relatedPath: typescriptEntry,
          message: `当前蓝图没有构建工具，但 HTML 直接加载 TypeScript 入口 ${typescriptEntry}。浏览器不会编译 .ts/.tsx；请改为浏览器可执行的 JavaScript，或先经用户确认更新蓝图并配置构建工具。`,
        });
      }
      const hasRunnableScript = scriptSources.length > 0 ||
        /<script\b[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html);
      if (!hasRunnableScript) {
        addDiagnostic(diagnostics, {
          category: 'entry_undefined', path: 'index.html',
          message: '静态网页只有空挂载容器，没有任何外部或内联可执行脚本；产品页面无法产生交互。必须提供真实浏览器入口。',
        });
      }
      const mount = /<(?:div|main|section)\b[^>]*\bid\s*=\s*["'](app|root)["'][^>]*>\s*<\/(?:div|main|section)>/i.exec(html);
      if (mount && scriptSources.length > 0) {
        const sourcePath = mount[1] ? scriptSources.find(src => !/\.tsx?(?:$|[?#])/i.test(src)) : undefined;
        const normalized = sourcePath?.split(/[?#]/)[0]?.replace(/^\.\//, '').replace(/^\//, '');
        const entryAbsolute = normalized ? safeFile(root, normalized) : null;
        const entrySource = entryAbsolute && existsSync(entryAbsolute) && lstatSync(entryAbsolute).isFile()
          ? readFileSync(entryAbsolute, 'utf8') : '';
        if (entrySource && !/(?:getElementById|querySelector|querySelectorAll|createElement|innerHTML|insertAdjacentHTML|appendChild|replaceChildren|\.mount\s*\()/i.test(entrySource)) {
          addDiagnostic(diagnostics, {
            category: 'architecture_conflict', path: normalized ?? 'index.html', relatedPath: 'index.html',
            message: '静态网页入口引用了空的 #app/#root 容器，但入口源码没有发现 DOM 查询、节点创建或挂载操作。请实现真实页面挂载，不能只交付空壳 HTML。',
          });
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

  if (blueprint?.interfaces) for (const contract of blueprint.interfaces) {
    const sourcePath = safeFile(root, contract.sourceFile);
    if (!sourcePath || !existsSync(sourcePath) || !lstatSync(sourcePath).isFile()) {
      addDiagnostic(diagnostics, {
        category: 'architecture_conflict', path: contract.sourceFile, relatedPath: contract.id,
        message: `接口 ${contract.id} 声明由模块 ${contract.providerModuleId} 在 ${contract.sourceFile} 提供，但实现文件不存在；请先核对蓝图文件清单和唯一 owner，不得在消费者模块复制一份接口实现。`,
      });
      continue;
    }
    if (['function', 'type'].includes(contract.kind) && /\.(?:ts|tsx|js|jsx|mjs)$/.test(contract.sourceFile)) {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract.name)) {
        addDiagnostic(diagnostics, {category: 'architecture_conflict', path: contract.sourceFile, relatedPath: contract.name,
          message: `接口 ${contract.id} 的函数导出名称不是合法标识符；请使用 camelCase 并同步更新所有消费者。`});
        continue;
      }
      const source = readFileSync(sourcePath, 'utf8');
      const escapedName = contract.name;
      const exportKind = contract.kind === 'type' ? '(?:interface|type|class)' : '(?:(?:async\\s+)?function|const|let|var|class)';
      const namedExport = new RegExp(`export\\s+${exportKind}\\s+${escapedName}\\b`).test(source) ||
        new RegExp(`export\\s*\\{[^}]*\\b${escapedName}\\b[^}]*\\}`).test(source);
      const objectMethod = contract.kind === 'function' && (
        new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s+\\w+[\\s\\S]{0,5000}?return\\s*\\{[\\s\\S]{0,3000}?\\b${escapedName}\\s*\\([^)]*\\)\\s*\\{`).test(source) ||
        new RegExp(`\\bexport\\s+class\\s+\\w+[\\s\\S]{0,5000}?\\b${escapedName}\\s*\\([^)]*\\)\\s*\\{`).test(source) ||
        new RegExp(`\\bexport\\s+(?:const|let)\\s+\\w+\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*\\{[\\s\\S]{0,3000}?\\b${escapedName}\\s*:\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>)`).test(source)
      );
      if (!namedExport && !objectMethod) addDiagnostic(diagnostics, {
        category: 'architecture_conflict', path: contract.sourceFile, relatedPath: contract.name,
        message: `接口 ${contract.id} 要求从 ${contract.sourceFile} 具名导出 ${contract.name}（${contract.kind}），但未发现对应导出。请统一 provider 实现与 consumer 导入名称，不要另造同义接口。`,
      });
    }
  }

  const files = listSourceFiles(root);
  if (existsSync(htmlPath)) inspectDomIdContracts(root, readFileSync(htmlPath, 'utf8'), files, diagnostics);
  inspectAcceptanceTestCoverage(root, goalSpec, manifest, hasPackage, files, diagnostics);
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
  const hasNamedExport = (source: string, name: string): boolean => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`export\\s+(?:(?:async\\s+)?function|const|let|var|class|interface|type)\\s+${escaped}\\b`).test(source) ||
      new RegExp(`export\\s*\\{[^}]*\\b${escaped}\\b[^}]*\\}`).test(source);
  };
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    const namedImportPattern = /\bimport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+(['"])([^'"]+)\2/g;
    for (const match of source.matchAll(namedImportPattern)) {
      const specifier = match[3] ?? '';
      if (!specifier.startsWith('.') && !specifier.startsWith('/') &&
          !specifier.startsWith('@/') && !specifier.startsWith('~/')) continue;
      const providerPath = resolveLocalImport(root, file, specifier);
      if (!providerPath || !/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(providerPath)) continue;
      const providerSource = readFileSync(providerPath, 'utf8');
      for (const item of (match[1] ?? '').split(',')) {
        const imported = item.trim().replace(/^type\s+/, '').split(/\s+as\s+/i)[0]?.trim();
        if (!imported || imported === 'type' || imported === '*') continue;
        if (!hasNamedExport(providerSource, imported) && !/export\s+\*\s+from/.test(providerSource)) {
          addDiagnostic(diagnostics, {
            category: 'import_missing', path: file,
            relatedPath: specifier,
            message: `模块 ${file} 从 ${specifier} 导入 ${imported}，但提供方没有该具名导出。请统一唯一接口契约，禁止导入未定义符号或创建平行状态机 API。`,
          });
        }
      }
    }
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
  const normalizedPath = path.replaceAll('\\', '/');
  const normalized = normalizedPath.startsWith('./') ? normalizedPath.slice(2) : normalizedPath;
  const normalizedScope = scope.replaceAll('\\', '/');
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
    else if ('.+^$()|[]\\'.includes(char)) expression += '\\' + char;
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
  // Each group is one ownership obligation. A local import needs both its
  // importer and resolved provider path to be owned. Never partially retry:
  // every diagnostic must have an authorized Phase 2 owner first.
  const requiredPathGroups: string[][] = [];
  const addRequiredGroup = (items: readonly string[]) => {
    const normalized = [...new Set(items.filter(Boolean))];
    if (normalized.length > 0) {
      requiredPathGroups.push(normalized);
      for (const item of normalized) paths.add(item);
    }
  };

  for (const line of diagnosticOutput.split('\n')) {
    const marker = line.match(/\[PROJECT_INTEGRITY\]\s+(\{.*\})/);
    if (marker) {
      try {
        const item = JSON.parse(marker[1]!) as {
          category?: string; path?: string; relatedPath?: string; candidatePaths?: string[];
        };
        if (item.path) addRequiredGroup([item.path]);
        if (item.candidatePaths?.length) addRequiredGroup(item.candidatePaths);
        if (item.category === 'dependency_missing') addRequiredGroup(['package.json']);
        if (item.relatedPath && (item.relatedPath.startsWith('.') || item.relatedPath.startsWith('/') || item.relatedPath.startsWith('@/') || item.relatedPath.startsWith('~/'))) {
          if (item.path && item.relatedPath.startsWith('.')) {
            const resolvedImport = normalize(join(dirname(item.path), item.relatedPath)).replaceAll('\\', '/');
            addRequiredGroup([resolvedImport]);
          } else {
            addRequiredGroup([item.relatedPath.replace(/^\/+/, '')]);
          }
        }
      } catch { /* ignore malformed diagnostic lines */ }
    }

    for (const match of line.matchAll(/(?:^|[\s("'\/])((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/gim)) {
      addRequiredGroup([match[1]!]);
    }
    const diagnosticPath = /((?:src|app|pages|components|tests?|test|__tests__)\/[\w./-]+\.(?:tsx?|jsx?|css|scss|sass|html|json))(?::\d+(?::\d+)?|\()/i.exec(line)?.[1];
    if (diagnosticPath) {
      const missingModule = /Cannot find module ['"]([^'"]+)['"]/i.exec(line)?.[1];
      const exportModule = /Module\s+['"](?:"([^"]+)"|'([^']+)')['"]\s+(?:has no exported member|declares\b)/i.exec(line);
      const specifier = missingModule ?? exportModule?.[1] ?? exportModule?.[2];
      if (specifier) {
        const referencedPaths = new Set<string>();
        addReferencedModulePaths(referencedPaths, diagnosticPath, specifier);
        addRequiredGroup([...referencedPaths]);
      }
    }
    const rootFile = /\b(index\.html|package\.json|tsconfig\.json|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)(?::|\()/i.exec(line)?.[1];
    if (rootFile) addRequiredGroup([rootFile]);
    const viteImport = /Failed to resolve import ["']([^"']+)["'] from ["']([^"']+)["']/i.exec(line);
    if (viteImport?.[2]) {
      addRequiredGroup([viteImport[2]]);
      if (viteImport[1]?.startsWith('.')) {
        addRequiredGroup([normalize(join(dirname(viteImport[2]), viteImport[1])).replaceAll('\\', '/')]);
      }
    }
  }

  const candidates = nodes.filter(node =>
    node.code.startsWith('P2.') &&
    (node.executorKind === 'agent' || node.executorKind === 'agent-coder') &&
    node.status === 'succeeded' && node.fileScope.length > 0,
  );
  const hasOwner = (group: readonly string[]) => candidates.some(node =>
    node.fileScope.some(scope => group.some(path => scopeMatches(scope, path))),
  );
  if (requiredPathGroups.some(group => !hasOwner(group))) return [];

  const scored = candidates.map(node => {
    const matching = node.fileScope.filter(scope => [...paths].some(path => scopeMatches(scope, path)));
    return {node, score: matching.reduce((best, scope) => Math.max(best, scope.length), 0)};
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score);
  return [...new Map(scored.map(item => [item.node.id, item.node])).values()];
}
/** Backward-compatible single-owner selector for callers that need one node. */
export function selectProjectRepairNode(
  nodes: readonly GraphNode[], diagnosticOutput: string,
): GraphNode | undefined {
  return selectProjectRepairNodes(nodes, diagnosticOutput)[0];
}
