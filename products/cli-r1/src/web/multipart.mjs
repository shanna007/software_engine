/**
 * multipart/form-data 解析器（仅使用 Buffer 内置能力，不引入任何 npm 依赖）。
 * 输入为完整原始请求体 Buffer 与 Content-Type 头；输出 { fields, files }。
 * files: [{ field, fileName, mimeType, buffer, sizeBytes }]。
 */
import { AppError, ERROR_CODES } from '../shared/errors.mjs';
import { sanitizeFileName } from '../shared/validation.mjs';

function invalid(message, details) {
  return new AppError(ERROR_CODES.VALIDATION_ERROR, message, details ? { details } : undefined);
}

function extractBoundary(contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType ?? ''));
  const raw = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!raw) throw invalid('multipart/form-data 缺少 boundary');
  return raw;
}

function parseDisposition(value) {
  const out = {};
  for (const part of String(value ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim().toLowerCase();
    let val = part.slice(index + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\"/g, '"');
    out[key] = val;
  }
  return out;
}

/**
 * 解析 multipart 请求体。
 * @param {Buffer} buffer
 * @param {string} contentType
 * @returns {{ fields: Record<string,string>, files: Array<{ field: string, fileName: string, mimeType: string, buffer: Buffer, sizeBytes: number }> }}
 */
export function parseMultipart(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw invalid('multipart 请求体为空');
  const boundaryText = extractBoundary(contentType);
  const boundary = Buffer.from(`--${boundaryText}`, 'utf8');
  const fields = {};
  const files = [];
  let pos = buffer.indexOf(boundary);
  if (pos < 0) throw invalid('multipart 请求体缺少 boundary 分隔符');

  while (pos >= 0) {
    pos += boundary.length;
    // 结束标记 `--`
    if (buffer[pos] === 0x2d && buffer[pos + 1] === 0x2d) break;
    // 跳过 boundary 后的换行（CRLF 或 LF）
    if (buffer[pos] === 0x0d && buffer[pos + 1] === 0x0a) pos += 2;
    else if (buffer[pos] === 0x0a) pos += 1;
    const next = buffer.indexOf(boundary, pos);
    if (next < 0) break;
    let end = next;
    // 去掉分隔符前的 CRLF
    if (end - 1 >= pos && buffer[end - 1] === 0x0a) end -= 1;
    if (end - 1 >= pos && buffer[end - 1] === 0x0d) end -= 1;
    const part = buffer.subarray(pos, end);
    pos = next;

    let headerEnd = part.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (headerEnd < 0) {
      headerEnd = part.indexOf('\n\n');
      sepLen = 2;
    }
    if (headerEnd < 0) continue;
    const headerText = part.subarray(0, headerEnd).toString('utf8');
    const data = part.subarray(headerEnd + sepLen);
    const headers = {};
    for (const line of headerText.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
    }
    const disposition = parseDisposition(headers['content-disposition']);
    const field = disposition.name;
    if (!field) continue;
    if (disposition.filename !== undefined) {
      const fileName = sanitizeFileName(disposition.filename, '');
      const mimeType = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      files.push({
        field,
        fileName: fileName || 'image',
        mimeType,
        buffer: Buffer.from(data),
        sizeBytes: data.length,
      });
    } else {
      fields[field] = data.toString('utf8');
    }
  }
  return { fields, files };
}
