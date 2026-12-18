'use strict';

/**
 * tls-policy.cjs — Strict-by-default TLS policy with host-scoped session opt-in.
 *
 * Replaces global NODE_TLS_REJECT_UNAUTHORIZED=0 and blanket Chromium certificate
 * bypasses so public HTTPS connections always validate certificates, while private
 * LAN/self-signed media sources can be explicitly opted in per host/session.
 */

const https = require('https');
const tls = require('tls');
const crypto = require('crypto');

const allowedHosts = new Map(); // hostname -> { fingerprint: string | null, addedAt: number }
const recentRejectedHosts = new Map(); // hostname -> timestamp
const CERT_REJECT_NOTIFY_DEBOUNCE_MS = 3000;

function normalizeHostname(hostOrUrl) {
  if (!hostOrUrl || typeof hostOrUrl !== 'string') return '';
  const trimmed = hostOrUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = /^[a-zA-Z]+:\/\//.test(trimmed)
      ? new URL(trimmed)
      : new URL(`https://${trimmed}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return trimmed.toLowerCase().replace(/:\d+$/, '');
  }
}

/**
 * Detect Chromium network-stack certificate validation errors (e.g. ERR_CERT_DATE_INVALID).
 * Does NOT match fatal protocol/handshake alerts (e.g. ERR_SSL_PROTOCOL_ERROR) which
 * indicate server-side TLS failure rather than an untrusted/expired certificate.
 */
function isChromiumCertificateError(errorOrMessage) {
  const msg = String(errorOrMessage?.message || errorOrMessage || '');
  return /ERR_CERT_(?:DATE_INVALID|AUTHORITY_INVALID|COMMON_NAME_INVALID|INVALID|REVOKED|SYMANTEC_LEGACY|WEAK_SIGNATURE_ALGORITHM|NAME_CONSTRAINT_VIOLATION|NON_UNIQUE_NAME|VALIDITY_TOO_LONG)/i.test(msg);
}

/**
 * Detect Node.js TLS certificate validation errors.
 */
function isNodeCertificateError(error) {
  const code = String(error?.code || '').toUpperCase();
  if ([
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ].includes(code)) {
    return true;
  }
  const msg = String(error?.message || '');
  return /certificate has expired|self[- ]signed certificate|unable to verify the first certificate|hostname\/ip does not match certificate/i.test(msg);
}

/**
 * Best-effort non-throwing probe to inspect a peer certificate's SHA-256 fingerprint
 * (matching Chromium's `sha256/<base64>` format) and issuer CN when Chromium's
 * background fetch rejects an untrusted certificate.
 */
function probeCertificateInfo(targetUrl, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl || ''));
    } catch {
      return resolve({ fingerprint: null, issuerName: '' });
    }
    if (parsed.protocol !== 'https:') {
      return resolve({ fingerprint: null, issuerName: '' });
    }

    let settled = false;
    const finish = (info) => {
      if (settled) return;
      settled = true;
      resolve(info);
    };

    try {
      const socket = tls.connect(
        {
          host: parsed.hostname,
          port: parsed.port ? Number(parsed.port) : 443,
          servername: parsed.hostname,
          rejectUnauthorized: false,
        },
        () => {
          try {
            const cert = socket.getPeerCertificate(false);
            const fp = cert?.raw
              ? `sha256/${crypto.createHash('sha256').update(cert.raw).digest('base64')}`
              : null;
            const issuerName = cert?.issuer?.CN || cert?.issuer?.O || '';
            socket.destroy();
            finish({ fingerprint: fp, issuerName: String(issuerName || '') });
          } catch {
            try { socket.destroy(); } catch { }
            finish({ fingerprint: null, issuerName: '' });
          }
        }
      );
      socket.setTimeout(timeoutMs, () => {
        try { socket.destroy(); } catch { }
        finish({ fingerprint: null, issuerName: '' });
      });
      socket.on('error', () => {
        try { socket.destroy(); } catch { }
        finish({ fingerprint: null, issuerName: '' });
      });
    } catch {
      finish({ fingerprint: null, issuerName: '' });
    }
  });
}

/**
 * Allow a specific hostname (optionally pinned to a certificate fingerprint)
 * for the current app session.
 *
 * @param {string} hostOrUrl
 * @param {string|null} [fingerprint]
 * @returns {string} normalized hostname
 */
function allowHost(hostOrUrl, fingerprint = null) {
  const host = normalizeHostname(hostOrUrl);
  if (!host) {
    throw new Error('Invalid hostname or URL for TLS opt-in');
  }
  allowedHosts.set(host, {
    fingerprint: fingerprint ? String(fingerprint) : null,
    addedAt: Date.now(),
  });
  recentRejectedHosts.delete(host);
  return host;
}

/**
 * Revoke a previously allowed hostname.
 *
 * @param {string} hostOrUrl
 * @returns {boolean}
 */
function revokeHost(hostOrUrl) {
  const host = normalizeHostname(hostOrUrl);
  if (!host) return false;
  return allowedHosts.delete(host);
}

/**
 * Check whether a URL's hostname has an explicit session opt-in.
 * If a fingerprint was pinned during opt-in and one is supplied, require a match.
 *
 * @param {string} targetUrl
 * @param {string|null} [certFingerprint]
 * @returns {boolean}
 */
function isHostAllowed(targetUrl, certFingerprint = null) {
  const host = normalizeHostname(targetUrl);
  if (!host) return false;
  const entry = allowedHosts.get(host);
  if (!entry) return false;
  if (entry.fingerprint && certFingerprint && entry.fingerprint !== certFingerprint) {
    return false;
  }
  return true;
}

function getAllowedHosts() {
  return Array.from(allowedHosts.entries()).map(([host, meta]) => ({
    host,
    fingerprint: meta.fingerprint,
    addedAt: meta.addedAt,
  }));
}

function clearAllowedHosts() {
  allowedHosts.clear();
  recentRejectedHosts.clear();
}

/**
 * Resolve strict vs opted-in HTTPS options for Node `https` requests.
 *
 * @param {string} targetUrl
 * @param {https.Agent} strictAgent
 * @param {https.Agent} [permissiveAgent]
 * @returns {{ rejectUnauthorized: boolean, agent: https.Agent }}
 */
function resolveHttpsOptionsForUrl(targetUrl, strictAgent, permissiveAgent = null) {
  const optedIn = isHostAllowed(targetUrl);
  if (optedIn && permissiveAgent) {
    return { rejectUnauthorized: false, agent: permissiveAgent };
  }
  return { rejectUnauthorized: !optedIn, agent: strictAgent };
}

/**
 * Emit `tls-certificate-rejected` to a live WebContents with per-host debouncing
 * so concurrent HLS/DASH segment errors do not flood the renderer prompt.
 */
function emitCertificateRejected({ webContents, url, error, fingerprint = null, issuerName = '', now = Date.now() }) {
  const host = normalizeHostname(url);
  if (!host) return false;
  const lastAt = recentRejectedHosts.get(host) || 0;
  if (now - lastAt < CERT_REJECT_NOTIFY_DEBOUNCE_MS) {
    return false;
  }
  try {
    if (webContents && !webContents.isDestroyed()) {
      recentRejectedHosts.set(host, now);
      webContents.send('tls-certificate-rejected', {
        url: String(url || ''),
        host,
        error: String(error || 'ERR_CERT_AUTHORITY_INVALID'),
        fingerprint: fingerprint ? String(fingerprint) : null,
        issuerName: String(issuerName || ''),
      });
      return true;
    }
  } catch { }
  return false;
}

/**
 * Handle Electron `app.on('certificate-error')` strictly by default.
 * Only permits certificates whose host/fingerprint was explicitly opted in.
 *
 * @param {object} params
 * @param {Electron.Event} params.event
 * @param {Electron.WebContents|null} params.webContents
 * @param {() => Electron.WebContents|null|undefined} [params.fallbackWebContents]
 * @param {string} params.url
 * @param {string} params.error
 * @param {Electron.Certificate} params.certificate
 * @param {(allow: boolean) => void} params.callback
 */
function handleElectronCertificateError({ event, webContents, fallbackWebContents, url, error, certificate, callback }) {
  const fingerprint = certificate?.fingerprint || null;
  if (isHostAllowed(url, fingerprint)) {
    event.preventDefault();
    callback(true);
    return;
  }

  // Strict default: reject untrusted certificates and inform renderer so user can opt in
  callback(false);
  const targetWebContents =
    webContents && !webContents.isDestroyed()
      ? webContents
      : typeof fallbackWebContents === 'function'
        ? fallbackWebContents()
        : null;
  emitCertificateRejected({
    webContents: targetWebContents,
    url,
    error,
    fingerprint,
    issuerName: certificate?.issuerName || '',
  });
}

module.exports = {
  normalizeHostname,
  isChromiumCertificateError,
  isNodeCertificateError,
  probeCertificateInfo,
  allowHost,
  revokeHost,
  isHostAllowed,
  getAllowedHosts,
  clearAllowedHosts,
  resolveHttpsOptionsForUrl,
  emitCertificateRejected,
  handleElectronCertificateError,
};
