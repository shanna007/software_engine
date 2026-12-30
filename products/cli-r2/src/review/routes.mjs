/**
 * Single mount point for the FR-09/FR-10 module. A caller holding the shared
 * web router (`createRouter()`) and context `{ db, ... }` can wire the whole
 * review + complaint surface (JSON API and browser pages) with:
 *
 *   registerReviewRoutes(router, ctx);
 */
import { registerReviewApiRoutes } from './routes-api.mjs';
import { registerReviewPageRoutes } from './routes-pages.mjs';

export function registerReviewRoutes(router, ctx) {
  if (!router || typeof router.get !== 'function' || typeof router.post !== 'function') {
    throw new TypeError('registerReviewRoutes(router, ctx) requires a router with get/post');
  }
  if (!ctx || !ctx.db) throw new TypeError('registerReviewRoutes(router, ctx) requires ctx.db');
  registerReviewApiRoutes(router, ctx);
  registerReviewPageRoutes(router, ctx);
  return router;
}

export { registerReviewApiRoutes, registerReviewPageRoutes };
