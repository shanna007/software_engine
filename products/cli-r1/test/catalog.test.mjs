// AC-02（FR-02）：商品发布（必填字段/校验）、最多 9 张图片、5MB 上限、图片自动压缩与真实落盘（真实服务 + 临时 SQLite）。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempEnv, startServer, call, postMultipart, login, withDb, makeRgba, prng,
} from '../test-support/harness.mjs';
import { encodePng } from '../src/web/images/png.mjs';
import { encodeJpeg } from '../src/web/images/jpeg-encode.mjs';

const t = makeTempEnv('campus-w3-catalog-', { ADMIN_STUDENT_IDS: 'admin', ADMIN_NAME: '运营管理员' });
let srv; let admin; let seller; let other;

const productRow = (id) => withDb(t.dbPath, (db) => db.prepare('SELECT * FROM products WHERE id = ?').get(id));
const imageRows = (id) => withDb(t.dbPath, (db) => db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order').all(id));
const uploadFiles = () => (fs.existsSync(t.uploadDir) ? fs.readdirSync(t.uploadDir) : []);
const baseProduct = (over = {}) => ({
  title: '高等数学 同济第七版', description: '九成新教材，附带课堂笔记', condition: 'good', price: '19.90',
  campus: '东校区', category: '教材', department: '计算机', stock: '3', ...over,
});

before(async () => {
  srv = await startServer(t.env);
  admin = await login(srv.base, 'admin', '任意');
  seller = await login(srv.base, '2023011', '卖家甲');
  other = await login(srv.base, '2023012', '卖家乙');
});

after(async () => {
  if (srv) await srv.stop();
  t.cleanup();
});

test('AC-02 JSON 发布：必填校验、初始待审核、审计落库、仅卖家/管理员可见', async () => {
  const unauth = await call(srv.base, 'POST', '/api/products', { body: baseProduct() });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.body.code, 'AUTH_SESSION_REQUIRED');

  const created = await call(srv.base, 'POST', '/api/products', { token: seller.token, body: baseProduct() });
  assert.equal(created.status, 201, created.text);
  const product = created.body.product;
  assert.ok(product.id.startsWith('prd_'));
  assert.equal(product.status, 'pending_review');
  assert.equal(product.publishedAt, null);
  assert.equal(product.priceCents, 1990);
  assert.equal(Number.isSafeInteger(product.priceCents), true);
  assert.equal(product.condition, 'good');
  assert.equal(product.conditionLabel, '轻微使用痕迹');
  assert.equal(product.category, '教材');
  assert.equal(product.department, '计算机');
  assert.equal(product.stock, 3);
  assert.equal(product.fulfillment, 'campus_pickup');
  assert.deepEqual(product.images, []);
  assert.equal(product.sellerId, seller.user.id);
  assert.equal(product.seller.name, '卖家甲');
  // 真实 SQLite 行与 product.submitted 审计
  const row = productRow(product.id);
  assert.equal(row.status, 'pending_review');
  assert.equal(row.price_cents, 1990);
  assert.equal(typeof row.price_cents, 'number');
  const audit = withDb(t.dbPath, (db) => db.prepare("SELECT * FROM audit_logs WHERE action = 'product.submitted' AND object_id = ?").get(product.id));
  assert.ok(audit, '应写入 product.submitted 审计');
  assert.equal(audit.actor_id, seller.user.id);
  assert.equal(JSON.parse(audit.after_state).status, 'pending_review');
  // 待审核商品对公众隐藏，卖家本人与管理员可见
  assert.equal((await call(srv.base, 'GET', `/api/products/${product.id}`)).status, 404);
  const bySeller = await call(srv.base, 'GET', `/api/products/${product.id}`, { token: seller.token });
  assert.equal(bySeller.status, 200);
  assert.equal(bySeller.body.product.id, product.id);
  assert.equal((await call(srv.base, 'GET', `/api/products/${product.id}`, { token: admin.token })).status, 200);
  assert.equal((await call(srv.base, 'GET', `/api/products/${product.id}`, { token: other.token })).status, 404);
  const mine = await call(srv.base, 'GET', '/api/me/products', { token: seller.token });
  assert.equal(mine.status, 200);
  assert.ok(mine.body.products.some((p) => p.id === product.id));
  assert.equal((await call(srv.base, 'GET', '/api/me/products')).status, 401);
  // 中文成色别名归一化 + priceCents 入口
  const alias = await call(srv.base, 'POST', '/api/products', { token: seller.token, body: baseProduct({ title: '成色别名测试', condition: '九成新', price: undefined, priceCents: 500 }) });
  assert.equal(alias.status, 201, alias.text);
  assert.equal(alias.body.product.condition, 'good');
  assert.equal(alias.body.product.priceCents, 500);
  // 审核通过后公开可见（发布后不可见 → 审核 → 可见）
  const approved = await call(srv.base, 'POST', `/api/admin/products/${product.id}/approve`, { token: admin.token, body: { reason: '通过' } });
  assert.equal(approved.status, 200, approved.text);
  assert.ok(approved.body.product.publishedAt);
  const publicView = await call(srv.base, 'GET', `/api/products/${product.id}`);
  assert.equal(publicView.status, 200);
  assert.equal(publicView.body.product.status, 'on_sale');
});

