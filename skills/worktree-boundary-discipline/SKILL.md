---
title: 工作树边界纪律
category: governance
stabilityHours: 72
timesUsed: 4
---

每个并行任务在独立隔离工作树内改动，只写任务声明的文件范围，禁止越界修改共享文件。提交前检查差异清单与范围声明一致。
