/** 带重试上限的队列轮询执行器。 */
export function createQueue() {
  const items = [];
  return {push: job => items.push({...job, attempts: 0}), take: () => items.shift(), size: () => items.length};
}
export async function runOnce(queue, handler) {
  const stats = {processed: 0, retried: 0, failed: 0};
  let job = queue.take();
  while (job) {
    try { await handler(job); stats.processed += 1; }
    catch {
      if (job.attempts + 1 < (job.maxAttempts ?? 3)) { job.attempts += 1; queue.push(job); stats.retried += 1; }
      else stats.failed += 1;
    }
    job = queue.take();
  }
  return stats;
}
