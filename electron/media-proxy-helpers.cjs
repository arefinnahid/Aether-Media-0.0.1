'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ALLOWED_SUBTITLE_FORMATS = new Set(['srt', 'vtt', 'ass', 'ssa', 'lrc']);

/**
 * Validate and normalize an output subtitle format against a strict allowlist.
 * Throws when given path separators, traversal sequences, or unsupported formats.
 *
 * @param {string} rawFormat
 * @returns {string}
 */
function sanitizeSubtitleFormat(rawFormat) {
  const normalized = String(rawFormat || 'srt').trim().toLowerCase();
  if (!ALLOWED_SUBTITLE_FORMATS.has(normalized)) {
    throw new Error(`Unsupported subtitle format: ${normalized}`);
  }
  return normalized;
}

/**
 * Resolve a target file path strictly inside `baseDir`.
 * Uses trailing `path.sep` boundary enforcement to block directory traversal.
 *
 * @param {string} baseDir
 * @param {string} fileName
 * @returns {string}
 */
function resolveConfinedPath(baseDir, fileName) {
  const resolvedBase = path.resolve(String(baseDir || ''));
  const resolvedTarget = path.resolve(resolvedBase, String(fileName || ''));
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (!resolvedTarget.startsWith(prefix)) {
    throw new Error(`Path escapes base directory: ${fileName}`);
  }
  return resolvedTarget;
}

/**
 * Compute deterministic cache key & confined path for a remuxed subtitle file.
 *
 * @param {object} params
 * @param {string} params.sourceUrl
 * @param {number} params.subIndex
 * @param {number} params.ss
 * @param {string} params.outFormat
 * @param {string} [params.tempRoot]
 * @returns {{ subCacheKey: string, subTempBase: string, cachedSubFile: string, outFormat: string }}
 */
function getConfinedSubtitleCacheTarget({ sourceUrl, subIndex, ss, outFormat, tempRoot }) {
  const safeFormat = sanitizeSubtitleFormat(outFormat);
  const subCacheKey = crypto
    .createHash('md5')
    .update(`${sourceUrl}:${subIndex}:${ss}:${safeFormat}`)
    .digest('hex');
  const rootDir = tempRoot || os.tmpdir();
  const subTempBase = path.join(rootDir, 'aether-demux', 'remux-subs');
  const cachedSubFile = resolveConfinedPath(subTempBase, `sub_${subCacheKey}.${safeFormat}`);
  return {
    subCacheKey,
    subTempBase,
    cachedSubFile,
    outFormat: safeFormat,
  };
}

/**
 * Pipe a file read stream safely into an HTTP response with error handling and
 * disconnect cleanup so unreadable/deleted files never trigger unhandled errors.
 *
 * @param {object} params
 * @param {string} params.filePath
 * @param {number} params.statusCode
 * @param {Record<string, string|number>} params.headers
 * @param {import('http').ServerResponse} params.res
 * @param {{ start?: number, end?: number }} [params.readOptions]
 * @param {typeof fs} [params.fsModule]
 * @returns {import('fs').ReadStream}
 */
