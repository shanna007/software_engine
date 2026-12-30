---
title: 优雅停机
category: backend
stabilityHours: 72
timesUsed: 2
---

收到终止信号后停止接新请求、等待在途请求超时、关闭数据库连接再退出。
