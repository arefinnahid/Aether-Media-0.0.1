'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { exec, execFileSync, spawn } = require('child_process');

const WINDOWS_RESERVED_NAMES = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1F]+/g;

/**
 * Truncate a UTF-8 string so its byte length does not exceed `maxBytes`
 * without splitting multi-byte characters or UTF-16 surrogate pairs.
 *
 * @param {string} str
 * @param {number} maxBytes
 * @returns {string}
 */
function truncateToUtf8Bytes(str, maxBytes) {
  const input = String(str || '');
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;

  let out = '';
  let usedBytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (usedBytes + chBytes > maxBytes) break;
    out += ch;
    usedBytes += chBytes;
  }
  return out;
}

/**
 * Sanitize a single filename component (never a directory path) safely for
 * Windows, macOS, and Linux filesystems.
 *
 * Handles:
 * - illegal characters and ASCII control chars (0x00–0x1F)
 * - "." and ".." traversal segments
 * - Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
 * - trailing dots and whitespace
 * - UTF-8 byte length ceiling (255-byte component limit across filesystems)
 *
 * @param {string} rawName
 * @param {object} [options]
 * @param {string} [options.fallbackBase='download']
 * @param {string} [options.fallbackExt='']
 * @param {number} [options.maxUtf8Bytes=200]
 * @returns {string}
 */
function sanitizeDownloadFileName(rawName, options = {}) {
  const {
    fallbackBase = 'download',
    fallbackExt = '',
    maxUtf8Bytes = 200,
  } = options;

  let name = String(rawName || '').trim();
  // Strip any directory separators and traversal segments first so a caller cannot inject a path
  const rawParts = name.split(/[\\/]+/).filter((seg) => seg && seg !== '.' && seg !== '..');
  name = rawParts.join('_');
  // Strip illegal characters and control chars
  name = name.replace(INVALID_FILENAME_CHARS_RE, '_').trim();
  // Trim trailing dots/spaces (invalid on Windows)
  name = name.replace(/[. ]+$/, '');

  if (!name || name === '.' || name === '..') {
    const safeFallbackExt = fallbackExt && /^\.[a-zA-Z0-9]{1,10}$/.test(fallbackExt) ? fallbackExt : '';
    return `${fallbackBase}${safeFallbackExt}`;
  }

  // Separate extension only if it looks like a short valid file extension
  const rawExt = path.extname(name);
  const hasValidExt = rawExt && /^\.[a-zA-Z0-9]{1,10}$/.test(rawExt) && name.length > rawExt.length;
  let stem = hasValidExt ? name.slice(0, -rawExt.length) : name;
  let ext = hasValidExt ? rawExt : (fallbackExt && /^\.[a-zA-Z0-9]{1,10}$/.test(fallbackExt) ? fallbackExt : '');

  stem = stem.replace(/[. ]+$/, '').trim();
  if (!stem || stem === '.' || stem === '..') {
    stem = fallbackBase;
  }

  // Guard Windows reserved device names (case-insensitive, with or without extension)
  if (WINDOWS_RESERVED_NAMES.test(stem)) {
    stem = `_${stem}`;
  }

  const extBytes = Buffer.byteLength(ext, 'utf8');
  const maxStemBytes = Math.max(16, maxUtf8Bytes - extBytes);
  stem = truncateToUtf8Bytes(stem, maxStemBytes).replace(/[. ]+$/, '').trim();
  if (!stem || WINDOWS_RESERVED_NAMES.test(stem)) {
    stem = `_${stem || fallbackBase}`;
  }

  return `${stem}${ext}`;
}

/**
 * Validate whether `candidatePath` is strictly inside `allowedRoot` (or equal
 * to a file inside it). Handles Windows case-insensitivity properly.
 *
 * @param {string} allowedRoot
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathInsideRoot(allowedRoot, candidatePath) {
  const resolvedRoot = path.resolve(String(allowedRoot || ''));
  const resolvedCandidate = path.resolve(String(candidatePath || ''));

  const normRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot;
  const normCandidate = process.platform === 'win32' ? resolvedCandidate.toLowerCase() : resolvedCandidate;

  const rel = path.relative(normRoot, normCandidate);
  const escapes = rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || rel.startsWith('..\\');
  return Boolean(rel) && !escapes && !path.isAbsolute(rel);
}

/**
 * Resolve and validate a target file path.
 * - Rejects raw `..` path segments (without false-positives on filenames like `Movie..2026.mkv`).
 * - When `allowedRoot` is provided, verifies containment inside `allowedRoot`.
 *
 * @param {string} filePath
 * @param {string|null} [allowedRoot=null]
 * @returns {string}
 */
