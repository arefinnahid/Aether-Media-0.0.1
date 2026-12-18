const { app, BrowserWindow, ipcMain, session, dialog, net, components, shell } = require('electron');
const { installGlobalSafeFetch } = require('./safe-fetch.cjs');

// Bypass Node/Electron 44's built-in undici@7.29.0 HTTP/1 parser crash
// (AssertionError: assert(!this.paused) in Parser.finish / TLSSocket.onHttpSocketEnd)
// for all main-process callers (adblock-manager, live stream probe, third-party libs).
installGlobalSafeFetch();

const os = require('os');
const path = require('path');
const fs = require('fs');
const { createPathAccessGuard } = require('./path-access-guard.cjs');
const {
  stripUnsafeResponseHeaders,
  createLocalPlaylistHelpers,
} = require('./proxy/manifest-rewriter.cjs');
const { createMediaProxyServerController } = require('./proxy/media-proxy-server.cjs');
const { createProxySessionUtils } = require('./proxy/proxy-session-utils.cjs');
const { demuxerIntegration } = require('./local-media-demuxer.cjs');
const { getFfmpegPath, getFfprobePath } = require('../core/ffmpegPaths');
const createGoogleVideosModule = require('./googlevideos.com-main.cjs');
const { createSitePolicyHelpers } = require('./media-providers.cjs');
const streamRouteCache = require('./stream-route-cache.cjs');
// HLS MSE backend removed — Shaka Player handles segment loading internally
const AdBlockManager = require('./adblock-manager.cjs');
const tlsPolicy = require('./tls-policy.cjs');

const pathAccessGuard = createPathAccessGuard();

// Allow media autoplay without requiring a user gesture, which is important
// for local files and programmatic source switches inside the player.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  tlsPolicy.handleElectronCertificateError({
    event,
    webContents,
    fallbackWebContents: () => (typeof getTargetWindow === 'function' ? getTargetWindow()?.webContents : null),
    url,
    error,
    certificate,
    callback,
  });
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

const { killAllEncoderProcesses } = require('./aether-media-encoder.cjs');
const {
  killProcessTreeAsync,
  killProcessTreeSync,
  extractYoutubeVideoId,
  probePlayableRangeUrl,
} = require('./download-safety-helpers.cjs');

const { loadPlaywrightRuntime } = require('./capture/playwright-loader.cjs');
const { createFormatScoring } = require('./capture/format-scoring.cjs');
const { createYtdlpExtractor } = require('./capture/ytdlp-extractor.cjs');
const { createMediaProbeIpc } = require('./capture/media-probe-ipc.cjs');
const { createOnlineVideoIpc } = require('./capture/online-video-ipc.cjs');
const { createDownloadOrchestrator } = require('./download/download-orchestrator.cjs');
const { createLocalPlaybackIpc } = require('./ipc/local-playback-ipc.cjs');
const { createAppSystemIpc } = require('./ipc/app-system-ipc.cjs');
const { createDashRangeExtractor } = require('./youtube/dash-range-extractor.cjs');
const { createYoutubeSessionManager } = require('./youtube/youtube-session-manager.cjs');

const {
  getPlaywrightExecutablePath,
  playwright,
} = loadPlaywrightRuntime({
  appIsPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  electronDir: __dirname,
});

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


const PRIMARY_FORMAT = 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let mediaProxyServer = null;
let mediaProxyBaseUrl = null;
let mediaServerOrigin = null;

const {
  proxyRequestHeaderStore,
  proxyHttpAgent,
  proxyHttpsAgent,
  getProxyAgentForUrl,
  filterHopByHop,
  pickSafeProxyHeaders,
  storeProxyHeaders,
  buildProxyHeadersWithCookies,
  getStoredProxyHeaders,
  withTimeout,
  listenOnSafeLocalPort,
  sanitizeIncomingUrl,
  normalizeManifestQueryUrl,
  isLocalMediaPath,
  fetchText,
  proxifyMediaUrl,
  maybeProxifyUrl,
  maybeProxifyPayload,
  sendMediaReady,
} = createProxySessionUtils({
  DESKTOP_USER_AGENT,
  tlsPolicy,
  getMediaProxyBaseUrl: () => mediaProxyBaseUrl,
  isDriveMediaHost: (...args) => isDriveMediaHost(...args),
});

const formatScoring = createFormatScoring({
  normalizeManifestQueryUrl,
  pickSafeProxyHeaders,
});

