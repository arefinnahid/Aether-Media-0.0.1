const path = require('path');
const { isInsideDir } = require('../path-access-guard.cjs');

const stripHeaderCaseInsensitive = (headers, headerName) => {
  const target = String(headerName || '').toLowerCase();
  Object.keys(headers || {}).forEach((key) => {
    if (key.toLowerCase() === target) delete headers[key];
  });
};

const stripUnsafeResponseHeaders = (headers) => {
  stripHeaderCaseInsensitive(headers, 'Cross-Origin-Resource-Policy');
  stripHeaderCaseInsensitive(headers, 'Cross-Origin-Embedder-Policy');
  stripHeaderCaseInsensitive(headers, 'Cross-Origin-Opener-Policy');
  stripHeaderCaseInsensitive(headers, 'X-Frame-Options');
  stripHeaderCaseInsensitive(headers, 'Content-Security-Policy');
  stripHeaderCaseInsensitive(headers, 'Content-Disposition');
};

const normalizeMimeType = (contentType) =>
  String(contentType || '').toLowerCase().split(';')[0].trim();

const isPlaylistMimeType = (contentType) => {
  const mime = normalizeMimeType(contentType);
  return mime.includes('mpegurl') || mime === 'audio/x-scpls' || mime === 'application/dash+xml';
};

const isBinaryMediaMimeType = (contentType) => {
  const mime = normalizeMimeType(contentType);
  if (!mime) return false;
  if (mime.startsWith('video/')) return true;
  if (mime.startsWith('audio/') && !mime.includes('mpegurl') && !mime.includes('m3u')) return true;
  if (mime.startsWith('image/')) return true;
  return false;
};

const isGenericBinaryMimeType = (contentType) => {
  const mime = normalizeMimeType(contentType);
  return mime === 'application/octet-stream' || mime === 'binary/octet-stream';
};

const bufferHasBinaryControlBytes = (buf) => {
  if (!buf || buf.length === 0) return false;
  const len = Math.min(buf.length, 512);
  for (let i = 0; i < len; i++) {
    const b = buf[i];
    if (b === 0x00 || b < 0x09 || b === 0x0b || b === 0x0c || (b >= 0x0e && b <= 0x1f)) {
      return true;
    }
  }
  return false;
};

const isLikelyHlsManifestBuffer = (buf) => {
  if (!buf || buf.length === 0) return false;
  const head = buf.subarray(0, Math.min(buf.length, 2048));
  if (bufferHasBinaryControlBytes(head)) return false;
  const textHead = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!textHead) return false;
  if (/^#EXTM3U\b/i.test(textHead)) return true;
  if (/^#EXT-X-/im.test(textHead) || /^#EXTINF:/im.test(textHead)) return true;
  return false;
};

const isLikelyDashManifestBuffer = (buf) => {
  if (!buf || buf.length === 0) return false;
  const head = buf.subarray(0, Math.min(buf.length, 2048));
  if (bufferHasBinaryControlBytes(head)) return false;
  const textHead = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!textHead) return false;
  return /^<\?xml\b/i.test(textHead) || /^<MPD[\s>]/i.test(textHead) || /<MPD[\s>]/i.test(textHead);
};

const isLikelyPlaylistTextBuffer = (buf, contentTypeOrPath = '') => {
  if (!buf || buf.length === 0) return false;
  if (isLikelyHlsManifestBuffer(buf) || isLikelyDashManifestBuffer(buf)) return true;
  const head = buf.subarray(0, Math.min(buf.length, 2048));
  if (bufferHasBinaryControlBytes(head)) return false;
  const hint = String(contentTypeOrPath || '').toLowerCase();
  if (isBinaryMediaMimeType(hint)) return false;
  const text = head.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (!text || text.includes('\uFFFD')) return false;
  if (isPlaylistMimeType(hint) || /\.m3u8?(?:\?|$)/i.test(hint)) {
    return /^https?:\/\/[^\s]+/im.test(text);
  }
  return false;
};

