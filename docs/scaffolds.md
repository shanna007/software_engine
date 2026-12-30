# 项目脚手架库（15 个可运行模板）

> 仓库根 `scaffolds/<id>/` 下每个目录是一个可直接复制的项目模板：`template.json` 声明元数据，模板自带 `package.json` 与 `node:test` 用例，复制到空目录即可运行 `node --test`。
> 回归门禁：`verify/scaffolds.verify.ts`（逐个复制到临时目录独立跑测试）。

## 1 · 概览

| 项 | 数值 |
| --- | --- |
| 模板数 | **15** |
| 分类 | cli · library · service · web · extension · docs（6 类） |
| 引擎 | Node.js ≥ 24，零第三方依赖 |
| 校验 | `template.json` 字段校验（7 类非法拒绝）· 入口存在 · 15 个模板逐个在临时目录 `node --test` 全部通过 |

## 2 · 模板目录

| id | 名称 | 分类 | 入口 | 说明 |
| --- | --- | --- | --- | --- |
| `node-cli` | Node CLI 起步模板 | cli | `src/cli.mjs` | 解析 `--name/--shout` 参数并输出问候，可作 bin 发布 |
| `esm-library` | ESM 工具库模板 | library | `src/index.mjs` | slugify / clamp / sum 纯函数与测试 |
| `http-api` | 零依赖 HTTP API 模板 | service | `src/server.mjs` | `/health` + 内存 `/items` 增查，导出 handler 便于测试 |
| `sqlite-service` | SQLite 数据服务模板 | service | `src/repo.mjs` | `node:sqlite` 内存库建表、插入、唯一约束与查询 |
| `static-site` | 静态站点模板 | web | `index.html` | 语义化 HTML + 极简响应式样式 + 计数交互 |
| `plugin-starter` | 审计插件起步模板 | extension | `index.mjs` | `plugin.json` + `run(ctx)` + 契约测试，复制到 `plugins/` 即被发现 |
| `skill-starter` | 技能卡起步模板 | extension | `SKILL.md` | frontmatter + 正文 + 解析测试，复制到 `skills/` 即入库 |
| `worker-poller` | 后台轮询 Worker 模板 | service | `src/worker.mjs` | 队列轮询、失败重试上限与统计 |
| `auth-session` | 会话签发与撤销模板 | service | `src/session.mjs` | HMAC 签名、过期、撤销名单与常量时间比较 |
| `markdown-report` | Markdown 报告生成模板 | docs | `src/report.mjs` | 标题 + 摘要 + 表格渲染，转义竖线 |
| `web-form` | 表单校验模板 | web | `src/validate.mjs` | 必填 / 邮箱 / 长度规则与表单级错误聚合 |
| `events-bus` | 事件总线模板 | library | `src/bus.mjs` | on / off / once / emit，监听器异常隔离 |
| `cache-lru` | LRU 缓存模板 | library | `src/lru.mjs` | Map 实现容量淘汰与访问提升 |
| `config-loader` | 配置加载模板 | service | `src/config.mjs` | `.env` 解析、合并、必需项校验与脱敏 |
| `csv-tools` | CSV 解析与生成模板 | library | `src/csv.mjs` | 引号字段、`""` 转义与序列化 |

## 3 · 使用方式

```powershell
# 复制任意模板到临时目录并运行测试
Copy-Item -Recurse scaffolds/http-api D:\tmp\my-api
cd D:\tmp\my-api
node --test

# 回归门禁（逐个模板在临时目录运行测试）
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs workflow-orchestrator\verify\scaffolds.verify.ts
```

## 4 · template.json 规范

```json
{
  "id": "plugin-starter",
  "name": "审计插件起步模板",
  "version": "1.0.0",
  "category": "extension",
  "description": "扩展中心插件包模板：plugin.json + run(ctx) 钩子 + 契约测试。",
  "entry": "index.mjs",
  "engine": "node>=24",
  "testCommand": "node --test",
  "tags": ["plugin", "extension"]
}
```

| 字段 | 约束 |
| --- | --- |
| `id` | `^[a-z0-9][a-z0-9-]{2,47}$`，与目录名一致 |
| `name` | 2–80 字符 |
| `version` | 语义化版本 |
| `category` | `cli` / `library` / `service` / `web` / `extension` / `docs` |
| `description` | 4–300 字符 |
| `entry` | 相对路径，不允许 `..` 或绝对路径 |
| `testCommand` | 目前只支持 `node --test` |
| `tags` | 字符串数组（可选） |

无效模板记入 `discoverScaffolds()` 的 `issues`，其余模板照常可用。
