const { app, BrowserWindow, ipcMain, session, dialog, net, components, shell } = require('electron');
const { installGlobalSafeFetch } = require('./safe-fetch.cjs');

// Bypass Node/Electron 44's built-in undici@7.29.0 HTTP/1 parser crash
// (AssertionError: assert(!this.paused) in Parser.finish / TLSSocket.onHttpSocketEnd)
// for all main-process callers (adblock-manager, live stream probe, third-party libs).
installGlobalSafeFetch();

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const {
  createPathAccessGuard,
  isInsideDir,
  TEXT_READ_EXTENSIONS,
} = require('./path-access-guard.cjs');
const {
  stripHeaderCaseInsensitive,
  stripUnsafeResponseHeaders,
  createLocalPlaylistHelpers,
} = require('./proxy/manifest-rewriter.cjs');
const { createMediaProxyServerController } = require('./proxy/media-proxy-server.cjs');
const { spawn, exec } = require('child_process');
const {
  getPickerDefaultPath,
  recordPickerSelection,
  inferPickerKey,
} = require('./picker-paths.cjs');
const { demuxerIntegration } = require('./local-media-demuxer.cjs');
const { getFfmpegPath, getFfprobePath } = require('../core/ffmpegPaths');
const createGoogleVideosModule = require('./googlevideos.com-main.cjs');
const { createSitePolicyHelpers } = require('./media-providers.cjs');
const createGenericCaptureHelpers = require('./generic-capture-main.cjs');
const { runFfprobe, extractStreamInfo, checkMseCompatibility, probeStreamParallel } = require('./stream-probe.cjs');
const streamRouteCache = require('./stream-route-cache.cjs');

const { createLocalVideoHelpers } = require('./local-media-demuxer.cjs');
// HLS MSE backend removed — Shaka Player handles segment loading internally
const { startStealthHider } = require('./stealth-hider.cjs');
const AdBlockManager = require('./adblock-manager.cjs');
const tlsPolicy = require('./tls-policy.cjs');

const pathAccessGuard = createPathAccessGuard();

// Allow media autoplay without requiring a user gesture, which is important
// for local files and programmatic source switches inside the player.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  tlsPolicy.handleElectronCertificateError({ event, webContents, url, error, certificate, callback });
});

// Hardware acceleration configuration
let isHwAccelEnabled = true;
try {
  const hwConfigPath = path.join(app.getPath('userData'), 'aether_hw_accel.json');
  if (fs.existsSync(hwConfigPath)) {
    const data = JSON.parse(fs.readFileSync(hwConfigPath, 'utf8'));
    if (data && typeof data.hardwareAcceleration === 'boolean') {
      isHwAccelEnabled = data.hardwareAcceleration;
    }
  }
} catch { }

if (!isHwAccelEnabled) {
  console.log('[MAIN] Hardware acceleration disabled by user preference');
  app.disableHardwareAcceleration();
} else {
  // Enable hardware-accelerated video decoding and proprietary codec support.
  // This enables HEVC/H.265, VP9, AV1 hardware decode on systems that support it.
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-zero-copy');
  app.commandLine.appendSwitch('enable-hardware-overlays', 'single-fullscreen,single-on-top,underlay');
  app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoEncoder,CanvasOopRasterization,PlatformHEVCDecoderSupport,PlatformHEVCEncoder');
}

// Force audio to run in the main process so screen sharing apps (Discord, Google Meet) can capture it when sharing a specific window
app.commandLine.appendSwitch('disable-features', 'AudioServiceOutOfProcess');

const DynamicDownloader = require('./aether-download-manager.cjs');
const {
  createDedicatedDownloadAgents,
  sanitizeDownloadHeaders,
  probeRemoteMediaMeta,
} = require('./download/network-tuning.cjs');
const { buildFastYtdlpDownloadFlags } = require('./download/ytdlp-speed-config.cjs');
const { setupCustomPip } = require('./picture-in-picture.cjs');
const { registerEncoderIPC, killAllEncoderProcesses } = require('./aether-media-encoder.cjs');
const { executeMultiTrackMkvDownload } = require('./multi-track-downloader.cjs');
const {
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
  remuxMediaToContainer,
} = require('./download-safety-helpers.cjs');
const { isStubOrErrorUrl } = require('./media-scoring-pipeline.cjs');

const playwrightBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH
  ? path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)
  : app.isPackaged
    ? path.join(process.resourcesPath, 'ms-playwright')
    : path.join(__dirname, '..', 'ms-playwright');

process.env.PLAYWRIGHT_BROWSERS_PATH = playwrightBrowsersPath;
console.log('Using Playwright browsers from:', process.env.PLAYWRIGHT_BROWSERS_PATH);

function getPlaywrightExecutablePath() {
  const isWin = process.platform === 'win32';
  const executableName = isWin ? 'chrome.exe' : (process.platform === 'darwin' ? 'Chromium.app/Contents/MacOS/Chromium' : 'chrome');

  if (!fs.existsSync(playwrightBrowsersPath)) return null;
  const dirs = fs.readdirSync(playwrightBrowsersPath);
  for (const dir of dirs) {
    if (dir.startsWith('chromium-')) {
      let candidate;
      if (isWin) {
        candidate = path.join(playwrightBrowsersPath, dir, 'chrome-win64', executableName);
        if (!fs.existsSync(candidate)) candidate = path.join(playwrightBrowsersPath, dir, 'chrome-win', executableName);
      } else if (process.platform === 'darwin') {
        candidate = path.join(playwrightBrowsersPath, dir, 'chrome-mac', executableName);
      } else {
        candidate = path.join(playwrightBrowsersPath, dir, 'chrome-linux', executableName);
      }
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

// Try to load playwright-extra with stealth plugin
let playwright;
let stealth;
try {
  const { chromium } = require('playwright-extra');
  stealth = require('puppeteer-extra-plugin-stealth')();
  chromium.use(stealth);
  playwright = { chromium };
  console.log('Playwright-extra with stealth loaded');
} catch {
  console.log('Playwright-extra not installed – falling back to basic playwright');
  try {
    playwright = require('playwright');
  } catch {
    console.log('Playwright not installed – skipping browser fallback');
  }
}

// Dynamically resolve yt-dlp path via the manager module.
// Checks: userData/bin (auto-updated) -> resourcesPath/bin (bundled) -> project bin/ -> PATH
const ytDlpManager = require('./yt-dlp-manager.cjs');

console.log('Initial yt-dlp resolved path:', ytDlpManager.resolveYtDlpPath());

const getActiveYtDlpPath = async () => {
  return ytDlpManager.ensureYtDlp({ autoUpdate: false });
};

// Kick off background update check & periodic scheduler (every 6h) after app is ready
app.whenReady().then(() => {
  ytDlpManager.ensureYtDlp({ autoUpdate: true })
    .then(() => ytDlpManager.startUpdateScheduler())
    .catch(() => {});
});

/**
 * Robustly kills a process tree.
 * On Windows, uses taskkill /F /T /PID; on POSIX, kills the process group (-pid).
 */
function killProcessTree(proc) {
  return killProcessTreeAsync(proc, 400);
}

const activeRemuxProcesses = new Set();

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


const PRIMARY_FORMAT = 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
const STANDARD_HEIGHTS = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144];
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const sitePolicyHelpers = createSitePolicyHelpers({
  DESKTOP_USER_AGENT,
  PRIMARY_FORMAT,
  jsRuntime: () => ytDlpManager.resolveJsRuntimeArg(),
  cookiesFilePath: () => {
    const userBin = ytDlpManager.getUserBinDir();
    return userBin ? path.join(path.dirname(userBin), 'cookies.txt') : null;
  },
});

const {
  getExtractorProfiles,
  classifyYtdlpError
} = sitePolicyHelpers;

let youtubeSession = {
  sessionId: null,
  videoId: null,
  title: '',
  bestAudioUrl: null,
  qualities: [],
  qualityMap: {},
  pageUrl: null,   // original YouTube watch URL — needed for POT resolution
};

// Module-scoped registries so `before-quit` and `relaunch-app` can always clean up
// active downloads, queued jobs, and session snapshots regardless of window closures.
const activeDownloads = new Map();
const downloadQueue = [];
let maxConcurrentDownloads = 3;
const downloadJobMeta = new Map();
const downloadSessionSnapshots = new Map();
const youtubeSessionSnapshots = new Map();
const MAX_CACHED_SESSION_SNAPSHOTS = 20;

const createYoutubeSessionSnapshot = (sessionObj, pageUrl = null) => {
  if (!sessionObj) return null;
  const effectivePageUrl = pageUrl || sessionObj.pageUrl || null;
  const videoId = sessionObj.videoId || extractYoutubeVideoId(effectivePageUrl) || null;
  let clonedRawData = null;
  if (sessionObj.rawData) {
    try {
      clonedRawData = JSON.parse(JSON.stringify(sessionObj.rawData));
    } catch {
      clonedRawData = sessionObj.rawData;
    }
  }
  const clonedQualities = Array.isArray(sessionObj.qualities)
    ? sessionObj.qualities.map((q) => ({ ...q }))
    : [];
  const clonedAudioTracks = Array.isArray(sessionObj.audioTracks)
    ? sessionObj.audioTracks.map((t) => ({
        ...t,
        altFormatIds: Array.isArray(t.altFormatIds) ? [...t.altFormatIds] : undefined,
      }))
    : [];
  return {
    sessionId: sessionObj.sessionId || `yt-${Date.now().toString(36)}`,
    videoId,
    pageUrl: effectivePageUrl,
    title: sessionObj.title || '',
    duration: Number(sessionObj.duration || 0),
    qualities: clonedQualities,
    audioTracks: clonedAudioTracks,
    rawData: clonedRawData,
  };
};

const cacheYoutubeSessionSnapshot = (snapshot) => {
  if (!snapshot) return;
  const keys = [
    snapshot.sessionId ? `sid:${snapshot.sessionId}` : null,
    snapshot.videoId ? `vid:${snapshot.videoId}` : null,
    snapshot.pageUrl ? `url:${snapshot.pageUrl}` : null,
  ].filter(Boolean);

  for (const key of keys) {
    youtubeSessionSnapshots.delete(key);
    youtubeSessionSnapshots.set(key, snapshot);
  }

  while (youtubeSessionSnapshots.size > MAX_CACHED_SESSION_SNAPSHOTS * 3) {
    const oldestKey = youtubeSessionSnapshots.keys().next().value;
    if (!oldestKey) break;
    youtubeSessionSnapshots.delete(oldestKey);
  }
};

const setActiveYoutubeSession = (builtSession, pageUrl) => {
  youtubeSession = builtSession;
  youtubeSession.pageUrl = pageUrl;
  if (!youtubeSession.videoId) {
    youtubeSession.videoId = extractYoutubeVideoId(pageUrl);
  }
  const snapshot = createYoutubeSessionSnapshot(youtubeSession, pageUrl);
  if (snapshot) {
    cacheYoutubeSessionSnapshot(snapshot);
  }
  return snapshot;
};

const resolveSessionSnapshotForDownload = (downloadId, pageUrl, rawUrl) => {
  if (downloadId && downloadSessionSnapshots.has(downloadId)) {
    return downloadSessionSnapshots.get(downloadId);
  }

  const targetVideoId = extractYoutubeVideoId(pageUrl) || extractYoutubeVideoId(rawUrl);

  if (youtubeSession?.rawData) {
    const activeVid = youtubeSession.videoId || extractYoutubeVideoId(youtubeSession.pageUrl);
    const matchesActiveById = Boolean(targetVideoId && activeVid && targetVideoId === activeVid);
    const matchesActiveByUrl = Boolean(pageUrl && youtubeSession.pageUrl && pageUrl === youtubeSession.pageUrl);
    if (matchesActiveById || matchesActiveByUrl) {
      const snap = createYoutubeSessionSnapshot(youtubeSession, pageUrl || youtubeSession.pageUrl);
      if (snap && downloadId) {
        downloadSessionSnapshots.set(downloadId, snap);
      }
      return snap;
    }
  }

  if (targetVideoId && youtubeSessionSnapshots.has(`vid:${targetVideoId}`)) {
    const snap = youtubeSessionSnapshots.get(`vid:${targetVideoId}`);
    if (downloadId) downloadSessionSnapshots.set(downloadId, snap);
    return snap;
  }
  if (pageUrl && youtubeSessionSnapshots.has(`url:${pageUrl}`)) {
    const snap = youtubeSessionSnapshots.get(`url:${pageUrl}`);
    if (downloadId) downloadSessionSnapshots.set(downloadId, snap);
    return snap;
  }

  return null;
};

// In-flight POT resolution promises keyed by `${videoId}:${audioTrackId}`, so rapid
// double-clicks share work without cross-contaminating different videos.
const potResolutionInFlight = new Map();

let mediaProxyServer = null;
let mediaProxyBaseUrl = null;
let mediaServerOrigin = null;
// hlsMseBackend removed — Shaka Player handles segment loading internally

const proxyRequestHeaderStore = new Map();

const genericPlaywrightCache = new Map();               // cache for generic webpage extraction

const proxyHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 24, timeout: 0 });
const proxyHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 24, timeout: 0, rejectUnauthorized: true });
const optInProxyHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16, timeout: 0, rejectUnauthorized: false });

function getProxyAgentForUrl(targetUrl) {
  const urlObj = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  if (urlObj.protocol === 'http:') return proxyHttpAgent;
  return tlsPolicy.isHostAllowed(urlObj.href) ? optInProxyHttpsAgent : proxyHttpsAgent;
}

function loadOptionalProxyAgent(moduleName, exportName) {
  try {
    const mod = require(moduleName);
    return mod?.[exportName] || mod?.default || (typeof mod === 'function' ? mod : null);
  } catch (err) {
    console.warn(`[DOWNLOAD] Proxy module "${moduleName}" unavailable:`, err.message);
    return null;
  }
}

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
const demuxTempDir = path.join(require('os').tmpdir(), 'aether-player-demux');
const adBlockManager = new AdBlockManager(app.getPath('userData'));

// Chromium blocks a list of unsafe ports (for example 2049), so the local
// media proxy must bind only to explicitly safe localhost ports.
const SAFE_MEDIA_PROXY_PORTS = [18652, 18653, 18654, 18655, 18656, 18657, 18658, 18659];



// Helper to filter out hop-by-hop headers
const hopByHopHeaders = [
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host'
];
function filterHopByHop(headers) {
  const result = { ...headers };
  for (const h of hopByHopHeaders) {
    delete result[h];
  }
  return result;
}

const scoreByQuality = (a, b) => {
  const aHeight = Number(a?.height || 0);
  const bHeight = Number(b?.height || 0);
  if (bHeight !== aHeight) return bHeight - aHeight;

  const aFps = Number(a?.fps || 0);
  const bFps = Number(b?.fps || 0);
  if (bFps !== aFps) return bFps - aFps;

  return Number(b?.tbr || 0) - Number(a?.tbr || 0);
};

const getNormalizedHeight = (format) => {
  const note = String(format?.format_note || format?.resolution || '').toLowerCase();
  const noteP = note.match(/(\d{3,4})p/);
  const noteRes = note.match(/(\d{3,4})x(\d{3,4})/);
  const width = Number(format?.width || 0);
  const height = Number(format?.height || 0);

  const rawHeight =
    (noteP ? Number(noteP[1]) : 0) ||
    (noteRes ? Math.min(Number(noteRes[1]), Number(noteRes[2])) : 0) ||
    (width > 0 && height > 0 ? Math.min(width, height) : 0) ||
    height;

  if (rawHeight <= 0) return 0;
  const nearest = STANDARD_HEIGHTS.find((value) => Math.abs(rawHeight - value) <= 140);
  return nearest || rawHeight;
};

const makeQualityLabel = (format) => {
  if (!format) return 'undefined';
  const height = getNormalizedHeight(format);
  const fps = Number(format?.fps || 0);
  const fpsText = (fps && fps >= 50) ? ` ${Math.round(fps)}fps` : '';
  if (!height) return `undefined${fpsText}`;
  return `${height}p${fpsText}`;
};

const getFormatId = (format) => {
  const explicitId = String(format?.format_id || '').trim();
  if (explicitId) return explicitId;

  const height = getNormalizedHeight(format) || 'auto';
  const fps = Math.round(Number(format?.fps || 0));
  const ext = String(format?.ext || 'unknown');
  const abr = Math.round(Number(format?.abr || 0));
  const tbr = Math.round(Number(format?.tbr || 0));
  return `${height}-${fps}-${ext}-${abr}-${tbr}`;
};

const isSupportedVideoCodec = (codec) => {
  const value = String(codec || '').toLowerCase();
  if (!value || value === 'none') return false;
  return (
    value.startsWith('avc1') || value.includes('h264') ||
    value.startsWith('hev1') || value.startsWith('hvc1') ||
    value.includes('h265') || value.includes('hevc')
  );
};

const isExtendedVideoCodec = (codec) => {
  const value = String(codec || '').toLowerCase();
  if (!value || value === 'none') return false;
  return (
    value.startsWith('avc1') ||
    value.includes('h264') ||
    value.startsWith('hev1') || value.startsWith('hvc1') ||
    value.includes('h265') || value.includes('hevc') ||
    value.startsWith('vp9') ||
    value.startsWith('vp09') ||
    value.startsWith('vp8') || value.startsWith('vp08') ||
    value.startsWith('av01') ||
    value.includes('theora') ||
    value.includes('mpeg4') || value.includes('mp4v') ||
    value.includes('mpeg2') || value.includes('mpeg1')
  );
};

const isSupportedAudioCodec = (codec) => {
  const value = String(codec || '').toLowerCase();
  if (!value || value === 'none') return false;
  return (
    value.startsWith('mp4a') || value.includes('aac') ||
    value.includes('opus') || value.includes('vorbis') ||
    value.includes('flac') || value.includes('mp3') || value.includes('mp4a') ||
    value.includes('pcm')
  );
};

const isDirectHttpProtocol = (protocol) => {
  const value = String(protocol || '').toLowerCase();
  if (!value) return false;
  // Exclude manifest protocols – they are handled separately
  if (value.includes('m3u8') || value.includes('dash') || value.includes('ism')) return false;
  return value.includes('http');
};

const isHlsProtocol = (protocol) => String(protocol || '').toLowerCase().includes('m3u8');
const isDashProtocol = (protocol) => String(protocol || '').toLowerCase().includes('mpd');
const isDirectBinaryMediaPath = (value) => /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m4a|aac|ts|m4s)(?:\/)?(?:$|\?|#)/i.test(String(value || '').toLowerCase());







const pickSafeProxyHeaders = (headers) => {
  if (!headers || typeof headers !== 'object') return null;

  const result = {};
  const allowed = [
    'user-agent',
    'referer',
    'origin',
    'cookie',
    'authorization',
    'accept-language',
    'accept',
    'range'
  ];

  Object.entries(headers).forEach(([key, value]) => {
    if (!key || value == null) return;
    const normalizedKey = String(key).toLowerCase();
    if (!allowed.includes(normalizedKey) && !normalizedKey.startsWith('x-')) return;
    result[normalizedKey] = String(value);
  });

  return Object.keys(result).length > 0 ? result : null;
};

const createProxyRequestId = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const storeProxyHeaders = (headers) => {
  const safeHeaders = pickSafeProxyHeaders(headers);
  if (!safeHeaders) return null;

  const id = createProxyRequestId();
  proxyRequestHeaderStore.set(id, {
    headers: safeHeaders,
    expiresAt: Date.now() + 6 * 60 * 60 * 1000 // Increased to 6 hours for long pauses
  });
  return id;
};

const mergeProxyHeaders = (...headerValues) => {
  const merged = {};

  headerValues
    .filter((headers) => headers && typeof headers === 'object')
    .forEach((headers) => {
      Object.entries(headers).forEach(([key, value]) => {
        if (!key || value == null) return;
        merged[String(key).toLowerCase()] = String(value);
      });
    });

  const safe = pickSafeProxyHeaders(merged);
  return safe && Object.keys(safe).length > 0 ? safe : null;
};

const buildProxyHeadersWithCookies = (baseHeaders, cookieString) => {
  const normalizedCookie = String(cookieString || '').trim();
  if (!normalizedCookie) return pickSafeProxyHeaders(baseHeaders) || null;
  return mergeProxyHeaders(baseHeaders, {
    cookie: normalizedCookie
  });
};

const isLikelyAv1Url = (rawUrl) => /(?:^|[\/_\-.,])(?:av1|av01)(?:[\/_\-.,]|$)/i.test(String(rawUrl || ''));
const isLikelyManifestUrl = (rawUrl) => /\.(m3u8|mpd)(?:\/)?(?:$|\?|#)/i.test(String(rawUrl || '')) || /media=hls/i.test(String(rawUrl || ''));
const isLikelyDirectMp4Url = (rawUrl) => /\.mp4(?:\/)?(?:$|\?|#)/i.test(String(rawUrl || ''));

/**
 * Pick the best URL to auto-play from Playwright capture results.
 * Strategy: prefer 1080p > 720p > primary (the URL actually playing).
 * All qualities are still passed to the frontend for user switching.
 */
const pickPreferredPlayableUrlFromPlaywrightResult = (playwrightResult) => {
  const primaryUrl = String(playwrightResult?.url || '').trim();
  const primaryHeaders = playwrightResult?.proxyHeaders || null;
  const qualities = Array.isArray(playwrightResult?.qualities) ? playwrightResult.qualities : [];

  if (!primaryUrl || isStubOrErrorUrl(primaryUrl)) return null;

  // Parse quality label to get resolution number
  const getRes = (label) => {
    const text = String(label || '').toLowerCase();
    if (!text) return 0;
    if (/2160p|\b4k\b|\buhd\b/.test(text)) return 2160;
    if (/1440p|\b2k\b|\bqhd\b/.test(text)) return 1440;
    if (/1080p|\bfhd\b/.test(text)) return 1080;
    const match = text.match(/(?:^|[^a-z0-9])(\d{3,4})\s*p(?:\b|[^a-z0-9])/);
    const n = match ? parseInt(match[1], 10) : 0;
    return (n >= 144 && n <= 4320 && n !== 264 && n !== 265) ? n : 0;
  };

  // Find a quality entry by resolution, preferring 1080p > 720p > highest (and non-AV1 over AV1)
  const withRes = qualities
    .map(q => {
      const url = String(q?.value || q?.videoUrl || q?.url || '').trim();
      return {
        url,
        label: String(q?.label || ''),
        res: getRes(q?.label),
        isAv1: isLikelyAv1Url(url) || /\bav1\b/i.test(String(q?.label || '')),
        isManifest: isLikelyManifestUrl(url),
        headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[url]) || primaryHeaders
      };
    })
    .filter(q => q.url && q.res > 0)
    .sort((a, b) => (b.res - a.res) || (Number(a.isAv1) - Number(b.isAv1)) || (Number(b.isManifest) - Number(a.isManifest)));

  if (withRes.length > 0) {
    const p1080 = withRes.find(q => q.res === 1080);
    if (p1080) {
      console.log(`[PICK-PREFERRED] Selected ${p1080.label} (1080p) from ${qualities.length} qualities`);
      return { url: p1080.url, source: p1080.label, headers: p1080.headers };
    }
    const p720 = withRes.find(q => q.res === 720);
    if (p720) {
      console.log(`[PICK-PREFERRED] Selected ${p720.label} (720p) from ${qualities.length} qualities`);
      return { url: p720.url, source: p720.label, headers: p720.headers };
    }
    // Never downgrade a primary ABR master manifest (which may contain 720p/1080p+ variants)
    // to a low-resolution progressive fallback (< 720p, such as 480p.mp4).
    const maxConcreteRes = withRes[0].res;
    if (maxConcreteRes < 720 && isLikelyManifestUrl(primaryUrl)) {
      const matchingPrimaryManifest = qualities.find(q => String(q?.value || q?.videoUrl || q?.url || '').trim() === primaryUrl);
      console.log(`[PICK-PREFERRED] Keeping ABR manifest (${matchingPrimaryManifest?.label || 'primary'}) over sub-720p fallback (${withRes[0].label})`);
      return {
        url: primaryUrl,
        source: matchingPrimaryManifest?.label || 'primary',
        headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[primaryUrl]) || primaryHeaders
      };
    }
    // Fall back to highest resolution
    console.log(`[PICK-PREFERRED] Selected ${withRes[0].label} (${withRes[0].res}p) from ${qualities.length} qualities`);
    return { url: withRes[0].url, source: withRes[0].label, headers: withRes[0].headers };
  }

  // No concrete resolution labels — check if primaryUrl is in qualities (e.g. Auto ABR master)
  const matchingPrimary = qualities.find(q => String(q?.value || q?.videoUrl || q?.url || '').trim() === primaryUrl);
  if (matchingPrimary) {
    const mUrl = String(matchingPrimary.value || matchingPrimary.videoUrl || matchingPrimary.url || '').trim();
    console.log(`[PICK-PREFERRED] Selected ${matchingPrimary.label || 'primary'} from ${qualities.length} qualities`);
    return {
      url: mUrl,
      source: matchingPrimary.label || 'primary',
      headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[mUrl]) || primaryHeaders
    };
  }

  // No labeled qualities — use the primary URL
  console.log(`[PICK-PREFERRED] Using primary URL (no quality labels found)`);
  return { url: primaryUrl, source: 'primary', headers: primaryHeaders };
};

