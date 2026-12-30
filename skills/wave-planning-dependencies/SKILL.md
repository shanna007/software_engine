---
title: 波次规划与依赖汇聚
category: pm_plan
stabilityHours: 48
timesUsed: 2
---

先放共享契约与数据模型，再放可并行的功能切片，每波结束设汇聚节点统一校验。跨波依赖只经由上一波汇聚产物传递，禁止切片跨波直连。
