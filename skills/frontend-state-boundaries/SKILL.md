---
title: 前端状态分层
category: frontend
stabilityHours: 48
timesUsed: 2
---

区分服务端状态、页面局部状态与跨页共享状态，各自用合适容器存放。不在渲染函数里发请求，不在多个组件里重复缓存同一份服务端数据。
