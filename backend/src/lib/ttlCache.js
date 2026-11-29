'use strict';

// Small bounded TTL cache (insertion-order eviction). Reduces load on public OSM servers.
// Expired entries are kept until evicted so getStale() can serve them during provider outages.
function createTtlCache({ max = 1000, ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const map = new Map();
  return {
    get(key) {
      const e = map.get(key);
      if (!e || e.exp <= now()) return undefined;
      return e.value;
    },
    getStale(key) {
      const e = map.get(key);
      return e ? e.value : undefined;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      else if (map.size >= max) map.delete(map.keys().next().value);
      map.set(key, { value, exp: now() + ttlMs });
    },
    get size() {
      return map.size;
    },
  };
}

module.exports = { createTtlCache };
