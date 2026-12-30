# src/catalog — FR-02 商品发布与媒体存储模块

真实持久化实现：所有商品写入 `node:sqlite` 的 `products` / `product_images` / `audit_logs`
表，图片二进制按 sha256 内容寻址存放在 `UPLOAD_DIR`（默认 `DB_PATH` 同级的 `uploads/`），
不使用内存数组或硬编码样例作为数据源。

## 文件

| 文件 | 职责 |
| --- | --- |
| `media.mjs` | 解码 base64 → 校验数量（≤ 9）/ MIME / 单张 ≤ 5 MB → 校验真实文件头并解析宽高 → PNG 无损自动压缩（zlib level 9）→ 内容寻址落盘 |
| `publish.mjs` | `createProduct`（默认 `pending_review` + 审计）、`addProductImages`（仅卖家/管理员，累计 ≤ 9 张）、`listProducts`（SQLite 已发布商品搜索）、`getPublishedProduct`、`readProductImage` |
| `index.mjs` | 对外统一导出 |

## 关键约束

- 创建商品在单个 `BEGIN IMMEDIATE` 写事务中完成：`products` + `product_images` + `audit_logs` 一起提交/回滚；失败时清理本次新写入且未被引用的对象文件。
- `product_images.storage_key` 全局唯一：相同字节再次上传到其他商品/位置时，使用确定性别名键（仍为 64 位十六进制），磁盘文件保持内容寻址。
- 图片 URL 仍为 `/uploads/<storageKey>`，由路由查 `product_images` 元数据后用 `readStoredImage` 读取真实字节。
- 水平扩展：将 `UPLOAD_DIR` 指向共享对象存储挂载点即可，SQLite 仅保存元数据。

## 用法

```js
import { createProduct, addProductImages, listProducts, getPublishedProduct } from './index.mjs';

const { product } = createProduct(db, { user, input: body, images: body.images, env });
const more = addProductImages(db, { user, productId: product.id, images: [...], env });
```

验收：`node --test test/catalog.test.mjs`。
