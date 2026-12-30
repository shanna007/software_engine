---
title: 乐观锁版本号
category: backend
stabilityHours: 72
timesUsed: 2
---

更新携带 version 字段，冲突返回 409 并提示重试，避免覆盖他人修改。
