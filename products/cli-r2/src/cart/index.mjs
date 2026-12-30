/**
 * P2.T4 cart + checkout module (FR-04 / NFR-03 / NFR-05).
 *
 * - `cart-repository.mjs`: persistent SQLite cart (cart_items) with stock-aware
 *   add/update/remove, each running in a write transaction.
 * - `checkout.mjs`: batch checkout that atomically reserves stock and splits
 *   orders per seller in ONE BEGIN IMMEDIATE transaction, rejecting the whole
 *   batch with STOCK_INSUFFICIENT (409) when any line lacks stock.
 *
 * Usage:
 *   import { getCart, addCartItem, createOrders } from '../cart/index.mjs';
 */
export {
  addCartItem,
  clearCartItems,
  getCart,
  removeCartItem,
  updateCartItem,
} from './cart-repository.mjs';
export { createOrders } from './checkout.mjs';
