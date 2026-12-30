/**
 * Public response serializers. These are the ONLY safe way to return users and
 * orders: raw studentId / phone / encrypted columns / token hashes never leave
 * the server (NFR-04). Serializers accept snake_case SQLite rows or camelCase objects.
 */
import {
  COMPLAINT_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PRODUCT_CATEGORY_LABELS,
  PRODUCT_CONDITION_LABELS,
  PRODUCT_STATUS_LABELS,
  ROLE_LABELS,
} from './constants.mjs';
import { formatCents } from './money.mjs';
import { allowedActions } from './order-state.mjs';

function pick(row, snake, camel, fallback = null) {
  if (!row) return fallback;
  const value = row[snake] ?? row[camel];
  return value === undefined ? fallback : value;
}

function safeJson(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function publicUser(row) {
  if (!row) return null;
  const role = pick(row, 'role', 'role', 'student');
  return {
    id: pick(row, 'id', 'id'),
    name: pick(row, 'name', 'name'),
    role,
    roleLabel: ROLE_LABELS[role] ?? role,
    studentIdMasked: pick(row, 'student_id_masked', 'studentIdMasked'),
    phoneMasked: pick(row, 'phone_masked', 'phoneMasked'),
    department: pick(row, 'department', 'department'),
    campus: pick(row, 'campus', 'campus'),
    creditScore: pick(row, 'credit_score', 'creditScore', 0),
    status: pick(row, 'status', 'status', 'active'),
    createdAt: pick(row, 'created_at', 'createdAt'),
  };
}

export function publicImage(row) {
  if (!row) return null;
  const storageKey = pick(row, 'storage_key', 'storageKey');
  return {
    id: pick(row, 'id', 'id'),
    url: `/uploads/${encodeURIComponent(storageKey)}`,
    mimeType: pick(row, 'mime_type', 'mimeType'),
    sizeBytes: pick(row, 'size_bytes', 'sizeBytes'),
    width: pick(row, 'width', 'width'),
    height: pick(row, 'height', 'height'),
    sortOrder: pick(row, 'sort_order', 'sortOrder', 0),
  };
}

export function publicProduct(row, { images = [], seller = null } = {}) {
  if (!row) return null;
  const priceCents = pick(row, 'price_cents', 'priceCents', 0);
  const status = pick(row, 'status', 'status');
  const condition = pick(row, 'condition_grade', 'conditionGrade');
  const category = pick(row, 'category', 'category');
  return {
    id: pick(row, 'id', 'id'),
    sellerId: pick(row, 'seller_id', 'sellerId'),
    seller: seller ? publicUser(seller) : undefined,
    title: pick(row, 'title', 'title'),
    description: pick(row, 'description', 'description', ''),
    conditionGrade: condition,
    conditionLabel: PRODUCT_CONDITION_LABELS[condition] ?? condition,
    priceCents,
    priceYuan: formatCents(priceCents),
    stock: pick(row, 'stock', 'stock', 0),
    category,
    categoryLabel: PRODUCT_CATEGORY_LABELS[category] ?? category,
    department: pick(row, 'department', 'department', ''),
    campus: pick(row, 'campus', 'campus'),
    status,
    statusLabel: PRODUCT_STATUS_LABELS[status] ?? status,
    rejectReason: pick(row, 'reject_reason', 'rejectReason'),
    offShelfReason: pick(row, 'off_shelf_reason', 'offShelfReason'),
    publishedAt: pick(row, 'published_at', 'publishedAt'),
    createdAt: pick(row, 'created_at', 'createdAt'),
    updatedAt: pick(row, 'updated_at', 'updatedAt'),
    images: images.map(publicImage),
  };
}

export function publicOrderItem(row) {
  if (!row) return null;
  const unitPriceCents = pick(row, 'unit_price_cents', 'unitPriceCents', 0);
  return {
    id: pick(row, 'id', 'id'),
    productId: pick(row, 'product_id', 'productId'),
    title: pick(row, 'title_snapshot', 'titleSnapshot', pick(row, 'title', 'title')),
    conditionGrade: pick(row, 'condition_grade_snapshot', 'conditionGradeSnapshot'),
    unitPriceCents,
    unitPriceYuan: formatCents(unitPriceCents),
    quantity: pick(row, 'quantity', 'quantity', 1),
    subtotalCents: pick(row, 'subtotal_cents', 'subtotalCents', 0),
    subtotalYuan: formatCents(pick(row, 'subtotal_cents', 'subtotalCents', 0)),
  };
}

export function publicOrder(row, items = []) {
  if (!row) return null;
  const status = pick(row, 'status', 'status');
  const totalAmountCents = pick(row, 'total_amount_cents', 'totalAmountCents', 0);
  return {
    id: pick(row, 'id', 'id'),
    orderNo: pick(row, 'order_no', 'orderNo'),
    checkoutGroupNo: pick(row, 'checkout_group_no', 'checkoutGroupNo'),
    buyerId: pick(row, 'buyer_id', 'buyerId'),
    sellerId: pick(row, 'seller_id', 'sellerId'),
    status,
    statusLabel: ORDER_STATUS_LABELS[status] ?? status,
    goodsAmountCents: pick(row, 'goods_amount_cents', 'goodsAmountCents', 0),
    handlingFeeCents: pick(row, 'handling_fee_cents', 'handlingFeeCents', 0),
    totalAmountCents,
    totalAmountYuan: formatCents(totalAmountCents),
    refundedAmountCents: pick(row, 'refunded_amount_cents', 'refundedAmountCents', 0),
    pickupCampus: pick(row, 'pickup_campus', 'pickupCampus'),
    pickupNote: pick(row, 'pickup_note', 'pickupNote'),
    shipped: Boolean(pick(row, 'shipped', 'shipped', 0)),
    shippedAt: pick(row, 'shipped_at', 'shippedAt'),
    paidAt: pick(row, 'paid_at', 'paidAt'),
    completedAt: pick(row, 'completed_at', 'completedAt'),
    cancelledAt: pick(row, 'cancelled_at', 'cancelledAt'),
    cancelReason: pick(row, 'cancel_reason', 'cancelReason'),
    createdAt: pick(row, 'created_at', 'createdAt'),
    updatedAt: pick(row, 'updated_at', 'updatedAt'),
    allowedActions: allowedActions(status),
    items: items.map(publicOrderItem),
  };
}

export function publicMessage(row) {
  return {
    id: pick(row, 'id', 'id'),
    orderId: pick(row, 'order_id', 'orderId'),
    senderId: pick(row, 'sender_id', 'senderId'),
    body: pick(row, 'body', 'body'),
    createdAt: pick(row, 'created_at', 'createdAt'),
  };
}

export function publicReview(row) {
  return {
    id: pick(row, 'id', 'id'),
    orderId: pick(row, 'order_id', 'orderId'),
    reviewerId: pick(row, 'reviewer_id', 'reviewerId'),
    revieweeId: pick(row, 'reviewee_id', 'revieweeId'),
    reviewerRole: pick(row, 'reviewer_role', 'reviewerRole'),
    rating: pick(row, 'rating', 'rating'),
    comment: pick(row, 'comment', 'comment', ''),
    creditDelta: pick(row, 'credit_delta', 'creditDelta', 0),
    createdAt: pick(row, 'created_at', 'createdAt'),
  };
}

export function publicComplaint(row) {
  const status = pick(row, 'status', 'status');
  return {
    id: pick(row, 'id', 'id'),
    complaintNo: pick(row, 'complaint_no', 'complaintNo'),
    complainantId: pick(row, 'complainant_id', 'complainantId'),
    targetType: pick(row, 'target_type', 'targetType'),
    productId: pick(row, 'product_id', 'productId'),
    sellerId: pick(row, 'seller_id', 'sellerId'),
    orderId: pick(row, 'order_id', 'orderId'),
    subject: pick(row, 'subject', 'subject'),
    description: pick(row, 'description', 'description'),
    status,
    statusLabel: COMPLAINT_STATUS_LABELS[status] ?? status,
    assignedAdminId: pick(row, 'assigned_admin_id', 'assignedAdminId'),
    dueAt: pick(row, 'due_at', 'dueAt'),
    escalatedAt: pick(row, 'escalated_at', 'escalatedAt'),
    resolution: pick(row, 'resolution', 'resolution'),
    resolvedAt: pick(row, 'resolved_at', 'resolvedAt'),
    createdAt: pick(row, 'created_at', 'createdAt'),
    updatedAt: pick(row, 'updated_at', 'updatedAt'),
  };
}

export function publicAuditLog(row) {
  return {
    id: pick(row, 'id', 'id'),
    actorId: pick(row, 'actor_id', 'actorId'),
    actorRole: pick(row, 'actor_role', 'actorRole'),
    action: pick(row, 'action', 'action'),
    objectType: pick(row, 'object_type', 'objectType'),
    objectId: pick(row, 'object_id', 'objectId'),
    orderNo: pick(row, 'order_no', 'orderNo'),
    before: safeJson(pick(row, 'before_state', 'beforeState')),
    after: safeJson(pick(row, 'after_state', 'afterState')),
    reason: pick(row, 'reason', 'reason'),
    requestId: pick(row, 'request_id', 'requestId'),
    createdAt: pick(row, 'created_at', 'createdAt'),
  };
}
