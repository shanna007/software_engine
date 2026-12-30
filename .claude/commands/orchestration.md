---
description: 一句话需求 → 完整产品（轻量全链路编排：PRD→设计→编排→并行编码→测试→集成→自测→评审→可视化交付）
argument-hint: "<一句话需求>"
---

# 一句话需求 → 完整产品

## 参数与约定

用户输入：$ARGUMENTS。

技术栈 Node ≥24 零依赖（node:http / node:sqlite / node:test）；产物目录 `product/`；RUN_DIR `docs/orchestration-prompts/runs/<时间戳>/`；日志 `RUN_DIR/logs.jsonl`（JSONL，先写日志再做动作，实时落盘）；总结 `RUN_DIR/summary.json`（每阶段结束更新）；看板每阶段结束运行 `node scripts/orchestration/render-dashboard.mjs <RUN_DIR>`，RUN_DIR 与 product/ 各放一份 dashboard.html；子智能体提示词 = 角色模板 + 任务上下文（目标/输入输出路径/验收命令/禁止事项/日志要求），必须自包含；语言中文；PRD/设计规格/编排方案文件头标注「智能体生成，非 live 基线」。

## 硬性规则

7. Web/移动端交付必须有独立 UI/UX 规格与独立浏览器验收；缺少真实浏览器证据的 AC 一律保持 unverified。

1. 先写日志再做动作。
2. 验收不通过=未完成，不得改验收标准、跳过测试、伪造输出放行。
3. 子智能体失败→失败输出原样反馈修复后复验，同一任务连续 3 轮未通过→停下汇总交用户。
4. 全链路自测全绿前不得评审，评审报告交付用户后停下等意见，用户确认通过前不得宣布完成。
5. 重大需求口径歧义、评审后、推送前=人工门禁，需求确认问题尽量一次汇总。
6. 密钥、.env、node_modules、运行数据一律不写入产物。
7. 任务文件范围互相隔离，同批并行任务不得重叠。

## 阶段 A–K

### A 输入与链路准备

建 RUN_DIR、输入与参数写 summary.json。

### B 需求分析

orchestration-requirements 产 PRD.md：FR/NFR + Given/When/Then AC + 追踪链，口径歧义汇总为一次人工门禁。

### C 软件设计

orchestration-designer 产 design-spec.md，八章节：目标/输入/输出/需求/模块/约束/领域规则/验收/假设，`node scripts/orchestration/check-coverage.mjs <PRD> <design-spec>` 通过且逐条 FR/AC 有覆盖映射，不满足则反馈修正。

### D 编排方案与补全

主编排产《编排方案.md》7 节：任务分解切片/WBS 节点/任务分配表/DAG/执行批次/AC 清单/人工门禁；《编排方案-补全.md》：覆盖矩阵、每任务自包含提示词全文、批次与顺序、节点映射；每条 FR/AC 至少 1 个任务覆盖、同批任务文件范围不重叠、验收命令可在产物目录真实运行。

**Web/移动端项目额外规则：** 必须在前端编码任务之前增加独立 UI/UX 设计任务，任务标题包含“UI/UX 设计”并通过 `uiux` 角色路由，输入 PRD 与 design-spec，输出 `RUN_DIR/uiux-spec.md`；该任务需先完成页面信息架构、视觉 tokens、组件规范、关键交互状态、响应式断点与无障碍要求。所有前端实现任务必须依赖该设计任务，并将 `uiux-spec.md` 作为上游输入。不得把 UI/UX 任务并入普通软件架构设计或直接跳过。

### E 逐任务执行

按批次顺序，同批文件范围不重叠才并行；提示词=补全方案该任务提示词全文+产物目录+日志路径；运行验收命令，失败走反馈循环≤3 轮。

### F 集成、真实浏览器验收与部署

orchestration-tester 全量回归+逐条 AC 验收，证据写入 tests/report.md；orchestration-integrator 整合 product/、写 README（启动/访问/测试/数据位置）、预置演示数据、冒烟核验 AC、dashboard.html 复制一份到 product/；主编排亲自启动产物核验。

集成构建成功后，必须增加独立“浏览器验收与视觉复核”任务（角色路由 `browser-qa`），输入真实构建产物、PRD、AC、`RUN_DIR/uiux-spec.md`。该任务必须在真实浏览器中打开产品，执行关键用户旅程，并在桌面、窄屏（产品声明平板支持时还需平板）检查布局和交互；输出 `RUN_DIR/browser-acceptance.md`、`RUN_DIR/browser-evidence.json`、`RUN_DIR/visual-review.md`。每条 AC 只允许 `passed/failed/unverified` 三态；passed/failed 必须附真实浏览器操作证据与截图/DOM证据，浏览器不可用则标记 unverified，不能由 build、HTTP 200 或静态扫描代替。发现问题时按文件责任范围派发修复，修复后重跑受影响浏览器场景及全量回归。

### G 全链路自测

八环节重放：

1. 输入→PRD。
2. PRD→设计覆盖。
3. 设计→编排。
4. 编排→任务分配。
5. 任务执行全部通过。
6. 全新目录一条命令启动+逐条 AC 全绿含并发/幂等证据。
7. 评审整改闭环可用性——故意注入一个已知小问题走「评审发现→修复→回归→复审通过」并最终修复。
8. 可视化看板可见。

任一失败→修复并重测该环节及下游；产《全链路自测报告》。

### H 评审

orchestration-reviewer，输入产物+PRD+设计+AC+自测报告，问题分 P0/P1/P2，结论通过/有条件通过/不通，报告原文交用户后停下。

### I 整改循环

用户意见→日志→orchestration-rework 最小化修改→回归+全量→增量复审→再停，循环到用户明确通过。

### J 可视化

全程并行维护 JSONL/summary/看板。

### K 推送

仅用户明确要求，排除 product/、node_modules/、.env、密钥、运行数据，取得 commit SHA 才算完成，默认不推送。

## 可复用工程技能

前端与验收 Agent 应按任务读取 `.claude/skills/` 中的 `frontend-state-boundaries`、`responsive-breakpoint-contract`、`empty-state-design` 和 `module-import-export-contract`，不得只引用技能名称而不落实其检查项。

## 日志规范

JSONL 每行：

```json
{"ts":"ISO时间","phase":"A|B|C|D|E|F|G|H|I|J|K","taskId":"T-01 或 主编排","agent":"角色名","event":"started|succeeded|failed|feedback|escalated|human_gate|rework|selfcheck|review|push","status":"ok|fail|wait","detail":"中文描述（可含失败原文摘要）","durationMs":0}
```

## 交付清单

1. 可运行产物（product/ 含启动说明）。
2. PRD。
3. 设计规格。
4. 编排方案与补全方案。
5. 日志 JSONL+summary.json。
6. dashboard.html。
7. 测试报告（逐条 AC 证据）。
8. 全链路自测报告（含模拟整改记录）。
9. 评审报告与整改记录。
10. （如要求）推送记录。

## 收尾与边界

任何阶段收到用户消息优先响应；完成定义=交付物齐备+自测报告全绿+用户对评审结论表示通过。
