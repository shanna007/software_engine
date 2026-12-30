---
title: 边界输入校验
category: backend
stabilityHours: 48
timesUsed: 3
---

所有外部输入在入口处校验类型、长度、枚举与必填项，失败返回稳定的错误结构。校验规则集中定义，不散落在各个处理器里各写一份。
