'use strict';

const http = require('http');
const https = require('https');
const dns = require('dns');

const _dnsCache = new Map();
const DNS_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Resolve and cache IPv4 addresses for a hostname to avoid repeated lookups across workers.
 * @param {string} hostname
 * @returns {Promise<string[]|null>}
 */
async function cachedDnsResolve(hostname) {
  if (!hostname || /^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return null;
  const now = Date.now();
  const cached = _dnsCache.get(hostname);
  if (cached && cached.expires > now) return cached.addresses;

  try {
    const addresses = await new Promise((resolve, reject) => {
      dns.resolve4(hostname, (err, addrs) => {
        if (err) reject(err);
        else resolve(addrs);
      });
    });
    _dnsCache.set(hostname, { addresses, expires: now + DNS_CACHE_TTL_MS });
    return addresses;
  } catch {
    return null;
  }
}

const CDN_PROFILES = {
  cloudfront: { name: 'CloudFront', maxConns: 16 },
  cloudflare: { name: 'Cloudflare', maxConns: 24 },
  akamai:     { name: 'Akamai',     maxConns: 12 },
  fastly:     { name: 'Fastly',     maxConns: 16 },
  bunnycdn:   { name: 'BunnyCDN',   maxConns: 24 },
  s3:         { name: 'AWS S3',     maxConns: 16 },
  gcs:        { name: 'Google Cloud', maxConns: 16 },
  azure:      { name: 'Azure Blob', maxConns: 16 },
  generic:    { name: 'Generic',    maxConns: 32 },
};

/**
 * Detect CDN vendor from HTTP response headers for connection-cap profiling.
 * @param {Record<string, any>} responseHeaders
 */
function detectCDN(responseHeaders) {
  if (!responseHeaders) return CDN_PROFILES.generic;
  const server = String(responseHeaders['server'] || '').toLowerCase();
  const via = String(responseHeaders['via'] || '').toLowerCase();
  const xCache = String(responseHeaders['x-cache'] || '').toLowerCase();

  if (responseHeaders['cf-ray'] || server.includes('cloudflare')) return CDN_PROFILES.cloudflare;
  if (responseHeaders['x-amz-request-id'] || responseHeaders['x-amz-id-2']) return CDN_PROFILES.s3;
  if (server.includes('cloudfront') || via.includes('cloudfront')) return CDN_PROFILES.cloudfront;
  if (server.includes('akamaighost') || server.includes('akamainetworking')) return CDN_PROFILES.akamai;
  if (String(responseHeaders['x-served-by'] || '').includes('cache-')) return CDN_PROFILES.fastly;
  if (server.includes('bunnycdn')) return CDN_PROFILES.bunnycdn;
  if (responseHeaders['x-goog-'] || server.includes('uploadserver')) return CDN_PROFILES.gcs;
  if (responseHeaders['x-ms-request-id'] || server.includes('windows-azure')) return CDN_PROFILES.azure;
  if (xCache.includes('hit') || xCache.includes('miss')) return CDN_PROFILES.generic;

  return CDN_PROFILES.generic;
}

const LOCAL_ORIGIN_RE = /^(?:null|app:\/\/|file:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$))/i;

/**
 * Normalize request headers and strip synthetic Fetch Metadata, Client Hints,
 * response-only headers, and local Electron/Vite origin leaks.
 *
 * @param {Record<string, any>} rawHeaders
 * @param {{ preserveOrigin?: boolean }} [options]
 * @returns {Record<string, string>}
 */
function sanitizeDownloadHeaders(rawHeaders, options = {}) {
  const out = {};
  if (rawHeaders && typeof rawHeaders === 'object') {
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (!k || v == null) continue;
      const lk = String(k).toLowerCase();
      if (lk === 'host' || lk === 'range' || lk === 'accept-ranges') continue;
      if (lk.startsWith('sec-ch-') || lk.startsWith('sec-fetch-')) continue;
      out[lk] = String(v);
    }
  }
  if (LOCAL_ORIGIN_RE.test(out.origin || '')) delete out.origin;
  if (LOCAL_ORIGIN_RE.test(out.referer || '')) delete out.referer;
  if (!options.preserveOrigin && out.origin) {
    delete out.origin;
  }
  return out;
}

/**
 * Create dedicated high-throughput HTTP/HTTPS keep-alive agents for downloads,
 * isolated from the media proxy socket pool.
 */
function createDedicatedDownloadAgents() {
  const sharedOpts = {
    keepAlive: true,
    keepAliveMsecs: 15000,
    maxSockets: 64,
    maxFreeSockets: 32,
    scheduling: 'fifo',
    timeout: 0,
  };
  return {
    httpAgent: new http.Agent(sharedOpts),
    httpsAgent: new https.Agent({
      ...sharedOpts,
      rejectUnauthorized: true,
      maxCachedSessions: 128,
    }),
  };
}

/**
 * Apply TCP_NODELAY and separate pre-connect vs post-connect timers so a slow
 * handshake times out without falsely killing an active transfer later.
 *
 * @param {import('http').ClientRequest} req
 * @param {{ connectTimeoutMs?: number, readTimeoutMs?: number }} [opts]
 */
