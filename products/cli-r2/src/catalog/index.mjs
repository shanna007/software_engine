/**
 * FR-02 catalog publishing & media storage module (P2.T2).
 *
 * Public entry point: product publishing (validation, <= 9 images, <= 5 MB
 * each, PNG auto-compression, content-addressed object store) and published
 * product read/search backed by node:sqlite.
 */
export {
  IMAGE_JSON_MAX_BYTES,
  IMAGE_LIMITS,
  deriveStorageKey,
  prepareImage,
  prepareImages,
  probeImage,
  readStoredImage,
  recompressPng,
  removeStoredObjects,
  resolveMediaDir,
  writeContentObject,
} from './media.mjs';

export {
  addProductImages,
  createProduct,
  findProductRow,
  findPublishedProductRow,
  getPublishedProduct,
  isoNow,
  listProducts,
  loadImagesByProduct,
  readProductImage,
  serializeProduct,
} from './publish.mjs';
