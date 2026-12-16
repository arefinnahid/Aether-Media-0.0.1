'use strict';

/**
 * electron/path-access-guard.cjs
 * ──────────────────────────────
 * Session-scoped filesystem authorization and access security guard.
 * Protects local media playback, demuxing, subtitles, and encoder jobs.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEXT_READ_EXTENSIONS = new Set([
  '.srt', '.vtt', '.ass', '.ssa', '.sub', '.txt', '.json', '.xml', '.lrc', '.m3u', '.m3u8'
]);

const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.webm', '.avi', '.mov', '.flv', '.wmv', '.m4v',
  '.ts', '.m2ts', '.mpg', '.mpeg', '.mp3', '.aac', '.flac', '.wav',
  '.ogg', '.opus', '.m4a', '.wma'
]);

const FONT_EXTENSIONS = new Set([
  '.ttf', '.otf', '.ttc', '.woff', '.woff2'
]);

function isInsideDir(targetPath, parentDir) {
  if (!targetPath || !parentDir) return false;
  try {
    const resolvedTarget = path.resolve(String(targetPath));
    const resolvedParent = path.resolve(String(parentDir));
    const relative = path.relative(resolvedParent, resolvedTarget);
    return !relative.startsWith('..') && !path.isAbsolute(relative);
  } catch {
    return false;
  }
}

function normalizeCandidatePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  try {
    return path.resolve(trimmed);
  } catch {
    return null;
  }
}

function getSystemFontDirectories() {
  const dirs = [];
  const platform = process.platform;

  if (platform === 'win32') {
    const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
    dirs.push(path.join(windir, 'Fonts'));
    if (process.env.LOCALAPPDATA) {
      dirs.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts'));
    }
  } else if (platform === 'darwin') {
    dirs.push('/System/Library/Fonts');
    dirs.push('/Library/Fonts');
    dirs.push(path.join(os.homedir(), 'Library', 'Fonts'));
  } else {
    dirs.push('/usr/share/fonts');
    dirs.push('/usr/local/share/fonts');
    dirs.push(path.join(os.homedir(), '.fonts'));
    dirs.push(path.join(os.homedir(), '.local', 'share', 'fonts'));
  }

  // Also include the local session temp font extraction directory
  dirs.push(path.join(os.tmpdir(), 'aether-demux'));
  try {
    const electron = require('electron');
    const app = electron.app || (electron.remote && electron.remote.app);
    if (app && typeof app.getPath === 'function') {
      dirs.push(path.join(app.getPath('temp'), 'aether-demux'));
    }
  } catch {}

  return dirs.filter((d) => {
    try {
      return fs.existsSync(d) && fs.statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
}

class PathAccessGuard {
  constructor(options = {}) {
    this.mediaAccessToken = options.token || crypto.randomBytes(32).toString('hex');
    this.authorizedFiles = new Set();
    this.authorizedDirectories = new Set();
    this.authorizedOutputDirectories = new Set();
    this.fontIndex = null;
    this.lastFontIndexBuild = 0;
  }

  getMediaAccessToken() {
    return this.mediaAccessToken;
  }

  verifyMediaAccessToken(candidateToken) {
    if (!candidateToken || typeof candidateToken !== 'string') return false;
    try {
      const candidateBuf = Buffer.from(candidateToken, 'utf8');
      const expectedBuf = Buffer.from(this.mediaAccessToken, 'utf8');
      if (candidateBuf.length !== expectedBuf.length) return false;
      return crypto.timingSafeEqual(candidateBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  authorizeFile(rawFilePath, options = {}) {
    const normalized = normalizeCandidatePath(rawFilePath);
    if (!normalized) return null;

    this.authorizedFiles.add(normalized);

    if (options.allowParentDir) {
      this.authorizedDirectories.add(path.dirname(normalized));
    }
    return normalized;
  }

  authorizeDirectory(rawDirPath, options = {}) {
    const normalized = normalizeCandidatePath(rawDirPath);
    if (!normalized) return null;

    this.authorizedDirectories.add(normalized);

    if (options.outputDir) {
      this.authorizedOutputDirectories.add(normalized);
    }
    return normalized;
  }

  authorizePath(rawPath, options = {}) {
    const normalized = normalizeCandidatePath(rawPath);
    if (!normalized) return null;

    if (options.isMediaFile) {
      return this.authorizeFile(normalized, options);
    }

    try {
      if (fs.existsSync(normalized)) {
        const stats = fs.statSync(normalized);
        if (stats.isDirectory()) {
          return this.authorizeDirectory(normalized, options);
        }
      }
    } catch {}

    return this.authorizeFile(normalized, options);
  }

  isFileAuthorized(rawFilePath, options = {}) {
    const normalized = normalizeCandidatePath(rawFilePath);
    if (!normalized) return false;

    if (options.allowedExts && options.allowedExts instanceof Set) {
      const ext = path.extname(normalized).toLowerCase();
      if (!options.allowedExts.has(ext)) return false;
    }

    if (this.authorizedFiles.has(normalized)) return true;

    for (const dir of this.authorizedDirectories) {
      if (isInsideDir(normalized, dir)) return true;
    }

    return false;
  }

  isDirectoryAuthorized(rawDirPath) {
    const normalized = normalizeCandidatePath(rawDirPath);
    if (!normalized) return false;

    if (this.authorizedDirectories.has(normalized)) return true;

    for (const dir of this.authorizedDirectories) {
      if (isInsideDir(normalized, dir)) return true;
    }

    return false;
  }

  isOutputDirectoryAuthorized(rawDirPath) {
    const normalized = normalizeCandidatePath(rawDirPath);
    if (!normalized) return false;

    if (this.authorizedOutputDirectories.has(normalized)) return true;

    for (const dir of this.authorizedOutputDirectories) {
      if (isInsideDir(normalized, dir)) return true;
    }

    return false;
  }

  buildFontIndexIfNeeded() {
    const now = Date.now();
    // Cache font directory lookup for up to 60 seconds
    if (this.fontIndex && now - this.lastFontIndexBuild < 60000) {
      return this.fontIndex;
    }

    const index = new Map(); // lowercase key -> { filePath, fileName }
    const fontDirs = getSystemFontDirectories();

    const scanDir = (dirPath, depth = 0) => {
      if (depth > 2) return;
      try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            scanDir(fullPath, depth + 1);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (FONT_EXTENSIONS.has(ext)) {
              const stem = path.basename(entry.name, ext).toLowerCase();
              const fullName = entry.name.toLowerCase();
              const item = { filePath: fullPath, fileName: entry.name };
              if (!index.has(fullName)) index.set(fullName, item);
              if (!index.has(stem)) index.set(stem, item);
            }
          }
        }
      } catch {}
    };

    for (const dir of fontDirs) {
      scanDir(dir);
    }

    this.fontIndex = index;
    this.lastFontIndexBuild = now;
    return index;
  }

  resolveAuthorizedSystemFont(candidate) {
    if (!candidate || typeof candidate !== 'string') return null;
    const cleanName = path.basename(candidate.trim());
    if (!cleanName || cleanName.includes('\0')) return null;

    const fontIndex = this.buildFontIndexIfNeeded();
    const query = cleanName.toLowerCase();
    const match = fontIndex.get(query);

    if (match && fs.existsSync(match.filePath)) {
      this.authorizedFiles.add(path.resolve(match.filePath));
      return match;
    }

    // Try without extension
    const stem = path.basename(cleanName, path.extname(cleanName)).toLowerCase();
    const stemMatch = fontIndex.get(stem);
    if (stemMatch && fs.existsSync(stemMatch.filePath)) {
      this.authorizedFiles.add(path.resolve(stemMatch.filePath));
      return stemMatch;
    }

    return null;
  }
}

function createPathAccessGuard(options = {}) {
  return new PathAccessGuard(options);
}

module.exports = {
  createPathAccessGuard,
  PathAccessGuard,
  isInsideDir,
  TEXT_READ_EXTENSIONS,
  MEDIA_EXTENSIONS,
  FONT_EXTENSIONS,
};