function sanitizeFilePath(filePath, allowedRoot = null) {
  const raw = String(filePath || '').trim();
  if (!raw || raw.includes('\0')) {
    throw new Error(`[DL][SECURITY] Invalid file path: ${filePath}`);
  }

  const rawSegments = raw.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.includes('..')) {
    throw new Error(`[DL][SECURITY] Path traversal segment detected: ${filePath}`);
  }

  const resolved = path.resolve(raw);
  if (allowedRoot && !isPathInsideRoot(allowedRoot, resolved)) {
    throw new Error(`[DL][SECURITY] Path escapes allowed root (${allowedRoot}): ${resolved}`);
  }

  return resolved;
}

/**
 * Sanitize and resolve a destination file path inside `savePath`, ensuring
 * Windows MAX_PATH headroom and preventing directory traversal.
 *
 * @param {string} savePath
 * @param {string} rawFileName
 * @param {object} [options]
 * @returns {{ saveDir: string, fileName: string, filePath: string }}
 */
function resolveSafeOutputPath(savePath, rawFileName, options = {}) {
  const saveDir = sanitizeFilePath(savePath);
  const ext = path.extname(String(rawFileName || ''));
  const safeExt = /^\.[a-zA-Z0-9]{1,10}$/.test(ext) ? ext : (options.fallbackExt || '.mp4');

  // Keep total path length safely below Windows 260-char MAX_PATH (reserve space for staging/suffixes)
  const dirLenBudget = process.platform === 'win32'
    ? Math.max(24, 225 - saveDir.length)
    : 200;
  const maxNameBytes = Math.min(200, dirLenBudget);

  const fileName = sanitizeDownloadFileName(rawFileName, {
    fallbackBase: options.fallbackBase || 'download',
    fallbackExt: safeExt,
    maxUtf8Bytes: maxNameBytes,
  });

  const filePath = sanitizeFilePath(path.join(saveDir, fileName), saveDir);
  return { saveDir, fileName, filePath };
}

/**
 * Escape `%` as `%%` so yt-dlp `-o` does not interpret literal filenames as
 * output template placeholders such as `%(title)s`.
 *
 * @param {string} literalPath
 * @returns {string}
 */
function escapeYtdlpOutputTemplate(literalPath) {
  return String(literalPath || '').replace(/%/g, '%%');
}

/**
 * Build a safe per-job staging folder inside `saveDir` (same volume as the final
 * destination so final commit rename is atomic and instant).
 *
 * @param {string} saveDir
 * @param {string} downloadId
 * @returns {string}
 */
function getJobStagingDir(saveDir, downloadId) {
  const safeId = String(downloadId || `job_${Date.now()}`)
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 64) || `job_${Date.now()}`;
  return path.join(path.resolve(saveDir), `.aether-dl-${safeId}`);
}

/**
 * Remove a per-job staging directory safely.
 *
 * @param {string|null|undefined} stagingDir
 */
function cleanupJobStagingDir(stagingDir) {
  if (!stagingDir) return;
  try {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`[CLEANUP] Failed to remove staging directory ${stagingDir}:`, err.message);
  }
}

/**
 * Delete only an exact list of explicit file paths (never prefix-matching
 * arbitrary sibling files in the user's save directory).
 *
 * @param {string|string[]} targetPaths
 */
function deleteExactFiles(targetPaths) {
  const list = Array.isArray(targetPaths) ? targetPaths : [targetPaths];
  for (const target of list) {
    if (!target) continue;
    try {
      const resolved = path.resolve(String(target));
      if (fs.existsSync(resolved)) {
        const stat = fs.statSync(resolved);
        if (stat.isFile()) {
          fs.unlinkSync(resolved);
        }
      }
    } catch (err) {
      console.warn(`[CLEANUP] Failed to delete file ${target}:`, err.message);
    }
  }
}

/**
 * Atomically move `srcPath` to `destPath` with retry backoff for transient
 * Windows AV / Explorer locks (EBUSY, EPERM, EACCES) and EXDEV fallback.
 *
 * @param {string} srcPath
 * @param {string} destPath
 * @param {number} [maxAttempts=6]
 * @returns {Promise<void>}
 */
