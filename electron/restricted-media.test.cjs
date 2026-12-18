'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');

const {
  createSitePolicyHelpers,
  classifyYtdlpError,
  extractCleanYtdlpErrorMessage,
} = require('./media-providers.cjs');
const { createYtdlpExtractor } = require('./capture/ytdlp-extractor.cjs');
const { createFormatScoring } = require('./capture/format-scoring.cjs');
const { createOnlineVideoIpc } = require('./capture/online-video-ipc.cjs');
const AdBlockManager = require('./adblock-manager.cjs');

test('classifyYtdlpError: verifies Instagram & general restricted media errors cleanly', () => {
  const instagramRestricted = classifyYtdlpError(
    "ERROR: [Instagram] DgvcYcSuJEn: This content isn't available to everyone: It can't be seen by certain audiences."
  );
  assert.equal(instagramRestricted.isRestricted, true);
  assert.equal(instagramRestricted.isRateLimit, false);
  assert.equal(instagramRestricted.isBotCheck, false);

  const ageRestricted = classifyYtdlpError(
    'ERROR: [youtube] xyz123: Sign in to confirm your age. This video may be inappropriate for some users.'
  );
  assert.equal(ageRestricted.isRestricted, true);

  const privateVideo = classifyYtdlpError('ERROR: [youtube] abc: Private video. Sign in if you have been granted access.');
  assert.equal(privateVideo.isRestricted, true);

  const geoRestricted = classifyYtdlpError(
    'ERROR: [youtube] geo1: This video is not available in your country.'
  );
  assert.equal(geoRestricted.isRestricted, true);

  const fbRegistered = classifyYtdlpError(
    'ERROR: [facebook] 1367647492049341: This video is only available for registered users. Use --cookies-from-browser or --cookies for the authentication.'
  );
  assert.equal(fbRegistered.isRestricted, true);

  const fbAudience = classifyYtdlpError(
    "ERROR: [facebook] 1367647492049341: The link you followed may have expired, or the page may only be visible to an audience you're not in."
  );
  assert.equal(fbAudience.isRestricted, true);

  const fbLoginContinue = classifyYtdlpError(
    'ERROR: [facebook] 1367647492049341: You must log in to continue.'
  );
  assert.equal(fbLoginContinue.isRestricted, true);

  const fbParseFail = classifyYtdlpError('ERROR: [facebook] 1367647492049341: Cannot parse data');
  assert.equal(fbParseFail.isRestricted, false);
});

test('classifyYtdlpError: does not false-positive on rate-limits, bot checks, or webpage/network errors', () => {
  const botCheck = classifyYtdlpError(
    "ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser."
  );
  assert.equal(botCheck.isBotCheck, true);
  assert.equal(botCheck.isRestricted, false);

  const rateLimit429 = classifyYtdlpError('ERROR: HTTP Error 429: Too Many Requests');
  assert.equal(rateLimit429.isRateLimit, true);
  assert.equal(rateLimit429.isRestricted, false);

  const instagramRateLimit = classifyYtdlpError(
    'ERROR: [Instagram] abc: Requested content is not available, rate-limit reached or login required'
  );
  assert.equal(instagramRateLimit.isRestricted, false);

  const webpageError = classifyYtdlpError(
    'ERROR: [generic] Unable to download webpage: HTTP Error 403: Forbidden'
  );
  assert.equal(webpageError.isWebpageFail, true);
  assert.equal(webpageError.isRestricted, false);

  const unsupportedUrl = classifyYtdlpError('ERROR: Unsupported URL: https://example.com/page');
  assert.equal(unsupportedUrl.isFatalUnavailable, true);
  assert.equal(unsupportedUrl.isRestricted, false);
});

