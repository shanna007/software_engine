/**
 * 切片领域路由挂载（与 src/web 既有路由不重复的补充端点）：
 *  - `POST /api/cart/items/:productId`（P2.T4 / src/cart）：修改已存在购物车项数量；
 *  - `GET /api/notifications?limit=`（FR-08 / src/notice）：本人订单的消息提醒与待办通知流（按订单隔离）。
 */
import { routes as cartRoutes } from '../../cart/routes.mjs';
import { routes as noticeRoutes } from '../../notice/routes.mjs';

export const routes = [
  ...cartRoutes.filter((route) => route.method === 'POST' && route.path === '/api/cart/items/:productId'),
  ...noticeRoutes.filter((route) => route.method === 'GET' && route.path === '/api/notifications'),
];

export default { routes };
