# 后台轮询 Worker 模板

- `createQueue()` 入队与取任务；
- `runOnce(queue, handler, maxRetries)` 执行一轮并返回统计；
- 处理器抛错时任务重新入队直到达到重试上限。
