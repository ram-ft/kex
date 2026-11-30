// Small LRU cache for results derived from immutable git objects. Keys must
// include the commit SHA, so entries never go stale and need no invalidation.
export class LruCache {
  constructor(max = 500) {
    this.max = max;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.map.has(key)) { this.misses++; return undefined; }
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    this.hits++;
    return value;
  }

  set(key, value) {
    this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }

  // Caches the promise so concurrent callers share one computation; failures are not cached.
  async wrap(key, fn) {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const p = fn();
    this.set(key, p);
    try {
      return await p;
    } catch (err) {
      this.map.delete(key);
      throw err;
    }
  }
}

export const gitCache = new LruCache(1000);