async function atomicMoveWithRetry(srcPath, destPath, maxAttempts = 6) {
  const src = path.resolve(srcPath);
  const dest = path.resolve(destPath);
  const destDir = path.dirname(dest);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (fs.existsSync(dest)) {
        fs.unlinkSync(dest);
      }
      fs.renameSync(src, dest);
      return;
    } catch (err) {
      if (err && err.code === 'EXDEV') {
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
        return;
      }
      const retryable = err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES');
      if (!retryable || attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
}

/**
 * Locate the final merged/downloaded media file inside a per-job staging
 * directory (ignoring `.part`, `.ytdl`, `.tmp`, `.json`, `.lock`).
 *
 * @param {string} stagingDir
 * @param {string} [stemPrefix='output']
 * @returns {string|null}
 */
function findStagedOutputFile(stagingDir, stemPrefix = 'output') {
  if (!stagingDir || !fs.existsSync(stagingDir)) return null;
  try {
    const entries = fs.readdirSync(stagingDir, { withFileTypes: true });
    const candidates = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => {
        if (!name.startsWith(stemPrefix)) return false;
        const lower = name.toLowerCase();
        if (
          lower.endsWith('.part') ||
          lower.endsWith('.ytdl') ||
          lower.endsWith('.tmp') ||
          lower.endsWith('.json') ||
          lower.endsWith('.lock') ||
          lower.endsWith('.aether-dl')
        ) {
          return false;
        }
        return true;
      })
      .map((name) => {
        const fullPath = path.join(stagingDir, name);
        let mtimeMs = 0;
        let size = 0;
        try {
          const st = fs.statSync(fullPath);
          mtimeMs = st.mtimeMs;
          size = st.size;
        } catch { }
        return { fullPath, name, mtimeMs, size };
      })
      .filter((item) => item.size > 0);

    if (candidates.length === 0) return null;
    const isVideoExt = (name) => /\.(?:mp4|mkv|webm|mov|ts|avi|m4v)$/i.test(name);
    // Prefer un-suffixed merged outputs (e.g., output.mp4) over intermediate .f<id>.<ext> fragments
    // (including hyphenated multi-track YouTube IDs like output.f140-13.m4a)
    candidates.sort((a, b) => {
      const aFormatSpecific = /\.f[a-z0-9_-]+\./i.test(a.name) ? 1 : 0;
      const bFormatSpecific = /\.f[a-z0-9_-]+\./i.test(b.name) ? 1 : 0;
      if (aFormatSpecific !== bFormatSpecific) return aFormatSpecific - bFormatSpecific;
      const aVideo = isVideoExt(a.name) ? 0 : 1;
      const bVideo = isVideoExt(b.name) ? 0 : 1;
      if (aVideo !== bVideo) return aVideo - bVideo;
      return b.mtimeMs - a.mtimeMs;
    });
    return candidates[0].fullPath;
  } catch {
    return null;
  }
}

/**
 * Format bytes cleanly for human-readable UI & error messages.
 *
 * @param {number} bytes
 * @returns {string}
 */
