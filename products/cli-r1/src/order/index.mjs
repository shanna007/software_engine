/**
 * 订单状态机模块统一出口（P2.T5 / FR-05 / NFR-07）。
 *
 * 典型用法：
 *   import { performAction, getOrder, listOrders, resolveOrderAction, ORDER_STATUS } from '../order/index.mjs';
 *   const result = performAction(db, user, orderId, { action: 'cancel', reason: '误下单' });
 *   const descriptor = resolveOrderAction({ status: 'paid', action: 'start_delivery', actorRole: 'seller' });
 *
 * 所有状态变更都经由 src/data/orders.mjs 的 SQLite 写事务落地（条件更新 + 库存回补 + 只追加审计），
 * 本模块只做状态机判定、角色鉴权与越权审计，不持有任何进程内业务状态。
 */
export * from './state-machine.mjs';
export {
  performAction,
  getOrder,
  listOrders,
  availableActions,
  stateMachineDescription,
  orderService,
} from './service.mjs';

import orderStateMachine from './state-machine.mjs';
import orderService from './service.mjs';

export const order = Object.freeze({
  ...orderStateMachine,
  ...orderService,
  service: orderService,
});

export default order;
