// ═══════════════════════════════════════════════════════════════════════════════
// media-providers.cjs — yt-dlp extractor profile configuration
// ═══════════════════════════════════════════════════════════════════════════════

const fs = require('fs');

/**
 * Extract a clean, human-readable yt-dlp error message from stderr/message output.
 */
function extractCleanYtdlpErrorMessage(
  rawText,
  fallbackMessage = 'Unable to load this URL. The stream may be unavailable, rate-limited, or unsupported.'
) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errorLine = lines.find((line) => /^error:/i.test(line));
  if (!errorLine) {
    return fallbackMessage;
  }
  let cleaned = errorLine.replace(/^error:\s*/i, '').trim();
  // Clean up common yt-dlp extractor prefixes like "[Instagram] DgvcYcSuJEn: " or "[facebook] id: "
  cleaned = cleaned.replace(/^\[[^\]]+\]\s*(?:[^\s:]+:\s*)?/, '').trim();
  // Remove yt-dlp CLI cookie instructions appended after the actual site error message
  const withoutCliHint = cleaned.replace(/\s*\.?\s*Use --cookies(?:-from-browser)?[\s\S]*$/i, (m) =>
    m.trimStart().startsWith('.') ? '.' : ''
  ).trim();
  return withoutCliHint || cleaned || fallbackMessage;
}

/**
 * Classify yt-dlp stderr/message output so retries are targeted and never
 * hammer IP rate limits or missing browser cookie databases.
 */
function classifyYtdlpError(rawText) {
  const text = String(rawText || '').toLowerCase();
  const isRateLimit = text.includes('http error 429') || text.includes('too many requests') || text.includes('429:');
  const hasRateLimitHint =
    isRateLimit ||
    text.includes('rate-limit') ||
    text.includes('rate limit') ||
    text.includes('too many requests');
  const isBotCheck = text.includes('confirm you') && text.includes('not a bot');
  const isWebpageFail =
    text.includes('unable to download webpage') ||
    text.includes('page needs to be reloaded') ||
    text.includes('failed to extract any player response');
  const isFormatError =
    text.includes('requested format is not available') ||
    text.includes('no video formats could be found');

  const isGeoRestricted =
    text.includes('not available in your country') ||
    text.includes('geo-restricted') ||
    text.includes('geoblocked');

  const isAudienceOrAuthRestricted =
    !isBotCheck &&
    !hasRateLimitHint &&
    (text.includes("this content isn't available to everyone") ||
      text.includes("it can't be seen by certain audiences") ||
      text.includes('age-restricted') ||
      text.includes('age restricted') ||
      text.includes('confirm your age') ||
      text.includes('sign in to confirm your age') ||
      text.includes('inappropriate for some users') ||
      text.includes('may be inappropriate for some') ||
      text.includes('you must be 18') ||
      text.includes('private video') ||
      text.includes('this video is private') ||
      text.includes('this account is private') ||
      text.includes('this post is private') ||
      text.includes('this reel is private') ||
      text.includes('this video may be private') ||
      text.includes('this reel may be private') ||
      text.includes('this group is private') ||
      text.includes('private group') ||
      text.includes('restricted profile') ||
      text.includes('visible to an audience you') ||
      text.includes('only be visible to') ||
      text.includes('members-only') ||
      text.includes('members only') ||
      text.includes('join this channel') ||
      text.includes('subscribers-only') ||
      text.includes('subscriber-only') ||
      text.includes('followers-only') ||
      text.includes('friends-only') ||
      text.includes('friends only') ||
      text.includes('only available for registered users') ||
      text.includes('only available to logged-in users') ||
      text.includes('only available for logged-in users') ||
      text.includes('you must log in to continue') ||
      text.includes('you must be logged in') ||
      text.includes('must be logged in to view') ||
      text.includes('log in to view') ||
      text.includes('password protected') ||
      text.includes('requires authentication') ||
      text.includes('authentication required') ||
      text.includes('login required'));

  const isRestricted = isAudienceOrAuthRestricted || isGeoRestricted;
  const isAuthRequired = !isBotCheck && !hasRateLimitHint && isAudienceOrAuthRestricted;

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
    isRestricted,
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

  return { getExtractorProfiles, classifyYtdlpError, extractCleanYtdlpErrorMessage };
}

// ── Exports ──────────────────────────────────────────────────────────────────

module.exports = { createSitePolicyHelpers, classifyYtdlpError, extractCleanYtdlpErrorMessage };
