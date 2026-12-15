'use strict';

const http = require('http');
const https = require('https');
const zlib = require('zlib');

const MAX_REDIRECTS = 20;
const INSTALLED_FLAG = Symbol.for('aether.safeFetchInstalled');
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Safely cancel or drain an unwanted Fetch Response body without throwing.
 *
 * @param {Response|null|undefined} response
 * @returns {Promise<void>}
 */
async function consumeOrCancelResponse(response) {
  if (!response || !response.body) return;
  try {
    await response.body.cancel();
  } catch {
    // Ignore cancellation errors if already locked/closed
  }
}

/**
 * Normalize an `AbortSignal`'s error reason into an `AbortError`-shaped error.
 *
 * @param {AbortSignal|undefined} signal
 * @returns {Error}
 */
function toAbortError(signal) {
  if (signal && signal.reason !== undefined) {
    return signal.reason instanceof Error
      ? signal.reason
      : new Error(String(signal.reason));
  }
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Convert a Fetch `Headers` / init headers value into plain lower-case headers
 * for Node `http`/`https`, while keeping exact array entries for `set-cookie` etc.
 *
 * @param {Headers} headersObj
 * @returns {Record<string, string>}
 */
function headersToNodeRecord(headersObj) {
  const out = {};
  headersObj.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * Build a Web `Headers` object cleanly from a Node `IncomingMessage`.
 * Uses `rawHeaders` when present to preserve multi-value headers like `Set-Cookie`.
 *
 * @param {import('http').IncomingMessage} res
 * @returns {Headers}
 */
function buildResponseHeaders(res) {
  const out = new Headers();
  if (Array.isArray(res.rawHeaders) && res.rawHeaders.length >= 2) {
    for (let i = 0; i < res.rawHeaders.length; i += 2) {
      const name = res.rawHeaders[i];
      const val = res.rawHeaders[i + 1];
      if (!name) continue;
      try {
        out.append(name, String(val ?? ''));
      } catch {
        // Ignore malformed header bytes from non-compliant servers
      }
    }
    return out;
  }

  for (const [k, v] of Object.entries(res.headers || {})) {
    if (v === undefined) continue;
    const values = Array.isArray(v) ? v : [v];
    for (const item of values) {
      try {
        out.append(k, String(item));
      } catch {
        // Ignore malformed header
      }
    }
  }
  return out;
}

/**
 * Materialize an arbitrary Fetch request body into a Buffer for safe redirects/writes.
 *
 * @param {*} body
 * @param {Headers} headers
 * @returns {Promise<Buffer|null>}
 */
async function materializeRequestBody(body, headers) {
  if (body === null || body === undefined) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    }
    return Buffer.from(body.toString(), 'utf8');
  }
  if (typeof body.arrayBuffer === 'function') {
    if (body.type && !headers.has('content-type')) {
      headers.set('content-type', String(body.type));
    }
    return Buffer.from(await body.arrayBuffer());
  }
  if (typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  return Buffer.from(String(body), 'utf8');
}

/**
 * Wrap a Node `IncomingMessage` (and optional zlib decoder) into a cancel-safe
 * Web `ReadableStream` without touching `node:internal/deps/undici`.
 *
 * @param {import('http').ClientRequest} req
 * @param {import('http').IncomingMessage} rawRes
 * @param {import('stream').Readable} decodedStream
 * @param {AbortSignal|undefined} signal
 * @returns {ReadableStream<Uint8Array>}
 */
function createSafeWebBodyStream(req, rawRes, decodedStream, signal) {
  let settled = false;
  let abortCleanup = () => {};

  const destroyUnderlying = () => {
    abortCleanup();
    try { decodedStream.removeAllListeners(); } catch {}
    if (decodedStream !== rawRes) {
      try { decodedStream.destroy(); } catch {}
    }
    try { rawRes.destroy(); } catch {}
    try { req.destroy(); } catch {}
  };

  decodedStream.pause();

  return new ReadableStream({
    start(controller) {
      const safeClose = () => {
        if (settled) return;
        settled = true;
        abortCleanup();
        try { controller.close(); } catch {}
      };

      const safeError = (err) => {
        if (settled) return;
        settled = true;
        destroyUnderlying();
        try { controller.error(err); } catch {}
      };

      if (signal) {
        if (signal.aborted) {
          safeError(toAbortError(signal));
          return;
        }
        const onAbort = () => safeError(toAbortError(signal));
        signal.addEventListener('abort', onAbort, { once: true });
        abortCleanup = () => {
          try { signal.removeEventListener('abort', onAbort); } catch {}
        };
      }

      decodedStream.on('data', (chunk) => {
        if (settled) return;
        try {
          controller.enqueue(chunk instanceof Uint8Array ? new Uint8Array(chunk) : Buffer.from(chunk));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            decodedStream.pause();
          }
        } catch {
          settled = true;
          destroyUnderlying();
        }
      });

      decodedStream.on('end', safeClose);
      decodedStream.on('error', safeError);
      if (decodedStream !== rawRes) {
        rawRes.on('error', safeError);
      }
      rawRes.on('aborted', () => {
        safeError(new Error('Upstream response aborted before completion'));
      });
    },

    pull() {
      if (!settled) {
        decodedStream.resume();
      }
    },

    cancel() {
      if (settled) return;
      settled = true;
      destroyUnderlying();
    },
  });
}

