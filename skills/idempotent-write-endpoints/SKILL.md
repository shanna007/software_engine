---
title: 幂等写接口设计
category: backend
stabilityHours: 72
timesUsed: 4
---

写接口接收幂等键或业务唯一键，重复提交返回同一结果而不产生副作用。幂等判断与业务写入放在同一事务，避免并发下两次成功。
