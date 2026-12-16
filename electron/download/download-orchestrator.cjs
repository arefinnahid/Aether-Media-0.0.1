const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const DynamicDownloader = require('../aether-download-manager.cjs');
const {
  createDedicatedDownloadAgents,
  sanitizeDownloadHeaders,
  probeRemoteMediaMeta,
} = require('./network-tuning.cjs');
const { buildFastYtdlpDownloadFlags } = require('./ytdlp-speed-config.cjs');
const { executeMultiTrackMkvDownload } = require('../multi-track-downloader.cjs');
const {
  resolveSafeOutputPath,
  escapeYtdlpOutputTemplate,
  getJobStagingDir,
  cleanupJobStagingDir,
  deleteExactFiles,
  atomicMoveWithRetry,
  findStagedOutputFile,
  checkAvailableDiskSpace,
  estimateYtdlpJobBytes,
  killProcessTreeAsync,
  killProcessTreeSync,
  buildYtdlpFormatSelector,
  normalizeOutputFormat,
  unwrapDownloadProxyUrl,
  resolveTargetDownloadExtension,
  applyExtensionToFileName,
  parseYtdlpSpeedBps,
  createEwmaSpeedSmoother,
  remuxMediaToContainer,
} = require('../download-safety-helpers.cjs');
const { isStubOrErrorUrl } = require('../media-scoring-pipeline.cjs');
const { runFfprobe } = require('../stream-probe.cjs');

function loadOptionalProxyAgent(moduleName, exportName) {
  try {
    const mod = require(moduleName);
    return mod?.[exportName] || mod?.default || (typeof mod === 'function' ? mod : null);
  } catch (err) {
    console.warn(`[DOWNLOAD] Proxy module "${moduleName}" unavailable:`, err.message);
    return null;
  }
}

