/**
 * Idempotent empty-database seed (external browser gate requirement).
 * When `products` has zero rows, persist 4 published, in-stock products into
 * SQLite inside one write transaction. They are ordinary DB rows afterwards:
 * search, carts, orders and admin moderation all operate on SQLite, never on
 * an in-memory sample array.
 */
import { resolvePiiSecret } from './config.mjs';
import { createPiiProtector, maskStudentId } from './crypto.mjs';
import { withWriteTransaction } from './transaction.mjs';

const SEED_SELLER = Object.freeze({
  studentId: 'seed-seller',
  name: '校园自营卖家',
  department: '后勤服务中心',
  campus: '主校区',
});

/** Persisted on first boot only; not returned directly by any API. */
export const SEED_CATALOG = Object.freeze([
  Object.freeze({
    title: '高等数学（第七版）上册 教材',
    description: '同济大学数学系编写，正版教材，页内有少量重点笔记，适合大一高等数学课程使用。',
    conditionGrade: 'good',
    priceCents: 2800,
    stock: 6,
    category: 'textbooks',
    department: '数学学院',
    campus: '主校区',
  }),
  Object.freeze({
    title: '捷安特山地自行车 通勤代步车',
    description: '21 速山地自行车，车架无变形，刹车灵敏，已更换新轮胎，主校区可当面试骑自提。',
    conditionGrade: 'good',
    priceCents: 36000,
    stock: 2,
    category: 'sports',
    department: '体育学院',
    campus: '主校区',
  }),
  Object.freeze({
    title: 'iPad Air 5 64G 平板电脑 蓝色',
    description: '自用平板，电池健康度良好，屏幕无划痕，含原装充电器和保护壳，东校区自提。',
    conditionGrade: 'like_new',
    priceCents: 219900,
    stock: 1,
    category: 'electronics',
    department: '计算机学院',
    campus: '东校区',
  }),
  Object.freeze({
    title: '宿舍护眼台灯 可充电折叠款',
    description: '三档色温护眼台灯，type-c 充电，续航正常，适合宿舍书桌使用。',
    conditionGrade: 'like_new',
    priceCents: 3500,
    stock: 8,
    category: 'daily',
    department: '外国语学院',
    campus: '主校区',
  }),
]);

function ensureSeedSeller(db, protector, nowIso) {
  const studentIdHash = protector.hash(SEED_SELLER.studentId);
  const existing = db.prepare('SELECT id FROM users WHERE student_id_hash = ?').get(studentIdHash);
  if (existing) return Number(existing.id);
  const result = db.prepare(`
    INSERT INTO users
      (student_id_hash, student_id_enc, student_id_masked, name, role, department, campus,
       credit_score, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'student', ?, ?, 100, 'active', ?, ?)
  `).run(
    studentIdHash,
    protector.encrypt(SEED_SELLER.studentId),
    maskStudentId(SEED_SELLER.studentId),
    SEED_SELLER.name,
    SEED_SELLER.department,
    SEED_SELLER.campus,
    nowIso,
    nowIso,
  );
  return Number(result.lastInsertRowid);
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ env?: Record<string, string|undefined>, now?: Date|string|number, pii?: ReturnType<typeof createPiiProtector> }} [options]
 * @returns {{ seeded: boolean, count: number, sellerId?: number }}
 */
export function ensureSeedData(db, { env = process.env, now = new Date(), pii } = {}) {
  const nowIso = new Date(now).toISOString();
  const baseMs = new Date(now).getTime();
  return withWriteTransaction(db, () => {
    const current = db.prepare('SELECT COUNT(*) AS count FROM products').get();
    const count = Number(current?.count ?? 0);
    if (count > 0) return { seeded: false, count };

    const protector = pii ?? createPiiProtector(resolvePiiSecret(env));
    const sellerId = ensureSeedSeller(db, protector, nowIso);
    const insert = db.prepare(`
      INSERT INTO products
        (seller_id, title, description, condition_grade, price_cents, stock, category,
         department, campus, status, reviewed_at, published_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, ?)
    `);
    SEED_CATALOG.forEach((product, index) => {
      const publishedAt = new Date(baseMs - index * 60_000).toISOString();
      const createdAt = new Date(baseMs - index * 60_000 - 3_600_000).toISOString();
      insert.run(
        sellerId,
        product.title,
        product.description,
        product.conditionGrade,
        product.priceCents,
        product.stock,
        product.category,
        product.department,
        product.campus,
        nowIso,
        publishedAt,
        createdAt,
        nowIso,
      );
    });
    return { seeded: true, count: SEED_CATALOG.length, sellerId };
  });
}