test('extractCleanYtdlpErrorMessage: strips extractor prefix while keeping colons in message body', () => {
  const cleaned = extractCleanYtdlpErrorMessage(
    "WARNING: [Instagram] something\nERROR: [Instagram] DgvcYcSuJEn: This content isn't available to everyone: It can't be seen by certain audiences."
  );
  assert.equal(cleaned, "This content isn't available to everyone: It can't be seen by certain audiences.");

  const cleanedFb = extractCleanYtdlpErrorMessage(
    'ERROR: [facebook] 1367647492049341: This video is only available for registered users. Use --cookies-from-browser or --cookies for the authentication. See https://github.com/yt-dlp/yt-dlp/wiki/FAQ'
  );
  assert.equal(cleanedFb, 'This video is only available for registered users.');

  const fallback = extractCleanYtdlpErrorMessage('just some diagnostic log without error prefix', 'Fallback reason');
  assert.equal(fallback, 'Fallback reason');
});

test('formatScoring.isYtdlpSupportedSiteUrl: includes Instagram, Facebook, and YouTube URLs', () => {
  const scoring = createFormatScoring({
    normalizeManifestQueryUrl: (u) => u,
    pickSafeProxyHeaders: (h) => h || null,
  });

  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://www.instagram.com/reels/DgvcYcSuJEn/'), true);
  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://instagr.am/p/DgvcYcSuJEn/'), true);
  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://www.facebook.com/reel/1367647492049341'), true);
  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://fb.watch/abc123xyz/'), true);
  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(scoring.isYtdlpSupportedSiteUrl('https://example.com/watch/123'), false);
});

test('ytdlpExtractor: verified restricted error skips auto-update and propagates isRestricted', async () => {
  const scoring = createFormatScoring({
    normalizeManifestQueryUrl: (u) => u,
    pickSafeProxyHeaders: (h) => h || null,
  });
  const { getExtractorProfiles } = createSitePolicyHelpers({
    DESKTOP_USER_AGENT: 'Mozilla/5.0',
    PRIMARY_FORMAT: 'best',
    cookiesFilePath: () => null,
  });

  let updateCalls = 0;
  let attempts = 0;

  const extractor = createYtdlpExtractor({
    ytDlpManager: {
      runYtDlpJson: async () => {
        attempts++;
        const err = new Error('yt-dlp exited with code 1');
        err.stderr = "ERROR: [Instagram] DgvcYcSuJEn: This content isn't available to everyone: It can't be seen by certain audiences.";
        throw err;
      },
      triggerImmediateUpdate: async () => {
        updateCalls++;
        return { updated: false };
      },
    },
    getExtractorProfiles,
    classifyYtdlpError,
    killProcessTree: () => {},
    killProcessTreeSync: () => {},
    formatScoring: scoring,
  });

  await assert.rejects(
    () => extractor.extractWithRetries('https://www.instagram.com/reels/DgvcYcSuJEn/', null),
    (err) => err && err.isRestricted === true
  );
  assert.equal(attempts, 1);
  assert.equal(updateCalls, 0);
});

