const http = require('http');
const https = require('https');

function createProxySessionUtils({
  DESKTOP_USER_AGENT,
  tlsPolicy,
  getMediaProxyBaseUrl,
  isDriveMediaHost,
}) {
  const proxyRequestHeaderStore = new Map();

  const proxyHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 24, timeout: 0 });
  const proxyHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 24, timeout: 0, rejectUnauthorized: true });
  const optInProxyHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16, timeout: 0, rejectUnauthorized: false });

  function getProxyAgentForUrl(targetUrl) {
    const urlObj = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
    if (urlObj.protocol === 'http:') return proxyHttpAgent;
    return tlsPolicy.isHostAllowed(urlObj.href) ? optInProxyHttpsAgent : proxyHttpsAgent;
  }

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

  const pickSafeProxyHeaders = (headers) => {
    if (!headers || typeof headers !== 'object') return null;

    const result = {};
    const allowed = [
      'user-agent',
      'referer',
      'origin',
      'cookie',
      'authorization',
      'content-type',
      'customdata',
      'nv-authorizations',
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

  const proxifyMediaUrl = (rawUrl, proxyHeaders, options = null) => {
    const mediaProxyBaseUrl = getMediaProxyBaseUrl();
    if (!mediaProxyBaseUrl) return rawUrl;
    const rid = storeProxyHeaders(proxyHeaders);
    let out = `${mediaProxyBaseUrl}${encodeURIComponent(rawUrl)}`;
    if (rid) out += `&rid=${encodeURIComponent(rid)}`;
    if (options && options.drmMode) {
      out += `&drm=${encodeURIComponent(String(options.drmMode))}`;
    }
    return out;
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

  const maybeProxifyUrl = (rawUrl, proxyHeaders, options = null) => {
    if (!rawUrl) return rawUrl;

    try {
      const parsed = new URL(String(rawUrl));
      const host = parsed.hostname.toLowerCase();
      if (host === '127.0.0.1' || host === 'localhost') {
        if (options && options.drmMode && parsed.pathname.includes('/proxy') && !parsed.searchParams.has('drm')) {
          parsed.searchParams.set('drm', String(options.drmMode));
        }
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
      ? proxifyMediaUrl(rawUrl, proxyHeaders, options)
      : rawUrl;
  };

  const maybeProxifyPayload = (payload) => {
    if (!payload || typeof payload !== 'object') return payload;

    const hasServers = !!(payload?.drmConfig?.servers && Object.keys(payload.drmConfig.servers).length > 0);
    const drmMode =
      payload?.drmConfig?.scheme === 'clearkey' ||
      (!hasServers && payload?.drmKeys && Object.keys(payload.drmKeys).length > 0)
        ? 'clearkey'
        : null;
    const proxyOpts = drmMode ? { drmMode } : null;

    const proxifiedPayload = {
      ...payload,
      url: maybeProxifyUrl(payload.url, payload.proxyHeaders, proxyOpts),
      audioUrl: maybeProxifyUrl(payload.audioUrl, payload.audioProxyHeaders || payload.proxyHeaders, proxyOpts)
    };

    if (Array.isArray(payload.qualities)) {
      proxifiedPayload.qualities = payload.qualities.map(q => {
        if (typeof q === 'object' && q !== null) {
          return {
            ...q,
            value: maybeProxifyUrl(q.value || q.url, payload.proxyHeaders, proxyOpts),
            url: maybeProxifyUrl(q.url || q.value, payload.proxyHeaders, proxyOpts),
            audioUrl: maybeProxifyUrl(q.audioUrl, payload.audioProxyHeaders || payload.proxyHeaders, proxyOpts)
          };
        }
        return q;
      });
    }

    return proxifiedPayload;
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
      requestId: payload?.requestId ?? null,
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
      drmKeys: payload?.drmKeys || null,
      drmConfig: payload?.drmConfig || null
    });

    console.log('>>> PLAYING URL:', finalPayload.url);

    event.reply('media-stream-ready', finalPayload);
  };

  return {
    proxyRequestHeaderStore,
    proxyHttpAgent,
    proxyHttpsAgent,
    optInProxyHttpsAgent,
    getProxyAgentForUrl,
    SAFE_MEDIA_PROXY_PORTS,
    filterHopByHop,
    pickSafeProxyHeaders,
    createProxyRequestId,
    storeProxyHeaders,
    mergeProxyHeaders,
    buildProxyHeadersWithCookies,
    getStoredProxyHeaders,
    withTimeout,
    listenOnSafeLocalPort,
    sanitizeIncomingUrl,
    normalizeManifestQueryUrl,
    isLocalMediaPath,
    getExtensionFromName,
    isVideoFilename,
    fetchText,
    normalizeCookieHeader,
    mergeCookieStrings,
    buildOrderedRetryList,
    proxifyMediaUrl,
    shouldProxyMediaUrl,
    maybeProxifyUrl,
    maybeProxifyPayload,
    isKnownPlayableStreamUrl,
    sanitizeMediaStreamPayload,
    toIpcSerializable,
    sendMediaReady,
  };
}

module.exports = {
  createProxySessionUtils,
};
