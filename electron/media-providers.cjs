// ═══════════════════════════════════════════════════════════════════════════════
// media-providers.cjs — yt-dlp extractor profile configuration
// ═══════════════════════════════════════════════════════════════════════════════

const fs = require('fs');

/**
 * Classify yt-dlp stderr/message output so retries are targeted and never
 * hammer IP rate limits or missing browser cookie databases.
 */
function classifyYtdlpError(rawText) {
  const text = String(rawText || '').toLowerCase();
  const isRateLimit = text.includes('http error 429') || text.includes('too many requests') || text.includes('429:');
  const isBotCheck = text.includes('confirm you') && text.includes('not a bot');
  const isWebpageFail = text.includes('unable to download webpage') || text.includes('page needs to be reloaded') || text.includes('failed to extract any player response');
  const isFormatError = text.includes('requested format is not available') || text.includes('no video formats could be found');
  const isAuthRequired =
    !isBotCheck &&
    (text.includes('private video') ||
      text.includes('members-only') ||
      text.includes('join this channel') ||
      text.includes('confirm your age') ||
      text.includes('login required') ||
      text.includes('authentication required'));
  const isFatalUnavailable =
    text.includes('video unavailable') ||
    text.includes('has been removed') ||
    text.includes('account associated with this video has been terminated') ||
    text.includes('copyright') ||
    text.includes('unsupported url') ||
    text.includes('is not a valid url') ||
    text.includes('incomplete youtube id') ||
    text.includes('premieres in');

  return {
    isRateLimit,
    isBotCheck,
    isWebpageFail,
    isFormatError,
    isAuthRequired,
    isFatalUnavailable,
  };
}

/**
 * Creates cookie-free yt-dlp extractor profiles for YouTube, Drive, and generic sites.
 * Avoids unconditional `--cookies-from-browser` scanning (which breaks on Windows
 * Chromium/Edge DPAPI encryption and amplifies HTTP 429 throttling).
 */
function createSitePolicyHelpers({ DESKTOP_USER_AGENT, PRIMARY_FORMAT, jsRuntime = null, cookiesFilePath = null }) {

  const getExtractorProfiles = (url) => {
    const lowerUrl = String(url || '').toLowerCase();

    const isDrive =
      lowerUrl.includes('drive.google.com') ||
      lowerUrl.includes('drive.usercontent.google.com') ||
      lowerUrl.includes('.c.drive.google.com');
    const isYoutube =
      !isDrive &&
      (lowerUrl.includes('youtube.com') ||
        lowerUrl.includes('youtu.be') ||
        lowerUrl.includes('youtube-nocookie.com') ||
        lowerUrl.includes('music.youtube.com'));

    let defaultReferer = '';
    try {
      const parsed = new URL(url);
      defaultReferer = `${parsed.protocol}//${parsed.hostname}/`;
    } catch {}

    const runtimeSpec = typeof jsRuntime === 'function' ? jsRuntime() : (jsRuntime || `node:${process.execPath}`);

    const baseOptions = {
      dumpSingleJson: true,
      ignoreConfig: true,
      noCheckCertificates: true,
      jsRuntimes: runtimeSpec,
      referer: defaultReferer,
      socketTimeout: 20,
      ...(isYoutube ? {
        noPlaylist: true
      } : {})
    };

    const profiles = [
      {
        name: isYoutube ? 'youtube-default' : isDrive ? 'drive-default' : 'generic-default',
        options: { ...baseOptions },
      }
    ];

    if (isYoutube) {
      // Cookie-free alternative YouTube clients only used if default hits webpage 429 / bot-check / player error
      profiles.push({
        name: 'youtube-web-embedded',
        retryWhen: (errClass) => !errClass.isFatalUnavailable && (errClass.isBotCheck || errClass.isWebpageFail || errClass.isRateLimit || errClass.isFormatError),
        options: {
          ...baseOptions,
          extractorArgs: 'youtube:player_client=web_embedded,tv',
        },
      });
      profiles.push({
        name: 'youtube-android-vr',
        retryWhen: (errClass) => !errClass.isFatalUnavailable && (errClass.isBotCheck || errClass.isWebpageFail),
        options: {
          ...baseOptions,
          extractorArgs: 'youtube:player_client=android_vr,mweb',
        },
      });
    } else if (!isDrive) {
      profiles.push({
        name: 'fallback-best',
        retryWhen: (errClass) => !errClass.isFatalUnavailable && errClass.isFormatError,
        options: { ...baseOptions, format: 'best' },
      });
    }

    // Optional explicit user-provided Netscape cookies.txt (never scans/copies browser DBs)
    const userCookies = typeof cookiesFilePath === 'function' ? cookiesFilePath() : cookiesFilePath;
    if (userCookies && fs.existsSync(userCookies)) {
      profiles.push({
        name: 'user-cookies-file',
        retryWhen: (errClass) => !errClass.isFatalUnavailable && (errClass.isAuthRequired || errClass.isBotCheck),
        options: {
          ...baseOptions,
          cookies: userCookies,
          ...(PRIMARY_FORMAT ? {} : {}),
        },
      });
    }

    return profiles;
  };

  return { getExtractorProfiles, classifyYtdlpError };
}

// ── Exports ──────────────────────────────────────────────────────────────────

module.exports = { createSitePolicyHelpers, classifyYtdlpError };
