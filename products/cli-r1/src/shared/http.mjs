/**
 * HTTP 基础工具（web 层与测试共用）：统一 JSON/HTML 响应、安全响应头、请求体读取（带大小上限）与错误输出。
 * 仅使用 Node.js 内置模块与共享错误契约。
 */
import { AppError, ERROR_CODES, toHttpError } from './errors.mjs';

export const DEFAULT_JSON_LIMIT_BYTES = 1024 * 1024;
export const DEFAULT_FORM_LIMIT_BYTES = 256 * 1024;
/** multipart 商品发布请求体上限：9 张 × 5 MB 原始图片 + 表单字段开销（单图超 5 MB 仍由 validateImageFile 拒绝）。 */
export const DEFAULT_UPLOAD_LIMIT_BYTES = 48 * 1024 * 1024;

export const BASE_SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'cache-control': 'no-store',
});

export const HTML_CSP = Object.freeze([
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; '));

const HTML_ESCAPES = Object.freeze({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });

/** HTML 转义（所有动态内容输出到页面前必须经过此函数）。 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** 解析 req.url 为 URL 对象；非法 URL 时回退到根路径。 */
export function readRequestUrl(req, base = 'http://localhost') {
  try {
    return new URL(req.url || '/', base);
  } catch {
    return new URL('/', base);
  }
}

/** 写响应（自动附加安全头与 content-length）。 */
function writeResponse(res, status, payloadBuffer, contentType, headers = {}) {
  const finalHeaders = {
    ...BASE_SECURITY_HEADERS,
    'content-type': contentType,
    'content-length': String(payloadBuffer.length),
    ...headers,
  };
  res.writeHead(status, finalHeaders);
  res.end(payloadBuffer);
}

export function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body === undefined ? null : body), 'utf8');
  writeResponse(res, status, payload, 'application/json; charset=utf-8', headers);
}

export function sendHtml(res, status, html, headers = {}) {
  const payload = Buffer.from(String(html ?? ''), 'utf8');
  writeResponse(res, status, payload, 'text/html; charset=utf-8', {
    'content-security-policy': HTML_CSP,
    ...headers,
  });
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', headers = {}) {
  const payload = Buffer.from(String(text ?? ''), 'utf8');
  writeResponse(res, status, payload, contentType, headers);
}

/** 二进制响应（图片、导出文件等）。 */
export function sendBuffer(res, status, buffer, contentType, headers = {}) {
  const payload = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '');
  writeResponse(res, status, payload, contentType, headers);
}

export function sendNoContent(res, status = 204, headers = {}) {
  res.writeHead(status, { ...BASE_SECURITY_HEADERS, ...headers });
  res.end();
}

/** 规范化 Location 头：去掉 CR/LF 防注入；含非 ASCII 字符（如中文关键词）时做百分号编码，已是 ASCII 的原样保留。 */
export function toHeaderSafeLocation(location) {
  const raw = String(location ?? '/').replace(/[\r\n]+/g, '');
  return /^[\x20-\x7E]*$/.test(raw) ? raw : encodeURI(raw);
}

/** 重定向（表单提交后默认 303 See Other，浏览器自动改为 GET）。 */
export function redirect(res, location, status = 303, headers = {}) {
  const safeLocation = toHeaderSafeLocation(location);
  const payload = Buffer.from(`Redirecting to ${safeLocation}`, 'utf8');
  writeResponse(res, status, payload, 'text/plain; charset=utf-8', { location: safeLocation, ...headers });
}

/** 统一错误响应；非 AppError 一律脱敏为 INTERNAL_ERROR（内部细节由调用方写日志）。 */
export function sendError(res, error, headers = {}) {
  const { status, body } = toHttpError(error);
  if (res.headersSent) {
    try { res.end(); } catch { /* socket 已关闭 */ }
    return;
  }
  const extra = { ...headers };
  if (body.code === ERROR_CODES.PAYLOAD_TOO_LARGE || body.code === ERROR_CODES.UNSUPPORTED_MEDIA_TYPE) {
    extra.connection = 'close';
  }
  sendJson(res, status, body, extra);
}

export function sendMethodNotAllowed(res, allowed = [], headers = {}) {
  sendError(res, new AppError(ERROR_CODES.METHOD_NOT_ALLOWED, { details: { allowed } }), {
    allow: allowed.join(', '),
    ...headers,
  });
}

/**
 * 读取原始请求体（Buffer），超过 limitBytes 立即抛 PAYLOAD_TOO_LARGE(413)。
 * 注意：上游（HTTP 服务器）应把 req 超时设置为合理值（如 30s），避免慢速连接长期占用。
 */
export function readBody(req, { limitBytes = DEFAULT_JSON_LIMIT_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) {
      reject(new AppError(ERROR_CODES.PAYLOAD_TOO_LARGE, `请求体不能超过 ${limitBytes} 字节`, { details: { limitBytes } }));
      req.resume?.();
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limitBytes) {
        fail(new AppError(ERROR_CODES.PAYLOAD_TOO_LARGE, `请求体不能超过 ${limitBytes} 字节`, { details: { limitBytes } }));
        req.resume?.();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => fail(error));
    req.on('aborted', () => fail(new AppError(ERROR_CODES.VALIDATION_ERROR, '请求被中断')));
  });
}

/** 读取原始文本体。 */
export async function readText(req, options = {}) {
  return (await readBody(req, options)).toString('utf8');
}

/** 读取并解析 JSON 请求体；空体在 allowEmpty=true 时返回 {}。 */
export async function readJson(req, { limitBytes = DEFAULT_JSON_LIMIT_BYTES, allowEmpty = true } = {}) {
  const text = (await readBody(req, { limitBytes })).toString('utf8').trim();
  if (!text) {
    if (allowEmpty) return {};
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体不能为空');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '请求体必须是合法 JSON');
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'JSON 请求体必须为对象或数组');
  }
  return parsed;
}

/**
 * 读取 application/x-www-form-urlencoded 表单（浏览器登录、搜索、加购表单）。
 * 返回普通对象，重复字段保留最后一个值（搜索/登录/加购均为单值字段）。
 */
export async function readForm(req, { limitBytes = DEFAULT_FORM_LIMIT_BYTES } = {}) {
  const text = (await readBody(req, { limitBytes })).toString('utf8');
  return Object.fromEntries(new URLSearchParams(text));
}