const getStoredProxyHeaders = (id) => {
  if (!id) return null;
  const entry = proxyRequestHeaderStore.get(id);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    proxyRequestHeaderStore.delete(id);
    return null;
  }
  // Sliding expiration: Extend life by another 2 hours on every use
  entry.expiresAt = Date.now() + 2 * 60 * 60 * 1000;
  return entry.headers;
};

const withTimeout = (promise, timeoutMs, message) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message || 'Operation timed out')), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });

const cleanupDemuxTempFiles = () => {
  try {
    if (fs.existsSync(demuxTempDir)) {
      fs.rmSync(demuxTempDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.warn('Failed to clean demux temp files:', error?.message || error);
  }
};

const listenOnSafeLocalPort = async (server, host = '127.0.0.1') => {
  let lastError = null;

  for (const port of SAFE_MEDIA_PROXY_PORTS) {
    try {
      await new Promise((resolve, reject) => {
        const handleError = (error) => {
          server.off('listening', handleListening);
          reject(error);
        };
        const handleListening = () => {
          server.off('error', handleError);
          resolve();
        };

        server.once('error', handleError);
        server.once('listening', handleListening);
        server.listen(port, host);
      });

      return port;
    } catch (error) {
      lastError = error;
      if (server.listening) {
        await new Promise((resolve) => server.close(resolve));
      }
    }
  }

  throw lastError || new Error('Unable to bind media proxy to a safe local port');
};

const parsePotentialJsonOutput = (rawValue) => {
  const text = String(rawValue || '').trim();
  if (!text) return null;

  const candidates = [];
  candidates.push(text);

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
      // Try the next candidate.
    }
  }

  return null;
};


let currentExtractionSessionId = 0;
const globalYtdlpExtractionProcesses = new Set();

function abortActiveYtdlpExtractions() {
  currentExtractionSessionId++;
  console.log('[YTDLP] Aborting previous active yt-dlp extraction session due to new request');
  for (const p of globalYtdlpExtractionProcesses) {
    try { killProcessTree(p); } catch (e) { }
  }
  globalYtdlpExtractionProcesses.clear();
}

const extractWithRetries = async (url, customReferer) => {
  const profiles = getExtractorProfiles(url);
  let lastError = null;
  let lastErrClass = null;
  const sessionId = currentExtractionSessionId;

  const runAttempt = async (profile) => {
    if (sessionId !== currentExtractionSessionId) throw new Error('Capture aborted by new request');
    console.log(`YT-DLP attempt: ${profile.name}`);
    // Inject custom referer if provided (overrides the default URL-derived referer)
    const finalOptions = customReferer
      ? { ...profile.options, referer: customReferer }
      : profile.options;

    let spawnedProc = null;
    try {
      return await ytDlpManager.runYtDlpJson(url, finalOptions, {
        timeoutMs: 45000,
        onSpawn: (proc) => {
          spawnedProc = proc;
          globalYtdlpExtractionProcesses.add(proc);
        },
      });
    } finally {
      if (spawnedProc) {
        globalYtdlpExtractionProcesses.delete(spawnedProc);
      }
    }
  };

  for (let i = 0; i < profiles.length; i++) {
    const profile = profiles[i];
    if (i > 0 && lastErrClass && typeof profile.retryWhen === 'function') {
      if (!profile.retryWhen(lastErrClass)) {
        continue;
      }
    }
    try {
      return await runAttempt(profile);
    } catch (error) {
      if (sessionId !== currentExtractionSessionId) throw new Error('Capture aborted by new request');
      lastError = error;
      const fullErrText = `${error?.stderr || ''}\n${error?.message || ''}`;
      lastErrClass = classifyYtdlpError(fullErrText);
      if (lastErrClass.isRateLimit) {
        lastError.isRateLimit = true;
      }
      const stderrLine = String(error?.stderr || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('ERROR:')) || String(error?.stderr || '').split(/\r?\n/)[0];
      const reason = stderrLine || String(error?.message || 'unknown error');
      console.warn(`YT-DLP attempt failed (${profile.name}): ${reason}`);

      if (lastErrClass.isFatalUnavailable) {
        break;
      }
      if (lastErrClass.isRateLimit && i > 0) {
        break;
      }
    }
  }

  // Self-heal: if extraction failed due to non-fatal extractor breakage and a newer yt-dlp release exists, update and retry once
  if (sessionId === currentExtractionSessionId && lastErrClass && !lastErrClass.isFatalUnavailable && !lastErrClass.isRateLimit) {
    try {
      const upd = await ytDlpManager.triggerImmediateUpdate();
      if (upd?.updated && !upd?.pending && sessionId === currentExtractionSessionId) {
        console.log(`[YTDLP] Retrying extraction after auto-update to ${upd.version}`);
        return await runAttempt(profiles[0]);
      }
    } catch { }
  }

  throw lastError;
};

const scoreYoutubeExtractionOutput = (output) => {
  const formats = Array.isArray(output?.formats) ? output.formats : [];
  const playableVideoFormats = formats.filter(
    (format) =>
      !!format?.url &&
      format.vcodec &&
      format.vcodec !== 'none' &&
      typeof format.protocol === 'string' &&
      (isDirectHttpProtocol(format.protocol) || isHlsProtocol(format.protocol) || isDashProtocol(format.protocol)) &&
      (isSupportedVideoCodec(format.vcodec) || isExtendedVideoCodec(format.vcodec))
  );

  const heights = Array.from(
    new Set(playableVideoFormats.map((format) => getNormalizedHeight(format)).filter((value) => value > 0))
  ).sort((a, b) => b - a);

  return {
    maxHeight: heights[0] || 0,
    heightCount: heights.length,
    formatCount: playableVideoFormats.length,
    avcCount: playableVideoFormats.filter((format) => isSupportedVideoCodec(format.vcodec)).length,
    extendedCount: playableVideoFormats.filter((format) => isExtendedVideoCodec(format.vcodec)).length,
    muxedCount: playableVideoFormats.filter((format) => format.acodec && format.acodec !== 'none').length,
    adaptiveCount: playableVideoFormats.filter((format) => !format.acodec || format.acodec === 'none').length,
    smoothCount: playableVideoFormats.filter((format) => !format.fps || Number(format.fps) <= 30).length,
    labels: heights.map((height) => `${height}p`)
  };
};

const compareYoutubeExtractionScores = (left, right) => {
  const a = left || {};
  const b = right || {};
  const keys = [
    'maxHeight',
    'heightCount',
    'formatCount',
    'avcCount',
    'adaptiveCount',
    'muxedCount',
    'smoothCount',
    'extendedCount'
  ];

  for (const key of keys) {
    const diff = Number(a[key] || 0) - Number(b[key] || 0);
    if (diff !== 0) return diff;
  }

  return 0;
};

const extractYoutubeInfo = async (url) => {
  const output = await extractWithRetries(url);
  const score = scoreYoutubeExtractionOutput(output);
  console.log(
    `YouTube profile summary (windows-generic): max=${score.maxHeight || 0}p heights=${score.labels.join(', ') || 'none'} formats=${score.formatCount}`
  );
  return output;
};

const pickMediaNode = (output) => {
  if (!output || typeof output !== 'object') return output;
  if (!Array.isArray(output.entries)) return output;

  const firstEntry = output.entries.find((entry) => entry && typeof entry === 'object');
  if (!firstEntry) return output;

  return {
    ...firstEntry,
    title: firstEntry.title || output.title || 'Online Video'
  };
};

// =======================================================================
//  Google Videos module (YouTube + Google Drive logic)
// =======================================================================
const googleVideosModule = createGoogleVideosModule({
  DESKTOP_USER_AGENT,
  STANDARD_HEIGHTS,
  scoreByQuality,
  getNormalizedHeight,
  makeQualityLabel,
  getFormatId,
  isSupportedVideoCodec,
  isExtendedVideoCodec,
  isSupportedAudioCodec,
  isDirectHttpProtocol,
  pickMediaNode,
  pickSafeProxyHeaders,
});
const {
  buildYoutubeSession,
  generateYoutubeDashMpd,
  parseYoutubeiPlayerResponse,
  isMissingPotFormat,
  isDriveMediaHost,
  isDriveLikeUrl,
  isDrivePlaybackLike,
  extractDriveIdFromUrl,
  getDriveFallbackUrl,
  isDriveRequest,
  buildDriveStreamPayload,
  buildDriveQualities,
} = googleVideosModule;
// MODIFIED: include .mpd as a playable media extension
const isLikelyDirectMediaUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const pathname = parsed.pathname.toLowerCase();
    const mimeType = String(parsed.searchParams.get('mime') || '').toLowerCase();
    return (
      /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m3u8|mpd)(?:\/)?$/i.test(pathname) ||
      mimeType.startsWith('video/') ||
      mimeType.includes('mpegurl') ||
      mimeType.includes('dash') ||
      mimeType.includes('mpd')
    );
  } catch {
    return false;
  }
};

const YTDLP_SUPPORTED_KEYWORDS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
];

const isYtdlpSupportedSiteUrl = (url) => {
  const lowerUrl = String(url || '').toLowerCase();
  // Exclude Google Drive URLs so they continue to go through the dedicated Google Drive extraction logic first
  if (lowerUrl.includes('drive.google.com') || lowerUrl.includes('drive.usercontent.google.com') || lowerUrl.includes('.c.drive.google.com')) {
    return false;
  }
  try {
    const parsed = new URL(lowerUrl);
    return YTDLP_SUPPORTED_KEYWORDS.some(kw => parsed.hostname === kw || parsed.hostname.endsWith('.' + kw));
  } catch (e) {
    return YTDLP_SUPPORTED_KEYWORDS.some(kw => lowerUrl.includes(kw));
  }
};

const buildOnlineQualities = (rawOutput) => {
  const output = pickMediaNode(rawOutput);
  const rawFormats = Array.isArray(output?.formats) ? output.formats : [];
  const formats = rawFormats.filter((f) => f?.url && !isStubOrErrorUrl(f.url));
  const qualities = [];
  const seenUrls = new Set();

  const addQuality = (label, url, audioUrl, formatName) => {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    qualities.push({
      label,
      value: url,
      videoUrl: url,
      audioUrl: audioUrl || null,
      format: formatName
    });
  };

  const manifests = formats.filter(
    (f) => f.url && (isHlsProtocol(f.protocol) || isDashProtocol(f.protocol))
  );

  const masterManifest = manifests.find(f => !f.height && !f.vcodec || f.format_id?.includes('manifest') || f.url.includes('master'));
  if (masterManifest) {
    const formatName = isHlsProtocol(masterManifest.protocol) ? 'HLS' : 'DASH';
    addQuality('Auto', masterManifest.url, null, formatName);
  }

  const progressive = formats.filter(
    (f) => f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && isDirectHttpProtocol(f.protocol)
  );
  progressive.sort((a, b) => (b.height || 0) - (a.height || 0));

  for (const f of progressive) {
    const label = f.height ? `${f.height}p` : (f.format_note || 'Source');
    const formatName = f.ext ? f.ext.toUpperCase() : 'AVC';
    addQuality(label, f.url, null, formatName);
  }

  const videoOnly = formats.filter(
    (f) => f.url && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none') && isDirectHttpProtocol(f.protocol)
  );
  const audioOnly = formats.filter(
    (f) => f.url && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none') && isDirectHttpProtocol(f.protocol)
  );

  if (videoOnly.length > 0) {
    videoOnly.sort((a, b) => (b.height || 0) - (a.height || 0));
    audioOnly.sort((a, b) => (b.abr || 0) - (a.abr || 0));
    const bestAudio = audioOnly[0] || null;

    for (const f of videoOnly) {
      const label = f.height ? `${f.height}p` : (f.format_note || 'Video');
      const formatName = f.ext ? f.ext.toUpperCase() : 'AVC';
      addQuality(label, f.url, bestAudio?.url || null, formatName);
    }
  }

  const hlsStreams = formats.filter(
    (f) => f.url && f.vcodec && f.vcodec !== 'none' && isHlsProtocol(f.protocol)
  );
  hlsStreams.sort((a, b) => (b.height || 0) - (a.height || 0));
  for (const f of hlsStreams) {
    const label = f.height ? `${f.height}p` : (f.format_note || 'HLS');
    addQuality(label, f.url, null, 'HLS');
  }

  if (qualities.length === 0 && output?.url && !isStubOrErrorUrl(output.url)) {
    const isManifest = isLikelyManifestUrl(output.url);
    addQuality('Default', output.url, null, isManifest ? 'HLS' : 'WEB');
  }

  return qualities;
};

const syncPayloadSelectionWithQualities = (payload, proxiedQualities) => {
  if (!payload || !Array.isArray(proxiedQualities) || proxiedQualities.length === 0) return;
  const matched = proxiedQualities.find((entry) => {
    const v = entry.value || entry.videoUrl;
    return v && v === payload.url;
  });
  const chosen = matched || proxiedQualities[0];
  const chosenUrl = chosen.value || chosen.videoUrl || null;
  if (chosenUrl) {
    payload.url = chosenUrl;
    payload.selectedQuality = chosenUrl;
    if (chosen.audioUrl !== undefined && chosen.audioUrl !== null) {
      payload.audioUrl = chosen.audioUrl;
    }
    if (chosen.format) {
      payload.format = chosen.format;
    }
  }
};

// MODIFIED: also accept DASH manifests as playable streams
const buildOnlineStreamPayload = (rawOutput) => {
  const output = pickMediaNode(rawOutput);
  const rawFormats = Array.isArray(output?.formats) ? output.formats : [];
  const formats = rawFormats.filter((f) => f?.url && !isStubOrErrorUrl(f.url));

  // First, try to find any format that is a manifest (HLS or DASH) – those are playable via the proxy
  const manifestFormat = formats.find(
    (format) =>
      !!format?.url &&
      (isHlsProtocol(format.protocol) || isDashProtocol(format.protocol))
  );
  if (manifestFormat?.url) {
    return {
      url: manifestFormat.url,
      audioUrl: null,
      title: output?.title || 'Online Video',
      format: isHlsProtocol(manifestFormat.protocol) ? 'HLS' : 'DASH',
      proxyHeaders: pickSafeProxyHeaders(manifestFormat.http_headers || output?.http_headers)
    };
  }

  const supportedFormats = formats.filter(
    (format) =>
      isSupportedVideoCodec(format?.vcodec) &&
      (!format?.acodec || format.acodec === 'none' || isSupportedAudioCodec(format.acodec))
  );

  const formatPool = supportedFormats.length > 0 ? supportedFormats : formats;

  const progressiveMp4 =
    formatPool
      .filter(
        (format) =>
          !!format?.url &&
          format.ext === 'mp4' &&
          format.vcodec &&
          format.vcodec !== 'none' &&
          format.acodec &&
          format.acodec !== 'none' &&
          typeof format.protocol === 'string' &&
          isDirectHttpProtocol(format.protocol)
      )
      .sort(scoreByQuality)[0] || null;

  if (progressiveMp4?.url) {
    return {
      url: progressiveMp4.url,
      audioUrl: null,
      title: output?.title || 'Online Video',
      format: 'AVC',
      proxyHeaders: pickSafeProxyHeaders(progressiveMp4.http_headers || output?.http_headers)
    };
  }

  const videoOnlyMp4 =
    formatPool
      .filter(
        (format) =>
          !!format?.url &&
          format.ext === 'mp4' &&
          format.vcodec &&
          format.vcodec !== 'none' &&
          (!format.acodec || format.acodec === 'none') &&
          typeof format.protocol === 'string' &&
          isDirectHttpProtocol(format.protocol)
      )
      .sort(scoreByQuality)[0] || null;

  const audioOnly =
    formats
      .filter(
        (format) =>
          !!format?.url &&
          format.vcodec === 'none' &&
          format.acodec &&
          format.acodec !== 'none' &&
          (format.ext === 'm4a' || format.ext === 'mp4' || format.ext === 'webm') &&
          typeof format.protocol === 'string' &&
          isDirectHttpProtocol(format.protocol)
      )
      .sort((a, b) => Number(b?.abr || 0) - Number(a?.abr || 0))[0] || null;

  if (videoOnlyMp4?.url) {
    return {
      url: videoOnlyMp4.url,
      audioUrl: audioOnly?.url || null,
      title: output?.title || 'Online Video',
      format: 'AVC',
      proxyHeaders: pickSafeProxyHeaders(videoOnlyMp4.http_headers || output?.http_headers),
      audioProxyHeaders: pickSafeProxyHeaders(audioOnly?.http_headers || output?.http_headers)
    };
  }

  const hlsVideo =
    formats
      .filter(
        (format) =>
          !!format?.url &&
          format.vcodec &&
          format.vcodec !== 'none' &&
          typeof format.protocol === 'string' &&
          isHlsProtocol(format.protocol)
      )
      .sort(scoreByQuality)[0] || null;

  if (hlsVideo?.url) {
    return {
      url: hlsVideo.url,
      audioUrl: null,
      title: output?.title || 'Online Video',
      format: 'HLS',
      proxyHeaders: pickSafeProxyHeaders(hlsVideo.http_headers || output?.http_headers)
    };
  }

  if (Array.isArray(output?.requested_formats) && output.requested_formats.length > 0) {
    const videoFormat = output.requested_formats.find(
      (format) => format.vcodec !== 'none' && format.url && isDirectHttpProtocol(format.protocol)
    );
    const audioFormat = output.requested_formats.find(
      (format) => format.acodec !== 'none' && format.url && isDirectHttpProtocol(format.protocol)
    );

    if (videoFormat?.url) {
      return {
        url: videoFormat.url,
        audioUrl: audioFormat && audioFormat !== videoFormat ? audioFormat.url : null,
        title: output?.title || 'Online Video',
        format: videoFormat.vcodec && (videoFormat.vcodec.includes('avc1') || videoFormat.vcodec.includes('h264')) ? 'AVC' : 'WEB',
        proxyHeaders: pickSafeProxyHeaders(videoFormat.http_headers || output?.http_headers),
        audioProxyHeaders: pickSafeProxyHeaders(audioFormat?.http_headers || output?.http_headers)
      };
    }
  }

  const anyVideo = formatPool.find(
    (format) => format.url && format.vcodec && format.vcodec !== 'none' && isDirectHttpProtocol(format.protocol)
  );
  if (anyVideo?.url) {
    return {
      url: anyVideo.url,
      audioUrl: null,
      title: output?.title || 'Online Video',
      format: anyVideo.ext ? anyVideo.ext.toUpperCase() : 'WEB',
      proxyHeaders: pickSafeProxyHeaders(anyVideo.http_headers || output?.http_headers)
    };
  }

  if (output?.url && isLikelyDirectMediaUrl(output.url)) {
    return {
      url: output.url,
      audioUrl: null,
      title: output?.title || 'Online Video',
      format: output.ext ? output.ext.toUpperCase() : (isLikelyManifestUrl(output.url) ? 'HLS' : 'WEB'),
      proxyHeaders: pickSafeProxyHeaders(output?.http_headers)
    };
  }

  return null;
};

const resolveDirectMediaUrl = (rawUrl) => {
  try {
    const parsed = new URL(normalizeManifestQueryUrl(String(rawUrl || '').trim()));
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    const mimeType = String(parsed.searchParams.get('mime') || '').toLowerCase();
    // NOTE: We intentionally do NOT match by file extension (.mp4, .mkv, etc.)
    // because many websites use media-like extensions for HTML wrapper pages.
    // Extension-based detection is handled by the Smart Probe (header check + ffprobe).
    const isDriveVideoPlayback =
      pathname.includes('videoplayback') ||
      host.endsWith('.c.drive.google.com') ||
      host.includes('googlevideo.com') ||
      (host.includes('drive.google.com') && pathname.includes('videoplayback'));
    const hasVideoMime =
      mimeType.startsWith('video/') || mimeType.includes('mpegurl') || mimeType.includes('x-mpegurl') || mimeType.includes('dash') || mimeType.includes('mpd');

    if (!isDriveVideoPlayback && !hasVideoMime) return null;

    return {
      url: parsed.toString(),
      audioUrl: null,
      title: parsed.pathname.split('/').filter(Boolean).pop() || 'Online Video',
      proxyHeaders: null
    };
  } catch {
    return null;
  }
};

const sanitizeIncomingUrl = (rawUrl) => {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  const matched = trimmed.match(/https?:\/\/\S+/i);
  const candidate = matched ? matched[0] : trimmed;
  return candidate.replace(/[\])}"'.,;!?\u2026]+$/g, '');
};

const normalizeManifestQueryUrl = (rawUrl) => {
  const value = String(rawUrl || '').trim();
  if (!value) return '';

  return value
    .replace(/(\.mpd)&(?=[a-z0-9_-]+=)/i, '$1?')
    .replace(/(\.m3u8)&(?=[a-z0-9_-]+=)/i, '$1?');
};

const isLocalMediaPath = (rawValue) => {
  const value = String(rawValue || '').trim();
  if (!value) return false;
  if (value.startsWith('file://')) return true;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
  if (value.startsWith('/')) return true;
  return false;
};

const {
  toLocalMediaUrl,
  rewriteM3u8ForLocalServer,
  parseSingleEntryMediaPlaylist,
  parseSingleEntryRemotePlaylist,
} = createLocalPlaylistHelpers({
  getMediaServerOrigin: () => mediaServerOrigin,
  pathAccessGuard,
});

const getExtensionFromName = (name) => {
  const value = String(name || '').toLowerCase();
  const parts = value.split('.');
  return parts.length > 1 ? parts.pop() : '';
};

const isVideoFilename = (name) =>
  ['mp4', 'webm', 'ogg', 'mkv', 'mov', 'avi', 'm4v'].includes(getExtensionFromName(name));


const fetchText = (rawUrl, headers = {}, timeoutMs = 10000) =>
  new Promise((resolve, reject) => {
    let targetUrl;
    try {
      targetUrl = new URL(String(rawUrl || '').trim());
    } catch {
      reject(new Error('Invalid URL'));
      return;
    }

    const client = targetUrl.protocol === 'http:' ? http : https;
    const req = client.request(
      targetUrl,
      {
        method: 'GET',
        headers: {
          'User-Agent': DESKTOP_USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*;q=0.8',
          ...headers
        },
        agent: getProxyAgentForUrl(targetUrl)
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            reject(new Error(`HTTP ${res.statusCode || 0}`));
            return;
          }
          resolve(body);
        });
      }
    );

    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });

