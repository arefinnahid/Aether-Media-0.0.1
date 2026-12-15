/**
 * yt-dlp-manager.cjs
 * ──────────────────
 * Manages yt-dlp binary resolution, integrity-verified downloads, and automatic
 * background updates so normal end-user installations stay current without needing
 * admin write access inside Program Files.
 *
 * Resolution order:
 *   1. userData/bin/yt-dlp.exe  (user-local, auto-updated)
 *   2. resourcesPath/bin/       (packaged offline fallback)
 *   3. Project bin/             (dev mode)
 *   4. System PATH              (last resort)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const { atomicMoveWithRetry, killProcessTreeAsync } = require('./download-safety-helpers.cjs');

// ── Constants ───────────────────────────────────────────────────────
const YTDLP_RELEASE_PAGE = 'https://github.com/yt-dlp/yt-dlp/releases/latest';
const YTDLP_RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const YTDLP_DOWNLOAD_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download';
const BINARY_NAME = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const META_FILENAME = 'yt-dlp-meta.json';
const PENDING_SUFFIX = '.pending';
const MIN_BINARY_BYTES = 2 * 1024 * 1024;
const DEFAULT_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const STARTUP_CHECK_COOLDOWN_MS = 15 * 60 * 1000;     // 15 min across rapid restarts
const ORPHAN_TEMP_MAX_AGE_MS = 60 * 60 * 1000;        // 1 hour

const REQUEST_HEADERS = {
  'User-Agent': 'AetherMedia/1.0',
  Accept: '*/*',
};

// ── State ───────────────────────────────────────────────────────────
let _cachedPath = null;
let _updatePromise = null;
let _schedulerTimer = null;
let _inUseCount = 0;
let _cachedJsRuntime = null;
const _binaryHealthCache = new Map(); // path -> { size, mtimeMs, version }

// ── Helpers ─────────────────────────────────────────────────────────

function getUserBinDir() {
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'bin');
    }
  } catch {
    // Non-Electron environments don't have app.getPath
  }
  return null;
}

function getBundledFallbackPath() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'bin', BINARY_NAME));
  }
  candidates.push(path.resolve(__dirname, '..', 'bin', BINARY_NAME));
  return candidates.find((p) => isExecutable(p)) || null;
}

function getMetaPath(userBin) {
  return path.join(userBin, META_FILENAME);
}