function streamFileToResponse({
  filePath,
  statusCode,
  headers,
  res,
  readOptions,
  fsModule = fs,
}) {
  const stream = fsModule.createReadStream(filePath, readOptions);
  let settled = false;

  const cleanup = () => {
    if (!stream.destroyed) {
      try { stream.destroy(); } catch { }
    }
  };

  stream.once('open', () => {
    if (settled || res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    if (!res.headersSent) {
      res.writeHead(statusCode, headers);
    }
    stream.pipe(res);
  });

  stream.on('error', (err) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (res.writableEnded || res.destroyed) return;
    if (!res.headersSent) {
      const code = err && err.code === 'ENOENT' ? 404 : 500;
      res.writeHead(code, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(code === 404 ? 'File not found' : 'Failed to read media file');
    } else {
      try { res.destroy(err); } catch { }
    }
  });

  res.once('close', () => {
    if (settled) return;
    settled = true;
    cleanup();
  });

  return stream;
}

/**
 * Stream FFmpeg stdout into both HTTP response and temporary cache file while
 * guarding against late writes after disconnect or response finalization.
 *
 * @param {object} params
 * @param {import('child_process').ChildProcess} params.subChild
 * @param {import('http').IncomingMessage} params.req
 * @param {import('http').ServerResponse} params.res
 * @param {string} params.tmpSubFile
 * @param {string} params.cachedSubFile
 * @param {typeof fs} [params.fsModule]
 */
function handleSubtitleRemuxProcess({
  subChild,
  req,
  res,
  tmpSubFile,
  cachedSubFile,
  fsModule = fs,
}) {
  const fileStream = fsModule.createWriteStream(tmpSubFile);
  let writeError = false;
  let responseClosed = false;
  let processExited = false;

  fileStream.on('error', () => {
    writeError = true;
  });

  const endFileStreamAndFinalize = (code) => {
    const cleanupTmp = () => {
      try {
        if (fsModule.existsSync(tmpSubFile)) fsModule.unlinkSync(tmpSubFile);
      } catch { }
    };

    try {
      fileStream.end(() => {
        if (!responseClosed && code === 0 && !writeError && fsModule.existsSync(tmpSubFile) && fsModule.statSync(tmpSubFile).size > 0) {
          try { fsModule.renameSync(tmpSubFile, cachedSubFile); } catch { cleanupTmp(); }
        } else {
          cleanupTmp();
        }
      });
    } catch {
      cleanupTmp();
    }
  };

  subChild.stdout.on('data', (chunk) => {
    if (!responseClosed && !res.writableEnded && !res.destroyed) {
      try {
        res.write(chunk);
      } catch {
        responseClosed = true;
      }
    }
    if (!writeError && !responseClosed && !fileStream.writableEnded) {
      try { fileStream.write(chunk); } catch { writeError = true; }
    }
  });

  subChild.stderr.on('data', (d) => {
    const msg = d.toString().trim();
    if (msg) console.error(`[PROXY-REMUX-SUB] stderr: ${msg}`);
  });

  subChild.on('error', (err) => {
    if (processExited) return;
    processExited = true;
    writeError = true;
    endFileStreamAndFinalize(1);
    if (!responseClosed && !res.writableEnded && !res.destroyed) {
      responseClosed = true;
      res.end();
    }
    console.error(`[PROXY-REMUX-SUB] spawn error: ${err?.message || err}`);
  });

  subChild.on('close', (code) => {
    if (processExited) return;
    processExited = true;
    if (code !== 0) console.error(`[PROXY-REMUX-SUB] ffmpeg exited with code ${code}`);
    endFileStreamAndFinalize(code);
    if (!responseClosed && !res.writableEnded && !res.destroyed) {
      responseClosed = true;
      res.end();
    }
  });

  req.on('close', () => {
    if (processExited) return;
    responseClosed = true;
    writeError = true;
    try { subChild.kill('SIGKILL'); } catch { }
    endFileStreamAndFinalize(1);
  });
}

const ALLOWED_STATIC_ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.wasm', '.woff2', '.woff', '.ttf', '.otf', '.ttc', '.otc',
]);

/**
 * Resolve a static bundled app asset under `routePrefix` (e.g. '/ass/' or '/fonts/')
 * across prioritized candidate base directories, enforcing path confinement and
 * extension allowlisting.
 *
 * @param {object} params
 * @param {string} params.reqPathname
 * @param {string} params.routePrefix
 * @param {string[]} params.candidateDirs
 * @param {Set<string>} [params.allowedExts]
 * @param {typeof fs} [params.fsModule]
 * @returns {string | null}
 */
function resolveStaticBundledAsset({
  reqPathname,
  routePrefix,
  candidateDirs,
  allowedExts = ALLOWED_STATIC_ASSET_EXTENSIONS,
  fsModule = fs,
}) {
  const pathname = String(reqPathname || '');
  const prefix = String(routePrefix || '');
  if (!pathname.startsWith(prefix)) return null;

  let relPath = pathname.slice(prefix.length);
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    return null;
  }

  if (
    !relPath ||
    relPath.includes('\0') ||
    relPath.startsWith('/') ||
    relPath.startsWith('\\') ||
    relPath.includes('\\') ||
    relPath.split('/').some((seg) => seg === '..' || seg === '.')
  ) {
    return null;
  }

  const ext = path.extname(relPath).toLowerCase();
  if (!allowedExts.has(ext)) {
    return null;
  }

  for (const baseDir of candidateDirs || []) {
    if (!baseDir) continue;
    try {
      const targetPath = resolveConfinedPath(baseDir, relPath);
      if (fsModule.existsSync(targetPath) && fsModule.statSync(targetPath).isFile()) {
        return targetPath;
      }
    } catch {
      // Escaped base directory or invalid path -> try next or fail closed
    }
  }

  return null;
}

module.exports = {
  ALLOWED_SUBTITLE_FORMATS,
  ALLOWED_STATIC_ASSET_EXTENSIONS,
  sanitizeSubtitleFormat,
  resolveConfinedPath,
  resolveStaticBundledAsset,
  getConfinedSubtitleCacheTarget,
  streamFileToResponse,
  handleSubtitleRemuxProcess,
};
