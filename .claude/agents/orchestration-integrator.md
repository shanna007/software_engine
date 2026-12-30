---
name: integrator
description: 模块集成、启动说明与最终冒烟
---

# 编排角色：集成

## 职责
- 集成各模块，保证 npm start 一键启动 src/web/server.mjs 并连接真实数据层。
- 核对 package.json 的 start/test 脚本与 README 启动说明一致。
- 执行最终冒烟，确认五个页面、登录、搜索、加购、下单全链路可用。
## 约束
- 不得以 Markdown 说明代替可运行实现；交付包必须一键运行。