const {
  STANDARD_HEIGHTS,
  scoreByQuality,
  getNormalizedHeight,
  makeQualityLabel,
  getFormatId,
  isSupportedVideoCodec,
  isExtendedVideoCodec,
  isSupportedAudioCodec,
  isDirectHttpProtocol,
  isHlsProtocol,
  isDashProtocol,
  isDirectBinaryMediaPath,
  isLikelyAv1Url,
  isLikelyManifestUrl,
  isLikelyDirectMp4Url,
  pickPreferredPlayableUrlFromPlaywrightResult,
  parsePotentialJsonOutput,
  pickMediaNode,
  isLikelyDirectMediaUrl,
  isYtdlpSupportedSiteUrl,
  buildOnlineQualities,
  syncPayloadSelectionWithQualities,
  buildOnlineStreamPayload,
  resolveDirectMediaUrl,
  isLikelyThumbnailUrl,
  extractLanguageFromUrl,
  buildCapturedSubtitleDescriptor,
} = formatScoring;

const { extractFormatRanges } = createDashRangeExtractor({ DESKTOP_USER_AGENT });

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

const {
  abortActiveYtdlpExtractions,
  killAllExtractionProcessesSync,
  extractWithRetries,
  extractYoutubeInfo,
} = createYtdlpExtractor({
  ytDlpManager,
  getExtractorProfiles,
  classifyYtdlpError,
  killProcessTree,
  killProcessTreeSync,
  formatScoring,
});

// hlsMseBackend removed — Shaka Player handles segment loading internally
const adBlockManager = new AdBlockManager(app.getPath('userData'));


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



let getActiveFetchIdFn = () => 0;

const youtubeSessionManager = createYoutubeSessionManager({
  DESKTOP_USER_AGENT,
  ytDlpManager,
  extractYoutubeVideoId,
  probePlayableRangeUrl,
  extractYoutubeInfo,
  extractFormatRanges,
  buildYoutubeSession,
  isMissingPotFormat,
  isLikelyDirectMediaUrl,
  maybeProxifyPayload,
  getMediaServerOrigin: () => mediaServerOrigin,
  getActiveFetchId: () => getActiveFetchIdFn(),
});

const {
  getYoutubeSession,
  downloadSessionSnapshots,
  setActiveYoutubeSession,
  resolveSessionSnapshotForDownload,
  resolveMissingPotAudioUrl,
  registerYoutubeIpcHandlers,
} = youtubeSessionManager;

const {
  registerDownloadIpcHandlers,
  cleanupDownloadsSync,
} = createDownloadOrchestrator({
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
});

const {
  toLocalMediaUrl,
  rewriteM3u8ForLocalServer,
  parseSingleEntryMediaPlaylist,
  parseSingleEntryRemotePlaylist,
} = createLocalPlaylistHelpers({
  getMediaServerOrigin: () => mediaServerOrigin,
  pathAccessGuard,
});




const notifyProxyCertificateRejected = async ({ url, error }) => {
  const win = typeof getTargetWindow === 'function' ? getTargetWindow() : null;
  const targetWc = win && !win.isDestroyed() ? win.webContents : null;
  if (!targetWc || targetWc.isDestroyed()) return;
  const certInfo = await tlsPolicy.probeCertificateInfo(url).catch(() => ({ fingerprint: null, issuerName: '' }));
  tlsPolicy.emitCertificateRejected({
    webContents: targetWc,
    url,
    error,
    fingerprint: certInfo?.fingerprint || null,
    issuerName: certInfo?.issuerName || '',
  });
};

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
  getYoutubeSession,
  generateYoutubeDashMpd,
  isDriveMediaHost,
  rewriteM3u8ForLocalServer,
  parseSingleEntryMediaPlaylist,
  parseSingleEntryRemotePlaylist,
  tlsPolicy,
  onCertificateRejected: notifyProxyCertificateRejected,
  onServerStarted: ({ mediaProxyServer: srv, mediaServerOrigin: origin, mediaProxyBaseUrl: baseUrl }) => {
    mediaProxyServer = srv;
    mediaServerOrigin = origin;
    mediaProxyBaseUrl = baseUrl;
  },
});

const createMediaProxyServer = () => mediaProxyController.start();

// Wire late-bound dependencies into the Google Videos module
googleVideosModule.setDeps({ maybeProxifyUrl, buildOnlineStreamPayload });

