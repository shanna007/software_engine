/**
 * 项目结构静态预检（project integrity preflight）。
 *
 * 静态检查 HTML 入口、本地导入、样式与依赖声明，按 编排器的 Node/ESM 零依赖产物形态实现：
 * 在跑测试与独立浏览器门禁之前，用确定性静态扫描提前发现
 * 「导入指向不存在的文件 / 导入了 package.json 未声明的外部包 / package.json 非法 /
 * 静态 HTML 引用的脚本或样式不存在」等结构问题，并把 MSE 路径写进 ✖ 行供缺陷台账按
 * 文件范围派单到责任节点。它不替代门禁：只做静态预检，漏报由测试与浏览器门禁兜底。
 */
import {existsSync, lstatSync, readFileSync, readdirSync} from 'node:fs';
import {extname, join, relative, resolve, sep} from 'node:path';
import type {GoalSpec} from '../shared/types.ts';

export type ProjectIntegrityCategory =
  | 'manifest_invalid'
  | 'import_missing'
  | 'dependency_missing'
  | 'html_entry_missing'
  | 'html_style_missing';

export interface ProjectIntegrityDiagnostic {
  readonly category: ProjectIntegrityCategory;
  readonly path: string;
  readonly relatedPath?: string;
  readonly message: string;
}

const SOURCE_EXTENSIONS = ['.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.mts', '.cts'];
const RESOLVABLE_EXTENSIONS = [
  '.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.json',
  '.css', '.scss', '.sass', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.html',
];
const BUILTIN_MODULES = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto',
  'dgram', 'diagnostics_channel', 'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https',
  'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring',
  'readline', 'repl', 'stream', 'string_decoder', 'sys', 'test', 'timers', 'tls', 'trace_events',
  'tty', 'url', 'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib',
]);
const SKIP_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.orchestrator']);
const IMPORT_PATTERN =
  /(?:\bimport\s+(?:[^'";]*?\s+from\s*)?|\bexport\s+[^'";]*?\s+from\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(['"])([^'"]+)\1/g;

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * 去掉 JS/TS 源码中的行注释与块注释（保留字符串与换行），避免把文件头
 * 使用示例注释（如 `import { x } from './src/data/index.mjs'`）误判为真实导入。
 */
function stripComments(source: string): string {
  let out = '';
  let index = 0;
  let state: 'code' | 'line' | 'block' | 'string' = 'code';
  let quote = '';
  while (index < source.length) {
    const ch = source[index]!;
    const next = source[index + 1];
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        index += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        index += 2;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        state = 'string';
        quote = ch;
        out += ch;
        index += 1;
        continue;
      }
      out += ch;
      index += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'code';
        out += '\n';
      }
      index += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        index += 2;
      } else {
        if (ch === '\n') out += '\n';
        index += 1;
      }
      continue;
    }
    out += ch;
    if (ch === '\\' && next !== undefined) {
      out += next;
      index += 2;
      continue;
    }
    if (ch === quote) state = 'code';
    index += 1;
  }
  return out;
}

function safeFile(root: string, candidate: string): string | null {
  const absolute = resolve(root, candidate);
  const rel = relative(resolve(root), absolute);
  if (rel === '..' || rel.startsWith(`..${sep}`) || absolute === resolve(root, '..')) {
    return null;
  }
  return absolute;
}

function listFiles(root: string, directory: string, extensions: readonly string[]): string[] {
  const absolute = join(root, directory);
  if (!existsSync(absolute)) return [];
  const result: string[] = [];
  for (const entry of readdirSync(absolute, {withFileTypes: true})) {
    if (entry.isSymbolicLink() || SKIP_DIRECTORIES.has(entry.name)) continue;
    const rel = directory ? join(directory, entry.name) : entry.name;
    if (entry.isDirectory()) result.push(...listFiles(root, rel, extensions));
    else if (entry.isFile() && extensions.includes(extname(entry.name).toLowerCase())) {
      result.push(toPosix(rel));
    }
  }
  return result;
}

