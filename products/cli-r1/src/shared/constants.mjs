/**
 * 共享领域常量 —— FR-01 ~ FR-16 / NFR-01 ~ NFR-07 的唯一事实来源。
 *
 * 约定：
 *  - 枚举值统一使用小写 snake_case；数据库 CHECK 约束、API 校验、状态机与页面文案都必须引用本文件。
 *  - 金额一律使用整数「分」（字段名以 Cents 结尾）；时间戳一律使用 ISO-8601 UTC 字符串。
 *  - 本文件只包含纯数据，不依赖任何其他模块，可被任意层安全导入。
 */

export const ROLES = Object.freeze({ STUDENT: 'student', ADMIN: 'admin' });
export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

/* ----------------------------- 订单（FR-05） ----------------------------- */
export const ORDER_STATUS = Object.freeze({
  PENDING_PAYMENT: 'pending_payment',
  PAID: 'paid',
  PENDING_DELIVERY: 'pending_delivery',
  COMPLETED: 'completed',
  AFTER_SALE: 'after_sale',
  CANCELLED: 'cancelled',
});
export const ORDER_STATUS_VALUES = Object.freeze(Object.values(ORDER_STATUS));
export const ORDER_STATUS_LABELS = Object.freeze({
  pending_payment: '待付款',
  paid: '已付款',
  pending_delivery: '待交付',
  completed: '已完成',
  after_sale: '售后中',
  cancelled: '已取消',
});

/* ------------------------ 商品 / 搜索（FR-02/03/11） ---------------------- */
export const PRODUCT_STATUS = Object.freeze({
  PENDING_REVIEW: 'pending_review',
  ON_SALE: 'on_sale',
  REJECTED: 'rejected',
  DELISTED: 'delisted',
});
export const PRODUCT_STATUS_VALUES = Object.freeze(Object.values(PRODUCT_STATUS));
export const PRODUCT_STATUS_LABELS = Object.freeze({
  pending_review: '待审核',
  on_sale: '在售',
  rejected: '审核未通过',
  delisted: '已下架',
});

export const PRODUCT_CONDITIONS = Object.freeze({
  BRAND_NEW: 'brand_new',
  LIKE_NEW: 'like_new',
  GOOD: 'good',
  FAIR: 'fair',
});
export const PRODUCT_CONDITION_VALUES = Object.freeze(Object.values(PRODUCT_CONDITIONS));
export const PRODUCT_CONDITION_LABELS = Object.freeze({
  brand_new: '全新',
  like_new: '几乎全新',
  good: '轻微使用痕迹',
  fair: '明显使用痕迹',
});

export const PRODUCT_DEFAULTS = Object.freeze({
  CATEGORY: '其他',
  DEPARTMENT: '其他',
  STOCK: 1,
  MIN_STOCK: 1,
  MAX_STOCK: 9999,
  TITLE_MIN: 1,
  TITLE_MAX: 80,
  DESCRIPTION_MAX: 2000,
  FACET_MAX: 40,
  CAMPUS_MAX: 40,
});

export const SEARCH_SORTS = Object.freeze({
  NEWEST: 'newest',
  PRICE_ASC: 'price_asc',
  PRICE_DESC: 'price_desc',
});
export const SEARCH_SORT_VALUES = Object.freeze(Object.values(SEARCH_SORTS));
export const SEARCH_DEFAULTS = Object.freeze({
  PAGE: 1,
  PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
  MAX_KEYWORD_LENGTH: 100,
});

/* --------------------- 图片上传（FR-02 / 5MB 约束） ---------------------- */
export const IMAGE_LIMITS = Object.freeze({
  MAX_FILES: 9,
  MIN_BYTES_PER_FILE: 1,
  MAX_BYTES_PER_FILE: 5 * 1024 * 1024,
  ALLOWED_MIME_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  COMPRESS_MAX_DIMENSION: 1600,
  COMPRESS_JPEG_QUALITY: 80,
});

/* ---------------------- 履约方式（首版仅校内自提） ----------------------- */
export const FULFILLMENT = Object.freeze({ CAMPUS_PICKUP: 'campus_pickup' });
export const FULFILLMENT_VALUES = Object.freeze(Object.values(FULFILLMENT));
export const FULFILLMENT_LABELS = Object.freeze({ campus_pickup: '校内自提' });

/* ------------------------- 会话（FR-01 / NFR-07） ------------------------ */
export const SESSION = Object.freeze({
  COOKIE_NAME: 'sid',
  TOKEN_BYTES: 32,
  TTL_MS: 24 * 60 * 60 * 1000,
  REFRESH_THRESHOLD_MS: 12 * 60 * 60 * 1000,
});

/* ------------------------- 支付（FR-06 / 沙箱） -------------------------- */
export const PAYMENT = Object.freeze({
  PROVIDER_SANDBOX: 'sandbox',
  SIGNATURE_HEADER: 'x-payment-signature',
  TOKEN_HEADER: 'x-payment-token',
  SIGNATURE_PREFIX: 'sha256=',
  CALLBACK_STATUS: Object.freeze({ SUCCEEDED: 'succeeded', FAILED: 'failed' }),
  CALLBACK_RESULTS: Object.freeze({ APPLIED: 'applied', DUPLICATE: 'duplicate' }),
});
export const PAYMENT_STATUS = Object.freeze({
  PENDING: 'pending',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
});

/* ------------------------- 退款与补偿（FR-07） --------------------------- */
export const REFUND_STATUS = Object.freeze({
  PENDING: 'pending',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  COMPENSATING: 'compensating',
  COMPENSATED: 'compensated',
});
export const REFUND_STATUS_VALUES = Object.freeze(Object.values(REFUND_STATUS));
export const COMPENSATION_STATUS = Object.freeze({
  QUEUED: 'queued',
  PROCESSING: 'processing',
  RESOLVED: 'resolved',
  EXHAUSTED: 'exhausted',
});
export const COMPENSATION_STATUS_VALUES = Object.freeze(Object.values(COMPENSATION_STATUS));