const {
  probeMediaUrl,
  registerMediaProbeIpcHandlers,
} = createMediaProbeIpc({
  session,
  net,
  pathAccessGuard,
  DESKTOP_USER_AGENT,
  getFfprobePath,
  getMediaServerOrigin: () => mediaServerOrigin,
  proxyRequestHeaderStore,
  streamRouteCache,
});

const {
  getTargetWindow,
  registerAppSystemIpcHandlers,
} = createAppSystemIpc({
  app,
  BrowserWindow,
  dialog,
  net,
  pathAccessGuard,
  tlsPolicy,
  toLocalMediaUrl,
  DESKTOP_USER_AGENT,
  getMediaServerOrigin: () => mediaServerOrigin,
  cleanupAllBackgroundProcessesSync: () => cleanupAllBackgroundProcessesSync(),
});

const {
  cleanupDemuxTempFiles,
  registerLocalPlaybackIpcHandlers,
} = createLocalPlaybackIpc({
  app,
  dialog,
  pathAccessGuard,
  demuxerIntegration,
  toLocalMediaUrl,
  parseSingleEntryMediaPlaylist,
  isLocalMediaPath,
  getFfmpegPath,
  getTargetWindow,
  getMediaServerOrigin: () => mediaServerOrigin,
});

const {
  getActiveFetchId,
  clearGenericPlaywrightCache,
  abortCaptureSync,
  registerOnlineVideoIpcHandlers,
} = createOnlineVideoIpc({
  app,
  session,
  net,
  DESKTOP_USER_AGENT,
  getPlaywrightExecutablePath,
  playwright,
  adBlockManager,
  parsePotentialJsonOutput,
  extractLanguageFromUrl,
  buildCapturedSubtitleDescriptor,
  isLikelyThumbnailUrl,
  isDirectBinaryMediaPath,
  isSupportedAudioCodec,
  isLikelyManifestUrl,
  isLikelyAv1Url,
  normalizeManifestQueryUrl,
  sanitizeIncomingUrl,
  pickSafeProxyHeaders,
  fetchText,
  parseSingleEntryRemotePlaylist,
  extractDriveIdFromUrl,
  resolveDirectMediaUrl,
  maybeProxifyPayload,
  maybeProxifyUrl,
  getDriveFallbackUrl,
  sendMediaReady,
  isDrivePlaybackLike,
  isDriveLikeUrl,
  extractYoutubeInfo,
  setActiveYoutubeSession,
  buildYoutubeSession,
  getYoutubeSession,
  extractFormatRanges,
  getMediaServerOrigin: () => mediaServerOrigin,
  classifyYtdlpError,
  isYtdlpSupportedSiteUrl,
  extractWithRetries,
  buildDriveStreamPayload,
  buildOnlineStreamPayload,
  buildOnlineQualities,
  buildDriveQualities,
  syncPayloadSelectionWithQualities,
  buildProxyHeadersWithCookies,
  pickPreferredPlayableUrlFromPlaywrightResult,
  abortActiveYtdlpExtractions,
  probeMediaUrl,
  tlsPolicy,
  getProxyAgentForUrl,
  onCertificateRejected: notifyProxyCertificateRejected,
});
getActiveFetchIdFn = getActiveFetchId;





let webRequestHooksRegistered = false;
let mainIpcHandlersRegistered = false;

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
      const existingUa = String(details.requestHeaders['User-Agent'] || details.requestHeaders['user-agent'] || '');
      const isCustomPlayerUa = /^(?:vlc|libvlc|lavf|mpv|kodi|exoplayer|ffmpeg)\b/i.test(existingUa);
      if (!isCustomPlayerUa) {
        details.requestHeaders['User-Agent'] = 'VLC/3.0.21 LibVLC/3.0.21';
        if (details.requestHeaders['user-agent']) delete details.requestHeaders['user-agent'];
      }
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

  registerAppSystemIpcHandlers(ipcMain);
  registerDownloadIpcHandlers(ipcMain);
  registerLocalPlaybackIpcHandlers(ipcMain);
  registerYoutubeIpcHandlers(ipcMain);
  registerMediaProbeIpcHandlers(ipcMain);
  registerOnlineVideoIpcHandlers(ipcMain);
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
    clearGenericPlaywrightCache();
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




function cleanupAllBackgroundProcessesSync() {
  abortCaptureSync();

  cleanupDownloadsSync();

  killAllExtractionProcessesSync();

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
