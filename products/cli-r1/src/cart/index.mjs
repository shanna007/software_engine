/**
 * 购物车与下单模块统一出口（FR-04 / NFR-03 / NFR-05）。
 *
 * 典型用法：
 *   import { getCart, addItem, placeOrder } from '../cart/index.mjs';
 *   const cart = addItem(db, ctx.user, { productId, quantity: 2 });
 *   const placed = placeOrder(db, ctx.user, { fulfillment: 'campus_pickup' });
 *
 * 所有写操作由底层 SQLite 写事务保证原子性；本模块不持有进程内业务状态。
 */
import service from './service.mjs';

export {
  getCart,
  addItem,
  updateItem,
  removeItem,
  clearCart,
  placeOrder,
  cartService,
} from './service.mjs';
export { routes as cartRoutes } from './routes.mjs';

const { getCart, addItem, updateItem, removeItem, clearCart, placeOrder } = service;

export const cart = Object.freeze({
  getCart, addItem, updateItem, removeItem, clearCart, placeOrder,
});

export default cart;