const normalizeCookieHeader = (setCookieHeader) => {
  const values = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return values
    .filter(Boolean)
    .map((value) => String(value).split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
};

const mergeCookieStrings = (...cookieValues) => {
  const jar = new Map();

  cookieValues
    .flat()
    .filter(Boolean)
    .forEach((rawValue) => {
      String(rawValue)
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .forEach((pair) => {
          const eqIndex = pair.indexOf('=');
          if (eqIndex <= 0) return;
          const name = pair.slice(0, eqIndex).trim();
          const value = pair.slice(eqIndex + 1).trim();
          if (!name) return;
          jar.set(name, value);
        });
    });

  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
};


const buildOrderedRetryList = (urls) => Array.from(new Set((urls || []).filter(Boolean)));



const mediaProxyController = createMediaProxyServerController({
  app,
  session,
  net,
  appRootDir: path.join(__dirname, '..'),
  DESKTOP_USER_AGENT,
  pathAccessGuard,
  listenOnSafeLocalPort,
  filterHopByHop,
  isDirectBinaryMediaPath,
  getProxyAgentForUrl,
  getStoredProxyHeaders,
  storeProxyHeaders,
  getFfmpegPath,
  extractFormatRanges: (...args) => extractFormatRanges(...args),
  getYoutubeSession: () => youtubeSession,
  generateYoutubeDashMpd,
  isDriveMediaHost,
  rewriteM3u8ForLocalServer,
  parseSingleEntryMediaPlaylist,
  parseSingleEntryRemotePlaylist,
  onServerStarted: ({ mediaProxyServer: srv, mediaServerOrigin: origin, mediaProxyBaseUrl: baseUrl }) => {
    mediaProxyServer = srv;
    mediaServerOrigin = origin;
    mediaProxyBaseUrl = baseUrl;
  },
});

const createMediaProxyServer = () => mediaProxyController.start();

const proxifyMediaUrl = (rawUrl, proxyHeaders) => {
  if (!mediaProxyBaseUrl) return rawUrl;
  const rid = storeProxyHeaders(proxyHeaders);
  if (!rid) return `${mediaProxyBaseUrl}${encodeURIComponent(rawUrl)}`;
  return `${mediaProxyBaseUrl}${encodeURIComponent(rawUrl)}&rid=${encodeURIComponent(rid)}`;
};



const shouldProxyMediaUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || ''));
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    const isManifest = pathname.endsWith('.mpd') || pathname.endsWith('.m3u8');

    return (
      isManifest ||
      isDriveMediaHost(host)
    );
  } catch {
    return false;
  }
};

const maybeProxifyUrl = (rawUrl, proxyHeaders) => {
  if (!rawUrl) return rawUrl;


  try {
    const parsed = new URL(String(rawUrl));
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost') {
      return parsed.toString();
    }
    if (host.endsWith('.googlevideo.com') || host === 'googlevideo.com') {
      return parsed.toString();
    }

  } catch {
    // fall through to normal proxy logic
  }


  // onBeforeSendHeaders injector handles Referer/User-Agent automatically.

  const hasExplicitProxyHeaders = !!(proxyHeaders && Object.keys(proxyHeaders).length > 0);

  // IPTV streams (.m3u8/.m3u) without custom auth headers should NOT be proxied.
  // They must go directly to hls.js in the renderer so that Chromium's
  // onBeforeSendHeaders hook can apply User-Agent spoofing (the Node.js proxy
  // bypasses Chromium's network stack entirely, so UA spoofing doesn't apply there).
  if (!hasExplicitProxyHeaders) {
    try {
      const pathname = new URL(String(rawUrl)).pathname.toLowerCase();
      if (pathname.endsWith('.m3u8') || pathname.endsWith('.m3u')) {
        return rawUrl;
      }
    } catch { }
  }

  return (hasExplicitProxyHeaders || shouldProxyMediaUrl(rawUrl))
    ? proxifyMediaUrl(rawUrl, proxyHeaders)
    : rawUrl;
};

const maybeProxifyPayload = (payload) => {
  if (!payload || typeof payload !== 'object') return payload;

  const proxifiedPayload = {
    ...payload,
    url: maybeProxifyUrl(payload.url, payload.proxyHeaders),
    audioUrl: maybeProxifyUrl(payload.audioUrl, payload.audioProxyHeaders || payload.proxyHeaders)
  };

  if (Array.isArray(payload.qualities)) {
    proxifiedPayload.qualities = payload.qualities.map(q => {
      if (typeof q === 'object' && q !== null) {
        return {
          ...q,
          value: maybeProxifyUrl(q.value || q.url, payload.proxyHeaders),
          url: maybeProxifyUrl(q.url || q.value, payload.proxyHeaders),
          audioUrl: maybeProxifyUrl(q.audioUrl, payload.audioProxyHeaders || payload.proxyHeaders)
        };
      }
      return q;
    });
  }

  return proxifiedPayload;
};

// Wire late-bound dependencies into the Google Videos module
googleVideosModule.setDeps({ maybeProxifyUrl, buildOnlineStreamPayload });


const isLikelyThumbnailUrl = (url) => {
  const lower = String(url || '').toLowerCase();
  return (
    lower.includes('thumb') ||
    lower.includes('thumbnail') ||
    lower.includes('sprite') ||
    lower.includes('preview') ||
    lower.includes('seek') ||
    lower.includes('/thumbs/') ||
    lower.endsWith('thumbs.vtt') ||
    lower.includes('tile') ||
    lower.includes('storyboard')
  );
};

const extractLanguageFromUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const haystack = `${parsed.pathname} ${parsed.search}`.toLowerCase();
    const matches = [
      haystack.match(/(?:^|[\/_\-.])(en|eng|english)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(es|spa|spanish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(fr|fra|fre|french)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(de|ger|deu|german)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(it|ita|italian)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(pt|por|pt-br|ptbr|portuguese)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(br|brazilian)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(ja|jpn|jp|japanese)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(ko|kor|kr|korean)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(zh|chi|zho|cn|chs|cht|chinese)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(ru|rus|russian)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(ar|ara|arabic)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(hi|hin|hindi)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(tr|tur|turkish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(pl|pol|polish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(nl|dut|nld|dutch)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(sv|swe|swedish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(da|dan|danish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(fi|fin|finnish)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(no|nor|norwegian)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(cs|cze|ces|czech)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(el|gre|ell|greek)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(he|heb|hebrew)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(th|tha|thai)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(vi|vie|vietnamese)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(id|ind|indonesian)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])(ms|may|msa|malay)(?:$|[\/_\-.])/i),
      haystack.match(/(?:^|[\/_\-.])([a-z]{2})(?:$|[\/_\-.])/i)
    ].find(Boolean);

    if (!matches || !matches[1]) return null;
    const value = String(matches[1]).toLowerCase();
    const map = {
      eng: 'en', english: 'en', spa: 'es', spanish: 'es', fra: 'fr', fre: 'fr', french: 'fr',
      ger: 'de', deu: 'de', german: 'de', ita: 'it', italian: 'it', por: 'pt', portuguese: 'pt',
      brazilian: 'pt-br', ptbr: 'pt-br', jpn: 'ja', japanese: 'ja', kor: 'ko', korean: 'ko',
      chi: 'zh', zho: 'zh', chinese: 'zh', chs: 'zh-cn', cht: 'zh-tw', rus: 'ru', russian: 'ru',
      ara: 'ar', arabic: 'ar', hin: 'hi', hindi: 'hi', tur: 'tr', turkish: 'tr', pol: 'pl', polish: 'pl',
      dut: 'nl', nld: 'nl', dutch: 'nl', swe: 'sv', swedish: 'sv', dan: 'da', danish: 'da',
      fin: 'fi', finnish: 'fi', nor: 'no', norwegian: 'no', cze: 'cs', ces: 'cs', czech: 'cs',
      gre: 'el', ell: 'el', greek: 'el', heb: 'he', hebrew: 'he', tha: 'th', thai: 'th',
      vie: 'vi', vietnamese: 'vi', ind: 'id', indonesian: 'id', may: 'ms', msa: 'ms', malay: 'ms',
      br: 'pt-br', jp: 'ja', kr: 'ko', cn: 'zh-cn'
    };
    return map[value] || value;
  } catch {
    return null;
  }
};

const getReadableLanguageName = (language) => {
  const value = String(language || '').trim().toLowerCase();
  const map = {
    en: 'English',
    ja: 'Japanese',
    es: 'Spanish',
    fr: 'French',
    de: 'German',
    it: 'Italian',
    pt: 'Portuguese',
    'pt-br': 'Portuguese (BR)',
    ko: 'Korean',
    zh: 'Chinese',
    'zh-cn': 'Chinese (Simplified)',
    'zh-tw': 'Chinese (Traditional)',
    ru: 'Russian',
    ar: 'Arabic',
    hi: 'Hindi',
    tr: 'Turkish'
  };
  return map[value] || (value ? value.toUpperCase() : 'Unknown');
};

const extractLanguageFromLabel = (rawLabel) => {
  const value = String(rawLabel || '').trim().toLowerCase();
  if (!value) return null;

  const patterns = [
    [/\benglish\b|\beng\b|\ben\b/i, 'en'],
    [/\bjapanese\b|\bjpn\b|\bja\b|\bjp\b/i, 'ja'],
    [/\bspanish\b|\bspa\b|\bes\b/i, 'es'],
    [/\bfrench\b|\bfra\b|\bfre\b|\bfr\b/i, 'fr'],
    [/\bgerman\b|\bger\b|\bdeu\b|\bde\b/i, 'de'],
    [/\bitalian\b|\bita\b|\bit\b/i, 'it'],
    [/\bportuguese\b|\bpor\b|\bpt\b/i, 'pt'],
    [/\bportuguese\s*\(br\)|\bbrazilian\b|\bpt-br\b|\bptbr\b/i, 'pt-br'],
    [/\bkorean\b|\bkor\b|\bko\b|\bkr\b/i, 'ko'],
    [/\bchinese\b|\bzho\b|\bchi\b|\bzh\b|\bcn\b/i, 'zh'],
    [/\brussian\b|\brus\b|\bru\b/i, 'ru'],
    [/\barabic\b|\bara\b|\bar\b/i, 'ar'],
    [/\bhindi\b|\bhin\b|\bhi\b/i, 'hi'],
    [/\bturkish\b|\btur\b|\btr\b/i, 'tr']
  ];

  const matched = patterns.find(([pattern]) => pattern.test(value));
  return matched ? matched[1] : null;
};

const getSubtitleFormatFromUrl = (rawUrl) => {
  const matched = String(rawUrl || '').match(/\.([a-z0-9]+)(?:$|\?)/i);
  const ext = String(matched?.[1] || '').toLowerCase();
  if (['vtt', 'srt', 'ass', 'ssa'].includes(ext)) return ext.toUpperCase();
  return 'SUB';
};

const buildCapturedSubtitleDescriptor = ({
  url,
  language,
  label,
  kind,
  isDefault = false
}) => {
  const confirmedLanguage =
    extractLanguageFromLabel(label) ||
    (String(language || '').trim() ? String(language || '').trim().toLowerCase() : null) ||
    extractLanguageFromUrl(url) ||
    null;

  return {
    url,
    language: confirmedLanguage,
    label: getReadableLanguageName(confirmedLanguage),
    format: getSubtitleFormatFromUrl(url),
    kind: kind || 'subtitles',
    isDefault: !!isDefault
  };
};


const isKnownPlayableStreamUrl = (rawUrl) => {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    const mimeType = String(parsed.searchParams.get('mime') || '').toLowerCase();

    if (
      host === '127.0.0.1' &&
      (pathname.startsWith('/proxy') || pathname === '/local-media' || pathname === '/')
    ) {
      return true;
    }
    // Generic fallback will handle other hosts

    return (
      /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m3u8|mpd)(?:\/)?$/i.test(pathname) ||
      mimeType.startsWith('video/') ||
      mimeType.includes('mpegurl') ||
      mimeType.includes('dash') ||
      mimeType.includes('mpd')
    );
  } catch {
    return false;
  }
};

const sanitizeMediaStreamPayload = (payload) => {
  if (!payload || typeof payload !== 'object') return null;
  const normalized = { ...payload };

  normalized.url = isKnownPlayableStreamUrl(normalized.url) ? normalized.url : '';
  if (!normalized.url) return null;

  if (normalized.audioUrl && !isKnownPlayableStreamUrl(normalized.audioUrl)) {
    normalized.audioUrl = null;
  }

  normalized.retryUrls = Array.isArray(normalized.retryUrls)
    ? normalized.retryUrls.filter((candidate) => isKnownPlayableStreamUrl(candidate) && candidate !== normalized.url)
    : [];

  if (normalized.fallbackUrl && !isKnownPlayableStreamUrl(normalized.fallbackUrl)) {
    normalized.fallbackUrl = null;
  }

  return normalized;
};

const toIpcSerializable = (value, seen = new WeakSet()) => {
  if (value == null) return value;

  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'number' || valueType === 'boolean') {
    return value;
  }

  if (valueType === 'bigint') {
    return String(value);
  }

  if (valueType === 'function' || valueType === 'symbol' || valueType === 'undefined') {
    return undefined;
  }

  if (Buffer.isBuffer(value)) {
    return value.toString('base64');
  }

  if (Array.isArray(value)) {
    return value
      .map((entry) => toIpcSerializable(entry, seen))
      .filter((entry) => entry !== undefined);
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (valueType === 'object') {
    if (seen.has(value)) return undefined;
    seen.add(value);

    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      const serialized = toIpcSerializable(entry, seen);
      if (serialized !== undefined) {
        result[key] = serialized;
      }
    }
    return result;
  }

  return undefined;
};

const sendMediaReady = (event, payload) => {
  const normalized = sanitizeMediaStreamPayload(payload);
  if (!normalized?.url) {
    event.reply('stream-error', {
      message: 'No playable media stream could be resolved for this URL.'
    });
    return;
  }

  const finalSubtitles = Array.isArray(payload?.subtitles)
    ? payload.subtitles
      .filter((sub) => sub && typeof sub.url === 'string' && sub.url.trim())
      .map((sub) => ({
        ...sub,
        url: maybeProxifyUrl(sub.url, sub?.proxyHeaders || payload?.proxyHeaders || null)
      }))
    : [];

  const resolvedDefaultSubtitleUrl = (() => {
    const requestedDefault = String(payload?.defaultSubtitleUrl || '').trim();
    if (!requestedDefault) return null;
    const matched = finalSubtitles.find((sub) => String(sub.url || '').trim() === maybeProxifyUrl(requestedDefault, sub?.proxyHeaders || payload?.proxyHeaders || null));
    if (matched?.url) return matched.url;
    const directMatch = finalSubtitles.find((sub) => String(sub.url || '').trim() === requestedDefault);
    return directMatch?.url || null;
  })();

  const finalPayload = toIpcSerializable({
    ...normalized,
    subtitles: finalSubtitles,
    defaultSubtitleUrl: resolvedDefaultSubtitleUrl,
    proxyConfig: payload?.proxyConfig || null,
    qualityHeaders: payload?.qualityHeaders || null,
    segmentHeaders: payload?.segmentHeaders || null,
    cookies: payload?.cookies || null,
    cookieString: payload?.cookieString || null,
    isStreamingManifest: !!payload?.isStreamingManifest,
    isHls: !!payload?.isHls,
    isDash: !!payload?.isDash,
    isLive: !!payload?.isLive ||
      /\/live(\/|\.|$|\?)/i.test(normalized.url) ||
      /[?&](is_live|live)=/i.test(normalized.url) ||
      /channel\.m3u8/i.test(normalized.url) ||
      (payload?.sourcePageUrl ? (/\/live(\/|\.|$|\?)/i.test(payload.sourcePageUrl) || /[?&](is_live|live)=/i.test(payload.sourcePageUrl)) : false),
    sourcePageUrl: payload?.sourcePageUrl || null,
    mediaOrigin: payload?.mediaOrigin || null,
    baseMediaUrl: payload?.baseMediaUrl || null,
    drmKeys: payload?.drmKeys || null
  });

  console.log('>>> PLAYING URL:', finalPayload.url);

  event.reply('media-stream-ready', finalPayload);
};

// ═══════════════════════════════════════════════════════════════
//  Scraping configuration (runtime — controlled from renderer)
// ═══════════════════════════════════════════════════════════════
const scrapingConfigPath = path.join(app.getPath('userData'), 'aether_scraping.json');
const scrapingOptions = {
  headless: true,
  stealth: true,
  adblock: true,
  timeout: 60,
};
try {
  if (fs.existsSync(scrapingConfigPath)) {
    const saved = JSON.parse(fs.readFileSync(scrapingConfigPath, 'utf8'));
    if (typeof saved.headless === 'boolean') scrapingOptions.headless = saved.headless;
    if (typeof saved.stealth === 'boolean') scrapingOptions.stealth = saved.stealth;
    if (typeof saved.adblock === 'boolean') scrapingOptions.adblock = saved.adblock;
    if (typeof saved.timeout === 'number') scrapingOptions.timeout = saved.timeout;
  }
} catch {}

ipcMain.on('set-scraping-options', (_event, options) => {
  if (options && typeof options === 'object') {
    if (typeof options.headless === 'boolean') scrapingOptions.headless = options.headless;
    if (typeof options.stealth === 'boolean') scrapingOptions.stealth = options.stealth;
    if (typeof options.adblock === 'boolean') scrapingOptions.adblock = options.adblock;
    if (typeof options.timeout === 'number') scrapingOptions.timeout = Math.max(15, Math.min(300, options.timeout));
    console.log('[SCRAPING] Options updated:', scrapingOptions);
    try {
      fs.writeFileSync(scrapingConfigPath, JSON.stringify(scrapingOptions, null, 2), 'utf8');
    } catch {}
  }
});

ipcMain.handle('get-scraping-options', () => ({ ...scrapingOptions }));

const genericCaptureHelpers = createGenericCaptureHelpers({
  playwright,
  playwrightExecutablePath: getPlaywrightExecutablePath(),
  session,
  DESKTOP_USER_AGENT,
  genericPlaywrightCache,
  parsePotentialJsonOutput,
  extractLanguageFromUrl,
  buildCapturedSubtitleDescriptor,
  isLikelyThumbnailUrl,
  isDirectBinaryMediaPath,
  providerRegistry: null,
  adBlockManager,
  scrapingOptions
});

const { fetchMainPlayableVideoUrl, abortActiveCapture } = genericCaptureHelpers;




function parseSubtitleTimecode(value) {
  const parts = String(value || '').replace(/\r\n/g, '\n').trim().split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number(parts[0] || 0);
}

function parseSubtitleTextToCues(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n\s*\n/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length > 0 && /^\d+$/.test(lines[0].trim())) {
      lines.shift();
    }

    const timingLine = lines.find((line) => line.includes('-->'));
    if (!timingLine) continue;

    const [startRaw, endRaw] = timingLine.split('-->');
    if (!startRaw || !endRaw) continue;

    const timingIndex = lines.indexOf(timingLine);
    const cueText = lines.slice(timingIndex + 1).join('\n').trim();
    if (!cueText) continue;

    cues.push({
      start: parseSubtitleTimecode(startRaw),
      end: parseSubtitleTimecode(endRaw),
      text: cueText
    });
  }

  return cues;
}

function mapDemuxTracksForRenderer(tracks) {
  const audioTracks = Array.isArray(tracks?.audio)
    ? tracks.audio.map((track) => ({
      ...track,
      index: Number(track.index),
      id: String(track.index),
      title: track.title || null,
      language: track.language || null,
      codec: track.codec || null,
      disposition: track.disposition || {},
      label: track.title || track.language || `Audio Track ${track.trackNumber || track.index}`
    }))
    : [];

  const subtitleTracks = Array.isArray(tracks?.subtitles)
    ? tracks.subtitles.map((track) => ({
      ...track,
      index: Number(track.index),
      id: String(track.index),
      title: track.title || null,
      language: track.language || null,
      codec: track.codec || null,
      disposition: track.disposition || {},
      label: track.title || track.language || `Subtitle ${track.trackNumber || track.index}`
    }))
    : [];

  return { audioTracks, subtitleTracks };
}

let webRequestHooksRegistered = false;
let mainIpcHandlersRegistered = false;

function getTargetWindow(event = null) {
  if (event && event.sender) {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (senderWin && !senderWin.isDestroyed()) return senderWin;
  }
  return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null;
}

