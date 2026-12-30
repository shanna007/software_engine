/**
 * Shared domain constants for the campus second-hand marketplace.
 * Every module (services, web, tests) must import enum values from here so
 * that HTTP, SQLite CHECK constraints, UI labels and state machines agree.
 */

export const ROLES = Object.freeze({ STUDENT: 'student', ADMIN: 'admin' });
export const ROLE_VALUES = Object.freeze(Object.values(ROLES));
export const ROLE_LABELS = Object.freeze({ student: '学生', admin: '运营管理员' });

export const ORDER_STATUS = Object.freeze({
  PENDING_PAYMENT: 'pending_payment',
  PAID: 'paid',
  AWAITING_DELIVERY: 'awaiting_delivery',
  COMPLETED: 'completed',
  AFTER_SALE: 'after_sale',
  CANCELLED: 'cancelled',
});
export const ORDER_STATUS_VALUES = Object.freeze(Object.values(ORDER_STATUS));
export const ORDER_STATUS_LABELS = Object.freeze({
  pending_payment: '待付款',
  paid: '已付款',
  awaiting_delivery: '待交付',
  completed: '已完成',
  after_sale: '售后中',
  cancelled: '已取消',
});

export const ORDER_ACTIONS = Object.freeze({
  PAY: 'pay',
  CANCEL: 'cancel',
  PREPARE: 'prepare',
  COMPLETE: 'complete',
  OPEN_AFTER_SALE: 'open_after_sale',
  RESOLVE_AFTER_SALE: 'resolve_after_sale',
  REFUND: 'refund',
});
export const ORDER_ACTION_VALUES = Object.freeze(Object.values(ORDER_ACTIONS));
export const ORDER_ACTION_LABELS = Object.freeze({
  pay: '支付成功',
  cancel: '取消订单',
  prepare: '确认备货待自提',
  complete: '确认完成自提',
  open_after_sale: '申请售后',
  resolve_after_sale: '处理售后',
  refund: '退款完成',
});

export const PRODUCT_STATUS = Object.freeze({
  DRAFT: 'draft',
  PENDING_REVIEW: 'pending_review',
  PUBLISHED: 'published',
  REJECTED: 'rejected',
  OFF_SHELF: 'off_shelf',
});
export const PRODUCT_STATUS_VALUES = Object.freeze(Object.values(PRODUCT_STATUS));
export const PRODUCT_STATUS_LABELS = Object.freeze({
  draft: '草稿',
  pending_review: '待审核',
  published: '已发布',
  rejected: '审核驳回',
  off_shelf: '已下架',
});

export const PRODUCT_CONDITIONS = Object.freeze(['new', 'like_new', 'good', 'fair']);
export const PRODUCT_CONDITION_LABELS = Object.freeze({
  new: '全新',
  like_new: '几乎全新',
  good: '成色良好',
  fair: '有使用痕迹',
});
export const PRODUCT_CATEGORIES = Object.freeze([
  'textbooks',
  'electronics',
  'sports',
  'daily',
  'clothing',
  'other',
]);
export const PRODUCT_CATEGORY_LABELS = Object.freeze({
  textbooks: '教材书籍',
  electronics: '数码电子',
  sports: '运动户外',
  daily: '生活用品',
  clothing: '服饰鞋包',
  other: '其他',
});
export const PRODUCT_SORTS = Object.freeze(['newest', 'price_asc', 'price_desc']);
export const PRODUCT_SORT_LABELS = Object.freeze({
  newest: '最新发布',
  price_asc: '价格从低到高',
  price_desc: '价格从高到低',
});

export const PAYMENT_STATUS = Object.freeze({
  PENDING: 'pending',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partially_refunded',
});
export const PAYMENT_STATUS_VALUES = Object.freeze(Object.values(PAYMENT_STATUS));
export const PAYMENT_PROVIDER_SANDBOX = 'campus-sandbox-pay';
export const PAYMENT_STATUS_LABELS = Object.freeze({
  pending: '待支付',
  succeeded: '支付成功',
  failed: '支付失败',
  refunded: '已退款',
  partially_refunded: '部分退款',
});

export const REFUND_STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  COMPENSATING: 'compensating',
});
export const REFUND_STATUS_VALUES = Object.freeze(Object.values(REFUND_STATUS));
export const COMPENSATION_STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  RESOLVED: 'resolved',
  DEAD: 'dead',
});