function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i]}`;
}

/**
 * Check available disk space on the target directory's volume.
 *
 * @param {string} targetDir
 * @param {number} requiredBytes
 * @param {number} [multiplier=1.05]
 * @returns {{ ok: boolean, availableBytes: number, requiredWithMargin: number, errorMessage: string|null }}
 */
function checkAvailableDiskSpace(targetDir, requiredBytes, multiplier = 1.05) {
  if (!Number.isFinite(requiredBytes) || requiredBytes <= 0) {
    return { ok: true, availableBytes: Infinity, requiredWithMargin: 0, errorMessage: null };
  }
  const requiredWithMargin = Math.ceil(requiredBytes * multiplier);
  try {
    if (typeof fs.statfsSync === 'function') {
      let checkDir = path.resolve(String(targetDir || ''));
      while (checkDir && !fs.existsSync(checkDir)) {
        const parent = path.dirname(checkDir);
        if (parent === checkDir) break;
        checkDir = parent;
      }
      const stat = fs.statfsSync(checkDir);
      const availableBytes = Number(stat.bavail) * Number(stat.bsize);
      if (Number.isFinite(availableBytes) && availableBytes < requiredWithMargin) {
        return {
          ok: false,
          availableBytes,
          requiredWithMargin,
          errorMessage: `Storage full: ${formatByteSize(requiredWithMargin)} required (Only ${formatByteSize(availableBytes)} free)`
        };
      }
      return { ok: true, availableBytes, requiredWithMargin, errorMessage: null };
    }
  } catch {
    // statfsSync unavailable or failed on exotic mount; don't block download
  }
  return { ok: true, availableBytes: Infinity, requiredWithMargin, errorMessage: null };
}

/**
 * Estimate total byte size of a yt-dlp YouTube job (selected video + audio)
 * from the snapshotted info-json so disk space can be pre-checked before launch.
 *
 * @param {object|null} sessionSnapshot
 * @param {string} qualityLabel
 * @param {boolean} isAudioOnly
 * @returns {number}
 */
function estimateYtdlpJobBytes(sessionSnapshot, qualityLabel, isAudioOnly) {
  const formats = Array.isArray(sessionSnapshot?.rawData?.formats) ? sessionSnapshot.rawData.formats : [];
  if (formats.length === 0) return 0;

  const durationSec = Number(sessionSnapshot?.duration || sessionSnapshot?.rawData?.duration || 0);
  const sizeOfFormat = (fmt) => {
    if (!fmt) return 0;
    const direct = Number(fmt.filesize || fmt.filesize_approx || 0);
    if (direct > 0) return direct;
    const kbps = Number(fmt.tbr || fmt.vbr || fmt.abr || 0);
    if (kbps > 0 && durationSec > 0) {
      return Math.round((kbps * 1000 * durationSec) / 8);
    }
    return 0;
  };

  const audioFormats = formats.filter((f) => f && f.vcodec === 'none' && f.acodec && f.acodec !== 'none');
  const maxAudioBytes = audioFormats.reduce((max, f) => Math.max(max, sizeOfFormat(f)), 0);
  if (isAudioOnly) return maxAudioBytes;

  const requestedQuality = Array.isArray(sessionSnapshot?.qualities)
    ? sessionSnapshot.qualities.find((q) => q.label === qualityLabel)
    : null;
  const targetFormat = requestedQuality?.formatId
    ? formats.find((f) => String(f.format_id) === String(requestedQuality.formatId))
    : null;

  if (targetFormat) {
    const vBytes = sizeOfFormat(targetFormat);
    const hasAudio = targetFormat.acodec && targetFormat.acodec !== 'none';
    return vBytes + (hasAudio ? 0 : maxAudioBytes);
  }

  const heightMatch = String(qualityLabel || '').match(/(\d+)p/);
  const targetHeight = heightMatch ? parseInt(heightMatch[1], 10) : 1080;
  const matchingVideos = formats.filter((f) => Number(f?.height || 0) === targetHeight && f?.vcodec && f.vcodec !== 'none');
  const maxVideoBytes = matchingVideos.reduce((max, f) => Math.max(max, sizeOfFormat(f)), 0);
  return maxVideoBytes > 0 ? maxVideoBytes + maxAudioBytes : 0;
}

/**
 * Terminate a child process and its full process tree asynchronously.
 * Uses `taskkill /F /T /PID` on Windows and `-pid` process-group SIGKILL on POSIX.
 *
 * @param {import('child_process').ChildProcess|null|undefined} proc
 * @param {number} [postKillDelayMs=300]
 * @returns {Promise<void>}
 */
function killProcessTreeAsync(proc, postKillDelayMs = 300) {
  return new Promise((resolve) => {
    if (!proc) return resolve();
    const pid = proc.pid;
    if (!pid || proc.killed || proc.exitCode !== null) {
      return resolve();
    }

    if (process.platform === 'win32') {
      exec(`taskkill /F /T /PID ${pid}`, (err) => {
        if (err) {
          try { proc.kill('SIGKILL'); } catch { }
        }
        setTimeout(resolve, postKillDelayMs);
      });
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try { proc.kill('SIGKILL'); } catch { }
      }
      setTimeout(resolve, Math.min(100, postKillDelayMs));
    }
  });
}

/**
 * Terminate a child process and its full process tree synchronously
 * (safe for Electron `before-quit` / `relaunch-app` where async callbacks
 * can be dropped before process exit).
 *
 * @param {import('child_process').ChildProcess|null|undefined} proc
 */
function killProcessTreeSync(proc) {
  if (!proc) return;
  const pid = proc.pid;
  if (!pid || proc.killed || proc.exitCode !== null) return;

  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 3000,
        windowsHide: true,
      });
      return;
    } catch {
      try { proc.kill('SIGKILL'); } catch { }
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { proc.kill('SIGKILL'); } catch { }
    }
  }
}

/**
 * Extract the 11-char (or path) YouTube video ID from standard watch, youtu.be,
 * /shorts/, /live/, and /embed/ URLs.
 *
 * @param {string} rawUrl
 * @returns {string|null}
 */
function extractYoutubeVideoId(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const host = parsed.hostname.toLowerCase();
    const isYtHost =
      host === 'youtu.be' || host.endsWith('.youtu.be') ||
      host === 'youtube.com' || host.endsWith('.youtube.com') ||
      host === 'youtube-nocookie.com' || host.endsWith('.youtube-nocookie.com');
    if (!isYtHost) return null;

    const vParam = parsed.searchParams.get('v');
    if (vParam) return vParam.trim();

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
      return segments[0] || null;
    }
    if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0].toLowerCase())) {
      return segments[1] || null;
    }
    return segments[0] || null;
  } catch {
    return null;
  }
}

/**
 * Probe a resolved media URL with `Range: bytes=0-1` before trusting it.
 * Rejects 403/404/5xx, HTML error pages, or zero-byte responses.
 *
 * @param {string} targetUrl
 * @param {object} [headers={}]
 * @param {number} [timeoutMs=6000]
 * @returns {Promise<{ ok: boolean, status: number, contentType: string, contentRange: string|null, contentLength: number }>}
 */
function probePlayableRangeUrl(targetUrl, headers = {}, timeoutMs = 6000, agents = null) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (resObj) => {
      if (settled) return;
      settled = true;
      resolve(resObj);
    };

    const doRequest = (currentUrl, redirects = 0) => {
      if (redirects > 5) {
        return done({ ok: false, status: 0, contentType: '', contentRange: null, contentLength: 0 });
      }
      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch {
        return done({ ok: false, status: 0, contentType: '', contentRange: null, contentLength: 0 });
      }

      const isHttp = parsed.protocol === 'http:';
      const client = isHttp ? http : https;
      const agent = isHttp ? agents?.httpAgent : agents?.httpsAgent;
      const reqOpts = {
        method: 'GET',
        headers: {
          ...headers,
          Range: 'bytes=0-1',
        },
      };
      if (agent) reqOpts.agent = agent;
      const req = client.request(parsed, reqOpts, (res) => {
        const status = Number(res.statusCode || 0);
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          try {
            const nextUrl = new URL(String(res.headers.location).trim(), parsed).toString();
            return doRequest(nextUrl, redirects + 1);
          } catch {
            return done({ ok: false, status, contentType: '', contentRange: null, contentLength: 0 });
          }
        }

        const ct = String(res.headers['content-type'] || '').toLowerCase();
        const contentRange = res.headers['content-range'] ? String(res.headers['content-range']) : null;
        const contentLength = parseInt(String(res.headers['content-length'] || '0'), 10) || 0;

        let totalFromRange = 0;
        if (contentRange) {
          const m = contentRange.match(/\/(\d+)$/);
          if (m) totalFromRange = parseInt(m[1], 10) || 0;
        }

        res.resume();

        const isValidStatus = status === 206 || status === 200;
        const isHtmlError = ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain');
        const saneLength = status === 206
          ? (totalFromRange > 0 || contentLength > 0 || contentRange !== null)
          : contentLength > 0;

        done({
          ok: isValidStatus && !isHtmlError && saneLength,
          status,
          contentType: ct,
          contentRange,
          contentLength: totalFromRange || contentLength,
        });
      });

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        done({ ok: false, status: 0, contentType: '', contentRange: null, contentLength: 0 });
      });
      req.on('error', () => {
        done({ ok: false, status: 0, contentType: '', contentRange: null, contentLength: 0 });
      });
      req.end();
    };

    doRequest(targetUrl);
  });
}

/**
 * Build a safe yt-dlp `-f` selector that never drops the requested video track
 * to audio-only (`.../ba/...`) when `m4a` audio is unavailable.
 *
 * @param {object} params
 * @param {string} [params.targetFormatId='']
 * @param {number} [params.targetHeight=1080]
 * @param {boolean} [params.isHighFps=false]
 * @param {string} [params.outputFormat='mp4']
 * @returns {string}
 */
function buildYtdlpFormatSelector({ targetFormatId = '', targetHeight = 1080, isHighFps = false, outputFormat = 'mp4' } = {}) {
  const preferM4a = String(outputFormat || 'mp4').toLowerCase() === 'mp4';
  if (
    targetFormatId &&
    targetFormatId !== 'youtube-dash-manifest' &&
    targetFormatId !== 'youtube-hls-manifest'
  ) {
    return preferM4a
      ? `(${targetFormatId})+ba[ext=m4a]/(${targetFormatId})+ba/(${targetFormatId})/best`
      : `(${targetFormatId})+ba/(${targetFormatId})/best`;
  }

  const fpsConstraint = isHighFps ? '[fps>30]' : '';
  const height = Number(targetHeight) || 1080;
  if (!preferM4a) {
    return [
      `bestvideo[height=${height}]${fpsConstraint}+ba`,
      `bestvideo[height=${height}]+ba`,
      `best[height<=${height}]`,
      'best',
    ].join('/');
  }
  return [
    `bestvideo[height=${height}]${fpsConstraint}+ba[ext=m4a]`,
    `bestvideo[height=${height}]${fpsConstraint}+ba`,
    `bestvideo[height=${height}]+ba[ext=m4a]`,
    `bestvideo[height=${height}]+ba`,
    `best[height<=${height}]`,
    'best',
  ].join('/');
}

const VALID_DL_OUTPUT_FORMATS = new Set(['mp4', 'mkv', 'original']);
const VALID_REC_OUTPUT_FORMATS = new Set(['mp4', 'mkv', 'webm']);
const AUDIO_EXT_BY_CODEC = {
  aac: 'aac',
  ac3: 'ac3',
  eac3: 'eac3',
  mp3: 'mp3',
  flac: 'flac',
  opus: 'opus',
  vorbis: 'ogg',
  m4a: 'm4a',
  wav: 'wav',
};
const DIRECT_VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'm4v', 'flv', 'wmv']);

/**
 * Normalize a requested output container format for downloads or live recordings.
 *
 * @param {string} [rawFormat='mp4']
 * @param {{ allowWebm?: boolean, allowOriginal?: boolean }} [options]
 * @returns {'mp4'|'mkv'|'webm'|'original'}
 */
function normalizeOutputFormat(rawFormat, options = {}) {
  const { allowWebm = false, allowOriginal = true } = options;
  const val = String(rawFormat || '').trim().toLowerCase();
  if (allowWebm && VALID_REC_OUTPUT_FORMATS.has(val)) return /** @type {'mp4'|'mkv'|'webm'} */ (val);
  if (allowOriginal && VALID_DL_OUTPUT_FORMATS.has(val)) return /** @type {'mp4'|'mkv'|'original'} */ (val);
  if (val === 'mkv') return 'mkv';
  if (val === 'webm' && allowWebm) return 'webm';
  return 'mp4';
}

/**
 * Unwrap local proxy URLs (`/proxy?url=...`) to inspect the true upstream media path.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
function unwrapDownloadProxyUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) return '';
  try {
    const parsed = new URL(input);
    if ((parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && parsed.pathname.startsWith('/proxy')) {
      const upstream = parsed.searchParams.get('url');
      if (upstream) return upstream;
    }
  } catch { }
  return input;
}

/**
 * Resolve the target file extension (without leading dot) for a download job.
 *
 * @param {object} [params]
 * @returns {string}
 */
function resolveTargetDownloadExtension({
  url = '',
  streamFormat = '',
  outputFormat = 'mp4',
  isMultiTrack = false,
  isAudioOnly = false,
  audioCodec = 'aac',
  isLive = false,
  recRemuxEnabled = true,
  recOutputFormat = 'mp4',
} = {}) {
  if (isAudioOnly) {
    const codec = String(audioCodec || 'aac').trim().toLowerCase();
    return AUDIO_EXT_BY_CODEC[codec] || (codec.replace(/[^a-z0-9]/g, '') || 'mp3');
  }
  if (isMultiTrack) {
    return 'mkv';
  }
  if (isLive) {
    const recFmt = normalizeOutputFormat(recOutputFormat, { allowWebm: true, allowOriginal: false });
    if (!recRemuxEnabled || recFmt === 'webm') return 'webm';
    return recFmt === 'mkv' ? 'mkv' : 'mp4';
  }

  const normalizedFmt = normalizeOutputFormat(outputFormat, { allowWebm: false, allowOriginal: true });
  if (normalizedFmt === 'mp4' || normalizedFmt === 'mkv') {
    return normalizedFmt;
  }

  // 'original': preserve source container extension (e.g. .ts for raw HLS, .webm for VP9, .mp4 otherwise)
  const upstreamUrl = unwrapDownloadProxyUrl(url);
  let pathname = '';
  try {
    pathname = new URL(upstreamUrl).pathname.toLowerCase();
  } catch {
    pathname = upstreamUrl.toLowerCase().split('?')[0].split('#')[0];
  }
  if (/\.m3u8(?:$|\/)/i.test(pathname) || String(streamFormat || '').toUpperCase() === 'HLS') {
    return 'ts';
  }
  const extMatch = pathname.match(/\.([a-z0-9]{2,5})$/);
  if (extMatch && DIRECT_VIDEO_EXTS.has(extMatch[1])) {
    return extMatch[1];
  }
  return 'mp4';
}

/**
 * Replace or append a file extension cleanly on a sanitized filename.
 *
 * @param {string} fileName
 * @param {string} targetExt
 * @returns {string}
 */
function applyExtensionToFileName(fileName, targetExt) {
  const cleanExt = String(targetExt || 'mp4').replace(/^\.+/, '').toLowerCase() || 'mp4';
  const raw = String(fileName || 'download').trim() || 'download';
  const currentExt = path.extname(raw);
  const hasKnownExt = currentExt && /^\.[a-zA-Z0-9]{1,8}$/.test(currentExt) && raw.length > currentExt.length;
  const stem = hasKnownExt ? raw.slice(0, -currentExt.length) : raw;
  return `${stem}.${cleanExt}`;
}

/**
 * Parse a human-readable speed string from yt-dlp (e.g. `10.50MiB/s`, `450KiB/s`) into bytes/sec.
 *
 * @param {string} speedStr
 * @returns {number}
 */
function parseYtdlpSpeedBps(speedStr) {
  const m = String(speedStr || '').trim().match(/(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)\s*\/\s*s/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 0) return 0;
  const unit = m[2].toLowerCase();
  const multipliers = {
    b: 1,
    kb: 1000,
    mb: 1000 * 1000,
    gb: 1000 * 1000 * 1000,
    tb: 1000 * 1000 * 1000 * 1000,
    kib: 1024,
    mib: 1024 * 1024,
    gib: 1024 * 1024 * 1024,
    tib: 1024 * 1024 * 1024 * 1024,
  };
  return val * (multipliers[unit] || 1);
}

/**
 * Create an EWMA throughput smoother matching DynamicDownloader's smoothing presets.
 *
 * @param {'smooth'|'balanced'|'responsive'|string} [mode='balanced']
 */
function createEwmaSpeedSmoother(mode = 'balanced') {
  const alphaMap = { smooth: 0.1, balanced: 0.3, responsive: 0.7 };
  const alpha = alphaMap[String(mode || 'balanced').toLowerCase()] || 0.3;
  let ewma = 0;
  let initialized = false;
  return {
    alpha,
    update(instantBps) {
      const val = Number(instantBps);
      if (!Number.isFinite(val) || val <= 0) return ewma;
      if (!initialized) {
        ewma = val;
        initialized = true;
      } else {
        ewma = alpha * val + (1 - alpha) * ewma;
      }
      return ewma;
    },
    get value() {
      return ewma;
    },
  };
}

/**
 * Build ffmpeg arguments to remux `inputPath` losslessly (or audio-transcode fallback) into `targetFormat` (`mp4` or `mkv`).
 *
 * @param {object} params
 * @param {string} params.inputPath
 * @param {string} params.outputPath
 * @param {'mp4'|'mkv'} params.targetFormat
 * @param {boolean} [params.needsAacAdtsBsf=false]
 * @param {boolean} [params.transcodeAudio=false]
 * @returns {string[]}
 */
function buildContainerRemuxArgs({ inputPath, outputPath, targetFormat, needsAacAdtsBsf = false, transcodeAudio = false }) {
  const fmt = String(targetFormat || 'mp4').toLowerCase() === 'mkv' ? 'mkv' : 'mp4';
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'warning',
    '-i', inputPath,
    '-map', '0:v?',
    '-map', '0:a?',
  ];
  if (fmt === 'mkv') {
    args.push('-map', '0:s?', '-c', 'copy');
  } else {
    args.push('-c:v', 'copy');
    if (transcodeAudio) {
      args.push('-c:a', 'aac', '-b:a', '192k');
    } else {
      args.push('-c:a', 'copy');
      if (needsAacAdtsBsf) {
        args.push('-bsf:a', 'aac_adtstoasc');
      }
    }
    args.push('-movflags', '+faststart');
  }
  args.push(outputPath);
  return args;
}

/**
 * Remux a staged media file into the requested container (`mp4` or `mkv`) via FFmpeg.
 * Fast stream-copy runs first; if MP4 rejects an incompatible audio/ADTS bitstream, retries cleanly
 * with AAC audio transcoding while preserving video stream copy.
 *
 * @param {object} params
 * @returns {Promise<{ ok: boolean, outputPath: string, mode: string }>}
 */
async function remuxMediaToContainer({
  inputPath,
  outputPath,
  targetFormat = 'mp4',
  ffmpegPath,
  ffprobePath = null,
  runFfprobeFn = null,
  onSpawn = null,
  timeoutMs = 300000,
}) {
  const fmt = normalizeOutputFormat(targetFormat, { allowWebm: false, allowOriginal: false });
  if (!inputPath || !fs.existsSync(inputPath)) {
    throw new Error(`Remux source missing: ${inputPath}`);
  }
  if (!ffmpegPath) {
    throw new Error('FFmpeg binary not configured for remux');
  }

  const inputExt = path.extname(inputPath).toLowerCase();
  let needsAacAdtsBsf = inputExt === '.ts' || inputExt === '.m2ts' || inputExt === '.aac';
  if (fmt === 'mp4' && typeof runFfprobeFn === 'function') {
    try {
      const probe = await runFfprobeFn(inputPath, { ffprobePath, timeout: 6000 });
      const streams = Array.isArray(probe?.streams) ? probe.streams : [];
      const aStreams = streams.filter((s) => s.codec_type === 'audio');
      const hasAac = aStreams.some((s) => String(s.codec_name || '').toLowerCase() === 'aac');
      if (hasAac && (inputExt === '.ts' || inputExt === '.m2ts' || inputExt === '.aac')) {
        needsAacAdtsBsf = true;
      } else if (aStreams.length === 0 || !hasAac) {
        needsAacAdtsBsf = false;
      }
    } catch { }
  } else if (fmt !== 'mp4') {
    needsAacAdtsBsf = false;
  }

  const tempOut = `${outputPath}.remux_tmp.${fmt}`;
  const runPass = (args) => new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    if (typeof onSpawn === 'function') onSpawn(proc);
    let stderr = '';
    proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      killProcessTreeAsync(proc).catch(() => { });
    }, timeoutMs);
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (typeof onSpawn === 'function') onSpawn(null, proc);
      if (code === 0 && fs.existsSync(tempOut) && fs.statSync(tempOut).size > 1024) {
        resolve();
      } else {
        deleteExactFiles(tempOut);
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-260)}`));
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      if (typeof onSpawn === 'function') onSpawn(null, proc);
      deleteExactFiles(tempOut);
      reject(err);
    });
  });

  let mode = 'copy';
  try {
    await runPass(buildContainerRemuxArgs({
      inputPath,
      outputPath: tempOut,
      targetFormat: fmt,
      needsAacAdtsBsf,
      transcodeAudio: false,
    }));
  } catch (copyErr) {
    if (fmt === 'mp4') {
      // Retry with AAC audio encode if stream-copy failed (e.g., MP2/Opus/incompatible ADTS in TS/FLV)
      mode = 'copy-video-aac-audio';
      await runPass(buildContainerRemuxArgs({
        inputPath,
        outputPath: tempOut,
        targetFormat: 'mp4',
        needsAacAdtsBsf: false,
        transcodeAudio: true,
      }));
    } else {
      throw copyErr;
    }
  }

  await atomicMoveWithRetry(tempOut, outputPath);
  return { ok: true, outputPath, mode };
}

module.exports = {
  truncateToUtf8Bytes,
  sanitizeDownloadFileName,
  isPathInsideRoot,
  sanitizeFilePath,
  resolveSafeOutputPath,
  escapeYtdlpOutputTemplate,
  getJobStagingDir,
  cleanupJobStagingDir,
  deleteExactFiles,
  atomicMoveWithRetry,
  findStagedOutputFile,
  formatByteSize,
  checkAvailableDiskSpace,
  estimateYtdlpJobBytes,
  killProcessTreeAsync,
  killProcessTreeSync,
  extractYoutubeVideoId,
  probePlayableRangeUrl,
  buildYtdlpFormatSelector,
  normalizeOutputFormat,
  unwrapDownloadProxyUrl,
  resolveTargetDownloadExtension,
  applyExtensionToFileName,
  parseYtdlpSpeedBps,
  createEwmaSpeedSmoother,
  buildContainerRemuxArgs,
  remuxMediaToContainer,
};