function registerSessionWebRequestHooks() {
  if (webRequestHooksRegistered) return;
  webRequestHooksRegistered = true;

  // ─── Block chrome-extension:// URLs in the Electron renderer ──────
  // Pages loaded in the app may reference Chrome extension resources
  // (from the user's regular browser). Electron has no extensions, so
  // Chromium would show "This page has been blocked." Cancel them early.
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.startsWith('chrome-extension://')) {
      return callback({ cancel: true });
    }
    callback({});
  });

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    let url;
    try {
      url = new URL(details.url);
    } catch (e) {
      return callback({ requestHeaders: details.requestHeaders });
    }
    const host = url.hostname.toLowerCase();


    let XaetherReferer = null;
    let headerKeysToStrip = [];

    // Extract cross-origin referer
    for (const key of Object.keys(details.requestHeaders)) {
      if (key.toLowerCase() === 'x-aether-referer') {
        XaetherReferer = details.requestHeaders[key];
        headerKeysToStrip.push(key);
      }
    }

    for (const key of headerKeysToStrip) {
      delete details.requestHeaders[key];
    }

    if (XaetherReferer) {
      // Safely bypass Chromium network delegate validation for cross-origin referer
      // But NEVER inject an HTTPS referer onto an HTTP (localhost proxy) request —
      // Chromium's network delegate will cancel the request entirely.
      if (url.protocol === 'http:' && /^https:/i.test(XaetherReferer)) {
        console.log(`[NETWORK-HOOK] Stripped HTTPS Referer for HTTP target: ${XaetherReferer} -> ${host}`);
        delete details.requestHeaders['Referer'];
        delete details.requestHeaders['referer'];
      } else {
        // ── FIX 2: Trim cross-origin Referer to origin-only ──
        // Chromium's network_service_network_delegate validates the Referer
        // AFTER this hook returns.  Under the default strict-origin-when-cross-origin
        // policy, a full-path cross-origin Referer causes request cancellation.
        //
        // We trim to origin-only for cross-origin requests as defense-in-depth.
        // Fix 1 (Referrer-Policy override) handles the primary case, but this
        // ensures correctness even if the policy hasn't propagated yet (e.g.,
        // very first request in a fresh session before any response is received).
        //
        // Note: Many CDNs only validate the Referer origin anyway.  For the rare
        // CDNs that need the full path (auth-gate scripts), the redirect-following
        // logic in streamFromUpstream/streamFromElectronFetch already handles
        // Referer updates per-hop.
        let safeReferer = XaetherReferer;
        try {
          const refererUrlObj = new URL(XaetherReferer);
          const isCrossOrigin = refererUrlObj.origin !== url.origin;
          if (isCrossOrigin) {
            safeReferer = refererUrlObj.origin + '/';
          }
        } catch { /* malformed URL — use as-is */ }

        details.requestHeaders['Referer'] = safeReferer;
        console.log(`[NETWORK-HOOK] Injected Referer: ${safeReferer} -> ${host}${safeReferer !== XaetherReferer ? ' (trimmed to origin)' : ''}`);
      }
    }

    // ── FIX A: Trim renderer-native cross-origin Referers ──────────────────
    // When the renderer (e.g. video.js inside a player iframe) fires requests
    // natively it does NOT go through ElectronFetch, so there is no
    // X-aether-Referer header.  The unsafe-url Referrer-Policy injected via
    // onHeadersReceived causes the renderer to attach the FULL page path as
    // Referer.  Chromium's network_service_network_delegate then cancels the
    // request with "invalid referrer" because a full-path cross-origin Referer
    // is rejected at the network layer regardless of the JS policy.
    // We intercept that case here and trim to origin-only, exactly as we do for
    // X-aether-Referer requests, so the network delegate accepts the header.
    if (!XaetherReferer && url.protocol === 'https:') {
      const nativeRef =
        details.requestHeaders['Referer'] || details.requestHeaders['referer'];
      if (nativeRef) {
        try {
          const nativeRefObj = new URL(nativeRef);
          if (nativeRefObj.origin !== url.origin) {
            const safeNative = nativeRefObj.origin + '/';
            delete details.requestHeaders['referer'];
            details.requestHeaders['Referer'] = safeNative;
            console.log(
              `[NETWORK-HOOK] Trimmed native cross-origin Referer: ${safeNative} -> ${host}`
            );
          }
        } catch { /* malformed referer — leave as-is */ }
      }
    }

    // Strip any HTTPS Referer on plain HTTP requests (e.g. renderer -> localhost proxy)
    // to prevent Chromium network delegate from cancelling the request.
    if (url.protocol === 'http:') {
      const currentReferer = details.requestHeaders['Referer'] || details.requestHeaders['referer'];
      if (currentReferer && /^https:/i.test(currentReferer)) {
        delete details.requestHeaders['Referer'];
        delete details.requestHeaders['referer'];
        console.log(`[NETWORK-HOOK] Stripped HTTPS->HTTP Referer: ${currentReferer} -> ${host}`);
      }
    }

    // YouTube googlevideo.com URLs are IP/token/signature-bound; stale cookies, Chrome/Electron UA tokens,
    // or app Referer/Origin headers can trigger HTTP 403 from YouTube CDN edges.
    if ((host === 'googlevideo.com' || host.endsWith('.googlevideo.com')) && url.searchParams.get('source') === 'youtube') {
      delete details.requestHeaders['Cookie'];
      delete details.requestHeaders['cookie'];
      delete details.requestHeaders['Origin'];
      delete details.requestHeaders['origin'];
      delete details.requestHeaders['Referer'];
      delete details.requestHeaders['referer'];
      delete details.requestHeaders['Sec-Fetch-Storage-Access'];
      delete details.requestHeaders['sec-fetch-storage-access'];
      details.requestHeaders['User-Agent'] = DESKTOP_USER_AGENT;
      delete details.requestHeaders['user-agent'];
    }

    // Aether User-Agent spoofing for IPTV streams to bypass provider whitelists/WAFs
    // (skip local proxy requests and web-extracted streams carrying an explicit Referer)
    const hasExplicitReferer = !!(details.requestHeaders['Referer'] || details.requestHeaders['referer']);
    const isLocalProxyHost = host === '127.0.0.1' || host === 'localhost';
    const isIptvRequest = host.includes('sflex') || (
      !isLocalProxyHost &&
      !hasExplicitReferer &&
      (url.pathname.endsWith('.m3u8') || url.pathname.endsWith('.ts') || url.pathname.endsWith('.m3u'))
    );
    if (isIptvRequest) {
      let ua = details.requestHeaders['User-Agent'] || details.requestHeaders['user-agent'] || DESKTOP_USER_AGENT;
      ua = ua.replace(/Mozilla\/[^\s]+/, 'Aether').replace(/Chrome\/[^\s]+/, '').replace(/Safari\/[^\s]+/, '').trim().replace(/\s+/g, ' ');
      details.requestHeaders['User-Agent'] = ua;
      if (details.requestHeaders['user-agent']) delete details.requestHeaders['user-agent'];
    }

    callback({ requestHeaders: details.requestHeaders });
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = details.responseHeaders || {};
    try {
      if (
        isDriveRequest(details.url)
      ) {
        stripUnsafeResponseHeaders(responseHeaders);
        responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      }

      // Inject CORS headers for direct IPTV stream requests so hls.js can fetch them
      try {
        const reqUrl = new URL(details.url);
        const lp = reqUrl.pathname.toLowerCase();
        if (lp.endsWith('.m3u8') || lp.endsWith('.m3u') || lp.endsWith('.ts')) {
          responseHeaders['Access-Control-Allow-Origin'] = ['*'];
          responseHeaders['Access-Control-Allow-Headers'] = ['*'];
        }
      } catch { }

      // ── FIX 1 (revised): Scope Referrer-Policy: unsafe-url to app origins ──
      // Previously we injected unsafe-url on ALL responses.  That caused player
      // iframes from external origins (e.g. hanime.tv/omni-player, megaplay.buzz)
      // to send full-path Referers on their own sub-resource requests, which
      // Chromium's network_service_network_delegate then rejected ("invalid referrer").
      // Fix A (onBeforeSendHeaders) is now the primary guard — it trims all
      // renderer-native cross-origin Referers to origin-only.
      // We still inject unsafe-url here but only for our own app pages / proxy
      // responses so internal navigation works.  External player iframes are left
      // with the browser's default strict-origin-when-cross-origin policy.
      const _respOrigin = (() => {
        try { return new URL(details.url).origin; } catch { return ''; }
      })();
      const _isAppResponse =
        _respOrigin.startsWith('http://localhost') ||
        _respOrigin.startsWith('http://127.0.0.1') ||
        details.url.startsWith('aether-media:') ||
        details.url.startsWith('file://');
      if (_isAppResponse) {
        responseHeaders['Referrer-Policy'] = ['unsafe-url'];
      }
    } catch (err) {
      console.error('[NETWORK-HOOK] onHeadersReceived error:', err);
    }

    callback({ responseHeaders });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 720,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      userAgent: DESKTOP_USER_AGENT
    }
  });

  const senderId = win.webContents.id;
  win.on('closed', () => {
    try {
      const { demuxerManager } = require('./local-media-demuxer.cjs');
      demuxerManager?.closeSession?.(`wc-${senderId}`).catch(() => { });
    } catch { }
  });

  const isDev = !app.isPackaged && (process.env.NODE_ENV === 'development' || !!process.env.VITE_DEV_SERVER_URL);
  const devServerUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:3000';
  const distIndexPath = path.join(__dirname, '..', 'dist', 'index.html');
  const rootIndexPath = path.join(__dirname, '..', 'index.html');
  const fallbackRendererEntryPath = path.join(__dirname, '..', 'renderer', 'main.tsx');

  const allowedAppOrigins = new Set([
    'http://localhost:3000',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173'
  ]);
  if (devServerUrl) {
    try { allowedAppOrigins.add(new URL(devServerUrl).origin); } catch {}
  }

  const isAllowedAppNavigation = (targetUrl) => {
    try {
      const parsed = new URL(String(targetUrl || ''));
      if (isDev) {
        return allowedAppOrigins.has(parsed.origin);
      }
      if (parsed.protocol !== 'file:') return false;
      const targetFilePath = path.resolve(require('url').fileURLToPath(parsed));
      return [distIndexPath, rootIndexPath].map((p) => path.resolve(p)).includes(targetFilePath);
    } catch {
      return false;
    }
  };

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString()).catch(() => { });
      }
    } catch { }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, navigationUrl, _isInPlace, isMainFrame) => {
    if (isMainFrame === false) return;
    if (!isAllowedAppNavigation(navigationUrl)) {
      console.warn('[SECURITY] Blocked unexpected top-level navigation:', navigationUrl);
      event.preventDefault();
    }
  });

  if (isDev) {
    win.loadURL(devServerUrl);
  } else {
    if (!fs.existsSync(distIndexPath) && !app.isPackaged) {
      try {
        console.log('[MAIN] dist/index.html not found, compiling renderer bundle...');
        const { execSync } = require('child_process');
        execSync('npx vite build', { cwd: path.join(__dirname, '..'), stdio: 'inherit' });
      } catch (err) {
        console.warn('[MAIN] Vite build attempt failed:', err.message);
      }
    }

    if (fs.existsSync(distIndexPath)) {
      win.loadFile(distIndexPath);
    } else if (fs.existsSync(rootIndexPath) && fs.existsSync(fallbackRendererEntryPath)) {
      console.warn('dist/index.html not found, falling back to root index.html for local testing');
      win.loadFile(rootIndexPath);
    } else {
      throw new Error(`Unable to find app entry. Expected ${distIndexPath} or ${rootIndexPath}`);
    }
  }

  win.webContents.on('did-finish-load', () => {
    if (mediaServerOrigin) {
      win.webContents.send('media-proxy-ready', mediaServerOrigin);
    }
  });

  return win;
}

