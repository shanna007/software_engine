# 番茄钟计时器

## 目标
构建一个零依赖命令行番茄钟计时器，支持工作/休息循环、启动/暂停/恢复/重置，以及 --demo 快速演示模式。

## 输入
- 无外部输入；仅使用 Node.js ≥24 内置模块

## 输出
- `pomodoro.mjs`：计时器单文件实现
- `README.md`：使用说明与启动命令

## 约束
- 零第三方依赖，仅 Node.js 内置模块
- 所有文件改动限定在 Git 隔离工作目录内

## 模块
- 计时器模块：实现工作 25 分钟/休息 5 分钟循环、start/pause/resume/reset 状态机与 --demo 演示模式（`pomodoro.mjs`, `README.md`）

## 需求
- FR-01: 状态机 — 支持 start/pause/resume/reset，状态与剩余时间输出到 stdout。
- FR-02: 番茄循环 — 工作 25 分钟后自动切换 5 分钟休息，循环提示。
- FR-03: 演示模式 — --demo 参数将 1 秒映射为 1 分钟，跑完一个工作+休息循环后以退出码 0 结束。

## 验收标准
- **AC-01** `node --check pomodoro.mjs` 通过，无语法错误。
- **AC-02** `node pomodoro.mjs --demo` 完整循环并以退出码 0 结束。
- **AC-03** README.md 存在且包含启动命令。

## 假设
- 运行环境为 Node.js ≥24。