function attachSocketTuning(req, opts = {}) {
  const connectTimeoutMs = opts.connectTimeoutMs || 15000;
  const readTimeoutMs = opts.readTimeoutMs || 30000;

  req.on('socket', (socket) => {
    try { socket.setNoDelay(true); } catch { }
    try { socket.setKeepAlive(true, 15000); } catch { }

    if (socket.connecting) {
      const connectTimer = setTimeout(() => {
        if (!req.destroyed) {
          req.destroy(new Error(`Connect timeout (${Math.round(connectTimeoutMs / 1000)}s)`));
        }
      }, connectTimeoutMs);

      const clearConnectTimer = () => clearTimeout(connectTimer);
      socket.once('connect', clearConnectTimer);
      socket.once('close', clearConnectTimer);
      socket.once('error', clearConnectTimer);
    }
  });

  req.setTimeout(readTimeoutMs, () => {
    if (!req.destroyed) {
      req.destroy(new Error(`Read timeout (${Math.round(readTimeoutMs / 1000)}s)`));
    }
  });
}

/**
 * Probe target URL through redirects to discover final CDN URL, total byte size,
 * range support, and optional CDN profile.
 *
 * @param {URL} startUrl
 * @param {Record<string, string>} requestHeaders
 * @param {{ httpAgent: any, httpsAgent: any }} agents
 * @param {{ aborted: boolean }} abortController
 * @param {(urlStr: string) => boolean} [isStubUrlFn]
 * @returns {Promise<{ finalUrl: URL, totalBytes: number, supportsRanges: boolean, cdnProfile: any }>}
 */
function probeRemoteMediaMeta(startUrl, requestHeaders, agents, abortController, isStubUrlFn = null) {
  const requestOnce = (currentUrl, headers, rangeHeader, redirectCount = 0) => {
    return new Promise((resolve, reject) => {
      if (abortController?.aborted) return reject(new Error('Aborted'));
      const dlClient = currentUrl.protocol === 'http:' ? http : https;
      const agent = currentUrl.protocol === 'http:' ? agents.httpAgent : agents.httpsAgent;
      const probeHeaders = { ...headers };
      if (rangeHeader) probeHeaders.range = rangeHeader;

      const req = dlClient.request(
        currentUrl,
        { method: 'GET', headers: probeHeaders, agent },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectCount >= 8) return reject(new Error('Too many redirects'));
            try {
              const nextUrl = new URL(String(res.headers.location).trim(), currentUrl);
              if (isStubUrlFn && isStubUrlFn(nextUrl.toString()) && !isStubUrlFn(currentUrl.toString())) {
                return resolve({ stubRedirect: true, status, currentUrl });
              }
              const nextHeaders = {
                ...headers,
                referer: redirectCount === 0 ? headers.referer || currentUrl.toString() : currentUrl.toString(),
              };
              resolve(requestOnce(nextUrl, nextHeaders, rangeHeader, redirectCount + 1));
            } catch (e) {
              reject(e);
            }
            return;
          }

          res.resume();
          if (status >= 400 && status !== 416) {
            return reject(new Error(`HTTP ${status}`));
          }

          const acceptRanges = String(res.headers['accept-ranges'] || '').toLowerCase().trim();
          const supportsRanges = status === 206 || acceptRanges === 'bytes';
          let totalBytes = 0;
          if (status === 206 && res.headers['content-range']) {
            const match = String(res.headers['content-range']).match(/\/(\d+)$/);
            if (match) totalBytes = parseInt(match[1], 10);
          } else if (res.headers['content-length']) {
            totalBytes = parseInt(res.headers['content-length'], 10);
          }

          resolve({
            stubRedirect: false,
            finalUrl: currentUrl,
            totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
            supportsRanges,
            cdnProfile: detectCDN(res.headers),
          });
        }
      );
      req.setTimeout(25000, () => req.destroy(new Error('Timeout probing URL')));
      req.on('error', reject);
      req.end();
    });
  };

  return (async () => {
    let result = await requestOnce(startUrl, requestHeaders, 'bytes=0-0');
    if (result?.stubRedirect) {
      // Retry cleanly without Origin/Cookie in case CDN rejected hotlink headers
      const stripped = sanitizeDownloadHeaders(requestHeaders, { preserveOrigin: false });
      delete stripped.cookie;
      result = await requestOnce(startUrl, stripped, 'bytes=0-0');
      if (result?.stubRedirect) {
        throw new Error('HTTP 403 (Anti-hotlink stub redirect)');
      }
      result.strippedHeaders = stripped;
    }

    // Some CDNs ignore `bytes=0-0` (returning 200) while honoring `bytes=0-1`.
    if (!result.supportsRanges && result.totalBytes > 2 * 1024 * 1024) {
      try {
        const second = await requestOnce(result.finalUrl, requestHeaders, 'bytes=0-1');
        if (!second.stubRedirect && second.supportsRanges) {
          result.supportsRanges = true;
          if (second.totalBytes > 0) result.totalBytes = second.totalBytes;
        }
      } catch {
        // Keep primary metadata
      }
    }

    return result;
  })();
}

module.exports = {
  cachedDnsResolve,
  CDN_PROFILES,
  detectCDN,
  sanitizeDownloadHeaders,
  createDedicatedDownloadAgents,
  attachSocketTuning,
  probeRemoteMediaMeta,
};