export const COMPLAINT_STATUS = Object.freeze({
  OPEN: 'open',
  PROCESSING: 'processing',
  ESCALATED: 'escalated',
  RESOLVED: 'resolved',
  REJECTED: 'rejected',
  CLOSED: 'closed',
});
export const COMPLAINT_STATUS_VALUES = Object.freeze(Object.values(COMPLAINT_STATUS));
export const COMPLAINT_STATUS_LABELS = Object.freeze({
  open: '待处理',
  processing: '处理中',
  escalated: '已升级',
  resolved: '已解决',
  rejected: '已驳回',
  closed: '已关闭',
});
export const COMPLAINT_TARGETS = Object.freeze(['product', 'seller']);

export const SHIPPING_METHODS = Object.freeze({ CAMPUS_PICKUP: 'campus_pickup' });
export const SHIPPING_METHOD_LABELS = Object.freeze({ campus_pickup: '校内自提' });

export const SESSION_COOKIE = 'cm_session';
export const REFRESH_COOKIE = 'cm_refresh';
export const PAYMENT_SIGNATURE_HEADER = 'x-payment-signature';
export const REQUEST_ID_HEADER = 'x-request-id';

export const LIMITS = Object.freeze({
  IMAGE_MAX_COUNT: 9,
  IMAGE_MAX_BYTES: 5 * 1024 * 1024,
  IMAGE_MIME_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
  PRODUCT_TITLE_MAX: 120,
  PRODUCT_DESCRIPTION_MAX: 2000,
  PRODUCT_STOCK_MAX: 9999,
  PRODUCT_PRICE_MAX_CENTS: 100_000_000_000,
  CART_MAX_QTY: 99,
  ORDER_MAX_ITEMS: 50,
  MESSAGE_MAX: 1000,
  REVIEW_COMMENT_MAX: 500,
  COMPLAINT_SUBJECT_MAX: 120,
  COMPLAINT_DESCRIPTION_MAX: 2000,
  KEYWORD_MAX: 100,
  PAGE_SIZE_DEFAULT: 20,
  PAGE_SIZE_MAX: 100,
  JSON_BODY_MAX_BYTES: 1024 * 1024,
  FORM_BODY_MAX_BYTES: 256 * 1024,
});

export const TTL = Object.freeze({
  ACCESS_TOKEN_MS: 2 * 60 * 60 * 1000,
  REFRESH_TOKEN_MS: 30 * 24 * 60 * 60 * 1000,
  COMPLAINT_SLA_MS: 24 * 60 * 60 * 1000,
  COMPLAINT_REMINDER_MS: 4 * 60 * 60 * 1000,
  SANDBOX_TICKET_MS: 10 * 60 * 1000,
  PAYMENT_CALLBACK_MAX_AGE_MS: 24 * 60 * 60 * 1000,
});

/** Refund policy constants (all money is integer cents). */
export const REFUND_POLICY = Object.freeze({
  /** Deducted once from the remaining amount when the order has been shipped/handed over. */
  SHIPPED_DEDUCTION_CENTS: 500,
});

export const CREDIT_POLICY = Object.freeze({
  DEFAULT_SCORE: 100,
  MIN_SCORE: 0,
  MAX_SCORE: 1000,
});

export const AUDIT_ACTIONS = Object.freeze({
  AUTH_LOGIN: 'auth.login',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_REFRESH: 'auth.refresh',
  PRODUCT_CREATE: 'product.create',
  PRODUCT_SUBMIT: 'product.submit',
  PRODUCT_APPROVE: 'product.approve',
  PRODUCT_REJECT: 'product.reject',
  PRODUCT_OFF_SHELF: 'product.off_shelf',
  ORDER_CREATE: 'order.create',
  ORDER_CANCEL: 'order.cancel',
  ORDER_TRANSITION: 'order.transition',
  PAYMENT_CALLBACK: 'payment.callback',
  REFUND_REQUEST: 'refund.request',
  REFUND_FAILED: 'refund.failed',
  REFUND_COMPLETE: 'refund.complete',
  COMPLAINT_CREATE: 'complaint.create',
  COMPLAINT_ESCALATE: 'complaint.escalate',
  COMPLAINT_RESOLVE: 'complaint.resolve',
  PERMISSION_DENIED: 'permission.denied',
  ADMIN_DASHBOARD_VIEW: 'admin.dashboard.view',
  ADMIN_REPORT_EXPORT: 'admin.report.export',
});

export const SYSTEM_ACTOR = Object.freeze({ id: null, role: 'system' });
