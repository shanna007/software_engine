/** 运营后台页面表单动作（POST）：管理员经浏览器 Cookie 审核/下架商品与处理投诉，成功后 303 回 /admin。 */
import { AppError, ERROR_CODES, LOG_EVENTS } from '../../shared/index.mjs';
import { resolveComplaint } from '../../data/complaints.mjs';
import { reviewProduct } from '../../data/products.mjs';
import { bodyOf, requireAdmin } from '../context.mjs';
import { runAction } from '../form-action.mjs';

const REVIEW_LOGS = Object.freeze({ approve: 'product.approved', reject: 'product.rejected', delist: 'product.delisted' });

export const routes = [
  {
    method: 'POST',
    path: '/admin/products/:id/:action',
    handler(ctx) {
      runAction(ctx, {
        back: '/admin', success: '/admin',
        fn: () => {
          const user = requireAdmin(ctx);
          const action = String(ctx.params.action ?? '');
          if (!REVIEW_LOGS[action]) throw new AppError(ERROR_CODES.NOT_FOUND, '资源不存在');
          const body = bodyOf(ctx);
          const result = reviewProduct(ctx.db, {
            productId: ctx.params.id, action, adminId: user.id, reason: body.reason, ip: ctx.clientIp,
          });
          ctx.logger.info(REVIEW_LOGS[action], {
            productId: result.product.id, adminId: user.id, from: result.from, to: result.to,
          });
          return result;
        },
      });
    },
  },
  {
    method: 'POST',
    path: '/admin/complaints/:id/resolve',
    handler(ctx) {
      runAction(ctx, {
        back: '/admin', success: '/admin',
        fn: () => {
          const user = requireAdmin(ctx);
          const body = bodyOf(ctx);
          const result = resolveComplaint(ctx.db, {
            complaintId: ctx.params.id, adminId: user.id, resolution: body.resolution, status: body.status,
            reason: body.reason, ip: ctx.clientIp,
          });
          ctx.logger.info(LOG_EVENTS.COMPLAINT_RESOLVED, {
            complaintId: result.complaint.id, orderNo: result.orderNo, from: result.from, to: result.to,
          });
          return result;
        },
      });
    },
  },
];

export default { routes };
