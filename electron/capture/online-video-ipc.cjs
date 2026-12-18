const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const createGenericCaptureHelpers = require('../generic-capture-main.cjs');
const { isStubOrErrorUrl } = require('../media-scoring-pipeline.cjs');
const { extractCleanYtdlpErrorMessage: defaultExtractCleanYtdlpErrorMessage } = require('../media-providers.cjs');
const { isChromiumCertificateError, isNodeCertificateError } = require('../tls-policy.cjs');

function createOnlineVideoIpc({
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
  getMediaServerOrigin,
  classifyYtdlpError,
  extractCleanYtdlpErrorMessage = defaultExtractCleanYtdlpErrorMessage,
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
  tlsPolicy = null,
  getProxyAgentForUrl = null,
  onCertificateRejected = null,
}) {
  const genericPlaywrightCache = new Map();               // cache for generic webpage extraction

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
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        ...extra
      };
      if (referer) h['Referer'] = referer;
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

    const analyzeNodeProbeResponse = (res, resolvedUrl) => {
      if (!res || (res.statusCode || 500) >= 400) return null;
      const contentType = String(res.headers?.['content-type'] || '').toLowerCase();
      const contentDisposition = String(res.headers?.['content-disposition'] || '').toLowerCase();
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
        contentLength: res.headers?.['content-length'] || null,
        contentDisposition,
        finalUrl: resolvedUrl || null,
      };
    };

    const probeViaNode = (probeUrl, extraHeaders = {}) => new Promise((resolve, reject) => {
      try {
        const parsed = new URL(probeUrl);
        const mod = parsed.protocol === 'https:' ? https : http;
        const agent = typeof getProxyAgentForUrl === 'function' ? getProxyAgentForUrl(parsed) : undefined;
        const req = mod.request({
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: parsed.pathname + parsed.search,
          method: 'GET',
          headers: buildHeaders(extraHeaders),
          agent,
          timeout: 6000,
        }, (res) => {
          res.resume();
          resolve(analyzeNodeProbeResponse(res, probeUrl));
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
        req.end();
      } catch (e) {
        reject(e);
      }
    });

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
          const agent = typeof getProxyAgentForUrl === 'function' ? getProxyAgentForUrl(parsed) : undefined;
          const req = mod.request({
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method: 'HEAD',
            headers: reqHeaders,
            agent,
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
      if (isNodeCertificateError(err) && !tlsPolicy?.isHostAllowed?.(urlStr) && typeof onCertificateRejected === 'function') {
        Promise.resolve(onCertificateRejected({ url: urlStr, error: err.code || err.message })).catch(() => { });
      }
      // Fall through — resolvedUrl stays as urlStr
    }

    if (tlsPolicy?.isHostAllowed?.(resolvedUrl)) {
      try {
        const optedInProbe = await probeViaNode(resolvedUrl, { 'Range': 'bytes=0-0' });
        if (optedInProbe) return optedInProbe;
      } catch (err) {
        console.log(`[SMART-PROBE][OPT-IN-NODE] Failed for ${resolvedUrl}: ${err.message}`);
      }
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
      if (isChromiumCertificateError(err) && !tlsPolicy?.isHostAllowed?.(resolvedUrl) && typeof onCertificateRejected === 'function') {
        Promise.resolve(onCertificateRejected({ url: resolvedUrl, error: err.message })).catch(() => { });
      }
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
      if (isChromiumCertificateError(err) && !tlsPolicy?.isHostAllowed?.(resolvedUrl) && typeof onCertificateRejected === 'function') {
        Promise.resolve(onCertificateRejected({ url: resolvedUrl, error: err.message })).catch(() => { });
      }
    }

    return null;
  }

  let activeFetchId = 0;

  function registerOnlineVideoIpcHandlers(ipcMain) {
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
      const requestId = isObj && payload.requestId != null ? payload.requestId : null;
      const incomingDrmKeys = (isObj && payload.drmKeys && typeof payload.drmKeys === 'object' && Object.keys(payload.drmKeys).length > 0)
        ? payload.drmKeys
        : null;
      const incomingDrmConfig = (isObj && payload.drmConfig && typeof payload.drmConfig === 'object')
        ? payload.drmConfig
        : null;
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

      const emitMediaReady = (outPayload, { skipProxify = false } = {}) => {
        if (fetchId !== activeFetchId) {
          console.log('[ONLINE-IPC] Dropping superseded media-stream-ready for fetchId:', fetchId);
          return;
        }
        const mergedDrmKeys = outPayload?.drmKeys || incomingDrmKeys || null;
        const mergedDrmConfig = outPayload?.drmConfig || incomingDrmConfig || null;
        const enriched = {
          ...outPayload,
          ...(requestId !== null ? { requestId } : {}),
          ...(mergedDrmKeys ? { drmKeys: mergedDrmKeys } : {}),
          ...(mergedDrmConfig ? { drmConfig: mergedDrmConfig } : {}),
        };
        if (skipProxify) {
          const hasServers = !!(mergedDrmConfig?.servers && Object.keys(mergedDrmConfig.servers).length > 0);
          const drmMode =
            mergedDrmConfig?.scheme === 'clearkey' ||
            (!hasServers && mergedDrmKeys && Object.keys(mergedDrmKeys).length > 0)
              ? 'clearkey'
              : null;
          if (drmMode && enriched.url) {
            enriched.url = maybeProxifyUrl(enriched.url, enriched.proxyHeaders || null, { drmMode });
          }
          sendMediaReady(event, enriched);
          return;
        }
        sendMediaReady(event, maybeProxifyPayload(enriched));
      };

      let safeUrl = normalizeManifestQueryUrl(sanitizeIncomingUrl(rawUrl));
      safeUrl = normalizeManifestQueryUrl(safeUrl);

      if (/^magnet:/i.test(safeUrl) || /\.torrent(?:$|\?|#)/i.test(safeUrl)) {
        event.reply('stream-error', {
          message: 'Magnet and torrent links are not supported.',
          ...(requestId !== null ? { requestId } : {}),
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

        const IPTV_PLAYER_USER_AGENT = 'VLC/3.0.21 LibVLC/3.0.21';
        const isHlsUrlLike = /\.m3u8?(?:$|\?|#)/i.test(safeUrl);
        const hasCustomUa = Boolean(iptvHttpHeaders?.['user-agent']);
        const hasExplicitReferer = Boolean(customReferer || iptvHttpHeaders?.['referer']);
        const useIptvProfile = Boolean(isFromPlaylist || (isHlsUrlLike && !hasExplicitReferer && !iptvHttpHeaders?.['cookie']));
        const defaultStreamUa = useIptvProfile && !hasCustomUa ? IPTV_PLAYER_USER_AGENT : DESKTOP_USER_AGENT;

        if (isUnambiguousMediaUrl(safeUrl, isFromPlaylist)) {
          console.log(`[SMART-PROBE] Fast path for unambiguous media extension: ${safeUrl}`);
          const isDash = /\.mpd(?:$|\?|#)/i.test(safeUrl);
          const isHls = /\.m3u8(?:$|\?|#)/i.test(safeUrl);

          const probeHeadersInput = { 'User-Agent': defaultStreamUa };
          if (useIptvProfile) probeHeadersInput['x-aether-iptv'] = '1';
          if (customReferer) probeHeadersInput['Referer'] = customReferer;
          if (iptvHttpHeaders) {
            if (iptvHttpHeaders['user-agent']) probeHeadersInput['User-Agent'] = iptvHttpHeaders['user-agent'];
            if (iptvHttpHeaders['referer']) probeHeadersInput['Referer'] = iptvHttpHeaders['referer'];
            if (iptvHttpHeaders['cookie']) probeHeadersInput['Cookie'] = iptvHttpHeaders['cookie'];
          }

          emitMediaReady({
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
          });
          return;
        }

        console.log(`[SMART-PROBE] Performing fast header check: ${safeUrl}`);
        reportCaptureProgress('Checking direct media...', { engine: 'probe', phase: 'headers' });
        const checkHeaders = { 'User-Agent': defaultStreamUa };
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
          const isManifestExt = /\.(?:m3u8|mpd)(?:$|\?|#)/i.test(safeUrl);
          if (headerInfo.finalUrl && headerInfo.finalUrl !== safeUrl && !isManifestExt && !isStubOrErrorUrl(headerInfo.finalUrl)) {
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
            const probeHeadersInput = { 'User-Agent': defaultStreamUa };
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
              'user-agent': defaultStreamUa,
            };
            if (useIptvProfile) {
              probeHeaders['x-aether-iptv'] = '1';
            } else {
              probeHeaders['x-aether-force-electron-fetch'] = '1';
            }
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

              emitMediaReady({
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
              });
              return;
            } else if (confirmedMimeType && (confirmedMimeType.match(/^(video|audio)\//) || confirmedMimeType.includes('mpegurl') || confirmedMimeType.includes('dash') || confirmedMimeType.includes('mpd'))) {
              // Fallback: ffprobe failed or returned null, but fast headers CONFIRMED it is a video/audio stream!
              // We play it directly rather than falling back to browser/scraping layers which would fail.
              console.log(`[SMART-PROBE] ffprobe failed but headers explicitly confirmed media. Playing direct stream fallback.`);
              const isHls = confirmedMimeType.includes('mpegurl') || /\.m3u8(?:$|\?|#)/i.test(safeUrl);
              const isDash = confirmedMimeType.includes('dash') || confirmedMimeType.includes('mpd') || /\.mpd(?:$|\?|#)/i.test(safeUrl);

              emitMediaReady({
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
              });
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
            emitMediaReady({
              url: directEntry.url,
              audioUrl: null,
              title: directEntry.title || 'Online Video'
            });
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
          emitMediaReady({
            ...maybeProxifyPayload({ ...directPayload, proxyHeaders: directProxyHeaders, drmKeys: incomingDrmKeys, drmConfig: incomingDrmConfig }),
            fallbackUrl: driveId ? maybeProxifyUrl(getDriveFallbackUrl(driveId)) : null
          }, { skipProxify: true });
          return;
        }
      }

      // Drive fallback logic has been merged into the YouTube handler



      // ── Direct YouTube & Google Drive handler — bypasses Playwright entirely ──────────
      let ytdlpErrorText = '';
      let ytdlpLastError = null;
      let ytdlpAttempted = false;
      let ytdlpRateLimited = false;
      let ytdlpRestricted = false;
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
          const youtubeSession = getYoutubeSession();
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
              const mediaServerOrigin = getMediaServerOrigin();
              const dashAudioParam = encodeURIComponent(youtubeSession.selectedAudioTrackId || 'default');
              const dashUrl = `${mediaServerOrigin}/youtube-dash.mpd?session=${activeFetchId}&quality=${startupSelected.formatId}&audio=${dashAudioParam}`;
              console.log('[YOUTUBE-DIRECT] DASH Flow Ready. Manifest:', dashUrl);

              const replyPayload = maybeProxifyPayload({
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
              event.reply('youtube-stream-ready', replyPayload);
              return;
            }

            // Fallback: Direct progressive separate video and audio streams
            console.log('[YOUTUBE-DIRECT] Falling back to separate progressive streams');
            const replyPayload = maybeProxifyPayload({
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
            event.reply('youtube-stream-ready', replyPayload);
            return;
          }

          console.warn('[YOUTUBE-DIRECT] No playable format found, falling back to generic flow.');
        } catch (ytErr) {
          if (fetchId !== activeFetchId) return; // Aborted during YouTube fast-path
          console.warn('[YOUTUBE-DIRECT] yt-dlp extraction failed:', ytErr.message || ytErr);
          ytdlpLastError = ytErr;
          ytdlpErrorText = `${String(ytErr?.stderr || '')}\n${String(ytErr?.message || '')}`.trim();
          const ytErrClass = classifyYtdlpError(ytdlpErrorText);
          if (ytErr?.isRateLimit || ytErrClass.isRateLimit) {
            ytdlpRateLimited = true;
          }
          if (ytErr?.isRestricted || ytErrClass.isRestricted) {
            ytdlpRestricted = true;
          }
          // Fall through only when appropriate (avoid hammering YouTube if already rate-limited or restricted)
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
            const fastPayload = maybeProxifyPayload(
              isDriveLikeUrl(safeUrl) ? buildDriveStreamPayload(output) : buildOnlineStreamPayload(output)
            );
            if (fastPayload?.url) {
              const qualities = buildOnlineQualities(output);
              if (qualities.length > 0) {
                const proxiedQualities = qualities.map((entry) => ({
                  ...entry,
                  value: maybeProxifyUrl(entry.value || entry.videoUrl, entry.proxyHeaders || fastPayload.proxyHeaders || null),
                  videoUrl: maybeProxifyUrl(entry.videoUrl || entry.value, entry.proxyHeaders || fastPayload.proxyHeaders || null),
                  audioUrl: maybeProxifyUrl(entry.audioUrl, entry.audioProxyHeaders || entry.proxyHeaders || fastPayload.audioProxyHeaders || fastPayload.proxyHeaders || null),
                }));
                fastPayload.qualities = proxiedQualities;
                syncPayloadSelectionWithQualities(fastPayload, proxiedQualities);
              }
              console.log('[FAST-PATH] Fast-path extraction succeeded.');
              emitMediaReady(fastPayload, { skipProxify: true });
              return;
            }
          }
        } catch (fastErr) {
          if (fetchId !== activeFetchId) return; // Aborted during fast-path
          ytdlpLastError = fastErr;
          ytdlpErrorText = `${String(fastErr?.stderr || '')}\n${String(fastErr?.message || '')}`.trim();
          const fastErrClass = classifyYtdlpError(ytdlpErrorText);
          if (fastErr?.isRateLimit || fastErrClass.isRateLimit) {
            ytdlpRateLimited = true;
          }
          if (fastErr?.isRestricted || fastErrClass.isRestricted) {
            ytdlpRestricted = true;
          }
          if (ytdlpRestricted) {
            console.log('[FAST-PATH] Verified restricted media detected; skipping Playwright fallback:', fastErr.message || fastErr);
          } else {
            console.log('[FAST-PATH] Fast-path extraction failed, falling back to generic flow:', fastErr.message || fastErr);
          }
        }
      }

      if (fetchId !== activeFetchId) return; // Abort check before Playwright

      if (ytdlpRestricted) {
        event.reply('stream-error', {
          title: 'Restricted Content',
          message: extractCleanYtdlpErrorMessage(
            ytdlpErrorText,
            'This content is restricted and cannot be played without authorization.'
          ),
          isRestricted: true,
          sourcePageUrl: safeUrl,
          ...(requestId !== null ? { requestId } : {}),
        });
        return;
      }

      if (ytdlpRateLimited) {
        event.reply('stream-error', {
          message: 'YouTube is temporarily rate-limiting requests (HTTP 429). Please wait a minute and retry.',
          isRateLimit: true,
          ...(requestId !== null ? { requestId } : {}),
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

            emitMediaReady({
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
              drmConfig: playwrightResult.drmConfig || null,
              retryUrls: retryUrls,
              fallbackUrl: primaryProxiedUrl || null
            }, { skipProxify: true });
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

        const outPayload = maybeProxifyPayload(
          isDriveLikeUrl(safeUrl) ? buildDriveStreamPayload(output) : buildOnlineStreamPayload(output)
        );

        if (outPayload?.url) {
          if (isDriveLikeUrl(safeUrl)) {
            const qualities = buildDriveQualities(output);
            if (qualities.length > 0) {
              outPayload.qualities = qualities;
              outPayload.selectedQuality = qualities[0].value || qualities[0].videoUrl;
            }
          } else {
            const qualities = buildOnlineQualities(output);
            if (qualities.length > 0) {
              outPayload.qualities = qualities;
              outPayload.selectedQuality = qualities[0].value || qualities[0].videoUrl;
            }
          }

          if (Array.isArray(outPayload.qualities)) {
            outPayload.qualities = outPayload.qualities.map((entry) => ({
              ...entry,
              value: maybeProxifyUrl(entry.value || entry.videoUrl, entry.proxyHeaders || outPayload.proxyHeaders || null),
              videoUrl: maybeProxifyUrl(entry.videoUrl || entry.value, entry.proxyHeaders || outPayload.proxyHeaders || null),
              audioUrl: maybeProxifyUrl(entry.audioUrl, entry.audioProxyHeaders || entry.proxyHeaders || outPayload.audioProxyHeaders || outPayload.proxyHeaders || null),
            }));
            syncPayloadSelectionWithQualities(outPayload, outPayload.qualities);
          }

          emitMediaReady(outPayload, { skipProxify: true });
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
        const combinedErrorText = `${String(error?.stderr || '')}\n${String(error?.message || '')}`.trim();
        const errClass = classifyYtdlpError(combinedErrorText);
        const isRestricted = Boolean(error?.isRestricted || errClass.isRestricted);

        if (!smartProbeRejected && !isRestricted) {
          const fallbackDirectPayload = resolveDirectMediaUrl(safeUrl);
          if (fallbackDirectPayload?.url) {
            // Inject custom referer into proxyHeaders if user provided one
            const directProxyHeaders = customReferer
              ? { 'user-agent': DESKTOP_USER_AGENT, 'referer': customReferer }
              : null;
            emitMediaReady({
              ...maybeProxifyPayload({ ...fallbackDirectPayload, proxyHeaders: directProxyHeaders, drmKeys: incomingDrmKeys, drmConfig: incomingDrmConfig }),
              fallbackUrl: null
            }, { skipProxify: true });
            return;
          }
        }

        const errorMessage = extractCleanYtdlpErrorMessage(
          combinedErrorText,
          'Unable to load this URL. The stream may be unavailable, rate-limited, or unsupported.'
        );
        const isRateLimit =
          ytdlpRateLimited ||
          Boolean(error?.isRateLimit) ||
          (typeof ytdlpErrorText === 'string' && (ytdlpErrorText.includes('429') || ytdlpErrorText.includes('Too Many Requests'))) ||
          errClass.isRateLimit;

        event.reply('stream-error', {
          ...(isRestricted ? { title: 'Restricted Content', sourcePageUrl: safeUrl } : {}),
          message: errorMessage,
          isRateLimit,
          isRestricted,
          ...(requestId !== null ? { requestId } : {}),
        });
      }
    });
  }

  return {
    getActiveFetchId: () => activeFetchId,
    clearGenericPlaywrightCache: () => genericPlaywrightCache.clear(),
    abortCaptureSync: () => {
      try {
        if (typeof abortActiveCapture === 'function') {
          abortActiveCapture();
        }
      } catch { }
    },
    registerOnlineVideoIpcHandlers,
  };
}

module.exports = {
  createOnlineVideoIpc,
};
