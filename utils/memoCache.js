// utils/memoCache.js
// ⚡ PERF: chhota in-process TTL cache (Redis round-trip nahi lagta).
// Sirf un GET responses ke liye jo sab users ke liye same hain aur
// thodi der purane chal sakte hain (sangh list, leaderboard).
// Same key par ek saath aayi requests ek hi DB query share karti hain.

const store = new Map(); // key -> { at, ttl, value }
const inFlight = new Map(); // key -> Promise
const MAX_KEYS = 500;

const get = (key) => {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > hit.ttl) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
};

const set = (key, value, ttlMs) => {
  if (store.size >= MAX_KEYS) {
    // sabse purani key hatao (Map insertion order)
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
  store.set(key, { at: Date.now(), ttl: ttlMs, value });
};

/** Cache me ho to wahi do, warna fn() chala ke ttlMs ke liye rakh lo. */
const remember = async (key, ttlMs, fn) => {
  const cached = get(key);
  if (cached !== undefined) return cached;
  if (inFlight.has(key)) return inFlight.get(key);

  const p = (async () => {
    try {
      const value = await fn();
      set(key, value, ttlMs);
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, p);
  return p;
};

/** prefix se shuru hone wali saari keys hata do (write ke baad). */
const clearPrefix = (prefix) => {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
};

module.exports = { remember, clearPrefix, get, set };
