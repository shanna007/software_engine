---
name: module-import-export-contract
description: 模块导入导出、类型契约、Barrel 链和定向修复约定。
---

# Module Import/Export Contract

- 对每条静态 import、import type、动态 import、export-from、export * 和 re-export alias 检查目标解析及符号导出。
- 优先使用项目 tsconfig 的 moduleResolution、baseUrl、paths、jsx 和互操作配置；不能假设所有项目使用同一种别名。
- 对缺失符号记录 importer、specifier、symbol 和实际 target；对 Barrel 链追踪到最终导出源。
- 责任派单同时覆盖导入方和拥有导出目标的文件范围；只回退受影响任务及下游，不重置无关切片。
- 修复优先保持领域 API 语义；兼容导出必须指向真实实现，不得增加空函数、伪造默认导出或复制另一份状态。
- 每次修复后重新运行结构检查、真实 build 和相关测试；仍失败时将完整诊断原文反馈给责任 Agent，最多按现有有界返工策略处理。