test('AC-02 非法发布输入被拒绝且不产生商品/图片行', async () => {
  const before = withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n);
  const cases = [
    [{ title: '' }, 400, 'VALIDATION_ERROR'],
    [{ description: '' }, 400, 'VALIDATION_ERROR'],
    [{ condition: 'broken' }, 400, 'VALIDATION_ERROR'],
    [{ campus: '' }, 400, 'VALIDATION_ERROR'],
    [{ price: '19.999' }, 400, 'MONEY_INVALID_AMOUNT'],
    [{ price: '-1' }, 400, 'MONEY_INVALID_AMOUNT'],
    [{ price: 'abc' }, 400, 'MONEY_INVALID_AMOUNT'],
    [{ price: undefined }, 400, 'VALIDATION_ERROR'],
    [{ stock: '0' }, 400, 'VALIDATION_ERROR'],
    [{ stock: '10000' }, 400, 'VALIDATION_ERROR'],
    [{ fulfillment: 'home_delivery' }, 400, 'ORDER_FULFILLMENT_UNSUPPORTED'],
  ];
  for (const [patch, status, code] of cases) {
    const res = await call(srv.base, 'POST', '/api/products', { token: seller.token, body: baseProduct({ title: '非法用例', ...patch }) });
    assert.equal(res.status, status, `${JSON.stringify(patch)} → ${res.text}`);
    assert.equal(res.body.code, code, JSON.stringify(patch));
  }
  const badJson = await call(srv.base, 'POST', '/api/products', { token: seller.token, raw: '{bad', headers: { 'content-type': 'application/json' } });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, 'VALIDATION_ERROR');
  assert.equal(withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n), before);
});

