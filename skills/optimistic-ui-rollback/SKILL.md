---
title: 乐观更新与回滚
category: frontend
stabilityHours: 48
timesUsed: 2
---

加购、收藏等轻操作先本地生效再请求后端，失败时回滚并提示原因。涉及支付与库存的高风险操作不做乐观更新，等待服务端确认。
