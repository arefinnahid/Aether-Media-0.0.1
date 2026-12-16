'use strict';

/**
 * multi-track-downloader.cjs
 * ──────────────────────────
 * Decoupled multi-audio YouTube download & clean MKV muxing pipeline:
 *   1. Persists an immutable job manifest inside `<saveDir>/.aether-dl-<jobId>/`.
 *   2. Verifies total estimated disk space (2.05x headroom) before fetching.
 *   3. Refreshes expired / MISSING_POT track URLs and probes with `Range: bytes=0-1`.
 *   4. Downloads video and each selected audio track separately with bounded concurrency
 *      and fixed ASCII filenames inside staging, reporting weighted aggregate progress.
 *   5. Applies explicit partial-failure policy (`pause_ask` or `skip_failed_dubs`).
 *   6. Probes every track with `ffprobe` (codec, start_time, duration; never `-shortest`).
 *   7. Runs one `ffmpeg -c copy` MKV mux writing normalized ISO 639-2 language, readable
 *      track title, optional BCP-47 tag, and strictly one default audio disposition.
 *   8. Post-mux `ffprobe` validates stream counts before atomic move commit.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  escapeYtdlpOutputTemplate,
  deleteExactFiles,
  atomicMoveWithRetry,
  checkAvailableDiskSpace,
  killProcessTreeAsync,
  probePlayableRangeUrl,
  formatByteSize,
  createEwmaSpeedSmoother,
} = require('./download-safety-helpers.cjs');
const {
  buildMkvAudioMetadata,
  buildFfmpegAudioStreamArgs,
} = require('./media-metadata.cjs');
const { buildFastYtdlpDownloadFlags } = require('./download/ytdlp-speed-config.cjs');

const MANIFEST_NAME = 'manifest.json';
const INFO_JSON_NAME = 'info.json';
const PARTIAL_MKV_NAME = 'output.partial.mkv';
const DEFAULT_MAX_CONCURRENT_TRACKS = 3;
const URL_REFRESH_COOLDOWN_MS = 4 * 60 * 1000;

function parseSizeToBytes(rawStr) {
  const m = String(rawStr || '').trim().match(/(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)/i);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  const multipliers = {
    b: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  };
  return Math.round(val * (multipliers[unit] || 1));
}

function parseTagDurationSeconds(tagVal) {
  const m = String(tagVal || '').trim().match(/^(\d+):(\d{2}):(\d+(?:\.\d+)?)$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseStreamDurationSeconds(stream, format) {
  const direct = Number(stream?.duration);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const tagDur = parseTagDurationSeconds(stream?.tags?.DURATION || stream?.tags?.duration);
  if (Number.isFinite(tagDur) && tagDur > 0) return tagDur;
  const fmtDur = Number(format?.duration);
  if (Number.isFinite(fmtDur) && fmtDur > 0) return fmtDur;
  return 0;
}

function estimateFormatBytes(format, durationSec = 0) {
  if (!format) return 0;
  const direct = Number(format.filesize || format.filesize_approx || 0);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const kbps = Number(format.tbr || format.vbr || format.abr || 0);
  if (kbps > 0 && durationSec > 0) {
    return Math.round((kbps * 1000 * durationSec) / 8);
  }
  return 0;
}

function selectVideoFormatFromRawData(rawData, targetFormatId, targetHeight = 1080, isHighFps = false) {
  const formats = Array.isArray(rawData?.formats) ? rawData.formats : [];
  if (targetFormatId && targetFormatId !== 'youtube-dash-manifest' && targetFormatId !== 'youtube-hls-manifest') {
    const exact = formats.find(
      (f) => f && String(f.format_id) === String(targetFormatId) && f.vcodec && f.vcodec !== 'none'
    );
    if (exact) return exact;
  }

  const videoOnly = formats.filter(
    (f) => f && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none')
  );
  const pool = videoOnly.length > 0
    ? videoOnly
    : formats.filter((f) => f && f.vcodec && f.vcodec !== 'none');
  if (pool.length === 0) return null;

  const exactHeight = pool.filter((f) => Number(f.height || 0) === Number(targetHeight));
  const candidates = exactHeight.length > 0 ? exactHeight : pool;

  return [...candidates].sort((a, b) => {
    if (isHighFps) {
      const aHi = Number(a.fps || 0) >= 48 ? 1 : 0;
      const bHi = Number(b.fps || 0) >= 48 ? 1 : 0;
      if (bHi !== aHi) return bHi - aHi;
    }
    const aAvc = /avc1|h264/i.test(String(a.vcodec || '')) ? 1 : 0;
    const bAvc = /avc1|h264/i.test(String(b.vcodec || '')) ? 1 : 0;
    if (bAvc !== aAvc) return bAvc - aAvc;
    const hDiff = Math.abs(Number(a.height || 0) - Number(targetHeight)) - Math.abs(Number(b.height || 0) - Number(targetHeight));
    if (hDiff !== 0) return hDiff;
    return Number(b.tbr || 0) - Number(a.tbr || 0);
  })[0];
}

function findStagedTrackFile(stagingDir, stem) {
  if (!stagingDir || !fs.existsSync(stagingDir)) return null;
  const entries = fs.readdirSync(stagingDir, { withFileTypes: true });
  const matches = entries
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((name) => {
      if (!name.startsWith(`${stem}.`)) return false;
      const lower = name.toLowerCase();
      return !lower.endsWith('.part') && !lower.endsWith('.ytdl') && !lower.endsWith('.tmp') && !lower.endsWith('.json');
    })
    .map((name) => {
      const fullPath = path.join(stagingDir, name);
      const st = fs.statSync(fullPath);
      return { fullPath, size: st.size, mtimeMs: st.mtimeMs };
    })
    .filter((item) => item.size > 0);
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0].fullPath;
}

function readManifest(manifestPath) {
  try {
    if (!fs.existsSync(manifestPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function probeLocalMedia(filePath, ffprobePath, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const proc = spawn(
      ffprobePath,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let out = '';
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      done(null);
    }, timeoutMs);
    proc.stdout.on('data', (chunk) => { out += chunk.toString(); });
    proc.on('close', (code) => {
      if (code !== 0) return done(null);
      try { done(JSON.parse(out)); } catch { done(null); }
    });
    proc.on('error', () => done(null));
  });
}

function writeManifest(manifestPath, manifest) {
  const dir = path.dirname(manifestPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${manifestPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath);
  fs.renameSync(tmpPath, manifestPath);
}

/**
 * Execute a multi-audio YouTube download and clean MKV mux inside `stagingDir`.
 */
