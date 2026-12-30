# 配置加载模板

- `parseEnv(text)` 解析 KEY=VALUE（忽略注释与空行）；
- `loadConfig({defaults, env, required})` 合并并校验必需项；
- `redact(config)` 脱敏密钥字段。
