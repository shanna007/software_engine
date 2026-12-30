---
title: 不稳定测试隔离
category: qa
stabilityHours: 36
timesUsed: 2
---

同一测试连续出现非确定性结果时先隔离并记录原因，修复或删除后才回归主干。禁止用重试掩盖不稳定，重试只用于明确的瞬时故障。
