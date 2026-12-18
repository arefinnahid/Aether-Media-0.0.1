import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';

const require = createRequire(import.meta.url);
const { safeFetch, consumeOrCancelResponse } = require('./electron/safe-fetch.cjs');
const {
  stripUnsafeResponseHeaders,
  normalizeMimeType,
  isBinaryMediaMimeType,
  isGenericBinaryMimeType,
  bufferHasBinaryControlBytes,
  isLikelyHlsManifestBuffer,
  isLikelyDashManifestBuffer,
  getMediaContentType,
  rewriteM3u8ForProxy,
  rewriteDashManifest,
  sniffMediaType,
} = require('./electron/proxy/manifest-rewriter.cjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_REDIRECTS = 8;
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface ProxyHeaderSession {
  headers: Record<string, string>;
  createdAt: number;
}

const proxyHeaderSessions = new Map<string, ProxyHeaderSession>();
const MAX_PROXY_SESSIONS = 500;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function pruneExpiredSessions(): void {
  const now = Date.now();
  for (const [id, entry] of proxyHeaderSessions.entries()) {
    if (now - entry.createdAt > SESSION_TTL_MS) {
      proxyHeaderSessions.delete(id);
    }
  }
  while (proxyHeaderSessions.size > MAX_PROXY_SESSIONS) {
    const oldestKey = proxyHeaderSessions.keys().next().value;
    if (!oldestKey) break;
    proxyHeaderSessions.delete(oldestKey);
  }
}

function isPrivateOrBlockedIp(rawIp: string): boolean {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }

  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (family === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (ip.startsWith('fc') || ip.startsWith('fd')) {
      return true; // unique local fc00::/7
    }
    if (ip.startsWith('ff')) {
      return true; // multicast
    }
    return false;
  }

  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid target URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS URLs are supported');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Blocked internal hostname');
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrBlockedIp(hostname)) {
      throw new Error('Blocked private or loopback IP address');
    }
    return parsed;
  }

  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error('Unable to resolve target host');
  }
  for (const record of resolved) {
    if (isPrivateOrBlockedIp(record.address)) {
      throw new Error('Target host resolves to a private or blocked IP address');
    }
  }
  return parsed;
}

async function fetchWithSafeRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  method: string,
  signal: AbortSignal
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = (await assertSafePublicUrl(initialUrl)).toString();
  let currentMethod = method === 'HEAD' ? 'HEAD' : method;
  const currentHeaders = { ...headers };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const resp = await safeFetch(currentUrl, {
      method: currentMethod,
      headers: currentHeaders,
      redirect: 'manual',
      signal,
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      await consumeOrCancelResponse(resp);
      if (!location) {
        return { response: resp, finalUrl: currentUrl };
      }
      const nextParsed = new URL(location, currentUrl);
      const nextSafe = await assertSafePublicUrl(nextParsed.toString());
      if (nextSafe.origin !== new URL(currentUrl).origin) {
        delete currentHeaders['cookie'];
        delete currentHeaders['authorization'];
      }
      currentUrl = nextSafe.toString();
      if (resp.status === 303) currentMethod = 'GET';
      continue;
    }

    return { response: resp, finalUrl: currentUrl };
  }

  throw new Error('Too many redirects');
}

function getProxyBaseUrl(req: Request): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || req.protocol || 'http')
    .split(',')[0]
    .trim();
  const hostHeader = req.headers['x-forwarded-host'] || req.get('host') || `127.0.0.1:${PORT}`;
  const host = (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader).split(',')[0].trim();
  return `${proto}://${host}/api/proxy?url=`;
}

function sanitizeCustomHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  const allowed = new Set(['referer', 'referrer', 'origin', 'user-agent', 'cookie', 'accept', 'accept-language']);
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const lower = k.toLowerCase().trim();
    if (!allowed.has(lower) || typeof v !== 'string') continue;
    const trimmed = v.replace(/[\r\n]+/g, ' ').trim();
    if (!trimmed) continue;
    out[lower === 'referrer' ? 'referer' : lower] = trimmed;
  }
  return out;
}