/**
 * Build a decompressed stream matching `Content-Encoding` if applicable.
 *
 * @param {import('http').IncomingMessage} res
 * @returns {import('stream').Readable}
 */
function unwrapContentEncoding(res) {
  const encoding = String(res.headers['content-encoding'] || '').toLowerCase().trim();
  if (!encoding || encoding === 'identity') return res;

  // Handle the primary encoding token cleanly
  const primary = encoding.split(',')[0].trim();
  if (primary === 'gzip' || primary === 'x-gzip') {
    return res.pipe(zlib.createGunzip());
  }
  if (primary === 'deflate') {
    return res.pipe(zlib.createInflate());
  }
  if (primary === 'br' && typeof zlib.createBrotliDecompress === 'function') {
    return res.pipe(zlib.createBrotliDecompress());
  }
  return res;
}

/**
 * Decode a `data:` URL locally into a standard Fetch `Response`.
 *
 * @param {string} dataUrl
 * @returns {Response}
 */
function handleDataUrl(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new TypeError(`Invalid data URL: ${dataUrl}`);
  }
  const meta = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const isBase64 = /;base64$/i.test(meta);
  const mimeType = meta.replace(/;base64$/i, '').trim() || 'text/plain;charset=US-ASCII';
  const buf = isBase64
    ? Buffer.from(payload, 'base64')
    : Buffer.from(decodeURIComponent(payload), 'utf8');
  return new Response(buf, {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': mimeType },
  });
}

/**
 * Attach Web-Fetch `url` and `redirected` properties onto a native `Response`.
 *
 * @param {Response} response
 * @param {string} finalUrl
 * @param {boolean} redirected
 * @returns {Response}
 */
function attachResponseMeta(response, finalUrl, redirected) {
  try {
    Object.defineProperty(response, 'url', { value: finalUrl, configurable: true, enumerable: true });
    Object.defineProperty(response, 'redirected', { value: Boolean(redirected), configurable: true, enumerable: true });
  } catch {
    // Non-fatal if locked
  }
  return response;
}

