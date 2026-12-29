export interface LruCacheOptions<K, V> {
  maxEntries: number;
  ttlMs?: number;
  onEvict?: (key: K, value: V, reason: 'capacity' | 'expired' | 'clear' | 'delete') => void;
}

interface CacheNode<V> {
  value: V;
  expiresAt: number | null;
}

export interface LruCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

/**
 * Memory-bounded O(1) LRU cache backed by ES6 Map insertion order.
 * Supports optional TTL expiration and deterministic eviction cleanup callbacks
 * (e.g. revoking `blob:` ObjectURLs on eviction).
 */
export class LruCache<K, V> {
  private readonly map = new Map<K, CacheNode<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number | null;
  private readonly onEvict?: LruCacheOptions<K, V>['onEvict'];

  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: LruCacheOptions<K, V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.ttlMs =
      typeof options.ttlMs === 'number' && options.ttlMs > 0
        ? options.ttlMs
        : null;
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K, now = Date.now()): V | undefined {
    const node = this.map.get(key);
    if (!node) {
      this.misses += 1;
      return undefined;
    }

    if (node.expiresAt !== null && now >= node.expiresAt) {
      this.map.delete(key);
      this.misses += 1;
      this.evictions += 1;
      this.onEvict?.(key, node.value, 'expired');
      return undefined;
    }

    // Refresh recency in O(1)
    this.map.delete(key);
    this.map.set(key, node);
    this.hits += 1;
    return node.value;
  }

  peek(key: K, now = Date.now()): V | undefined {
    const node = this.map.get(key);
    if (!node) return undefined;
    if (node.expiresAt !== null && now >= node.expiresAt) {
      this.map.delete(key);
      this.evictions += 1;
      this.onEvict?.(key, node.value, 'expired');
      return undefined;
    }
    return node.value;
  }

  has(key: K, now = Date.now()): boolean {
    return this.peek(key, now) !== undefined;
  }

  set(key: K, value: V, customTtlMs?: number, now = Date.now()): this {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
    }

    const effectiveTtl =
      typeof customTtlMs === 'number' && customTtlMs > 0
        ? customTtlMs
        : this.ttlMs;

    this.map.set(key, {
      value,
      expiresAt: effectiveTtl !== null ? now + effectiveTtl : null,
    });

    while (this.map.size > this.maxEntries) {
      const oldestIter = this.map.entries().next();
      if (oldestIter.done) break;
      const [oldestKey, oldestNode] = oldestIter.value;
      this.map.delete(oldestKey);
      this.evictions += 1;
      this.onEvict?.(oldestKey, oldestNode.value, 'capacity');
    }

    return this;
  }

  delete(key: K): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    this.onEvict?.(key, existing.value, 'delete');
    return true;
  }

  pruneExpired(now = Date.now()): number {
    if (this.ttlMs === null) return 0;
    let pruned = 0;
    for (const [key, node] of this.map.entries()) {
      if (node.expiresAt !== null && now >= node.expiresAt) {
        this.map.delete(key);
        pruned += 1;
        this.evictions += 1;
        this.onEvict?.(key, node.value, 'expired');
      }
    }
    return pruned;
  }

  clear(): void {
    if (this.onEvict) {
      for (const [key, node] of this.map.entries()) {
        this.onEvict(key, node.value, 'clear');
      }
    }
    this.map.clear();
  }

  getStats(): LruCacheStats {
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}