async function handleProxyRequest(req: Request, res: Response): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Range, Content-Type, Accept-Ranges'
  );

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rawTarget = typeof req.query.url === 'string' ? req.query.url : '';
  if (!rawTarget) {
    res.status(400).json({ error: 'Missing url parameter' });
    return;
  }

  const rid = typeof req.query.rid === 'string' ? req.query.rid : '';
  const sessionHeaders = rid ? proxyHeaderSessions.get(rid)?.headers || {} : {};
  const upstreamHeaders: Record<string, string> = {
    'user-agent': DEFAULT_UA,
    accept: '*/*',
    ...sessionHeaders,
  };

  if (typeof req.query.referer === 'string' && req.query.referer.trim()) {
    upstreamHeaders['referer'] = req.query.referer.trim();
  }
  if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
    upstreamHeaders['range'] = req.headers.range.trim();
  }

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(new Error('Upstream timeout')), 30000);
  res.on('close', () => {
    clearTimeout(timeout);
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  try {
    const { response: upstream, finalUrl } = await fetchWithSafeRedirects(
      rawTarget,
      upstreamHeaders,
      req.method,
      abortController.signal
    );
    clearTimeout(timeout);

    const upstreamContentType = String(upstream.headers.get('content-type') || '').toLowerCase();
    const upstreamMimeBase = normalizeMimeType(upstreamContentType);
    const isExplicitBinaryUpstream =
      isBinaryMediaMimeType(upstreamContentType) ||
      (upstream.status === 206 && !upstreamContentType.includes('mpegurl') && !upstreamContentType.includes('dash+xml'));
    const pathnameLower = new URL(finalUrl).pathname.toLowerCase();
    const paramFileLower = String(req.params?.filename || '').toLowerCase();
    const looksLikeM3u8 =
      !isExplicitBinaryUpstream && (
        pathnameLower.endsWith('.m3u8') ||
        pathnameLower.endsWith('.m3u') ||
        paramFileLower.endsWith('.m3u8') ||
        upstreamContentType.includes('mpegurl') ||
        upstreamContentType.includes('m3u')
      );
    const looksLikeMpd =
      !isExplicitBinaryUpstream && (
        pathnameLower.endsWith('.mpd') ||
        paramFileLower.endsWith('.mpd') ||
        upstreamContentType.includes('dash+xml')
      );

    if (!upstream.ok && upstream.status !== 206) {
      await consumeOrCancelResponse(upstream);
      res.status(upstream.status).json({ error: `Upstream returned HTTP ${upstream.status}` });
      return;
    }

    const proxyBase = getProxyBaseUrl(req);

    if (looksLikeM3u8) {
      if (req.method === 'HEAD') {
        await consumeOrCancelResponse(upstream);
        res.status(200);
        res.setHeader(
          'Content-Type',
          isGenericBinaryMimeType(upstreamMimeBase)
            ? 'application/octet-stream'
            : 'application/vnd.apple.mpegurl; charset=utf-8'
        );
        res.end();
        return;
      }
      const rawBuf = Buffer.from(await upstream.arrayBuffer());
      const sniffed = sniffMediaType(rawBuf);
      if (!sniffed && !bufferHasBinaryControlBytes(rawBuf) && isLikelyHlsManifestBuffer(rawBuf)) {
        const rewritten = rewriteM3u8ForProxy(rawBuf.toString('utf8'), finalUrl, proxyBase, rid || null);
        res.status(200);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }
      res.status(upstream.status);
      res.setHeader(
        'Content-Type',
        sniffed ||
          (isGenericBinaryMimeType(upstreamMimeBase) && bufferHasBinaryControlBytes(rawBuf) ? 'video/mp2t' : '') ||
          upstreamMimeBase ||
          'application/octet-stream'
      );
      res.setHeader('Content-Length', String(rawBuf.length));
      res.send(rawBuf);
      return;
    }

    if (looksLikeMpd) {
      if (req.method === 'HEAD') {
        await consumeOrCancelResponse(upstream);
        res.status(200);
        res.setHeader(
          'Content-Type',
          isGenericBinaryMimeType(upstreamMimeBase)
            ? 'application/octet-stream'
            : 'application/dash+xml; charset=utf-8'
        );
        res.end();
        return;
      }
      const rawBuf = Buffer.from(await upstream.arrayBuffer());
      const sniffed = sniffMediaType(rawBuf);
      if (!sniffed && !bufferHasBinaryControlBytes(rawBuf) && isLikelyDashManifestBuffer(rawBuf)) {
        const rewritten = rewriteDashManifest(rawBuf.toString('utf8'), finalUrl, proxyBase, rid || null);
        res.status(200);
        res.setHeader('Content-Type', 'application/dash+xml; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }
      res.status(upstream.status);
      res.setHeader(
        'Content-Type',
        sniffed || upstreamMimeBase || 'application/octet-stream'
      );
      res.setHeader('Content-Length', String(rawBuf.length));
      res.send(rawBuf);
      return;
    }

    const rawHeadersObj: Record<string, string> = {};
    upstream.headers.forEach((value, key) => {
      rawHeadersObj[key] = value;
    });
    stripUnsafeResponseHeaders(rawHeadersObj);

    const forwardHeaders = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];
    for (const h of forwardHeaders) {
      const val = rawHeadersObj[h];
      if (val) res.setHeader(h, val);
    }

    const fallbackContentType = getMediaContentType(pathnameLower);
    const resolvedType =
      upstreamContentType && upstreamContentType !== 'application/octet-stream'
        ? upstreamContentType
        : fallbackContentType;

    if (!upstream.body) {
      res.status(upstream.status).end();
      return;
    }

    const reader = upstream.body.getReader();
    let headerSent = false;

    const sendHeadersWithSniff = (firstChunk?: Uint8Array) => {
      if (headerSent) return;
      headerSent = true;
      let finalCt = resolvedType;
      if (firstChunk && (!upstreamContentType || upstreamContentType === 'application/octet-stream')) {
        const sniffed = sniffMediaType(Buffer.from(firstChunk));
        if (sniffed) finalCt = sniffed;
      }
      res.status(upstream.status);
      res.setHeader('Content-Type', finalCt || 'application/octet-stream');
    };

    if (req.method === 'HEAD') {
      await consumeOrCancelResponse(upstream);
      sendHeadersWithSniff();
      res.end();
      return;
    }

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!headerSent) {
          sendHeadersWithSniff(value);
        }
        if (value && value.byteLength > 0) {
          if (!res.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => res.once('drain', resolve));
          }
        }
      }
      if (!headerSent) sendHeadersWithSniff();
      res.end();
    } catch (streamErr) {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Stream interrupted' });
      } else {
        res.end();
      }
      void streamErr;
    }
  } catch (err: any) {
    clearTimeout(timeout);
    const message = String(err?.message || 'Proxy request failed');
    const status = message.includes('Blocked') || message.includes('Invalid') || message.includes('HTTP') ? 400 : 502;
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    }
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '64kb' }));

  app.post('/api/proxy/session', (req: Request, res: Response) => {
    pruneExpiredSessions();
    const headers = sanitizeCustomHeaders(req.body?.headers);
    const rid = crypto.randomBytes(12).toString('hex');
    proxyHeaderSessions.set(rid, { headers, createdAt: Date.now() });
    res.json({ rid });
  });

  app.all('/api/proxy', (req: Request, res: Response) => {
    void handleProxyRequest(req, res);
  });

  app.all('/api/proxy/:filename', (req: Request, res: Response) => {
    void handleProxyRequest(req, res);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    const publicDir = path.join(__dirname, 'resources', 'public');
    app.use(express.static(publicDir));
    app.use(express.static(distDir));
    app.get(/.*/, (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Aether Media Server] Listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
