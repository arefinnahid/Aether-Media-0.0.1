'use strict';

/**
 * electron/picker-paths.cjs
 * ─────────────────────────
 * Persists and resolves the last-used directory for native file/folder pickers
 * across dialog types and Electron sessions.
 */

const fs = require('fs');
const path = require('path');

const STORE_FILENAME = 'aether_picker_paths.json';
const memoryFallbackStore = { lastDir: '', byKey: {} };

function resolveDefaultStorePath() {
  try {
    const electron = require('electron');
    const userData = electron?.app?.getPath?.('userData');
    if (userData) {
      return path.join(userData, STORE_FILENAME);
    }
  } catch { /* non-electron test context */ }
  return '';
}

function normalizeStoreShape(raw) {
  const result = { lastDir: '', byKey: {} };
  if (!raw || typeof raw !== 'object') return result;
  if (typeof raw.lastDir === 'string' && raw.lastDir.trim()) {
    result.lastDir = raw.lastDir.trim();
  }
  if (raw.byKey && typeof raw.byKey === 'object') {
    for (const [k, v] of Object.entries(raw.byKey)) {
      if (typeof k === 'string' && k && typeof v === 'string' && v.trim()) {
        result.byKey[k] = v.trim();
      }
    }
  }
  return result;
}

function resolveExistingDirectory(candidatePath, fsMod = fs) {
  if (!candidatePath || typeof candidatePath !== 'string') return undefined;
  let current;
  try {
    current = path.resolve(candidatePath.trim());
  } catch {
    return undefined;
  }
  if (!current) return undefined;

  for (let depth = 0; depth < 3; depth += 1) {
    try {
      if (fsMod.existsSync(current)) {
        const stat = fsMod.statSync(current);
        if (stat.isDirectory()) return current;
        if (stat.isFile()) return path.dirname(current);
      }
    } catch { /* walk up */ }
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }

  return undefined;
}

function inferPickerKey(payload) {
  if (payload && typeof payload.pickerKey === 'string' && payload.pickerKey.trim()) {
    return payload.pickerKey.trim();
  }
  const title = String(payload?.title || '').toLowerCase();
  if (title.includes('subtitle')) return 'subtitle';
  if (title.includes('playlist')) return 'playlist';
  if (title.includes('video') || title.includes('media')) return 'media';
  if (title.includes('folder') || title.includes('directory')) return 'folder';
  return 'general';
}

function createPickerPathStore(options = {}) {
  const fsMod = options.fs || fs;
  const getStorePath = typeof options.getStorePath === 'function'
    ? options.getStorePath
    : () => (options.storePath || resolveDefaultStorePath());

  const load = () => {
    const storePath = getStorePath();
    if (!storePath) return normalizeStoreShape(memoryFallbackStore);
    try {
      if (fsMod.existsSync(storePath)) {
        const raw = fsMod.readFileSync(storePath, 'utf8');
        return normalizeStoreShape(JSON.parse(raw));
      }
    } catch { /* corrupted or unreadable file */ }
    return { lastDir: '', byKey: {} };
  };

  const save = (state) => {
    const normalized = normalizeStoreShape(state);
    memoryFallbackStore.lastDir = normalized.lastDir;
    memoryFallbackStore.byKey = { ...normalized.byKey };
    const storePath = getStorePath();
    if (!storePath) return false;
    try {
      fsMod.mkdirSync(path.dirname(storePath), { recursive: true });
      fsMod.writeFileSync(storePath, JSON.stringify(normalized, null, 2), 'utf8');
      return true;
    } catch {
      return false;
    }
  };

  const getDefaultPath = (key, opts = {}) => {
    const state = load();
    const pickerKey = String(key || 'general').trim() || 'general';
    const allowFallbackToLast = opts.fallbackToLast !== false;
    const candidates = [state.byKey[pickerKey]];
    if (allowFallbackToLast && state.lastDir) {
      candidates.push(state.lastDir);
    }
    if (opts.fallbackDir) {
      candidates.push(opts.fallbackDir);
    }

    for (const candidate of candidates) {
      const existing = resolveExistingDirectory(candidate, fsMod);
      if (existing) {
        return opts.defaultFilename ? path.join(existing, opts.defaultFilename) : existing;
      }
    }
    return undefined;
  };

  const recordSelection = (key, selectedPath, opts = {}) => {
    if (!selectedPath || typeof selectedPath !== 'string') return '';
    const trimmed = selectedPath.trim();
    if (!trimmed) return '';

    const resolved = path.resolve(trimmed);
    let dir = resolved;
    if (!opts.isDirectory) {
      try {
        if (fsMod.existsSync(resolved) && fsMod.statSync(resolved).isDirectory()) {
          dir = resolved;
        } else {
          dir = path.dirname(resolved);
        }
      } catch {
        dir = path.dirname(resolved);
      }
    }

    const pickerKey = String(key || 'general').trim() || 'general';
    const state = load();
    state.byKey[pickerKey] = dir;
    state.lastDir = dir;
    save(state);
    return dir;
  };

  return {
    getDefaultPath,
    recordSelection,
    load,
    save,
  };
}

const defaultStore = createPickerPathStore();

module.exports = {
  createPickerPathStore,
  inferPickerKey,
  resolveExistingDirectory,
  getPickerDefaultPath: defaultStore.getDefaultPath,
  recordPickerSelection: defaultStore.recordSelection,
};
