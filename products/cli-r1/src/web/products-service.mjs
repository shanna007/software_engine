/**
 * 商品发布服务适配器（API 与页面表单共用）：委托切片领域服务 `src/catalog/publish.mjs`
 * （字段校验 → 图片魔数校验/自动压缩/原子落盘 → SQLite 写事务创建商品与 product.submitted 审计）。
 */
import { publishProductFromContext } from '../catalog/publish.mjs';

/** 从请求上下文发布商品（初始 pending_review），返回商品视图；失败清理已写入图片并原样抛出 AppError。 */
export function publishProduct(ctx) {
  return publishProductFromContext(ctx);
}
