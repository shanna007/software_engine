/**
 * fileScope 的唯一匹配规则：相对工作树根目录，区分目录前缀与通配符。
 *
 * 这里同时用于「交付物检查」「AC 测试文件检查」「原生执行者写入限制」，
 * 避免各模块对同一范围产生不同解释。
 */
export function normalizeScopedPath(value: string): string {
  return value
    .replace(/\\/gu, '/')
    .replace(/^\.?\//u, '')
    .replace(/\/{2,}/gu, '/');
}

function globToRegExp(glob: string): RegExp {
  let pattern = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === '*') {
      if (glob[index + 1] === '*') {
        index += 1;
        if (glob[index + 1] === '/') {
          index += 1;
          pattern += '(?:.*/)?';
        } else {
          pattern += '.*';
        }
      } else {
        pattern += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      pattern += '[^/]';
      continue;
    }
    pattern += /[.+^${}()|[\]\\]/u.test(char) ? `\\${char}` : char;
  }
  return new RegExp(`^${pattern}$`, 'u');
}

export function fileMatchesScope(filePath: string, scope: string): boolean {
  const file = normalizeScopedPath(filePath);
  const raw = normalizeScopedPath(scope).replace(/\/+$/u, '');
  if (!file || !raw) {
    return false;
  }
  if (!/[*?[\]{}]/u.test(raw)) {
    return file === raw || file.startsWith(`${raw}/`);
  }
  return globToRegExp(raw).test(file);
}
