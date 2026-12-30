---
title: 密钥处理检查清单
category: governance
stabilityHours: 72
timesUsed: 3
---

密钥只从环境变量或密钥库读取，不写进仓库、日志或测试夹具。示例配置只保留变量名，提交前扫描私钥、云凭据与硬编码口令。