function registerMainIpcHandlers() {
  if (mainIpcHandlersRegistered) return;
  mainIpcHandlersRegistered = true;

  ipcMain.on('window-minimize', (event) => getTargetWindow(event)?.minimize());
  ipcMain.on('window-maximize', (event) => {
    const win = getTargetWindow(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window-close', (event) => getTargetWindow(event)?.close());

  setupCustomPip(ipcMain, (event) => getTargetWindow(event));
  registerEncoderIPC(ipcMain, () => getTargetWindow(), { pathAccessGuard });

  ipcMain.handle('tls:allow-host', (_event, payload) => {
    const hostOrUrl = typeof payload === 'string' ? payload : payload?.host || payload?.url;
    const fingerprint = typeof payload === 'object' && payload ? payload.fingerprint : null;
    const host = tlsPolicy.allowHost(hostOrUrl, fingerprint);
    return { allowed: true, host };
  });

  ipcMain.handle('tls:revoke-host', (_event, hostOrUrl) => {
    return { revoked: tlsPolicy.revokeHost(hostOrUrl) };
  });

  ipcMain.handle('tls:get-allowed-hosts', () => tlsPolicy.getAllowedHosts());

  ipcMain.handle('authorize-local-path', async (_event, payload) => {
    try {
      const rawFilePath = typeof payload === 'string' ? payload : payload?.filePath;
      const authorizedPath = pathAccessGuard.authorizeFile(rawFilePath, { allowParentDir: true });
      if (!authorizedPath) {
        return { authorized: false, filePath: '', url: '' };
      }
      return {
        authorized: true,
        filePath: authorizedPath,
        url: toLocalMediaUrl(authorizedPath)
      };
    } catch {
      return { authorized: false, filePath: '', url: '' };
    }
  });

  ipcMain.handle('fonts:resolve-system-fonts', async (_event, candidates) => {
    if (!Array.isArray(candidates) || !mediaServerOrigin) return {};
    const token = pathAccessGuard.getMediaAccessToken();
    const resolvedMap = {};
    for (const candidate of candidates.slice(0, 250)) {
      if (typeof candidate !== 'string' || !candidate) continue;
      const match = pathAccessGuard.resolveAuthorizedSystemFont(candidate);
      if (match) {
        resolvedMap[candidate] = `${mediaServerOrigin}/ass-font?file=${encodeURIComponent(match.fileName)}&token=${encodeURIComponent(token)}`;
      }
    }
    return resolvedMap;
  });

  // ── Menu Bar IPC Handlers ──
  ipcMain.handle('toggle-always-on-top', (event) => {
    const win = getTargetWindow(event);
    if (!win) return false;
    const current = win.isAlwaysOnTop();
    win.setAlwaysOnTop(!current);
    return !current;
  });

  ipcMain.handle('save-screenshot', async (event, dataUrl) => {
    try {
      if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
        return null;
      }
      const win = getTargetWindow(event);
      const screenshotDefaultPath = getPickerDefaultPath('screenshot', {
        fallbackToLast: false,
        fallbackDir: app.getPath('pictures'),
        defaultFilename: `screenshot_${Date.now()}.png`,
      }) || path.join(app.getPath('pictures'), `screenshot_${Date.now()}.png`);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Save Screenshot',
        defaultPath: screenshotDefaultPath,
        filters: [{ name: 'PNG Image', extensions: ['png'] }]
      });
      if (canceled || !filePath) return null;
      recordPickerSelection('screenshot', filePath);
      const base64Data = dataUrl.replace(/^data:image\/png;base64,/, '');
      fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
      return filePath;
    } catch (err) {
      console.error('[save-screenshot] Error:', err);
      return null;
    }
  });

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

  ipcMain.on('set-max-concurrent-downloads', (_event, limit) => {
    const parsed = Math.max(1, Math.min(10, Number(limit) || 3));
    console.log(`[DOWNLOAD] Set max concurrent downloads to: ${parsed}`);
    maxConcurrentDownloads = parsed;
    processDownloadQueue();
  });

  ipcMain.handle('get-max-concurrent-downloads', () => maxConcurrentDownloads);

  const formatBytes = (bytes) => {
    if (bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0)} ${units[i] || 'B'}`;
  };

  ipcMain.handle('load-playlists', async () => {
    try {
      const p = path.join(app.getPath('userData'), 'aether_playlists.json');
      if (fs.existsSync(p)) {
        const data = fs.readFileSync(p, 'utf-8');
        return JSON.parse(data);
      }
    } catch (err) {
      console.error('[MAIN] Failed to load playlists:', err);
    }
    return [];
  });

  ipcMain.handle('save-playlists', async (_event, playlistsData) => {
    try {
      if (!Array.isArray(playlistsData)) return false;
      const p = path.join(app.getPath('userData'), 'aether_playlists.json');
      fs.writeFileSync(p, JSON.stringify(playlistsData), 'utf-8');
      return true;
    } catch (err) {
      console.error('[MAIN] Failed to save playlists:', err);
      return false;
    }
  });

  ipcMain.handle('get-downloads-path', async () => {
    try {
      const dlDir = app.getPath('downloads');
      pathAccessGuard.authorizeDirectory(dlDir, { outputDir: true });
      return dlDir;
    } catch {
      return '';
    }
  });

  ipcMain.handle('pick-download-folder', async (event) => {
    try {
      const win = getTargetWindow(event);
      const defaultDir = getPickerDefaultPath('downloadFolder', {
        fallbackToLast: false,
        fallbackDir: app.getPath('downloads'),
      });
      const dialogOpts = {
        title: 'Select Download Folder',
        properties: ['openDirectory', 'createDirectory']
      };
      if (defaultDir) {
        dialogOpts.defaultPath = defaultDir;
      }
      const result = await dialog.showOpenDialog(win, dialogOpts);
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
      const selectedDir = result.filePaths[0] || null;
      if (selectedDir) {
        pathAccessGuard.authorizeDirectory(selectedDir, { outputDir: true });
        recordPickerSelection('downloadFolder', selectedDir, { isDirectory: true });
      }
      return selectedDir;
    } catch {
      return null;
    }
  });

  ipcMain.handle('dialog:openFile', async (event, payload) => {
    try {
      const win = getTargetWindow(event);
      const pickerKey = inferPickerKey(payload);
      const savedDefaultPath = typeof payload?.defaultPath === 'string' && payload.defaultPath.trim()
        ? payload.defaultPath.trim()
        : getPickerDefaultPath(pickerKey);
      const opts = {
        title: payload?.title || 'Open File',
        properties: ['openFile'],
        filters: payload?.filters || [{ name: 'All Files', extensions: ['*'] }],
      };
      if (savedDefaultPath) {
        opts.defaultPath = savedDefaultPath;
      }
      const result = await dialog.showOpenDialog(win, opts);
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
      const selectedPath = result.filePaths[0];
      const authorizedPath = pathAccessGuard.authorizeFile(selectedPath, { allowParentDir: true }) || selectedPath;
      recordPickerSelection(pickerKey, authorizedPath);
      return { path: authorizedPath, name: path.basename(authorizedPath) };
    } catch {
      return null;
    }
  });

  ipcMain.handle('read-file-text', async (_event, filePath) => {
    try {
      if (!pathAccessGuard.isFileAuthorized(filePath, { allowedExts: TEXT_READ_EXTENSIONS })) {
        return '';
      }
      const resolved = path.resolve(String(filePath || ''));
      if (!fs.existsSync(resolved)) return '';
      return fs.readFileSync(resolved, 'utf8');
    } catch {
      return '';
    }
  });

  ipcMain.handle('fetch-playlist-text', async (_event, rawUrl, options = {}) => {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, status: 400, contentType: '', text: '' };
      }

      const timeoutMs = Math.max(1500, Math.min(30000, Number(options?.timeoutMs) || 15000));
      const headers = {
        'User-Agent': DESKTOP_USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*;q=0.8',
      };
      if (options?.range) {
        headers.Range = String(options.range);
      }

      const resp = await net.fetch(parsed.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const contentType = resp.headers?.get('content-type') || '';
      if (!resp.ok) {
        return { ok: false, status: resp.status || 0, contentType, text: '' };
      }

      const buf = Buffer.from(await resp.arrayBuffer());
      const maxBytes = 20 * 1024 * 1024;
      const sliced = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
      return {
        ok: true,
        status: resp.status || 200,
        contentType,
        text: sliced.toString('utf8'),
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        contentType: '',
        text: '',
        error: err?.message || String(err),
      };
    }
  });

  ipcMain.handle('get-folder-media-files', async (_event, filePath) => {
    try {
      if (!filePath || typeof filePath !== 'string') return [];
      if (!pathAccessGuard.isDirectoryAuthorized(filePath)) return [];
      const resolved = path.resolve(filePath);
      if (!fs.existsSync(resolved)) return [];
      const stat = fs.statSync(resolved);
      const dir = stat.isDirectory() ? resolved : path.dirname(resolved);
      if (!fs.existsSync(dir)) return [];

      const videoExts = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.ts', '.m2ts', '.m4v', '.mpg', '.mpeg', '.vob', '.3gp', '.asf']);
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files = [];
      for (const entry of entries) {
        if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (videoExts.has(ext)) {
            const fullChildPath = path.join(dir, entry.name);
            pathAccessGuard.authorizeFile(fullChildPath);
            files.push({
              name: entry.name,
              path: fullChildPath,
            });
          }
        }
      }
      files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      return files;
    } catch (err) {
      console.error('[MAIN] get-folder-media-files error:', err);
      return [];
    }
  });

  ipcMain.handle('get-hardware-acceleration', async () => {
    try {
      const hwConfigPath = path.join(app.getPath('userData'), 'aether_hw_accel.json');
      if (fs.existsSync(hwConfigPath)) {
        const data = JSON.parse(fs.readFileSync(hwConfigPath, 'utf8'));
        if (data && typeof data.hardwareAcceleration === 'boolean') {
          return data.hardwareAcceleration;
        }
      }
    } catch { }
    return true;
  });

  ipcMain.handle('set-hardware-acceleration', async (_event, enabled) => {
    try {
      const hwConfigPath = path.join(app.getPath('userData'), 'aether_hw_accel.json');
      fs.writeFileSync(hwConfigPath, JSON.stringify({ hardwareAcceleration: Boolean(enabled) }, null, 2), 'utf8');
      return true;
    } catch (err) {
      console.error('[MAIN] Failed to save hardware acceleration setting:', err);
      return false;
    }
  });

  ipcMain.handle('relaunch-app', () => {
    try {
      cleanupAllBackgroundProcessesSync();
      app.relaunch();
      app.exit(0);
    } catch (e) {
      console.error('[MAIN] Failed to relaunch app:', e);
    }
  });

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

  // Component 5: Handle unsupported format transcoding requests from the renderer.
  // When the <video> element reports error code 4 (MEDIA_ERR_SRC_NOT_SUPPORTED),
  // the renderer sends this event. We analyze, remux/transcode, and reply with a
  // playable URL.
  ipcMain.on('request-media-transcode', async (event, filePath) => {
    try {
      const resolvedPath = path.resolve(String(filePath || ''));
      if (!pathAccessGuard.isFileAuthorized(resolvedPath)) {
        event.reply('transcode-error', { message: 'Access denied for requested media path' });
        return;
      }

      // .m3u files are text playlists, not media streams — transcoding them makes no sense.
      if (/\.m3u$/i.test(resolvedPath)) {
        console.log('[TRANSCODE] Skipped: file is an .m3u playlist, not a media stream:', resolvedPath);
        event.reply('transcode-error', { message: 'Cannot transcode an .m3u playlist file. Load the playlist via the Playlist panel instead.' });
        return;
      }

      if (!fs.existsSync(resolvedPath)) {
        event.reply('transcode-error', { message: `File not found: ${resolvedPath}` });
        return;
      }

      console.log('[TRANSCODE] Analyzing file for transcoding:', resolvedPath);
      const analysis = await demuxerIntegration.analyze(resolvedPath);

      if (analysis?.error) {
        event.reply('transcode-error', { message: analysis.error });
        return;
      }

      console.log('[TRANSCODE] Starting remux/transcode for:', resolvedPath);
      const result = await demuxerIntegration.remuxForPlayback({ filePath: resolvedPath, time: 0 });

      if (result?.url && !result.error) {
        console.log('[TRANSCODE] Success:', result.url, 'mode:', result.mode);
        event.reply('media-transcoded', {
          url: result.url,
          filePath: resolvedPath,
          mode: result.mode || 'copy'
        });
      } else {
        event.reply('transcode-error', { message: result?.error || 'Transcoding produced no output' });
      }
    } catch (error) {
      console.error('[TRANSCODE] Failed:', error?.message || error);
      event.reply('transcode-error', { message: error?.message || 'Transcoding failed' });
    }
  });

  demuxerIntegration.setPathAccessGuard?.(pathAccessGuard);
  demuxerIntegration.setLocalUrlResolver?.(toLocalMediaUrl);

  const localVideoHelpers = createLocalVideoHelpers({
    path,
    fs,
    dialog,
    app,
    getFfmpegPath,
    demuxerIntegration,
    pathAccessGuard
  });

  localVideoHelpers.registerLocalVideoHandlers({
    ipcMain,
    getWin: getTargetWindow,
    toLocalMediaUrl,
    parseSingleEntryMediaPlaylist,
    isLocalMediaPath,
    mapDemuxTracksForRenderer,
    parseSubtitleTextToCues,
    getMediaProxyOrigin: () => mediaServerOrigin || '',
    pathAccessGuard
  });


  // Enhanced CDN link generator for folder/album files in the renderer

  // Smart probe: determine if a /d/{id} URL is a folder or a direct file
  ipcMain.on('get-youtube-stream', async (event, url) => {
    try {
      console.log('Fetching best stream for:', url);
      const output = await extractYoutubeInfo(url);
      console.log('YT-DLP Response received for:', output.title);

      setActiveYoutubeSession(buildYoutubeSession(output), url); // store snapshot & pageUrl for POT resolution
      const selected = youtubeSession.selected;
      const startupSelected = youtubeSession.startupSelected || selected;
      console.log(
        'YouTube qualities prepared:',
        youtubeSession.qualities.map((entry) => `${entry.label}${entry.hasAudio ? '' : ' (video-only)'}`).join(', ') || 'none'
      );
      console.log('YouTube preferred selected:', selected?.label || 'none');
      console.log('YouTube startup selected:', startupSelected?.label || 'none');

      if (startupSelected?.url) {
        const payload = maybeProxifyPayload({
          url: startupSelected.url,
          audioUrl: startupSelected.audioUrl,
          selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
          audioTracks: youtubeSession.audioTracks || [],
          title: youtubeSession.title,
          isLive: youtubeSession.isLive,
          selectedQuality: startupSelected.formatId, // CHANGED from url to formatId
          preferredQuality: selected?.formatId || startupSelected.formatId, // CHANGED from url to formatId
          transport: startupSelected.transport || 'direct',
          proxyHeaders: startupSelected.proxyHeaders || null,
          qualities: youtubeSession.qualities.map((entry) => ({
            label: entry.label,
            value: entry.formatId,
            audioUrl: entry.audioUrl,
            format: (entry.ext || '').toUpperCase(),
            proxyHeaders: entry.proxyHeaders || null,
            fileSize: entry.fileSize || entry.filesize || null,
            bitrate: entry.bitrate || null
          }))
        });

        event.reply('youtube-stream-ready', payload);
        return;
      }

      if (output?.url && isLikelyDirectMediaUrl(output.url)) {
        event.reply('youtube-stream-ready', {
          url: output.url,
          audioUrl: null,
          title: output.title || 'YouTube Video',
          selectedQuality: 'Default',
          qualities: [{ label: 'Default', value: 'Default' }]
        });
        return;
      }

      event.reply('stream-error', {
        message: 'No stream URL found for this YouTube video.'
      });
    } catch (error) {
      console.error('YT-DLP Error:', error);
      event.reply('stream-error', {
        message: 'Unable to load this URL'
      });
    }
  });
  /**
   * Smart Universal Media Probe using ffprobe.
   * Verifies if a URL is a direct media stream even without file extensions.
   */
  // Parallel probe racing direct vs proxied with 6-second timeout
  async function probeMediaUrl(url, headers = {}) {
    const ffprobePath = getFfprobePath();
    let proxyUrl = null;
    if (mediaServerOrigin && url.startsWith('http') && !url.includes('127.0.0.1')) {
      proxyUrl = `${mediaServerOrigin}/proxy?url=${encodeURIComponent(url)}`;
    }
    return probeStreamParallel(url, {
      ffprobePath,
      headers,
      proxyUrl,
      timeout: 6000,
      raceTimeout: 6000,
    });
  }

  // ── On-demand media probe for the Info modal ──
  ipcMain.handle('probe-current-media', async (_event, url) => {
    if (!url || typeof url !== 'string') return null;

    // ── Route Cache: check before probing ──
    const cachedResult = streamRouteCache.get(url);
    if (cachedResult) {
      console.log('[probe-current-media] Cache HIT for:', url.substring(0, 80));
      return cachedResult;
    }

    try {
      // Unwrap proxy URL to get the real upstream URL
      let realUrl = url;
      let proxyUpstreamUrl = null;
      let isLocal = false;
      let probeHeaders = { 'User-Agent': DESKTOP_USER_AGENT };
      try {
        // Strip URL-encoded surrounding quotes (%22 = ") that can appear when a Windows
        // path was wrapped in quotes before being percent-encoded (e.g. file:///%22C:/...%22)
        const sanitizedUrl = url.replace(/^(file:\/\/\/?|[a-z][a-z0-9+\-.]*:\/\/?)%22(.*?)%22$/i, '$1$2');
        const parsed = new URL(sanitizedUrl !== url ? sanitizedUrl : url);
        if (sanitizedUrl !== url) realUrl = sanitizedUrl;
        if (parsed.pathname.startsWith('/proxy') && parsed.searchParams.has('url')) {
          proxyUpstreamUrl = parsed.searchParams.get('url');
          if (parsed.searchParams.has('rid')) {
            const rid = parsed.searchParams.get('rid');
            const storedItem = proxyRequestHeaderStore.get(rid);
            if (storedItem && storedItem.headers) {
              Object.assign(probeHeaders, storedItem.headers);
              console.log('[probe-current-media] Successfully attached proxy headers via rid:', rid);
            } else {
              console.warn('[probe-current-media] No proxy headers found in store for rid:', rid);
            }
          }
          console.log('[probe-current-media] Unwrapped proxy URL:', proxyUpstreamUrl?.substring(0, 80) + '...');
        } else if (parsed.pathname === '/local-media' && parsed.searchParams.has('path')) {
          const candidateLocalPath = parsed.searchParams.get('path');
          if (!candidateLocalPath || !pathAccessGuard.isFileAuthorized(candidateLocalPath)) {
            return null;
          }
          realUrl = path.resolve(candidateLocalPath);
          isLocal = true;
        } else if (parsed.protocol === 'file:') {
          const { fileURLToPath } = require('url');
          realUrl = fileURLToPath(url);
          if (!pathAccessGuard.isFileAuthorized(realUrl)) {
            return null;
          }
          isLocal = true;
        } else if (parsed.protocol === 'aether-media:') {
          realUrl = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
          if (!pathAccessGuard.isFileAuthorized(realUrl)) {
            return null;
          }
          isLocal = true;
        }
      } catch (err) {
        console.error('[probe-current-media] URL parsing error:', err);
      }

      // Determine the URL to probe with ffprobe
      const ffprobeUrl = proxyUpstreamUrl || realUrl;
      if (!ffprobeUrl) {
        console.error('[probe-current-media] realUrl is empty!');
        return null;
      }
      console.log('[probe-current-media] Probing:', ffprobeUrl.substring(0, 100), isLocal ? '(local)' : '(remote)');

      let result = null;
      try {
        result = await probeMediaUrl(ffprobeUrl, isLocal ? {} : probeHeaders);
        console.log('[probe-current-media] ffprobe result streams count:', result?.streams?.length || 0);
      } catch (err) {
        console.error('[probe-current-media] probeMediaUrl threw error:', err);
      }

      if (!result || (result.streams?.length === 0)) {
        // ── FIX: Retry via LOCAL PROXY URL when bare upstream URL returns 403 ──
        // ffprobe with the raw upstream URL lacks cookies/referer that CDNs require.
        // The local proxy URL (http://127.0.0.1:{port}/proxy?url=...&rid=...) routes
        // through our proxy server which syncs Electron session cookies and stored
        // headers automatically, bypassing any 403/auth issues.
        if (proxyUpstreamUrl && url !== proxyUpstreamUrl) {
          console.log('[probe-current-media] ffprobe got 0 streams — retrying via local proxy URL...');
          try {
            result = await probeMediaUrl(url, {});
            console.log('[probe-current-media] Proxy retry streams count:', result?.streams?.length || 0);
          } catch (retryErr) {
            console.warn('[probe-current-media] Proxy retry failed:', retryErr?.message || retryErr);
          }
        }
      }

      if (!result) {
        console.error('[probe-current-media] probeMediaUrl returned null/empty result.');
      }

      let allStreams = [];
      if (result?.streams && Array.isArray(result.streams)) {
        allStreams = allStreams.concat(result.streams);
      }
      if (result?.programs && Array.isArray(result.programs)) {
        for (const prog of result.programs) {
          if (prog.streams && Array.isArray(prog.streams)) {
            allStreams = allStreams.concat(prog.streams);
          }
        }
      }

      const videoStream = allStreams.find(s => s.codec_type === 'video');
      const audioStream = allStreams.find(s => s.codec_type === 'audio');
      let fileSize = result?.format?.size ? parseInt(result.format.size, 10) : null;

      // Parse FPS from r_frame_rate (format: "30/1" or "24000/1001")
      let fps = null;
      if (videoStream?.r_frame_rate) {
        const parts = videoStream.r_frame_rate.split('/');
        if (parts.length === 2 && parseInt(parts[1], 10) > 0) {
          fps = Math.round((parseInt(parts[0], 10) / parseInt(parts[1], 10)) * 100) / 100;
        } else if (parts.length === 1) {
          fps = parseFloat(parts[0]) || null;
        }
      }

      let bitrate = null;
      // Prefer sum of video+audio stream bitrates for accuracy
      const videoBitrate = videoStream?.bit_rate ? parseInt(videoStream.bit_rate, 10) : 0;
      const audioBitrate = audioStream?.bit_rate ? parseInt(audioStream.bit_rate, 10) : 0;
      if (videoBitrate > 0 && audioBitrate > 0) {
        bitrate = videoBitrate + audioBitrate;
      } else if (videoBitrate > 0) {
        bitrate = videoBitrate;
      } else if (result?.format?.bit_rate) {
        bitrate = parseInt(result.format.bit_rate, 10);
      } else if (audioBitrate > 0) {
        bitrate = audioBitrate;
      }

      let videoCodec = videoStream?.codec_name || null;
      let audioCodec = audioStream?.codec_name || null;
      let width = videoStream?.width || null;
      let height = videoStream?.height || null;
      let resolution = height ? `${height}p` : null;

      // ── HLS Manifest Fallback ──
      // If ffprobe failed or couldn't find bitrate (common for HLS), parse the manifest
      const isHlsUrl = /\.m3u8(?:$|\?|#)/i.test(proxyUpstreamUrl || ffprobeUrl);
      if ((!result || !bitrate) && isHlsUrl) {
        console.log('[probe-current-media] Missing bitrate or result for HLS. Parsing manifest...');
        try {
          const manifestUrl = proxyUpstreamUrl ? url : ffprobeUrl;
          const fetcher = session?.defaultSession?.fetch
            ? session.defaultSession.fetch.bind(session.defaultSession)
            : net?.fetch ? net.fetch.bind(net) : null;
          if (fetcher) {
            // Strip HTTPS referer when fetching through http:// localhost proxy
            // to avoid Chromium's network delegate rejecting HTTPS->HTTP referrers.
            // The proxy already carries the correct upstream headers via the rid parameter.
            const probeFetchHeaders = { ...probeHeaders };
            if (/^http:\/\/127\.0\.0\.1/i.test(manifestUrl)) {
              delete probeFetchHeaders['referer'];
              delete probeFetchHeaders['Referer'];
            }
            const resp = await fetcher(manifestUrl, {
              method: 'GET',
              headers: probeFetchHeaders,
              signal: AbortSignal.timeout(8000)
            });
            const manifestText = await resp.text();
            if (manifestText && manifestText.includes('#EXT')) {
              // Collect ALL bandwidth entries and pick the highest quality variant
              const bandwidthMatches = [...manifestText.matchAll(/BANDWIDTH=(\d+)/gi)];
              const allBandwidths = bandwidthMatches.map(m => parseInt(m[1], 10)).filter(b => b > 0);
              if (allBandwidths.length > 0) {
                bitrate = Math.max(...allBandwidths);
              }

              // Find the highest-bandwidth variant line to extract resolution and codecs from it
              const variantLines = manifestText.split('\n');
              let bestVariantLine = null;
              let bestBw = 0;
              for (const line of variantLines) {
                const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
                if (bwMatch) {
                  const bw = parseInt(bwMatch[1], 10);
                  if (bw >= bestBw) {
                    bestBw = bw;
                    bestVariantLine = line;
                  }
                }
              }

              if (bestVariantLine) {
                const resMatch = bestVariantLine.match(/RESOLUTION=(\d+)x(\d+)/i);
                if (resMatch && !width && !height) {
                  width = parseInt(resMatch[1], 10);
                  height = parseInt(resMatch[2], 10);
                  resolution = `${height}p`;
                }
                const codecsMatchBest = bestVariantLine.match(/CODECS="([^"]+)"/i);
                if (codecsMatchBest && !videoCodec && !audioCodec) {
                  const codecsStr = codecsMatchBest[1];
                  const codecParts = codecsStr.split(',').map(c => c.trim());
                  for (const codec of codecParts) {
                    const lower = codec.toLowerCase();
                    if (lower.startsWith('avc1') || lower.startsWith('avc3')) videoCodec = 'h264';
                    else if (lower.startsWith('hvc1') || lower.startsWith('hev1')) videoCodec = 'hevc';
                    else if (lower.startsWith('vp09') || lower.startsWith('vp9')) videoCodec = 'vp9';
                    else if (lower.startsWith('av01')) videoCodec = 'av1';
                    else if (lower.startsWith('mp4a')) audioCodec = 'aac';
                    else if (lower.startsWith('ac-3') || lower === 'ac3') audioCodec = 'ac3';
                    else if (lower.startsWith('ec-3') || lower === 'eac3') audioCodec = 'eac3';
                    else if (lower.startsWith('opus')) audioCodec = 'opus';
                    else if (lower.startsWith('flac')) audioCodec = 'flac';
                  }
                }
              }
              // Fall back to first-match codecs if the best variant line didn't have CODECS
              if (!videoCodec && !audioCodec) {
                const codecsMatch = manifestText.match(/CODECS="([^"]+)"/i);
                if (codecsMatch) {
                  const codecsStr = codecsMatch[1];
                  const codecParts = codecsStr.split(',').map(c => c.trim());

                  for (const codec of codecParts) {
                    const lower = codec.toLowerCase();
                    if (lower.startsWith('avc1') || lower.startsWith('avc3')) videoCodec = 'h264';
                    else if (lower.startsWith('hvc1') || lower.startsWith('hev1')) videoCodec = 'hevc';
                    else if (lower.startsWith('vp09') || lower.startsWith('vp9')) videoCodec = 'vp9';
                    else if (lower.startsWith('av01')) videoCodec = 'av1';
                    else if (lower.startsWith('mp4a')) audioCodec = 'aac';
                    else if (lower.startsWith('ac-3') || lower === 'ac3') audioCodec = 'ac3';
                    else if (lower.startsWith('ec-3') || lower === 'eac3') audioCodec = 'eac3';
                    else if (lower.startsWith('opus')) audioCodec = 'opus';
                    else if (lower.startsWith('flac')) audioCodec = 'flac';
                    else if (!videoCodec && !audioCodec) {
                      if (/^(video|v)/.test(lower)) videoCodec = codec;
                      else audioCodec = codec;
                    }
                  }
                }
              }
              console.log('[probe-current-media] HLS manifest parsed - updated codecs and bitrate:', { videoCodec, audioCodec, bitrate });

              // ── Segment Probe Fallback ──
              // If codecs are still missing (no CODECS tag in manifest), probe a .ts segment
              if (!videoCodec || !audioCodec) {
                console.log('[probe-current-media] Codecs still missing after manifest parse. Attempting segment probe...');
                try {
                  let segmentManifestText = manifestText;
                  const realUpstreamUrl = proxyUpstreamUrl || ffprobeUrl;
                  let currentManifestUrl = realUpstreamUrl;

                  // If this is a master playlist (has #EXT-X-STREAM-INF), fetch the first sub-playlist
                  if (manifestText.includes('#EXT-X-STREAM-INF')) {
                    const subPlaylistLines = manifestText.split('\n').filter(l => l.trim() && !l.startsWith('#'));
                    if (subPlaylistLines.length > 0) {
                      let subPlaylistUrl = subPlaylistLines[0].trim();
                      if (!subPlaylistUrl.startsWith('http')) {
                        const baseUrl = realUpstreamUrl.substring(0, realUpstreamUrl.lastIndexOf('/') + 1);
                        subPlaylistUrl = baseUrl + subPlaylistUrl;
                      }
                      console.log('[probe-current-media] Fetching sub-playlist for segment probe:', subPlaylistUrl.substring(0, 100));
                      currentManifestUrl = subPlaylistUrl;
                      const subProxyUrl = proxyUpstreamUrl
                        ? `${new URL(url).origin}/proxy?url=${encodeURIComponent(subPlaylistUrl)}`
                        : subPlaylistUrl;
                      const subProbeFetchHeaders = { ...probeHeaders };
                      if (/^http:\/\/127\.0\.0\.1/i.test(subProxyUrl)) {
                        delete subProbeFetchHeaders['referer'];
                        delete subProbeFetchHeaders['Referer'];
                      }
                      const subResp = await fetcher(subProxyUrl, {
                        method: 'GET',
                        headers: subProbeFetchHeaders,
                        signal: AbortSignal.timeout(8000)
                      });
                      segmentManifestText = await subResp.text();
                    }
                  }

                  // Find a .ts segment URL from the (sub-)playlist
                  let segmentUrl = null;
                  
                  // Priority 1: fMP4 initialization segment (init.mp4)
                  const mapMatch = segmentManifestText.match(/#EXT-X-MAP:URI="([^"]+)"/i);
                  if (mapMatch) {
                    segmentUrl = mapMatch[1];
                  } else {
                    // Priority 2: Fallback to middle segment (any non-comment URI in the playlist)
                    const segmentLines = segmentManifestText.split('\n').filter(l => {
                      const trimmed = l.trim();
                      return trimmed && !trimmed.startsWith('#');
                    });
  
                    if (segmentLines.length > 0) {
                      const pickIdx = Math.min(Math.floor(segmentLines.length / 2), segmentLines.length - 1);
                      segmentUrl = segmentLines[pickIdx].trim();
                    }
                  }

                  if (segmentUrl) {
                    if (!segmentUrl.startsWith('http')) {
                      // Resolve relative to the sub-playlist or manifest URL
                      const resolveBase = currentManifestUrl.substring(0, currentManifestUrl.lastIndexOf('/') + 1);
                      segmentUrl = resolveBase + segmentUrl;
                    }
                    // Probe segment through proxy for auth headers
                    const segProxyUrl = proxyUpstreamUrl
                      ? `${new URL(url).origin}/proxy?url=${encodeURIComponent(segmentUrl)}`
                      : segmentUrl;
                    console.log('[probe-current-media] Probing segment:', segmentUrl.substring(0, 100));
                    const segResult = await probeMediaUrl(segProxyUrl, {});
                    if (segResult?.streams?.length > 0) {
                      const segVideo = segResult.streams.find(s => s.codec_type === 'video');
                      const segAudio = segResult.streams.find(s => s.codec_type === 'audio');
                      if (segVideo?.codec_name && !videoCodec) {
                        videoCodec = segVideo.codec_name;
                        console.log('[probe-current-media] Segment probe found video codec:', videoCodec);
                      }
                      if (segAudio?.codec_name && !audioCodec) {
                        audioCodec = segAudio.codec_name;
                        console.log('[probe-current-media] Segment probe found audio codec:', audioCodec);
                      }
                      if (!fps && segVideo?.r_frame_rate) {
                        const fParts = segVideo.r_frame_rate.split('/');
                        if (fParts.length === 2 && parseInt(fParts[1], 10) > 0) {
                          fps = Math.round((parseInt(fParts[0], 10) / parseInt(fParts[1], 10)) * 100) / 100;
                        }
                      }
                      if (!width && !height && segVideo?.width && segVideo?.height) {
                        width = segVideo.width;
                        height = segVideo.height;
                        resolution = `${height}p`;
                        console.log('[probe-current-media] Segment probe found resolution:', resolution);
                      }
                    }
                  }
                } catch (segErr) {
                  console.warn('[probe-current-media] Segment probe fallback error:', segErr?.message || segErr);
                }
              }
            }
          }
        } catch (hlsErr) {
          console.error('[probe-current-media] HLS manifest fallback error:', hlsErr?.message || hlsErr);
        }
      }

      // For local files, use fs.stat; for remote, try HEAD request
      if (!fileSize) {
        if (isLocal) {
          try {
            const fs = require('fs');
            const stat = fs.statSync(realUrl);
            fileSize = stat.size || null;
          } catch { }
        } else if (!isHlsUrl) {
          // Only attempt HEAD for non-HLS URLs — HLS HEAD returns manifest text size, not media size
          try {
            const fetcher = session?.defaultSession?.fetch
              ? session.defaultSession.fetch.bind(session.defaultSession)
              : net?.fetch ? net.fetch.bind(net) : null;
            if (fetcher) {
              const headUrl = proxyUpstreamUrl || realUrl;
              const resp = await fetcher(headUrl, { method: 'HEAD', headers: probeHeaders, signal: AbortSignal.timeout(6000) });
              const cl = resp.headers.get('content-length');
              if (cl && parseInt(cl, 10) > 0) fileSize = parseInt(cl, 10);
            }
          } catch { }
        }
      }

      // ── Computed bitrate from fileSize / duration ──
      // For direct downloads, this is the most accurate overall bitrate.
      // Use it when ffprobe's reported bitrate is missing or suspiciously low.
      const duration = result?.format?.duration ? parseFloat(result.format.duration) : null;
      if (fileSize && duration && duration > 0) {
        const computedBitrate = Math.round((fileSize * 8) / duration); // bits per second
        if (!bitrate || computedBitrate > bitrate * 1.2) {
          // If computed is >20% higher than ffprobe's value, trust the computed one
          console.log(`[probe-current-media] Using computed bitrate: ${(computedBitrate / 1000000).toFixed(2)} Mbps (ffprobe: ${bitrate ? (bitrate / 1000000).toFixed(2) : 'N/A'} Mbps)`);
          bitrate = computedBitrate;
        }
      }

      // ── MSE Compatibility Check ──
      const probeInfo = { format: result?.format?.format_name || (isHlsUrl ? 'hls' : null), videoCodec, audioCodec };
      const mseVerdict = checkMseCompatibility(probeInfo);

      const probeOutput = {
        format: probeInfo.format,
        videoCodec: videoCodec,
        audioCodec: audioCodec,
        fileSize: fileSize || null,
        fps: fps,
        bitrate: bitrate,
        width: width,
        height: height,
        resolution: resolution,
        mseCompatibility: mseVerdict,
      };

      // ── Route Cache: store result ──
      if (probeOutput.videoCodec || probeOutput.audioCodec) {
        streamRouteCache.set(url, probeOutput);
      }

      return probeOutput;
    } catch (err) {
      console.error('[probe-current-media] Error:', err);
      return null;
    }
  });

  // ── Invalidate Stream Route Cache (e.g. on mid-stream MSE failure 4032 / DAI codec switch) ──
  ipcMain.handle('invalidate-stream-route', (_event, url) => {
    if (url && typeof url === 'string') {
      streamRouteCache.remove(url);
      console.log('[stream-route-cache] Invalidated cache entry for:', url.substring(0, 100));
    }
    return true;
  });

  const isUnambiguousMediaUrl = (url, isFromPlaylist = false) => {
    let pathname = String(url || '').toLowerCase();
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch (e) { }

    // If it comes directly from an IPTV playlist, treat .m3u8 as direct media (HLS)
    if (isFromPlaylist && /\.m3u8$/i.test(pathname)) {
      return true;
    }
    // We removed .mp4, .webm, .mov from here because they are often used for HTML pages (e.g. SEO routes).
    return /\.mpd$/i.test(pathname);
  };

  const isPotentialBinaryMediaUrl = (url) => {
    let pathname = String(url || '').toLowerCase();
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch (e) { }
    return /\.(mp4|mkv|webm|avi|mov|m3u8|mpd|ts|m4v|flv)$/i.test(pathname);
  };

  async function checkDirectMediaHeaders(urlStr, headers = {}) {
    const electronFetch = session?.defaultSession?.fetch
      ? session.defaultSession.fetch.bind(session.defaultSession)
      : net?.fetch
        ? net.fetch.bind(net)
        : null;

    if (!electronFetch) return null;

    const ua = headers['User-Agent'] || headers['user-agent'] || DESKTOP_USER_AGENT;
    const referer = headers['Referer'] || headers['referer'] || '';
    const cookie = headers['Cookie'] || headers['cookie'] || '';

    const buildHeaders = (extra = {}) => {
      const h = {
        'User-Agent': ua,
        'Referer': referer,
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        ...extra
      };
      if (cookie) h['Cookie'] = cookie;
      return h;
    };

    const analyzeResponse = (res, resolvedUrl) => {
      if (!res || res.status >= 400) return null;
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const contentDisposition = String(res.headers.get('content-disposition') || '').toLowerCase();

      const isMediaMime = contentType.startsWith('video/') ||
        contentType.startsWith('audio/') ||
        contentType.includes('mpegurl') ||
        contentType.includes('x-mpegurl') ||
        contentType.includes('dash') ||
        contentType.includes('mpd') ||
        contentType.includes('application/octet-stream');

      if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
        return { isHtml: true };
      }

      if (!isMediaMime) return null;

      return {
        isMedia: true,
        contentType,
        contentLength: res.headers.get('content-length') || null,
        contentDisposition,
        finalUrl: resolvedUrl || res.url || null
      };
    };

    // ── Step 0: Resolve redirect chain using Node.js native HTTP ──────
    // Electron's fetch with redirect:'manual' throws "Redirect was cancelled",
    // so we use Node's native https/http modules which properly return 3xx
    // responses with Location headers. This lets us find the final CDN URL
    // that properly supports Range requests.
    let resolvedUrl = urlStr;
    try {
      let currentUrl = urlStr;
      for (let hop = 0; hop < 8; hop++) {
        const finalUrl = await new Promise((resolve, reject) => {
          const parsed = new URL(currentUrl);
          const mod = parsed.protocol === 'https:' ? https : http;
          const reqHeaders = buildHeaders();
          const req = mod.request({
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method: 'HEAD',
            headers: reqHeaders,
            timeout: 5000
          }, (res) => {
            // Consume any data to free the socket
            res.resume();
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              const nextUrl = new URL(res.headers.location, currentUrl).toString();
              console.log(`[SMART-PROBE][REDIRECT] ${res.statusCode} ${currentUrl.substring(0, 80)} -> ${nextUrl.substring(0, 80)}`);
              resolve(nextUrl); // signal: follow this redirect
            } else {
              resolve(null); // signal: no more redirects, this is the final URL
            }
          });
          req.on('error', (e) => reject(e));
          req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
          req.end();
        });

        if (finalUrl) {
          currentUrl = finalUrl;
          continue;
        }
        // No redirect — currentUrl is the final destination
        break;
      }
      resolvedUrl = currentUrl;
      if (resolvedUrl !== urlStr) {
        console.log(`[SMART-PROBE][REDIRECT] Final resolved URL: ${resolvedUrl.substring(0, 120)}`);
      }
    } catch (err) {
      console.log(`[SMART-PROBE][REDIRECT-RESOLVE] Failed for ${urlStr}: ${err.message}`);
      // Fall through — resolvedUrl stays as urlStr
    }

    // ── Step 1: HEAD check (on resolved URL, fallback to original) ──
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await electronFetch(resolvedUrl, {
        method: 'HEAD',
        headers: buildHeaders(),
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timeout);
      // If Electron followed additional redirects, prefer its final URL
      const bestUrl = (res.url && res.url !== resolvedUrl && res.url !== urlStr) ? res.url : resolvedUrl;
      const result = analyzeResponse(res, bestUrl);
      if (result) return result;
    } catch (err) {
      console.log(`[SMART-PROBE][HEAD] Failed/timed out for ${resolvedUrl}: ${err.message}`);
    }

    // ── Step 2: GET with Range on the resolved URL ──
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const res = await electronFetch(resolvedUrl, {
        method: 'GET',
        headers: buildHeaders({ 'Range': 'bytes=0-0' }),
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timeout);
      const bestUrl = (res.url && res.url !== resolvedUrl && res.url !== urlStr) ? res.url : resolvedUrl;
      const result = analyzeResponse(res, bestUrl);
      if (result) return result;
    } catch (err) {
      console.log(`[SMART-PROBE][GET-RANGE] Failed/timed out for ${resolvedUrl}: ${err.message}`);
    }

    return null;
  }

  ipcMain.on('set-downloader-proxy', (event, proxyUrl) => {
    process.env.aether_DOWNLOADER_PROXY = (proxyUrl || '').trim();
    console.log('[SYSTEM] Updated custom downloader proxy to:', process.env.aether_DOWNLOADER_PROXY || 'none');
  });

  let activeFetchId = 0;

  ipcMain.on('abort-capture', () => {
    console.log('[SYSTEM] Aborting active capture by user request');
    activeFetchId++;
    try { abortActiveCapture(); } catch (e) { }
    try { abortActiveYtdlpExtractions(); } catch (e) { }
  });

  ipcMain.on('fetch-online-video', async (event, payload) => {
    const fetchId = ++activeFetchId;
    const isObj = payload && typeof payload === 'object';
    const rawUrl = isObj ? payload.url : payload;
    const customReferer = isObj ? payload.referer : null;
    const iptvHttpHeaders = (isObj && payload.httpHeaders && typeof payload.httpHeaders === 'object') ? payload.httpHeaders : null;
    const isFromPlaylist = isObj ? !!payload.isFromPlaylist : false;
    if (iptvHttpHeaders) {
      console.log('[IPTV-HEADERS] Received from renderer:', JSON.stringify(iptvHttpHeaders).substring(0, 200));
    } else {
      console.log('[IPTV-HEADERS] None received from renderer');
    }
    try { abortActiveCapture(); } catch (e) { }
    try { abortActiveYtdlpExtractions(); } catch (e) { }

    let safeUrl = normalizeManifestQueryUrl(sanitizeIncomingUrl(rawUrl));
    safeUrl = normalizeManifestQueryUrl(safeUrl);

    if (/^magnet:/i.test(safeUrl) || /\.torrent(?:$|\?|#)/i.test(safeUrl)) {
      event.reply('stream-error', {
        message: 'Magnet and torrent links are not supported.'
      });
      return;
    }

    const parsedSafeUrl = (() => {
      try {
        return new URL(safeUrl);
      } catch {
        return null;
      }
    })();
    const safeHost = parsedSafeUrl?.hostname?.toLowerCase() || '';

    const reportCaptureProgress = (message, opts = {}) => {
      if (fetchId !== activeFetchId) return;
      const text = String(message || '').trim();
      if (!text) return;
      if (opts.log !== false) {
        console.log(`[PROGRESS][${opts.engine || 'main'}] ${text}`);
      }
      try {
        event.reply('capture-progress', {
          message: text,
          ...(opts.phase ? { phase: opts.phase } : {}),
          ...(opts.engine ? { engine: opts.engine } : {}),
          ...(typeof opts.depth === 'number' ? { depth: opts.depth } : {}),
        });
      } catch { }
    };

    // ── Smart Universal Probe ──
    const isExcludedHost = parsedSafeUrl && (
      isDrivePlaybackLike(safeUrl) ||
      safeHost.includes('youtube.com') ||
      safeHost.includes('youtu.be') ||
      safeHost.includes('google.com')
    );

    // smartProbeRejected: set to true when the Smart Probe determines the URL is NOT direct media.
    // This prevents later fallbacks (resolveDirectMediaUrl) from re-matching by extension.
    let smartProbeRejected = false;

    if (parsedSafeUrl && !isExcludedHost) {
      let isDirectMedia = false;
      let confirmedMimeType = '';

      if (isUnambiguousMediaUrl(safeUrl, isFromPlaylist)) {
        console.log(`[SMART-PROBE] Fast path for unambiguous media extension: ${safeUrl}`);
        const isDash = /\.mpd(?:$|\?|#)/i.test(safeUrl);
        const isHls = /\.m3u8(?:$|\?|#)/i.test(safeUrl);

        const probeHeadersInput = { 'User-Agent': DESKTOP_USER_AGENT };
        if (customReferer) probeHeadersInput['Referer'] = customReferer;
        if (iptvHttpHeaders) {
          if (iptvHttpHeaders['user-agent']) probeHeadersInput['User-Agent'] = iptvHttpHeaders['user-agent'];
          if (iptvHttpHeaders['referer']) probeHeadersInput['Referer'] = iptvHttpHeaders['referer'];
          if (iptvHttpHeaders['cookie']) probeHeadersInput['Cookie'] = iptvHttpHeaders['cookie'];
        }

        sendMediaReady(event, maybeProxifyPayload({
          url: safeUrl,
          audioUrl: null,
          title: 'Direct Stream',
          selectedQuality: 'Source',
          proxyHeaders: probeHeadersInput,
          isStreamingManifest: isDash || isHls,
          isHls: isHls,
          isDash: isDash,
          format: isDash ? 'DASH' : isHls ? 'HLS' : 'WEB',
          qualities: [{ label: 'Source', value: safeUrl, proxyHeaders: probeHeadersInput, format: isDash ? 'DASH' : isHls ? 'HLS' : 'WEB' }]
        }));
        return;
      }

      console.log(`[SMART-PROBE] Performing fast header check: ${safeUrl}`);
      reportCaptureProgress('Checking direct media...', { engine: 'probe', phase: 'headers' });
      const checkHeaders = { 'User-Agent': DESKTOP_USER_AGENT };
      if (customReferer) checkHeaders['Referer'] = customReferer;
      // Merge IPTV headers for the fast check
      if (iptvHttpHeaders) {
        if (iptvHttpHeaders['user-agent']) checkHeaders['User-Agent'] = iptvHttpHeaders['user-agent'];
        if (iptvHttpHeaders['referer']) checkHeaders['Referer'] = iptvHttpHeaders['referer'];
        if (iptvHttpHeaders['cookie']) checkHeaders['Cookie'] = iptvHttpHeaders['cookie'];
      }

      const headerInfo = await checkDirectMediaHeaders(safeUrl, checkHeaders);

      if (fetchId !== activeFetchId) return; // Abort check after header probe

      if (headerInfo && headerInfo.isHtml) {
        // Server explicitly said text/html — this is a webpage, not a media file.
        console.log(`[SMART-PROBE] Confirmed HTML page via headers, skipping direct media: ${safeUrl}`);
        isDirectMedia = false;
        smartProbeRejected = true;
      } else if (headerInfo && headerInfo.isMedia) {
        // Server confirmed video/audio content type.
        console.log(`[SMART-PROBE] Confirmed media via headers: ${headerInfo.contentType}`);
        isDirectMedia = true;
        confirmedMimeType = headerInfo.contentType;
        if (headerInfo.finalUrl && headerInfo.finalUrl !== safeUrl) {
          console.log(`[SMART-PROBE] Resolved final URL from redirect: ${headerInfo.finalUrl}`);
          safeUrl = headerInfo.finalUrl;
        }
      } else if (isPotentialBinaryMediaUrl(safeUrl)) {
        // Headers were inconclusive (timeout/error) but URL has a media extension.
        // We'll TRY ffprobe, but if it fails we won't force-play — we'll fall through to scrapers.
        console.log(`[SMART-PROBE] Headers inconclusive, URL has media extension. Trying ffprobe as speculative check: ${safeUrl}`);
        isDirectMedia = true;
      } else {
        // No media extension, no header confirmation — skip.
        smartProbeRejected = true;
      }

      if (isDirectMedia) {
        try {
          console.log(`[SMART-PROBE] Checking if direct media: ${safeUrl}`);
          reportCaptureProgress('Analyzing direct stream...', { engine: 'probe', phase: 'ffprobe' });
          const probeHeadersInput = { 'User-Agent': DESKTOP_USER_AGENT };
          if (customReferer) probeHeadersInput['Referer'] = customReferer;
          // Merge IPTV playlist headers (cookie, user-agent, referer) into probe
          if (iptvHttpHeaders) {
            if (iptvHttpHeaders['user-agent']) probeHeadersInput['User-Agent'] = iptvHttpHeaders['user-agent'];
            if (iptvHttpHeaders['referer']) probeHeadersInput['Referer'] = iptvHttpHeaders['referer'];
            if (iptvHttpHeaders['cookie']) probeHeadersInput['Cookie'] = iptvHttpHeaders['cookie'];
          }
          const probeResult = await probeMediaUrl(safeUrl, probeHeadersInput);

          if (fetchId !== activeFetchId) return; // Abort check after ffprobe

          // Build proxyHeaders from customReferer + iptvHttpHeaders
          const probeHeaders = {
            'user-agent': DESKTOP_USER_AGENT,
            'x-aether-force-electron-fetch': '1'
          };
          if (customReferer) {
            probeHeaders['referer'] = customReferer;
          }
          if (iptvHttpHeaders) {
            Object.assign(probeHeaders, iptvHttpHeaders);
          }

          if (probeResult) {
            console.log(`[SMART-PROBE] Confirmed media: ${probeResult.format.format_name}`);
            const videoStream = probeResult.streams.find(s => s.codec_type === 'video');
            const resLabel = (videoStream && videoStream.height) ? `${videoStream.height}p` : 'Source';

            const formatName = String(probeResult.format.format_name || '').toLowerCase();
            const isHls = formatName.includes('hls') || /\.m3u8(?:$|\?|#)/i.test(safeUrl) || confirmedMimeType.includes('mpegurl');
            const isDash = formatName.includes('dash') || /\.mpd(?:$|\?|#)/i.test(safeUrl) || confirmedMimeType.includes('dash') || confirmedMimeType.includes('mpd');

            const audioStream = probeResult.streams.find(s => s.codec_type === 'audio');
            const videoCodec = videoStream ? videoStream.codec_name : null;
            const audioCodec = audioStream ? audioStream.codec_name : null;
            const formatSize = probeResult.format.size ? parseInt(probeResult.format.size, 10) : null;
            const trueFormat = (() => {
              const raw = String(probeResult.format.format_name || '').toLowerCase();
              if (isHls) return 'HLS';
              if (isDash) return 'DASH';
              // Normalize ffprobe's comma-separated format list to a clean label
              if (raw.includes('mp4') || raw.includes('m4a') || raw.includes('mov')) return 'MP4';
              if (raw.includes('matroska') || raw.includes('webm')) return 'MKV';
              if (raw.includes('mpegts') || raw === 'mpegts') return 'TS';
              if (raw.includes('avi')) return 'AVI';
              if (raw.includes('flv')) return 'FLV';
              if (raw.includes('ogg')) return 'OGG';
              if (raw.includes('wav')) return 'WAV';
              if (raw.includes('mp3') || raw.includes('mp2')) return 'MP3';
              if (raw.includes('flac')) return 'FLAC';
              if (raw.includes('aac') || raw.includes('adts')) return 'AAC';
              if (raw.includes('asf') || raw.includes('wmv')) return 'WMV';
              return raw.split(',')[0].trim().toUpperCase() || 'WEB';
            })();

            // ── Non-web-native containers or non-native codecs need stream-remux via /proxy-remux ──
            const NON_WEB_NATIVE = /matroska|avi|flv|asf|wmv|rmvb|vob/i;
            const isAudioUnsupported = audioCodec && !isSupportedAudioCodec(audioCodec);
            const needsRemux = (NON_WEB_NATIVE.test(formatName) || isAudioUnsupported) && !isHls && !isDash;

            if (needsRemux) {
              console.log(`[SMART-PROBE] Container/codec requires remux (format: ${formatName}, audio: ${audioCodec}) — routing through /proxy-remux`);

              // Build ffmpeg -headers string from probe headers
              let ffmpegHeaders = '';
              if (probeHeaders['user-agent'] || probeHeaders['User-Agent']) {
                ffmpegHeaders += `User-Agent: ${probeHeaders['user-agent'] || probeHeaders['User-Agent']}\r\n`;
              } else {
                ffmpegHeaders += `User-Agent: ${DESKTOP_USER_AGENT}\r\n`;
              }
              if (probeHeaders['referer'] || probeHeaders['Referer']) {
                ffmpegHeaders += `Referer: ${probeHeaders['referer'] || probeHeaders['Referer']}\r\n`;
              }
              if (probeHeaders['cookie'] || probeHeaders['Cookie']) {
                ffmpegHeaders += `Cookie: ${probeHeaders['cookie'] || probeHeaders['Cookie']}\r\n`;
              }

              // Collect all streams for track selector
              const allStreams = probeResult.streams.map((s, i) => ({
                index: s.index != null ? s.index : i,
                codec_type: s.codec_type,
                codec_name: s.codec_name,
                width: s.width || 0,
                height: s.height || 0,
                language: s.tags?.language || s.tags?.LANGUAGE || '',
                title: s.tags?.title || s.tags?.TITLE || ''
              }));

              sendMediaReady(event, {
                url: safeUrl,
                audioUrl: null,
                title: 'Direct Stream',
                selectedQuality: resLabel,
                proxyHeaders: probeHeaders,
                format: trueFormat,
                fileSize: formatSize,
                videoCodec: videoCodec,
                audioCodec: audioCodec,
                isRemoteRemux: true,
                remoteDuration: parseFloat(probeResult.format.duration || '0'),
                remoteStreams: allStreams,
                remuxFfmpegHeaders: ffmpegHeaders,
                qualities: [{ label: resLabel, value: safeUrl, format: trueFormat, videoCodec, audioCodec }]
              });
              return;
            }

            sendMediaReady(event, maybeProxifyPayload({
              url: safeUrl,
              audioUrl: null,
              title: 'Direct Stream',
              selectedQuality: resLabel,
              proxyHeaders: probeHeaders,
              isStreamingManifest: isHls || isDash,
              isHls: isHls,
              isDash: isDash,
              format: trueFormat,
              fileSize: formatSize,
              videoCodec: videoCodec,
              audioCodec: audioCodec,
              qualities: [{ label: resLabel, value: safeUrl, proxyHeaders: probeHeaders, format: trueFormat, videoCodec, audioCodec }]
            }));
            return;
          } else if (confirmedMimeType && (confirmedMimeType.match(/^(video|audio)\//) || confirmedMimeType.includes('mpegurl') || confirmedMimeType.includes('dash') || confirmedMimeType.includes('mpd'))) {
            // Fallback: ffprobe failed or returned null, but fast headers CONFIRMED it is a video/audio stream!
            // We play it directly rather than falling back to browser/scraping layers which would fail.
            console.log(`[SMART-PROBE] ffprobe failed but headers explicitly confirmed media. Playing direct stream fallback.`);
            const isHls = confirmedMimeType.includes('mpegurl') || /\.m3u8(?:$|\?|#)/i.test(safeUrl);
            const isDash = confirmedMimeType.includes('dash') || confirmedMimeType.includes('mpd') || /\.mpd(?:$|\?|#)/i.test(safeUrl);

            sendMediaReady(event, maybeProxifyPayload({
              url: safeUrl,
              audioUrl: null,
              title: 'Direct Stream',
              selectedQuality: 'Source',
              proxyHeaders: probeHeaders,
              isStreamingManifest: isHls || isDash,
              isHls: isHls,
              isDash: isDash,
              format: isHls ? 'HLS' : (isDash ? 'DASH' : 'WEB'),
              qualities: [{ label: 'Source', value: safeUrl, proxyHeaders: probeHeaders }]
            }));
            return;
          } else {
            // ffprobe failed AND headers didn't explicitly confirm media.
            // This URL is likely an HTML page with a media extension. Let scrapers handle it.
            console.log(`[SMART-PROBE] ffprobe failed and no header confirmation. Marking as rejected, falling through to scrapers.`);
            smartProbeRejected = true;
          }
        } catch (probeErr) {
          console.warn('[SMART-PROBE] Failed:', probeErr.message);
          // If we had no confirmed mime type, mark as rejected so we don't re-match by extension.
          if (!confirmedMimeType) smartProbeRejected = true;
        }
      }
    }

    if (parsedSafeUrl && /\.(m3u8|m3u)(?:$|\?)/i.test(parsedSafeUrl.pathname)) {
      try {
        const playlistHeaders = pickSafeProxyHeaders({
          'user-agent': DESKTOP_USER_AGENT,
          'accept-language': 'en-US,en;q=0.9',
          accept: 'application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*;q=0.8',
          referer: parsedSafeUrl.origin + '/'
        }) || {};
        const playlistText = await fetchText(safeUrl, playlistHeaders, 12000);
        const directEntry = parseSingleEntryRemotePlaylist(playlistText, safeUrl);
        if (directEntry?.url) {
          sendMediaReady(event, maybeProxifyPayload({
            url: directEntry.url,
            audioUrl: null,
            title: directEntry.title || 'Online Video'
          }));
          return;
        }
      } catch {
        // Ignore and continue with existing flow.
      }
    }

    // Adult site and restricted host checks removed to default to generic capture engine.


    const driveId = extractDriveIdFromUrl(safeUrl);

    let directPayload = null;
    if (!smartProbeRejected) {
      directPayload = resolveDirectMediaUrl(safeUrl);
      if (directPayload?.url) {
        // Inject custom referer into proxyHeaders if user provided one
        const directProxyHeaders = customReferer
          ? { 'user-agent': DESKTOP_USER_AGENT, 'referer': customReferer }
          : null;
        sendMediaReady(event, {
          ...maybeProxifyPayload({ ...directPayload, proxyHeaders: directProxyHeaders }),
          fallbackUrl: driveId ? maybeProxifyUrl(getDriveFallbackUrl(driveId)) : null
        });
        return;
      }
    }

    // Drive fallback logic has been merged into the YouTube handler



    // ── Direct YouTube & Google Drive handler — bypasses Playwright entirely ──────────
    let ytdlpErrorText = '';
    let ytdlpLastError = null;
    let ytdlpAttempted = false;
    let ytdlpRateLimited = false;
    const isDriveUrl = (isDrivePlaybackLike(safeUrl) || isDriveLikeUrl(safeUrl)) && driveId;
    const isYoutubeUrl = safeHost.includes('youtube.com') || safeHost.includes('youtu.be') || safeHost.includes('youtube-nocookie.com') || isDriveUrl;
    if (isYoutubeUrl) {
      ytdlpAttempted = true;
      try {
        const extractionUrl = isDriveUrl ? `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view` : safeUrl;
        console.log(`[YOUTUBE-DIRECT] Extracting via yt-dlp: ${extractionUrl}`);
        reportCaptureProgress(isDriveUrl ? 'Loading Drive media...' : 'Extracting YouTube stream...', {
          engine: isDriveUrl ? 'drive' : 'youtube',
          phase: 'extract'
        });
        const ytOutput = await extractYoutubeInfo(extractionUrl);
        if (fetchId !== activeFetchId) return;

        setActiveYoutubeSession(buildYoutubeSession(ytOutput), safeUrl);
        const selected = youtubeSession.selected;
        const startupSelected = youtubeSession.startupSelected || selected;

        if (startupSelected?.url) {
          // Attempt to extract ranges for startup video and primary audio to use DASH
          const primaryAudio = youtubeSession.audioFormat;
          const isMuxedStartup = startupSelected.audioCodec && startupSelected.audioCodec !== 'none';
          let useDash = false;
          let dashVideoFormat = startupSelected; // the format we'll use for the DASH video track

          if (isMuxedStartup && primaryAudio) {
            // ── Muxed startup but adaptive formats available (Google Drive) ──
            const targetHeight = startupSelected.height || 1080;
            const videoOnlyFormats = youtubeSession.qualities.filter(
              (q) => !q.hasAudio && !q.isManifestBacked && q.url && q.formatId
            );
            // Prefer exact height match, then closest
            let bestAdaptive = videoOnlyFormats.find((q) => q.height === targetHeight);
            if (!bestAdaptive) {
              bestAdaptive = [...videoOnlyFormats]
                .sort((a, b) => Math.abs(a.height - targetHeight) - Math.abs(b.height - targetHeight))[0];
            }

            if (bestAdaptive) {
              dashVideoFormat = bestAdaptive;
              console.log(`[YOUTUBE-DIRECT] Muxed startup detected. Switching to adaptive format ${dashVideoFormat.formatId} (${dashVideoFormat.height}p) for DASH`);
              try {
                console.log('[YOUTUBE-DIRECT] Resolving adaptive stream ranges in parallel for DASH...');
                reportCaptureProgress('Preparing adaptive stream...', { engine: isDriveUrl ? 'drive' : 'youtube', phase: 'adaptive' });
                const isVideoWebm = dashVideoFormat.ext === 'webm' || (dashVideoFormat.codec || '').toLowerCase().includes('vp9') || (dashVideoFormat.codec || '').toLowerCase().includes('av01');
                const isAudioWebm = primaryAudio.ext === 'webm';

                const [videoRanges, audioRanges] = await Promise.all([
                  extractFormatRanges(dashVideoFormat.url, isVideoWebm, dashVideoFormat.proxyHeaders),
                  extractFormatRanges(primaryAudio.url, isAudioWebm, primaryAudio.proxyHeaders || dashVideoFormat.proxyHeaders)
                ]);

                if (videoRanges && audioRanges) {
                  dashVideoFormat.initRange = videoRanges.initRange;
                  dashVideoFormat.indexRange = videoRanges.indexRange;
                  primaryAudio.initRange = audioRanges.initRange;
                  primaryAudio.indexRange = audioRanges.indexRange;
                  useDash = true;
                }
              } catch (rangeErr) {
                console.warn('[YOUTUBE-DIRECT] Failed to resolve adaptive ranges:', rangeErr.message);
              }
            } else {
              console.warn('[YOUTUBE-DIRECT] No video-only adaptive formats found, falling back to progressive.');
            }
          } else if (primaryAudio && !isMuxedStartup) {
            // ── Separate video + audio (standard YouTube) ──
            dashVideoFormat = startupSelected;
            try {
              console.log('[YOUTUBE-DIRECT] Resolving startup stream ranges in parallel for DASH...');
              reportCaptureProgress('Preparing adaptive stream...', { engine: isDriveUrl ? 'drive' : 'youtube', phase: 'adaptive' });
              const isVideoWebm = dashVideoFormat.ext === 'webm' || (dashVideoFormat.codec || '').toLowerCase().includes('vp9') || (dashVideoFormat.codec || '').toLowerCase().includes('av01');
              const isAudioWebm = primaryAudio.ext === 'webm';

              const [videoRanges, audioRanges] = await Promise.all([
                extractFormatRanges(dashVideoFormat.url, isVideoWebm, dashVideoFormat.proxyHeaders),
                extractFormatRanges(primaryAudio.url, isAudioWebm, primaryAudio.proxyHeaders || dashVideoFormat.proxyHeaders)
              ]);

              if (videoRanges && audioRanges) {
                dashVideoFormat.initRange = videoRanges.initRange;
                dashVideoFormat.indexRange = videoRanges.indexRange;
                primaryAudio.initRange = audioRanges.initRange;
                primaryAudio.indexRange = audioRanges.indexRange;
                useDash = true;
              }
            } catch (rangeErr) {
              console.warn('[YOUTUBE-DIRECT] Failed to resolve startup ranges in parallel:', rangeErr.message);
            }
          } else {
            // ── No separate audio at all — try muxed DASH as last resort ──
            try {
              console.log('[YOUTUBE-DIRECT] No separate audio. Resolving muxed stream ranges for DASH...');
              const isVideoWebm = startupSelected.ext === 'webm' || (startupSelected.codec || '').toLowerCase().includes('vp9') || (startupSelected.codec || '').toLowerCase().includes('av01');
              const videoRanges = await extractFormatRanges(startupSelected.url, isVideoWebm, startupSelected.proxyHeaders);

              if (videoRanges && videoRanges.initRange && videoRanges.indexRange) {
                startupSelected.initRange = videoRanges.initRange;
                startupSelected.indexRange = videoRanges.indexRange;
                dashVideoFormat = startupSelected;
                useDash = true;
                console.log('[YOUTUBE-DIRECT] Muxed DASH ranges resolved:', JSON.stringify(videoRanges));
              } else {
                console.warn('[YOUTUBE-DIRECT] Muxed stream has no sidx box — cannot use DASH, falling back to progressive.');
              }
            } catch (rangeErr) {
              console.warn('[YOUTUBE-DIRECT] Failed to resolve muxed stream ranges:', rangeErr.message);
            }
          }

          if (useDash) {
            youtubeSession.useDash = true;
            const dashAudioParam = encodeURIComponent(youtubeSession.selectedAudioTrackId || 'default');
            const dashUrl = `${mediaServerOrigin}/youtube-dash.mpd?session=${activeFetchId}&quality=${startupSelected.formatId}&audio=${dashAudioParam}`;
            console.log('[YOUTUBE-DIRECT] DASH Flow Ready. Manifest:', dashUrl);

            const payload = maybeProxifyPayload({
              url: dashUrl,
              audioUrl: null,
              selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
              audioTracks: youtubeSession.audioTracks || [],
              title: youtubeSession.title,
              isLive: youtubeSession.isLive,
              selectedQuality: startupSelected.formatId,
              preferredQuality: selected?.formatId || startupSelected.formatId,
              transport: 'dash-manifest',
              proxyHeaders: null,
              qualities: youtubeSession.qualities.map((entry) => ({
                label: entry.label,
                value: entry.formatId,
                audioUrl: null,
                format: (entry.ext || '').toUpperCase(),
                proxyHeaders: null,
                fileSize: entry.fileSize || entry.filesize || null,
                bitrate: entry.bitrate || null
              }))
            });

            console.log('[YOUTUBE-DIRECT] Success (DASH):', youtubeSession.title);
            event.reply('youtube-stream-ready', payload);
            return;
          }

          // Fallback: Direct progressive separate video and audio streams
          console.log('[YOUTUBE-DIRECT] Falling back to separate progressive streams');
          const payload = maybeProxifyPayload({
            url: startupSelected.url,
            audioUrl: startupSelected.audioUrl,
            selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
            audioTracks: youtubeSession.audioTracks || [],
            title: youtubeSession.title,
            isLive: youtubeSession.isLive,
            selectedQuality: startupSelected.formatId,
            preferredQuality: selected?.formatId || startupSelected.formatId,
            transport: startupSelected.transport || 'direct',
            proxyHeaders: startupSelected.proxyHeaders || null,
            qualities: youtubeSession.qualities.map((entry) => ({
              label: entry.label,
              value: entry.formatId,
              audioUrl: entry.audioUrl,
              format: (entry.ext || '').toUpperCase(),
              proxyHeaders: entry.proxyHeaders || null,
              fileSize: entry.fileSize || entry.filesize || null,
              bitrate: entry.bitrate || null
            }))
          });

          console.log('[YOUTUBE-DIRECT] Success:', youtubeSession.title, '| qualities:', youtubeSession.qualities.length);
          event.reply('youtube-stream-ready', payload);
          return;
        }

        console.warn('[YOUTUBE-DIRECT] No playable format found, falling back to generic flow.');
      } catch (ytErr) {
        if (fetchId !== activeFetchId) return; // Aborted during YouTube fast-path
        console.warn('[YOUTUBE-DIRECT] yt-dlp extraction failed:', ytErr.message || ytErr);
        ytdlpLastError = ytErr;
        ytdlpErrorText = String(ytErr?.message || '') + ' ' + String(ytErr?.stderr || '');
        if (ytErr?.isRateLimit || classifyYtdlpError(ytdlpErrorText).isRateLimit) {
          ytdlpRateLimited = true;
        }
        // Fall through only when appropriate (avoid hammering YouTube if already rate-limited)
      }
    }

    const shouldTryYtDlpFirst = isYtdlpSupportedSiteUrl(safeUrl) && !isYoutubeUrl;
    if (shouldTryYtDlpFirst) {
      ytdlpAttempted = true;
      try {
        console.log('[FAST-PATH] URL is a yt-dlp supported site. Attempting fast-path extraction:', safeUrl);
        reportCaptureProgress('Extracting video stream...', { engine: 'yt-dlp', phase: 'fast-path' });
        const output = await extractWithRetries(safeUrl, customReferer);
        if (output) {
          const payload = maybeProxifyPayload(
            isDriveLikeUrl(safeUrl) ? buildDriveStreamPayload(output) : buildOnlineStreamPayload(output)
          );
          if (payload?.url) {
            const qualities = buildOnlineQualities(output);
            if (qualities.length > 0) {
              const proxiedQualities = qualities.map((entry) => ({
                ...entry,
                value: maybeProxifyUrl(entry.value || entry.videoUrl, entry.proxyHeaders || payload.proxyHeaders || null),
                videoUrl: maybeProxifyUrl(entry.videoUrl || entry.value, entry.proxyHeaders || payload.proxyHeaders || null),
                audioUrl: maybeProxifyUrl(entry.audioUrl, entry.audioProxyHeaders || entry.proxyHeaders || payload.audioProxyHeaders || payload.proxyHeaders || null),
              }));
              payload.qualities = proxiedQualities;
              syncPayloadSelectionWithQualities(payload, proxiedQualities);
            }
            console.log('[FAST-PATH] Fast-path extraction succeeded.');
            sendMediaReady(event, payload);
            return;
          }
        }
      } catch (fastErr) {
        if (fetchId !== activeFetchId) return; // Aborted during fast-path
        console.log('[FAST-PATH] Fast-path extraction failed, falling back to generic flow:', fastErr.message || fastErr);
        ytdlpLastError = fastErr;
        ytdlpErrorText = String(fastErr?.message || '') + ' ' + String(fastErr?.stderr || '');
        if (fastErr?.isRateLimit || classifyYtdlpError(ytdlpErrorText).isRateLimit) {
          ytdlpRateLimited = true;
        }
      }
    }

    if (fetchId !== activeFetchId) return; // Abort check before Playwright

    if (ytdlpRateLimited) {
      event.reply('stream-error', {
        message: 'YouTube is temporarily rate-limiting requests (HTTP 429). Please wait a minute and retry.',
        isRateLimit: true,
      });
      return;
    }

    if (!directPayload && !isDrivePlaybackLike(safeUrl)) {
      try {
        console.log('Attempting generic Playwright extraction for:', safeUrl);
        const playwrightResult = await fetchMainPlayableVideoUrl(safeUrl, (msg, meta) => {
          reportCaptureProgress(msg, { engine: 'playwright', log: false, ...(meta && typeof meta === 'object' ? meta : {}) });
        }, 0, customReferer);
        if (playwrightResult?.url && !isStubOrErrorUrl(playwrightResult.url)) {
          const cookieAwareProxyHeaders = buildProxyHeadersWithCookies(
            playwrightResult.proxyHeaders || null,
            playwrightResult.cookieString || null
          );

          const browserCapturedHeaders = playwrightResult.browserCapturedHeaders || {};
          const cookieAwareQualityHeaders = Object.fromEntries(
            Object.entries(playwrightResult.qualityHeaders || {}).map(([url, headers]) => [
              url,
              buildProxyHeadersWithCookies(
                {
                  ...(headers || {}),
                  ...(browserCapturedHeaders?.[url] || {})
                },
                playwrightResult.cookieString || null
              )
            ])
          );

          const preferredPlayable = pickPreferredPlayableUrlFromPlaywrightResult({
            ...playwrightResult,
            proxyHeaders: cookieAwareProxyHeaders,
            qualityHeaders: cookieAwareQualityHeaders
          });

          const selectedRawUrl = String(preferredPlayable?.url || playwrightResult.url || '').trim();
          const selectedRawHeaders = buildProxyHeadersWithCookies(
            {
              ...(preferredPlayable?.headers || cookieAwareProxyHeaders || {}),
              ...(browserCapturedHeaders?.[selectedRawUrl] || {})
            },
            playwrightResult.cookieString || null
          ) || null;
          console.log('[PLAYWRIGHT][SELECTED-PLAYABLE]', {
            preferred: selectedRawUrl,
            source: preferredPlayable?.source || 'primary',
            isManifest: isLikelyManifestUrl(selectedRawUrl),
            isAv1: isLikelyAv1Url(selectedRawUrl)
          });

          const proxiedQualities = Array.isArray(playwrightResult.qualities)
            ? playwrightResult.qualities.map((entry) => {
              const rawEntryUrl = String(entry?.value || entry?.videoUrl || entry?.url || '').trim();
              const rawLabel = String(entry?.label || 'undefined');
              const entryHeaders = cookieAwareQualityHeaders?.[rawEntryUrl] || cookieAwareProxyHeaders || null;
              return {
                ...entry,
                label: rawLabel,
                originalValue: rawEntryUrl,
                value: maybeProxifyUrl(rawEntryUrl, entryHeaders)
              };
            })
            : playwrightResult.qualities;
          // Reuse exact matching proxied entry URL so finalUrl === selectedQualityValue strictly
          const matchedProxiedEntry = Array.isArray(proxiedQualities)
            ? (proxiedQualities.find((entry) => entry.originalValue === selectedRawUrl) ||
               proxiedQualities.find((entry) => entry.label === preferredPlayable?.source) ||
               null)
            : null;
          const finalUrl = matchedProxiedEntry?.value || maybeProxifyUrl(selectedRawUrl, selectedRawHeaders);
          const selectedQualityValue = matchedProxiedEntry?.value || null;


          const proxiedAlbumFiles = Array.isArray(playwrightResult.albumFiles)
            ? playwrightResult.albumFiles.map((file, idx) => {
              const rawFileUrl = String(file.url || '').trim();
              const fileHeaders = buildProxyHeadersWithCookies(
                {
                  ...(file.proxyHeaders || playwrightResult.proxyHeaders || {}),
                  ...(playwrightResult.browserCapturedHeaders?.[rawFileUrl] || {})
                },
                playwrightResult.cookieString || null
              );
              return {
                id: file.id || String(idx),
                name: file.name || `File ${idx + 1}`,
                url: maybeProxifyUrl(rawFileUrl, fileHeaders),
                originalUrl: rawFileUrl,
                proxyHeaders: fileHeaders
              };
            })
            : null;

          // ── Production-grade fallback chain ─────────────────────────────
          // Build retry URLs from ALL scored candidates so that if the
          // preferred URL returns 404/403/502, the player automatically
          // falls back to the next-highest-scored working URL.
          const primaryRawUrl = String(playwrightResult.url || '').trim();
          const primaryProxiedUrl = (primaryRawUrl && primaryRawUrl !== selectedRawUrl)
            ? maybeProxifyUrl(primaryRawUrl, cookieAwareProxyHeaders)
            : null;
          const retryUrls = [];

          // 1. Primary URL (if different from selected)
          if (primaryProxiedUrl) retryUrls.push(primaryProxiedUrl);

          // 2. All remaining scored candidates from Playwright capture,
          //    each proxified with its own captured headers.
          if (Array.isArray(playwrightResult.scoredFallbackUrls)) {
            for (const fb of playwrightResult.scoredFallbackUrls) {
              const fbRawUrl = String(fb.url || '').trim();
              if (!fbRawUrl || fbRawUrl === selectedRawUrl || fbRawUrl === primaryRawUrl) continue;
              const fbHeaders = buildProxyHeadersWithCookies(
                {
                  ...(fb.headers || {}),
                  ...(playwrightResult.browserCapturedHeaders?.[fbRawUrl] || {})
                },
                playwrightResult.cookieString || null
              );
              const proxied = maybeProxifyUrl(fbRawUrl, fbHeaders);
              if (proxied && !retryUrls.includes(proxied)) {
                retryUrls.push(proxied);
              }
            }
          }

          console.log(`[PLAYWRIGHT][FALLBACK-CHAIN] ${retryUrls.length} fallback URL(s) built for retry`);

          sendMediaReady(event, {
            url: finalUrl,
            title: playwrightResult.title,
            qualities: proxiedQualities,
            selectedQuality: selectedQualityValue,
            proxyHeaders: selectedRawHeaders,
            qualityHeaders: cookieAwareQualityHeaders,
            proxyConfig: playwrightResult.proxyConfig || null,
            cookies: playwrightResult.cookies || null,
            cookieString: playwrightResult.cookieString || null,
            segmentHeaders: playwrightResult.segmentHeaders || null,
            albumFiles: proxiedAlbumFiles,
            albumName: playwrightResult.albumName,
            isStreamingManifest: !!preferredPlayable?.url && isLikelyManifestUrl(selectedRawUrl) ? true : !!playwrightResult.isStreamingManifest,
            isHls: !!preferredPlayable?.url && /\.m3u8(?:$|\?|#)/i.test(selectedRawUrl) ? true : !!playwrightResult.isHls,
            isDash: !!preferredPlayable?.url && /\.mpd(?:$|\?|#)/i.test(selectedRawUrl) ? true : !!playwrightResult.isDash,
            isLive: !!playwrightResult.isLive,
            format: (() => {
              if (/\.m3u8(?:$|\?|#)/i.test(selectedRawUrl) || playwrightResult.isHls) return 'HLS';
              if (/\.mpd(?:$|\?|#)/i.test(selectedRawUrl) || playwrightResult.isDash) return 'DASH';
              if (/[\?&]download[=&]|\/download[\/&?]|(?:^|&)download(?:&|$)/i.test(selectedRawUrl)) return 'DL';

              const lowerUrl = selectedRawUrl.toLowerCase();
              if (lowerUrl.includes('.mp4')) return 'AVC';
              if (lowerUrl.includes('.webm')) return 'VP9';
              if (lowerUrl.includes('.mkv')) return 'MKV';

              return 'WEB';
            })(),
            sourcePageUrl: playwrightResult.sourcePageUrl || safeUrl,
            // ── FIX B (cont.): Forward iframe URL so start-download can pass correct
            // --referer to yt-dlp without referencing the out-of-scope playwrightResult.
            sourceFrameUrl: playwrightResult.sourceFrameUrl || null,
            mediaOrigin: playwrightResult.mediaOrigin || null,
            baseMediaUrl: playwrightResult.baseMediaUrl || null,
            subtitles: playwrightResult.subtitles || [],
            defaultSubtitleUrl: playwrightResult.defaultSubtitleUrl || null,
            drmKeys: playwrightResult.drmKeys || null,
            retryUrls: retryUrls,
            fallbackUrl: primaryProxiedUrl || null
          });
          return;
        }
      } catch (error) {
        console.warn('Generic Playwright failed:', error.message || error);
      }
    }

    if (fetchId !== activeFetchId) return;

    try {
      if (ytdlpAttempted) {
        throw ytdlpLastError || new Error(ytdlpErrorText || 'yt-dlp extraction failed');
      }
      console.log('Resolving online video URL:', safeUrl);
      reportCaptureProgress('Trying backup extractor...', { engine: 'yt-dlp', phase: 'fallback' });
      const output = await extractWithRetries(safeUrl, customReferer);
      if (fetchId !== activeFetchId) return;

      const payload = maybeProxifyPayload(
        isDriveLikeUrl(safeUrl) ? buildDriveStreamPayload(output) : buildOnlineStreamPayload(output)
      );

      if (payload?.url) {
        if (isDriveLikeUrl(safeUrl)) {
          const qualities = buildDriveQualities(output);
          if (qualities.length > 0) {
            payload.qualities = qualities;
            payload.selectedQuality = qualities[0].value || qualities[0].videoUrl;
          }
        } else {
          const qualities = buildOnlineQualities(output);
          if (qualities.length > 0) {
            payload.qualities = qualities;
            payload.selectedQuality = qualities[0].value || qualities[0].videoUrl;
          }
        }

        if (Array.isArray(payload.qualities)) {
          payload.qualities = payload.qualities.map((entry) => ({
            ...entry,
            value: maybeProxifyUrl(entry.value || entry.videoUrl, entry.proxyHeaders || payload.proxyHeaders || null),
            videoUrl: maybeProxifyUrl(entry.videoUrl || entry.value, entry.proxyHeaders || payload.proxyHeaders || null),
            audioUrl: maybeProxifyUrl(entry.audioUrl, entry.audioProxyHeaders || entry.proxyHeaders || payload.audioProxyHeaders || payload.proxyHeaders || null),
          }));
          syncPayloadSelectionWithQualities(payload, payload.qualities);
        }

        sendMediaReady(event, payload);
      } else {
        const isRateLimit = typeof ytdlpErrorText === 'string' && (ytdlpErrorText.includes('429') || ytdlpErrorText.includes('Too Many Requests'));
        event.reply('stream-error', {
          message: 'No playable stream found for this URL.',
          isRateLimit
        });
      }
    } catch (error) {
      if (fetchId !== activeFetchId) return;
      console.error('Online stream extraction failed:', error);
      if (!smartProbeRejected) {
        const fallbackDirectPayload = resolveDirectMediaUrl(safeUrl);
        if (fallbackDirectPayload?.url) {
          // Inject custom referer into proxyHeaders if user provided one
          const directProxyHeaders = customReferer
            ? { 'user-agent': DESKTOP_USER_AGENT, 'referer': customReferer }
            : null;
          sendMediaReady(event, {
            ...maybeProxifyPayload({ ...fallbackDirectPayload, proxyHeaders: directProxyHeaders }),
            fallbackUrl: null
          });
          return;
        }
      }

      const lines = String(error?.stderr || '').split('\n').map(l => l.trim()).filter(Boolean);
      let errorMessage = 'Unable to load this URL. The stream may be unavailable, rate-limited, or unsupported.';

      // Look for a specific error line, ignoring warnings
      const errorLine = lines.find(line => line.toLowerCase().startsWith('error:'));
      if (errorLine) {
        errorMessage = errorLine.replace(/^error:\s*/i, '');
        // Clean up common yt-dlp extractor prefixes like "[youtube] xxxxx: "
        errorMessage = errorMessage.replace(/^\[[^\]]+\]\s*[^:]+:\s*/, '');
      }

      const isRateLimit =
        ytdlpRateLimited ||
        Boolean(error?.isRateLimit) ||
        (typeof ytdlpErrorText === 'string' && (ytdlpErrorText.includes('429') || ytdlpErrorText.includes('Too Many Requests'))) ||
        classifyYtdlpError(String(error?.stderr || '')).isRateLimit;

      event.reply('stream-error', {
        message: errorMessage,
        isRateLimit
      });
    }
  });

  const applyYoutubeAudioTrackSelection = (audioTrack, fallbackProxyHeaders = null) => {
    if (!youtubeSession || !audioTrack || !audioTrack.url) return;
    youtubeSession.selectedAudioTrackId = audioTrack.id;
    youtubeSession.qualities.forEach((q) => {
      if (!q.isManifestBacked) q.audioUrl = audioTrack.url;
    });
    const inferredExt = audioTrack.ext || (String(audioTrack.acodec || '').toLowerCase().includes('opus') ? 'webm' : 'm4a');
    youtubeSession.audioFormat = {
      ...(youtubeSession.audioFormat || {}),
      url: audioTrack.url,
      format_id: audioTrack.formatId || youtubeSession.audioFormat?.format_id || 'audio',
      ext: inferredExt,
      acodec: audioTrack.acodec || (inferredExt === 'webm' ? 'opus' : 'mp4a.40.2'),
      tbr: audioTrack.tbr || youtubeSession.audioFormat?.tbr || 128,
      proxyHeaders: audioTrack.proxyHeaders || fallbackProxyHeaders || null,
      initRange: null,
      indexRange: null,
    };
  };

  const buildYoutubeSwitchPayload = async (quality, currentTime) => {
    if (youtubeSession.useDash) {
      const isMuxedVideo = Boolean(quality.audioCodec && quality.audioCodec !== 'none');
      let audioFormat = isMuxedVideo ? null : youtubeSession.audioFormat;

      if (!quality.initRange || !quality.indexRange) {
        try {
          console.log('[YOUTUBE-DIRECT] Resolving video ranges on the fly for:', quality.formatId);
          const isWebm = quality.ext === 'webm' || (quality.codec || '').toLowerCase().includes('vp9') || (quality.codec || '').toLowerCase().includes('av01');
          const ranges = await extractFormatRanges(quality.url, isWebm, quality.proxyHeaders);
          if (ranges) {
            quality.initRange = ranges.initRange;
            quality.indexRange = ranges.indexRange;
          }
        } catch (rangeErr) {
          console.warn('[YOUTUBE-DIRECT] Failed to resolve quality ranges on the fly:', rangeErr.message);
        }
      }

      if (audioFormat && (!audioFormat.initRange || !audioFormat.indexRange)) {
        try {
          console.log('[YOUTUBE-DIRECT] Resolving audio ranges on the fly for:', audioFormat.format_id || youtubeSession.selectedAudioTrackId);
          const isAudioWebm = audioFormat.ext === 'webm' || String(audioFormat.acodec || '').toLowerCase().includes('opus');
          const aRanges = await extractFormatRanges(audioFormat.url, isAudioWebm, audioFormat.proxyHeaders || quality.proxyHeaders);
          if (aRanges) {
            audioFormat.initRange = aRanges.initRange;
            audioFormat.indexRange = aRanges.indexRange;
          }
        } catch (audioRangeErr) {
          console.warn('[YOUTUBE-DIRECT] Failed to resolve audio ranges on the fly:', audioRangeErr.message);
        }
      }

      const videoReady = Boolean(quality.initRange && quality.indexRange);
      const audioReady = !audioFormat || Boolean(audioFormat.initRange && audioFormat.indexRange);
      if (videoReady && audioReady) {
        const dashAudioParam = encodeURIComponent(youtubeSession.selectedAudioTrackId || 'default');
        const dashUrl = `${mediaServerOrigin}/youtube-dash.mpd?session=${activeFetchId}&quality=${quality.formatId}&audio=${dashAudioParam}`;
        return maybeProxifyPayload({
          url: dashUrl,
          audioUrl: null,
          currentTime,
          selectedQuality: quality.formatId,
          selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
          transport: 'dash-manifest',
          proxyHeaders: null,
          title: youtubeSession.title,
          isLive: youtubeSession.isLive,
          audioTracks: youtubeSession.audioTracks || [],
          qualities: youtubeSession.qualities.map((entry) => ({
            label: entry.label,
            value: entry.formatId,
            audioUrl: null,
            format: (entry.ext || '').toUpperCase(),
            proxyHeaders: null,
            fileSize: entry.fileSize || entry.filesize || null,
            bitrate: entry.bitrate || null
          }))
        });
      }
      console.warn('[YOUTUBE-DIRECT] DASH ranges not resolvable, falling back to progressive');
    }

    return maybeProxifyPayload({
      url: quality.url,
      audioUrl: quality.audioUrl || (youtubeSession.audioFormat?.url || null),
      currentTime,
      selectedQuality: quality.formatId,
      selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
      transport: quality.transport || 'direct',
      proxyHeaders: quality.proxyHeaders || null,
      title: youtubeSession.title,
      isLive: youtubeSession.isLive,
      audioTracks: youtubeSession.audioTracks || [],
      qualities: youtubeSession.qualities.map((entry) => ({
        label: entry.label,
        value: entry.formatId,
        audioUrl: entry.audioUrl,
        format: (entry.ext || '').toUpperCase(),
        proxyHeaders: entry.proxyHeaders || null,
        fileSize: entry.fileSize || entry.filesize || null,
        bitrate: entry.bitrate || null
      }))
    });
  };

  ipcMain.on('set-youtube-quality', async (event, payload) => {
    try {
      const qualityId = String(payload?.qualityId || '');
      const currentTime = Number(payload?.currentTime || 0);
      const quality = youtubeSession.qualityMap[qualityId] || youtubeSession.selected || youtubeSession.qualities?.[0];

      if (!quality?.url) {
        console.warn('Unknown quality id:', qualityId, 'Available keys:', Object.keys(youtubeSession?.qualityMap || {}));
        return;
      }

      // Re-affirm requested audio track across quality changes when provided
      const requestedTrackId = payload?.audioTrackId ? String(payload.audioTrackId) : '';
      if (requestedTrackId && requestedTrackId !== youtubeSession.selectedAudioTrackId && Array.isArray(youtubeSession.audioTracks)) {
        const matchedTrack = youtubeSession.audioTracks.find((t) => t.id === requestedTrackId);
        if (matchedTrack && matchedTrack.url && !matchedTrack.isMissingPot) {
          applyYoutubeAudioTrackSelection(matchedTrack, quality.proxyHeaders);
        }
      }

      youtubeSession.selected = quality;
      const responsePayload = await buildYoutubeSwitchPayload(quality, currentTime);
      event.reply('youtube-quality-switched', responsePayload);
    } catch (error) {
      console.error('Quality switch failed:', error);
    }
  });

  /* ─── Lazy POT resolver via YouTube InnerTube API ────────────────────
   * When a dubbed audio track has isMissingPot=true its yt-dlp URL was
   * obtained from the iOS client and will return HTTP 403 without a PO
   * token.
   *
   * Root cause of the original Playwright approach failing:
   *   ytInitialPlayerResponse.streamingData.adaptiveFormats in the HTML
   *   contains NO url fields — YouTube serves undecrypted format data in
   *   the page HTML and the JS player calls /youtubei/v1/player to get
   *   real signed URLs at runtime.
   *
   * Fix: call the InnerTube /youtubei/v1/player API directly from Node.js
   * using the WEB client context. This returns all adaptive formats with
   * real signed URLs — no browser, no Playwright, ~400 ms.
   * ─────────────────────────────────────────────────────────────────── */
  async function resolveMissingPotAudioUrl(trackRequest, sessionOverride = null) {
    const reqObj = (trackRequest && typeof trackRequest === 'object')
      ? trackRequest
      : { audioTrackId: String(trackRequest || '') };
    const audioTrackId = String(reqObj.audioTrackId || '');
    const pageUrl = reqObj.pageUrl || sessionOverride?.pageUrl || youtubeSession?.pageUrl;
    if (!pageUrl) throw new Error('[POT] No YouTube pageUrl stored on session');

    const videoId = reqObj.videoId || sessionOverride?.videoId || extractYoutubeVideoId(pageUrl);
    if (!videoId) throw new Error('[POT] Cannot parse video ID from: ' + pageUrl);

    const inflightKey = `${videoId}:${audioTrackId}`;
    // Deduplicate only within the SAME (videoId, audioTrackId) pair.
    if (potResolutionInFlight.has(inflightKey)) {
      return potResolutionInFlight.get(inflightKey);
    }

    const promise = (async () => {
      console.log('[POT] Calling InnerTube API for dubbed URL, videoId:', videoId, 'track:', audioTrackId);

      // Extract requested language and role from track metadata or ID
      // (ID may be `yt-audio-bn`, `yt-audio-pt-br:dubbed`, or `yt-audio-en.3`)
      const matchedTrackMeta = Array.isArray(sessionOverride?.audioTracks)
        ? sessionOverride.audioTracks.find((t) => String(t?.id || '') === audioTrackId)
        : (Array.isArray(youtubeSession?.audioTracks)
            ? youtubeSession.audioTracks.find((t) => String(t?.id || '') === audioTrackId)
            : null);
      const rawSuffix = audioTrackId.replace(/^yt-audio-/, '').toLowerCase();
      const langCode = String(reqObj.language || matchedTrackMeta?.language || rawSuffix.split(':')[0].split('.')[0]).toLowerCase();
      const targetRole = String(reqObj.role || matchedTrackMeta?.role || (rawSuffix.includes(':') ? rawSuffix.split(':')[1] : '')).toLowerCase();
      const targetRawTrackId = (reqObj.rawTrackId || matchedTrackMeta?.rawTrackId)
        ? String(reqObj.rawTrackId || matchedTrackMeta?.rawTrackId).toLowerCase()
        : null;

      const decodeXtagsFields = (xtags) => {
        if (!xtags) return null;
        try {
          const decoded = Buffer.from(String(xtags), 'base64').toString('utf8');
          const langPair = decoded.match(/(?:^|[\x00-\x1f:])lang[:=]?([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?)/i);
          const acontPair = decoded.match(/(?:^|[\x00-\x1f:])acont[:=]?([a-zA-Z0-9_-]+)/i);
          return {
            lang: langPair ? langPair[1].toLowerCase() : null,
            acont: acontPair ? acontPair[1].toLowerCase() : null,
          };
        } catch {
          return null;
        }
      };

      const isDrcFormat = (f) => {
        const fid = String(f?.itag || f?.format_id || '').toLowerCase();
        const note = String(f?.format_note || '').toLowerCase();
        return Boolean(f?.isDrc || f?.is_drc || /-drc\b/i.test(fid) || /\bdrc\b/i.test(note));
      };

      const isDubbedFormat = (f) => {
        const at = f.audioTrack || {};
        const x = decodeXtagsFields(f.xtags);
        if (x?.acont && (x.acont.includes('dub') || x.acont.includes('desc'))) return true;
        return !at.audioIsDefault && Boolean(at.id) && at.id !== 'en.0' && at.id !== 'und.0';
      };

      const matchByLang = (f) => {
        const at = f.audioTrack || {};
        const atId = String(at.id || f.audio_track_id || '').toLowerCase();
        if (targetRawTrackId && atId && atId === targetRawTrackId) return true;
        if (atId && langCode && (atId === langCode || atId.startsWith(langCode + '.'))) return true;
        const fLang = String(f.language || '').toLowerCase();
        if (fLang && langCode && (fLang === langCode || fLang.split('-')[0] === langCode.split('-')[0])) return true;
        const x = decodeXtagsFields(f.xtags);
        if (x?.lang && langCode && (x.lang === langCode || x.lang.split('-')[0] === langCode.split('-')[0])) return true;
        return false;
      };

      const matchRole = (f) => {
        if (!targetRole || targetRole === 'standard') return true;
        const note = String(f?.format_note || f?.audioTrack?.displayName || '').toLowerCase();
        const x = decodeXtagsFields(f.xtags);
        const acont = x?.acont || '';
        if (targetRole === 'descriptive') return note.includes('descriptive') || acont.includes('desc');
        if (targetRole === 'dubbed' || targetRole === 'auto-dubbed') return isDubbedFormat(f);
        if (targetRole === 'original') return Boolean(f.audioTrack?.audioIsDefault || f.is_default || f.is_original_audio || acont.includes('orig'));
        return true;
      };

      const pickPreferredFormat = (formats) => {
        const langMatches = formats.filter(matchByLang);
        if (langMatches.length === 0) return null;

        const roleMatches = langMatches.filter(matchRole);
        const rolePool = roleMatches.length > 0 ? roleMatches : langMatches;

        const nonDrc = rolePool.filter((f) => !isDrcFormat(f));
        const pool = nonDrc.length > 0 ? nonDrc : rolePool;

        const dubbedPool = pool.filter(isDubbedFormat);
        const finalPool = (targetRole === 'dubbed' || targetRole === 'auto-dubbed') && dubbedPool.length > 0
          ? dubbedPool
          : pool;

        const sorted = [...finalPool].sort((a, b) => {
          const aM4a = String(a?.mimeType || a?.ext || '').includes('mp4') || a?.ext === 'm4a' ? 1 : 0;
          const bM4a = String(b?.mimeType || b?.ext || '').includes('mp4') || b?.ext === 'm4a' ? 1 : 0;
          if (aM4a !== bM4a) return bM4a - aM4a;
          const aKbps = Math.round(Number(a?.bitrate || 0) / 1000) || Number(a?.abr || 0);
          const bKbps = Math.round(Number(b?.bitrate || 0) / 1000) || Number(b?.abr || 0);
          return bKbps - aKbps;
        });

        return sorted.find((f) => {
          const kbps = Math.round(Number(f?.bitrate || 0) / 1000) || Number(f?.abr || 0);
          return kbps >= 96 && kbps <= 160;
        }) || sorted[0] || null;
      };

      // ── Step 1: InnerTube /youtubei/v1/player request ───────────────────
      const requestBody = JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240726.00.00',
            hl: 'en',
            gl: 'US',
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
            timeZone: 'America/New_York',
            utcOffsetMinutes: -300,
          }
        },
        playbackContext: {
          contentPlaybackContext: {
            signatureTimestamp: 20082,
            autoCaptionSettings: { language: 'en', translationLanguage: null },
          }
        },
        racyCheckOk: true,
        contentCheckOk: true,
      });

      const apiUrl = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
      const requestHeaders = {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': '2.20240726.00.00',
        'Origin': 'https://www.youtube.com',
        'Referer': pageUrl,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      };

      let match = null;
      let innerTubeStale = false;

      try {
        const responseJson = await new Promise((resolve, reject) => {
          const req = https.request(apiUrl, {
            method: 'POST',
            headers: { ...requestHeaders, 'Content-Length': Buffer.byteLength(requestBody) },
          }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
              try { resolve(JSON.parse(data)); }
              catch (e) { reject(new Error('[POT] InnerTube response not JSON: ' + data.slice(0, 200))); }
            });
          });
          req.on('error', reject);
          req.setTimeout(15_000, () => { req.destroy(); reject(new Error('[POT] InnerTube request timed out')); });
          req.write(requestBody);
          req.end();
        });

        const adaptiveFormats = responseJson?.streamingData?.adaptiveFormats;
        if (Array.isArray(adaptiveFormats) && adaptiveFormats.length > 0) {
          const audioOnly = adaptiveFormats.filter(f => f.mimeType && f.mimeType.startsWith('audio/'));
          const audioWithUrls = audioOnly.filter(f => Boolean(f.url));
          if (audioWithUrls.length > 0) {
            match = pickPreferredFormat(audioWithUrls);
          } else if (audioOnly.some(f => f.signatureCipher || f.cipher)) {
            innerTubeStale = true;
            console.warn('[POT] InnerTube returned signatureCipher audio formats — hardcoded clientVersion/sts likely stale, trying yt-dlp fallback');
          } else {
            innerTubeStale = true;
          }
        } else {
          innerTubeStale = true;
        }
      } catch (innerErr) {
        innerTubeStale = true;
        console.warn('[POT] InnerTube request failed, falling back to yt-dlp:', innerErr.message);
      }

      // ── Step 2: Staleness fallback via yt-dlp + ELECTRON_RUN_AS_NODE ────
      if (!match && innerTubeStale) {
        try {
          const ytRes = await ytDlpManager.runYtDlpJson(pageUrl, {
            dumpSingleJson: true,
            ignoreConfig: true,
            noPlaylist: true,
            noCheckCertificates: true,
            jsRuntimes: ytDlpManager.resolveJsRuntimeArg(),
            socketTimeout: 15,
          }, {
            timeoutMs: 20000,
          });
          const ytFormats = Array.isArray(ytRes?.formats) ? ytRes.formats : [];
          const ytAudio = ytFormats.filter(
            (f) => f && f.url && f.vcodec === 'none' && f.acodec && f.acodec !== 'none' && !isMissingPotFormat(f)
          );
          match = pickPreferredFormat(ytAudio);
        } catch (fallbackErr) {
          console.warn('[POT] yt-dlp fallback failed:', fallbackErr.message);
        }
      }

      if (!match || !match.url) {
        throw new Error(`[POT] No verified audio track found for video ${videoId}, lang: ${langCode}`);
      }

      // ── Step 3: Mandatory Range probe before trusting resolved URL ──────
      const probe = await probePlayableRangeUrl(match.url, {
        'User-Agent': DESKTOP_USER_AGENT,
        'Referer': 'https://www.youtube.com/',
      }, 6000);
      if (!probe.ok) {
        throw new Error(`[POT] Resolved URL failed Range probe (status=${probe.status}, ct=${probe.contentType}) for ${videoId}:${audioTrackId}`);
      }

      const resolvedFormatId = String(match.itag || match.format_id || '');
      const resolvedExt = String(match.ext || (String(match.mimeType || '').includes('webm') ? 'webm' : 'm4a'));
      const resolvedCodec = String(match.acodec || match.mimeType || (resolvedExt === 'webm' ? 'opus' : 'mp4a.40.2'));

      console.log('[POT] Verified resolved URL for', inflightKey, '— format:', resolvedFormatId, 'status:', probe.status);
      return {
        url: match.url,
        formatId: resolvedFormatId,
        ext: resolvedExt,
        acodec: resolvedCodec,
      };
    })();

    // Store so rapid double-clicks on the SAME video+track share the same promise.
    potResolutionInFlight.set(inflightKey, promise);
    promise.catch(() => { });
    promise.finally(() => potResolutionInFlight.delete(inflightKey));
    return promise;
  }

  ipcMain.on('set-youtube-audio-track', async (event, payload) => {
    const audioTrackId = String(payload?.audioTrackId || '');
    const qualityId = String(payload?.qualityId || '');
    const currentTime = Number(payload?.currentTime || 0);

    try {
      const sessionSnapshotAtCall = youtubeSession;
      const expectedSessionId = sessionSnapshotAtCall?.sessionId || null;
      const expectedPageUrl = sessionSnapshotAtCall?.pageUrl || null;
      const expectedVideoId = sessionSnapshotAtCall?.videoId || extractYoutubeVideoId(expectedPageUrl);

      let quality = sessionSnapshotAtCall?.qualityMap?.[qualityId] || sessionSnapshotAtCall?.selected || sessionSnapshotAtCall?.qualities?.[0];
      if (!quality) {
        console.warn('[YT-AUDIO] Unknown quality id:', qualityId);
        return;
      }

      const audioTrack = (sessionSnapshotAtCall?.audioTracks || []).find((t) => t.id === audioTrackId);
      if (!audioTrack) {
        console.warn('[YT-AUDIO] Unknown audio track id:', audioTrackId);
        return;
      }

      if (!quality?.url) {
        console.warn('[YT-AUDIO] Quality has no URL:', qualityId);
        return;
      }

      // ── MISSING POT: resolve live signed URL via InnerTube + Range probe ──
      if (audioTrack.isMissingPot) {
        console.log('[YT-AUDIO] MISSING POT track — resolving for:', audioTrack.label);

        event.reply('youtube-audio-resolving', { audioTrackId, trackLabel: audioTrack.label });

        try {
          const resolved = await resolveMissingPotAudioUrl({
            audioTrackId,
            pageUrl: expectedPageUrl,
            videoId: expectedVideoId,
            language: audioTrack.language,
            role: audioTrack.role,
            rawTrackId: audioTrack.rawTrackId,
          });
          const resolvedUrl = typeof resolved === 'string' ? resolved : resolved.url;

          // Patch the resolved URL into the owning session's audioTrack & rawData.formats
          audioTrack.url = resolvedUrl;
          audioTrack.isMissingPot = false;
          if (typeof resolved === 'object') {
            if (resolved.formatId) audioTrack.formatId = resolved.formatId;
            if (resolved.ext) audioTrack.ext = resolved.ext;
            if (resolved.acodec) audioTrack.acodec = resolved.acodec;
          }
          if (Array.isArray(audioTrack.qualities)) {
            audioTrack.qualities.forEach(q => { q.value = resolvedUrl; });
          }

          if (Array.isArray(sessionSnapshotAtCall?.rawData?.formats)) {
            const trackLang = String(audioTrack.language || '').toLowerCase();
            for (const fmt of sessionSnapshotAtCall.rawData.formats) {
              if (!fmt || fmt.vcodec !== 'none' || !fmt.acodec || fmt.acodec === 'none') continue;
              const fmtLang = String(fmt.language || '').toLowerCase();
              const fmtTrackId = String(fmt.audio_track_id || '').toLowerCase();
              const idMatch = resolved?.formatId && String(fmt.format_id) === String(resolved.formatId);
              const trackMatch = audioTrack.rawTrackId && fmtTrackId === String(audioTrack.rawTrackId).toLowerCase();
              const langMatch = trackLang && fmtLang === trackLang && isMissingPotFormat(fmt);
              if (idMatch || trackMatch || langMatch) {
                fmt.url = resolvedUrl;
                if (typeof fmt.format_note === 'string') {
                  fmt.format_note = fmt.format_note.replace(/,?\s*missing pot/gi, '');
                }
              }
            }
          }

          console.log('[YT-AUDIO] POT resolved & validated for:', audioTrack.label);
        } catch (err) {
          console.error('[YT-AUDIO] POT resolution failed:', err.message);
          if (youtubeSession?.sessionId === expectedSessionId) {
            event.reply('youtube-audio-unavailable', {
              reason: 'pot_resolution_failed',
              trackLabel: audioTrack.label,
              currentTime,
            });
          }
          return;
        }
      }

      // Guard against mid-flight video switch: abort silently if active video changed
      if (youtubeSession?.sessionId !== expectedSessionId) {
        console.warn('[YT-AUDIO] Video changed while resolving track — discarding stale audio switch:', audioTrackId);
        return;
      }

      // Update active audio across qualities and DASH audioFormat (for subsequent quality switches)
      applyYoutubeAudioTrackSelection(audioTrack, quality.proxyHeaders);
      const updatedSnapshot = createYoutubeSessionSnapshot(youtubeSession, youtubeSession.pageUrl);
      if (updatedSnapshot) cacheYoutubeSessionSnapshot(updatedSnapshot);

      const responsePayload = await buildYoutubeSwitchPayload(quality, currentTime);
      event.reply('youtube-quality-switched', responsePayload);
    } catch (error) {
      console.error('[YT-AUDIO] Audio track switch failed:', error);
      event.reply('youtube-audio-unavailable', {
        reason: 'unexpected_error',
        trackLabel: audioTrackId,
        currentTime,
      });
    }
  });
}

// ── Widevine CDM Component Updater (CastLabs Electron) ──
app.on('widevine-ready', (info) => {
  console.log('[DRM] Widevine CDM ready:', info?.version || 'unknown version');
});
app.on('widevine-error', (err) => {
  console.error('[DRM] Widevine CDM error:', err);
});

app.whenReady().then(async () => {
  // 0. Initialize stream routing cache (persistent LRU)
  streamRouteCache.initialize({ cacheDir: path.join(app.getPath('userData'), 'cache') });

  // 1. Configure session permissions (allows audio output enumeration & sink selection)
  session.defaultSession.setPermissionCheckHandler(() => true);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(true));

  // 2. Initialize AdBlocker (instant — loads from local bundled/cached files, no network)
  try {
    await adBlockManager.initialize();
    await adBlockManager.enableInElectron(session.defaultSession);
  } catch (err) {
    console.error('[SYSTEM] AdBlock initialization failed:', err.message);
  }

  // 2. Sanitize session state (fast, offline)
  try {
    await session.defaultSession.clearCache();
    await session.defaultSession.clearStorageData({
      storages: ['cookies', 'serviceworkers', 'cachestorage']
    });
    if (typeof genericPlaywrightCache !== 'undefined') genericPlaywrightCache.clear();
    console.log('[SYSTEM] Session and network cache cleared for fresh start (localStorage preserved)');
  } catch (e) {
    console.error('[SYSTEM] Sanitize error:', e.message);
  }

  // 3. Pre-authorize baseline app-managed directories and start local media proxy server
  try {
    pathAccessGuard.authorizeDirectory(app.getPath('downloads'), { outputDir: true });
    pathAccessGuard.authorizeDirectory(path.join(app.getPath('temp'), 'aether-demux'), { outputDir: true });
    pathAccessGuard.authorizeDirectory(path.join(os.tmpdir(), 'aether-demux'), { outputDir: true });
    pathAccessGuard.authorizeDirectory(path.join(app.getPath('videos'), 'Aether Converted'), { outputDir: true });
  } catch { }

  try {
    await createMediaProxyServer();
  } catch (e) {
    console.error('[SYSTEM] Failed to start media proxy server:', e.message);
  }

  // 4. Wait for DRM components (CastLabs Widevine CDM) before opening window
  if (typeof components?.whenReady === 'function') {
    try {
      await components.whenReady();
      console.log('[DRM] Electron components ready');
    } catch (e) {
      console.warn('[DRM] Components init failed (non-fatal):', e.message);
    }
  }

  // 5. Register session hooks & IPC handlers once, then open window
  registerSessionWebRequestHooks();
  registerMainIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

});

// ─── Hybrid DASH Manifest Helpers ──────────────────────────────────
const fetchFirstBytes = (targetUrl, bytesCount, customHeaders = null) => {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishOk = (buf) => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };

    const headers = {};
    if (customHeaders && typeof customHeaders === 'object') {
      for (const [k, v] of Object.entries(customHeaders)) {
        if (!k || v == null) continue;
        const lk = String(k).toLowerCase();
        // Skip webpage navigation/cookie headers on media range probes
        if (lk.startsWith('sec-fetch-') || lk === 'cookie' || lk === 'origin' || lk === 'referer') continue;
        headers[lk] = String(v);
      }
    }
    if (!headers['user-agent']) {
      headers['user-agent'] = DESKTOP_USER_AGENT;
    }
    headers.range = `bytes=0-${bytesCount - 1}`;

    const performGet = (currentUrl, redirectCount = 0) => {
      if (settled) return;
      if (redirectCount > 5) {
        finishErr(new Error('Too many redirects'));
        return;
      }

      const req = https.get(currentUrl, { headers }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
          const redirectLocation = res.headers.location;
          res.resume();
          if (redirectLocation) {
            const absoluteUrl = redirectLocation.startsWith('http') ? redirectLocation : new URL(redirectLocation, currentUrl).toString();
            performGet(absoluteUrl, redirectCount + 1);
            return;
          }
        }

        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          finishErr(new Error(`HTTP status ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => finishOk(Buffer.concat(chunks)));
        res.on('error', finishErr);
      });
      req.setTimeout(10000, () => {
        req.destroy(new Error('Range probe timed out'));
      });
      req.on('error', finishErr);
    };

    performGet(targetUrl);
  });
};