test('onlineVideoIpc: verified restricted reel emits stream-error with isRestricted and never launches Playwright', async () => {
  const scoring = createFormatScoring({
    normalizeManifestQueryUrl: (u) => u,
    pickSafeProxyHeaders: (h) => h || null,
  });

  let playwrightLaunchCount = 0;
  const mockPlaywright = {
    chromium: {
      launch: async () => {
        playwrightLaunchCount++;
        throw new Error('Playwright must not be launched for verified restricted content');
      },
    },
  };

  let nextExtractImpl = async () => {
    const err = new Error('Command failed');
    err.stderr = "ERROR: [Instagram] DgvcYcSuJEn: This content isn't available to everyone: It can't be seen by certain audiences.";
    err.isRestricted = true;
    throw err;
  };

  const ipcController = createOnlineVideoIpc({
    app: { getPath: () => os.tmpdir() },
    session: { defaultSession: {} },
    net: {},
    DESKTOP_USER_AGENT: 'Mozilla/5.0',
    getPlaywrightExecutablePath: () => undefined,
    playwright: mockPlaywright,
    adBlockManager: null,
    parsePotentialJsonOutput: scoring.parsePotentialJsonOutput,
    extractLanguageFromUrl: scoring.extractLanguageFromUrl,
    buildCapturedSubtitleDescriptor: scoring.buildCapturedSubtitleDescriptor,
    isLikelyThumbnailUrl: scoring.isLikelyThumbnailUrl,
    isDirectBinaryMediaPath: scoring.isDirectBinaryMediaPath,
    isSupportedAudioCodec: scoring.isSupportedAudioCodec,
    isLikelyManifestUrl: scoring.isLikelyManifestUrl,
    isLikelyAv1Url: scoring.isLikelyAv1Url,
    normalizeManifestQueryUrl: (u) => u,
    sanitizeIncomingUrl: (u) => u,
    pickSafeProxyHeaders: (h) => h || null,
    fetchText: async () => '',
    parseSingleEntryRemotePlaylist: () => null,
    extractDriveIdFromUrl: () => null,
    resolveDirectMediaUrl: scoring.resolveDirectMediaUrl,
    maybeProxifyPayload: (p) => p,
    maybeProxifyUrl: (u) => u,
    getDriveFallbackUrl: () => null,
    sendMediaReady: (event, payload) => event.reply('media-stream-ready', payload),
    isDrivePlaybackLike: () => false,
    isDriveLikeUrl: () => false,
    extractYoutubeInfo: async () => null,
    setActiveYoutubeSession: () => {},
    buildYoutubeSession: () => ({}),
    getYoutubeSession: () => null,
    extractFormatRanges: async () => null,
    getMediaServerOrigin: () => 'http://127.0.0.1:18652',
    classifyYtdlpError,
    isYtdlpSupportedSiteUrl: scoring.isYtdlpSupportedSiteUrl,
    extractWithRetries: (...args) => nextExtractImpl(...args),
    buildDriveStreamPayload: () => null,
    buildOnlineStreamPayload: scoring.buildOnlineStreamPayload,
    buildOnlineQualities: scoring.buildOnlineQualities,
    buildDriveQualities: () => [],
    syncPayloadSelectionWithQualities: scoring.syncPayloadSelectionWithQualities,
    buildProxyHeadersWithCookies: (h) => h || null,
    pickPreferredPlayableUrlFromPlaywrightResult: scoring.pickPreferredPlayableUrlFromPlaywrightResult,
    abortActiveYtdlpExtractions: () => {},
    probeMediaUrl: async () => null,
  });

  const handlers = new Map();
  ipcController.registerOnlineVideoIpcHandlers({
    on: (ch, fn) => handlers.set(ch, fn),
    handle: () => {},
  });

  const fetchHandler = handlers.get('fetch-online-video');
  assert.equal(typeof fetchHandler, 'function');

  // Case 1: Verified restricted Instagram reel -> stream-error(isRestricted: true), Playwright never called
  const repliesRestricted = [];
  await fetchHandler(
    {
      reply: (channel, data) => repliesRestricted.push({ channel, data }),
    },
    {
      url: 'https://www.instagram.com/reels/DgvcYcSuJEn/',
      requestId: 42,
    }
  );

  const restrictedErr = repliesRestricted.find((r) => r.channel === 'stream-error');
  assert.ok(restrictedErr, 'Expected stream-error IPC reply for restricted reel');
  assert.equal(restrictedErr.data.isRestricted, true);
  assert.equal(restrictedErr.data.title, 'Restricted Content');
  assert.equal(
    restrictedErr.data.message,
    "This content isn't available to everyone: It can't be seen by certain audiences."
  );
  assert.equal(restrictedErr.data.sourcePageUrl, 'https://www.instagram.com/reels/DgvcYcSuJEn/');
  assert.equal(restrictedErr.data.requestId, 42);
  assert.equal(playwrightLaunchCount, 0, 'Playwright must not be triggered for verified restricted reels');

  // Case 2: Non-restricted failure (rate-limit / login ambiguous hint) -> still falls through to Playwright and reports cleanly
  nextExtractImpl = async () => {
    const err = new Error('Command failed');
    err.stderr = 'ERROR: [Instagram] RateLimit123: Requested content is not available, rate-limit reached or login required';
    throw err;
  };
  mockPlaywright.chromium.launch = async () => {
    playwrightLaunchCount++;
    throw new Error('Stubbed browser launch error');
  };

  const repliesAmbiguous = [];
  await fetchHandler(
    {
      reply: (channel, data) => repliesAmbiguous.push({ channel, data }),
    },
    {
      url: 'https://www.instagram.com/reels/RateLimit123/',
      requestId: 43,
    }
  );

  assert.equal(playwrightLaunchCount, 1, 'Playwright fallback should run when restriction is not verified');
  const ambiguousErr = repliesAmbiguous.find((r) => r.channel === 'stream-error');
  assert.ok(ambiguousErr, 'Expected stream-error IPC reply when both yt-dlp and Playwright fail');
  assert.equal(ambiguousErr.data.isRestricted, false);
  assert.equal(ambiguousErr.data.message, 'Requested content is not available, rate-limit reached or login required');
  assert.equal(ambiguousErr.data.requestId, 43);

  // Case 3: Playable Facebook reel uses yt-dlp fast-path without launching Playwright
  const playwrightCountBeforeFbPlayable = playwrightLaunchCount;
  nextExtractImpl = async () => ({
    title: 'Facebook Reel Demo',
    formats: [
      {
        format_id: 'hd',
        ext: 'mp4',
        height: 720,
        vcodec: 'avc1.4d401f',
        acodec: 'mp4a.40.2',
        protocol: 'https',
        url: 'https://video.example.fbcdn.net/v/hd.mp4',
      },
    ],
  });

  const repliesFbPlayable = [];
  await fetchHandler(
    {
      reply: (channel, data) => repliesFbPlayable.push({ channel, data }),
    },
    {
      url: 'https://www.facebook.com/reel/1367647492049341',
      requestId: 44,
    }
  );

  const fbReady = repliesFbPlayable.find((r) => r.channel === 'media-stream-ready');
  assert.ok(fbReady, 'Expected media-stream-ready from yt-dlp fast-path for public Facebook reel');
  assert.equal(fbReady.data.url, 'https://video.example.fbcdn.net/v/hd.mp4');
  assert.equal(fbReady.data.requestId, 44);
  assert.equal(playwrightLaunchCount, playwrightCountBeforeFbPlayable, 'Playwright must not launch when Facebook fast-path succeeds');

  // Case 4: Restricted Facebook reel skips Playwright and emits stream-error(isRestricted: true)
  nextExtractImpl = async () => {
    const err = new Error('Command failed');
    err.stderr = 'ERROR: [facebook] 1367647492049341: This video is only available for registered users. Use --cookies-from-browser or --cookies for the authentication.';
    err.isRestricted = true;
    throw err;
  };

  const repliesFbRestricted = [];
  await fetchHandler(
    {
      reply: (channel, data) => repliesFbRestricted.push({ channel, data }),
    },
    {
      url: 'https://www.facebook.com/reel/1367647492049341',
      requestId: 45,
    }
  );

  const fbRestrictedErr = repliesFbRestricted.find((r) => r.channel === 'stream-error');
  assert.ok(fbRestrictedErr, 'Expected stream-error for restricted Facebook reel');
  assert.equal(fbRestrictedErr.data.isRestricted, true);
  assert.equal(fbRestrictedErr.data.title, 'Restricted Content');
  assert.equal(fbRestrictedErr.data.message, 'This video is only available for registered users.');
  assert.equal(playwrightLaunchCount, playwrightCountBeforeFbPlayable, 'Playwright must not launch for restricted Facebook reel');
});

test('AdBlockManager.isPotentialAdMedia: exempts byte-range DASH/MP4 chunks from small-file ad heuristic', () => {
  const mgr = new AdBlockManager(os.tmpdir());
  const isAd = mgr.isPotentialAdMedia({
    url: 'https://video.fdac142-1.fna.fbcdn.net/o1/v/t2/f2/m366/video.mp4?bytestart=919&byteend=134065',
    contentType: 'video/mp4',
    contentLength: 133147,
    pageUrl: 'https://www.facebook.com/reel/1367647492049341',
    sourceUrl: 'https://www.facebook.com/reel/1367647492049341',
  });
  assert.equal(isAd, false);

  const explicitPreroll = mgr.isPotentialAdMedia({
    url: 'https://cdn.example.com/ads/preroll.mp4?bytestart=0&byteend=50000',
    contentType: 'video/mp4',
    contentLength: 50001,
    pageUrl: 'https://example.com/watch',
    sourceUrl: 'https://example.com/watch',
  });
  assert.equal(explicitPreroll, true);
});