const getMediaContentType = (filePath) => {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
  if (lower.endsWith('.ts')) return 'video/mp2t';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.m4s')) return 'video/mp4';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.vtt')) return 'text/vtt; charset=utf-8';
  if (lower.endsWith('.srt') || lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.wasm')) return 'application/wasm';
  if (lower.endsWith('.woff2')) return 'font/woff2';
  if (lower.endsWith('.woff')) return 'font/woff';
  if (lower.endsWith('.ttf')) return 'font/ttf';
  if (lower.endsWith('.otf')) return 'font/otf';
  if (lower.endsWith('.ttc') || lower.endsWith('.otc')) return 'font/collection';
  if (lower.endsWith('.mpd')) return 'application/dash+xml';
  return 'application/octet-stream';
};

/**
 * Build a proxy URL for rewritten manifests that preserves the remote filename and extension
 * in the pathname (e.g. /proxy/segment.m4s?url=...). This ensures Shaka Player's
 * NetworkingUtils.getExtension() correctly identifies fMP4 / m4s segments and media playlists
 * at parse time without guessing or failing with error 3018.
 */
const NON_PROXY_URI_RE = /^(?:data|skd|urn|blob|about|javascript):/i;

const decodeBasicXmlEntities = (value) =>
  String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

const buildManifestProxyUrl = (absoluteUrl, proxyBase, requestId, extraParams = null) => {
  const raw = String(absoluteUrl || '').trim();
  if (!raw || NON_PROXY_URI_RE.test(raw)) return raw;
  try {
    const candidate = new URL(raw);
    if (candidate.hostname === '127.0.0.1' && candidate.pathname.startsWith('/proxy')) {
      return candidate.toString();
    }
  } catch {
    // Continue and build a proxied URL below.
  }

  if (!proxyBase) return raw;
  const encoded = encodeURIComponent(raw);

  const ridStr = typeof requestId === 'object' && requestId !== null ? requestId.rid : requestId;
  const ridParam = ridStr ? `&rid=${encodeURIComponent(ridStr)}` : '';
  const drmModeParam =
    extraParams && extraParams.drmMode
      ? `&drm=${encodeURIComponent(String(extraParams.drmMode))}`
      : '';

  let filename = '';
  try {
    const parsed = new URL(raw);
    const pathname = parsed.pathname || '';
    const lastSlash = pathname.lastIndexOf('/');
    if (lastSlash >= 0) {
      const candidateName = pathname.slice(lastSlash + 1);
      if (/\.[a-zA-Z0-9]{1,8}$/.test(candidateName)) {
        filename = candidateName;
      }
    }
  } catch { }

  const safeFilename = filename && /^[a-zA-Z0-9._-]+$/.test(filename) ? filename : '';
  const proxyOrigin = String(proxyBase).replace(/\/proxy(?:\?url=)?$/, '');
  const pathPrefix = safeFilename ? `/proxy/${safeFilename}` : '/proxy';

  return `${proxyOrigin}${pathPrefix}?url=${encoded}${ridParam}${drmModeParam}`;
};

/**
 * Rewrite an HLS manifest fetched from a remote server so that all relative URLs
 * become absolute proxy URLs, while preserving non-HTTP key signaling URIs (data:, skd:, urn:).
 */
