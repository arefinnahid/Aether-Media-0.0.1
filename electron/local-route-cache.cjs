// ═══════════════════════════════════════════════════════════════════════════════
// electron/local-route-cache.cjs — Persistent LRU Route Cache for Local Media
// ═══════════════════════════════════════════════════════════════════════════════

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const DEFAULT_MAX_ENTRIES = 500;
const CACHE_FILENAME = 'local-route-cache.json';

class LocalRouteCache {
  constructor(options = {}) {
    this.maxEntries = options.maxEntries || DEFAULT_MAX_ENTRIES;
    this.cache = new Map(); // In-memory LRU map (oldest first, newest last)
    this.dirty = false;
    this.saveTimer = null;
    this.cacheDir = options.cacheDir || this._resolveDefaultCacheDir();
    this.cacheFilePath = path.join(this.cacheDir, CACHE_FILENAME);

    this.loadFromDisk();
  }

  _resolveDefaultCacheDir() {
    try {
      const electron = require('electron');
      const app = electron.app || (electron.remote && electron.remote.app);
      if (app && typeof app.getPath === 'function') {
        return path.join(app.getPath('userData'), 'cache');
      }
    } catch {
      // Electron not available or in worker
    }

    if (process.platform === 'win32' && process.env.APPDATA) {
      return path.join(process.env.APPDATA, 'Aether Media', 'cache');
    }
    return path.join(os.homedir(), '.aether-media', 'cache');
  }

  /**
   * Generates a stable unique hash key for every media file derived from:
   * its file path, file size, and last modification timestamp.
   */
  generateKey(filePath, stats = null) {
    if (!filePath) return '';
    const resolved = path.resolve(String(filePath));
    let size = 0;
    let mtimeMs = 0;

    if (stats) {
      size = stats.size || 0;
      mtimeMs = stats.mtimeMs || (stats.mtime ? new Date(stats.mtime).getTime() : 0);
    } else {
      try {
        if (fs.existsSync(resolved)) {
          const s = fs.statSync(resolved);
          size = s.size;
          mtimeMs = s.mtimeMs;
        }
      } catch {
        // Fallback with 0s if stat fails
      }
    }

    const payload = `${resolved}:${size}:${Math.round(mtimeMs)}`;
    return crypto.createHash('sha256').update(payload).digest('hex');
  }

  get(filePath, stats = null) {
    const key = this.generateKey(filePath, stats);
    if (!key) return null;

    const entry = this.cache.get(key);
    if (!entry) return null;

    // Refresh position to MRU (end of map)
    this.cache.delete(key);
    this.cache.set(key, entry);

    return entry.data;
  }

  set(filePath, data, stats = null) {
    const key = this.generateKey(filePath, stats);
    if (!key || !data) return;

    // Move to MRU
    this.cache.delete(key);
    this.cache.set(key, {
      key,
      data,
      ts: Date.now()
    });

    // Enforce LRU capacity limit
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }

    this.dirty = true;
    this.scheduleSave();
  }

  remove(filePath, stats = null) {
    const key = this.generateKey(filePath, stats);
    if (key && this.cache.delete(key)) {
      this.dirty = true;
      this.scheduleSave();
    }
  }

  clear() {
    this.cache.clear();
    this.dirty = true;
    this.saveToDisk();
  }

  loadFromDisk() {
    try {
      if (fs.existsSync(this.cacheFilePath)) {
        const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
        const entries = JSON.parse(raw);
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry && entry.key && entry.data) {
              const nonNativeDirectPlayCodecs = new Set(['eac3', 'ec-3', 'ac3', 'ac-3', 'mp2', 'mp2float', 'dts', 'truehd', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le']);
              const aCodec = String(entry.data?.tierResult?.audioCodec || entry.data?.analysis?.streams?.audio?.[0]?.codec || '').toLowerCase();
              if (nonNativeDirectPlayCodecs.has(aCodec) && entry.data?.verdict === 'DIRECT_PLAY') {
                this.dirty = true;
                continue;
              }
              this.cache.set(entry.key, entry);
            }
          }
          console.log(`[local-route-cache] Loaded ${this.cache.size} entries from ${this.cacheFilePath}`);
          if (this.dirty) {
            this.saveToDisk();
          }
        }
      }
    } catch (err) {
      console.warn('[local-route-cache] Failed to read disk cache:', err.message);
    }
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveToDisk();
    }, 1500); // 1.5s debounce
  }

  saveToDisk() {
    if (!this.dirty) return;
    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }

      const entries = [];
      for (const entry of this.cache.values()) {
        entries.push(entry);
      }

      fs.writeFileSync(this.cacheFilePath, JSON.stringify(entries), 'utf8');
      this.dirty = false;
      console.log(`[local-route-cache] Asynchronously persisted ${entries.length} entries to ${this.cacheFilePath}`);
    } catch (err) {
      console.error('[local-route-cache] Failed to save cache to disk:', err.message);
    }
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveToDisk();
  }

  stats() {
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      cacheFilePath: this.cacheFilePath
    };
  }
}

// Global singleton instance
const globalLocalRouteCache = new LocalRouteCache();

module.exports = {
  LocalRouteCache,
  globalLocalRouteCache
};
