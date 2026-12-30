# 商品目录模块（`src/catalog/`）— FR-02 商品发布与媒体存储

本目录实现卖家发布商品（标题、描述、成色、价格、校区）与图片上传（一次最多 9 张、单张 ≤ 5 MB、
自动压缩后落盘）的领域逻辑，所有商品与图片元数据真实写入 `node:sqlite`（`DB_PATH`）。

## 文件

| 文件 | 职责 |
| --- | --- |
| `index.mjs` | 统一出口：导出发布函数、媒体存储函数与冻结的 `catalog` 命名空间 |
| `media.mjs` | 媒体存储：图片字段挑选、魔数校验、数量/MIME/大小校验、压缩、原子落盘、失败清理、安全读取与删除 |
| `publish.mjs` | 商品发布领域服务：字段校验 → 图片落盘 → SQLite 写事务插入 `products` / `product_images` / `product.submitted` 审计 |

```js
import { publishProduct, storeProductImages, resolveUploadedFile } from '../catalog/index.mjs';
```

图片编解码原语（PNG/JPEG 解码、缩放、编码）位于 `src/web/images/`，由 `media.mjs` 的压缩管线复用；
落盘目录由 `UPLOAD_DIR` 指定（`loadConfig(process.env).uploadDir`），数据库只保存相对文件名与宽高/大小元数据，
因此可将 `UPLOAD_DIR` 指向共享卷或对象存储挂载点实现水平扩展。

## 用法

```js
import { loadConfig, createLogger } from '../shared/index.mjs';
import { openDatabase, closeDatabase } from '../data/connection.mjs';
import { publishProduct, publishProductFromContext } from './publish.mjs';
import { resolveUploadedFile, removeStoredImages } from './media.mjs';

const config = loadConfig(process.env);       // 尊重 DB_PATH / UPLOAD_DIR
const db = openDatabase(config);              // PRAGMA + 幂等迁移

// 1) 领域调用（卖家 id 来自校园统一身份认证会话，不新建密码体系）
const product = publishProduct(db, {
  sellerId: sessionUser.id,
  fields: {
    title: '高等数学 同济第七版', description: '九成新教材', condition: '九成新',
    price: '19.90', campus: '东校区', category: '教材', department: '计算机', stock: '3',
  },
  files,                                      // [{ field: 'images', mimeType: 'image/png', buffer, sizeBytes }]
  config,
  logger: createLogger({ level: config.logLevel }),
});

// 2) Web 上下文适配（与 src/web/products-service.mjs 等价，可直接替换路由中的 publishProduct）
const product2 = publishProductFromContext(ctx);

// 3) 读取上传文件（返回 null → 路由 404）
const file = resolveUploadedFile(config.uploadDir, fileName);
```

## 行为契约

- **字段校验**：`validateProductInput`（`src/shared/validation.mjs`）在写盘前执行；必填 `title`、`description`、
  成色（支持中文别名归一化）、`price`（元，最多两位小数）或 `priceCents`、`campus`；可选 `category`、`department`、
  `stock`（1–9999，默认 1）；`fulfillment` 仅允许 `campus_pickup`（首版仅校内自提）。
- **图片校验**：最多 9 张 → 超限 `400 PRODUCT_TOO_MANY_IMAGES`；单张 > 5 MB（以实际上传字节数为准，
  不信任声明的 `sizeBytes`）→ `413 PRODUCT_IMAGE_TOO_LARGE`；
  非 JPEG/PNG/WebP 或文件头与声明类型不符 → `415 PRODUCT_UNSUPPORTED_IMAGE_TYPE`；空文件 → `400 VALIDATION_ERROR`。
- **自动压缩**：最长边等比缩至 ≤ 1600 像素，JPEG 以质量 80 重编码，PNG 以 zlib 最高级别重编码；压缩后体积更小
  或发生缩放才替换，否则保留原图；尺寸（`width`/`height`）与压缩后大小（`sizeBytes`）入库。
- **原子与清理**：先写临时文件再 `rename`；每张图片文件名由服务端生成（`pimg_<32hex>.<ext>`，`flag: 'wx'`）；
  校验/压缩/落盘/写库任一步失败都会删除本次已写入的全部文件，不产生孤儿文件与半截商品。
- **持久化与并发**：`createProduct`（`src/data/products.mjs`）在 `BEGIN IMMEDIATE` 写事务中插入 `products`、
  `product_images` 与 `product.submitted` 审计；初始状态 `pending_review`，审核通过后才对公众可见。
  `product_images.size_bytes` / `products.price_cents` / `stock` 由数据库 CHECK 约束兜底。
- **安全**：不信任客户端文件名；读取只接受 `^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$`，须为 `UPLOAD_DIR` 下的常规文件且
  真实路径仍在 `UPLOAD_DIR` 内（拒绝符号链接逃逸），非法/穿越/不存在一律返回 `null`。

## 验收

```bash
node --test test/catalog.test.mjs
```

测试使用临时 `DB_PATH` 与 `UPLOAD_DIR` 启动真实服务，覆盖 JSON 发布校验、审计落库、可见性、multipart 9 张图片、
超限/超大/非法类型拒绝、失败无孤儿文件、PNG/JPEG 自动压缩与 `/uploads/:fileName` 访问。