const formatBytes = (bytes) => {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i] || 'B'}`;
};

function createDownloadOrchestrator({
  app,
  session,
  DESKTOP_USER_AGENT,
  getFfmpegPath,
  getFfprobePath,
  ytDlpManager,
  getActiveYtDlpPath,
  classifyYtdlpError,
  isYtdlpSupportedSiteUrl,
  proxyHttpAgent,
  proxyHttpsAgent,
  getStoredProxyHeaders,
  downloadSessionSnapshots,
  resolveSessionSnapshotForDownload,
  resolveMissingPotAudioUrl,
}) {
  const activeRemuxProcesses = new Set();

  // Module-scoped registries so `before-quit` and `relaunch-app` can always clean up
  // active downloads, queued jobs, and session snapshots regardless of window closures.
  const activeDownloads = new Map();
  const downloadQueue = [];
  let maxConcurrentDownloads = 3;
  const downloadJobMeta = new Map();

  const dedicatedDownloadAgents = createDedicatedDownloadAgents();

  /**
   * Resolve HTTP/HTTPS agents for the downloader, routing through a configured
   * HTTP/HTTPS/SOCKS proxy when set, or falling back to dedicated 64-socket
   * keep-alive downloader agents isolated from the media playback proxy pool.
   */
  function getDownloaderHttpAgents(rawProxyUrl = '') {
    const proxyUrl = String(rawProxyUrl || process.env.aether_DOWNLOADER_PROXY || '').trim();
    if (!proxyUrl) {
      return {
        httpAgent: dedicatedDownloadAgents.httpAgent,
        httpsAgent: dedicatedDownloadAgents.httpsAgent,
        proxyUrl: '',
      };
    }
    try {
      const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(proxyUrl) ? proxyUrl : `http://${proxyUrl}`;
      const parsed = new URL(normalized);
      if (parsed.protocol.startsWith('socks')) {
        const SocksAgent = loadOptionalProxyAgent('socks-proxy-agent', 'SocksProxyAgent');
        if (SocksAgent) {
          const socksAgent = new SocksAgent(normalized);
          return { httpAgent: socksAgent, httpsAgent: socksAgent, proxyUrl: normalized };
        }
        return { httpAgent: proxyHttpAgent, httpsAgent: proxyHttpsAgent, proxyUrl: '' };
      }
      const HttpsAgent = loadOptionalProxyAgent('https-proxy-agent', 'HttpsProxyAgent');
      const HttpAgent = loadOptionalProxyAgent('http-proxy-agent', 'HttpProxyAgent');
      return {
        httpAgent: HttpAgent ? new HttpAgent(normalized) : proxyHttpAgent,
        httpsAgent: HttpsAgent ? new HttpsAgent(normalized) : proxyHttpsAgent,
        proxyUrl: normalized,
      };
    } catch (err) {
      console.warn('[DOWNLOAD] Invalid custom proxy URL, ignoring:', proxyUrl, err.message);
      return { httpAgent: proxyHttpAgent, httpsAgent: proxyHttpsAgent, proxyUrl: '' };
    }
  }

  /**
   * Remuxes a live recording file using ffmpeg to fix the container.
   * When a live recording is force-stopped, the MP4 container header may not
   * be finalized. Running a quick `ffmpeg -c copy` fixes the container without
   * re-encoding.
   */
  async function remuxLiveRecording(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
      console.warn('[LIVE-REMUX] File does not exist, skipping remux:', filePath);
      return false;
    }

    const fileSize = fs.statSync(filePath).size;
    if (fileSize < 1024) {
      console.warn('[LIVE-REMUX] File too small, skipping remux:', fileSize, 'bytes');
      return false;
    }

    const ffmpegPath = getFfmpegPath();
    const ext = path.extname(filePath) || '.mp4';
    const tempPath = filePath.replace(ext, `_remux${ext}`);

    console.log(`[LIVE-REMUX] Remuxing ${filePath} -> ${tempPath}`);

    return new Promise((resolve) => {
      const proc = spawn(ffmpegPath, [
        '-y',
        '-i', filePath,
        '-c', 'copy',
        '-movflags', '+faststart',
        tempPath
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true
      });
      activeRemuxProcesses.add(proc);

      let stderr = '';
      proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

      const safetyTimer = setTimeout(() => {
        killProcessTreeAsync(proc).catch(() => { });
      }, 60000);

      proc.on('close', (code) => {
        clearTimeout(safetyTimer);
        activeRemuxProcesses.delete(proc);
        if (code === 0 && fs.existsSync(tempPath)) {
          const remuxedSize = fs.statSync(tempPath).size;
          if (remuxedSize > 1024) {
            try {
              fs.unlinkSync(filePath);
              fs.renameSync(tempPath, filePath);
              console.log(`[LIVE-REMUX] Success: ${filePath} (${remuxedSize} bytes)`);
              resolve(true);
            } catch (e) {
              console.warn('[LIVE-REMUX] Failed to replace original:', e.message);
              // Keep the original file
              try { fs.unlinkSync(tempPath); } catch { }
              resolve(false);
            }
          } else {
            console.warn('[LIVE-REMUX] Remuxed file too small, keeping original');
            try { fs.unlinkSync(tempPath); } catch { }
            resolve(false);
          }
        } else {
          console.warn(`[LIVE-REMUX] ffmpeg failed (code ${code}):`, stderr.slice(-300));
          try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { }
          resolve(false);
        }
      });

      proc.on('error', (err) => {
        clearTimeout(safetyTimer);
        activeRemuxProcesses.delete(proc);
        console.warn('[LIVE-REMUX] ffmpeg spawn error:', err.message);
        try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch { }
        resolve(false);
      });
    });
  }

  /**
   * Cleans up a download job's isolated staging directory and, when explicitly
   * requested, the exact final output file (never prefix-matching sibling files).
   */
  function cleanupDownloadArtifacts({ filePath = null, stagingDir = null, deleteFinal = false } = {}) {
    if (stagingDir) {
      cleanupJobStagingDir(stagingDir);
    }
    if (deleteFinal && filePath) {
      deleteExactFiles([
        filePath,
        `${filePath}.aether-dl`,
        `${filePath}.aether-dl.tmp`,
        `${filePath}.lock`,
      ]);
    }
  }

  // ── Download Manager helpers (using module-scoped activeDownloads & downloadQueue) ──
  const removeActiveDownload = (downloadId) => {
    const deleted = activeDownloads.delete(downloadId);
    if (deleted) {
      processDownloadQueue();
    }
  };

  const processDownloadQueue = () => {
    while (activeDownloads.size < maxConcurrentDownloads && downloadQueue.length > 0) {
      const next = downloadQueue.shift();
      if (!next) break;
      executeDownload(next.event, next.payload).catch(err => {
        console.error('[DOWNLOAD] Queued execution error:', err);
        removeActiveDownload(next.payload?.downloadId);
      });
    }
  };

  const executeDownload = async (event, payload) => {
    const downloadId = String(payload?.downloadId || `dl-${Date.now()}`);
    const rawUrl = String(payload?.url || '').trim();
    const rawFileName = String(payload?.fileName || 'download.mp4');
    const rawSavePath = String(payload?.savePath || '').trim() || app.getPath('downloads');
    const audioUrl = String(payload?.audioUrl || '').trim();
    const pageUrl = String(payload?.pageUrl || '').trim();
    const qualityLabel = String(payload?.qualityLabel || '');
    const isLive = !!payload?.isLive;
    const isAudioOnly = !!payload?.audioOnly;
    const audioCodec = String(payload?.audioCodec || 'opus');
    const audioQuality = String(payload?.audioQuality || 'best');
    const requestedOutputFormat = normalizeOutputFormat(payload?.outputFormat || 'mp4', { allowWebm: false, allowOriginal: true });
    const recRemuxEnabled = payload?.recRemuxEnabled !== false;
    const recOutputFormat = normalizeOutputFormat(payload?.recOutputFormat || 'mp4', { allowWebm: true, allowOriginal: false });

    // Advanced Engine Settings
    const maxRetries = Math.max(1, Math.min(50, Number(payload?.maxRetries) || 10));
    const memoryBudget = Math.max(16, Math.min(512, Number(payload?.memoryBudget) || 64));
    const speedSmoothing = String(payload?.speedSmoothing || 'balanced');
    const writeBuffer = Math.max(64, Math.min(2048, Number(payload?.writeBuffer) || 512));
    const adaptiveThreads = payload?.adaptiveThreads !== false;
    const diskSpaceCheck = payload?.diskSpaceCheck !== false;
    const configuredProxy = String(payload?.proxy || process.env.aether_DOWNLOADER_PROXY || '').trim();
    const requestedThreads = Math.max(1, Math.min(32, Number(payload?.threads) || 16));
    if (!rawUrl) {
      event.reply('download-error', { downloadId, message: 'No URL provided' });
      removeActiveDownload(downloadId);
      return;
    }

    // Cancel if already running
    const existing = activeDownloads.get(downloadId);
    if (existing) {
      try { existing.abortController?.abort(); } catch { }
      try { existing.request?.destroy(); } catch { }
      if (existing.ytProcess) await killProcessTreeAsync(existing.ytProcess);
      if (existing.ffmpegProcess) await killProcessTreeAsync(existing.ffmpegProcess);
      try { existing.writeStream?.destroy(); } catch { }
      activeDownloads.delete(downloadId);
    }

    let candidateFileName = rawFileName;
    if (isLive) {
      const timestamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const ext = path.extname(rawFileName) || '.mp4';
      const base = path.basename(rawFileName, ext);
      candidateFileName = `${base}_${timestamp}${ext}`;
    }

    let safePathInfo;
    try {
      safePathInfo = resolveSafeOutputPath(rawSavePath, candidateFileName, {
        fallbackBase: 'download',
        fallbackExt: '.mp4',
      });
    } catch (pathErr) {
      event.reply('download-error', { downloadId, message: pathErr.message || 'Invalid download path' });
      removeActiveDownload(downloadId);
      return;
    }

    const { saveDir, filePath } = safePathInfo;
    const stagingDir = payload?._stagingDir || getJobStagingDir(saveDir, downloadId);
    downloadJobMeta.set(downloadId, { filePath, stagingDir, isLive });

    console.log(`[DOWNLOAD] Starting: ${downloadId} -> ${filePath} (Live: ${isLive})`);
    if (pageUrl) console.log(`[DOWNLOAD] Source: ${pageUrl}`);
    else console.log(`[DOWNLOAD] URL: ${rawUrl}`);

    // Ensure destination and per-job staging directories exist
    try {
      if (!fs.existsSync(saveDir)) {
        fs.mkdirSync(saveDir, { recursive: true });
      }
      if (!fs.existsSync(stagingDir)) {
        fs.mkdirSync(stagingDir, { recursive: true });
      }
    } catch (mkdirErr) {
      event.reply('download-error', { downloadId, message: `Cannot create directory: ${mkdirErr.message}` });
      removeActiveDownload(downloadId);
      return;
    }

    // Determine if we should use yt-dlp
    // We use it for YouTube, or if audioUrl is present (adaptive merging), or for manifest formats
    let resolvedUrl = rawUrl;
    try {
      if (rawUrl.startsWith('http://127.0.0.1') && rawUrl.includes('/proxy')) {
        const u = new URL(rawUrl);
        const upstream = u.searchParams.get('url');
        if (upstream) resolvedUrl = upstream;
      }
    } catch (e) { }

    const isYoutube = resolvedUrl.includes('youtube.com') || resolvedUrl.includes('youtu.be') || resolvedUrl.includes('googlevideo.com') || (pageUrl && (pageUrl.includes('youtube.com') || pageUrl.includes('youtu.be')));
    const streamFormat = String(payload?.format || '').toUpperCase();
    const isManifest = resolvedUrl.includes('.m3u8') || resolvedUrl.includes('.mpd') || streamFormat === 'DASH' || streamFormat === 'HLS';
    const isYtdlpSite = isYtdlpSupportedSiteUrl(resolvedUrl) || (pageUrl && isYtdlpSupportedSiteUrl(pageUrl));
    const useYtDlp = isYoutube || isManifest || !!audioUrl || isLive || isYtdlpSite;

    // Resolve immutable session snapshot captured at enqueue time (never another video's session)
    const sessionSnapshot = payload?._sessionSnapshot || resolveSessionSnapshotForDownload(downloadId, pageUrl, resolvedUrl);

    const abortController = { aborted: false, abort() { this.aborted = true; } };
    activeDownloads.set(downloadId, { abortController, filePath, stagingDir, isLive, status: 'starting' });

    if (useYtDlp) {
      // Multi-track YouTube MKV path: ONLY engages when >1 audio track is selected/present
      if (isYoutube && !isAudioOnly && !isLive && pageUrl && sessionSnapshot?.rawData) {
        const allSnapshotTracks = Array.isArray(sessionSnapshot.audioTracks) ? sessionSnapshot.audioTracks : [];
        const nonDrcPool = allSnapshotTracks.filter(
          (t) => t && !t.isDrc && !/-drc\b/i.test(String(t.formatId || ''))
        );
        const requestedTrackIds = Array.isArray(payload?.selectedAudioTrackIds) && payload.selectedAudioTrackIds.length > 0
          ? payload.selectedAudioTrackIds.map(String)
          : null;
        const selectedTracks = requestedTrackIds
          ? requestedTrackIds
              .map((id) => nonDrcPool.find((t) => t.id === id) || allSnapshotTracks.find((t) => t.id === id))
              .filter(Boolean)
          : nonDrcPool;

        if (selectedTracks.length > 1) {
          let finalMkvPath = filePath;
          if (path.extname(finalMkvPath).toLowerCase() !== '.mkv') {
            const targetStem = path.basename(finalMkvPath, path.extname(finalMkvPath));
            finalMkvPath = resolveSafeOutputPath(saveDir, `${targetStem}.mkv`, {
              fallbackBase: 'download',
              fallbackExt: '.mkv',
            }).filePath;
          }

          downloadJobMeta.set(downloadId, {
            filePath: finalMkvPath,
            stagingDir,
            isLive: false,
            payload: payload?._metaPayload || payload,
          });

          const multiEntry = {
            abortController,
            childProcesses: new Set(),
            filePath: finalMkvPath,
            stagingDir,
            status: 'downloading',
            isMerging: false,
            isLive: false,
            isMultiTrack: true,
          };
          activeDownloads.set(downloadId, multiEntry);

          try {
            const result = await executeMultiTrackMkvDownload({
              downloadId,
              pageUrl,
              saveDir,
              finalMkvPath,
              stagingDir,
              qualityLabel,
              sessionSnapshot,
              selectedTracks,
              failurePolicy: String(payload?.failurePolicy || 'pause_ask'),
              allowPartial: Boolean(payload?.allowPartial),
              diskSpaceCheck,
              maxRetries,
              threads: requestedThreads,
              adaptiveThreads,
              speedSmoothing,
              proxyUrl: configuredProxy,
              proxyAgents: getDownloaderHttpAgents(configuredProxy),
              desktopUserAgent: DESKTOP_USER_AGENT,
              entry: multiEntry,
              getActiveYtDlpPath,
              ytDlpManager,
              getFfmpegPath,
              getFfprobePath,
              runFfprobe,
              resolveMissingPotAudioUrl,
              onProgress: (prog) => {
                if (prog.isMerging) multiEntry.isMerging = true;
                event.reply('download-progress', prog);
              },
            });

            removeActiveDownload(downloadId);
            if (result?.aborted) {
              return;
            }
            if (result?.partialPaused) {
              event.reply('download-paused', {
                downloadId,
                partialFailure: true,
                filePath: finalMkvPath,
                fileName: path.basename(finalMkvPath),
                completedTracks: result.completedTracks,
                failedTracks: result.failedTracks,
                totalTracks: selectedTracks.length,
              });
              return;
            }
            if (result?.ok) {
              cleanupDownloadArtifacts({ stagingDir });
              downloadJobMeta.set(downloadId, { filePath: result.filePath, stagingDir: null, isLive: false });
              const size = fs.existsSync(result.filePath) ? formatBytes(fs.statSync(result.filePath).size) : 'unknown';
              console.log(`[DOWNLOAD] Complete (multi-track MKV): ${downloadId} -> ${result.filePath} (${size})`);
              event.reply('download-complete', {
                downloadId,
                filePath: result.filePath,
                fileName: result.fileName,
                size,
                format: 'MKV',
                completedTracks: result.completedTracks,
                skippedTracks: result.skippedTracks,
              });
              return;
            }
          } catch (multiErr) {
            removeActiveDownload(downloadId);
            if (!abortController.aborted) {
              console.error(`[DOWNLOAD] Multi-track MKV failed (${downloadId}):`, multiErr.message);
              cleanupDownloadArtifacts({ stagingDir });
              event.reply('download-error', {
                downloadId,
                message: multiErr.message || 'Multi-track download failed',
              });
            }
            return;
          }
        }
      }

      // ══════════════════════════════════════════════════════════════════
      //  yt-dlp download logic (isolated in per-job stagingDir)
      // ══════════════════════════════════════════════════════════════════
      if (diskSpaceCheck) {
        const estimatedBytes = (!isLive && sessionSnapshot)
          ? estimateYtdlpJobBytes(sessionSnapshot, qualityLabel, isAudioOnly)
          : 0;
        const requiredBytes = estimatedBytes > 0 ? estimatedBytes : (50 * 1024 * 1024);
        const headroom = estimatedBytes > 0 ? 2.05 : 1.0;
        const spaceCheck = checkAvailableDiskSpace(saveDir, requiredBytes, headroom);
        if (!spaceCheck.ok && spaceCheck.errorMessage) {
          cleanupDownloadArtifacts({ stagingDir });
          event.reply('download-error', { downloadId, message: spaceCheck.errorMessage });
          removeActiveDownload(downloadId);
          return;
        }
      }

      const ffmpegPath = getFfmpegPath();
      const isCanvasLive = isLive && (resolvedUrl.includes('.m3u8') || streamFormat === 'HLS') && rawUrl.includes('/proxy?url=');
      const nonCanvasLiveExt = isManifest ? '.ts' : '.mp4';
      const liveOutputTarget = (isLive && !isCanvasLive && path.extname(filePath).toLowerCase() === '.webm')
        ? filePath.replace(/\.webm$/i, nonCanvasLiveExt)
        : filePath;
      const stagedOutputTemplate = `${escapeYtdlpOutputTemplate(path.join(stagingDir, 'output'))}.%(ext)s`;
      const stagedLiveTarget = escapeYtdlpOutputTemplate(path.join(stagingDir, path.basename(liveOutputTarget)));
      const ytdlpTargetTemplate = isLive ? stagedLiveTarget : stagedOutputTemplate;
      let tempInfoPath = null;
      const fastYtdlpFlags = buildFastYtdlpDownloadFlags({
        requestedThreads,
        adaptiveThreads,
        maxRetries,
        isLive,
        isManifest,
        configuredProxy,
      });

      const args = [
        '--ignore-config',
        '--newline',
        '--progress',
        '--no-playlist',
        '--continue',
        '--js-runtimes', ytDlpManager.resolveJsRuntimeArg(),
        '--ffmpeg-location', ffmpegPath,
        '--user-agent', DESKTOP_USER_AGENT,
        ...fastYtdlpFlags,
        '-o', ytdlpTargetTemplate
      ];

      // MP4 requires seeking to write the moov atom at the end. For live streams,
      // ffmpeg will crash (code 319997176) if forced to merge to MP4 on-the-fly.
      // For non-live video downloads, enforce requested container (mp4 / mkv) on both
      // multi-stream merges AND single-stream HLS/MPEG-TS downloads via --remux-video.
      if (!isLive && !isAudioOnly && (requestedOutputFormat === 'mp4' || requestedOutputFormat === 'mkv')) {
        args.push('--merge-output-format', requestedOutputFormat);
        args.push('--remux-video', requestedOutputFormat);
      }

      if (isLive) {
        args.push('--no-part');         // Write directly to staged live file
        args.push('--downloader', 'native');
      }

      console.log('[DOWNLOAD] isLive:', isLive, 'targetUrl:', rawUrl, 'ext:', path.extname(filePath));

      // Smart YouTube Format Selection using Snapshotted Metadata Injection
      if (isYoutube && isAudioOnly) {
        args.push('--extract-audio');
        let mappedCodec = audioCodec;
        if (audioCodec === 'ac3' || audioCodec === 'eac3') mappedCodec = 'best';

        args.push('--audio-format', mappedCodec);
        if (audioQuality !== 'best') {
          args.push('--audio-quality', audioQuality + 'K');
        }
        args.push('-f', 'ba/b');

        if (pageUrl && sessionSnapshot?.rawData) {
          tempInfoPath = path.join(stagingDir, 'info.json');
          try {
            fs.writeFileSync(tempInfoPath, JSON.stringify(sessionSnapshot.rawData), 'utf8');
            args.push('--load-info-json', tempInfoPath);
          } catch (err) {
            console.error('[DOWNLOAD] Audio info-json injection failed:', err);
            tempInfoPath = null;
          }
        }
        args.push(pageUrl || rawUrl);
      } else if (isYoutube && pageUrl && sessionSnapshot?.rawData) {
        try {
          // 1. Find the specific format ID from the snapshotted session
          const requestedQuality = (sessionSnapshot.qualities || []).find(q => q.label === qualityLabel);
          const targetFormatId = requestedQuality?.formatId || '';

          // If user explicitly picked 1 track on a multi-track video, pair that single audio format cleanly
          let chosenSingleAudioFormatId = null;
          if (Array.isArray(payload?.selectedAudioTrackIds) && payload.selectedAudioTrackIds.length === 1) {
            const chosenTrack = (sessionSnapshot.audioTracks || []).find(
              (t) => t.id === String(payload.selectedAudioTrackIds[0])
            );
            if (chosenTrack?.formatId) {
              chosenSingleAudioFormatId = String(chosenTrack.formatId);
            }
          }

          // 2. Write the snapshotted Info JSON strictly into the per-job staging folder
          tempInfoPath = path.join(stagingDir, 'info.json');
          fs.writeFileSync(tempInfoPath, JSON.stringify(sessionSnapshot.rawData), 'utf8');
          args.push('--load-info-json', tempInfoPath);

          // 3. Define safe format selector (never falls back to bare audio-only /ba/)
          const heightMatch = qualityLabel.match(/(\d+)p/);
          const targetHeight = heightMatch ? parseInt(heightMatch[1], 10) : 1080;
          const isHighFps = qualityLabel.toLowerCase().includes('60fps') || qualityLabel.toLowerCase().includes('50fps');
          const defaultSelector = buildYtdlpFormatSelector({ targetFormatId, targetHeight, isHighFps, outputFormat: requestedOutputFormat });
          const finalSelector = chosenSingleAudioFormatId && targetFormatId && targetFormatId !== 'youtube-dash-manifest' && targetFormatId !== 'youtube-hls-manifest'
            ? `${targetFormatId}+${chosenSingleAudioFormatId}/bestvideo[height<=${targetHeight}]+${chosenSingleAudioFormatId}/${defaultSelector}`
            : (chosenSingleAudioFormatId
                ? `bestvideo[height<=${targetHeight}]+${chosenSingleAudioFormatId}/${defaultSelector}`
                : defaultSelector);
          args.push('-f', finalSelector);
          args.push(pageUrl);
        } catch (jsonErr) {
          console.error('[DOWNLOAD] Failed to inject info-json, falling back to page scraper:', jsonErr);
          tempInfoPath = null;
          args.push(pageUrl);
        }
      } else if (isYoutube && pageUrl) {
        // Fallback to scraping if no matching snapshot exists
        const heightMatch = qualityLabel.match(/(\d+)p/);
        const targetHeight = heightMatch ? parseInt(heightMatch[1], 10) : 1080;
        const isHighFps = qualityLabel.toLowerCase().includes('60fps') || qualityLabel.toLowerCase().includes('50fps');
        args.push('-f', buildYtdlpFormatSelector({ targetHeight, isHighFps, outputFormat: requestedOutputFormat }));
        args.push(pageUrl);
      } else if (isYoutube && audioUrl && (rawUrl.includes('googlevideo.com') || audioUrl.includes('googlevideo.com'))) {
        // Fallback for direct stream URLs without page context
        args.push('-f', 'bestvideo+ba[ext=m4a]/bestvideo+ba/best');
        args.push(rawUrl);
      } else if (isCanvasLive) {
        // ══════════════════════════════════════════════════════════════════
        //  CANVAS RECORDING for live HLS streams
        // ══════════════════════════════════════════════════════════════════
        console.log(`[DOWNLOAD][CANVAS-REC] Starting canvas recording for: ${downloadId}`);

        let webmFilePath = filePath;
        const currentExt = path.extname(filePath).toLowerCase();
        if (currentExt !== '.webm') {
          webmFilePath = filePath.replace(/\.[^.]+$/, '.webm');
        }
        downloadJobMeta.set(downloadId, { filePath: webmFilePath, stagingDir, isLive: true });

        const writeStream = fs.createWriteStream(webmFilePath, { flags: 'w' });
        const entry = {
          abortController, filePath: webmFilePath, stagingDir, status: 'downloading',
          isLive: true, isCanvasRecording: true, writeStream,
          totalDownloaded: 0, startTime: Date.now()
        };
        activeDownloads.set(downloadId, entry);

        event.reply('start-canvas-recording', { downloadId, filePath: webmFilePath });
        return;
      } else {
        // Unwrap proxy-wrapped manifest (DASH/HLS) and inject stored referer/headers
        let finalYtdlpUrl = rawUrl;
        if (isManifest && rawUrl.includes('/proxy?url=') && resolvedUrl && resolvedUrl !== rawUrl) {
          finalYtdlpUrl = resolvedUrl;
          console.log(`[DOWNLOAD] Unwrapped proxy URL for yt-dlp: ${finalYtdlpUrl}`);

          let injectedReferer = false;
          try {
            const parsedRaw = new URL(rawUrl);
            const rid = parsedRaw.searchParams.get('rid');
            if (rid) {
              const storedHeaders = getStoredProxyHeaders(rid);
              if (storedHeaders) {
                for (const [k, v] of Object.entries(storedHeaders)) {
                  const lowerK = k.toLowerCase();
                  if (lowerK === 'referer') {
                    args.push('--referer', v);
                    injectedReferer = true;
                  } else if (lowerK !== 'host' && lowerK !== 'origin' && lowerK !== 'user-agent') {
                    args.push('--add-header', `${k}: ${v}`);
                  }
                }
                console.log(`[DOWNLOAD] Injected ${Object.keys(storedHeaders).length} stored proxy headers into yt-dlp (rid: ${rid})`);
              }
            }
          } catch (e) {
            console.error('[DOWNLOAD] Failed to extract stored headers for yt-dlp:', e);
          }

          if (!injectedReferer) {
            const effectiveReferer =
              payload.sourceFrameUrl ||
              payload.proxyConfig?.sourceFrameUrl ||
              pageUrl;
            if (effectiveReferer) {
              args.push('--referer', effectiveReferer);
            }
          }
        }

        // Generic stream quality selection (non-live)
        if (qualityLabel && qualityLabel !== "Default") {
          const heightMatch = qualityLabel.match(/(\d+)p/);
          if (heightMatch) {
            const targetHeight = parseInt(heightMatch[1], 10);
            const isHighFps = qualityLabel.toLowerCase().includes('60fps') || qualityLabel.toLowerCase().includes('50fps');
            const fpsConstraint = isHighFps ? '[fps>30]' : '';
            const formatSelector = `bestvideo[height<=${targetHeight}]${fpsConstraint}+bestaudio/best[height<=${targetHeight}]/best`;
            args.push('-f', formatSelector);
          }
        }
        args.push(finalYtdlpUrl);
      }

      const activeYtdlpPath = await getActiveYtDlpPath();
      if (abortController.aborted) {
        cleanupDownloadArtifacts({ stagingDir });
        removeActiveDownload(downloadId);
        return;
      }

      console.log(`[DOWNLOAD] Spawning yt-dlp (${activeYtdlpPath}) with args: ${args.join(' ')}`);
      const entry = {
        abortController, ytProcess: null, filePath: isLive ? liveOutputTarget : filePath, stagingDir,
        stagedLivePath: isLive ? stagedLiveTarget : null,
        status: 'downloading', isMerging: false, isLive,
        reportedOutputPath: null,
        errorMessage: '',
      };
      activeDownloads.set(downloadId, entry);

      const stripInfoJsonArgs = (rawArgs) => {
        const cleaned = [];
        for (let i = 0; i < rawArgs.length; i++) {
          if (rawArgs[i] === '--load-info-json') {
            i += 1; // also skip path argument
            continue;
          }
          cleaned.push(rawArgs[i]);
        }
        return cleaned;
      };

      const runSingleTrackYtDlp = (spawnArgs, canRetryFreshInfoJson) => {
        if (abortController.aborted) return;
        ytDlpManager.acquireYtDlpUse();
        let releasedYtdlp = false;
        const safeReleaseYtDlp = () => {
          if (!releasedYtdlp) {
            releasedYtdlp = true;
            ytDlpManager.releaseYtDlpUse();
          }
        };

        const ytProcess = spawn(activeYtdlpPath, spawnArgs, {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
        entry.ytProcess = ytProcess;

        let ytClosed = false;
        let lastPercent = 0;
        const seenDestinations = new Set();
        let lineRemainder = '';
        const ytSpeedSmoother = createEwmaSpeedSmoother(speedSmoothing);

        const processYtdlpLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;

          // Deduplicate Destination paths so retries/resumes don't skew part count
          const destMatch = trimmed.match(/^\[download\]\s+Destination:\s+(.+)$/i);
          if (destMatch) {
            const destPath = destMatch[1].trim();
            if (!seenDestinations.has(destPath)) {
              seenDestinations.add(destPath);
              entry.currentPart = seenDestinations.size;
            }
          }

          // Track merged / postprocessed final file path announced by yt-dlp
          const mergerMatch = trimmed.match(/^\[Merger\]\s+Merging formats into\s+"([^"]+)"/i);
          if (mergerMatch) {
            entry.reportedOutputPath = mergerMatch[1].trim();
          }
          const extractMatch = trimmed.match(/^\[ExtractAudio\]\s+Destination:\s+(.+)$/i);
          if (extractMatch) {
            entry.reportedOutputPath = extractMatch[1].trim();
          }

          // Parse: [download]  10.0% of 100.00MiB at 10.00MiB/s ETA 00:09
          const match = trimmed.match(/\[download\]\s+(\d+\.\d+)%\s+of\s+(?:~)?(.+?)\s+at\s+(.+?)\s+ETA\s+(.+)/);
          if (match && !entry.isMerging) {
            const rawPercent = parseFloat(match[1]);
            const totalStr = match[2].trim();
            const speed = match[3].trim();
            const rawEta = match[4] ? match[4].trim().split(/\s+/)[0] : '';

            const parseBytes = (str) => {
              const m = str.match(/(\d+\.?\d*)\s*([KMGTPE]i?B)/i);
              if (!m) return 0;
              const val = parseFloat(m[1]);
              const unit = m[2].toLowerCase();
              const multipliers = {
                'b': 1, 'kb': 1000, 'mb': 1000000, 'gb': 1000000000,
                'kib': 1024, 'mib': 1024 * 1024, 'gib': 1024 * 1024 * 1024
              };
              return val * (multipliers[unit] || multipliers[unit.replace('i', '')] || 1);
            };

            const totalBytes = parseBytes(totalStr);
            const downloadedBytes = (totalBytes * rawPercent) / 100;
            const downloadedStr = formatBytes(downloadedBytes);
            const rawSpeedBps = parseYtdlpSpeedBps(speed);
            const smoothedBps = rawSpeedBps > 0 ? ytSpeedSmoother.update(rawSpeedBps) : 0;
            const displaySpeed = smoothedBps > 0 ? `${formatBytes(smoothedBps)}/s` : speed;

            let displayPercent = rawPercent;
            const isDualPart = !isAudioOnly && (spawnArgs.some(arg => arg === '-f' && arg.includes('+')) || !!audioUrl || isYoutube);

            if (isDualPart) {
              const current = entry.currentPart || 1;
              if (current === 1) {
                displayPercent = rawPercent * 0.85; // Video: 0-85%
              } else if (current === 2) {
                displayPercent = 85 + (rawPercent * 0.13); // Audio: 85-98%
              } else {
                displayPercent = 98 + (rawPercent * 0.01); // Extra: 98-99%
              }
            }

            if (displayPercent > lastPercent || displayPercent === 0) {
              lastPercent = displayPercent;
              event.reply('download-progress', {
                downloadId,
                percent: Math.min(99, Math.round(displayPercent)),
                speed: displaySpeed,
                downloaded: downloadedStr,
                total: totalStr,
                eta: rawEta,
                isMerging: false
              });
            }
          } else if (isLive) {
            let liveMatch = trimmed.match(/\[download\]\s+([\d.]+[\w]+)\s+at\s+([\d.]+[\w/]+)\s+\((.+)\)/);
            if (!liveMatch) {
              liveMatch = trimmed.match(/size=\s*([\d.]+[\w]+)\s+time=.*speed=\s*([\d.]+x)/);
            }

            if (liveMatch) {
              const downloaded = liveMatch[1].trim();
              const rawLiveSpeed = liveMatch[2].trim();
              const liveBps = parseYtdlpSpeedBps(rawLiveSpeed);
              const displayLiveSpeed = liveBps > 0 ? `${formatBytes(ytSpeedSmoother.update(liveBps))}/s` : rawLiveSpeed;
              event.reply('download-progress', {
                downloadId,
                percent: 0,
                speed: displayLiveSpeed,
                downloaded,
                total: 'LIVE',
                isMerging: false,
                isLive: true
              });
            }
          } else if (trimmed.includes('[Merger]') || trimmed.includes('Merging formats') || trimmed.includes('[VideoRemuxer]') || trimmed.includes('[ExtractAudio]') || trimmed.includes('[FixupM4a]') || trimmed.includes('Extracting audio')) {
            entry.isMerging = true;
            event.reply('download-progress', {
              downloadId,
              percent: 99,
              speed: 'Processing',
              downloaded: '',
              total: '',
              isMerging: true
            });
          }
        };

        const handleYtdlpOutput = (data) => {
          const chunkText = lineRemainder + data.toString();
          const parts = chunkText.split(/\r?\n|\r/);
          lineRemainder = parts.pop() || '';
          for (const line of parts) {
            processYtdlpLine(line);
          }
        };

        ytProcess.stdout.on('data', handleYtdlpOutput);
        ytProcess.stderr.on('data', (data) => {
          handleYtdlpOutput(data);
          const output = data.toString().trim();
          console.warn(`[DOWNLOAD][yt-dlp] ${output}`);
          if (output.includes('ERROR:')) {
            entry.errorMessage = output.split('\n').find(line => line.includes('ERROR:')) || output;
          } else if (!entry.errorMessage && output) {
            const lines = output.split('\n').map(l => l.trim()).filter(l => l);
            if (lines.length > 0) {
              entry.errorMessage = lines[lines.length - 1];
            }
          }
        });

        ytProcess.on('error', (spawnErr) => {
          safeReleaseYtDlp();
          if (ytClosed) return;
          ytClosed = true;
          if (tempInfoPath) {
            deleteExactFiles(tempInfoPath);
          }
          removeActiveDownload(downloadId);
          if (!abortController.aborted) {
            cleanupDownloadArtifacts({ stagingDir });
            event.reply('download-error', { downloadId, message: spawnErr.message || 'Failed to launch yt-dlp' });
          }
        });

        ytProcess.on('close', async (code) => {
          safeReleaseYtDlp();
          if (ytClosed) return;
          ytClosed = true;
          if (lineRemainder) {
            processYtdlpLine(lineRemainder);
            lineRemainder = '';
          }

          // Delete info.json immediately on process close (never via 10s timer)
          if (tempInfoPath) {
            deleteExactFiles(tempInfoPath);
            tempInfoPath = null;
          }

          if (abortController.aborted) {
            // For live recordings, a user-initiated abort means "finish recording".
            if (isLive && !entry.forceCancel) {
              const liveBaseTarget = liveOutputTarget;
              const liveSource = fs.existsSync(stagedLiveTarget) ? stagedLiveTarget : liveBaseTarget;
              if (fs.existsSync(liveSource)) {
                console.log(`[DOWNLOAD] Live recording stopped, remuxing: ${downloadId}`);
                removeActiveDownload(downloadId);
                let finalLivePath = liveBaseTarget;
                if (recRemuxEnabled && recOutputFormat === 'mkv') {
                  finalLivePath = liveBaseTarget.replace(/\.[^.]+$/, '.mkv');
                  try {
                    await remuxMediaToContainer({
                      inputPath: liveSource,
                      outputPath: finalLivePath,
                      targetFormat: 'mkv',
                      ffmpegPath,
                      ffprobePath: getFfprobePath(),
                      runFfprobeFn: runFfprobe,
                    });
                    if (liveSource !== finalLivePath) deleteExactFiles(liveSource);
                  } catch (liveRemuxErr) {
                    console.warn('[DOWNLOAD] Live MKV remux failed, falling back to MP4 remux:', liveRemuxErr.message);
                    finalLivePath = liveBaseTarget.replace(/\.[^.]+$/, '.mp4');
                    try {
                      await remuxMediaToContainer({
                        inputPath: liveSource,
                        outputPath: finalLivePath,
                        targetFormat: 'mp4',
                        ffmpegPath,
                        ffprobePath: getFfprobePath(),
                        runFfprobeFn: runFfprobe,
                      });
                      if (liveSource !== finalLivePath) deleteExactFiles(liveSource);
                    } catch {
                      finalLivePath = liveBaseTarget;
                      await remuxLiveRecording(liveSource);
                      if (liveSource !== finalLivePath) await atomicMoveWithRetry(liveSource, finalLivePath).catch(() => { });
                    }
                  }
                } else if (recRemuxEnabled) {
                  finalLivePath = liveBaseTarget.replace(/\.[^.]+$/, '.mp4');
                  if (path.extname(liveSource).toLowerCase() !== '.mp4') {
                    try {
                      await remuxMediaToContainer({
                        inputPath: liveSource,
                        outputPath: finalLivePath,
                        targetFormat: 'mp4',
                        ffmpegPath,
                        ffprobePath: getFfprobePath(),
                        runFfprobeFn: runFfprobe,
                      });
                      if (liveSource !== finalLivePath) deleteExactFiles(liveSource);
                    } catch {
                      finalLivePath = liveBaseTarget;
                      if (liveSource !== finalLivePath) await atomicMoveWithRetry(liveSource, finalLivePath).catch(() => { });
                    }
                  } else {
                    await remuxLiveRecording(liveSource);
                    if (liveSource !== finalLivePath) {
                      try {
                        await atomicMoveWithRetry(liveSource, finalLivePath);
                      } catch (moveErr) {
                        console.error(`[DOWNLOAD] Live commit failed:`, moveErr.message);
                      }
                    }
                  }
                } else {
                  if (liveSource !== finalLivePath) {
                    try {
                      await atomicMoveWithRetry(liveSource, finalLivePath);
                    } catch (moveErr) {
                      console.error(`[DOWNLOAD] Live commit failed:`, moveErr.message);
                    }
                  }
                }
                cleanupDownloadArtifacts({ stagingDir });
                if (fs.existsSync(finalLivePath)) {
                  const size = formatBytes(fs.statSync(finalLivePath).size);
                  const liveExt = path.extname(finalLivePath).replace(/^\./, '').toUpperCase() || 'MP4';
                  downloadJobMeta.set(downloadId, { filePath: finalLivePath, stagingDir: null, isLive: true });
                  event.reply('download-complete', { downloadId, filePath: finalLivePath, fileName: path.basename(finalLivePath), size, format: liveExt });
                } else {
                  event.reply('download-error', { downloadId, message: 'Failed to finalize live recording' });
                }
              }
            }
            return;
          }

          // If `--load-info-json` failed (e.g. expired YouTube signed URLs -> HTTP 403), retry once cleanly with live extraction
          if (code !== 0 && canRetryFreshInfoJson && pageUrl && !classifyYtdlpError(entry.errorMessage).isRateLimit) {
            console.warn(`[DOWNLOAD] Snapshot info-json download failed (code ${code}), retrying directly with fresh extraction for: ${pageUrl}`);
            entry.errorMessage = '';
            entry.reportedOutputPath = null;
            entry.isMerging = false;
            runSingleTrackYtDlp(stripInfoJsonArgs(spawnArgs), false);
            return;
          }

          removeActiveDownload(downloadId);

          if (code === 0) {
            try {
              let stagedFile = null;
              if (isLive) {
                stagedFile = fs.existsSync(stagedLiveTarget) ? stagedLiveTarget : null;
              } else {
                if (entry.reportedOutputPath && fs.existsSync(entry.reportedOutputPath)) {
                  stagedFile = entry.reportedOutputPath;
                } else {
                  stagedFile = findStagedOutputFile(stagingDir, 'output');
                }
              }

              if (!stagedFile || !fs.existsSync(stagedFile)) {
                throw new Error('Download completed but output file was not found in staging');
              }

              // Guard against silent audio-only output when a video download failed to merge
              if (isYoutube && !isAudioOnly && !isLive) {
                const probeInfo = await runFfprobe(stagedFile, {
                  ffprobePath: getFfprobePath(),
                  timeout: 6000,
                }).catch(() => null);
                if (probeInfo && Array.isArray(probeInfo.streams) && probeInfo.streams.length > 0) {
                  const hasVideo = probeInfo.streams.some((s) => s.codec_type === 'video');
                  if (!hasVideo) {
                    throw new Error('Download produced audio without a video stream (merge failed)');
                  }
                }
              }

              // Ensure staged container matches user's requested MP4/MKV format (guards against HLS .ts leftovers)
              const actualExtLower = path.extname(stagedFile).toLowerCase();
              if (!isLive && !isAudioOnly && (requestedOutputFormat === 'mp4' || requestedOutputFormat === 'mkv') && actualExtLower !== `.${requestedOutputFormat}`) {
                event.reply('download-progress', {
                  downloadId,
                  percent: 99,
                  speed: 'Remuxing…',
                  downloaded: '',
                  total: '',
                  isMerging: true,
                });
                const remuxedStagedPath = path.join(stagingDir, `remuxed.${requestedOutputFormat}`);
                try {
                  const remuxRes = await remuxMediaToContainer({
                    inputPath: stagedFile,
                    outputPath: remuxedStagedPath,
                    targetFormat: requestedOutputFormat,
                    ffmpegPath,
                    ffprobePath: getFfprobePath(),
                    runFfprobeFn: runFfprobe,
                    onSpawn: (proc) => { entry.ffmpegProcess = proc; },
                  });
                  if (remuxRes?.ok && fs.existsSync(remuxedStagedPath)) {
                    deleteExactFiles(stagedFile);
                    stagedFile = remuxedStagedPath;
                    console.log(`[DOWNLOAD] Remuxed ${actualExtLower || 'stream'} -> .${requestedOutputFormat} (${remuxRes.mode})`);
                  }
                } catch (remuxErr) {
                  console.warn(`[DOWNLOAD] Fallback remux to ${requestedOutputFormat} failed (${remuxErr.message}); keeping original container`);
                }
              }

              if (isAudioOnly && audioCodec === 'aac') {
                const aacStagedPath = path.join(stagingDir, 'output.aac');
                try {
                  const cp = require('child_process');
                  cp.execFileSync(ffmpegPath, ['-y', '-i', stagedFile, '-vn', '-c:a', 'copy', '-f', 'adts', aacStagedPath], { windowsHide: true });
                  if (fs.existsSync(aacStagedPath)) {
                    deleteExactFiles(stagedFile);
                    stagedFile = aacStagedPath;
                  }
                } catch {
                  try {
                    const cp = require('child_process');
                    cp.execFileSync(ffmpegPath, ['-y', '-i', stagedFile, '-vn', '-c:a', 'aac', '-b:a', '192k', '-f', 'adts', aacStagedPath], { windowsHide: true });
                    if (fs.existsSync(aacStagedPath)) {
                      deleteExactFiles(stagedFile);
                      stagedFile = aacStagedPath;
                    }
                  } catch {}
                }
              }

              // Align final extension with actual container produced/remuxed
              const actualExt = path.extname(stagedFile);
              let finalCommittedPath = filePath;
              if (actualExt && actualExt.toLowerCase() !== path.extname(filePath).toLowerCase()) {
                const targetStem = path.basename(filePath, path.extname(filePath));
                const resolvedActual = resolveSafeOutputPath(saveDir, `${targetStem}${actualExt}`, {
                  fallbackBase: 'download',
                  fallbackExt: actualExt,
                });
                finalCommittedPath = resolvedActual.filePath;
              }

              await atomicMoveWithRetry(stagedFile, finalCommittedPath);
              cleanupDownloadArtifacts({ stagingDir });
              downloadJobMeta.set(downloadId, { filePath: finalCommittedPath, stagingDir: null, isLive });

              const size = fs.existsSync(finalCommittedPath) ? formatBytes(fs.statSync(finalCommittedPath).size) : 'unknown';
              const completedFormat = path.extname(finalCommittedPath).replace(/^\./, '').toUpperCase() || requestedOutputFormat.toUpperCase();
              console.log(`[DOWNLOAD] Complete (yt-dlp): ${downloadId} -> ${finalCommittedPath} (${size})`);
              event.reply('download-complete', {
                downloadId,
                filePath: finalCommittedPath,
                fileName: path.basename(finalCommittedPath),
                size,
                format: completedFormat,
              });
            } catch (commitErr) {
              console.error(`[DOWNLOAD] Finalize failed for ${downloadId}:`, commitErr.message);
              cleanupDownloadArtifacts({ stagingDir });
              event.reply('download-error', { downloadId, message: commitErr.message || 'Failed to finalize download' });
            }
          } else {
            console.error(`[DOWNLOAD] Error (yt-dlp) code ${code} for ${downloadId}`);
            cleanupDownloadArtifacts({ stagingDir });
            event.reply('download-error', { downloadId, message: entry.errorMessage || `yt-dlp failed with exit code ${code}` });
          }
        });
      };

      runSingleTrackYtDlp(args, Boolean(tempInfoPath));

      return;
    }

    // ══════════════════════════════════════════════════════════════════
    //  Standard HTTP download logic (IDM Concurrent Downloader)
    // ══════════════════════════════════════════════════════════════════
    const MAX_DOWNLOAD_THREADS = 32;
    const MIN_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB

    async function executeIDMDownload() {
      const { httpAgent: idmHttpAgent, httpsAgent: idmHttpsAgent } = getDownloaderHttpAgents(configuredProxy);
      let targetUrl;
      let requestId = null;
      try {
        const parsed = new URL(rawUrl);
        if (parsed.hostname === '127.0.0.1' && parsed.pathname.startsWith('/proxy')) {
          const upstream = parsed.searchParams.get('url');
          requestId = parsed.searchParams.get('rid');
          targetUrl = upstream ? new URL(upstream) : parsed;
        } else {
          targetUrl = parsed;
        }
      } catch (parseErr) {
        console.error('[DOWNLOAD] Invalid URL error parsing:', parseErr);
        event.reply('download-error', { downloadId, message: 'Invalid URL: ' + String(parseErr.message) });
        removeActiveDownload(downloadId);
        return;
      }

      const stagedIdmFilePath = path.join(stagingDir, 'payload.part');
      const entry = {
        abortController,
        filePath,
        stagingDir,
        stagedIdmFilePath,
        threads: [],
        writeStreams: [],
        status: 'downloading',
        mergeStream: null,
        request: null,
      };
      activeDownloads.set(downloadId, entry);

      const storedHeaders = requestId ? getStoredProxyHeaders(requestId) : null;
      const cleanedStoredHeaders = sanitizeDownloadHeaders(storedHeaders, { preserveOrigin: false });

      const requestHeaders = {
        'user-agent': DESKTOP_USER_AGENT,
        'accept': '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'accept-encoding': 'identity',
        'connection': 'keep-alive',
        ...cleanedStoredHeaders
      };

      try {
        const cookies = await session.defaultSession.cookies.get({ url: targetUrl.toString() });
        if (cookies && cookies.length > 0) {
          const cookieStr = cookies.map(c => `${c.name}=${c.value}`).join('; ');
          if (requestHeaders['cookie']) {
            const existingMap = new Map();
            for (const pair of requestHeaders['cookie'].split(';')) {
              const eqIdx = pair.indexOf('=');
              if (eqIdx > 0) existingMap.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
            }
            for (const pair of cookieStr.split(';')) {
              const eqIdx = pair.indexOf('=');
              if (eqIdx > 0) existingMap.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
            }
            requestHeaders['cookie'] = Array.from(existingMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
          } else {
            requestHeaders['cookie'] = cookieStr;
          }
        }
      } catch (e) { }

      if (!requestHeaders['referer'] && pageUrl) requestHeaders['referer'] = pageUrl;

      console.log(`[DOWNLOAD] Probing headers config for IDM...`);
      const meta = await probeRemoteMediaMeta(
        targetUrl,
        requestHeaders,
        { httpAgent: idmHttpAgent, httpsAgent: idmHttpsAgent },
        abortController,
        isStubOrErrorUrl
      );
      if (abortController.aborted) return;

      const { finalUrl, totalBytes, supportsRanges, cdnProfile, strippedHeaders } = meta;
      const effectiveHeaders = strippedHeaders || requestHeaders;
      let threadCount = 1;
      const clampedRequestedThreads = Math.max(1, Math.min(MAX_DOWNLOAD_THREADS, Number(payload.threads) || 16));
      if (supportsRanges && totalBytes > MIN_CHUNK_SIZE) {
        threadCount = clampedRequestedThreads;
      }

      console.log(`[DOWNLOAD] Starting ${downloadId} with ${threadCount} max threads (Requested: ${clampedRequestedThreads}, adaptive=${adaptiveThreads}, CDN=${cdnProfile?.name || 'Generic'})`);
      console.log(`[DOWNLOAD] Total size: ${totalBytes || 'Unknown'}, Supports Ranges: ${supportsRanges}`);

      let safeOriginalUrl = targetUrl;
      try { if (pageUrl) safeOriginalUrl = new URL(pageUrl); } catch { }

      const downloader = new DynamicDownloader({
        downloadId,
        finalUrl,
        originalUrl: safeOriginalUrl,
        filePath: stagedIdmFilePath,
        allowedRoot: stagingDir,
        totalBytes,
        headers: effectiveHeaders,
        proxyHttpAgent: idmHttpAgent,
        proxyHttpsAgent: idmHttpsAgent,
        cdnProfile,
        threadCount,
        supportsRanges,
        abortController,
        maxRetries,
        memoryBudget,
        speedSmoothing,
        writeBuffer,
        adaptiveThreads,
        diskSpaceCheck,
        onProgress: (downloaded, total, speedBps, percent) => {
          const speed = `${formatBytes(speedBps)}/s`;
          let eta = '';
          if (total > 0 && speedBps > 0 && downloaded < total) {
            const remSec = Math.round((total - downloaded) / speedBps);
            if (remSec >= 3600) {
              const h = Math.floor(remSec / 3600);
              const m = Math.floor((remSec % 3600) / 60);
              const s = remSec % 60;
              eta = `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            } else {
              const m = Math.floor(remSec / 60);
              const s = remSec % 60;
              eta = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            }
          }
          event.reply('download-progress', {
            downloadId,
            percent,
            speed,
            downloaded: formatBytes(downloaded),
            total: total > 0 ? formatBytes(total) : '?',
            eta
          });
        },
        onComplete: async (completedFilePath, sizeBytes) => {
          try {
            let finalSourcePath = completedFilePath;
            let committedFilePath = filePath;
            let upstreamExt = path.extname(unwrapDownloadProxyUrl(finalUrl.toString()).split('?')[0]).toLowerCase();
            const targetExtLower = path.extname(committedFilePath).toLowerCase();
            if (!upstreamExt && !isAudioOnly && (requestedOutputFormat === 'mp4' || requestedOutputFormat === 'mkv')) {
              const probeInfo = await runFfprobe(completedFilePath, {
                ffprobePath: getFfprobePath(),
                timeout: 6000,
              }).catch(() => null);
              const fmtName = String(probeInfo?.format?.format_name || '').toLowerCase();
              if (fmtName.includes('webm')) upstreamExt = '.webm';
              else if (fmtName.includes('matroska')) upstreamExt = '.mkv';
              else if (fmtName.includes('mp4') || fmtName.includes('mov')) upstreamExt = '.mp4';
              else if (fmtName.includes('mpegts')) upstreamExt = '.ts';
            }
            if (!isAudioOnly && (requestedOutputFormat === 'mp4' || requestedOutputFormat === 'mkv') && upstreamExt && upstreamExt !== `.${requestedOutputFormat}` && targetExtLower === `.${requestedOutputFormat}`) {
              try {
                event.reply('download-progress', {
                  downloadId,
                  percent: 99,
                  speed: 'Remuxing…',
                  downloaded: formatBytes(sizeBytes),
                  total: formatBytes(sizeBytes),
                  isMerging: true,
                });
                const remuxedIdmPath = path.join(stagingDir, `remuxed.${requestedOutputFormat}`);
                const remuxRes = await remuxMediaToContainer({
                  inputPath: completedFilePath,
                  outputPath: remuxedIdmPath,
                  targetFormat: requestedOutputFormat,
                  ffmpegPath: getFfmpegPath(),
                  ffprobePath: getFfprobePath(),
                  runFfprobeFn: runFfprobe,
                  onSpawn: (proc) => { entry.ffmpegProcess = proc; },
                });
                if (remuxRes?.ok && fs.existsSync(remuxedIdmPath)) {
                  deleteExactFiles(completedFilePath);
                  finalSourcePath = remuxedIdmPath;
                  sizeBytes = fs.statSync(remuxedIdmPath).size;
                  console.log(`[DOWNLOAD][IDM] Remuxed ${upstreamExt} -> .${requestedOutputFormat} (${remuxRes.mode})`);
                }
              } catch (remuxErr) {
                console.warn(`[DOWNLOAD][IDM] Remux from ${upstreamExt} to ${requestedOutputFormat} skipped (${remuxErr.message}); keeping upstream container`);
                const fallbackStem = path.basename(committedFilePath, path.extname(committedFilePath));
                committedFilePath = resolveSafeOutputPath(saveDir, `${fallbackStem}${upstreamExt}`, {
                  fallbackBase: 'download',
                  fallbackExt: upstreamExt,
                }).filePath;
              }
            }

            await atomicMoveWithRetry(finalSourcePath, committedFilePath);
            cleanupDownloadArtifacts({ stagingDir });
            downloadJobMeta.set(downloadId, { filePath: committedFilePath, stagingDir: null, isLive: false });
            console.log(`[DOWNLOAD] Final Complete: ${downloadId} -> ${committedFilePath}`);
            removeActiveDownload(downloadId);
            event.reply('download-complete', {
              downloadId,
              filePath: committedFilePath,
              fileName: path.basename(committedFilePath),
              size: formatBytes(sizeBytes),
              format: path.extname(committedFilePath).replace(/^\./, '').toUpperCase() || requestedOutputFormat.toUpperCase(),
            });
          } catch (moveErr) {
            console.error('[DOWNLOAD] Atomic commit failed:', moveErr);
            removeActiveDownload(downloadId);
            event.reply('download-error', { downloadId, message: moveErr.message || 'Failed to finalize file' });
          }
        },
        onError: (err) => {
          if (!abortController.aborted) {
            console.error('[DOWNLOAD] Fatal IDM error:', err.stack || err.message || err);
            event.reply('download-error', { downloadId, message: err.message || 'Fatal download error' });
          }
          removeActiveDownload(downloadId);
        }
      });

      entry.downloader = downloader;
      await downloader.start();
    }

    executeIDMDownload().catch(err => {
      if (!abortController.aborted) {
        console.error('[DOWNLOAD] Fatal IDM error:', err.stack || err.message || err);
        event.reply('download-error', { downloadId, message: err.message || 'Fatal download error' });
      }
      removeActiveDownload(downloadId);
    });
  };

  function registerDownloadIpcHandlers(ipcMain) {
    ipcMain.on('set-max-concurrent-downloads', (_event, limit) => {
      const parsed = Math.max(1, Math.min(10, Number(limit) || 3));
      console.log(`[DOWNLOAD] Set max concurrent downloads to: ${parsed}`);
      maxConcurrentDownloads = parsed;
      processDownloadQueue();
    });

    ipcMain.handle('get-max-concurrent-downloads', () => maxConcurrentDownloads);

    ipcMain.on('set-downloader-proxy', (event, proxyUrl) => {
      process.env.aether_DOWNLOADER_PROXY = (proxyUrl || '').trim();
      console.log('[SYSTEM] Updated custom downloader proxy to:', process.env.aether_DOWNLOADER_PROXY || 'none');
    });

    ipcMain.on('start-download', async (event, payload) => {
      const downloadId = String(payload?.downloadId || `dl-${Date.now()}`);

      // If already in queue, remove old entry so it can be updated
      const qIdx = downloadQueue.findIndex(item => item.payload?.downloadId === downloadId);
      if (qIdx !== -1) {
        downloadQueue.splice(qIdx, 1);
      }

      // If already actively running, abort previous instance before re-starting or queuing
      const existing = activeDownloads.get(downloadId);
      if (existing) {
        try { existing.abortController?.abort(); } catch { }
        try { existing.request?.destroy(); } catch { }
        if (existing.ytProcess) await killProcessTreeAsync(existing.ytProcess);
        if (existing.ffmpegProcess) await killProcessTreeAsync(existing.ffmpegProcess);
        if (existing.childProcesses && existing.childProcesses.size > 0) {
          await Promise.all([...existing.childProcesses].map((p) => killProcessTreeAsync(p)));
        }
        try { existing.writeStream?.destroy(); } catch { }
        activeDownloads.delete(downloadId);
      }

      // Resolve & validate output path and snapshot session AT ENQUEUE TIME
      const rawSavePath = String(payload?.savePath || '').trim() || app.getPath('downloads');
      const requestedOutputFormat = normalizeOutputFormat(payload?.outputFormat || 'mp4', { allowWebm: false, allowOriginal: true });
      const isMultiTrackReq = Array.isArray(payload?.selectedAudioTrackIds) && payload.selectedAudioTrackIds.length > 1;
      const resolvedTargetExt = resolveTargetDownloadExtension({
        url: String(payload?.url || ''),
        streamFormat: payload?.format,
        outputFormat: requestedOutputFormat,
        isMultiTrack: isMultiTrackReq,
        isAudioOnly: !!payload?.audioOnly,
        audioCodec: payload?.audioCodec || 'aac',
        isLive: !!payload?.isLive,
        recRemuxEnabled: payload?.recRemuxEnabled !== false,
        recOutputFormat: payload?.recOutputFormat || 'mp4',
      });
      const rawFileName = applyExtensionToFileName(String(payload?.fileName || `download.${resolvedTargetExt}`), resolvedTargetExt);
      let safeOutput;
      try {
        safeOutput = resolveSafeOutputPath(rawSavePath, rawFileName, {
          fallbackBase: 'download',
          fallbackExt: `.${resolvedTargetExt}`,
        });
      } catch (pathErr) {
        event.reply('download-error', { downloadId, message: pathErr.message || 'Invalid download path' });
        return;
      }

      const stagingDir = getJobStagingDir(safeOutput.saveDir, downloadId);
      if (!payload?.isResume) {
        cleanupJobStagingDir(stagingDir);
        downloadSessionSnapshots.delete(downloadId);
      }
      const sessionSnapshot = resolveSessionSnapshotForDownload(
        downloadId,
        String(payload?.pageUrl || '').trim(),
        String(payload?.url || '').trim()
      );
      const enrichedPayload = {
        ...payload,
        downloadId,
        savePath: safeOutput.saveDir,
        fileName: safeOutput.fileName,
        _stagingDir: stagingDir,
        _sessionSnapshot: sessionSnapshot,
      };
      downloadJobMeta.set(downloadId, {
        filePath: safeOutput.filePath,
        stagingDir,
        isLive: !!payload?.isLive,
        payload: enrichedPayload,
      });

      if (activeDownloads.size >= maxConcurrentDownloads) {
        console.log(`[DOWNLOAD] Concurrency limit reached (${activeDownloads.size}/${maxConcurrentDownloads}). Queuing: ${downloadId}`);
        downloadQueue.push({ event, payload: enrichedPayload });
        event.reply('download-progress', {
          downloadId,
          percent: 0,
          speed: '',
          downloaded: '0 B',
          total: 'Queued',
          status: 'queued',
          fileName: safeOutput.fileName,
          label: payload?.qualityLabel || ''
        });
        return;
      }

      executeDownload(event, enrichedPayload).catch(err => {
        console.error('[DOWNLOAD] Fatal error executing download:', err);
        removeActiveDownload(downloadId);
      });
    });

    ipcMain.on('pause-download', async (event, payload) => {
      const downloadId = String(payload?.downloadId || '');
      const qIdx = downloadQueue.findIndex(item => item.payload?.downloadId === downloadId);
      if (qIdx !== -1) {
        downloadQueue.splice(qIdx, 1);
        event.reply('download-paused', { downloadId });
        return;
      }
      const entry = activeDownloads.get(downloadId);
      if (!entry) return;

      console.log(`[DOWNLOAD] Pausing: ${downloadId}`);
      entry.abortController.aborted = true;
      if (entry.downloader) entry.downloader.abort();

      // Cleanup IDM/Segmented threads
      if (Array.isArray(entry.threads)) {
        entry.threads.forEach(t => { try { t.destroy(); } catch { } });
      }
      if (Array.isArray(entry.writeStreams)) {
        entry.writeStreams.forEach(s => { try { s.end(); s.destroy(); } catch { } });
      }

      try { entry.request?.destroy(); } catch { }
      if (entry.ytProcess) await killProcessTreeAsync(entry.ytProcess);
      if (entry.ffmpegProcess) await killProcessTreeAsync(entry.ffmpegProcess);
      if (entry.childProcesses && entry.childProcesses.size > 0) {
        await Promise.all([...entry.childProcesses].map((p) => killProcessTreeAsync(p)));
      }
      try { entry.writeStream?.destroy(); } catch { }
      try { entry.mergeStream?.destroy(); } catch { }

      removeActiveDownload(downloadId);
      event.reply('download-paused', { downloadId });
    });

    ipcMain.on('cancel-download', async (event, payload) => {
      const downloadId = String(payload?.downloadId || '');
      const forceCancel = !!payload?.forceCancel;
      const meta = downloadJobMeta.get(downloadId) || null;
      const qIdx = downloadQueue.findIndex(item => item.payload?.downloadId === downloadId);
      if (qIdx !== -1) {
        const [removed] = downloadQueue.splice(qIdx, 1);
        cleanupDownloadArtifacts({
          stagingDir: removed.payload?._stagingDir || meta?.stagingDir || null,
        });
        downloadJobMeta.delete(downloadId);
        downloadSessionSnapshots.delete(downloadId);
        event.reply('download-cancelled', { downloadId });
        return;
      }
      const entry = activeDownloads.get(downloadId);

      if (entry) {
        console.log(`[DOWNLOAD] ${entry.isLive && !forceCancel ? 'Finishing' : 'Cancelling'}: ${downloadId}`);
        entry.abortController.aborted = true;
        if (forceCancel) {
          entry.forceCancel = true;
        }
        if (entry.downloader) entry.downloader.abort();

        // Cleanup IDM/Segmented threads
        if (Array.isArray(entry.threads)) {
          entry.threads.forEach(t => { try { t.destroy(); } catch { } });
        }
        if (Array.isArray(entry.writeStreams)) {
          entry.writeStreams.forEach(s => { try { s.end(); s.destroy(); } catch { } });
        }

        try { entry.request?.destroy(); } catch { }

        if (entry.ytProcess) {
          if (entry.isLive && !forceCancel) {
            console.log(`[DOWNLOAD] Stopping live recording: ${downloadId}`);
            await killProcessTreeAsync(entry.ytProcess);
            return;
          } else {
            await killProcessTreeAsync(entry.ytProcess);
          }
        } else if (entry.isCanvasRecording && !forceCancel) {
          console.log(`[DOWNLOAD] Stopping canvas recording: ${downloadId}`);
          event.reply('stop-canvas-recording', { downloadId });
          return;
        }

        if (entry.ffmpegProcess) await killProcessTreeAsync(entry.ffmpegProcess);
        if (entry.childProcesses && entry.childProcesses.size > 0) {
          await Promise.all([...entry.childProcesses].map((p) => killProcessTreeAsync(p)));
        }
        try { entry.writeStream?.destroy(); } catch { }
        try { entry.mergeStream?.destroy(); } catch { }

        removeActiveDownload(downloadId);
        cleanupDownloadArtifacts({
          filePath: entry.filePath,
          stagingDir: entry.stagingDir || meta?.stagingDir || null,
          deleteFinal: !!entry.isCanvasRecording,
        });
      } else {
        cleanupDownloadArtifacts({
          filePath: payload?.filePath || meta?.filePath || null,
          stagingDir: meta?.stagingDir || null,
          deleteFinal: !!payload?.filePath,
        });
      }

      downloadJobMeta.delete(downloadId);
      downloadSessionSnapshots.delete(downloadId);
      event.reply('download-cancelled', { downloadId });
    });

    ipcMain.on('finalize-partial-download', (event, payload) => {
      const downloadId = String(payload?.downloadId || '');
      if (!downloadId || activeDownloads.has(downloadId)) return;
      const meta = downloadJobMeta.get(downloadId);
      if (!meta?.payload) {
        event.reply('download-error', { downloadId, message: 'Original download metadata not found for partial save' });
        return;
      }
      executeDownload(event, {
        ...meta.payload,
        allowPartial: true,
      }).catch((err) => {
        console.error('[DOWNLOAD] Failed to finalize partial multi-track MKV:', err);
        removeActiveDownload(downloadId);
        event.reply('download-error', { downloadId, message: err?.message || 'Failed to save partial MKV' });
      });
    });

    // ══════════════════════════════════════════════════════════════════
    //  CANVAS RECORDING IPC HANDLERS
    //  Receive MediaRecorder chunks from the renderer and write to disk.
    // ══════════════════════════════════════════════════════════════════

    ipcMain.on('canvas-recording-chunk', (event, data) => {
      const downloadId = String(data?.downloadId || '');
      const entry = activeDownloads.get(downloadId);
      if (!entry || !entry.isCanvasRecording || !entry.writeStream) return;

      try {
        const chunk = Buffer.from(data.chunk);
        entry.writeStream.write(chunk);
        entry.totalDownloaded += chunk.length;

        // Report progress every chunk (~1s timeslice)
        event.reply('download-progress', {
          downloadId,
          percent: 0,
          speed: '',
          downloaded: formatBytes(entry.totalDownloaded),
          total: 'LIVE',
          isMerging: false,
          isLive: true
        });
      } catch (err) {
        console.error(`[DOWNLOAD][CANVAS-REC] Chunk write error:`, err);
      }
    });

    ipcMain.on('canvas-recording-done', (event, data) => {
      const downloadId = String(data?.downloadId || '');
      const remuxEnabled = data?.remuxEnabled !== false; // default true
      const outputFormat = data?.outputFormat || 'mp4';  // mp4, mkv, or webm
      const entry = activeDownloads.get(downloadId);
      if (!entry || !entry.isCanvasRecording) return;

      console.log(`[DOWNLOAD][CANVAS-REC] Recording done: ${downloadId} (${formatBytes(entry.totalDownloaded)})`);

      const finalizeRecording = async (webmPath) => {
        // If remux is disabled or format is webm, skip transcoding
        if (!remuxEnabled || outputFormat === 'webm') {
          removeActiveDownload(downloadId);
          cleanupDownloadArtifacts({ stagingDir: entry.stagingDir });
          downloadJobMeta.set(downloadId, { filePath: webmPath, stagingDir: null, isLive: true });
          const size = fs.existsSync(webmPath) ? formatBytes(fs.statSync(webmPath).size) : formatBytes(entry.totalDownloaded);
          event.reply('download-complete', { downloadId, filePath: webmPath, fileName: path.basename(webmPath), size, format: 'WEBM' });
          return;
        }

        // Transcode WebM → MP4/MKV with H.264 + AAC
        const ext = outputFormat === 'mkv' ? '.mkv' : '.mp4';
        const outputPath = webmPath.replace(/\.webm$/i, ext);
        const ffmpegPath = getFfmpegPath();

        console.log(`[DOWNLOAD][CANVAS-REC] Remuxing: ${webmPath} → ${outputPath}`);

        // Show remuxing progress
        event.reply('download-progress', {
          downloadId,
          percent: 99,
          speed: '',
          downloaded: formatBytes(entry.totalDownloaded),
          total: 'Remuxing…',
          isMerging: true,
          isLive: true
        });

        try {
          await new Promise((resolve, reject) => {
            const args = [
              '-y',
              '-i', webmPath,
              '-c:v', 'libx264',
              '-preset', 'fast',
              '-crf', '18',
              '-c:a', 'aac',
              '-b:a', '192k',
              ...(ext === '.mp4' ? ['-movflags', '+faststart'] : []),
              outputPath
            ];

            const proc = spawn(ffmpegPath, args, {
              stdio: ['ignore', 'pipe', 'pipe'],
              detached: process.platform !== 'win32',
              windowsHide: true,
            });
            entry.ffmpegProcess = proc;
            let stderr = '';
            proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

            const safetyTimer = setTimeout(() => {
              killProcessTreeAsync(proc).catch(() => { });
            }, 300000);

            proc.on('close', (code) => {
              clearTimeout(safetyTimer);
              if (entry.ffmpegProcess === proc) entry.ffmpegProcess = null;
              if (code === 0 && fs.existsSync(outputPath)) {
                const outSize = fs.statSync(outputPath).size;
                if (outSize > 1024) {
                  // Delete the original webm
                  try { fs.unlinkSync(webmPath); } catch {}
                  resolve(outputPath);
                } else {
                  try { fs.unlinkSync(outputPath); } catch {}
                  reject(new Error('Remuxed file too small'));
                }
              } else {
                try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch {}
                reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-200)}`));
              }
            });

            proc.on('error', (err) => {
              clearTimeout(safetyTimer);
              if (entry.ffmpegProcess === proc) entry.ffmpegProcess = null;
              try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch {}
              reject(err);
            });
          });

          removeActiveDownload(downloadId);
          cleanupDownloadArtifacts({ stagingDir: entry.stagingDir });
          downloadJobMeta.set(downloadId, { filePath: outputPath, stagingDir: null, isLive: true });
          const size = fs.existsSync(outputPath) ? formatBytes(fs.statSync(outputPath).size) : 'unknown';
          event.reply('download-complete', { downloadId, filePath: outputPath, fileName: path.basename(outputPath), size, format: String(outputFormat || 'mp4').toUpperCase() });

        } catch (remuxErr) {
          console.warn(`[DOWNLOAD][CANVAS-REC] Remux failed, keeping WebM:`, remuxErr.message);
          removeActiveDownload(downloadId);
          cleanupDownloadArtifacts({ stagingDir: entry.stagingDir });
          downloadJobMeta.set(downloadId, { filePath: webmPath, stagingDir: null, isLive: true });
          // Fall back to the original WebM
          const size = fs.existsSync(webmPath) ? formatBytes(fs.statSync(webmPath).size) : formatBytes(entry.totalDownloaded);
          event.reply('download-complete', { downloadId, filePath: webmPath, fileName: path.basename(webmPath), size, format: 'WEBM' });
        }
      };

      try {
        if (entry.writeStream) {
          entry.writeStream.end();
          entry.writeStream.on('finish', () => {
            finalizeRecording(entry.filePath);
          });
        } else {
          finalizeRecording(entry.filePath);
        }
      } catch (err) {
        console.error(`[DOWNLOAD][CANVAS-REC] Done handler error:`, err);
        removeActiveDownload(downloadId);
        event.reply('download-error', { downloadId, message: `Recording finalization error: ${err.message}` });
      }
    });

    ipcMain.on('canvas-recording-error', (event, data) => {
      const downloadId = String(data?.downloadId || '');
      const message = String(data?.message || 'Canvas recording failed');
      const entry = activeDownloads.get(downloadId);

      console.error(`[DOWNLOAD][CANVAS-REC] Error: ${message}`);

      if (entry) {
        try { entry.writeStream?.destroy(); } catch {}
        try { if (entry.filePath && fs.existsSync(entry.filePath)) fs.unlinkSync(entry.filePath); } catch {}
        removeActiveDownload(downloadId);
      }

      event.reply('download-error', { downloadId, message });
    });
  }

  function cleanupDownloadsSync() {
    // Clear pending queued items
    downloadQueue.length = 0;

    // Synchronously kill all active download processes
    for (const [downloadId, entry] of activeDownloads.entries()) {
      try { entry.abortController?.abort(); } catch { }
      try { entry.downloader?.abort(); } catch { }
      if (Array.isArray(entry.threads)) {
        entry.threads.forEach((t) => { try { t.destroy(); } catch { } });
      }
      if (Array.isArray(entry.writeStreams)) {
        entry.writeStreams.forEach((s) => { try { s.end(); s.destroy(); } catch { } });
      }
      try { entry.request?.destroy(); } catch { }
      try { entry.writeStream?.destroy(); } catch { }
      try { entry.mergeStream?.destroy(); } catch { }

      if (entry.ytProcess) killProcessTreeSync(entry.ytProcess);
      if (entry.ffmpegProcess) killProcessTreeSync(entry.ffmpegProcess);
      if (entry.childProcesses && entry.childProcesses.size > 0) {
        for (const p of entry.childProcesses) killProcessTreeSync(p);
      }
      activeDownloads.delete(downloadId);
    }

    for (const proc of activeRemuxProcesses) {
      killProcessTreeSync(proc);
    }
    activeRemuxProcesses.clear();
  }

  return {
    registerDownloadIpcHandlers,
    cleanupDownloadsSync,
  };
}

module.exports = {
  createDownloadOrchestrator,
};