test('AC-02 multipart 最多 9 张图片 + 10 张/超 5MB/非法类型被拒绝 + 落盘可访问', async () => {
  const small = Buffer.from(encodePng(makeRgba(32, 24, (x, y) => [x * 8, y * 10, 128, 255])));
  const nine = Array.from({ length: 9 }, (_, i) => ({ buffer: small, mimeType: 'image/png', fileName: `pic-${i}.png` }));

  // 10 张 → 400 PRODUCT_TOO_MANY_IMAGES，无商品行、无新增文件
  const filesBefore = uploadFiles().length;
  const productsBefore = withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n);
  const tooMany = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: '十张图片' }),
    files: Array.from({ length: 10 }, (_, i) => ({ buffer: small, mimeType: 'image/png', fileName: `x-${i}.png` })),
  });
  assert.equal(tooMany.status, 400, tooMany.text);
  assert.equal(tooMany.body.code, 'PRODUCT_TOO_MANY_IMAGES');
  // 单张 > 5MB → 413 PRODUCT_IMAGE_TOO_LARGE
  const huge = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);
  const tooLarge = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: '超大图片' }),
    files: [{ buffer: huge, mimeType: 'image/png', fileName: 'huge.png' }],
  });
  assert.equal(tooLarge.status, 413, tooLarge.text);
  assert.equal(tooLarge.body.code, 'PRODUCT_IMAGE_TOO_LARGE');
  // 非法 MIME → 415 PRODUCT_UNSUPPORTED_IMAGE_TYPE
  const badType = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: '非法类型' }),
    files: [{ buffer: Buffer.from('GIF89a...'), mimeType: 'image/gif', fileName: 'a.gif' }],
  });
  assert.equal(badType.status, 415, badType.text);
  assert.equal(badType.body.code, 'PRODUCT_UNSUPPORTED_IMAGE_TYPE');
  assert.equal(withDb(t.dbPath, (db) => db.prepare('SELECT COUNT(*) AS n FROM products').get().n), productsBefore);
  assert.equal(uploadFiles().length, filesBefore, '失败的上传不得留下孤儿文件');

  // 正好 9 张 → 201，全部落盘、可经 /uploads 访问、DB 记录 9 行
  const ok = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: '九张图片教材', description: '带九张实拍图' }), files: nine,
  });
  assert.equal(ok.status, 201, ok.text);
  const product = ok.body.product;
  assert.equal(product.images.length, 9);
  assert.equal(product.status, 'pending_review');
  assert.equal(product.priceCents, 1990);
  const rows = imageRows(product.id);
  assert.equal(rows.length, 9);
  for (let i = 0; i < 9; i += 1) {
    assert.equal(String(product.images[i].url), `/uploads/${rows[i].file_name}`);
    assert.equal(rows[i].sort_order, i);
    assert.equal(rows[i].mime_type, 'image/png');
    assert.ok(rows[i].size_bytes >= 1 && rows[i].size_bytes <= 5 * 1024 * 1024);
    const onDisk = path.join(t.uploadDir, rows[i].file_name);
    assert.ok(fs.existsSync(onDisk));
    assert.equal(fs.statSync(onDisk).size, rows[i].size_bytes);
    const served = await fetch(`${srv.base}${product.images[i].url}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    const bytes = Buffer.from(await served.arrayBuffer());
    assert.equal(bytes.length, rows[i].size_bytes);
    assert.equal(bytes.subarray(0, 4).toString('hex'), '89504e47');
  }
  // 路径穿越/不存在文件 → 404
  assert.equal((await call(srv.base, 'GET', '/uploads/..%2F..%2Fpackage.json')).status, 404);
  assert.equal((await call(srv.base, 'GET', '/uploads/not-exist.png')).status, 404);
});

test('AC-02 图片自动压缩：大图等比缩至最长边 ≤1600、体积变小、尺寸入库', async () => {
  // 1800x1400 PNG：1/3 区块为确定性噪声（不可压缩），其余为平滑渐变；原图 ≤ 5MB
  const rnd = prng(20261228);
  const pngPixels = makeRgba(1800, 1400, (x, y) => {
    if ((((x >> 4) + (y >> 4)) % 3) === 0) return [Math.floor(rnd() * 256), Math.floor(rnd() * 256), Math.floor(rnd() * 256), 255];
    return [x & 255, y & 255, (x + y) & 255, 255];
  });
  const pngOriginal = encodePng(pngPixels);
  assert.ok(pngOriginal.length < 5 * 1024 * 1024, 'fixture PNG 需小于 5MB');
  const pngUpload = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: 'PNG 压缩测试', description: '大图自动压缩' }),
    files: [{ buffer: pngOriginal, mimeType: 'image/png', fileName: 'large.png' }],
  });
  assert.equal(pngUpload.status, 201, pngUpload.text);
  const pngImage = pngUpload.body.product.images[0];
  const pngRow = imageRows(pngUpload.body.product.id)[0];
  assert.ok(pngRow.width <= 1600 && pngRow.height <= 1600, `PNG 尺寸应被压缩：${pngRow.width}x${pngRow.height}`);
  assert.ok(pngRow.width === 1600 && pngRow.height === 1244, `等比缩放 1800x1400 → 1600x1244，实际 ${pngRow.width}x${pngRow.height}`);
  assert.ok(pngRow.size_bytes < pngOriginal.length, `PNG 压缩后应更小：${pngRow.size_bytes} vs ${pngOriginal.length}`);
  assert.equal(pngRow.mime_type, 'image/png');
  const pngStored = fs.readFileSync(path.join(t.uploadDir, path.basename(pngImage.url)));
  assert.equal(pngStored.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(pngStored.readUInt32BE(16), 1600);
  assert.equal(pngStored.readUInt32BE(20), 1244);

  // 1800x1300 JPEG（质量 92 生成）→ 压缩为最长边 1600、质量 80 的 JPEG，体积变小
  const jpegPixels = makeRgba(1800, 1300, (x, y) => [(x * 3 + y) & 255, (y * 2) & 255, ((x >> 2) ^ (y >> 2)) & 255, 255]);
  const jpegOriginal = encodeJpeg(jpegPixels, 92);
  assert.ok(jpegOriginal.length < 5 * 1024 * 1024);
  const jpegUpload = await postMultipart(srv.base, '/api/products', {
    token: seller.token, fields: baseProduct({ title: 'JPEG 压缩测试', description: '大图自动压缩' }),
    files: [{ buffer: jpegOriginal, mimeType: 'image/jpeg', fileName: 'large.jpg' }],
  });
  assert.equal(jpegUpload.status, 201, jpegUpload.text);
  const jpegImage = jpegUpload.body.product.images[0];
  const jpegRow = imageRows(jpegUpload.body.product.id)[0];
  assert.equal(jpegRow.mime_type, 'image/jpeg');
  assert.equal(jpegRow.width, 1600);
  assert.equal(jpegRow.height, Math.round((1300 * 1600) / 1800));
  assert.ok(jpegRow.size_bytes < jpegOriginal.length, `JPEG 压缩后应更小：${jpegRow.size_bytes} vs ${jpegOriginal.length}`);
  const jpegStored = fs.readFileSync(path.join(t.uploadDir, path.basename(jpegImage.url)));
  assert.equal(jpegStored[0], 0xff);
  assert.equal(jpegStored[1], 0xd8);
  const served = await fetch(`${srv.base}${jpegImage.url}`);
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.equal((await served.arrayBuffer()).byteLength, jpegRow.size_bytes);
});
