/** 轻量事件总线。 */
export function createBus() {
  const listeners = new Map();
  const on = (type, fn) => {
    const set = listeners.get(type) ?? new Set();
    set.add(fn);
    listeners.set(type, set);
    return () => off(type, fn);
  };
  const off = (type, fn) => { listeners.get(type)?.delete(fn); };
  const once = (type, fn) => { const dispose = on(type, payload => { dispose(); fn(payload); }); return dispose; };
  const emit = (type, payload) => {
    const set = listeners.get(type);
    if (!set) return 0;
    const count = set.size;
    for (const fn of [...set]) { try { fn(payload); } catch {} }
    return count;
  };
  return {on, off, once, emit};
}
