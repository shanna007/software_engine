export interface ProductPreviewUrlOptions {
  readonly apiBaseUrl?: string | null;
  readonly sessionToken?: string | null;
  readonly search?: string;
  readonly rendererOrigin?: string;
}

/**
 * Build an authenticated product-site URL from the same API-origin inputs
 * used by the renderer API client. Never assume the renderer SPA serves /api.
 */
export function buildProductPreviewUrl(
  runId: string,
  options: ProductPreviewUrlOptions,
): string {
  const params = new URLSearchParams(options.search ?? '');
  const base = options.apiBaseUrl?.trim() ||
    params.get('apiBaseUrl')?.trim() ||
    options.rendererOrigin ||
    'http://127.0.0.1:4190';
  const token = options.sessionToken || params.get('token') || '';
  let normalizedBase = base;
  while (normalizedBase.endsWith('/')) normalizedBase = normalizedBase.slice(0, -1);
  return `${normalizedBase}/api/products/${encodeURIComponent(runId)}/preview?token=${encodeURIComponent(token)}`;
}
