# mini-shop（V-Bench 预检轴夹具）

一个最小但完整的 Node/ESM + 静态 HTML 工程：`package.json`（声明 `dayjs`）、`index.html`（引用 `styles/app.css` 与 module 入口 `src/main.js`）、`src/main.js` → `src/lib/format.js` → `src/lib/money.js` 的本地导入链。

用途：作为 V-Bench **第三评估轴（静态结构预检，`src/engines/project-integrity.ts`）** 的被测夹具——干净版本 0 诊断；`benchmark/mutants-preflight.mjs` 对它注入 9 类结构缺陷（导入路径缺失、传递导入缺失、外部依赖未声明、scoped 依赖未声明、package.json 非法、HTML module 入口缺失/无 src、样式表缺失、声明被移除）与 4 个对照（干净、仅注释、局部变量重命名、无扩展名但可解析的导入）。