const parseVint = (buffer, offset, keepLengthBits = false) => {
  if (offset >= buffer.length) return null;
  const firstByte = buffer[offset];
  let mask = 0x80;
  let length = 1;
  while (mask > 0 && (firstByte & mask) === 0) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || offset + length > buffer.length) return null;

  let value = keepLengthBits ? firstByte : (firstByte & (mask - 1));
  for (let i = 1; i < length; i++) {
    value = (value * 256) + buffer[offset + i];
  }

  return { length, value };
};

const extractFormatRanges = async (formatUrl, isWebm = false, proxyHeaders = null) => {
  try {
    const bytesToFetch = isWebm ? 30000 : 8000;
    const attempts = [
      { delayMs: 0, headers: proxyHeaders },
      { delayMs: 300, headers: proxyHeaders },
      { delayMs: 600, headers: null },
    ];
    let buffer = null;
    let lastErr = null;
    for (const attempt of attempts) {
      if (attempt.delayMs > 0) {
        await new Promise((r) => setTimeout(r, attempt.delayMs));
      }
      try {
        buffer = await fetchFirstBytes(formatUrl, bytesToFetch, attempt.headers);
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!buffer) {
      throw lastErr || new Error('Failed to fetch format ranges');
    }

    if (isWebm) {
      let offset = 0;
      let initRange = null;
      let indexRange = null;

      const ebmlId = parseVint(buffer, offset, true);
      if (!ebmlId || ebmlId.value !== 0x1a45dfa3) return null;
      offset += ebmlId.length;
      const ebmlSize = parseVint(buffer, offset, false);
      if (!ebmlSize) return null;
      offset += ebmlSize.length + ebmlSize.value;

      const segmentId = parseVint(buffer, offset, true);
      if (!segmentId || segmentId.value !== 0x18538067) return null;
      offset += segmentId.length;
      const segmentSize = parseVint(buffer, offset, false);
      if (!segmentSize) return null;
      offset += segmentSize.length;

      let cuesStart = -1;
      let cuesEnd = -1;
      let clusterStart = -1;

      while (offset + 4 <= buffer.length) {
        const elId = parseVint(buffer, offset, true);
        if (!elId) break;
        offset += elId.length;
        const elSize = parseVint(buffer, offset, false);
        if (!elSize) break;
        offset += elSize.length;

        const currentElementStart = offset - elId.length - elSize.length;

        if (elId.value === 0x1f43b675) { // Cluster
          if (clusterStart === -1) {
            clusterStart = currentElementStart;
          }
        } else if (elId.value === 0x1c53bb6b) { // Cues
          cuesStart = currentElementStart;
          cuesEnd = offset + elSize.value - 1;
        }

        if (cuesStart !== -1 && clusterStart !== -1) break;

        const isContainer = [0x114d9b74, 0x1549a966, 0x1654ae6b].includes(elId.value);
        if (!isContainer) {
          offset += elSize.value;
        }
      }

      if (cuesStart !== -1 && cuesEnd !== -1) {
        indexRange = { start: cuesStart, end: cuesEnd };
        if (cuesStart < clusterStart || clusterStart === -1) {
          initRange = { start: 0, end: cuesStart - 1 };
        } else {
          initRange = { start: 0, end: clusterStart - 1 };
        }
      } else if (clusterStart !== -1) {
        initRange = { start: 0, end: clusterStart - 1 };
      }

      return { initRange, indexRange };
    } else {
      let offset = 0;
      let initRange = null;
      let indexRange = null;

      while (offset + 8 <= buffer.length) {
        const size = buffer.readUInt32BE(offset);
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        if (size <= 0) break;

        if (type === 'moov') {
          initRange = { start: 0, end: offset + size - 1 };
        } else if (type === 'sidx') {
          indexRange = { start: offset, end: offset + size - 1 };
          break;
        }
        offset += size;
      }
      return { initRange, indexRange };
    }
  } catch (error) {
    console.warn('[DASH-RANGE-EXTRACTOR] Failed to extract ranges:', error.message);
    return null;
  }
};


function cleanupAllBackgroundProcessesSync() {
  try {
    if (typeof abortActiveCapture === 'function') {
      abortActiveCapture();
    }
  } catch { }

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

  for (const proc of globalYtdlpExtractionProcesses) {
    killProcessTreeSync(proc);
  }
  globalYtdlpExtractionProcesses.clear();

  for (const proc of activeRemuxProcesses) {
    killProcessTreeSync(proc);
  }
  activeRemuxProcesses.clear();

  try { killAllEncoderProcesses(); } catch { }
}

app.on('window-all-closed', () => {
  mediaProxyController.stop();
  mediaProxyServer = null;
  mediaProxyBaseUrl = null;
  mediaServerOrigin = null;
  try {
    demuxerIntegration.clearTempOutputs({ keepActive: false });
  } catch {
    cleanupDemuxTempFiles();
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  try { ytDlpManager.stopUpdateScheduler(); } catch { }
  cleanupAllBackgroundProcessesSync();
  // Flush stream route cache to disk
  try { streamRouteCache.flush(); } catch { }
  try {
    demuxerIntegration.clearTempOutputs({ keepActive: false });
  } catch {
    cleanupDemuxTempFiles();
  }
});
