const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Readable } = require('stream');
const { spawn } = require('child_process');

const {
  stripHeaderCaseInsensitive,
  stripUnsafeResponseHeaders,
  normalizeMimeType,
  isPlaylistMimeType,
  isBinaryMediaMimeType,
  isGenericBinaryMimeType,
  bufferHasBinaryControlBytes,
  isLikelyHlsManifestBuffer,
  isLikelyDashManifestBuffer,
  isLikelyPlaylistTextBuffer,
  getMediaContentType,
  rewriteM3u8ForProxy,
  rewriteHlsManifest,
  rewriteDashManifest,
  sniffMediaType,
  getExtensionMimeFallback,
} = require('./manifest-rewriter.cjs');
const {
  getConfinedSubtitleCacheTarget,
  resolveStaticBundledAsset,
  streamFileToResponse,
  handleSubtitleRemuxProcess,
} = require('../media-proxy-helpers.cjs');
const { isStubOrErrorUrl } = require('../media-scoring-pipeline.cjs');
const { isChromiumCertificateError, isNodeCertificateError } = require('../tls-policy.cjs');

/**
 * Create the local HTTP media/proxy server controller handling `/proxy`, `/local-media`,
 * `/local-audio.wav`, `/proxy-remux`, `/proxy-remux-subtitle`, `/ass/`, `/fonts/`,
 * `/ass-font`, and `/youtube-dash.mpd`.
 */
