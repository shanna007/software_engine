# 审计插件起步模板

复制到仓库根 `plugins/<id>/` 并修改 `plugin.json` 的 id 与文件名一致即可被扩展中心发现。

- `index.mjs` 导出 `run(ctx)`，返回 `{rule, severity, message, path?, line?, hint?}[]`；
- `index.test.mjs` 验证清单字段与空目录运行契约。
