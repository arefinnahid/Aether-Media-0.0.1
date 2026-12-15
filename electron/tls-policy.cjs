'use strict';

/**
 * tls-policy.cjs — Strict-by-default TLS policy with host-scoped session opt-in.
 *
 * Replaces global NODE_TLS_REJECT_UNAUTHORIZED=0 and blanket Chromium certificate
 * bypasses so public HTTPS connections always validate certificates, while private
 * LAN/self-signed media sources can be explicitly opted in per host/session.
 */

const https = require('https');

const allowedHosts = new Map(); // hostname -> { fingerprint: string | null, addedAt: number }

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
 * Handle Electron `app.on('certificate-error')` strictly by default.
 * Only permits certificates whose host/fingerprint was explicitly opted in.
 *
 * @param {object} params
 * @param {Electron.Event} params.event
 * @param {Electron.WebContents} params.webContents
 * @param {string} params.url
 * @param {string} params.error
 * @param {Electron.Certificate} params.certificate
 * @param {(allow: boolean) => void} params.callback
 */
function handleElectronCertificateError({ event, webContents, url, error, certificate, callback }) {
  const fingerprint = certificate?.fingerprint || null;
  if (isHostAllowed(url, fingerprint)) {
    event.preventDefault();
    callback(true);
    return;
  }

  // Strict default: reject untrusted certificates and inform renderer so user can opt in
  callback(false);
  try {
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('tls-certificate-rejected', {
        url,
        host: normalizeHostname(url),
        error: String(error || 'ERR_CERT_AUTHORITY_INVALID'),
        fingerprint,
        issuerName: certificate?.issuerName || '',
      });
    }
  } catch { }
}

module.exports = {
  normalizeHostname,
  allowHost,
  revokeHost,
  isHostAllowed,
  getAllowedHosts,
  clearAllowedHosts,
  resolveHttpsOptionsForUrl,
  handleElectronCertificateError,
};
