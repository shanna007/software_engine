/**
 * 编排器 V-Bench v2.1 · Suite `preflight` —— 第三评估轴（静态项目结构预检）的种子缺陷目录。
 *
 * 被测对象是 `benchmark/fixtures/mini-shop/`：一个最小但完整的 Node/ESM + 静态 HTML 工程。
 * 评估器是 `workflow-orchestrator/src/engines/project-integrity.ts` 的 `inspectProjectStructure`
 * （P3.GATE 内的静态预检）：
 * 不运行测试、不启动浏览器，只做确定性静态扫描（package.json 合法性、src/** 相对导入可解析、
 * 外部包是否在 package.json 声明、静态 HTML module 入口与样式表引用）。
 *
 * 与另外两条评估轴（AC 测试层 + 独立浏览器门禁）的关系：
 *   - 缺陷 = 预检输出的诊断中包含期望的 category（且 path 命中期望文件，若给出 expectPaths）；
 *   - 对照 = 预检输出 0 条诊断（误报 = 0）。
 * 这是对「静态预检引擎自身」的突变测试：证明它既能拦住结构缺陷，也不会误伤注释/重命名/无扩展名导入。
 */

export const PREFLIGHT_BENCHMARK = {
  name: '编排器 V-Bench v2.1 · preflight',
  product: 'mini-shop 静态工程夹具（benchmark/fixtures/mini-shop，package.json + index.html + src/** 5 个文件）',
  layers: [
    { id: 'preflight', label: '静态项目结构预检 inspectProjectStructure（manifest / 相对导入 / 外部依赖声明 / 静态 HTML 入口与样式）' },
  ],
};

/** @typedef {{ file: string; find: string; replace: string; replaceAll?: boolean }} MutantEdit */

export const PREFLIGHT_MUTANTS = [
  // ---------------- 对照组（预检必须 0 诊断） ----------------
  {
    id: 'PF-CTRL-clean', kind: 'control', layer: 'control', category: '对照',
    title: '干净 mini-shop 工程（0 诊断）', expect: 'pass', expectCategories: [],
    edits: [],
  },
  {
    id: 'PF-B01-comment-only', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '仅新增一行注释', expect: 'pass', expectCategories: [],
    edits: [{
      file: 'src/main.js',
      find: "import fs from 'node:fs';",
      replace: "import fs from 'node:fs';\n// vbench 预检良性对照：仅注释改动，不改变结构。",
    }],
  },
  {
    id: 'PF-B02-local-rename', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '局部变量重命名（cents → amount）', expect: 'pass', expectCategories: [],
    edits: [{
      file: 'src/lib/money.js',
      find: 'cents',
      replace: 'amount',
      replaceAll: true,
    }],
  },
  {
    id: 'PF-B03-extensionless-import', kind: 'benign', layer: 'benign', category: '良性改动',
    title: '无扩展名相对导入（./lib/format 应可解析到 format.js）', expect: 'pass', expectCategories: [],
    edits: [{
      file: 'src/main.js',
      find: "from './lib/format.js'",
      replace: "from './lib/format'",
    }],
  },

  // ---------------- 结构缺陷（预检必须打出期望 category，且定位到 importer/HTML 文件） ----------------
  {
    id: 'PF-M01-import-path-missing', kind: 'defect', layer: 'preflight', category: '本地导入',
    title: '直接导入指向不存在的文件（src/main.js → ./lib/format-missing.js）',
    expectCategories: ['import_missing'], expectPaths: ['src/main.js'],
    edits: [{
      file: 'src/main.js',
      find: "from './lib/format.js'",
      replace: "from './lib/format-missing.js'",
    }],
  },
  {
    id: 'PF-M02-transitive-import-missing', kind: 'defect', layer: 'preflight', category: '本地导入',
    title: '传递导入缺失（src/lib/format.js → ./money-v2.js）',
    expectCategories: ['import_missing'], expectPaths: ['src/lib/format.js'],
    edits: [{
      file: 'src/lib/format.js',
      find: "from './money.js'",
      replace: "from './money-v2.js'",
    }],
  },
  {
    id: 'PF-M03-external-dep-undeclared', kind: 'defect', layer: 'preflight', category: '依赖声明',
    title: '导入了未在 package.json 声明的外部包 lodash',
    expectCategories: ['dependency_missing'], expectPaths: ['src/main.js'],
    edits: [{
      file: 'src/main.js',
      find: "import dayjs from 'dayjs';",
      replace: "import dayjs from 'dayjs';\nimport lodash from 'lodash';",
    }],
  },
  {
    id: 'PF-M04-scoped-dep-undeclared', kind: 'defect', layer: 'preflight', category: '依赖声明',
    title: '导入了未声明的 scoped 包 @acme/zod',
    expectCategories: ['dependency_missing'], expectPaths: ['src/main.js'],
    edits: [{
      file: 'src/main.js',
      find: "import {formatPrice} from './lib/format.js';",
      replace: "import {formatPrice} from './lib/format.js';\nimport {z} from '@acme/zod';",
    }],
  },
  {
    id: 'PF-M05-manifest-invalid-json', kind: 'defect', layer: 'preflight', category: '清单合法性',
    title: 'package.json 不是有效 JSON（多了一个逗号）',
    expectCategories: ['manifest_invalid'], expectPaths: ['package.json'],
    edits: [{
      file: 'package.json',
      find: '"name": "mini-shop",',
      replace: '"name": "mini-shop",,',
    }],
  },
  {
    id: 'PF-M06-html-entry-missing', kind: 'defect', layer: 'preflight', category: '静态 HTML',
    title: 'index.html 的 module 入口脚本指向不存在的 /src/app.js',
    expectCategories: ['html_entry_missing'], expectPaths: ['index.html'],
    edits: [{
      file: 'index.html',
      find: 'src="/src/main.js"',
      replace: 'src="/src/app.js"',
    }],
  },
  {
    id: 'PF-M07-html-style-missing', kind: 'defect', layer: 'preflight', category: '静态 HTML',
    title: 'index.html 的样式表指向不存在的 /styles/theme.css',
    expectCategories: ['html_style_missing'], expectPaths: ['index.html'],
    edits: [{
      file: 'index.html',
      find: 'href="/styles/app.css"',
      replace: 'href="/styles/theme.css"',
    }],
  },
  {
    id: 'PF-M08-html-module-src-missing', kind: 'defect', layer: 'preflight', category: '静态 HTML',
    title: 'index.html 存在没有 src 的 module script（没有真实入口文件）',
    expectCategories: ['html_entry_missing'], expectPaths: ['index.html'],
    edits: [{
      file: 'index.html',
      find: '<script type="module" src="/src/main.js"></script>',
      replace: '<script type="module"></script>',
    }],
  },
  {
    id: 'PF-M09-declaration-removed', kind: 'defect', layer: 'preflight', category: '依赖声明',
    title: 'package.json 删掉 dayjs 声明，但源码仍导入 dayjs',
    expectCategories: ['dependency_missing'], expectPaths: ['src/main.js'],
    edits: [{
      file: 'package.json',
      find: '  "dependencies": {\n    "dayjs": "^1.11.0"\n  }',
      replace: '  "dependencies": {}',
    }],
  },
];
