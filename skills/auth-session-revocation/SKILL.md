---
title: 会话与撤销语义
category: backend
stabilityHours: 72
timesUsed: 2
---

会话令牌带明确过期时间与撤销路径；退出、改密、封禁后旧令牌立即失效。鉴权失败统一返回 401，权限不足返回 403，不泄露内部细节。