function readUpdateMeta(userBin) {
  try {
    const metaPath = getMetaPath(userBin);
    if (!fs.existsSync(metaPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeUpdateMeta(userBin, patch) {
  try {
    if (!fs.existsSync(userBin)) fs.mkdirSync(userBin, { recursive: true });
    const prev = readUpdateMeta(userBin);
    const next = { ...prev, ...patch };
    fs.writeFileSync(getMetaPath(userBin), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Non-fatal metadata persistence error
  }
}

function isExecutable(filePath) {
  if (!filePath) return false;
  try {
    fs.accessSync(filePath, fs.constants.F_OK);
    const st = fs.statSync(filePath);
    return st.isFile() && st.size >= MIN_BINARY_BYTES;
  } catch {
    return false;
  }
}

function getLocalVersion(binPath) {
  if (!binPath) return null;
  try {
    const cleanEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const result = spawnSync(binPath, ['--version'], {
      timeout: 12000,
      windowsHide: true,
      stdio: 'pipe',
      env: cleanEnv,
    });
    if (result.status === 0) {
      const ver = result.stdout.toString().trim().split(/\r?\n/)[0].trim();
      return ver || null;
    }
  } catch {
    // Broken or non-executable binary
  }
  return null;
}

/**
 * Verify a candidate yt-dlp binary executes `--version` cleanly, caching by (size, mtimeMs).
 * Prevents broken/truncated executables (e.g. corrupted PyInstaller archives) from being selected.
 */
function isHealthyBinary(filePath) {
  if (!isExecutable(filePath)) return false;
  try {
    const st = fs.statSync(filePath);
    const cached = _binaryHealthCache.get(filePath);
    if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
      return Boolean(cached.version);
    }
    const version = getLocalVersion(filePath);
    _binaryHealthCache.set(filePath, { size: st.size, mtimeMs: st.mtimeMs, version });
    return Boolean(version);
  } catch {
    return false;
  }
}

function cleanupOrphanedTempFiles(userBin) {
  if (!userBin || !fs.existsSync(userBin)) return;
  try {
    const now = Date.now();
    for (const entry of fs.readdirSync(userBin, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (entry.name === `${BINARY_NAME}.tmp` || entry.name.startsWith(`${BINARY_NAME}.tmp-`)) {
        const fullPath = path.join(userBin, entry.name);
        try {
          const st = fs.statSync(fullPath);
          if (entry.name === `${BINARY_NAME}.tmp` || (now - st.mtimeMs) > ORPHAN_TEMP_MAX_AGE_MS) {
            fs.unlinkSync(fullPath);
          }
        } catch {
          // Ignore locked/in-use temp files
        }
      }
    }
  } catch {
    // Non-fatal cleanup error
  }
}

/**
 * Resolve a working Node-compatible JS runtime argument (`node:<path>`) for yt-dlp EJS solving.
 * Prefers `process.execPath` (with `ELECTRON_RUN_AS_NODE=1` passed in spawn env) and falls back
 * cleanly to system `node` if the host binary does not support RunAsNode.
 *
 * @returns {string}
 */
function resolveJsRuntimeArg() {
  if (_cachedJsRuntime) return _cachedJsRuntime;

  const canRunAsNode = (bin) => {
    if (!bin) return false;
    try {
      const res = spawnSync(bin, ['-e', 'process.exit(0)'], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 4000,
        windowsHide: true,
        stdio: 'ignore',
      });
      return res.status === 0;
    } catch {
      return false;
    }
  };

  if (process.execPath && canRunAsNode(process.execPath)) {
    _cachedJsRuntime = `node:${process.execPath}`;
    return _cachedJsRuntime;
  }

  const sysNode = process.platform === 'win32'
    ? path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')
    : 'node';
  if (fs.existsSync(sysNode) || sysNode === 'node') {
    _cachedJsRuntime = `node:${sysNode}`;
    return _cachedJsRuntime;
  }

  _cachedJsRuntime = `node:${process.execPath}`;
  return _cachedJsRuntime;
}

function httpRequestWithRedirects(url, options = {}) {
  const {
    method = 'GET',
    followRedirects = true,
    maxRedirects = 8,
    timeoutMs = 20000,
    headers = {},
  } = options;

  return new Promise((resolve, reject) => {
    const step = (currentUrl, redirects) => {
      if (redirects > maxRedirects) {
        return reject(new Error(`Too many redirects for ${url}`));
      }

      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch {
        return reject(new Error(`Invalid URL: ${currentUrl}`));
      }

      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.request(
        parsed,
        {
          method,
          headers: { ...REQUEST_HEADERS, ...headers },
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            const nextUrl = new URL(res.headers.location, parsed).toString();
            if (!followRedirects) {
              return resolve(res);
            }
            res.resume();
            return step(nextUrl, redirects + 1);
          }

          if (status < 200 || status >= 300) {
            res.resume();
            return reject(new Error(`HTTP ${status} for ${currentUrl}`));
          }

          return resolve(res);
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Request timeout (${timeoutMs}ms) for ${currentUrl}`));
      });
      req.on('error', reject);
      req.end();
    };

    step(url, 0);
  });
}

async function fetchText(url, timeoutMs = 15000, extraHeaders = {}) {
  const res = await httpRequestWithRedirects(url, { timeoutMs, headers: extraHeaders });
  return new Promise((resolve, reject) => {
    let data = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      data += chunk;
      if (data.length > 2 * 1024 * 1024) {
        res.destroy(new Error('Metadata response too large'));
      }
    });
    res.on('end', () => resolve(data));
    res.on('error', reject);
  });
}

/**
 * Resolve latest yt-dlp release tag.
 * Prefers the GitHub `/releases/latest` HTTP redirect (`Location: .../tag/YYYY.MM.DD`),
 * which is NOT subject to GitHub API's 60 req/hr per-IP limit, falling back to the JSON API.
 *
 * @returns {Promise<string|null>}
 */
async function resolveLatestTag() {
  try {
    const res = await httpRequestWithRedirects(YTDLP_RELEASE_PAGE, {
      method: 'HEAD',
      followRedirects: false,
      timeoutMs: 12000,
    });
    const loc = String(res.headers?.location || '');
    res.resume();
    const m = loc.match(/\/releases\/tag\/([^/?#]+)/i);
    if (m && m[1]) {
      return decodeURIComponent(m[1]).trim();
    }
  } catch {
    // Fall back to GitHub REST API below
  }

  try {
    const jsonRaw = await fetchText(YTDLP_RELEASE_API, 12000, {
      Accept: 'application/vnd.github.v3+json',
    });
    const parsed = JSON.parse(jsonRaw);
    return parsed?.tag_name ? String(parsed.tag_name).trim() : null;
  } catch {
    return null;
  }
}

async function fetchExpectedSha256(tag) {
  if (!tag) return null;
  try {
    const sumsUrl = `https://github.com/yt-dlp/yt-dlp/releases/download/${encodeURIComponent(tag)}/SHA2-256SUMS`;
    const body = await fetchText(sumsUrl, 12000);
    for (const line of body.split(/\r?\n/)) {
      const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      if (m && m[2].trim() === BINARY_NAME) {
        return m[1].toLowerCase();
      }
    }
  } catch {
    // Checksum fetch optional if CDN blocks raw release asset
  }
  return null;
}

async function downloadAndVerifyBinary(downloadUrl, destPath, expectedSha256 = null, onProgress = null) {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    const res = await httpRequestWithRedirects(downloadUrl, { timeoutMs: 30000 });
    const totalBytes = parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
    const hash = crypto.createHash('sha256');
    let downloadedBytes = 0;

    await new Promise((resolve, reject) => {
      const file = fs.createWriteStream(tmpPath);
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { res.destroy(); } catch {}
        try { file.destroy(); } catch {}
        reject(err);
      };

      res.setTimeout?.(60000, () => fail(new Error('Binary download stalled')));
      res.on('data', (chunk) => {
        hash.update(chunk);
        downloadedBytes += chunk.length;
        if (onProgress && totalBytes > 0) {
          const pct = Math.min(99, Math.round((downloadedBytes / totalBytes) * 100));
          onProgress(pct, `Downloading yt-dlp (${pct}%)...`);
        }
      });
      res.on('error', fail);
      file.on('error', fail);
      file.on('finish', () => {
        file.close(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });
      res.pipe(file);
    });

    const stat = fs.statSync(tmpPath);
    if (stat.size < MIN_BINARY_BYTES) {
      throw new Error(`Downloaded binary too small (${stat.size} bytes)`);
    }

    const digest = hash.digest('hex').toLowerCase();
    if (expectedSha256 && digest !== expectedSha256) {
      throw new Error(`SHA-256 checksum mismatch (expected ${expectedSha256.slice(0, 12)}, got ${digest.slice(0, 12)})`);
    }

    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o755);
    }

    // Smoke-test execution BEFORE touching the live binary
    const probedVer = getLocalVersion(tmpPath);
    if (!probedVer) {
      throw new Error('Downloaded binary failed --version verification check');
    }

    return { tmpPath, version: probedVer, sha256: digest };
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

/**
 * Promote a verified `.pending` update into `targetPath` when no active yt-dlp
 * child process holds a Windows file lock on it.
 */
function promotePendingUpdateSync() {
  if (_inUseCount > 0) return false;
  const userBin = getUserBinDir();
  if (!userBin) return false;

  const targetPath = path.join(userBin, BINARY_NAME);
  const pendingPath = `${targetPath}${PENDING_SUFFIX}`;
  if (!isExecutable(pendingPath)) return false;

  try {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    fs.renameSync(pendingPath, targetPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(targetPath, 0o755);
    }
    _cachedPath = targetPath;
    console.log(`[YT-DLP-MGR] Promoted pending update to: ${targetPath}`);
    return true;
  } catch {
    return false;
  }
}

// ── Usage Reference Counting ────────────────────────────────────────

function acquireYtDlpUse() {
  _inUseCount += 1;
}

function releaseYtDlpUse() {
  _inUseCount = Math.max(0, _inUseCount - 1);
  if (_inUseCount === 0) {
    promotePendingUpdateSync();
  }
}

// ── Resolution ──────────────────────────────────────────────────────

/**
 * Resolve the best currently available yt-dlp binary path synchronously.
 * Promotes any staged `.pending` update when idle, and never caches the bare
 * system fallback name permanently once a real local binary becomes available.
 *
 * @returns {string}
 */
function resolveYtDlpPath() {
  promotePendingUpdateSync();

  const userBin = getUserBinDir();
  if (userBin) {
    cleanupOrphanedTempFiles(userBin);
  }
  const userTarget = userBin ? path.join(userBin, BINARY_NAME) : null;

  // Always prefer verified healthy user-local auto-updated binary when present
  if (userTarget && isHealthyBinary(userTarget)) {
    _cachedPath = userTarget;
    return userTarget;
  }

  // Quarantine corrupt user-local binary so offline fallback can recover immediately
  if (userTarget && fs.existsSync(userTarget) && !isHealthyBinary(userTarget) && _inUseCount === 0) {
    try {
      console.warn(`[YT-DLP-MGR] Removing corrupted user binary: ${userTarget}`);
      fs.unlinkSync(userTarget);
    } catch {}
  }

  if (_cachedPath && _cachedPath !== BINARY_NAME && isHealthyBinary(_cachedPath)) {
    return _cachedPath;
  }

  const bundled = getBundledFallbackPath();
  if (bundled && isHealthyBinary(bundled)) {
    _cachedPath = bundled;
    return bundled;
  }

  // Last resort — do not pin `_cachedPath` so later background download takes effect immediately
  return BINARY_NAME;
}

function parsePotentialJsonOutput(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return null;

  const candidates = [text];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 0) {
    candidates.push(lines[lines.length - 1]);
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * Convert an options dictionary + URL into explicit yt-dlp CLI arguments.
 * Avoids third-party `youtube-dl-exec` / `tinyspawn` / `dargs` wrappers and
 * keeps argument order predictable across all extractors and downloaders.
 */
function buildYtDlpArgs(url, options = {}) {
  const args = [];
  const opts = options && typeof options === 'object' ? options : {};

  if (opts.ignoreConfig !== false) {
    args.push('--ignore-config');
  }
  if (opts.noUpdate) args.push('--no-update');
  if (opts.dumpSingleJson) args.push('--dump-single-json');
  if (opts.noCheckCertificates || opts.noCheckCertificate) args.push('--no-check-certificates');
  if (opts.noPlaylist) args.push('--no-playlist');
  if (opts.ignoreNoFormatsError) args.push('--ignore-no-formats-error');
  if (opts.skipDownload) args.push('--skip-download');
  if (opts.jsRuntimes) args.push('--js-runtimes', String(opts.jsRuntimes));
  if (opts.referer) args.push('--referer', String(opts.referer));
  if (opts.userAgent) args.push('--user-agent', String(opts.userAgent));
  if (opts.socketTimeout != null) args.push('--socket-timeout', String(opts.socketTimeout));
  if (opts.format) args.push('-f', String(opts.format));

  if (opts.extractorArgs) {
    const list = Array.isArray(opts.extractorArgs) ? opts.extractorArgs : [opts.extractorArgs];
    for (const item of list) {
      if (item) args.push('--extractor-args', String(item));
    }
  }
  if (opts.cookies) args.push('--cookies', String(opts.cookies));
  if (opts.cookiesFromBrowser) args.push('--cookies-from-browser', String(opts.cookiesFromBrowser));
  if (opts.loadInfoJson) args.push('--load-info-json', String(opts.loadInfoJson));

  if (Array.isArray(opts.extraArgs)) {
    for (const a of opts.extraArgs) {
      if (a != null && a !== false && a !== '') args.push(String(a));
    }
  }

  if (url) {
    args.push('--', String(url));
  }
  return args;
}

/**
 * Execute yt-dlp directly via `child_process.spawn` with clean `ELECTRON_RUN_AS_NODE=1` env,
 * abort/timeout process-tree termination, refcounting, and tolerant JSON output parsing.
 */
async function runYtDlpJson(url, options = {}, runOpts = {}) {
  const {
    timeoutMs = 45000,
    onSpawn = null,
    binPath: explicitBinPath = null,
    parseJson = true,
  } = runOpts;

  const binPath = explicitBinPath || await ensureYtDlp({ autoUpdate: false });
  const args = buildYtDlpArgs(url, {
    dumpSingleJson: true,
    ...options,
  });

  acquireYtDlpUse();
  try {
    return await new Promise((resolve, reject) => {
      const proc = spawn(binPath, args, {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      if (typeof onSpawn === 'function') {
        try { onSpawn(proc); } catch {}
      }

      const stdoutChunks = [];
      const stderrChunks = [];
      let settled = false;
      let timer = null;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) reject(err);
        else resolve(value);
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          killProcessTreeAsync(proc, 400).catch(() => {});
          const stderrText = Buffer.concat(stderrChunks).toString('utf8');
          const timeoutErr = Object.assign(
            new Error(`yt-dlp timed out after ${Math.round(timeoutMs / 1000)}s`),
            { stderr: stderrText, exitCode: -1, timedOut: true }
          );
          finish(timeoutErr);
        }, timeoutMs);
      }

      proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
      proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));

      proc.on('error', (spawnErr) => {
        finish(Object.assign(new Error(spawnErr.message || 'Failed to spawn yt-dlp'), {
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode: -1,
        }));
      });

      proc.on('close', (code) => {
        const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();

        if (code === 0) {
          if (!parseJson) {
            return finish(null, stdoutText);
          }
          const parsed = parsePotentialJsonOutput(stdoutText);
          if (parsed) {
            return finish(null, parsed);
          }
          return finish(Object.assign(new Error(stderrText || 'yt-dlp returned empty or non-JSON metadata'), {
            stderr: stderrText,
            stdout: stdoutText,
            exitCode: 0,
          }));
        }

        const errMsg = stderrText || `yt-dlp failed with exit code ${code}`;
        return finish(Object.assign(new Error(errMsg), {
          stderr: stderrText,
          stdout: stdoutText,
          exitCode: code,
        }));
      });
    });
  } finally {
    releaseYtDlpUse();
  }
}

// ── Download / Update ───────────────────────────────────────────────

/**
 * Ensure yt-dlp is available locally, downloading if missing, and triggering
 * an integrity-verified background update when stale.
 *
 * @param {object} [options]
 * @param {boolean} [options.autoUpdate=true]
 * @param {boolean} [options.forceCheck=false]
 * @param {function} [options.onProgress]
 * @returns {Promise<string>}
 */
async function ensureYtDlp({ autoUpdate = true, forceCheck = false, onProgress } = {}) {
  const currentPath = resolveYtDlpPath();

  if (currentPath !== BINARY_NAME && isExecutable(currentPath)) {
    if (autoUpdate && !_updatePromise) {
      _updatePromise = checkAndUpdate({ onProgress, force: forceCheck })
        .catch((err) => {
          console.warn('[YT-DLP-MGR] Background update check failed:', err.message);
        })
        .finally(() => {
          _updatePromise = null;
        });
    }
    return currentPath;
  }

  // No local binary found anywhere — must download synchronously before returning
  const userBin = getUserBinDir();
  if (!userBin) {
    console.warn('[YT-DLP-MGR] Cannot determine user data dir, using PATH fallback');
    return BINARY_NAME;
  }

  const targetPath = path.join(userBin, BINARY_NAME);
  try {
    onProgress?.(0, 'Downloading yt-dlp...');
    console.log('[YT-DLP-MGR] Downloading yt-dlp (no local binary found)...');

    const latestTag = await resolveLatestTag();
    const expectedSha = await fetchExpectedSha256(latestTag);
    const downloadUrl = latestTag
      ? `https://github.com/yt-dlp/yt-dlp/releases/download/${encodeURIComponent(latestTag)}/${BINARY_NAME}`
      : `${YTDLP_DOWNLOAD_BASE}/${BINARY_NAME}`;

    const { tmpPath, version, sha256 } = await downloadAndVerifyBinary(
      downloadUrl,
      targetPath,
      expectedSha,
      onProgress
    );
    await atomicMoveWithRetry(tmpPath, targetPath, 6);
    writeUpdateMeta(userBin, { lastCheckAt: Date.now(), lastVersion: version, sha256 });

    onProgress?.(100, 'yt-dlp ready');
    console.log(`[YT-DLP-MGR] Downloaded verified yt-dlp ${version} to: ${targetPath}`);
    _cachedPath = targetPath;
    return targetPath;
  } catch (err) {
    console.error('[YT-DLP-MGR] Download failed:', err.message);
    onProgress?.(-1, `Download failed: ${err.message}`);
    return BINARY_NAME;
  }
}

/**
 * Check if a newer yt-dlp release exists and update `userData/bin/yt-dlp` cleanly.
 *
 * @param {object|function} [optionsOrProgress]
 * @returns {Promise<{ updated: boolean, version: string|null }>}
 */
async function checkAndUpdate(optionsOrProgress = {}) {
  const opts = typeof optionsOrProgress === 'function'
    ? { onProgress: optionsOrProgress }
    : (optionsOrProgress || {});
  const { onProgress, force = false } = opts;

  const userBin = getUserBinDir();
  if (!userBin) return { updated: false, version: null };

  const targetPath = path.join(userBin, BINARY_NAME);
  const bundledPath = getBundledFallbackPath();
  const activeVersion = isExecutable(targetPath)
    ? getLocalVersion(targetPath)
    : (bundledPath ? getLocalVersion(bundledPath) : null);

  if (!force && isExecutable(targetPath)) {
    const meta = readUpdateMeta(userBin);
    if (meta.lastCheckAt && (Date.now() - Number(meta.lastCheckAt)) < STARTUP_CHECK_COOLDOWN_MS) {
      return { updated: false, version: activeVersion };
    }
  }

  let latestTag = null;
  try {
    latestTag = await resolveLatestTag();
  } catch (err) {
    console.warn('[YT-DLP-MGR] Failed to check latest version:', err.message);
    return { updated: false, version: activeVersion };
  }

  writeUpdateMeta(userBin, { lastCheckAt: Date.now() });

  if (!latestTag) {
    return { updated: false, version: activeVersion };
  }

  if (activeVersion && activeVersion === latestTag) {
    console.log(`[YT-DLP-MGR] Up to date: ${activeVersion}`);
    return { updated: false, version: activeVersion };
  }

  console.log(`[YT-DLP-MGR] Updating yt-dlp: ${activeVersion || 'none'} -> ${latestTag}`);
  onProgress?.(0, `Updating yt-dlp to ${latestTag}...`);

  const expectedSha = await fetchExpectedSha256(latestTag);
  const downloadUrl = `https://github.com/yt-dlp/yt-dlp/releases/download/${encodeURIComponent(latestTag)}/${BINARY_NAME}`;
  const { tmpPath, version, sha256 } = await downloadAndVerifyBinary(
    downloadUrl,
    targetPath,
    expectedSha,
    onProgress
  );

  // If a download or extraction holds yt-dlp open on Windows, defer atomic swap until idle
  if (_inUseCount > 0) {
    const pendingPath = `${targetPath}${PENDING_SUFFIX}`;
    await atomicMoveWithRetry(tmpPath, pendingPath, 6);
    writeUpdateMeta(userBin, { lastCheckAt: Date.now(), pendingVersion: version, sha256 });
    console.log(`[YT-DLP-MGR] Staged update ${version} to ${pendingPath} (waiting for active jobs to finish)`);
    return { updated: true, version, pending: true };
  }

  try {
    await atomicMoveWithRetry(tmpPath, targetPath, 6);
    _cachedPath = targetPath;
    writeUpdateMeta(userBin, { lastCheckAt: Date.now(), lastVersion: version, sha256 });
    onProgress?.(100, `Updated to ${version}`);
    console.log(`[YT-DLP-MGR] Updated to verified yt-dlp ${version}`);
    return { updated: true, version };
  } catch (swapErr) {
    // Fallback to pending file if external process (e.g., AV) momentarily locks targetPath
    const pendingPath = `${targetPath}${PENDING_SUFFIX}`;
    await atomicMoveWithRetry(tmpPath, pendingPath, 4).catch(() => {});
    console.warn(`[YT-DLP-MGR] Swap deferred to pending due to lock: ${swapErr.message}`);
    return { updated: false, version: activeVersion, error: swapErr.message };
  }
}

/**
 * Start a periodic background auto-update timer (default every 6 hours)
 * so long-running sessions also receive new yt-dlp extractor fixes.
 *
 * @param {number} [intervalMs=DEFAULT_UPDATE_INTERVAL_MS]
 */
function startUpdateScheduler(intervalMs = DEFAULT_UPDATE_INTERVAL_MS) {
  stopUpdateScheduler();
  _schedulerTimer = setInterval(() => {
    if (_updatePromise) return;
    _updatePromise = checkAndUpdate({ force: true })
      .catch((err) => {
        console.warn('[YT-DLP-MGR] Periodic update check failed:', err.message);
      })
      .finally(() => {
        _updatePromise = null;
      });
  }, intervalMs);
  if (typeof _schedulerTimer.unref === 'function') {
    _schedulerTimer.unref();
  }
}

function stopUpdateScheduler() {
  if (_schedulerTimer) {
    clearInterval(_schedulerTimer);
    _schedulerTimer = null;
  }
}

/**
 * Await any in-flight update or start an immediate forced update check.
 * Useful as a self-heal hook when YouTube extraction fails due to stale extractors.
 *
 * @returns {Promise<{ updated: boolean, version: string|null }>}
 */
async function triggerImmediateUpdate() {
  if (_updatePromise) {
    try { await _updatePromise; } catch {}
  }
  return checkAndUpdate({ force: true }).catch((err) => ({
    updated: false,
    version: null,
    error: err?.message || String(err),
  }));
}

// ── Exports ─────────────────────────────────────────────────────────

module.exports = {
  resolveYtDlpPath,
  ensureYtDlp,
  getYtDlpPath: resolveYtDlpPath,
  getUserBinDir,
  checkAndUpdate,
  triggerImmediateUpdate,
  startUpdateScheduler,
  stopUpdateScheduler,
  acquireYtDlpUse,
  releaseYtDlpUse,
  getLocalVersion,
  isHealthyBinary,
  resolveLatestTag,
  resolveJsRuntimeArg,
  buildYtDlpArgs,
  parsePotentialJsonOutput,
  runYtDlpJson,
};