async function executeMultiTrackMkvDownload(params) {
  const {
    downloadId,
    pageUrl,
    saveDir,
    finalMkvPath,
    stagingDir,
    qualityLabel,
    sessionSnapshot,
    selectedTracks,
    failurePolicy = 'pause_ask',
    allowPartial = false,
    diskSpaceCheck = true,
    maxRetries = 10,
    threads = 4,
    adaptiveThreads = true,
    speedSmoothing = 'balanced',
    proxyUrl = '',
    proxyAgents = null,
    desktopUserAgent,
    entry,
    getActiveYtDlpPath,
    ytDlpManager,
    getFfmpegPath,
    getFfprobePath,
    runFfprobe,
    resolveMissingPotAudioUrl,
    onProgress,
  } = params;

  if (!fs.existsSync(stagingDir)) {
    fs.mkdirSync(stagingDir, { recursive: true });
  }
  const manifestPath = path.join(stagingDir, MANIFEST_NAME);
  const infoPath = path.join(stagingDir, INFO_JSON_NAME);
  const ffprobePath = getFfprobePath();
  const ffmpegPath = getFfmpegPath();

  const clonedRawData = sessionSnapshot?.rawData
    ? JSON.parse(JSON.stringify(sessionSnapshot.rawData))
    : null;
  if (!clonedRawData || !Array.isArray(clonedRawData.formats)) {
    throw new Error('Missing YouTube format metadata for multi-track download');
  }

  const requestedQuality = (sessionSnapshot.qualities || []).find((q) => q.label === qualityLabel);
  const heightMatch = String(qualityLabel || '').match(/(\d+)p/);
  const targetHeight = heightMatch ? parseInt(heightMatch[1], 10) : (requestedQuality?.height || 1080);
  const isHighFps = /60fps|50fps/i.test(String(qualityLabel || ''));

  const videoFormat = selectVideoFormatFromRawData(
    clonedRawData,
    requestedQuality?.formatId || '',
    targetHeight,
    isHighFps
  );
  if (!videoFormat || !videoFormat.format_id) {
    throw new Error(`No matching video format found for quality ${qualityLabel || 'requested'}`);
  }

  // Order tracks with original first so stream 0 matches player defaults consistently
  const orderedTracks = [...selectedTracks].sort((a, b) => {
    if (a.isOriginal && !b.isOriginal) return -1;
    if (!a.isOriginal && b.isOriginal) return 1;
    return Number(a.index || 0) - Number(b.index || 0);
  });

  // Load existing manifest if resuming or finalizing partial download
  let manifest = readManifest(manifestPath);
  const sameJobManifest = Boolean(
    manifest &&
    manifest.videoId === (sessionSnapshot.videoId || clonedRawData.id || null) &&
    manifest.video?.formatId === String(videoFormat.format_id) &&
    Array.isArray(manifest.tracks) &&
    manifest.tracks.length === orderedTracks.length
  );

  if (!sameJobManifest) {
    manifest = {
      version: 1,
      downloadId,
      videoId: sessionSnapshot.videoId || clonedRawData.id || null,
      pageUrl,
      qualityLabel,
      finalMkvPath,
      video: {
        id: 'video',
        stem: 'video',
        formatId: String(videoFormat.format_id),
        status: 'pending',
        stagedFile: null,
        estimatedBytes: estimateFormatBytes(videoFormat, Number(sessionSnapshot.duration || clonedRawData.duration || 0)),
        downloadedBytes: 0,
        totalBytes: estimateFormatBytes(videoFormat, Number(sessionSnapshot.duration || clonedRawData.duration || 0)),
      },
      tracks: orderedTracks.map((t, i) => {
        const fmt = clonedRawData.formats.find((f) => String(f?.format_id) === String(t.formatId));
        const est = estimateFormatBytes(fmt, Number(sessionSnapshot.duration || clonedRawData.duration || 0));
        return {
          id: t.id,
          index: i,
          stem: `audio_${i}`,
          language: t.language || fmt?.language || 'und',
          role: t.role || 'standard',
          isOriginal: Boolean(t.isOriginal),
          isMissingPot: Boolean(t.isMissingPot),
          label: t.label || t.title || `Track ${i + 1}`,
          title: t.title || t.label || `Track ${i + 1}`,
          formatId: String(t.formatId || fmt?.format_id || ''),
          altFormatIds: Array.isArray(t.altFormatIds) && t.altFormatIds.length > 0
            ? t.altFormatIds
            : [String(t.formatId || '')].filter(Boolean),
          status: 'pending',
          stagedFile: null,
          error: null,
          estimatedBytes: est,
          downloadedBytes: 0,
          totalBytes: est,
        };
      }),
      lastRefreshedAt: Date.now(),
    };
    writeManifest(manifestPath, manifest);
  } else {
    // Re-validate previously finished staged files still exist on disk
    if (manifest.video.status === 'complete' && (!manifest.video.stagedFile || !fs.existsSync(manifest.video.stagedFile))) {
      manifest.video.status = 'pending';
      manifest.video.stagedFile = null;
      manifest.video.downloadedBytes = 0;
    }
    for (const t of manifest.tracks) {
      if (t.status === 'complete' && (!t.stagedFile || !fs.existsSync(t.stagedFile))) {
        t.status = 'pending';
        t.stagedFile = null;
        t.downloadedBytes = 0;
      }
      // On explicit retry or resume, reset failed tracks back to pending unless finishing partial
      if (!allowPartial && t.status === 'failed') {
        t.status = 'pending';
        t.error = null;
      }
    }
    writeManifest(manifestPath, manifest);
  }

  // Verify disk space across video + all pending audio tracks (2.05x headroom for mux)
  if (diskSpaceCheck) {
    const remainingBytes =
      (manifest.video.status === 'complete' ? 0 : (manifest.video.estimatedBytes || 0)) +
      manifest.tracks
        .filter((t) => t.status !== 'complete')
        .reduce((acc, t) => acc + (t.estimatedBytes || 0), 0);

    // Also include space for mux output if tracks already exist
    const existingBytes =
      (manifest.video.status === 'complete' && manifest.video.stagedFile && fs.existsSync(manifest.video.stagedFile)
        ? fs.statSync(manifest.video.stagedFile).size
        : 0) +
      manifest.tracks.reduce((acc, t) => {
        if (t.status === 'complete' && t.stagedFile && fs.existsSync(t.stagedFile)) {
          return acc + fs.statSync(t.stagedFile).size;
        }
        return acc;
      }, 0);

    const requiredForRemainingAndMux = remainingBytes * 2.05 + existingBytes * 1.1;
    if (requiredForRemainingAndMux > 0) {
      const space = checkAvailableDiskSpace(saveDir, requiredForRemainingAndMux, 1.0);
      if (!space.ok && space.errorMessage) {
        throw new Error(space.errorMessage);
      }
    }
  }

  // Track aggregate progress across video + N audio streams
  const activeSpeeds = new Map();
  const ewmaSpeed = createEwmaSpeedSmoother(speedSmoothing);
  let lastPct = -1;
  const emitAggregateProgress = (force = false) => {
    if (entry.abortController.aborted) return;
    const items = [manifest.video, ...manifest.tracks.filter((t) => !(allowPartial && t.status === 'failed'))];
    let totalBytes = 0;
    let downloadedBytes = 0;
    let completedCount = 0;
    for (const item of items) {
      const itemTotal = Number(item.totalBytes || item.estimatedBytes || 0);
      const itemDone = item.status === 'complete'
        ? Math.max(Number(item.downloadedBytes || 0), itemTotal)
        : Number(item.downloadedBytes || 0);
      totalBytes += itemTotal;
      downloadedBytes += itemDone;
      if (item.status === 'complete') completedCount += 1;
    }

    let rawPct = totalBytes > 0
      ? (downloadedBytes / totalBytes) * 96
      : (completedCount / Math.max(1, items.length)) * 96;
    const pct = Math.min(96, Math.max(0, Math.round(rawPct)));
    if (!force && pct <= lastPct) return;
    lastPct = pct;

    const totalSpeed = Array.from(activeSpeeds.values()).reduce((a, b) => a + b, 0);
    const smoothedSpeed = totalSpeed > 0 ? ewmaSpeed.update(totalSpeed) : 0;
    onProgress?.({
      downloadId,
      percent: pct,
      speed: smoothedSpeed > 0 ? `${formatByteSize(smoothedSpeed)}/s (${completedCount}/${items.length})` : `Tracks ${completedCount}/${items.length}`,
      downloaded: formatByteSize(downloadedBytes),
      total: totalBytes > 0 ? formatByteSize(totalBytes) : '?',
      eta: '',
      isMerging: false,
    });
  };

  let infoRefreshPromise = null;
  const writeCurrentInfoJson = () => {
    fs.writeFileSync(infoPath, JSON.stringify(clonedRawData), 'utf8');
  };
  writeCurrentInfoJson();

  const refreshRawInfoUrlsIfStale = async (force = false) => {
    if (!force && (Date.now() - (manifest.lastRefreshedAt || 0)) < URL_REFRESH_COOLDOWN_MS) {
      return;
    }
    if (infoRefreshPromise) return infoRefreshPromise;

    infoRefreshPromise = (async () => {
      try {
        const ytdlpBin = await getActiveYtDlpPath();
        ytDlpManager.acquireYtDlpUse();
        let stdout = '';
        await new Promise((resolve, reject) => {
          const trimmedProxyUrl = String(proxyUrl || '').trim();
          const normalizedProxyUrl = trimmedProxyUrl
            ? (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmedProxyUrl) ? trimmedProxyUrl : `http://${trimmedProxyUrl}`)
            : '';
          const proc = spawn(ytdlpBin, [
            '--dump-single-json',
            '--no-playlist',
            '--no-check-certificate',
            '--js-runtimes', `node:${process.execPath}`,
            '--user-agent', desktopUserAgent,
            '--socket-timeout', '20',
            ...(normalizedProxyUrl ? ['--proxy', normalizedProxyUrl] : []),
            pageUrl,
          ], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            detached: process.platform !== 'win32',
            windowsHide: true,
          });
          entry.childProcesses.add(proc);
          proc.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
          proc.on('close', (code) => {
            entry.childProcesses.delete(proc);
            ytDlpManager.releaseYtDlpUse();
            if (code === 0) resolve();
            else reject(new Error(`URL refresh exited with code ${code}`));
          });
          proc.on('error', (err) => {
            entry.childProcesses.delete(proc);
            ytDlpManager.releaseYtDlpUse();
            reject(err);
          });
        });

        const fresh = JSON.parse(stdout);
        if (fresh && Array.isArray(fresh.formats)) {
          clonedRawData.formats = fresh.formats;
          manifest.lastRefreshedAt = Date.now();
          writeCurrentInfoJson();
          writeManifest(manifestPath, manifest);
        }
      } catch (err) {
        console.warn(`[MULTI-DL] Fresh URL refresh failed (${downloadId}):`, err.message);
      } finally {
        infoRefreshPromise = null;
      }
    })();

    return infoRefreshPromise;
  };

  const ensureValidTrackUrl = async (formatId, trackMeta = null) => {
    const fmt = clonedRawData.formats.find((f) => String(f?.format_id) === String(formatId));
    const currentUrl = String(fmt?.url || '');
    const needsPot = trackMeta?.isMissingPot || currentUrl.includes('MISSING_POT');

    if (currentUrl && !needsPot) {
      const probe = await probePlayableRangeUrl(currentUrl, {
        'User-Agent': desktopUserAgent,
        Referer: 'https://www.youtube.com/',
      }, 5000, proxyAgents);
      if (probe.ok) return true;
    }

    if (needsPot && trackMeta && typeof resolveMissingPotAudioUrl === 'function') {
      try {
        const resolved = await resolveMissingPotAudioUrl(trackMeta.id, {
          pageUrl,
          videoId: manifest.videoId,
          rawData: clonedRawData,
          audioTracks: orderedTracks,
        });
        if (resolved?.url && fmt) {
          fmt.url = resolved.url;
          trackMeta.isMissingPot = false;
          writeCurrentInfoJson();
          return true;
        }
      } catch {
        // Fall through to full metadata refresh
      }
    }

    await refreshRawInfoUrlsIfStale(true);
    const refreshedFmt = clonedRawData.formats.find((f) => String(f?.format_id) === String(formatId));
    if (refreshedFmt?.url) {
      const probe2 = await probePlayableRangeUrl(refreshedFmt.url, {
        'User-Agent': desktopUserAgent,
        Referer: 'https://www.youtube.com/',
      }, 5000, proxyAgents);
      return probe2.ok;
    }
    return false;
  };

  const downloadSingleStream = async (item, formatId) => {
    const ytdlpBin = await getActiveYtDlpPath();
    const outTpl = `${escapeYtdlpOutputTemplate(path.join(stagingDir, item.stem))}.%(ext)s`;
    const jsRuntime = typeof ytDlpManager.resolveJsRuntimeArg === 'function'
      ? ytDlpManager.resolveJsRuntimeArg()
      : `node:${process.execPath}`;
    const safeRetries = Math.max(1, Math.min(50, Number(maxRetries) || 10));
    const fastYtdlpFlags = buildFastYtdlpDownloadFlags({
      requestedThreads: threads || 12,
      adaptiveThreads: adaptiveThreads !== false,
      maxRetries: safeRetries,
      isLive: false,
      isManifest: false,
      configuredProxy: proxyUrl,
    });
    const args = [
      '--ignore-config',
      '--newline',
      '--progress',
      '--no-playlist',
      '--continue',
      '--js-runtimes', jsRuntime,
      '--user-agent', desktopUserAgent,
      ...fastYtdlpFlags,
      '--load-info-json', infoPath,
      '-f', String(formatId),
      '-o', outTpl,
      pageUrl,
    ];

    ytDlpManager.acquireYtDlpUse();
    try {
      const exitResult = await new Promise((resolve) => {
        const proc = spawn(ytdlpBin, args, {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
        entry.childProcesses.add(proc);

        let remainder = '';
        let lastErr = '';
        const parseLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          if (trimmed.includes('ERROR:')) lastErr = trimmed;
          const m = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+(?:~)?([^\s]+)\s+at\s+([^\s]+)/);
          if (m) {
            const pct = parseFloat(m[1]);
            const totalB = parseSizeToBytes(m[2]);
            const speedB = parseSizeToBytes(m[3].replace(/\/s$/i, ''));
            if (totalB > 0) {
              item.totalBytes = totalB;
              item.downloadedBytes = Math.round((totalB * pct) / 100);
            }
            activeSpeeds.set(item.stem, speedB);
            emitAggregateProgress(false);
          }
        };
        const onData = (chunk) => {
          const combined = remainder + chunk.toString();
          const lines = combined.split(/\r?\n|\r/);
          remainder = lines.pop() || '';
          for (const l of lines) parseLine(l);
        };
        proc.stdout.on('data', onData);
        proc.stderr.on('data', onData);
        proc.on('close', (code) => {
          if (remainder) parseLine(remainder);
          activeSpeeds.delete(item.stem);
          entry.childProcesses.delete(proc);
          resolve({ code, stderr: lastErr });
        });
        proc.on('error', (err) => {
          activeSpeeds.delete(item.stem);
          entry.childProcesses.delete(proc);
          resolve({ code: -1, stderr: err.message });
        });
      });

      if (entry.abortController.aborted) {
        return { aborted: true };
      }

      if (exitResult.code === 0) {
        const stagedFile = findStagedTrackFile(stagingDir, item.stem);
        if (stagedFile && fs.existsSync(stagedFile)) {
          const sz = fs.statSync(stagedFile).size;
          item.stagedFile = stagedFile;
          item.status = 'complete';
          item.totalBytes = sz;
          item.downloadedBytes = sz;
          item.error = null;
          writeManifest(manifestPath, manifest);
          emitAggregateProgress(true);
          return { ok: true, stagedFile };
        }
      }

      return { ok: false, error: exitResult.stderr || `yt-dlp exit code ${exitResult.code}` };
    } finally {
      ytDlpManager.releaseYtDlpUse();
    }
  };

  const fetchItemWithRetries = async (item, isVideo = false) => {
    if (item.status === 'complete' && item.stagedFile && fs.existsSync(item.stagedFile)) {
      emitAggregateProgress(true);
      return true;
    }

    const formatIdsToTry = isVideo
      ? [item.formatId]
      : Array.from(new Set([item.formatId, ...(item.altFormatIds || [])].filter(Boolean)));

    let lastError = 'Unknown stream fetch error';
    for (let attempt = 0; attempt < 2; attempt++) {
      if (entry.abortController.aborted) return false;
      for (const fmtId of formatIdsToTry) {
        if (entry.abortController.aborted) return false;
        await ensureValidTrackUrl(fmtId, isVideo ? null : item);
        const res = await downloadSingleStream(item, fmtId);
        if (res.aborted) return false;
        if (res.ok) return true;
        lastError = res.error || lastError;
      }
      // On failure, force one metadata URL refresh and retry
      await refreshRawInfoUrlsIfStale(true);
    }

    item.status = 'failed';
    item.error = lastError;
    writeManifest(manifestPath, manifest);
    return false;
  };

  // Phase 1: Download video + selected audio tracks (skipped cleanly on finalize-partial)
  if (!allowPartial) {
    const queue = [
      { item: manifest.video, isVideo: true },
      ...manifest.tracks.map((item) => ({ item, isVideo: false })),
    ].filter((task) => task.item.status !== 'complete');

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length && !entry.abortController.aborted) {
        const next = queue[cursor++];
        if (!next) break;
        await fetchItemWithRetries(next.item, next.isVideo);
      }
    };

    const safeThreadBudget = Math.max(1, Math.min(32, Number(threads) || 12));
    const maxParallelTracks = safeThreadBudget <= 3
      ? safeThreadBudget
      : Math.min(4, Math.max(DEFAULT_MAX_CONCURRENT_TRACKS, Math.floor(safeThreadBudget / 4)));
    const workers = Array.from(
      { length: Math.min(maxParallelTracks, Math.max(1, queue.length)) },
      () => worker()
    );
    await Promise.all(workers);
  }

  if (entry.abortController.aborted) {
    return { aborted: true };
  }

  if (manifest.video.status !== 'complete' || !manifest.video.stagedFile || !fs.existsSync(manifest.video.stagedFile)) {
    throw new Error(manifest.video.error || 'Failed to download primary video stream');
  }

  const succeededTracks = manifest.tracks.filter(
    (t) => t.status === 'complete' && t.stagedFile && fs.existsSync(t.stagedFile)
  );
  const failedTracks = manifest.tracks.filter((t) => t.status !== 'complete');

  if (succeededTracks.length === 0) {
    throw new Error('All audio tracks failed to download');
  }

  if (failedTracks.length > 0 && !allowPartial && failurePolicy === 'pause_ask') {
    writeManifest(manifestPath, manifest);
    return {
      partialPaused: true,
      stagingDir,
      filePath: finalMkvPath,
      completedTracks: succeededTracks.map((t) => ({ id: t.id, label: t.label })),
      failedTracks: failedTracks.map((t) => ({ id: t.id, label: t.label, error: t.error || 'Failed' })),
    };
  }

  // Phase 2: Probe video + all succeeded audio tracks with ffprobe
  onProgress?.({
    downloadId,
    percent: 97,
    speed: 'Probing streams',
    downloaded: formatByteSize(fs.statSync(manifest.video.stagedFile).size),
    total: '',
    isMerging: true,
  });

  const videoProbe = await probeLocalMedia(manifest.video.stagedFile, ffprobePath, 10000);
  const videoStream = (videoProbe?.streams || []).find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new Error('Downloaded video file contains no valid video stream');
  }
  const videoStart = Number(videoStream.start_time ?? videoProbe?.format?.start_time ?? 0) || 0;
  const videoDuration = parseStreamDurationSeconds(videoStream, videoProbe?.format);

  const muxInputs = [];
  for (const track of succeededTracks) {
    const aProbe = await probeLocalMedia(track.stagedFile, ffprobePath, 10000);
    const aStream = (aProbe?.streams || []).find((s) => s.codec_type === 'audio');
    if (!aStream) {
      console.warn(`[MULTI-DL] Skipping corrupt audio file ${track.stagedFile} (no audio stream)`);
      continue;
    }
    const audioStart = Number(aStream.start_time ?? aProbe?.format?.start_time ?? 0) || 0;
    const audioDuration = parseStreamDurationSeconds(aStream, aProbe?.format);
    const startDelta = videoStart - audioStart;
    const offsetSec = (Math.abs(startDelta) > 0.05 && Math.abs(startDelta) < 10) ? startDelta : 0;

    if (videoDuration > 0 && audioDuration > 0 && Math.abs(videoDuration - audioDuration) > 2.5) {
      console.warn(
        `[MULTI-DL] Duration delta on ${track.label}: video=${videoDuration.toFixed(2)}s vs audio=${audioDuration.toFixed(2)}s (not truncating)`
      );
    }

    muxInputs.push({ track, offsetSec });
  }

  if (muxInputs.length === 0) {
    throw new Error('No valid audio streams survived pre-mux ffprobe verification');
  }

  // Guarantee exactly one default audio track: prefer original if present, else first succeeded track
  const defaultTrack = muxInputs.find((m) => m.track.isOriginal)?.track || muxInputs[0].track;

  // Phase 3: Single deterministic `ffmpeg -c copy` MKV mux (no -shortest!)
  onProgress?.({
    downloadId,
    percent: 98,
    speed: `Muxing ${muxInputs.length} tracks`,
    downloaded: '',
    total: '',
    isMerging: true,
  });

  const partialMkvPath = path.join(stagingDir, PARTIAL_MKV_NAME);
  try { if (fs.existsSync(partialMkvPath)) fs.unlinkSync(partialMkvPath); } catch {}

  const ffmpegArgs = ['-y', '-i', manifest.video.stagedFile];
  for (const input of muxInputs) {
    if (input.offsetSec !== 0) {
      ffmpegArgs.push('-itsoffset', input.offsetSec.toFixed(3));
    }
    ffmpegArgs.push('-i', input.track.stagedFile);
  }

  ffmpegArgs.push('-map', '0:v:0');
  for (let i = 0; i < muxInputs.length; i++) {
    ffmpegArgs.push('-map', `${i + 1}:a:0`);
  }
  ffmpegArgs.push('-c', 'copy', '-f', 'matroska', '-max_interleave_delta', '0');

  muxInputs.forEach((input, idx) => {
    const meta = buildMkvAudioMetadata(input.track, idx, {
      defaultTrackId: defaultTrack.id,
      totalTracks: muxInputs.length,
    });
    ffmpegArgs.push(...buildFfmpegAudioStreamArgs(meta, idx));
  });

  ffmpegArgs.push(partialMkvPath);

  await new Promise((resolve, reject) => {
    let stderr = '';
    const proc = spawn(ffmpegPath, ffmpegArgs, {
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.childProcesses.add(proc);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8192) stderr = stderr.slice(-4096);
    });
    proc.on('close', (code) => {
      entry.childProcesses.delete(proc);
      if (entry.abortController.aborted) {
        return reject(new Error('Aborted during MKV mux'));
      }
      if (code === 0 && fs.existsSync(partialMkvPath)) {
        return resolve();
      }
      reject(new Error(`ffmpeg MKV mux failed (code ${code}): ${stderr.trim().slice(-300)}`));
    });
    proc.on('error', (err) => {
      entry.childProcesses.delete(proc);
      reject(err);
    });
  });

  // Phase 4: Post-mux ffprobe verification before atomic commit
  const outProbe = await probeLocalMedia(partialMkvPath, ffprobePath, 10000);
  const outVideos = (outProbe?.streams || []).filter((s) => s.codec_type === 'video');
  const outAudios = (outProbe?.streams || []).filter((s) => s.codec_type === 'audio');
  if (outVideos.length < 1 || outAudios.length !== muxInputs.length) {
    throw new Error(
      `Post-mux verification failed (expected 1 video + ${muxInputs.length} audio, got ${outVideos.length} video + ${outAudios.length} audio)`
    );
  }

  deleteExactFiles(infoPath);
  await atomicMoveWithRetry(partialMkvPath, finalMkvPath, 8);

  return {
    ok: true,
    filePath: finalMkvPath,
    fileName: path.basename(finalMkvPath),
    sizeBytes: fs.statSync(finalMkvPath).size,
    completedTracks: muxInputs.map((m) => m.track.label),
    skippedTracks: failedTracks.map((t) => ({ id: t.id, label: t.label, error: t.error })),
  };
}

module.exports = {
  executeMultiTrackMkvDownload,
  parseSizeToBytes,
  parseStreamDurationSeconds,
  selectVideoFormatFromRawData,
};
