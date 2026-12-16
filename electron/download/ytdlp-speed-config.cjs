'use strict';

/**
 * Build optimized yt-dlp network/concurrency flags for HLS, DASH, YouTube, and
 * generic stream downloads.
 *
 * @param {object} opts
 * @returns {string[]}
 */
function buildFastYtdlpDownloadFlags(opts = {}) {
  const {
    requestedThreads = 16,
    adaptiveThreads = true,
    maxRetries = 10,
    isLive = false,
    isManifest = false,
    configuredProxy = '',
  } = opts;

  const safeThreads = Math.max(1, Math.min(32, Number(requestedThreads) || 16));
  const safeRetries = Math.max(1, Math.min(50, Number(maxRetries) || 10));

  // Respect user's requestedThreads as ceiling in adaptive mode (capped at 24 to
  // avoid CDN fragment bans), or use exact safeThreads (up to 32) when non-adaptive.
  const concurrentFragments = adaptiveThreads
    ? Math.max(1, Math.min(24, safeThreads))
    : Math.max(1, Math.min(32, safeThreads));

  const flags = [
    '--no-check-certificate',
    '--socket-timeout', '30',
    '--retries', String(safeRetries),
    '--fragment-retries', String(safeRetries),
    '--concurrent-fragments', String(concurrentFragments),
    '--buffer-size', '128K',
  ];

  // Non-live, non-manifest HTTP transfers benefit strongly from chunked ranges
  // to avoid single-GET CDN / YouTube throttling.
  if (!isLive && !isManifest) {
    flags.push('--http-chunk-size', '10M');
    flags.push('--throttled-rate', '100K');
  }

  const trimmedProxy = String(configuredProxy || '').trim();
  if (trimmedProxy) {
    const normalizedProxy = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmedProxy)
      ? trimmedProxy
      : `http://${trimmedProxy}`;
    flags.push('--proxy', normalizedProxy);
  }

  return flags;
}

module.exports = {
  buildFastYtdlpDownloadFlags,
};