/**
 * Pure Node `http`/`https` Web-Fetch replacement (`llhttp`-backed) that avoids
 * `node:internal/deps/undici/undici` (`Parser.finish` `assert(!this.paused)` bug
 * in Node 24 / Electron 44 `undici@7.29.0`), while preserving custom headers
 * like `Referer`, `Cookie`, and `User-Agent`.
 *
 * @param {string|URL|Request} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
async function safeFetch(input, init = {}) {
  const isReqObj = input && typeof input === 'object' && !(input instanceof URL) && typeof input.url === 'string';
  const initialUrl = isReqObj ? input.url : (input instanceof URL ? input.toString() : String(input || ''));
  if (!initialUrl) {
    throw new TypeError('Failed to parse URL from empty fetch input');
  }

  let parsedInitial;
  try {
    parsedInitial = new URL(initialUrl);
  } catch {
    throw new TypeError(`Failed to parse URL from ${initialUrl}`);
  }

  if (parsedInitial.protocol === 'data:') {
    return attachResponseMeta(handleDataUrl(initialUrl), initialUrl, false);
  }

  const signal = init.signal !== undefined ? init.signal : (isReqObj ? input.signal : undefined);
  if (signal && signal.aborted) {
    throw toAbortError(signal);
  }

  let method = String(init.method || (isReqObj ? input.method : 'GET') || 'GET').toUpperCase();
  const redirectMode = String(init.redirect || (isReqObj ? input.redirect : 'follow') || 'follow').toLowerCase();

  const mergedHeaders = new Headers(isReqObj && input.headers ? input.headers : undefined);
  if (init.headers) {
    const extra = new Headers(init.headers);
    extra.forEach((v, k) => mergedHeaders.set(k, v));
  }

  let rawBody = init.body !== undefined
    ? init.body
    : (isReqObj && input.body !== null && input.body !== undefined ? input.body : null);

  if ((method === 'GET' || method === 'HEAD') && rawBody !== null && rawBody !== undefined) {
    throw new TypeError('Request with GET/HEAD method cannot have body.');
  }

  const bodyBuf = await materializeRequestBody(rawBody, mergedHeaders);
  if (bodyBuf && !mergedHeaders.has('content-length')) {
    mergedHeaders.set('content-length', String(bodyBuf.byteLength));
  }
  if (!mergedHeaders.has('accept-encoding')) {
    mergedHeaders.set('accept-encoding', 'gzip, deflate, br');
  }

  const dispatchHop = (currentUrlStr, currentMethod, currentHeaders, currentBody, redirectCount) => {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        return reject(toAbortError(signal));
      }

      let target;
      try {
        target = new URL(currentUrlStr);
      } catch {
        return reject(new TypeError(`Invalid URL: ${currentUrlStr}`));
      }

      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        return reject(new TypeError(`Unsupported URL protocol: ${target.protocol}`));
      }

      const client = target.protocol === 'https:' ? https : http;
      let settled = false;
      let abortListener = null;

      const cleanupPreResponse = () => {
        if (signal && abortListener) {
          try { signal.removeEventListener('abort', abortListener); } catch {}
          abortListener = null;
        }
      };

      const failPreResponse = (err) => {
        if (settled) return;
        settled = true;
        cleanupPreResponse();
        reject(err);
      };

      const req = client.request(target, {
        method: currentMethod,
        headers: headersToNodeRecord(currentHeaders),
      }, (res) => {
        if (settled) {
          res.resume();
          return;
        }
        cleanupPreResponse();

        const status = Number(res.statusCode || 200);
        const statusText = String(res.statusMessage || '');
        const resHeaders = buildResponseHeaders(res);
        const location = resHeaders.get('location');

        if (REDIRECT_STATUSES.has(status) && location) {
          // Immediately drain redirect response so socket returns/closes cleanly
          res.resume();

          if (redirectMode === 'error') {
            settled = true;
            return reject(new TypeError(`Redirected (${status}) with redirect mode "error"`));
          }

          if (redirectMode === 'follow') {
            if (redirectCount >= MAX_REDIRECTS) {
              settled = true;
              return reject(new TypeError(`Exceeded maximum redirects (${MAX_REDIRECTS})`));
            }

            let nextUrl;
            try {
              nextUrl = new URL(location, target);
            } catch {
              settled = true;
              return reject(new TypeError(`Invalid redirect Location header: ${location}`));
            }

            let nextMethod = currentMethod;
            let nextBody = currentBody;
            const nextHeaders = new Headers(currentHeaders);

            if (
              status === 303 ||
              ((status === 301 || status === 302) && currentMethod === 'POST')
            ) {
              nextMethod = 'GET';
              nextBody = null;
              nextHeaders.delete('content-length');
              nextHeaders.delete('content-type');
            }

            if (nextUrl.origin !== target.origin) {
              nextHeaders.delete('authorization');
              nextHeaders.delete('cookie');
            }

            settled = true;
            return dispatchHop(nextUrl.toString(), nextMethod, nextHeaders, nextBody, redirectCount + 1)
              .then(resolve, reject);
          }
        }

        settled = true;
        if (currentMethod === 'HEAD' || NULL_BODY_STATUSES.has(status)) {
          res.resume();
          const emptyResp = new Response(null, {
            status,
            statusText,
            headers: resHeaders,
          });
          return resolve(attachResponseMeta(emptyResp, target.toString(), redirectCount > 0));
        }

        const decodedStream = unwrapContentEncoding(res);
        const webBody = createSafeWebBodyStream(req, res, decodedStream, signal);
        const response = new Response(webBody, { status, statusText, headers: resHeaders });
        return resolve(attachResponseMeta(response, target.toString(), redirectCount > 0));
      });

      if (signal) {
        abortListener = () => {
          try { req.destroy(); } catch {}
          failPreResponse(toAbortError(signal));
        };
        signal.addEventListener('abort', abortListener, { once: true });
      }

      req.on('error', (err) => {
        failPreResponse(err);
      });

      if (currentBody && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
        req.end(currentBody);
      } else {
        req.end();
      }
    });
  };

  return dispatchHop(parsedInitial.toString(), method, mergedHeaders, bodyBuf, 0);
}

/**
 * Identify the known Node/Undici 7.x crash where `TLSSocket.onHttpSocketEnd`
 * calls `Parser.finish()` while `this.paused === true`.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isUndiciPausedAssertionError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.code !== 'ERR_ASSERTION') return false;
  const msg = String(err.message || '');
  const stack = String(err.stack || '');
  return msg.includes('!this.paused') && stack.includes('undici') && stack.includes('Parser.finish');
}

/**
 * Replace `globalThis.fetch` in the Electron main process idempotently so
 * both internal code and third-party packages (e.g. @ghostery)
 * avoid Node's `undici@7.29.0` HTTP/1 paused-parser socket crash.
 *
 * @returns {typeof safeFetch}
 */
function installGlobalSafeFetch() {
  if (!globalThis[INSTALLED_FLAG]) {
    if (typeof globalThis.fetch === 'function' && !safeFetch.rawUndiciFetch) {
      safeFetch.rawUndiciFetch = globalThis.fetch;
    }
    globalThis.fetch = safeFetch;
    globalThis[INSTALLED_FLAG] = true;
  }
  return globalThis.fetch;
}

module.exports = {
  safeFetch,
  consumeOrCancelResponse,
  isUndiciPausedAssertionError,
  installGlobalSafeFetch,
};
