use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CacheStats {
    pub entries: usize,
    pub total_bytes: usize,
    pub max_entries: usize,
    pub max_bytes: usize,
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
}

struct CacheEntry<V> {
    key: String,
    value: V,
    byte_weight: usize,
    inserted_at: Instant,
}

struct CacheInner<V> {
    items: VecDeque<CacheEntry<V>>,
    total_bytes: usize,
    hits: u64,
    misses: u64,
    evictions: u64,
}

/// Thread-safe LRU cache strictly bounded by BOTH entry count and total byte footprint.
/// Ensures zero unbounded `Vec`/`VecDeque` growth and optionally enforces a TTL per entry.
pub struct ByteBoundedLruCache<V> {
    max_entries: usize,
    max_bytes: usize,
    ttl: Option<Duration>,
    inner: Mutex<CacheInner<V>>,
}

impl<V: Clone> ByteBoundedLruCache<V> {
    pub fn new(max_entries: usize, max_bytes: usize, ttl: Option<Duration>) -> Self {
        let cap = max_entries.clamp(1, 256);
        Self {
            max_entries: cap,
            max_bytes: max_bytes.max(1),
            ttl,
            inner: Mutex::new(CacheInner {
                items: VecDeque::with_capacity(cap),
                total_bytes: 0,
                hits: 0,
                misses: 0,
                evictions: 0,
            }),
        }
    }

    pub fn get(&self, key: &str) -> Option<V> {
        let mut guard = self.inner.lock().ok()?;
        let now = Instant::now();
        if let Some(pos) = guard.items.iter().position(|e| e.key == key) {
            let entry = guard.items.remove(pos)?;
            if let Some(ttl) = self.ttl {
                if now.saturating_duration_since(entry.inserted_at) > ttl {
                    guard.total_bytes = guard.total_bytes.saturating_sub(entry.byte_weight);
                    guard.misses += 1;
                    return None;
                }
            }
            let out = entry.value.clone();
            guard.items.push_back(entry);
            guard.hits += 1;
            Some(out)
        } else {
            guard.misses += 1;
            None
        }
    }

    /// Inserts or updates `key` with explicit `value_bytes` weight.
    /// Returns `false` without inserting if the single entry exceeds `max_bytes`.
    pub fn insert(&self, key: String, value: V, value_bytes: usize) -> bool {
        let entry_weight = key.len().saturating_add(value_bytes);
        if entry_weight > self.max_bytes || self.max_entries == 0 {
            return false;
        }
        let Ok(mut guard) = self.inner.lock() else {
            return false;
        };

        // Purge expired entries opportunistically before evicting live entries.
        if let Some(ttl) = self.ttl {
            let now = Instant::now();
            let mut idx = 0;
            while idx < guard.items.len() {
                if now.saturating_duration_since(guard.items[idx].inserted_at) > ttl {
                    if let Some(removed) = guard.items.remove(idx) {
                        guard.total_bytes = guard.total_bytes.saturating_sub(removed.byte_weight);
                    }
                } else {
                    idx += 1;
                }
            }
        }

        // Remove existing duplicate key first so byte accounting stays exact.
        if let Some(pos) = guard.items.iter().position(|e| e.key == key) {
            if let Some(old) = guard.items.remove(pos) {
                guard.total_bytes = guard.total_bytes.saturating_sub(old.byte_weight);
            }
        }

        while (!guard.items.is_empty())
            && (guard.items.len() >= self.max_entries
                || guard.total_bytes.saturating_add(entry_weight) > self.max_bytes)
        {
            if let Some(evicted) = guard.items.pop_front() {
                guard.total_bytes = guard.total_bytes.saturating_sub(evicted.byte_weight);
                guard.evictions += 1;
            }
        }

        guard.total_bytes = guard.total_bytes.saturating_add(entry_weight);
        guard.items.push_back(CacheEntry {
            key,
            value,
            byte_weight: entry_weight,
            inserted_at: Instant::now(),
        });
        true
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.items.clear();
            guard.items.shrink_to(self.max_entries.min(32));
            guard.total_bytes = 0;
        }
    }

    pub fn remove_prefix(&self, prefix: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            let mut idx = 0;
            while idx < guard.items.len() {
                if guard.items[idx].key.starts_with(prefix) {
                    if let Some(removed) = guard.items.remove(idx) {
                        guard.total_bytes = guard.total_bytes.saturating_sub(removed.byte_weight);
                    }
                } else {
                    idx += 1;
                }
            }
        }
    }

    pub fn stats(&self) -> CacheStats {
        match self.inner.lock() {
            Ok(guard) => CacheStats {
                entries: guard.items.len(),
                total_bytes: guard.total_bytes,
                max_entries: self.max_entries,
                max_bytes: self.max_bytes,
                hits: guard.hits,
                misses: guard.misses,
                evictions: guard.evictions,
            },
            Err(_) => CacheStats {
                entries: 0,
                total_bytes: 0,
                max_entries: self.max_entries,
                max_bytes: self.max_bytes,
                hits: 0,
                misses: 0,
                evictions: 0,
            },
        }
    }
}
