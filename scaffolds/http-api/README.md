# 零依赖 HTTP API 模板

基于 node:http 的微型 API：

- `GET /health` 返回 ok；
- `GET /items` 与 `POST /items` 读写内存列表；
- 导出 `createHandler()` 便于测试在随机端口启动。

```powershell
npm start
npm test
```
