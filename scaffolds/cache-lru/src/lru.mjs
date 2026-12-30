/** 基于 Map 的 LRU 缓存。 */
export function createLru(capacity) {
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error('capacity must be a positive integer');
  const map = new Map();
  const get = key => {
    if (!map.has(key)) return undefined;
    const value = map.get(key);
    map.delete(key);
    map.set(key, value);
    return value;
  };
  const set = (key, value) => {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > capacity) map.delete(map.keys().next().value);
  };
  return {get, set, has: key => map.has(key), keys: () => [...map.keys()]};
}
