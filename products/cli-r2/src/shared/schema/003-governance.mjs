/**
 * Migration 003: in-order messages, bilateral reviews, complaints with SLA
 * escalation, append-only audit log and operational alerts.
 */
export default {
  version: 3,
  name: 'governance_messages_reviews_complaints_audit',
  statements: [
    `CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 1000),
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_messages_order ON messages(order_id, id)`,
    `CREATE TABLE reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
      reviewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reviewee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('buyer', 'seller')),
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5 AND typeof(rating) = 'integer'),
      comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 500),
      credit_delta INTEGER NOT NULL CHECK (credit_delta BETWEEN -2 AND 2),
      created_at TEXT NOT NULL,
      UNIQUE (order_id, reviewer_id),
      UNIQUE (order_id, reviewer_role),
      CHECK (reviewer_id <> reviewee_id)
    )`,
    `CREATE INDEX idx_reviews_reviewee ON reviews(reviewee_id, id DESC)`,
    `CREATE TABLE complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_no TEXT NOT NULL UNIQUE,
      complainant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      target_type TEXT NOT NULL CHECK (target_type IN ('product', 'seller')),
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      seller_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
      subject TEXT NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 120),
      description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 2000),
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'processing', 'escalated', 'resolved', 'rejected', 'closed')),
      priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
      assigned_admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      due_at TEXT NOT NULL,
      escalated_at TEXT,
      resolution TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (target_type <> 'product' OR product_id IS NOT NULL)
    )`,
    `CREATE INDEX idx_complaints_sla ON complaints(status, due_at)`,
    `CREATE INDEX idx_complaints_complainant ON complaints(complainant_id, id DESC)`,
    `CREATE INDEX idx_complaints_seller ON complaints(seller_id, id DESC)`,
    `CREATE INDEX idx_complaints_created ON complaints(created_at, id DESC)`,
    `CREATE TABLE complaint_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      type TEXT NOT NULL CHECK (type IN ('created', 'assigned', 'escalated', 'resolved', 'rejected', 'closed', 'note')),
      note TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_complaint_events_complaint ON complaint_events(complaint_id, id)`,
    `CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_role TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      object_type TEXT NOT NULL,
      object_id TEXT,
      order_no TEXT,
      before_state TEXT,
      after_state TEXT,
      reason TEXT,
      request_id TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_audit_logs_order ON audit_logs(order_no, id DESC)`,
    `CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC, id DESC)`,
    `CREATE INDEX idx_audit_logs_actor ON audit_logs(actor_id, id DESC)`,
    `CREATE INDEX idx_audit_logs_action ON audit_logs(action, id DESC)`,
    `CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only');
    END`,
    `CREATE TRIGGER trg_audit_logs_no_delete BEFORE DELETE ON audit_logs BEGIN
      SELECT RAISE(ABORT, 'audit_logs is append-only');
    END`,
    `CREATE TABLE alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warning' CHECK (severity IN ('info', 'warning', 'critical')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      ref_type TEXT,
      ref_id TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
      acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_alerts_status ON alerts(status, created_at DESC, id DESC)`,
  ],
};