/* ------------------------- 投诉工单（FR-10 / FR-12） ---------------------- */
export const COMPLAINT_STATUS = Object.freeze({
  OPEN: 'open',
  PROCESSING: 'processing',
  ESCALATED: 'escalated',
  RESOLVED: 'resolved',
  REJECTED: 'rejected',
});
export const COMPLAINT_STATUS_VALUES = Object.freeze(Object.values(COMPLAINT_STATUS));
export const COMPLAINT_STATUS_LABELS = Object.freeze({
  open: '待处理',
  processing: '处理中',
  escalated: '已升级',
  resolved: '已解决',
  rejected: '已驳回',
});
export const COMPLAINT = Object.freeze({
  DEFAULT_SLA_HOURS: 24,
  DEFAULT_SWEEP_INTERVAL_MS: 60_000,
  ACTIVE_STATUSES: Object.freeze(['open', 'processing', 'escalated']),
  TARGET_TYPES: Object.freeze(['product', 'seller']),
  REASON_MAX: 1000,
  RESOLUTION_MAX: 1000,
});

/* ---------------------- 评价 / 信用分 / 站内消息（FR-08/09） -------------- */
export const REVIEW = Object.freeze({
  MIN_RATING: 1,
  MAX_RATING: 5,
  MAX_COMMENT_LENGTH: 500,
  DIRECTIONS: Object.freeze(['buyer_to_seller', 'seller_to_buyer']),
});
export const CREDIT = Object.freeze({
  INITIAL_SCORE: 100,
  MIN_SCORE: 0,
  MAX_SCORE: 150,
  RATING_DELTAS: Object.freeze({ 1: -5, 2: -2, 3: 0, 4: 2, 5: 5 }),
});
export const MESSAGE = Object.freeze({ MAX_LENGTH: 1000 });

/* ----------------------------- 审计（FR-11/13/14） ----------------------- */
export const AUDIT_ACTIONS = Object.freeze({
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGOUT: 'auth.logout',
  AUTHZ_FORBIDDEN: 'authz.forbidden',
  PRODUCT_SUBMITTED: 'product.submitted',
  PRODUCT_APPROVED: 'product.approved',
  PRODUCT_REJECTED: 'product.rejected',
  PRODUCT_DELISTED: 'product.delisted',
  ORDER_CREATED: 'order.created',
  ORDER_CANCELLED: 'order.cancelled',
  ORDER_STATUS_CHANGED: 'order.status_changed',
  PAYMENT_SUCCEEDED: 'payment.succeeded',
  REFUND_SUCCEEDED: 'refund.succeeded',
  REFUND_FAILED: 'refund.failed',
  COMPLAINT_CREATED: 'complaint.created',
  COMPLAINT_ESCALATED: 'complaint.escalated',
  COMPLAINT_RESOLVED: 'complaint.resolved',
  REPORT_EXPORTED: 'report.exported',
});
/** 审计记录必须包含的字段（数据库列名为 snake_case，见 contracts.md）。 */
export const AUDIT_REQUIRED_FIELDS = Object.freeze([
  'actorId', 'action', 'objectType', 'objectId', 'afterState', 'createdAt',
]);

/* ------------------- SQLite 表名契约（NFR-07：15 张业务表） --------------- */
export const TABLES = Object.freeze({
  USERS: 'users',
  SESSIONS: 'sessions',
  PRODUCTS: 'products',
  PRODUCT_IMAGES: 'product_images',
  CART_ITEMS: 'cart_items',
  ORDERS: 'orders',
  ORDER_ITEMS: 'order_items',
  PAYMENTS: 'payments',
  PAYMENT_CALLBACKS: 'payment_callbacks',
  REFUNDS: 'refunds',
  REFUND_COMPENSATIONS: 'refund_compensations',
  ORDER_MESSAGES: 'order_messages',
  REVIEWS: 'reviews',
  COMPLAINTS: 'complaints',
  AUDIT_LOGS: 'audit_logs',
});

/* ------------------------------ 路由契约 -------------------------------- */
export const API_PREFIX = '/api';
export const ADMIN_PATH_PREFIXES = Object.freeze(['/api/admin', '/admin']);
export const HEALTH_PATHS = Object.freeze({ LIVENESS: '/healthz', READINESS: '/readyz' });
export const BROWSER_PAGES = Object.freeze([
  '/', '/products', '/products/:id', '/cart', '/orders', '/profile',
]);

/* ------------------------------ 环境变量 -------------------------------- */
export const ENV_KEYS = Object.freeze({
  DB_PATH: 'DB_PATH',
  PORT: 'PORT',
  HOST: 'HOST',
  UPLOAD_DIR: 'UPLOAD_DIR',
  PAYMENT_WEBHOOK_SECRET: 'PAYMENT_WEBHOOK_SECRET',
  PII_ENCRYPTION_KEY: 'PII_ENCRYPTION_KEY',
  SESSION_TTL_MS: 'SESSION_TTL_MS',
  COMPLAINT_SLA_HOURS: 'COMPLAINT_SLA_HOURS',
  COMPLAINT_SWEEP_INTERVAL_MS: 'COMPLAINT_SWEEP_INTERVAL_MS',
  ADMIN_STUDENT_IDS: 'ADMIN_STUDENT_IDS',
  ADMIN_NAME: 'ADMIN_NAME',
  LOG_LEVEL: 'LOG_LEVEL',
  NODE_ENV: 'NODE_ENV',
});
