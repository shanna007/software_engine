/**
 * HTTP envelope + Node http helpers shared by JSON APIs and HTML form handlers.
 * Success body: { ok: true, data, meta? }
 * Error body:   { ok: false, error: { code, message, details?, requestId? } }
 */
import { LIMITS } from './constants.mjs';
import { AppError, ERROR_CODES, toErrorPayload } from './errors.mjs';

export const HTML_SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
});

export function ok(data, meta) {
  return meta === undefined ? { ok: true, data } : { ok: true, data, meta };
}

export function errorPayload(error, { requestId } = {}) {
  return toErrorPayload(error, { requestId }).body;
}

function writeResponse(res, status, body, contentType, headers) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': buffer.length,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(buffer);
}

export function sendJson(res, status, payload, headers = {}) {
  writeResponse(res, status, JSON.stringify(payload), 'application/json; charset=utf-8', headers);
}

export function sendHtml(res, status, html, headers = {}) {
  writeResponse(res, status, html, 'text/html; charset=utf-8', { ...HTML_SECURITY_HEADERS, ...headers });
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', headers = {}) {
  writeResponse(res, status, text, contentType, headers);
}

export function redirect(res, location, status = 303, headers = {}) {
  res.writeHead(status, { location, 'cache-control': 'no-store', ...headers });
  res.end();
}

/** Read a Node IncomingMessage (or web Request) body as a UTF-8 string with a size cap. */
export async function readBody(req, { maxBytes = LIMITS.JSON_BODY_MAX_BYTES } = {}) {
  if (req && typeof req.arrayBuffer === 'function' && typeof req.on !== 'function') {
    const buffer = Buffer.from(await req.arrayBuffer());
    if (buffer.length > maxBytes) throw new AppError(ERROR_CODES.PAYLOAD_TOO_LARGE, { details: { maxBytes } });
    return buffer.toString('utf8');
  }
  return await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (exceeded) reject(new AppError(ERROR_CODES.PAYLOAD_TOO_LARGE, { details: { maxBytes } }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (cause) => reject(new AppError(ERROR_CODES.INVALID_JSON, { message: '读取请求体失败', cause })));
  });
}

export async function readJsonBody(req, { maxBytes = LIMITS.JSON_BODY_MAX_BYTES, defaultValue } = {}) {
  const raw = await readBody(req, { maxBytes });
  if (!raw.trim()) {
    if (defaultValue !== undefined) return defaultValue;
    throw new AppError(ERROR_CODES.INVALID_JSON, { message: '请求体不能为空' });
  }
  try {
    return JSON.parse(raw);
  } catch (cause) {
    throw new AppError(ERROR_CODES.INVALID_JSON, { cause });
  }
}

/** Parse application/x-www-form-urlencoded bodies (last value wins for repeats). */
export async function readFormBody(req, { maxBytes = LIMITS.FORM_BODY_MAX_BYTES } = {}) {
  const raw = await readBody(req, { maxBytes });
  const params = new URLSearchParams(raw);
  const result = {};
  for (const [key, value] of params) result[key] = value;
  return result;
}