function resolveLocalImport(root: string, importer: string, specifier: string): string | null {
  const clean = specifier.split(/[?#]/)[0] ?? specifier;
  const normalized = clean.startsWith('/') ? clean.slice(1) : toPosix(join(importer, '..', clean));
  const base = safeFile(root, normalized);
  if (!base) return null;
  const candidates = [
    base,
    ...RESOLVABLE_EXTENSIONS.map(ext => base + ext),
    ...RESOLVABLE_EXTENSIONS.map(ext => join(base, `index${ext}`)),
  ];
  return candidates.find(candidate => {
    try {
      return lstatSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

function packageName(specifier: string): string | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') ||
      specifier.startsWith('#') || specifier.startsWith('node:') ||
      /^[a-z]+:/i.test(specifier)) {
    return null;
  }
  const name = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0] ?? '';
  if (!name || BUILTIN_MODULES.has(name)) return null;
  return name;
}

function addDiagnostic(list: ProjectIntegrityDiagnostic[], item: ProjectIntegrityDiagnostic): void {
  if (!list.some(existing => existing.category === item.category && existing.path === item.path && existing.relatedPath === item.relatedPath)) {
    list.push(item);
  }
}

interface PackageManifest {
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  peerDependencies?: Record<string, unknown>;
  optionalDependencies?: Record<string, unknown>;
  scripts?: Record<string, unknown>;
}

/**
 * 扫描工作区静态结构。只检查 `src/**` 源码与根目录/public 下的静态 HTML；
 * 没有 package.json 且没有静态 HTML 的工作区（如纯文档、最小夹具）直接返回空数组。
 */
export function inspectProjectStructure(
  worktreePath: string,
  _goalSpec?: GoalSpec,
): ProjectIntegrityDiagnostic[] {
  const root = resolve(worktreePath);
  const packagePath = join(root, 'package.json');
  const htmlFiles = ['index.html', 'public/index.html'].filter(file => existsSync(join(root, file)));
  const sourceFiles = listFiles(root, 'src', SOURCE_EXTENSIONS);
  if (!existsSync(packagePath) && htmlFiles.length === 0 && sourceFiles.length === 0) {
    return [];
  }
  const diagnostics: ProjectIntegrityDiagnostic[] = [];
  let manifest: PackageManifest = {};
  if (existsSync(packagePath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(packagePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        manifest = parsed as PackageManifest;
      } else {
        throw new Error('根节点不是 JSON 对象');
      }
    } catch (error) {
      return [{
        category: 'manifest_invalid',
        path: 'package.json',
        message: `✖ 项目结构预检：package.json 不是有效 JSON（${error instanceof Error ? error.message : String(error)}）；请修复原文件，不要靠重装依赖绕过。`,
      }];
    }
  }

  // 静态 HTML：引用的本地样式表 / module 脚本必须存在。
  for (const htmlFile of htmlFiles) {
    const html = readFileSync(join(root, htmlFile), 'utf8');
    for (const link of html.matchAll(/<link\b([^>]*)>/gi)) {
      const attrs = link[1] ?? '';
      if (!/rel\s*=\s*["']stylesheet["']/i.test(attrs)) continue;
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      if (!href || /^(?:https?:|data:|\/\/)/i.test(href)) continue;
      const stylePath = href.split(/[?#]/)[0] ?? href;
      const normalized = stylePath.startsWith('/') ? stylePath.slice(1) : toPosix(join(htmlFile, '..', stylePath));
      const absolute = safeFile(root, normalized);
      if (!absolute || !existsSync(absolute)) {
        addDiagnostic(diagnostics, {
          category: 'html_style_missing',
          path: htmlFile,
          relatedPath: href,
          message: `✖ 项目结构预检：${htmlFile} 引用的样式表 ${href} 不存在；请补齐样式文件或修正链接。`,
        });
      }
    }
    for (const script of html.matchAll(/<script\b([^>]*)>/gi)) {
      const attrs = script[1] ?? '';
      if (!/type\s*=\s*["']module["']/i.test(attrs)) continue;
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
      if (!src) {
        addDiagnostic(diagnostics, {
          category: 'html_entry_missing',
          path: htmlFile,
          message: `✖ 项目结构预检：${htmlFile} 存在没有 src 的 module script；请给出真实入口文件。`,
        });
        continue;
      }
      if (/^(?:https?:|data:|\/\/)/i.test(src)) continue;
      const entryPath = src.split(/[?#]/)[0] ?? src;
      const normalized = entryPath.startsWith('/') ? entryPath.slice(1) : toPosix(join(htmlFile, '..', entryPath));
      const absolute = safeFile(root, normalized);
      if (!absolute || !existsSync(absolute) || !lstatSync(absolute).isFile()) {
        addDiagnostic(diagnostics, {
          category: 'html_entry_missing',
          path: htmlFile,
          relatedPath: src,
          message: `✖ 项目结构预检：${htmlFile} 的入口脚本 ${src} 不存在；请修正引用或补齐真实入口文件。`,
        });
      }
    }
  }

  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ]);
  for (const file of sourceFiles) {
    const source = stripComments(readFileSync(join(root, file), 'utf8'));
    for (const match of source.matchAll(new RegExp(IMPORT_PATTERN.source, 'g'))) {
      const specifier = (match[2] ?? '').trim();
      if (!specifier) continue;
      if (specifier.startsWith('.')) {
        if (!resolveLocalImport(root, file, specifier)) {
          const target = toPosix(join(file, '..', specifier.split(/[?#]/)[0] ?? specifier));
          addDiagnostic(diagnostics, {
            category: 'import_missing',
            path: file,
            relatedPath: specifier,
            message: `✖ 项目结构预检：${file} 的本地导入 "${specifier}" 无法解析（应为 ${target} 或其扩展名/index）；请修正路径、扩展名或补齐缺失文件。`,
          });
        }
        continue;
      }
      const name = packageName(specifier);
      if (name && !declared.has(name)) {
        addDiagnostic(diagnostics, {
          category: 'dependency_missing',
          path: file,
          relatedPath: name,
          message: `✖ 项目结构预检：${file} 导入了外部包 "${name}"，但 package.json 未声明该依赖；请核对技术栈并补齐依赖清单，或改用内置模块/自实现。`,
        });
      }
    }
  }
  return diagnostics;
}

export function formatProjectIntegrityDiagnostics(
  diagnostics: readonly ProjectIntegrityDiagnostic[],
): string[] {
  return diagnostics.map(item => item.message);
}