function createMediaProxyServerController(deps) {
  const {
    app,
    session,
    net,
    appRootDir,
    DESKTOP_USER_AGENT,
    MAX_RETRIES = 3,
    BASE_DELAY = 500,
    pathAccessGuard,
    listenOnSafeLocalPort,
    filterHopByHop,
    isDirectBinaryMediaPath,
    getProxyAgentForUrl,
    getStoredProxyHeaders,
    storeProxyHeaders,
    getFfmpegPath,
    extractFormatRanges,
    getYoutubeSession,
    generateYoutubeDashMpd,
    isDriveMediaHost,
    rewriteM3u8ForLocalServer,
    parseSingleEntryMediaPlaylist,
    parseSingleEntryRemotePlaylist,
    tlsPolicy = null,
    onCertificateRejected = null,
    onServerStarted,
  } = deps;

  let mediaProxyServer = null;
  let mediaProxyBaseUrl = null;
  let mediaServerOrigin = null;

  const notifyCertRejected = (targetUrl, errorReason) => {
    if (typeof onCertificateRejected === 'function') {
      try {
        Promise.resolve(
          onCertificateRejected({
            url: String(targetUrl || ''),
            error: String(errorReason || 'ERR_CERT_AUTHORITY_INVALID'),
          })
        ).catch(() => { });
      } catch { }
    }
  };

  const getHeaderCaseInsensitive = (headers, key) => {
    if (!headers || !key) return undefined;
    const lowerKey = key.toLowerCase();
    for (const h in headers) {
      if (h.toLowerCase() === lowerKey) return headers[h];
    }
    return undefined;
  };

  const syncCookiesToElectronSession = async (targetUrl, cookieHeader = '') => {
    const rawCookieHeader = String(cookieHeader || '').trim();
    if (!rawCookieHeader || !session?.defaultSession?.cookies) return;

    let parsedUrl;
    try {
      parsedUrl = new URL(String(targetUrl || ''));
    } catch {
      return;
    }

    const pairs = rawCookieHeader
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const eqIndex = entry.indexOf('=');
        if (eqIndex <= 0) return null;
        return {
          name: entry.slice(0, eqIndex).trim(),
          value: entry.slice(eqIndex + 1).trim(),
        };
      })
      .filter(Boolean);

    if (pairs.length === 0) return;

    await Promise.all(
      pairs.map(async (pair) => {
        const hostname = parsedUrl.hostname.toLowerCase();
        const candidateDomains = new Set([hostname, `.${hostname}`]);
        const parts = hostname.split('.');
        if (parts.length >= 2) {
          const baseDomain = parts.slice(-2).join('.');
          candidateDomains.add(baseDomain);
          candidateDomains.add(`.${baseDomain}`);
        }

        for (const domain of candidateDomains) {
          try {
            await session.defaultSession.cookies.set({
              url: `${parsedUrl.protocol}//${parsedUrl.hostname}`,
              name: pair.name,
              value: pair.value,
              domain,
              path: '/',
              secure: parsedUrl.protocol === 'https:',
              httpOnly: false,
              sameSite: 'no_restriction',
              expirationDate: Math.floor(Date.now() / 1000) + 7200,
            });
          } catch {
            // Ignore individual set failures
          }
        }
      })
    );
  };

  const prepareElectronFetchRequest = (targetUrl, options = {}) => {
    const requestHeaders = { ...(options?.headers || {}) };
    const isIptv = Boolean(options?._isIptv);

    let fetchReferrer = getHeaderCaseInsensitive(requestHeaders, 'referer');
    if (!fetchReferrer && !isIptv) {
      fetchReferrer = `https://${targetUrl.hostname}/`;
    }

    const refererOrigin = (() => { try { return fetchReferrer ? new URL(fetchReferrer).origin : ''; } catch { return ''; } })();
    const targetOrigin = targetUrl.origin || (targetUrl.protocol + '//' + targetUrl.host);
    const isCrossOriginReferer = !!(refererOrigin && targetOrigin && refererOrigin !== targetOrigin);

    stripHeaderCaseInsensitive(requestHeaders, 'origin');
    stripHeaderCaseInsensitive(requestHeaders, 'referer');

    if (isCrossOriginReferer) {
      requestHeaders['X-aether-Referer'] = fetchReferrer;
      console.log('[PROXY][ElectronFetch] Cross-origin Referer via X-aether-Referer: ' + fetchReferrer);
    }

    stripHeaderCaseInsensitive(requestHeaders, 'host');
    stripHeaderCaseInsensitive(requestHeaders, 'connection');
    stripHeaderCaseInsensitive(requestHeaders, 'content-length');
    stripHeaderCaseInsensitive(requestHeaders, 'transfer-encoding');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-fetch-site');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-fetch-mode');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-fetch-dest');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua-mobile');
    stripHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua-platform');
    stripHeaderCaseInsensitive(requestHeaders, 'cookie');

    if (!getHeaderCaseInsensitive(requestHeaders, 'user-agent')) {
      requestHeaders['user-agent'] = isIptv ? 'VLC/3.0.21 LibVLC/3.0.21' : DESKTOP_USER_AGENT;
    }

    return {
      requestHeaders,
      fetchReferrer: isCrossOriginReferer ? null : (fetchReferrer || null),
      isCrossOriginReferer,
    };
  };

  async function sendElectronFetchResponse({
    response,
    targetUrl,
    options,
    res,
    statusCode,
    incomingMethod = 'GET',
    disconnectState = { disconnected: false },
    onClientDisconnect = () => { },
  }) {
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    console.log(`[PROXY][RES] Status: ${statusCode}`);
    console.log(`  Content-Type: ${responseHeaders['content-type']}`);
    console.log(`  Content-Length: ${responseHeaders['content-length']}`);
    if (responseHeaders['content-range']) console.log(`  Content-Range: ${responseHeaders['content-range']}`);
    stripUnsafeResponseHeaders(responseHeaders);
    stripHeaderCaseInsensitive(responseHeaders, 'content-encoding');
    stripHeaderCaseInsensitive(responseHeaders, 'transfer-encoding');
    stripHeaderCaseInsensitive(responseHeaders, 'connection');
    stripHeaderCaseInsensitive(responseHeaders, 'content-disposition');
    responseHeaders['access-control-allow-origin'] = '*';
    responseHeaders['accept-ranges'] = 'bytes';
    const isImmutableSegment = /\.(ts|m4s|aac|html?)(\?|$)/i.test(String(targetUrl.pathname || '')) && !/\.(mp4|webm|mkv|mov)/.test(String(targetUrl.pathname || ''));
    const isProgressiveMediaFile = /\.(mp4|webm|mkv|mov|m4a)(\?|$)/i.test(String(targetUrl.pathname || ''));
    if (isImmutableSegment) {
      responseHeaders['cache-control'] = 'public, max-age=7200, immutable';
    } else if (isProgressiveMediaFile) {
      responseHeaders['cache-control'] = 'no-store';
    } else {
      responseHeaders['cache-control'] = 'no-cache, no-store, max-age=0, no-transform';
    }

    const electronTargetPath = String(targetUrl.pathname || '').toLowerCase();
    const isLicenseRequest = !!options?._isLicenseRequest;
    const isSegmentRequest = !isLicenseRequest && !!(options?._requestId || options?._storedHeaders);
    const isSegmentByExtension = !isLicenseRequest && /\.(ts|m4s|m4f|m4v|m4a|aac|mp4|cmfv|cmfa)(\?|$)/i.test(electronTargetPath);

    const rawUpstreamContentType = String(responseHeaders['content-type'] || '').trim();
    const normalizedUpstreamMime = normalizeMimeType(rawUpstreamContentType);
    const isUpstreamBinaryMedia = isBinaryMediaMimeType(rawUpstreamContentType);
    const isUpstreamGenericBinary = isGenericBinaryMimeType(rawUpstreamContentType);
    const isUpstreamExplicitPlaylist = isPlaylistMimeType(rawUpstreamContentType);

    if (isLicenseRequest) {
      responseHeaders['content-type'] = responseHeaders['content-type'] || 'application/octet-stream';
      responseHeaders['cache-control'] = 'no-store';
      responseHeaders['access-control-allow-methods'] = 'GET, HEAD, POST, OPTIONS';
      responseHeaders['access-control-allow-headers'] = '*';
    } else if (isUpstreamBinaryMedia) {
      // Never overwrite an explicit binary media Content-Type (e.g., video/MP2T) based on URL extension like .m3u8
      responseHeaders['content-type'] = normalizedUpstreamMime;
    } else if (/\.m3u8(?:\?|$)/.test(electronTargetPath)) {
      if (statusCode === 206 && !isUpstreamExplicitPlaylist) {
        responseHeaders['content-type'] = '__SNIFF__';
      } else if (isUpstreamGenericBinary && !isUpstreamExplicitPlaylist) {
        responseHeaders['content-type'] = '__SNIFF_OR_M3U8__';
      } else {
        responseHeaders['content-type'] = 'application/vnd.apple.mpegurl';
      }
    } else if (/\.mpd(?:\?|$)/.test(electronTargetPath)) {
      if (statusCode === 206 && !isUpstreamExplicitPlaylist) {
        responseHeaders['content-type'] = '__SNIFF__';
      } else if (isUpstreamGenericBinary && !isUpstreamExplicitPlaylist) {
        responseHeaders['content-type'] = '__SNIFF_OR_MPD__';
      } else {
        responseHeaders['content-type'] = 'application/dash+xml';
      }
    } else if (/\.vtt(?:\?|$)/.test(electronTargetPath)) {
      responseHeaders['content-type'] = 'text/vtt';
    } else if (isSegmentRequest || isSegmentByExtension) {
      responseHeaders['content-type'] = '__SNIFF__';
    } else {
      if (normalizedUpstreamMime.includes('iso.segment') || isUpstreamGenericBinary) {
        responseHeaders['content-type'] = '__SNIFF__';
      } else {
        responseHeaders['content-type'] = responseHeaders['content-type'] || 'video/mp4';
      }
    }
    responseHeaders['access-control-expose-headers'] = 'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag';

    const resolvedHeaderCt = String(responseHeaders['content-type'] || '');
    if (
      !isLicenseRequest &&
      !resolvedHeaderCt.startsWith('__SNIFF') &&
      resolvedHeaderCt.includes('text/html')
    ) {
      if (isSegmentRequest) {
        console.log(`[PROXY][CHROMIUM] Overriding text/html to video/mp2t for segment: ${targetUrl.toString().substring(0, 120)}`);
        responseHeaders['content-type'] = 'video/mp2t';
      } else {
        console.warn(`[PROXY][CHROMIUM] Rejected text/html response from upstream: ${targetUrl.toString()}`);
        if (!res.headersSent) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Forbidden: Upstream returned HTML instead of media');
        }
        await response.body?.cancel?.().catch(() => { });
        res.removeListener('close', onClientDisconnect);
        return;
      }
    }

    if (statusCode === 206 && responseHeaders['content-range']) {
      const contentRange = responseHeaders['content-range'];
      const rangeMatch = /bytes\s+(\d+)-(\d+)\/(\d+)/.exec(contentRange);
      if (rangeMatch) {
        const start = parseInt(rangeMatch[1], 10);
        const end = parseInt(rangeMatch[2], 10);
        responseHeaders['content-length'] = end - start + 1;
      }
    }

    const outgoingStatusCode = incomingMethod === 'HEAD' && statusCode === 206 ? 200 : statusCode;

    if (incomingMethod === 'HEAD') {
      if (responseHeaders['content-type'] === '__SNIFF__') {
        responseHeaders['content-type'] = isUpstreamBinaryMedia
          ? normalizedUpstreamMime
          : (isUpstreamGenericBinary && !isSegmentByExtension)
            ? 'application/octet-stream'
            : getExtensionMimeFallback(electronTargetPath);
      } else if (responseHeaders['content-type'] === '__SNIFF_OR_M3U8__' || responseHeaders['content-type'] === '__SNIFF_OR_MPD__') {
        responseHeaders['content-type'] = 'application/octet-stream';
      }
      res.writeHead(outgoingStatusCode, responseHeaders);
      await response.body?.cancel?.().catch(() => { });
      res.removeListener('close', onClientDisconnect);
      res.end();
      return;
    }

    res.on('finish', () => res.removeListener('close', onClientDisconnect));

    if (!response.body) {
      if (responseHeaders['content-type'] === '__SNIFF__') {
        responseHeaders['content-type'] = isUpstreamBinaryMedia
          ? normalizedUpstreamMime
          : getExtensionMimeFallback(electronTargetPath);
      } else if (responseHeaders['content-type'] === '__SNIFF_OR_M3U8__') {
        responseHeaders['content-type'] = 'application/vnd.apple.mpegurl';
      } else if (responseHeaders['content-type'] === '__SNIFF_OR_MPD__') {
        responseHeaders['content-type'] = 'application/dash+xml';
      }
      res.writeHead(outgoingStatusCode, responseHeaders);
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(response.body);

    if (responseHeaders['content-type'] === '__SNIFF__') {
      let headersSent = false;

      nodeStream.on('data', (chunk) => {
        if (!headersSent) {
          const sniffed = sniffMediaType(chunk);
          const finalType =
            sniffed ||
            (isUpstreamBinaryMedia ? normalizedUpstreamMime : '') ||
            getExtensionMimeFallback(electronTargetPath);
          responseHeaders['content-type'] = finalType;
          console.log(`[PROXY][RES][CHROMIUM] Status: ${statusCode}`);
          console.log(`  Content-Type: ${finalType} (sniffed from ${chunk.length} bytes)`);
          console.log(`  Content-Length: ${responseHeaders['content-length']}`);
          if (!res.headersSent) {
            res.writeHead(outgoingStatusCode, responseHeaders);
          }
          headersSent = true;
        }
        if (!res.writableEnded && !res.destroyed) {
          const ok = res.write(chunk);
          if (!ok) nodeStream.pause();
        }
      });

      res.on('drain', () => {
        nodeStream.resume();
      });

      nodeStream.on('end', () => {
        if (!headersSent) {
          responseHeaders['content-type'] = isUpstreamBinaryMedia
            ? normalizedUpstreamMime
            : 'video/mp2t';
          if (!res.headersSent) {
            res.writeHead(outgoingStatusCode, responseHeaders);
          }
        }
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      });

      nodeStream.on('error', (error) => {
        if (!disconnectState.disconnected) {
          console.error('Proxy upstream response stream error:', error);
        }
        if (!res.writableEnded) {
          try { res.destroy(error); } catch { }
        }
      });
      return;
    }

    const isM3u8Candidate =
      !isUpstreamBinaryMedia &&
      (
        responseHeaders['content-type'] === '__SNIFF_OR_M3U8__' ||
        isUpstreamExplicitPlaylist ||
        (statusCode !== 206 && /\.m3u8(?:\?|$)/i.test(electronTargetPath))
      );

    if (isM3u8Candidate) {
      const initialChunks = [];
      let initialBytes = 0;
      let streamMode = null; // 'binary-passthrough' | 'manifest-buffer'
      let drainAttached = false;

      const switchToBinaryPassthrough = (initialBuf) => {
        streamMode = 'binary-passthrough';
        const sniffed = sniffMediaType(initialBuf);
        const passthroughType =
          sniffed ||
          (isUpstreamBinaryMedia ? normalizedUpstreamMime : '') ||
          (isUpstreamGenericBinary || isUpstreamExplicitPlaylist ? 'video/mp2t' : rawUpstreamContentType) ||
          'video/mp2t';
        responseHeaders['content-type'] = passthroughType;
        console.log(`[PROXY][RES][CHROMIUM] Status: ${statusCode} (disguised binary passthrough)`);
        console.log(`  Content-Type: ${passthroughType} (sniffed from ${initialBuf.length} bytes)`);
        console.log(`  Content-Length: ${responseHeaders['content-length']}`);
        if (!res.headersSent) {
          res.writeHead(outgoingStatusCode, responseHeaders);
        }
        if (!drainAttached) {
          drainAttached = true;
          res.on('drain', () => nodeStream.resume());
        }
        if (initialBuf.length > 0 && !res.writableEnded && !res.destroyed) {
          const ok = res.write(initialBuf);
          if (!ok) nodeStream.pause();
        }
      };

      nodeStream.on('data', (chunk) => {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (streamMode === 'binary-passthrough') {
          if (!res.writableEnded && !res.destroyed) {
            const ok = res.write(bufChunk);
            if (!ok) nodeStream.pause();
          }
          return;
        }

        initialChunks.push(bufChunk);
        initialBytes += bufChunk.length;

        if (streamMode === null) {
          const sample = initialChunks.length === 1 ? initialChunks[0] : Buffer.concat(initialChunks);
          if (!isLikelyHlsManifestBuffer(sample) && (sniffMediaType(sample) || bufferHasBinaryControlBytes(sample))) {
            initialChunks.length = 0;
            switchToBinaryPassthrough(sample);
          } else if (isLikelyHlsManifestBuffer(sample) || initialBytes >= 2048) {
            if (!isLikelyHlsManifestBuffer(sample) && (bufferHasBinaryControlBytes(sample) || sniffMediaType(sample))) {
              initialChunks.length = 0;
              switchToBinaryPassthrough(sample);
            } else {
              streamMode = 'manifest-buffer';
            }
          }
        }
      });

      nodeStream.on('error', (error) => {
        if (!disconnectState.disconnected) {
          console.error('Proxy upstream manifest stream error:', error);
        }
        if (!res.writableEnded) {
          try { res.destroy(error); } catch { }
        }
      });

      nodeStream.on('end', () => {
        if (disconnectState.disconnected || res.destroyed || res.writableEnded) return;
        if (streamMode === 'binary-passthrough') {
          res.end();
          return;
        }

        const rawBuf = Buffer.concat(initialChunks);
        const definitelyBinary = Boolean(sniffMediaType(rawBuf)) || bufferHasBinaryControlBytes(rawBuf);
        if (!definitelyBinary && isLikelyPlaylistTextBuffer(rawBuf, rawUpstreamContentType || electronTargetPath)) {
          const rawText = rawBuf.toString('utf8');
          const rid = options?._requestId || null;
          const rewritten = rewriteM3u8ForProxy(rawText, targetUrl.toString(), mediaProxyBaseUrl, rid);
          const buf = Buffer.from(rewritten, 'utf8');
          responseHeaders['content-type'] = 'application/vnd.apple.mpegurl';
          responseHeaders['content-length'] = buf.length;
          console.log(`[PROXY][RES][CHROMIUM] Status: ${statusCode} (m3u8 rewritten, ${buf.length} bytes)`);
          console.log(`  Content-Type: ${responseHeaders['content-type']}`);
          if (!res.headersSent) {
            res.writeHead(outgoingStatusCode, responseHeaders);
          }
          res.end(buf);
          return;
        }

        const fallbackCt =
          sniffMediaType(rawBuf) ||
          (isUpstreamBinaryMedia ? normalizedUpstreamMime : '') ||
          (isUpstreamGenericBinary ? 'video/mp2t' : rawUpstreamContentType) ||
          'application/octet-stream';
        responseHeaders['content-type'] = fallbackCt;
        responseHeaders['content-length'] = rawBuf.length;
        console.log(`[PROXY][RES][CHROMIUM] Status: ${statusCode} (non-playlist passthrough, ${rawBuf.length} bytes)`);
        console.log(`  Content-Type: ${responseHeaders['content-type']}`);
        if (!res.headersSent) {
          res.writeHead(outgoingStatusCode, responseHeaders);
        }
        res.end(rawBuf);
      });
      return;
    }

    if (responseHeaders['content-type'] === '__SNIFF_OR_MPD__') {
      let headersSent = false;
      nodeStream.on('data', (chunk) => {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!headersSent) {
          const finalType = isLikelyDashManifestBuffer(bufChunk)
            ? 'application/dash+xml'
            : (sniffMediaType(bufChunk) || getExtensionMimeFallback(electronTargetPath));
          responseHeaders['content-type'] = finalType;
          if (!res.headersSent) {
            res.writeHead(outgoingStatusCode, responseHeaders);
          }
          headersSent = true;
        }
        if (!res.writableEnded && !res.destroyed) {
          const ok = res.write(bufChunk);
          if (!ok) nodeStream.pause();
        }
      });
      res.on('drain', () => nodeStream.resume());
      nodeStream.on('end', () => {
        if (!headersSent && !res.headersSent) {
          responseHeaders['content-type'] = 'application/dash+xml';
          res.writeHead(outgoingStatusCode, responseHeaders);
        }
        if (!res.writableEnded && !res.destroyed) res.end();
      });
      nodeStream.on('error', (error) => {
        if (!disconnectState.disconnected) {
          console.error('Proxy upstream response stream error:', error);
        }
        if (!res.writableEnded) {
          try { res.destroy(error); } catch { }
        }
      });
      return;
    }

    console.log(`[PROXY][RES][CHROMIUM] Status: ${statusCode}`);
    console.log(`  Content-Type: ${responseHeaders['content-type']}`);
    console.log(`  Content-Length: ${responseHeaders['content-length']}`);
    res.writeHead(outgoingStatusCode, responseHeaders);

    nodeStream.on('error', (error) => {
      if (!disconnectState.disconnected) {
        console.error('Proxy upstream response stream error:', error);
      }
      if (!res.writableEnded) {
        try { res.destroy(error); } catch { }
      }
    });
    nodeStream.pipe(res);
  }

  async function streamFromElectronFetch(targetUrl, options, res, redirectCount = 0, fileId = null, retryCount = 0) {
    const targetHost = String(targetUrl.hostname || '').toLowerCase();
    const targetPathname = String(targetUrl.pathname || '').toLowerCase();
    const isDirectBinaryTarget = isDirectBinaryMediaPath(targetPathname);
    const isManifestLikeTarget = targetPathname.endsWith('.m3u8') || targetPathname.endsWith('.mpd');
    const isResilientMediaTarget = isManifestLikeTarget || isDirectBinaryTarget;
    const incomingMethod = String(options?.method || 'GET').toUpperCase();
    const requestMethod = incomingMethod === 'HEAD' ? 'GET' : incomingMethod;
    const { requestHeaders, fetchReferrer, isCrossOriginReferer } = prepareElectronFetchRequest(targetUrl, options);

    const originalCookie = getHeaderCaseInsensitive(options?.headers, 'cookie');
    if (originalCookie) {
      requestHeaders['cookie'] = originalCookie;
    }

    const upstreamTimeoutMs = isDirectBinaryTarget
      ? 180000
      : isManifestLikeTarget
        ? 120000
        : 90000;

    const electronFetch = session?.defaultSession?.fetch
      ? session.defaultSession.fetch.bind(session.defaultSession)
      : net?.fetch
        ? net.fetch.bind(net)
        : null;

    if (!electronFetch) {
      console.warn('[PROXY] No Chromium-backed fetch available, falling back to Node upstream.');
      streamFromUpstream(targetUrl, options, res, redirectCount, fileId, retryCount);
      return;
    }

    if (tlsPolicy?.isHostAllowed?.(targetUrl.toString())) {
      streamFromUpstream(targetUrl, options, res, redirectCount, fileId, retryCount);
      return;
    }

    if (incomingMethod === 'HEAD' && !requestHeaders.Range) {
      requestHeaders.Range = 'bytes=0-0';
    }

    console.log(`[PROXY][REQ] ${requestMethod} ${targetUrl.toString()}`);
    if (getHeaderCaseInsensitive(options?.headers, 'range')) {
      console.log(`  Range: ${getHeaderCaseInsensitive(options.headers, 'range')}`);
    }

    const abortController = new AbortController();
    const timeoutHandle = setTimeout(() => abortController.abort(new Error('Proxy upstream timeout')), upstreamTimeoutMs);

    const disconnectState = { disconnected: false };
    const onClientDisconnect = () => {
      disconnectState.disconnected = true;
      console.log(`[PROXY] Client disconnected (seek). Aborting upstream fetch: ${targetUrl.toString()}`);
      abortController.abort();
    };
    res.on('close', onClientDisconnect);
    const fetchRedirectMode = (isDirectBinaryTarget || isManifestLikeTarget || incomingMethod === 'HEAD' || options?._forceElectronFetch) ? 'follow' : 'manual';

    try {
      await syncCookiesToElectronSession(
        targetUrl.toString(),
        getHeaderCaseInsensitive(options?.headers, 'cookie') || ''
      );

      const useCookies = !options?._isIptv || Boolean(originalCookie);
      const fetchOpts = {
        method: requestMethod,
        headers: requestHeaders,
        credentials: useCookies ? 'include' : 'omit',
        useSessionCookies: useCookies,
        redirect: fetchRedirectMode,
        signal: abortController.signal,
        bypassCustomProtocolHandlers: true,
      };
      if (options?.body && !['GET', 'HEAD'].includes(requestMethod)) {
        fetchOpts.body = options.body;
      }
      if (fetchReferrer && !isCrossOriginReferer) {
        fetchOpts.referrer = fetchReferrer;
        fetchOpts.referrerPolicy = 'no-referrer-when-downgrade';
      }

      const response = await electronFetch(targetUrl.toString(), fetchOpts);
      clearTimeout(timeoutHandle);

      const statusCode = response.status || 502;
      const location = response.headers.get('location');
      if (fetchRedirectMode === 'manual' && location && [301, 302, 303, 307, 308].includes(statusCode) && redirectCount < 6) {
        let nextUrl;
        try {
          nextUrl = new URL(location, targetUrl);
        } catch {
          if (!res.headersSent) {
            res.writeHead(502);
            res.end('Invalid redirect URL');
          }
          return;
        }
        console.log(`Proxy upstream redirect (${statusCode}): ${targetUrl.toString()} -> ${nextUrl.toString()}`);
        await response.body?.cancel?.().catch(() => { });
        res.removeListener('close', onClientDisconnect);

        const redirectSourceUrl = targetUrl.toString();
        const updatedHeaders = { ...(options?.headers || {}), referer: redirectSourceUrl };

        const nextPathLower = nextUrl.pathname.toLowerCase();
        const isNextScriptGate = /\.(php|asp|aspx|cgi|pl)(\?|$)/i.test(nextPathLower) && !/\.(mp4|ts|m4s|m3u8|mpd|webm|mkv|mov|m4a|mp3|jpg|png|jpeg)(\?|&|$)/i.test(nextUrl.search);
        const currentRange = getHeaderCaseInsensitive(updatedHeaders, 'range') || (options && options._deferredRange) || '';

        let nextOptions;
        if (isNextScriptGate && currentRange) {
          const stripped = { ...updatedHeaders };
          delete stripped['range'];
          delete stripped['Range'];
          nextOptions = { ...options, headers: stripped, _deferredRange: currentRange };
          console.log('[PROXY][ElectronFetch] Script auth-gate – deferring Range "' + currentRange + '", Referer -> ' + redirectSourceUrl);
        } else if (!isNextScriptGate && options?._deferredRange) {
          updatedHeaders['range'] = options._deferredRange;
          nextOptions = { ...options, headers: updatedHeaders, _deferredRange: null };
          console.log('[PROXY][ElectronFetch] Restoring deferred Range "' + options._deferredRange + '" for binary hop');
        } else {
          nextOptions = { ...options, headers: updatedHeaders };
        }

        return streamFromElectronFetch(nextUrl, nextOptions, res, redirectCount + 1, fileId, retryCount);
      }

      if (statusCode === 403) {
        const body = await response.text().catch(() => '');
        console.log(`[PROXY][403] Upstream returned 403 for: ${targetUrl.toString().substring(0, 120)}`);
        console.log(`[PROXY][403] Sent referer: ${getHeaderCaseInsensitive(requestHeaders, 'referer') || fetchReferrer || '(none)'}`);
        console.log(`[PROXY][403] Sent cookie: ${(getHeaderCaseInsensitive(requestHeaders, 'cookie') || '').substring(0, 80) || '(none)'}`);
        console.log(`[PROXY][403] isCrossOrigin: ${isCrossOriginReferer}, fetchRedirect: ${fetchRedirectMode}`);
        console.log(`[PROXY][403] Body: ${body.substring(0, 200)}`);
        if (isDriveMediaHost(targetHost)) {
          console.log('Drive 403 response body:', body.slice(0, 200));
        }
        if (!res.headersSent) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.removeListener('close', onClientDisconnect);
          res.end('Forbidden');
        }
        return;
      }

      if (statusCode >= 400) {
        console.warn(`[PROXY] Upstream error: ${statusCode} for ${targetUrl.toString()}`);
      }

      if (response.url && isStubOrErrorUrl(response.url) && !isStubOrErrorUrl(targetUrl.toString())) {
        console.warn(`[PROXY][STUB-GUARD] Blocked Chromium fetch redirect to stub URL: ${response.url}`);
        try { await response.body?.cancel?.(); } catch { }
        if (!res.headersSent) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.removeListener('close', onClientDisconnect);
          res.end('Forbidden: Upstream redirected to anti-hotlink stub');
        }
        return;
      }

      if (statusCode === 200 && options?._deferredRange) {
        console.log('[PROXY] Script-gate is actually a streaming endpoint. Restoring deferred Range and retrying: ' + options._deferredRange);
        abortController.abort();
        res.removeListener('close', onClientDisconnect);

        const retryHeaders = { ...(options.headers || {}) };
        retryHeaders['range'] = options._deferredRange;
        return streamFromElectronFetch(targetUrl, { ...options, headers: retryHeaders, _deferredRange: null }, res, redirectCount, fileId, retryCount);
      }

      if (retryCount > 0 && statusCode >= 200 && statusCode < 400) {
        console.log(`Proxy upstream request succeeded after ${retryCount + 1} attempts for ${targetUrl.toString()}`);
      }

      return await sendElectronFetchResponse({
        response,
        targetUrl,
        options,
        res,
        statusCode,
        incomingMethod,
        disconnectState,
        onClientDisconnect,
      });
    } catch (error) {
      clearTimeout(timeoutHandle);

      if (disconnectState.disconnected || res.destroyed) {
        return;
      }

      const errorCode = String(error?.code || (error?.name === 'AbortError' ? 'ETIMEDOUT' : ''));
      const errorMessage = String(error?.message || '');
      const isCertError = isChromiumCertificateError(errorMessage);
      const isSocketReset =
        errorCode === 'ECONNRESET' ||
        /socket hang up|econnreset|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_HTTP2_PROTOCOL_ERROR|ERR_NETWORK_CHANGED|ERR_EMPTY_RESPONSE/i.test(errorMessage);
      const isTimeout =
        errorCode === 'ETIMEDOUT' ||
        error?.name === 'AbortError' ||
        /timed out|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT/i.test(errorMessage);
      const isChromiumValidationFailure = /ERR_BLOCKED_BY_CLIENT|ERR_FAILED|ERR_INVALID_ARGUMENT|invalid referrer|invalid referrer policy/i.test(errorMessage);
      const canRetry =
        !isCertError &&
        retryCount < MAX_RETRIES &&
        redirectCount < 6 &&
        !res.headersSent &&
        !res.writableEnded &&
        !res.destroyed &&
        ['GET', 'HEAD'].includes(incomingMethod) &&
        isResilientMediaTarget &&
        (isSocketReset || isTimeout || isChromiumValidationFailure);

      console.error('Proxy upstream error:', error);

      if (isCertError) {
        if (tlsPolicy?.isHostAllowed?.(targetUrl.toString())) {
          console.warn(`[PROXY] Chromium cert error on opted-in host — falling back to Node upstream for ${targetUrl.hostname}`);
          res.removeListener('close', onClientDisconnect);
          streamFromUpstream(targetUrl, options, res, redirectCount, fileId, retryCount);
          return;
        }
        notifyCertRejected(targetUrl.toString(), errorMessage);
        if (!res.headersSent) {
          res.writeHead(502, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          });
        }
        if (!res.writableEnded) {
          res.removeListener('close', onClientDisconnect);
          res.end('Untrusted HTTPS certificate');
        }
        return;
      }

      const isUrlValidationError = /ERR_INVALID_ARGUMENT|Redirect was cancelled/i.test(errorMessage);
      if (isUrlValidationError && !res.headersSent && !res.writableEnded) {
        console.warn(`[PROXY] Chromium ${errorMessage} – falling back to Node upstream for ${targetUrl.toString()}`);
        res.removeListener('close', onClientDisconnect);
        streamFromUpstream(targetUrl, options, res, redirectCount, fileId, retryCount);
        return;
      }

      if (isChromiumValidationFailure && !isUrlValidationError && fetchReferrer && !res.headersSent && !res.writableEnded) {
        console.warn(`Retrying upstream request without referrer for ${targetUrl.toString()}`);
        const retryOptions = {
          ...(options || {}),
          headers: { ...(options?.headers || {}) },
        };
        stripHeaderCaseInsensitive(retryOptions.headers, 'referer');
        stripHeaderCaseInsensitive(retryOptions.headers, 'origin');
        res.removeListener('close', onClientDisconnect);
        return streamFromElectronFetch(targetUrl, retryOptions, res, redirectCount, fileId, retryCount + 1);
      }

      if (canRetry) {
        const delayMs = isSocketReset ? 50 : BASE_DELAY * (retryCount + 1);
        console.warn(`Retrying upstream request (${retryCount + 1}/${MAX_RETRIES}) in ${delayMs}ms for ${targetUrl.toString()}`);
        setTimeout(() => {
          if (disconnectState.disconnected || res.destroyed || res.writableEnded) return;
          res.removeListener('close', onClientDisconnect);
          streamFromElectronFetch(targetUrl, options, res, redirectCount, fileId, retryCount + 1);
        }, delayMs);
        return;
      }

      if (!res.headersSent) res.writeHead(isTimeout ? 504 : 502, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      if (!res.writableEnded) {
        res.removeListener('close', onClientDisconnect);
        res.end(isTimeout ? 'Upstream timeout' : 'Upstream error');
      }
    }
  }

  async function streamFromUpstream(targetUrl, options, res, redirectCount = 0, fileId = null, retryCount = 0) {
    const requestClient = targetUrl.protocol === 'http:' ? http : https;
    const targetHost = String(targetUrl.hostname || '').toLowerCase();
    const targetPathname = String(targetUrl.pathname || '').toLowerCase();
    const isDirectBinaryTarget = isDirectBinaryMediaPath(targetPathname);
    const isManifestLikeTarget = targetPathname.endsWith('.m3u8') || targetPathname.endsWith('.mpd');
    const isResilientMediaTarget = isManifestLikeTarget || isDirectBinaryTarget;
    const upstreamTimeoutMs = isDirectBinaryTarget
      ? 180000
      : isManifestLikeTarget
        ? 120000
        : 90000;
    const incomingMethod = String(options?.method || 'GET').toUpperCase();
    const requestMethod = incomingMethod === 'HEAD' ? 'GET' : incomingMethod;
    const isLicenseRequest = !!options?._isLicenseRequest;
    const requestHeaders = { ...(options?.headers || {}) };
    delete requestHeaders['host'];
    delete requestHeaders['Host'];
    if (options?.body && !['GET', 'HEAD'].includes(requestMethod) && !getHeaderCaseInsensitive(requestHeaders, 'content-length')) {
      requestHeaders['content-length'] = String(Buffer.byteLength(options.body));
    }
    const requestAgent = options?.agent || getProxyAgentForUrl(targetUrl);

    if (incomingMethod === 'HEAD' && !requestHeaders.Range) {
      requestHeaders.Range = 'bytes=0-0';
    }

    try {
      const cookies = await session.defaultSession.cookies.get({ url: targetUrl.toString() });
      if (cookies && cookies.length > 0) {
        const cookieStr = cookies.map(c => `${c.name}=${c.value}`).join('; ');
        requestHeaders['cookie'] = cookieStr;
      }
    } catch {
      // Ignore cookie extraction errors
    }

    console.log(`[PROXY][REQ][NODE] ${requestMethod} ${targetUrl.toString()}`);
    if (getHeaderCaseInsensitive(options?.headers, 'range')) {
      console.log(`  Range: ${getHeaderCaseInsensitive(options.headers, 'range')}`);
    }

    let upstreamReq;
    let isClientDisconnected = false;
    let clientDisconnectedAt = 0;
    const onClientDisconnect = () => {
      isClientDisconnected = true;
      clientDisconnectedAt = Date.now();
      console.log(`[PROXY] Client disconnected (seek). Destroying upstream socket: ${targetUrl.toString()}`);
      if (upstreamReq) {
        const sock = upstreamReq.socket;
        upstreamReq.destroy();
        if (sock && !sock.destroyed) sock.destroy();
      }
    };
    res.on('close', onClientDisconnect);

    upstreamReq = requestClient.request(
      targetUrl,
      {
        method: requestMethod,
        headers: requestHeaders,
        agent: requestAgent,
      },
      (upstreamRes) => {
        res.on('finish', () => res.removeListener('close', onClientDisconnect));
        const statusCode = upstreamRes.statusCode || 502;
        const location = upstreamRes.headers?.location;

        if (
          statusCode === 410 &&
          !options?._stackEscalated &&
          !res.headersSent &&
          !res.writableEnded &&
          !isClientDisconnected &&
          ['GET', 'HEAD'].includes(incomingMethod) &&
          redirectCount < 6 &&
          process.env.AETHER_410_ESCALATION !== '0'
        ) {
          console.warn(`[PROXY][410] Node stack rejected by upstream (likely TLS fingerprint gate) – escalating to Chromium fetch: ${targetUrl.toString().substring(0, 120)}`);
          upstreamRes.resume?.();
          res.removeListener('close', onClientDisconnect);
          return streamFromElectronFetch(
            targetUrl,
            { ...options, _stackEscalated: true },
            res,
            redirectCount,
            fileId,
            retryCount
          );
        }

        if (location && [301, 302, 303, 307, 308].includes(statusCode) && redirectCount < 6) {
          let nextUrl;
          try {
            nextUrl = new URL(location, targetUrl);
          } catch {
            res.writeHead(502);
            res.end('Invalid redirect URL');
            return;
          }
          if (isStubOrErrorUrl(nextUrl.toString()) && !isStubOrErrorUrl(targetUrl.toString())) {
            console.warn(`[PROXY][STUB-GUARD] Blocked upstream ${statusCode} redirect to stub URL: ${targetUrl.toString()} -> ${nextUrl.toString()}`);
            upstreamRes.resume();
            res.removeListener('close', onClientDisconnect);
            if (!options?._stubRetried && retryCount < MAX_RETRIES && isResilientMediaTarget && !res.headersSent && !res.writableEnded) {
              const cleanHeaders = {
                'user-agent': getHeaderCaseInsensitive(options?.headers, 'user-agent') || DESKTOP_USER_AGENT,
                'accept-language': getHeaderCaseInsensitive(options?.headers, 'accept-language') || 'en-US,en;q=0.9',
                'accept': getHeaderCaseInsensitive(options?.headers, 'accept') || '*/*',
                'accept-encoding': 'identity',
              };
              const origRange = getHeaderCaseInsensitive(options?.headers, 'range') || options?._deferredRange;
              if (origRange) cleanHeaders['range'] = origRange;
              const existingReferer = getHeaderCaseInsensitive(options?.headers, 'referer');
              if (existingReferer && /^https?:/i.test(existingReferer)) {
                cleanHeaders['referer'] = existingReferer;
              }
              console.log(`[PROXY][STUB-GUARD] Retrying once with stripped headers for ${targetUrl.hostname}`);
              return streamFromUpstream(
                targetUrl,
                { ...options, headers: cleanHeaders, _deferredRange: null, _stubRetried: true },
                res,
                redirectCount,
                fileId,
                retryCount + 1
              );
            }
            if (!res.headersSent) {
              res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
            }
            res.end('Forbidden: Upstream redirected to anti-hotlink stub');
            return;
          }
          console.log(`Proxy upstream redirect (${statusCode}): ${targetUrl.toString()} -> ${nextUrl.toString()}`);

          const redirectSourceStr = targetUrl.toString();
          const redirectSourceOrigin = targetUrl.origin || (targetUrl.protocol + '//' + targetUrl.host);
          const nextOrigin = nextUrl.origin || (nextUrl.protocol + '//' + nextUrl.host);
          const isSameOriginRedirect = redirectSourceOrigin === nextOrigin;
          const nextPathLower = nextUrl.pathname.toLowerCase();
          const isScriptGate = /\.(php|asp|aspx|cgi|pl)(\?|$)/i.test(nextPathLower) && !/\.(mp4|ts|m4s|m3u8|mpd|webm|mkv|mov|m4a|mp3|jpg|png|jpeg)(\?|\/|$)/i.test(nextPathLower);

          const redirectPathLower = targetUrl.pathname.toLowerCase();
          const redirectSearchLower = (targetUrl.search || '').toLowerCase();
          const isTrustedMediaReferer = (
            /\/(get_file|serve|embed|video|stream|download|media|player|hls|dash|source|content)\//i.test(redirectPathLower) ||
            /\.(mp4|m3u8|mpd|ts|m4s|webm|mkv|mov|flv|avi|wmv|m4a|mp3|aac|ogg)(\/|\?|$)/i.test(redirectPathLower) ||
            /[?&](token|expires|hash|key|sig|signature|hdnts|st|e)=/i.test(redirectSearchLower) ||
            isScriptGate
          );

          const explicitIncomingReferer = getHeaderCaseInsensitive(options?.headers, 'referer');
          const shouldAttachRedirectReferer = !options?._isIptv || Boolean(explicitIncomingReferer);
          const nextReferer = (isSameOriginRedirect || isTrustedMediaReferer)
            ? redirectSourceStr
            : `${redirectSourceOrigin}/`;

          const headerRange = getHeaderCaseInsensitive(options && options.headers, 'range') || '';
          const deferredRange = (options && options._deferredRange) || '';

          let nextOptions;
          if (isScriptGate && (headerRange || deferredRange)) {
            const rangeToDefer = headerRange || deferredRange;
            const strippedHeaders = Object.assign({}, options && options.headers, shouldAttachRedirectReferer ? { referer: nextReferer } : {});
            delete strippedHeaders['range'];
            delete strippedHeaders['Range'];
            nextOptions = Object.assign({}, options, { headers: strippedHeaders, _deferredRange: rangeToDefer });
            console.log('[PROXY] Script auth-gate – deferring Range "' + rangeToDefer + '", Referer -> ' + (shouldAttachRedirectReferer ? nextReferer : '(omitted)'));
          } else if (!isScriptGate && deferredRange) {
            const restoredHeaders = Object.assign({}, options && options.headers, { range: deferredRange }, shouldAttachRedirectReferer ? { referer: nextReferer } : {});
            nextOptions = Object.assign({}, options, { headers: restoredHeaders, _deferredRange: null });
            console.log('[PROXY] Restoring deferred Range "' + deferredRange + '" for binary hop');
          } else {
            const updatedHeaders = Object.assign({}, options && options.headers, shouldAttachRedirectReferer ? { referer: nextReferer } : {});
            nextOptions = Object.assign({}, options, { headers: updatedHeaders });
          }

          if (isTrustedMediaReferer && !isSameOriginRedirect && !isScriptGate) {
            try {
              const mediaHost = new URL(redirectSourceStr).host;
              const mediaBaseDomain = mediaHost.replace(/^www\./, '');
              const cdnHost = nextUrl.host.toLowerCase();
              const isRelatedDomain = cdnHost.includes(mediaBaseDomain) || mediaBaseDomain.includes(cdnHost.replace(/^[^.]+\./, ''));
              if (mediaHost && mediaHost !== nextUrl.host && isRelatedDomain) {
                const hostFixedHeaders = Object.assign({}, nextOptions.headers, { host: mediaHost });
                nextOptions = Object.assign({}, nextOptions, { headers: hostFixedHeaders });
                console.log('[PROXY] CDN vhost fix: Host -> ' + mediaHost + ' for ' + nextUrl.host);
              }
            } catch { /* ignore malformed referer */ }
          }

          if (isScriptGate && !isSameOriginRedirect) {
            console.log('[PROXY] CDN script-gate – using Electron fetch (browser TLS) for ' + nextUrl.host);
            upstreamRes.resume();
            res.removeListener('close', onClientDisconnect);
            return streamFromElectronFetch(nextUrl, nextOptions, res, redirectCount + 1, fileId, retryCount);
          }

          upstreamRes.resume();
          res.removeListener('close', onClientDisconnect);
          return streamFromUpstream(nextUrl, nextOptions, res, redirectCount + 1, fileId, retryCount);
        }

        if (statusCode === 404 && !isLicenseRequest) {
          let body404 = '';
          upstreamRes.on('data', (chunk) => { if (body404.length < 512) body404 += Buffer.from(chunk).toString('utf8'); });
          upstreamRes.on('end', () => {
            console.warn('[PROXY] 404 from upstream:', targetUrl.hostname + targetUrl.pathname.slice(0, 80));
            console.warn('[PROXY] 404 body snippet:', body404.replace(/\s+/g, ' ').slice(0, 300));

            if (retryCount < MAX_RETRIES && !res.headersSent && !res.writableEnded) {
              const retryHeaders = Object.assign({}, options && options.headers);
              delete retryHeaders['host'];
              delete retryHeaders['Host'];
              if (options && options._deferredRange && !getHeaderCaseInsensitive(retryHeaders, 'range')) {
                retryHeaders['range'] = options._deferredRange;
              }
              const retryOptions = Object.assign({}, options, { headers: retryHeaders, _deferredRange: null });

              console.log('[PROXY] 404 – retrying with Electron fetch (browser TLS fingerprint) for ' + targetUrl.hostname);
              res.removeListener('close', onClientDisconnect);
              setTimeout(() => {
                streamFromElectronFetch(targetUrl, retryOptions, res, redirectCount, fileId, retryCount + 1);
              }, 150);
              return;
            }

            if (!res.headersSent) {
              res.removeListener('close', onClientDisconnect);
              res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
              res.end('Not Found');
            }
          });
          return;
        }

        if (statusCode === 403 && !isLicenseRequest) {
          let body = '';
          upstreamRes.on('data', (chunk) => {
            if (body.length < 2048) {
              body += Buffer.from(chunk).toString('utf8');
            }
          });
          upstreamRes.on('end', () => {
            if (isDriveMediaHost(targetHost)) {
              console.log('Drive 403 response headers:', upstreamRes.headers);
              console.log('Drive 403 body:', body.slice(0, 200));
            }

            upstreamRes.resume();
            if (retryCount === 0 && isResilientMediaTarget && !res.headersSent && !res.writableEnded) {
              const retryHeaders = Object.assign({}, options && options.headers);
              delete retryHeaders['host'];
              delete retryHeaders['Host'];
              if (options && options._deferredRange && !getHeaderCaseInsensitive(retryHeaders, 'range')) {
                retryHeaders['range'] = options._deferredRange;
              }
              const retryOptions = Object.assign({}, options, { headers: retryHeaders, _deferredRange: null });
              console.log('[PROXY] 403 from Node upstream – retrying with Electron fetch (browser TLS) for ' + targetUrl.hostname);
              res.removeListener('close', onClientDisconnect);
              setTimeout(() => {
                streamFromElectronFetch(targetUrl, retryOptions, res, redirectCount, fileId, retryCount + 1);
              }, 100);
              return;
            }

            if (!res.headersSent) {
              res.removeListener('close', onClientDisconnect);
              res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
              res.end('Forbidden');
            }
          });
          return;
        }

        if (statusCode === 200 && options?._deferredRange) {
          console.log('[PROXY][NODE] Script-gate is actually a streaming endpoint. Restoring deferred Range and retrying: ' + options._deferredRange);
          upstreamRes.resume();
          if (upstreamReq) {
            const sock = upstreamReq.socket;
            upstreamReq.destroy();
            if (sock && !sock.destroyed) sock.destroy();
          }
          res.removeListener('close', onClientDisconnect);

          const retryHeaders = { ...(options.headers || {}) };
          retryHeaders['range'] = options._deferredRange;
          return streamFromUpstream(targetUrl, { ...options, headers: retryHeaders, _deferredRange: null }, res, redirectCount, fileId, retryCount);
        }

        if (retryCount > 0 && statusCode >= 200 && statusCode < 400) {
          console.log(`Proxy upstream request succeeded after ${retryCount + 1} attempts for ${targetUrl.toString()}`);
        }

        upstreamRes.on('data', () => {
          upstreamReq.setTimeout(upstreamTimeoutMs);
        });

        const responseHeaders = { ...upstreamRes.headers };
        stripUnsafeResponseHeaders(responseHeaders);
        if (!isLicenseRequest) {
          stripHeaderCaseInsensitive(responseHeaders, 'content-encoding');
        }
        stripHeaderCaseInsensitive(responseHeaders, 'transfer-encoding');
        stripHeaderCaseInsensitive(responseHeaders, 'connection');
        stripHeaderCaseInsensitive(responseHeaders, 'content-disposition');
        responseHeaders['access-control-allow-origin'] = '*';
        responseHeaders['accept-ranges'] = 'bytes';
        const isImmutableSegment = /\.(ts|m4s|aac)(\?|$)/i.test(String(targetUrl.pathname || ''));
        const isProgressiveMediaFile = /\.(mp4|webm|mkv|mov|m4a)(\?|$)/i.test(String(targetUrl.pathname || ''));
        if (isImmutableSegment) {
          responseHeaders['cache-control'] = 'public, max-age=7200, immutable';
        } else if (isProgressiveMediaFile) {
          responseHeaders['cache-control'] = 'no-store';
        } else {
          responseHeaders['cache-control'] = 'no-cache, no-store, max-age=0, no-transform';
        }

        const rawUpstreamCt = String(upstreamRes.headers?.['content-type'] || '').trim();
        const normalizedUpstreamMime = normalizeMimeType(rawUpstreamCt);
        const isUpstreamBinaryMedia = isBinaryMediaMimeType(rawUpstreamCt);
        const isUpstreamGenericBinary = isGenericBinaryMimeType(rawUpstreamCt);
        const isUpstreamExplicitPlaylist = isPlaylistMimeType(rawUpstreamCt);

        let proxyContentType = rawUpstreamCt;
        const targetPath = String(targetUrl.pathname || '').toLowerCase();
        const isSegmentRequest = !isLicenseRequest && !!(options?._requestId || options?._storedHeaders);
        const isSegmentByExtension = !isLicenseRequest && /\.(ts|m4s|m4f|m4v|m4a|aac|mp4|cmfv|cmfa)(\?|$)/i.test(targetPath);

        if (isLicenseRequest) {
          proxyContentType = proxyContentType || 'application/octet-stream';
          responseHeaders['cache-control'] = 'no-store';
          responseHeaders['access-control-allow-methods'] = 'GET, HEAD, POST, OPTIONS';
          responseHeaders['access-control-allow-headers'] = '*';
        } else if (isUpstreamBinaryMedia) {
          proxyContentType = normalizedUpstreamMime;
        } else if (/\.m3u8(?:\?|$)/.test(targetPath)) {
          if ((statusCode === 206 && !isUpstreamExplicitPlaylist) || (isUpstreamGenericBinary && !isUpstreamExplicitPlaylist)) {
            proxyContentType = incomingMethod === 'HEAD' ? 'application/octet-stream' : '__SNIFF__';
          } else {
            proxyContentType = 'application/vnd.apple.mpegurl';
          }
        } else if (/\.mpd(?:\?|$)/.test(targetPath)) {
          if ((statusCode === 206 && !isUpstreamExplicitPlaylist) || (isUpstreamGenericBinary && !isUpstreamExplicitPlaylist)) {
            proxyContentType = incomingMethod === 'HEAD' ? 'application/octet-stream' : '__SNIFF__';
          } else {
            proxyContentType = 'application/dash+xml';
          }
        } else if (isSegmentRequest || isSegmentByExtension) {
          proxyContentType = '__SNIFF__';
        } else if (!proxyContentType || /iso\.segment|octet-stream/i.test(proxyContentType)) {
          if (/\.ts(?:\?|$)/.test(targetPath)) proxyContentType = 'video/mp2t';
          else if (/\.m4s(?:\?|$)/.test(targetPath)) proxyContentType = 'video/mp4';
          else if (/\.aac(?:\?|$)/.test(targetPath)) proxyContentType = 'audio/aac';
          else proxyContentType = 'video/mp4';
        }

        responseHeaders['access-control-expose-headers'] =
          'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag';

        if (statusCode === 206 && upstreamRes.headers?.['content-range']) {
          responseHeaders['content-range'] = upstreamRes.headers['content-range'];
        }
        if (upstreamRes.headers?.['content-length']) {
          responseHeaders['content-length'] = upstreamRes.headers['content-length'];
        }
        const outgoingStatusCode = incomingMethod === 'HEAD' && statusCode === 206 ? 200 : statusCode;

        if (proxyContentType === '__SNIFF__') {
          let headersSent = false;

          const writeHeadersWithSniffedType = (chunk) => {
            const sniffed = sniffMediaType(chunk);
            const playlistFallback =
              !sniffed && /\.m3u8(?:\?|$)/.test(targetPath) && isLikelyHlsManifestBuffer(chunk)
                ? 'application/vnd.apple.mpegurl'
                : !sniffed && /\.mpd(?:\?|$)/.test(targetPath) && isLikelyDashManifestBuffer(chunk)
                  ? 'application/dash+xml'
                  : '';
            const finalType =
              sniffed ||
              (isUpstreamBinaryMedia ? normalizedUpstreamMime : '') ||
              playlistFallback ||
              getExtensionMimeFallback(targetPath);
            responseHeaders['content-type'] = finalType;
            console.log(`[PROXY][RES][NODE] Status: ${statusCode}`);
            console.log(`  Content-Type: ${finalType} (sniffed from ${chunk.length} bytes)`);
            console.log(`  Content-Length: ${responseHeaders['content-length']}`);
            if (responseHeaders['content-range']) console.log(`  Content-Range: ${responseHeaders['content-range']}`);
            if (!res.headersSent) {
              res.writeHead(outgoingStatusCode, responseHeaders);
            }
            headersSent = true;
          };

          if (incomingMethod === 'HEAD') {
            let ct = rawUpstreamCt;
            if (isUpstreamBinaryMedia) {
              ct = normalizedUpstreamMime;
            } else if (/iso\.segment|octet-stream/i.test(ct) || proxyContentType === '__SNIFF__') {
              ct = isUpstreamExplicitPlaylist
                ? 'application/vnd.apple.mpegurl'
                : (isUpstreamGenericBinary && !isSegmentByExtension)
                  ? 'application/octet-stream'
                  : getExtensionMimeFallback(targetPath);
            }
            responseHeaders['content-type'] = ct || getExtensionMimeFallback(targetPath);
            console.log(`[PROXY][RES][NODE] Status: ${statusCode}`);
            console.log(`  Content-Type: ${responseHeaders['content-type']}`);
            res.writeHead(outgoingStatusCode, responseHeaders);
            upstreamRes.resume();
            res.removeListener('close', onClientDisconnect);
            res.end();
            return;
          }

          upstreamRes.on('data', (chunk) => {
            if (!headersSent) {
              writeHeadersWithSniffedType(chunk);
            }
            if (!res.writableEnded && !res.destroyed) {
              const ok = res.write(chunk);
              if (!ok) upstreamRes.pause();
            }
          });

          res.on('drain', () => {
            upstreamRes.resume();
          });

          upstreamRes.on('end', () => {
            if (!headersSent) {
              responseHeaders['content-type'] = getExtensionMimeFallback(targetPath);
              if (!res.headersSent) {
                res.writeHead(outgoingStatusCode, responseHeaders);
              }
            }
            if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
          });

          upstreamRes.on('error', (error) => {
            if (!isClientDisconnected) {
              console.error('Proxy upstream response stream error:', error);
            }
            if (!res.writableEnded) {
              try { res.destroy(error); } catch { }
            }
          });
        } else {
          if (!isLicenseRequest && proxyContentType && proxyContentType.includes('text/html')) {
            if (isSegmentRequest) {
              console.log(`[PROXY][NODE] Overriding text/html to video/mp2t for segment: ${targetUrl.toString().substring(0, 120)}`);
              proxyContentType = 'video/mp2t';
            } else {
              console.warn(`[PROXY][NODE] Rejected text/html response from upstream: ${targetUrl.toString()}`);
              if (!res.headersSent) {
                res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Forbidden: Upstream returned HTML instead of media');
              }
              upstreamRes.resume();
              return;
            }
          }

          responseHeaders['content-type'] = proxyContentType;
          console.log(`[PROXY][RES][NODE] Status: ${statusCode}`);
          console.log(`  Content-Type: ${responseHeaders['content-type']}`);
          console.log(`  Content-Length: ${responseHeaders['content-length']}`);
          if (responseHeaders['content-range']) console.log(`  Content-Range: ${responseHeaders['content-range']}`);

          res.writeHead(outgoingStatusCode, responseHeaders);
          if (incomingMethod === 'HEAD') {
            upstreamRes.resume();
            res.removeListener('close', onClientDisconnect);
            res.end();
            return;
          }

          upstreamRes.on('error', (error) => {
            if (!isClientDisconnected) {
              console.error('Proxy upstream response stream error:', error);
            }
            if (!res.writableEnded) {
              try { res.destroy(error); } catch { }
            }
          });
          upstreamRes.pipe(res);
        }
      }
    );

    upstreamReq.setTimeout(upstreamTimeoutMs, () => upstreamReq.destroy(Object.assign(new Error('Proxy upstream timeout'), { code: 'ETIMEDOUT' })));
    upstreamReq.on('error', (error) => {
      if (isClientDisconnected || res.destroyed) {
        return;
      }

      const errorCode = String(error?.code || '');
      const errorMessage = String(error?.message || '');
      const isCertError = isNodeCertificateError(error);
      const isSocketReset =
        ['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(errorCode) ||
        /socket hang up|econnreset|premature close/i.test(errorMessage);
      const isTimeout =
        errorCode === 'ETIMEDOUT' ||
        errorCode === 'EAI_AGAIN' ||
        /timed out/i.test(errorMessage);
      const canRetry =
        !isCertError &&
        retryCount < MAX_RETRIES &&
        redirectCount < 6 &&
        !res.headersSent &&
        !res.writableEnded &&
        !res.destroyed &&
        ['GET', 'HEAD'].includes(incomingMethod) &&
        isResilientMediaTarget &&
        (isSocketReset || isTimeout);

      console.error('Proxy upstream error:', error);

      if (isCertError && !tlsPolicy?.isHostAllowed?.(targetUrl.toString())) {
        notifyCertRejected(targetUrl.toString(), errorCode || errorMessage);
      }

      if (canRetry) {
        const msSinceDisconnect = clientDisconnectedAt ? Date.now() - clientDisconnectedAt : 999;
        const delayMs = isSocketReset
          ? (msSinceDisconnect < 200 ? 300 : (retryCount === 0 ? 0 : 50))
          : BASE_DELAY * (retryCount + 1);
        const retryOptions = isSocketReset
          ? { ...options, agent: getProxyAgentForUrl(targetUrl) }
          : options;
        if (delayMs > 0) {
          console.warn(`Retrying upstream request (${retryCount + 1}/${MAX_RETRIES}) in ${delayMs}ms for ${targetUrl.toString()}`);
        }
        setTimeout(() => {
          if (isClientDisconnected || res.destroyed || res.writableEnded) return;
          res.removeListener('close', onClientDisconnect);
          streamFromUpstream(targetUrl, retryOptions, res, redirectCount, fileId, retryCount + 1);
        }, delayMs);
        return;
      }

      if (!res.headersSent) res.writeHead(isTimeout ? 504 : 502, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      if (!res.writableEnded) {
        res.removeListener('close', onClientDisconnect);
        res.end(isTimeout ? 'Upstream timeout' : 'Upstream error');
      }
    });
    if (options?.body && !['GET', 'HEAD'].includes(requestMethod)) {
      upstreamReq.end(options.body);
    } else {
      upstreamReq.end();
    }
  }

  const start = async () => {
    if (mediaProxyServer && mediaProxyBaseUrl) return mediaProxyBaseUrl;

    mediaProxyServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

        if (reqUrl.pathname === '/local-audio.wav') {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Range, Content-Type',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Access-Control-Max-Age': '86400',
            });
            res.end();
            return;
          }

          if (!pathAccessGuard.verifyMediaAccessToken(reqUrl.searchParams.get('token'))) {
            res.writeHead(403, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Unauthorized media token');
            return;
          }

          const file = reqUrl.searchParams.get('file') || '';
          const duration = parseFloat(reqUrl.searchParams.get('duration') || '0');
          const aindex = reqUrl.searchParams.get('aindex') || '1';

          if (!file || duration <= 0) {
            res.writeHead(400, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Missing file or duration');
            return;
          }

          if (!pathAccessGuard.isFileAuthorized(file)) {
            res.writeHead(403, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Access denied for local audio path');
            return;
          }

          const sampleRate = 48000;
          const numChannels = 2;
          const bitsPerSample = 16;
          const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
          const dataSize = Math.floor(duration * byteRate);
          const alignedDataSize = dataSize % 2 === 0 ? dataSize : dataSize + 1;
          const totalFileSize = 44 + alignedDataSize;

          let startByte = 0;
          let endByte = totalFileSize - 1;
          let isPartial = false;

          const rangeHeader = req.headers.range;
          if (rangeHeader) {
            const parts = rangeHeader.replace(/bytes=/, '').split('-');
            startByte = parseInt(parts[0], 10) || 0;
            endByte = parts[1] ? parseInt(parts[1], 10) : totalFileSize - 1;
            isPartial = true;
          }

          const chunksize = (endByte - startByte) + 1;
          const reqId = Math.random().toString(36).slice(2, 7);
          console.log(`[AUDIO-PROXY][${reqId}] Range="${rangeHeader || 'none'}" startByte=${startByte} endByte=${endByte} chunksize=${chunksize} isPartial=${isPartial}`);
          const headers = {
            'Accept-Ranges': 'bytes',
            'Content-Type': 'audio/wav',
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          };

          if (isPartial) {
            headers['Content-Range'] = `bytes ${startByte}-${endByte}/${totalFileSize}`;
            headers['Content-Length'] = chunksize;
            res.writeHead(206, headers);
          } else {
            res.writeHead(200, headers);
          }

          if (req.method === 'HEAD') {
            res.end();
            return;
          }

          const makeHeader = () => {
            const buffer = Buffer.alloc(44);
            buffer.write('RIFF', 0);
            buffer.writeUInt32LE(36 + alignedDataSize, 4);
            buffer.write('WAVE', 8);
            buffer.write('fmt ', 12);
            buffer.writeUInt32LE(16, 16);
            buffer.writeUInt16LE(1, 20);
            buffer.writeUInt16LE(numChannels, 22);
            buffer.writeUInt32LE(sampleRate, 24);
            buffer.writeUInt32LE(byteRate, 28);
            buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
            buffer.writeUInt16LE(bitsPerSample, 34);
            buffer.write('data', 36);
            buffer.writeUInt32LE(alignedDataSize, 40);
            return buffer;
          };

          if (endByte < 44) {
            const buffer = makeHeader();
            res.end(buffer.slice(startByte, endByte + 1));
            return;
          }

          if (startByte < 44) {
            const buffer = makeHeader();
            res.write(buffer.slice(startByte, 44));
          }

          let audioStartByte = Math.max(0, startByte - 44);
          audioStartByte -= (audioStartByte % 4);
          const startTimeSeconds = audioStartByte / byteRate;

          const maxAudioBytes = chunksize - (startByte < 44 ? (44 - startByte) : 0);

          const args = [
            '-ss', String(startTimeSeconds),
            '-i', file,
            '-vn',
            '-sn',
            '-dn',
            '-map', `0:${aindex}`,
            '-c:a', 'pcm_s16le',
            '-ar', String(sampleRate),
            '-ac', String(numChannels),
            '-f', 's16le',
            '-threads', '0',
            'pipe:1',
          ];

          console.log(`[AUDIO-PROXY][${reqId}] Spawning FFmpeg ss=${startTimeSeconds.toFixed(3)}s aindex=${aindex}`);
          const ffmpegPath = getFfmpegPath();
          const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

          let childStderr = '';
          if (child.stderr) {
            child.stderr.on('data', (d) => {
              childStderr += d.toString();
            });
          }

          const killChild = () => {
            if (!child || child.killed || child.exitCode !== null) return;
            try {
              child.kill('SIGKILL');
            } catch { }
          };

          let bytesWritten = 0;

          child.stdout.on('data', (chunk) => {
            if (bytesWritten === 0) {
              console.log(`[AUDIO-PROXY][${reqId}] First PCM chunk received from FFmpeg (${chunk.length} bytes)`);
            }
            if (bytesWritten >= maxAudioBytes) return;
            const remaining = maxAudioBytes - bytesWritten;
            const toWrite = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;

            const canContinue = res.write(toWrite);
            bytesWritten += toWrite.length;

            if (bytesWritten >= maxAudioBytes) {
              console.log(`[AUDIO-PROXY][${reqId}] Reached maxAudioBytes (${bytesWritten}), ending response`);
              killChild();
              res.end();
            } else if (!canContinue) {
              child.stdout.pause();
              res.once('drain', () => child.stdout.resume());
            }
          });

          child.on('close', (code) => {
            console.log(`[AUDIO-PROXY][${reqId}] FFmpeg closed (code=${code}, bytesWritten=${bytesWritten})`);
            if (code !== 0 && code !== null && childStderr) {
              console.warn(`[AUDIO-PROXY][${reqId}] FFmpeg stderr:`, childStderr.slice(-400));
            }
            if (!res.writableEnded) res.end();
          });

          req.on('close', () => {
            console.log(`[AUDIO-PROXY][${reqId}] Request closed by client (bytesWritten=${bytesWritten}/${maxAudioBytes})`);
            killChild();
          });

          return;
        }

        if (reqUrl.pathname === '/proxy-remux') {
          let remoteUrl = reqUrl.searchParams.get('url') || '';
          try { remoteUrl = new URL(remoteUrl).href; } catch { }
          const ss = reqUrl.searchParams.get('ss') || '0';
          const vindex = reqUrl.searchParams.get('vindex') || '0';
          const aindex = reqUrl.searchParams.get('aindex') || '0';
          const rawHeaders = reqUrl.searchParams.get('headers') || '';

          if (!remoteUrl) {
            res.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end('Missing url');
            return;
          }

          const ffmpegPath = getFfmpegPath();
          const args = [
            '-v', 'error',
            '-hide_banner',
            '-extension_picky', '0',
            '-allowed_segment_extensions', 'ALL',
            '-allowed_extensions', 'ALL',
          ];

          if (rawHeaders) {
            args.push('-headers', rawHeaders);
          }

          const seekSeconds = parseFloat(ss);
          if (seekSeconds > 0) {
            args.push('-ss', String(seekSeconds));
          }

          args.push(
            '-i', remoteUrl,
            '-map', `0:v:${vindex}?`,
            '-map', `0:a:${aindex}?`,
            '-c:v', 'copy',
            '-c:a', 'aac',
            '-b:a', '192k',
            '-f', 'matroska',
            '-avoid_negative_ts', 'make_zero',
            '-fflags', '+genpts+nobuffer',
            'pipe:1'
          );

          if (req.method === 'HEAD') {
            res.writeHead(200, {
              'Content-Type': 'video/x-matroska',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
            });
            res.end();
            return;
          }

          const remuxChild = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
          let headersSent = false;
          let stderrBuf = '';
          let gotData = false;
          let killed = false;

          remuxChild.stderr.on('data', (chunk) => {
            stderrBuf += chunk.toString();
            if (stderrBuf.length > 4096) stderrBuf = stderrBuf.slice(-4096);
          });

          const startupTimeout = setTimeout(() => {
            if (!gotData && !killed) {
              killed = true;
              console.error('[proxy-remux] Startup timeout (10s). stderr:', stderrBuf.substring(0, 500));
              try { remuxChild.kill('SIGKILL'); } catch { }
              if (!headersSent) {
                headersSent = true;
                res.writeHead(504, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
                res.end(`FFmpeg remux failed to start within 10s. Error: ${stderrBuf.substring(0, 300)}`);
              }
            }
          }, 10000);

          remuxChild.stdout.on('data', (chunk) => {
            gotData = true;
            if (!headersSent) {
              clearTimeout(startupTimeout);
              headersSent = true;
              res.writeHead(200, {
                'Content-Type': 'video/x-matroska',
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
              });
            }
            const canContinue = res.write(chunk);
            if (!canContinue) {
              remuxChild.stdout.pause();
              res.once('drain', () => remuxChild.stdout.resume());
            }
          });

          remuxChild.on('close', (code) => {
            clearTimeout(startupTimeout);
            if (!headersSent) {
              headersSent = true;
              console.error('[proxy-remux] ffmpeg exited with code', code, 'before output. stderr:', stderrBuf.substring(0, 500));
              res.writeHead(502, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
              res.end(`FFmpeg remux failed (code ${code}). Error: ${stderrBuf.substring(0, 300)}`);
            } else if (!res.writableEnded) {
              res.end();
            }
          });

          remuxChild.on('error', (err) => {
            clearTimeout(startupTimeout);
            console.error('[proxy-remux] spawn error:', err.message);
            if (!headersSent) {
              headersSent = true;
              res.writeHead(500, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
              res.end(`FFmpeg spawn failed: ${err.message}`);
            }
          });

          req.on('close', () => {
            if (!killed) {
              killed = true;
              clearTimeout(startupTimeout);
              try { remuxChild.kill('SIGKILL'); } catch { }
            }
          });

          return;
        }

        if (reqUrl.pathname === '/proxy-remux-subtitle') {
          let sourceUrl = String(reqUrl.searchParams.get('url') || '').trim();
          try { sourceUrl = new URL(sourceUrl).href; } catch { }
          const subIndex = parseInt(reqUrl.searchParams.get('sindex') || '0', 10);
          const headersRaw = String(reqUrl.searchParams.get('headers') || '').trim();

          if (!sourceUrl) {
            res.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end('Missing url');
            return;
          }

          const ffmpegPath = getFfmpegPath();
          const subArgs = ['-v', 'error'];

          if (headersRaw) {
            subArgs.push('-headers', headersRaw);
          }

          const ss = parseFloat(reqUrl.searchParams.get('ss') || '0');
          if (ss > 0) {
            subArgs.push('-ss', String(ss), '-copyts');
          }

          const rawFormat = String(reqUrl.searchParams.get('format') || 'srt').trim();
          let cacheTarget;
          try {
            const tempRoot = (app && typeof app.getPath === 'function')
              ? app.getPath('temp')
              : os.tmpdir();
            cacheTarget = getConfinedSubtitleCacheTarget({
              sourceUrl,
              subIndex,
              ss,
              outFormat: rawFormat,
              tempRoot,
            });
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end(err?.message || 'Invalid subtitle format');
            return;
          }

          const { subTempBase, cachedSubFile, outFormat } = cacheTarget;
          try { if (!fs.existsSync(subTempBase)) fs.mkdirSync(subTempBase, { recursive: true }); } catch { }

          if (fs.existsSync(cachedSubFile)) {
            try {
              const stat = fs.statSync(cachedSubFile);
              if (stat.size > 0) {
                console.log(`[PROXY-REMUX-SUB] Cache HIT for track ${subIndex} (${stat.size} bytes)`);
                streamFileToResponse({
                  filePath: cachedSubFile,
                  statusCode: 200,
                  headers: {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'Access-Control-Allow-Origin': '*',
                    'Cache-Control': 'no-cache',
                    'Content-Length': stat.size,
                  },
                  res,
                });
                return;
              }
            } catch { }
          }

          subArgs.push(
            '-i', sourceUrl,
            '-map', `0:${subIndex}`,
            '-f', outFormat,
            'pipe:1'
          );

          console.log(`[PROXY-REMUX-SUB] Extracting subtitle track ${subIndex} from: ${sourceUrl.substring(0, 80)}...`);

          res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-cache',
            'Transfer-Encoding': 'chunked',
          });

          const tmpSubFile = `${cachedSubFile}.tmp_${Date.now()}`;
          const subChild = spawn(ffmpegPath, subArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
          handleSubtitleRemuxProcess({
            subChild,
            req,
            res,
            tmpSubFile,
            cachedSubFile,
          });

          return;
        }

        if (reqUrl.pathname.startsWith('/ass/') || reqUrl.pathname.startsWith('/fonts/')) {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Range, Content-Type',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Access-Control-Max-Age': '86400',
            });
            res.end();
            return;
          }

          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Method not allowed');
            return;
          }

          const isAssRoute = reqUrl.pathname.startsWith('/ass/');
          const subFolder = isAssRoute ? 'ass' : 'fonts';
          const candidateDirs = [
            ...(process.resourcesPath ? [path.join(process.resourcesPath, 'public', subFolder)] : []),
            path.join(appRootDir, 'dist', subFolder),
            path.join(appRootDir, 'resources', 'public', subFolder),
          ];

          const resolvedAsset = resolveStaticBundledAsset({
            reqPathname: reqUrl.pathname,
            routePrefix: isAssRoute ? '/ass/' : '/fonts/',
            candidateDirs,
          });

          if (!resolvedAsset) {
            res.writeHead(404, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Asset not found');
            return;
          }

          const stats = fs.statSync(resolvedAsset);
          const headers = {
            'Content-Length': stats.size,
            'Content-Type': getMediaContentType(resolvedAsset),
            'Cache-Control': 'public, max-age=3600',
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          };

          if (req.method === 'HEAD') {
            res.writeHead(200, headers);
            res.end();
            return;
          }

          streamFileToResponse({
            filePath: resolvedAsset,
            statusCode: 200,
            headers,
            res,
          });
          return;
        }

        if (reqUrl.pathname === '/ass-font') {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Range, Content-Type',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Access-Control-Max-Age': '86400',
            });
            res.end();
            return;
          }

          if (!pathAccessGuard.verifyMediaAccessToken(reqUrl.searchParams.get('token'))) {
            res.writeHead(403, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Unauthorized font request');
            return;
          }

          const requestedFont = reqUrl.searchParams.get('file') || '';
          const resolvedFont = pathAccessGuard.resolveAuthorizedSystemFont(requestedFont);
          if (!resolvedFont || !fs.existsSync(resolvedFont.filePath)) {
            res.writeHead(404, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Font not found');
            return;
          }

          const stats = fs.statSync(resolvedFont.filePath);
          streamFileToResponse({
            filePath: resolvedFont.filePath,
            statusCode: 200,
            headers: {
              'Content-Length': stats.size,
              'Content-Type': getMediaContentType(resolvedFont.filePath),
              'Cache-Control': 'public, max-age=3600',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            },
            res,
          });
          return;
        }

        if (reqUrl.pathname === '/local-media') {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Range, Content-Type',
              'Cross-Origin-Resource-Policy': 'cross-origin',
              'Access-Control-Max-Age': '86400',
            });
            res.end();
            return;
          }

          if (!pathAccessGuard.verifyMediaAccessToken(reqUrl.searchParams.get('token'))) {
            res.writeHead(403, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Unauthorized media request');
            return;
          }

          const rawPath = reqUrl.searchParams.get('path');
          if (!rawPath) {
            res.writeHead(400, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Missing path');
            return;
          }

          if (!pathAccessGuard.isFileAuthorized(rawPath)) {
            res.writeHead(403, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('Access denied for local path');
            return;
          }

          const absolutePath = path.resolve(rawPath);
          if (!fs.existsSync(absolutePath)) {
            res.writeHead(404, {
              'Content-Type': 'text/plain',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end('File not found');
            return;
          }

          const stats = fs.statSync(absolutePath);
          const contentType = getMediaContentType(absolutePath);

          if (absolutePath.toLowerCase().endsWith('.m3u8') || absolutePath.toLowerCase().endsWith('.m3u')) {
            const raw = fs.readFileSync(absolutePath, 'utf8');
            const directEntry = parseSingleEntryMediaPlaylist(raw, absolutePath);
            if (directEntry?.url) {
              res.writeHead(302, {
                Location: directEntry.url,
                'Access-Control-Allow-Origin': '*',
                'Cross-Origin-Resource-Policy': 'cross-origin',
                'Cache-Control': 'no-store',
              });
              res.end();
              return;
            }

            const rewritten = rewriteM3u8ForLocalServer(raw, absolutePath);
            res.writeHead(200, {
              'Content-Type': contentType,
              'Cache-Control': 'no-store',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            });
            res.end(rewritten);
            return;
          }

          const range = req.headers.range;
          if (range) {
            const match = /bytes=(\d*)-(\d*)/.exec(range);
            const start = match && match[1] ? Number(match[1]) : 0;
            const end = match && match[2] ? Number(match[2]) : stats.size - 1;
            const safeEnd = Math.min(end, stats.size - 1);

            if (Number.isNaN(start) || Number.isNaN(safeEnd) || start > safeEnd) {
              res.writeHead(416, {
                'Content-Range': `bytes */${stats.size}`,
                'Access-Control-Allow-Origin': '*',
                'Cross-Origin-Resource-Policy': 'cross-origin',
              });
              res.end();
              return;
            }

            streamFileToResponse({
              filePath: absolutePath,
              statusCode: 206,
              headers: {
                'Content-Range': `bytes ${start}-${safeEnd}/${stats.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': safeEnd - start + 1,
                'Content-Type': contentType,
                'Access-Control-Allow-Origin': '*',
                'Cross-Origin-Resource-Policy': 'cross-origin',
              },
              readOptions: { start, end: safeEnd },
              res,
            });
            return;
          }

          streamFileToResponse({
            filePath: absolutePath,
            statusCode: 200,
            headers: {
              'Content-Length': stats.size,
              'Content-Type': contentType,
              'Accept-Ranges': 'bytes',
              'Access-Control-Allow-Origin': '*',
              'Cross-Origin-Resource-Policy': 'cross-origin',
            },
            res,
          });
          return;
        }

        if (reqUrl.pathname === '/youtube-dash.mpd') {
          const youtubeSession = getYoutubeSession();
          const qualityId = reqUrl.searchParams.get('quality') || '';
          const requestedAudioId = reqUrl.searchParams.get('audio') || '';
          if (!youtubeSession) {
            res.writeHead(404, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end('No active session');
            return;
          }

          const videoFormat = youtubeSession.qualityMap[qualityId] || youtubeSession.selected || youtubeSession.qualities[0];
          if (requestedAudioId && requestedAudioId !== 'default' && Array.isArray(youtubeSession.audioTracks)) {
            const matchedTrack = youtubeSession.audioTracks.find((t) => t.id === requestedAudioId);
            if (matchedTrack && matchedTrack.url && !matchedTrack.isMissingPot) {
              if (!youtubeSession.audioFormat || youtubeSession.audioFormat.url !== matchedTrack.url) {
                const inferredExt = matchedTrack.ext || (String(matchedTrack.acodec || '').toLowerCase().includes('opus') ? 'webm' : 'm4a');
                youtubeSession.audioFormat = {
                  ...(youtubeSession.audioFormat || {}),
                  url: matchedTrack.url,
                  format_id: matchedTrack.formatId || youtubeSession.audioFormat?.format_id || 'audio',
                  ext: inferredExt,
                  acodec: matchedTrack.acodec || (inferredExt === 'webm' ? 'opus' : 'mp4a.40.2'),
                  tbr: matchedTrack.tbr || youtubeSession.audioFormat?.tbr || 128,
                  proxyHeaders: matchedTrack.proxyHeaders || videoFormat?.proxyHeaders || null,
                  initRange: null,
                  indexRange: null,
                };
              }
            }
          }
          let audioFormat = youtubeSession.audioFormat;
          const isMuxedVideo = videoFormat && videoFormat.audioCodec && videoFormat.audioCodec !== 'none';

          if (isMuxedVideo) {
            audioFormat = null;
          }

          if (!videoFormat) {
            res.writeHead(400, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end('Video format not found');
            return;
          }

          if (!videoFormat.initRange || !videoFormat.indexRange) {
            const isWebm = videoFormat.ext === 'webm' || (videoFormat.codec || '').toLowerCase().includes('vp9') || (videoFormat.codec || '').toLowerCase().includes('av01');
            const ranges = await extractFormatRanges(videoFormat.url, isWebm, videoFormat.proxyHeaders);
            if (ranges) {
              videoFormat.initRange = ranges.initRange;
              videoFormat.indexRange = ranges.indexRange;
            }
          }

          if (audioFormat && (!audioFormat.initRange || !audioFormat.indexRange)) {
            const isAudioWebm = audioFormat.ext === 'webm' || String(audioFormat.acodec || '').toLowerCase().includes('opus');
            const ranges = await extractFormatRanges(audioFormat.url, isAudioWebm, audioFormat.proxyHeaders || videoFormat.proxyHeaders);
            if (ranges) {
              audioFormat.initRange = ranges.initRange;
              audioFormat.indexRange = ranges.indexRange;
            }
          }

          if (!videoFormat.initRange || !videoFormat.indexRange || (audioFormat && (!audioFormat.initRange || !audioFormat.indexRange))) {
            res.writeHead(500, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
            res.end('Failed to resolve init/index ranges for streaming');
            return;
          }

          const mpd = generateYoutubeDashMpd(videoFormat, audioFormat, youtubeSession.duration || 0);
          res.writeHead(200, {
            'Content-Type': 'application/dash+xml',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
          });
          res.end(mpd);
          return;
        }

        if (!reqUrl.pathname.startsWith('/proxy')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        if (req.method === 'OPTIONS') {
          const reqAllowHeaders = req.headers['access-control-request-headers'];
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
            'Access-Control-Allow-Headers': reqAllowHeaders ? String(reqAllowHeaders) : 'Range, Content-Type, Authorization, CustomData, NV-Authorizations, X-Aether-License, X-Aether-Drm-Mode',
            'Access-Control-Max-Age': '86400',
          });
          res.end();
          return;
        }

        const target = reqUrl.searchParams.get('url');
        if (!target) {
          res.writeHead(400);
          res.end('Missing url');
          return;
        }

        const targetUrl = new URL(target);
        if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
          res.writeHead(400);
          res.end('Only http/https is supported');
          return;
        }

        const isLicenseRequest =
          String(req.method || 'GET').toUpperCase() === 'POST' ||
          reqUrl.searchParams.get('license') === '1' ||
          getHeaderCaseInsensitive(req.headers, 'x-aether-license') === '1';

        const readRequestBodyBuffer = () => new Promise((resolve, reject) => {
          const methodUpper = String(req.method || 'GET').toUpperCase();
          if (methodUpper === 'GET' || methodUpper === 'HEAD' || methodUpper === 'OPTIONS') {
            resolve(null);
            return;
          }
          const chunks = [];
          let totalBytes = 0;
          const MAX_BODY_BYTES = 2 * 1024 * 1024;
          req.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_BODY_BYTES) {
              req.destroy();
              reject(new Error('License body too large'));
              return;
            }
            chunks.push(Buffer.from(chunk));
          });
          req.on('end', () => resolve(chunks.length > 0 ? Buffer.concat(chunks) : null));
          req.on('error', reject);
        });

        const requestBodyBuffer = isLicenseRequest ? await readRequestBodyBuffer() : null;

        const targetHost = targetUrl.hostname.toLowerCase();
        const isDriveTarget = isDriveMediaHost(targetHost);
        const requestId = reqUrl.searchParams.get('rid');
        const storedHeaders = getStoredProxyHeaders(requestId);
        const lowerTargetPath = targetUrl.pathname.toLowerCase();
        const isManifestTarget = !isLicenseRequest && (lowerTargetPath.endsWith('.mpd') || lowerTargetPath.endsWith('.m3u8'));
        const isDirectBinaryMediaTarget = !isLicenseRequest && (isDirectBinaryMediaPath(lowerTargetPath) || isDriveTarget || (!!req.headers.range && !isManifestTarget));
        const isDisguisedSegment = !isLicenseRequest && /\.html?(?:\?|$)/i.test(lowerTargetPath) && (
          /\/segs?\//i.test(lowerTargetPath) ||
          /htv-|hydaelyn|highwinds/i.test(targetHost) ||
          (!!requestId && !!storedHeaders)
        );
        const isGenericManifestOrMedia =
          !isLicenseRequest && (
            lowerTargetPath.endsWith('.mpd') ||
            lowerTargetPath.endsWith('.m3u8') ||
            /\.(m4s|mp4|ts|aac|webm|m4a|mkv)(?:\/)?(\?|$)/i.test(lowerTargetPath) ||
            isDisguisedSegment ||
            (!!requestId && !!storedHeaders) ||
            isDriveTarget
          );

        if (!isLicenseRequest && !isDriveTarget && !storedHeaders && !isGenericManifestOrMedia) {
          res.writeHead(302, { Location: targetUrl.toString() });
          res.end();
          return;
        }

        const rawFilteredHeaders = filterHopByHop(req.headers);
        const mergeLowercase = (dest, src) => {
          if (!src || typeof src !== 'object') return;
          for (const [k, v] of Object.entries(src)) {
            if (!k || v == null) continue;
            dest[String(k).toLowerCase()] = v;
          }
        };
        const requestHeaders = {};
        mergeLowercase(requestHeaders, rawFilteredHeaders);
        delete requestHeaders.host;

        if (isDriveTarget) {
          requestHeaders.origin = 'https://drive.google.com';
          requestHeaders.referer = 'https://drive.google.com/';
        }
        mergeLowercase(requestHeaders, storedHeaders);

        const isLocalOriginValue = (val) =>
          /^(?:null|app:\/\/|file:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$))/i.test(String(val || '').trim());
        if (isLocalOriginValue(requestHeaders.origin)) delete requestHeaders.origin;
        if (isLocalOriginValue(requestHeaders.referer)) delete requestHeaders.referer;
        for (const key of Object.keys(requestHeaders)) {
          if (key.startsWith('sec-ch-') || key.startsWith('sec-fetch-')) {
            delete requestHeaders[key];
          }
        }

        const forceElectronFetch = !!requestHeaders['x-aether-force-electron-fetch'];
        delete requestHeaders['x-aether-force-electron-fetch'];
        delete requestHeaders['x-aether-license'];
        const drmMode = reqUrl.searchParams.get('drm') || requestHeaders['x-aether-drm-mode'] || 'preserve';
        delete requestHeaders['x-aether-drm-mode'];
        const uaLower = String(requestHeaders['user-agent'] || '').toLowerCase();
        const isNativePlayerUa = /^(?:vlc|libvlc|lavf|mpv|kodi|exoplayer|dalvik|ffmpeg)\b/i.test(uaLower);
        const isIptvProfile = Boolean(requestHeaders['x-aether-iptv']) || (isNativePlayerUa && !requestHeaders.cookie && !forceElectronFetch);
        delete requestHeaders['x-aether-iptv'];

        if (req.headers.range && !isLicenseRequest) {
          requestHeaders.range = req.headers.range;
        }

        if (isGenericManifestOrMedia) {
          if (!requestHeaders['user-agent']) requestHeaders['user-agent'] = isIptvProfile ? 'VLC/3.0.21 LibVLC/3.0.21' : DESKTOP_USER_AGENT;
          if (!requestHeaders['accept-language']) requestHeaders['accept-language'] = 'en-US,en;q=0.9';
          if (!requestHeaders.accept) {
            requestHeaders.accept = isIptvProfile
              ? '*/*'
              : isDirectBinaryMediaTarget
                ? 'video/webm,video/ogg,video/mp4,application/octet-stream;q=0.9,*/*;q=0.5'
                : 'application/dash+xml,application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*;q=0.8';
          }
          requestHeaders['accept-encoding'] = 'identity';
          if (!isIptvProfile) {
            if (!requestHeaders['cache-control']) requestHeaders['cache-control'] = 'no-cache, no-store, max-age=0, no-transform';
            if (!requestHeaders.pragma) requestHeaders.pragma = 'no-cache';
          }
        } else if (isLicenseRequest) {
          if (!requestHeaders['user-agent']) requestHeaders['user-agent'] = DESKTOP_USER_AGENT;
          requestHeaders['accept-encoding'] = 'identity';
        }

        const forwardRequest = () => {
          const forwardOptions = {
            headers: requestHeaders,
            method: req.method || 'GET',
            body: requestBodyBuffer,
            _requestId: requestId || null,
            _storedHeaders: storedHeaders || null,
            _forceElectronFetch: forceElectronFetch,
            _isLicenseRequest: isLicenseRequest,
            _isIptv: isIptvProfile,
          };
          if (isLicenseRequest) {
            if (forceElectronFetch) {
              streamFromElectronFetch(targetUrl, forwardOptions, res);
            } else {
              streamFromUpstream(targetUrl, forwardOptions, res);
            }
            return;
          }
          if (isGenericManifestOrMedia || forceElectronFetch) {
            if (isDisguisedSegment || forceElectronFetch) {
              if (forceElectronFetch) console.log(`[PROXY] Routing forced request through Electron fetch: ${targetUrl.toString().substring(0, 100)}`);
              streamFromElectronFetch(targetUrl, forwardOptions, res);
            } else if (isIptvProfile || isDirectBinaryMediaTarget || (requestId && storedHeaders && !isManifestTarget)) {
              streamFromUpstream(targetUrl, forwardOptions, res);
            } else {
              streamFromElectronFetch(targetUrl, forwardOptions, res);
            }
            return;
          }
          streamFromUpstream(targetUrl, forwardOptions, res);
        };

        const incomingMethodUpper = String(req.method || 'GET').toUpperCase();
        const isSegmentOrInitAsset = /\/(?:seg(?:ment)?[-_]?\d+|init[-_]|chunk[-_]|frag[-_])|\.(?:m4s|ts|aac|jpg|png|vtt)(?:$|\?)/i.test(lowerTargetPath);
        const shouldRewriteManifest =
          !isLicenseRequest &&
          incomingMethodUpper !== 'HEAD' && (
            lowerTargetPath.endsWith('.mpd') ||
            lowerTargetPath.endsWith('.m3u8') ||
            (lowerTargetPath.includes('/manifest') && (lowerTargetPath.includes('.mpd') || lowerTargetPath.includes('.m3u8'))) ||
            (/media=hls/i.test(lowerTargetPath) && !isSegmentOrInitAsset)
          );

        if (shouldRewriteManifest) {
          const fetchManifestViaNode = async (manifestUrl, headersOverride = null) => {
            const nodeHeaders = { ...(headersOverride || requestHeaders || {}) };
            delete nodeHeaders['host'];
            delete nodeHeaders['Host'];
            delete nodeHeaders['x-aether-iptv'];
            delete nodeHeaders['x-aether-force-electron-fetch'];
            delete nodeHeaders['x-aether-license'];
            delete nodeHeaders['x-aether-drm-mode'];
            return new Promise((resolve, reject) => {
              const followRedirects = (url, depth = 0) => {
                if (depth > 6) return reject(new Error('Too many redirects'));
                const reqClient = url.protocol === 'http:' ? http : https;
                const reqObj = reqClient.request(url, { method: 'GET', headers: nodeHeaders, agent: getProxyAgentForUrl(url) }, (resp) => {
                  if (resp.headers.location && [301, 302, 303, 307, 308].includes(resp.statusCode)) {
                    resp.resume();
                    try {
                      const next = new URL(resp.headers.location, url);
                      if (isStubOrErrorUrl(next.toString()) && !isStubOrErrorUrl(url.toString())) {
                        return reject(Object.assign(new Error(`Blocked redirect to stub URL: ${next.toString()}`), { statusCode: 403, isStubRedirect: true }));
                      }
                      return followRedirects(next, depth + 1);
                    } catch { return reject(new Error('Invalid redirect')); }
                  }
                  const status = resp.statusCode || 502;
                  if (status >= 400) {
                    resp.resume();
                    return reject(Object.assign(new Error(`Upstream status ${status}`), { statusCode: status }));
                  }
                  const chunks = [];
                  resp.on('data', (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
                  resp.on('end', () => resolve({
                    body: Buffer.concat(chunks),
                    finalUrl: url,
                    statusCode: status,
                    contentType: String(resp.headers['content-type'] || ''),
                    contentRange: String(resp.headers['content-range'] || ''),
                  }));
                  resp.on('error', reject);
                });
                reqObj.setTimeout(30000, () => { reqObj.destroy(); reject(new Error('Node manifest timeout')); });
                reqObj.on('error', reject);
                reqObj.end();
              };
              followRedirects(manifestUrl);
            });
          };

          const writeRewrittenManifestResponse = (bodyOrBuffer, resolvedUrl, contentTypeHint = '', statusCode = 200, contentRangeHint = '') => {
            if (res.destroyed || res.writableEnded) return;
            const rawBuf = Buffer.isBuffer(bodyOrBuffer)
              ? bodyOrBuffer
              : Buffer.from(String(bodyOrBuffer || ''), 'utf8');
            const loweredContentType = normalizeMimeType(contentTypeHint);
            const manifestPath = String(resolvedUrl?.pathname || '').toLowerCase();
            const manifestRid = reqUrl.searchParams.get('rid') || storeProxyHeaders(requestHeaders);

            const sniffedBinary = sniffMediaType(rawBuf);
            const hasBinaryBytes = bufferHasBinaryControlBytes(rawBuf);
            const isExplicitBinary =
              isBinaryMediaMimeType(loweredContentType) ||
              Boolean(sniffedBinary) ||
              hasBinaryBytes;

            const isHlsManifest =
              !isExplicitBinary && (
                isLikelyHlsManifestBuffer(rawBuf) ||
                ((isPlaylistMimeType(loweredContentType) || manifestPath.endsWith('.m3u8')) &&
                  !isLikelyDashManifestBuffer(rawBuf) &&
                  isLikelyPlaylistTextBuffer(rawBuf, loweredContentType || manifestPath))
              );
            const isDashManifest =
              !isExplicitBinary &&
              !isHlsManifest && (
                isLikelyDashManifestBuffer(rawBuf) ||
                ((loweredContentType.includes('dash+xml') || manifestPath.endsWith('.mpd')) && !hasBinaryBytes)
              );

            if (!isHlsManifest && !isDashManifest) {
              const passthroughCt =
                sniffedBinary ||
                (isBinaryMediaMimeType(loweredContentType) ? loweredContentType : '') ||
                (isGenericBinaryMimeType(loweredContentType) && hasBinaryBytes ? 'video/mp2t' : '') ||
                loweredContentType ||
                'application/octet-stream';
              const passthroughHeaders = {
                'Content-Type': passthroughCt,
                'Content-Length': rawBuf.length,
                'Access-Control-Allow-Origin': '*',
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'no-store',
              };
              if (contentRangeHint && statusCode === 206) {
                passthroughHeaders['Content-Range'] = contentRangeHint;
              }
              res.writeHead(statusCode, passthroughHeaders);
              res.end(rawBuf);
              return;
            }

            const bodyText = rawBuf.toString('utf8');

            if (isHlsManifest) {
              const directEntry = parseSingleEntryRemotePlaylist(bodyText, resolvedUrl.toString());
              if (directEntry?.url) {
                res.writeHead(302, {
                  Location: directEntry.url,
                  'Access-Control-Allow-Origin': '*',
                  'Cache-Control': 'no-store',
                });
                res.end();
                return;
              }
            }

            const rewritten = isHlsManifest
              ? rewriteHlsManifest(bodyText, resolvedUrl.toString(), mediaProxyBaseUrl, manifestRid)
              : rewriteDashManifest(bodyText, resolvedUrl.toString(), mediaProxyBaseUrl, manifestRid, { drmMode });

            res.writeHead(200, {
              'Content-Type': isHlsManifest ? 'application/vnd.apple.mpegurl' : 'application/dash+xml',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
              'Accept-Ranges': 'bytes',
            });
            res.end(rewritten);
          };

          const serveManifestViaNodeFallback = async (manifestUrl, headersOverride = null, allowElectronEscalation = false) => {
            try {
              const nodeManifest = await fetchManifestViaNode(manifestUrl, headersOverride);
              writeRewrittenManifestResponse(
                nodeManifest.body,
                nodeManifest.finalUrl || manifestUrl,
                nodeManifest.contentType,
                nodeManifest.statusCode || 200,
                nodeManifest.contentRange || ''
              );
              return true;
            } catch (nodeFallbackErr) {
              console.error('[PROXY] Node manifest fetch+rewrite failed:', nodeFallbackErr.message);
              if (nodeFallbackErr.isStubRedirect) {
                if (!res.destroyed && !res.writableEnded) {
                  res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
                  res.end('Forbidden: Upstream redirected to anti-hotlink stub');
                }
                return false;
              }
              if (
                allowElectronEscalation &&
                [403, 410, 503].includes(nodeFallbackErr.statusCode) &&
                !tlsPolicy?.isHostAllowed?.(manifestUrl.toString()) &&
                !res.destroyed &&
                !res.writableEnded
              ) {
                console.warn(`[PROXY] Node manifest status ${nodeFallbackErr.statusCode} — escalating to Chromium fetch for rewrite: ${manifestUrl.hostname}`);
                await fetchAndRewriteManifest(manifestUrl, 0, {
                  headers: headersOverride || requestHeaders,
                  method: 'GET',
                  _isIptv: isIptvProfile,
                  _skipNodeDirect: true,
                }, 0);
                return false;
              }
              if (isNodeCertificateError(nodeFallbackErr) && !tlsPolicy?.isHostAllowed?.(manifestUrl.toString())) {
                notifyCertRejected(manifestUrl.toString(), nodeFallbackErr.code || nodeFallbackErr.message);
              }
              if (!res.destroyed && !res.writableEnded) {
                streamFromUpstream(manifestUrl, { headers: headersOverride || requestHeaders, method: 'GET', _isIptv: isIptvProfile }, res);
              }
              return false;
            }
          };

          const fetchAndRewriteManifest = async (manifestUrl, redirectCount = 0, requestOverride = null, attemptCount = 0) => {
            if (res.destroyed || res.writableEnded) return;

            if (tlsPolicy?.isHostAllowed?.(manifestUrl.toString())) {
              await serveManifestViaNodeFallback(manifestUrl, requestOverride?.headers || requestHeaders, false);
              return;
            }

            if (isIptvProfile && !forceElectronFetch && !requestOverride?._skipNodeDirect) {
              await serveManifestViaNodeFallback(manifestUrl, requestOverride?.headers || requestHeaders, true);
              return;
            }

            const abortController = new AbortController();
            const manifestTimeout = setTimeout(
              () => abortController.abort(new Error('Manifest upstream timeout')),
              45000
            );
            const manifestDisconnectState = { disconnected: false };
            const onManifestDisconnect = () => {
              manifestDisconnectState.disconnected = true;
              abortController.abort();
            };
            res.on('close', onManifestDisconnect);

            const {
              requestHeaders: manifestRequestHeaders,
              fetchReferrer: manifestFetchReferrer,
              isCrossOriginReferer: manifestCrossOriginReferer,
            } = prepareElectronFetchRequest(
              manifestUrl,
              requestOverride || { headers: requestHeaders, method: 'GET', _isIptv: isIptvProfile }
            );

            try {
              const incomingManifestCookie = getHeaderCaseInsensitive(requestOverride?.headers || requestHeaders, 'cookie') || '';
              await syncCookiesToElectronSession(
                manifestUrl.toString(),
                incomingManifestCookie
              );

              const useManifestCookies = !isIptvProfile || Boolean(incomingManifestCookie);
              const manifestFetchOpts = {
                method: 'GET',
                headers: manifestRequestHeaders,
                credentials: useManifestCookies ? 'include' : 'omit',
                useSessionCookies: useManifestCookies,
                redirect: 'follow',
                signal: abortController.signal,
                bypassCustomProtocolHandlers: true,
              };
              if (manifestFetchReferrer && !manifestCrossOriginReferer) {
                manifestFetchOpts.referrer = manifestFetchReferrer;
                manifestFetchOpts.referrerPolicy = 'no-referrer-when-downgrade';
              }
              const manifestResponse = await session.defaultSession.fetch(manifestUrl.toString(), manifestFetchOpts);
              clearTimeout(manifestTimeout);
              if (manifestDisconnectState.disconnected || res.destroyed || res.writableEnded) {
                res.removeListener('close', onManifestDisconnect);
                await manifestResponse.body?.cancel?.().catch(() => { });
                return;
              }

              const statusCode = manifestResponse.status || 500;
              const location = manifestResponse.headers.get('location');

              if (location && [301, 302, 303, 307, 308].includes(statusCode) && redirectCount < 6) {
                let nextUrl;
                res.removeListener('close', onManifestDisconnect);
                try {
                  nextUrl = new URL(location, manifestUrl);
                } catch {
                  streamFromElectronFetch(manifestUrl, { headers: requestHeaders, method: req.method || 'GET', _requestId: requestId || null, _storedHeaders: storedHeaders || null, _isIptv: isIptvProfile }, res);
                  return;
                }
                console.log(`Proxy upstream redirect (${statusCode}): ${manifestUrl.toString()} -> ${nextUrl.toString()}`);
                await manifestResponse.body?.cancel?.().catch(() => { });
                return fetchAndRewriteManifest(nextUrl, redirectCount + 1, requestOverride, 0);
              }

              let resolvedManifestUrl = manifestUrl;
              if (manifestResponse.url) {
                try {
                  resolvedManifestUrl = new URL(manifestResponse.url);
                } catch { }
              }

              if (
                resolvedManifestUrl.toString() !== manifestUrl.toString() &&
                isStubOrErrorUrl(resolvedManifestUrl.toString()) &&
                !isStubOrErrorUrl(manifestUrl.toString())
              ) {
                console.warn(`[PROXY][STUB-GUARD] Blocked Chromium manifest redirect to stub URL: ${resolvedManifestUrl.toString()}`);
                res.removeListener('close', onManifestDisconnect);
                await manifestResponse.body?.cancel?.().catch(() => { });
                if (!res.headersSent) {
                  res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
                }
                if (!res.writableEnded) {
                  res.end('Forbidden: Upstream redirected to anti-hotlink stub');
                }
                return;
              }

              const contentType = String(manifestResponse.headers.get('content-type') || '');
              const contentRange = String(manifestResponse.headers.get('content-range') || '');
              const loweredContentType = normalizeMimeType(contentType);
              const manifestPath = resolvedManifestUrl.pathname.toLowerCase();
              const isBinaryVideoContent = isBinaryMediaMimeType(loweredContentType);
              const isGenericBinaryContent = isGenericBinaryMimeType(loweredContentType);
              const looksLikeManifest =
                !isBinaryVideoContent &&
                !isGenericBinaryContent && (
                  manifestPath.endsWith('.mpd') ||
                  manifestPath.endsWith('.m3u8') ||
                  loweredContentType.includes('dash+xml') ||
                  loweredContentType.includes('mpegurl') ||
                  loweredContentType.includes('application/xml') ||
                  loweredContentType.includes('text/xml') ||
                  loweredContentType.includes('text/plain')
                );

              // Stream binary segments (e.g. video/MP2T or octet-stream disguised with .m3u8) directly
              // from this already-open response without double-fetching or UTF-8 corruption.
              if (statusCode >= 200 && statusCode < 300 && (isBinaryVideoContent || isGenericBinaryContent || !looksLikeManifest)) {
                await sendElectronFetchResponse({
                  response: manifestResponse,
                  targetUrl: resolvedManifestUrl,
                  options: {
                    headers: requestOverride?.headers || requestHeaders,
                    method: req.method || 'GET',
                    _requestId: requestId || null,
                    _storedHeaders: storedHeaders || null,
                    _isIptv: isIptvProfile,
                  },
                  res,
                  statusCode,
                  incomingMethod: incomingMethodUpper,
                  disconnectState: manifestDisconnectState,
                  onClientDisconnect: onManifestDisconnect,
                });
                return;
              }

              if (statusCode < 200 || statusCode >= 300) {
                res.removeListener('close', onManifestDisconnect);
                await manifestResponse.body?.cancel?.().catch(() => { });
                streamFromElectronFetch(resolvedManifestUrl, {
                  headers: requestOverride?.headers || requestHeaders,
                  method: req.method || 'GET',
                  _requestId: requestId || null,
                  _storedHeaders: storedHeaders || null,
                  _isIptv: isIptvProfile,
                }, res);
                return;
              }

              const rawBodyBuffer = Buffer.from(await manifestResponse.arrayBuffer());
              res.removeListener('close', onManifestDisconnect);
              writeRewrittenManifestResponse(rawBodyBuffer, resolvedManifestUrl, contentType, statusCode, contentRange);
            } catch (error) {
              clearTimeout(manifestTimeout);
              res.removeListener('close', onManifestDisconnect);
              if (manifestDisconnectState.disconnected || res.destroyed || res.writableEnded) return;

              const manifestErrorMessage = String(error?.message || '');
              const isCertError = isChromiumCertificateError(manifestErrorMessage);
              if (isCertError) {
                if (tlsPolicy?.isHostAllowed?.(manifestUrl.toString())) {
                  console.warn(`[PROXY] Chromium cert error on opted-in manifest — fetching via Node for rewrite: ${manifestUrl.hostname}`);
                  await serveManifestViaNodeFallback(manifestUrl, requestOverride?.headers || requestHeaders);
                  return;
                }
                console.warn(`[PROXY] Blocked untrusted HTTPS certificate for manifest: ${manifestUrl.hostname} (${manifestErrorMessage})`);
                notifyCertRejected(manifestUrl.toString(), manifestErrorMessage);
                if (!res.headersSent) {
                  res.writeHead(502, {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'Access-Control-Allow-Origin': '*',
                    'Cache-Control': 'no-store',
                  });
                }
                if (!res.writableEnded) {
                  res.end('Untrusted HTTPS certificate');
                }
                return;
              }

              const isChromiumValidationFailure = /ERR_BLOCKED_BY_CLIENT|ERR_FAILED|ERR_INVALID_ARGUMENT|invalid referrer|invalid referrer policy|Redirect was cancelled/i.test(manifestErrorMessage);
              const isUrlValidationError = /ERR_INVALID_ARGUMENT|Redirect was cancelled/i.test(manifestErrorMessage);
              const isTransientNetError =
                error?.name === 'AbortError' ||
                /ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_HTTP2_PROTOCOL_ERROR|ERR_NETWORK_CHANGED|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|Manifest upstream timeout/i.test(manifestErrorMessage);

              if (isUrlValidationError) {
                console.warn(`[PROXY] Chromium error on manifest (${manifestErrorMessage}) – fetching via Node for rewrite: ${manifestUrl.toString()}`);
                await serveManifestViaNodeFallback(manifestUrl, requestOverride?.headers || requestHeaders);
                return;
              }
              if (isTransientNetError && attemptCount < MAX_RETRIES) {
                const retryDelayMs = BASE_DELAY * (attemptCount + 1);
                console.warn(`[PROXY] Transient manifest fetch error (${manifestErrorMessage}) — retrying (${attemptCount + 1}/${MAX_RETRIES}) in ${retryDelayMs}ms`);
                setTimeout(() => {
                  if (!res.destroyed && !res.writableEnded) {
                    void fetchAndRewriteManifest(manifestUrl, redirectCount, requestOverride, attemptCount + 1);
                  }
                }, retryDelayMs);
                return;
              }
              if (isChromiumValidationFailure && manifestFetchReferrer) {
                console.warn(`Retrying manifest fetch without referrer for ${manifestUrl.toString()}`);
                const retryOverride = {
                  headers: { ...(requestHeaders || {}) },
                  method: 'GET',
                  _isIptv: isIptvProfile,
                };
                stripHeaderCaseInsensitive(retryOverride.headers, 'referer');
                stripHeaderCaseInsensitive(retryOverride.headers, 'origin');
                return fetchAndRewriteManifest(manifestUrl, redirectCount, retryOverride, attemptCount);
              }
              streamFromElectronFetch(manifestUrl, { headers: requestOverride?.headers || requestHeaders, method: 'GET', _isIptv: isIptvProfile }, res);
            }
          };

          fetchAndRewriteManifest(targetUrl);
          return;
        }

        forwardRequest();
      } catch (error) {
        console.error('Proxy request error:', error);
        res.writeHead(500);
        res.end('Proxy error');
      }
    });

    const port = await listenOnSafeLocalPort(mediaProxyServer, '127.0.0.1');
    mediaServerOrigin = `http://127.0.0.1:${port}`;
    mediaProxyBaseUrl = `${mediaServerOrigin}/proxy?url=`;
    if (typeof onServerStarted === 'function') {
      onServerStarted({ mediaProxyServer, mediaServerOrigin, mediaProxyBaseUrl });
    }
    console.log('Media proxy started at:', mediaProxyBaseUrl);
    return mediaProxyBaseUrl;
  };

  const stop = () => {
    if (mediaProxyServer) {
      mediaProxyServer.closeAllConnections?.();
      mediaProxyServer.close();
      mediaProxyServer = null;
      mediaServerOrigin = null;
      mediaProxyBaseUrl = null;
    }
  };

  return {
    start,
    stop,
    getServer: () => mediaProxyServer,
    getOrigin: () => mediaServerOrigin,
    getBaseUrl: () => mediaProxyBaseUrl,
  };
}

module.exports = {
  createMediaProxyServerController,
};
