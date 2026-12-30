/**
 * Minimal method + path-pattern router (`:param` segments). Matching is LIFO:
 * a route registered later overrides an earlier route with the same
 * METHOD + pattern, which is how downstream modules replace W1 placeholders.
 */
function splitPath(value) {
  const raw = String(value ?? '/');
  if (raw === '/' || raw === '') return [];
  return raw.replace(/^\/+|\/+$/g, '').split('/');
}

function compile(pattern) {
  const segments = splitPath(pattern);
  return {
    pattern,
    segments: segments.map((segment) => (
      segment.startsWith(':') && segment.length > 1
        ? { type: 'param', name: segment.slice(1) }
        : { type: 'static', value: segment }
    )),
  };
}

function tryMatch(route, pathname) {
  const parts = splitPath(pathname);
  if (parts.length !== route.segments.length) return null;
  const params = {};
  for (let index = 0; index < parts.length; index += 1) {
    const segment = route.segments[index];
    if (segment.type === 'static') {
      if (segment.value !== parts[index]) return null;
    } else {
      try {
        params[segment.name] = decodeURIComponent(parts[index]);
      } catch {
        params[segment.name] = parts[index];
      }
    }
  }
  return params;
}

export function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    if (typeof handler !== 'function') throw new TypeError(`route handler for ${method} ${pattern} must be a function`);
    const compiled = compile(pattern);
    // Remove any previous registration with the same method + pattern (LIFO override).
    for (let index = routes.length - 1; index >= 0; index -= 1) {
      if (routes[index].method === method && routes[index].pattern === pattern) routes.splice(index, 1);
    }
    routes.push({ method, ...compiled, handler });
  };
  return {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    match(method, pathname) {
      const wanted = String(method ?? 'GET').toUpperCase();
      for (let index = routes.length - 1; index >= 0; index -= 1) {
        const route = routes[index];
        if (route.method !== wanted) continue;
        const params = tryMatch(route, pathname);
        if (params) return { handler: route.handler, params, pattern: route.pattern, method: route.method };
      }
      return null;
    },
    allowedMethods(pathname) {
      const methods = new Set();
      for (const route of routes) {
        if (tryMatch(route, pathname)) methods.add(route.method);
      }
      return [...methods];
    },
    routes: () => routes.map((route) => ({ method: route.method, pattern: route.pattern })),
  };
}
