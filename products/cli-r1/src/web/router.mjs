/**
 * 极简路由匹配器（仅使用 Node.js 内置能力）。
 * 路由定义：{ method, path, handler, public? }，path 支持 `:param` 段（如 /api/products/:id）。
 */
export function compileRoutes(routeDefs = []) {
  return routeDefs.map((route) => {
    const method = String(route.method ?? 'GET').toUpperCase();
    const path = String(route.path ?? '/');
    const segments = path.split('/').filter(Boolean);
    return { ...route, method, path, segments };
  });
}

function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 在路由表中查找匹配项：返回 { route, params }；未命中返回 null。
 */
export function matchRoute(routes, method, pathname) {
  const segments = String(pathname ?? '/').split('/').filter(Boolean);
  const allowed = new Set();
  for (const route of routes) {
    if (route.segments.length !== segments.length) continue;
    const params = {};
    let matched = true;
    for (let i = 0; i < route.segments.length; i += 1) {
      const pattern = route.segments[i];
      if (pattern.startsWith(':')) {
        params[pattern.slice(1)] = decodeSegment(segments[i]);
      } else if (pattern !== segments[i]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (route.method !== method) {
      allowed.add(route.method);
      continue;
    }
    return { route, params };
  }
  if (allowed.size > 0) return { methodNotAllowed: true, allowed: [...allowed] };
  return null;
}
