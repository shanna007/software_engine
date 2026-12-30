# 编排器官网 / 文档站（`site/`）

- **落地页**：`site/index.html`（单文件、零外部依赖、无 CDN 字体），配 5 张产物截图（`site/assets/`，来自 `送审/04-验收材料/screenshots/`）。
- **文档站**：`site/docs/`（5 页 + `docs.css`，同样零外部依赖）：
  - `index.html`（文档站首页：四份核心文档入口、一分钟上手、数字速览）
  - `verification.html`（验证体系：五层验证、契约对齐 R1→R2、验证命令）
  - `benchmark.html`（V-Bench v2 多产物基准：2 产物 / 54 突变体 / 结果 / 消融 / 数据集 / 局限）
  - `cli.html`（`bpq` CLI 9 命令 + 4 个 CLI 包装器 + 整案 CLI 线程 R2）
  - `acceptance.html`（实跑验收矩阵、交付复验、便携/桌面发布包、口径与复跑入口）

## 本地预览

```powershell
start site\index.html
start site\docs\index.html
python -m http.server 8080 --directory site     # http://127.0.0.1:8080  （文档站 /docs/）
```

## 发布（GitHub Pages）

已上线 fork Pages：**https://stu210917.github.io/bpq/**（落地页）与 **https://stu210917.github.io/bpq/docs/**（文档站）。部署方式：fork `stu210917/bpq` 的 `gh-pages` 分支承载 `site/` 全部文件 + `.nojekyll`，Pages 源选择 `gh-pages` /（HTTPS）。上游仓库合并后可在 Settings → Pages 选择对应分支（或同步 `gh-pages`）启用同一站点。

## 内容结构

1. Hero：定位 + 关键数字（15/15 AC · 73/73 测试 · V-Bench v2 2 产物 / 48 种子缺陷 · 26 verify 门禁 · 9 个 `bpq` 命令）+ 送审材料 / 文档站 / PR 链接
2. 为什么是 编排器：证据契约 / 独立浏览器门禁 / 缺陷台账定向返工 / 产物快照复验 + 多波次 Twin-Graph、原生 CLI Agent 线程等
3. V-Bench v2 基准：结果卡（48/48 检出、Product A 31/31、Product C 17/17、误报 0）、仅门禁可检出的 3 类坏路径、分层表格
4. 实跑数据：`run-c8fb557e`、`run-25ae996f`、`run-fb82f399`、`run-1a9e8c24`、`run-e445001c`
5. 产物界面：1440 截图
6. `bpq` CLI + 多 CLI 原生线程（OpenCode / Claude Code / Codex / Gemini）
7. 快速开始（check / start / V-Bench v2 / 交付复验 / 体验 v2 产物 / 便携与桌面发布包）
8. 文档与边界