const rewriteM3u8ForProxy = (playlistText, remoteBaseUrl, proxyBaseOrRequestId, maybeRequestId) => {
  let baseUrl;
  try {
    baseUrl = new URL(remoteBaseUrl);
  } catch {
    return playlistText;
  }

  let proxyBase = 'http://127.0.0.1:18652/proxy?url=';
  let requestId = null;

  if (typeof proxyBaseOrRequestId === 'string' && proxyBaseOrRequestId.startsWith('http')) {
    proxyBase = proxyBaseOrRequestId;
    requestId = maybeRequestId || null;
  } else {
    requestId = proxyBaseOrRequestId || null;
  }

  const toAbsoluteUrl = (relativeOrAbsolute) => {
    const raw = String(relativeOrAbsolute || '').trim();
    if (!raw || NON_PROXY_URI_RE.test(raw)) return raw;
    try {
      return new URL(raw, baseUrl).href;
    } catch {
      return raw;
    }
  };

  const toProxyUrl = (relativeOrAbsolute) => {
    const raw = String(relativeOrAbsolute || '').trim();
    if (!raw || NON_PROXY_URI_RE.test(raw)) return raw;
    const absolute = toAbsoluteUrl(raw);
    return buildManifestProxyUrl(absolute, proxyBase, requestId);
  };

  // Phase A: Split glued lines (#EXT-X-STREAM-INF:...https://cdn/v.m3u8)
  const splitGluedLines = (text) => {
    return text.replace(
      /^(#EXT-X-(?:STREAM-INF|I-FRAME-STREAM-INF):[^\n]*?)(https?:\/\/\S+)/gmi,
      '$1\n$2'
    );
  };

  // Phase B: Inject CODECS= when missing so Shaka knows MSE compatibility
  const injectCodecsIfMissing = (line, nextLine = '') => {
    if (!/^#EXT-X-STREAM-INF:/i.test(line)) return line;
    if (/CODECS\s*=/i.test(line)) return line;

    if (/av1/i.test(nextLine) || /av1/i.test(line)) {
      return line.replace(/^(#EXT-X-STREAM-INF:)/i, '$1CODECS="av01.0.01M.08,mp4a.40.2",');
    }

    const attrs = line.substring(line.indexOf(':') + 1);
    const hasVideo = /RESOLUTION\s*=/i.test(attrs);
    const hasAudio = /AUDIO\s*=/i.test(attrs);

    if (hasVideo) {
      return line.replace(
        /^(#EXT-X-STREAM-INF:)/i,
        '$1CODECS="avc1.4d401f,mp4a.40.2",'
      );
    }

    if (hasAudio) {
      return line.replace(
        /^(#EXT-X-STREAM-INF:)/i,
        '$1CODECS="mp4a.40.2",'
      );
    }

    return line;
  };

  // Phase C: Line-by-line rewriting
  const rewriteLines = (text) => {
    const rawLines = text.split(/\r?\n/);
    return rawLines
      .map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) return line;

        const nextLine = (rawLines[idx + 1] || '').trim();
        const processedLine = injectCodecsIfMissing(trimmed, nextLine);

        if (processedLine.startsWith('#') && /URI=(["'])([^"']+)\1/i.test(processedLine)) {
          return processedLine.replace(/URI=(["'])([^"']+)\1/gi, (_match, q, uri) => {
            return `URI=${q}${toProxyUrl(uri)}${q}`;
          });
        }

        if (processedLine.startsWith('#')) return processedLine;

        return toProxyUrl(trimmed);
      })
      .join('\n');
  };

  const sanitized = splitGluedLines(String(playlistText || ''));
  return rewriteLines(sanitized);
};

const rewriteHlsManifest = (manifestText, baseUrl, proxyBase, requestId) => {
  return rewriteM3u8ForProxy(manifestText, baseUrl, proxyBase, requestId);
};

function hoistContentProtectionInAdaptationSet(adaptationSetXml) {
  const cpRegex = /<ContentProtection(?:(?!\/>)[^>])*>[\s\S]*?<\/ContentProtection>|<ContentProtection[^>]*\/>/gi;
  const openTagMatch = adaptationSetXml.match(/^<AdaptationSet\b[^>]*>/i);
  if (!openTagMatch) return adaptationSetXml;

  const firstRepIdx = adaptationSetXml.search(/<Representation\b/i);
  if (firstRepIdx === -1) return adaptationSetXml;

  const headerPart = adaptationSetXml.slice(openTagMatch[0].length, firstRepIdx);
  if (/<ContentProtection\b/i.test(headerPart)) {
    return adaptationSetXml;
  }

  const firstRepEndIdx = adaptationSetXml.indexOf('</Representation>', firstRepIdx);
  if (firstRepEndIdx === -1) return adaptationSetXml;

  const firstRepBlock = adaptationSetXml.slice(firstRepIdx, firstRepEndIdx + '</Representation>'.length);
  const cpElements = firstRepBlock.match(cpRegex);
  if (!cpElements || cpElements.length === 0) {
    return adaptationSetXml;
  }

  const hoistedCP = '\n        ' + cpElements.join('\n        ');
  const updatedTail = adaptationSetXml
    .slice(firstRepIdx)
    .replace(/(<Representation\b[^>]*>)([\s\S]*?)(<\/Representation>)/gi, (_m, repOpen, repBody, repClose) => {
      const stripped = repBody.replace(cpRegex, '');
      return repOpen + stripped + repClose;
    });

  return openTagMatch[0] + hoistedCP + headerPart + updatedTail;
}

function rewriteDashManifest(manifestText, baseUrl, proxyBase, requestId, options = {}) {
  const text = String(manifestText || '');
  if (!text) return text;
  const drmMode = String(options?.drmMode || 'preserve').toLowerCase();

  const toAbsoluteUrl = (value) => {
    const raw = decodeBasicXmlEntities(value).trim();
    if (!raw || NON_PROXY_URI_RE.test(raw)) return raw;
    try {
      return new URL(raw, baseUrl).href;
    } catch {
      return raw;
    }
  };

  const toProxyUrl = (value) => {
    const decoded = decodeBasicXmlEntities(value).trim();
    if (!decoded || NON_PROXY_URI_RE.test(decoded)) {
      return decoded.replace(/&/g, '&amp;');
    }
    const absolute = toAbsoluteUrl(decoded);
    const proxyUrl = buildManifestProxyUrl(absolute, proxyBase, requestId, drmMode !== 'preserve' ? { drmMode } : null);
    return proxyUrl.replace(/&/g, '&amp;');
  };

  const toDashTemplateProxyUrl = (value) => {
    const raw = decodeBasicXmlEntities(value).trim();
    if (!raw || NON_PROXY_URI_RE.test(raw)) {
      return raw.replace(/&/g, '&amp;');
    }

    const templateTokens = [];
    const placeholderSafeValue = raw.replace(/\$[^$]+\$/g, (token) => {
      const marker = `__aether_DASH_TOKEN_${templateTokens.length}__`;
      templateTokens.push({ marker, token });
      return marker;
    });

    let proxied = toProxyUrl(placeholderSafeValue);
    for (const entry of templateTokens) {
      proxied = proxied.split(entry.marker).join(entry.token);
    }

    return proxied;
  };

  let rewritten = text;

  // Step 0: Hoist per-Representation ContentProtection to each AdaptationSet independently
  rewritten = rewritten.replace(
    /<AdaptationSet\b[^>]*>[\s\S]*?<\/AdaptationSet>/gi,
    (asBlock) => hoistContentProtectionInAdaptationSet(asBlock)
  );

  const hasCenc = /<ContentProtection[^>]*mp4protection/i.test(rewritten);
  const hasNonClearKeyDrm = /<ContentProtection[^>]*schemeIdUri\s*=\s*["']urn:uuid:(?!e2719d58|1077efec)[^"']+["']/i.test(rewritten);
  const hasClearKeyDrm = /<ContentProtection[^>]*(?:e2719d58|1077efec)/i.test(rewritten);
  const hasAnyDrmSystem = /<ContentProtection[^>]*schemeIdUri\s*=\s*["']urn:uuid:/i.test(rewritten);

  // Only strip Widevine/PlayReady ContentProtection when ClearKey mode is explicitly active;
  // otherwise preserve Widevine/PlayReady signaling for EME license acquisition!
  if (drmMode === 'clearkey' && hasNonClearKeyDrm) {
    rewritten = rewritten.replace(
      /<ContentProtection(?:(?!\/>)[^>])*schemeIdUri\s*=\s*["']urn:uuid:(?!e2719d58|1077efec)[^"']+["'](?:(?!\/>)[^>])*>[\s\S]*?<\/ContentProtection>|<ContentProtection[^>]*schemeIdUri\s*=\s*["']urn:uuid:(?!e2719d58|1077efec)[^"']+["'][^>]*\/>/gi,
      ''
    );
    if (!/<ContentProtection[^>]*(?:e2719d58|1077efec)/i.test(rewritten)) {
      if (hasCenc) {
        rewritten = rewritten.replace(
          /(<ContentProtection[^>]*mp4protection[^>]*(?:\/>|>[\s\S]*?<\/ContentProtection>))/gi,
          '$1\n            <ContentProtection schemeIdUri="urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b"/>'
        );
      } else {
        rewritten = rewritten.replace(
          /(<AdaptationSet\b[^>]*>)/gi,
          '$1\n      <ContentProtection schemeIdUri="urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b"/>'
        );
      }
    }
    console.log('[DASH-REWRITE] Replaced non-ClearKey DRM ContentProtection with ClearKey (drmMode=clearkey)');
  } else if (hasCenc && !hasAnyDrmSystem && !hasClearKeyDrm) {
    rewritten = rewritten.replace(
      /(<ContentProtection[^>]*mp4protection[^>]*(?:\/>|>[\s\S]*?<\/ContentProtection>))/gi,
      '$1\n            <ContentProtection schemeIdUri="urn:uuid:1077efec-c0b2-4d02-ace3-3c1e52e2fb4b"/>'
    );
    console.log('[DASH-REWRITE] Injected ClearKey DRM for CENC-only manifest (no DRM system specified)');
  }

  rewritten = rewritten.replace(/<BaseURL([^>]*)>([^<]*)<\/BaseURL>/gi, (_match, attrs, inner) => {
    const resolved = toDashTemplateProxyUrl(inner);
    return `<BaseURL${attrs || ''}>${resolved}</BaseURL>`;
  });

  const urlAttributes = ['initialization', 'media', 'sourceURL', 'href', 'contentURL'];
  for (const attr of urlAttributes) {
    const attrPattern = new RegExp(`(${attr}\\s*=\\s*["'])([^"']+)(["'])`, 'gi');
    rewritten = rewritten.replace(attrPattern, (_match, prefix, url, suffix) => {
      return `${prefix}${toDashTemplateProxyUrl(url)}${suffix}`;
    });
  }

  if (!/<BaseURL[^>]*>[^<]*<\/BaseURL>/i.test(rewritten)) {
    const manifestBaseUrl = (() => {
      try {
        return new URL('./', baseUrl).href;
      } catch {
        return baseUrl;
      }
    })();
    rewritten = rewritten.replace(
      /(<MPD\b[^>]*>)/i,
      `$1<BaseURL>${toDashTemplateProxyUrl(manifestBaseUrl)}</BaseURL>`
    );
  }

  return rewritten;
}

/**
 * Sniff the first bytes of a media segment to determine its container format.
 */
function sniffMediaType(buf) {
  if (!buf || buf.length < 4) return null;
  if (isLikelyHlsManifestBuffer(buf) || isLikelyDashManifestBuffer(buf)) return null;

  // MPEG-TS detection
  for (let i = 0; i < Math.min(10, buf.length); i++) {
    if (buf[i] === 0x47) {
      if (buf.length > i + 188) {
        if (buf[i + 188] === 0x47) return 'video/mp2t';
        continue;
      }
      return 'video/mp2t';
    }
  }

  // fMP4 / ISO BMFF detection
  if (buf.length >= 8) {
    const boxType = buf.slice(4, 8).toString('ascii');
    if (['ftyp', 'styp', 'moof', 'moov', 'free', 'skip', 'mdat', 'sidx', 'emsg'].includes(boxType)) {
      return 'video/mp4';
    }
  }

  // AAC ADTS detection
  if (buf.length >= 2 && buf[0] === 0xFF && (buf[1] & 0xF0) === 0xF0) {
    return 'audio/aac';
  }

  // WEBVTT detection
  if (buf.length >= 6) {
    const header = buf.slice(0, 6).toString('ascii');
    if (header === 'WEBVTT') {
      return 'text/vtt';
    }
  }

  return null;
}

const getExtensionMimeFallback = (targetPath) => {
  const p = String(targetPath || '').toLowerCase();
  if (/\.(m4s|mp4|m4v|m4f|cmfv)(?:\?|$)/.test(p)) return 'video/mp4';
  if (/\.(m4a|cmfa)(?:\?|$)/.test(p)) return 'audio/mp4';
  if (/\.aac(?:\?|$)/.test(p)) return 'audio/aac';
  if (/\.vtt(?:\?|$)/.test(p)) return 'text/vtt';
  if (/\.ts(?:\?|$)/.test(p)) return 'video/mp2t';
  return 'video/mp4';
};

/**
 * Build local-media URL resolution and M3U playlist helpers bound to the active
 * local proxy server origin and file access guard.
 */
function createLocalPlaylistHelpers({ getMediaServerOrigin, pathAccessGuard }) {
  const toLocalMediaUrl = (absolutePath) => {
    const origin = getMediaServerOrigin();
    if (!origin || !absolutePath) return '';
    const token = pathAccessGuard.getMediaAccessToken();
    return `${origin}/local-media?path=${encodeURIComponent(absolutePath)}&token=${encodeURIComponent(token)}`;
  };

  const rewriteM3u8ForLocalServer = (playlistText, absolutePath) => {
    const baseDir = path.dirname(absolutePath);

    const authorizeAndToLocalUrl = (relativeOrLocal) => {
      const resolved = path.resolve(baseDir, relativeOrLocal);
      if (!isInsideDir(baseDir, resolved)) return null;
      const authorized = pathAccessGuard.authorizeFile(resolved);
      if (!authorized) return null;
      return toLocalMediaUrl(authorized) || null;
    };

    const rewriteUri = (uri) => {
      try {
        const candidate = new URL(uri);
        if (candidate.protocol === 'http:' || candidate.protocol === 'https:') return uri;
      } catch {
        // Relative path — resolve against manifest directory
      }
      return authorizeAndToLocalUrl(uri) || uri;
    };

    return String(playlistText || '')
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;

        if (trimmed.startsWith('#') && /URI="([^"]+)"/.test(trimmed)) {
          return trimmed.replace(/URI="([^"]+)"/g, (_match, uri) => `URI="${rewriteUri(uri)}"`);
        }

        if (trimmed.startsWith('#')) return line;

        try {
          const candidate = new URL(trimmed);
          if (candidate.protocol === 'http:' || candidate.protocol === 'https:') return trimmed;
        } catch {
          // Resolve as relative local file
        }
        return authorizeAndToLocalUrl(trimmed) || line;
      })
      .join('\n');
  };

  const parseSingleEntryMediaPlaylist = (playlistText, absolutePath = '') => {
    const lines = String(playlistText || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) return null;
    if (!/^#EXTM3U/i.test(lines[0])) return null;

    const mediaLines = lines.filter((line) => !line.startsWith('#'));
    if (mediaLines.length !== 1) return null;

    const candidate = mediaLines[0];
    const lowerCandidate = candidate.toLowerCase();
    const looksLikeDirectMedia = /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m4a|aac|mp3|flac)(?:$|\?|#)/i.test(candidate);
    const looksLikeRemoteUrl = /^https?:\/\//i.test(candidate);
    const looksLikeLocalPath = /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('/') || candidate.startsWith('./') || candidate.startsWith('../');
    const looksLikeNestedPlaylist = /\.(m3u8|m3u|mpd)(?:$|\?|#)/i.test(lowerCandidate);

    if (looksLikeNestedPlaylist) return null;
    if (!looksLikeDirectMedia && !looksLikeRemoteUrl && !looksLikeLocalPath) return null;

    try {
      if (looksLikeRemoteUrl) {
        const parsed = new URL(candidate);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return {
            url: parsed.toString(),
            title: path.basename(decodeURIComponent(parsed.pathname || '')) || 'Online Video',
            kind: 'remote-direct-media'
          };
        }
      }
    } catch {
      // Fall through to local path handling
    }

    if (!absolutePath) return null;

    const resolvedPath = path.resolve(path.dirname(absolutePath), candidate);
    return {
      url: toLocalMediaUrl(resolvedPath) || '',
      title: path.basename(resolvedPath) || 'Local Video',
      kind: 'local-direct-media',
      filePath: resolvedPath
    };
  };

  const parseSingleEntryRemotePlaylist = (playlistText, playlistUrl = '') => {
    const directEntry = parseSingleEntryMediaPlaylist(String(playlistText || ''), '');
    if (!directEntry) return null;

    const candidate = String(directEntry.url || '').trim();
    if (!candidate) return null;

    try {
      const resolved = /^https?:\/\//i.test(candidate)
        ? new URL(candidate)
        : new URL(candidate, String(playlistUrl || '').trim());

      return {
        url: resolved.toString(),
        title: path.basename(decodeURIComponent(resolved.pathname || '')) || 'Online Video',
        kind: 'remote-direct-media'
      };
    } catch {
      return null;
    }
  };

  return {
    toLocalMediaUrl,
    rewriteM3u8ForLocalServer,
    parseSingleEntryMediaPlaylist,
    parseSingleEntryRemotePlaylist,
  };
}

module.exports = {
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
  buildManifestProxyUrl,
  rewriteM3u8ForProxy,
  rewriteHlsManifest,
  rewriteDashManifest,
  sniffMediaType,
  getExtensionMimeFallback,
  createLocalPlaylistHelpers,
};
