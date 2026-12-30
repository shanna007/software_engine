/**
 * Migration 001: identity/session, catalog/inventory (with FTS5 trigram index),
 * product images and persistent carts.
 */
export default {
  version: 1,
  name: 'foundation_identity_catalog_cart',
  statements: [
    `CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id_hash TEXT NOT NULL UNIQUE,
      student_id_enc TEXT NOT NULL,
      student_id_masked TEXT NOT NULL,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
      role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
      phone_hash TEXT,
      phone_enc TEXT,
      phone_masked TEXT,
      department TEXT,
      campus TEXT,
      credit_score INTEGER NOT NULL DEFAULT 100 CHECK (credit_score BETWEEN 0 AND 1000),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_users_role ON users(role, status)`,
    `CREATE TABLE sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      access_token_hash TEXT NOT NULL UNIQUE,
      refresh_token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      access_expires_at TEXT NOT NULL,
      refresh_expires_at TEXT NOT NULL,
      last_seen_at TEXT,
      revoked_at TEXT,
      replaced_by_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL
    )`,
    `CREATE INDEX idx_sessions_user ON sessions(user_id, revoked_at)`,
    `CREATE INDEX idx_sessions_refresh_expiry ON sessions(refresh_expires_at)`,
    `CREATE TABLE products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
      description TEXT NOT NULL CHECK (length(description) <= 2000),
      condition_grade TEXT NOT NULL CHECK (condition_grade IN ('new', 'like_new', 'good', 'fair')),
      price_cents INTEGER NOT NULL CHECK (price_cents > 0 AND typeof(price_cents) = 'integer'),
      stock INTEGER NOT NULL DEFAULT 1 CHECK (stock >= 0 AND stock <= 9999 AND typeof(stock) = 'integer'),
      category TEXT NOT NULL DEFAULT 'other'
        CHECK (category IN ('textbooks', 'electronics', 'sports', 'daily', 'clothing', 'other')),
      department TEXT NOT NULL DEFAULT '' CHECK (length(department) <= 60),
      campus TEXT NOT NULL CHECK (length(trim(campus)) BETWEEN 1 AND 60),
      status TEXT NOT NULL DEFAULT 'pending_review'
        CHECK (status IN ('draft', 'pending_review', 'published', 'rejected', 'off_shelf')),
      reject_reason TEXT,
      off_shelf_reason TEXT,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT,
      published_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX idx_products_published_time ON products(status, published_at DESC, id DESC)`,
    `CREATE INDEX idx_products_status_price ON products(status, price_cents, id)`,
    `CREATE INDEX idx_products_category_price ON products(status, category, price_cents, id)`,
    `CREATE INDEX idx_products_campus_price ON products(status, campus, price_cents, id)`,
    `CREATE INDEX idx_products_department_price ON products(status, department, price_cents, id)`,
    `CREATE INDEX idx_products_category_time ON products(status, category, published_at DESC, id DESC)`,
    `CREATE INDEX idx_products_campus_time ON products(status, campus, published_at DESC, id DESC)`,
    `CREATE INDEX idx_products_department_time ON products(status, department, published_at DESC, id DESC)`,
    `CREATE INDEX idx_products_seller_created ON products(seller_id, created_at DESC, id DESC)`,
    `CREATE INDEX idx_products_moderation ON products(status, created_at DESC, id DESC)`,
    `CREATE VIRTUAL TABLE product_fts USING fts5(
      title, description, category, department, campus, tokenize = 'trigram'
    )`,
    `CREATE TRIGGER trg_products_fts_ai AFTER INSERT ON products BEGIN
      INSERT INTO product_fts(rowid, title, description, category, department, campus)
      VALUES (new.id, new.title, new.description, new.category, new.department, new.campus);
    END`,
    `CREATE TRIGGER trg_products_fts_au AFTER UPDATE OF title, description, category, department, campus ON products BEGIN
      DELETE FROM product_fts WHERE rowid = old.id;
      INSERT INTO product_fts(rowid, title, description, category, department, campus)
      VALUES (new.id, new.title, new.description, new.category, new.department, new.campus);
    END`,
    `CREATE TRIGGER trg_products_fts_ad AFTER DELETE ON products BEGIN
      DELETE FROM product_fts WHERE rowid = old.id;
    END`,
    `CREATE TABLE product_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 8),
      storage_key TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
      size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 5242880),
      width INTEGER CHECK (width IS NULL OR width > 0),
      height INTEGER CHECK (height IS NULL OR height > 0),
      sha256 TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (product_id, sort_order)
    )`,
    `CREATE INDEX idx_product_images_product ON product_images(product_id, sort_order)`,
    `CREATE TABLE cart_items (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 99),
      added_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, product_id)
    )`,
    `CREATE INDEX idx_cart_items_product ON cart_items(product_id)`,
  ],
};
