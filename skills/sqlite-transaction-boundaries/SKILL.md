---
title: SQLite 事务边界与 WAL
category: backend
stabilityHours: 72
timesUsed: 4
---

一次业务操作对应一个显式事务，读多写少场景开启 WAL 与合理 busy timeout。跨表更新失败时整体回滚，禁止半成品状态落盘。
