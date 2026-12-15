/**
 * stream-route-cache.cjs — Stream Routing Cache
 *
 * Persistent LRU cache that remembers probe results and routing decisions
 * (MSE-direct vs remux-required) per stream URL. Avoids redundant ffprobe
 * calls on subsequent plays of the same stream.
 *
 * Usage:
 *   const cache = require('./stream-route-cache.cjs');
 *   cache.initialize({ cacheDir: '/path/to/cache', maxEntries: 500 });
 *   cache.set(url, { verdict: 'mse', videoCodec: 'h264', audioCodec: 'aac' });
 *   const hit = cache.get(url); // { verdict: 'mse', ... } or null
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const CACHE_FILENAME = 'stream-route-cache.json';

let cacheDir = null;
let cacheFilePath = null;
let maxEntries = DEFAULT_MAX_ENTRIES;
let ttlMs = DEFAULT_TTL_MS;

// In-memory LRU cache: Map preserves insertion order
let cache = new Map();
let dirty = false;
let saveTimer = null;

/**
 * Initialize the cache.
 * @param {object} options
 * @param {string} options.cacheDir - Directory to store the cache file
 * @param {number} [options.maxEntries=500] - Maximum number of cached entries
 * @param {number} [options.ttlMs=604800000] - Time-to-live in ms (default 7 days)
 */
function initialize(options = {}) {
  cacheDir = options.cacheDir;
  maxEntries = options.maxEntries || DEFAULT_MAX_ENTRIES;
  ttlMs = options.ttlMs || DEFAULT_TTL_MS;

  if (!cacheDir) {
    console.warn('[stream-route-cache] No cacheDir provided, cache will be memory-only');
    return;
  }

  cacheFilePath = path.join(cacheDir, CACHE_FILENAME);

  // Load existing cache from disk
  try {
    if (fs.existsSync(cacheFilePath)) {
      const raw = fs.readFileSync(cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const now = Date.now();
        // Restore into Map, skipping expired entries
        for (const entry of parsed) {
          if (entry.key && entry.value && entry.ts) {
            if (now - entry.ts < ttlMs) {
              cache.set(entry.key, { value: entry.value, ts: entry.ts });
            }
          }
        }
        console.log(`[stream-route-cache] Loaded ${cache.size} entries from disk (${parsed.length} total, expired filtered)`);
      }
    }
  } catch (err) {
    console.warn('[stream-route-cache] Failed to load cache from disk:', err.message);
  }
}

/**
 * Normalize a URL for cache key.
 * Strips query parameters that change between sessions (e.g. tokens, timestamps)
 * but preserves the core path.
 * @param {string} url
 * @returns {string}
 */
const VOLATILE_QUERY_PARAMS = new Set([
  'token', 'expires', 'expire', 'exp', 'sig', 'signature', 's', 'n', 'nonce',
  'ts', 'timestamp', 't', '_', 'rnd', 'rand', 'cb', 'cachebust', 'auth', 'key',
  'hdnea', 'hmac', 'md5', 'policy', 'session', 'sid', 'range', 'lmt',
]);

function normalizeKey(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    // For proxy URLs, use the inner upstream URL as the key
    if (parsed.pathname.startsWith('/proxy') && parsed.searchParams.has('url')) {
      return normalizeKey(parsed.searchParams.get('url'));
    }
    const kept = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!VOLATILE_QUERY_PARAMS.has(k.toLowerCase())) {
        kept.append(k, v);
      }
    }
    kept.sort();
    const qs = kept.toString();
    return qs ? `${parsed.hostname}${parsed.pathname}?${qs}` : `${parsed.hostname}${parsed.pathname}`;
  } catch {
    // Not a valid URL — use as-is (local paths, etc.)
    return url;
  }
}

/**
 * Get a cached route decision.
 * @param {string} url - Stream URL
 * @returns {object|null} - Cached verdict or null if miss/expired
 */
function get(url) {
  const key = normalizeKey(url);
  if (!key) return null;

  const entry = cache.get(key);
  if (!entry) return null;

  // Check TTL
  if (Date.now() - entry.ts > ttlMs) {
    cache.delete(key);
    dirty = true;
    scheduleSave();
    return null;
  }

  // Move to end (most recently used) for LRU
  cache.delete(key);
  cache.set(key, entry);

  return entry.value;
}

/**
 * Cache a route decision.
 * @param {string} url - Stream URL
 * @param {object} value - Route decision data (verdict, codecs, format, etc.)
 */
function set(url, value) {
  const key = normalizeKey(url);
  if (!key || !value) return;

  // Delete first to move to end of Map (most recently used)
  cache.delete(key);
  cache.set(key, { value, ts: Date.now() });

  // LRU eviction
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }

  dirty = true;
  scheduleSave();
}

/**
 * Remove a cached entry.
 * @param {string} url - Stream URL
 */
function remove(url) {
  const key = normalizeKey(url);
  if (!key) return;
  if (cache.delete(key)) {
    dirty = true;
    scheduleSave();
  }
}

/**
 * Clear all cached entries.
 */
function clear() {
  cache.clear();
  dirty = true;
  saveToDisk();
}

/**
 * Get cache statistics.
 * @returns {{ size: number, maxEntries: number, filePath: string|null }}
 */
function stats() {
  return {
    size: cache.size,
    maxEntries,
    filePath: cacheFilePath,
  };
}

/**
 * Schedule a debounced save to disk (avoids excessive I/O).
 */
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveToDisk();
  }, 2000); // 2-second debounce
}

/**
 * Persist cache to disk.
 */
function saveToDisk() {
  if (!dirty || !cacheFilePath) return;

  try {
    // Ensure directory exists
    const dir = path.dirname(cacheFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // Serialize Map to array
    const entries = [];
    for (const [key, entry] of cache) {
      entries.push({ key, value: entry.value, ts: entry.ts });
    }

    fs.writeFileSync(cacheFilePath, JSON.stringify(entries, null, 0), 'utf8');
    dirty = false;
    console.log(`[stream-route-cache] Saved ${entries.length} entries to disk`);
  } catch (err) {
    console.error('[stream-route-cache] Failed to save cache:', err.message);
  }
}

/**
 * Flush cache to disk immediately (call on app quit).
 */
function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveToDisk();
}

module.exports = {
  initialize,
  get,
  set,
  remove,
  clear,
  stats,
  flush,
  normalizeKey,
};
