'use strict';
const { startStealthHider, ENABLE_STEALTH_HIDER } = require('./stealth-hider.cjs');
const AdBlockManager = require('./adblock-manager.cjs');
const { safeFetch, consumeOrCancelResponse } = require('./safe-fetch.cjs');
const {
  parseDurationSeconds,
  isStubOrErrorUrl,
  evaluateMediaCandidate,
  clusterAndRankCandidates,
  evaluateSettleReadiness,
  preflightCandidateUrl,
} = require('./media-scoring-pipeline.cjs');

module.exports = function createGenericCaptureHelpers(deps) {
  const {
    playwright,
    playwrightExecutablePath,
    session,
    DESKTOP_USER_AGENT,
    genericPlaywrightCache,
    parsePotentialJsonOutput,
    extractLanguageFromUrl,
    buildCapturedSubtitleDescriptor,
    isLikelyThumbnailUrl,
    isDirectBinaryMediaPath,
    providerRegistry,
    adBlockManager,
    scrapingOptions
  } = deps;

  /* ═══════════════════════════════════════════════════════════════
   *  Tuning constants
   * ═══════════════════════════════════════════════════════════════ */
  // Runtime scraping options (mutated from main process IPC)
  const getAdblockEnabled = () => scrapingOptions ? scrapingOptions.adblock !== false : true;

  const getOverallTimeout = () => scrapingOptions ? (scrapingOptions.timeout || 60) * 1000 : 60_000;
  const SETTLE_DELAY_MS = 2_500;
  const FAST_SETTLE_DELAY_MS = 800;
  const NAV_TIMEOUT_MS = 45_000;  // increased for slow networks
  const NAV_RETRY_COUNT = 2;       // NEW: number of navigation retries
  const NAV_RETRY_DELAY_MS = 2_000;   // NEW: delay between retries
  const DOM_POLL_INTERVAL_MS = 1_200;
  const HIGH_CONF_SCORE = 55;
  const MIN_SETTLE_SCORE = 12;     // Minimum eligible score to trigger settle
  const FLOOD_THRESHOLD = 5;
  const CACHE_TTL_MS = 10 * 60 * 1000;
  const MAX_JSON_BODY = 512_000;
  const MAX_HTML_BODY = 1_024_000;
  const RESPONSE_BODY_TIMEOUT_MS = 3_000;
  const CDN_HOSTNAME_BONUS = 50;
  const LARGE_FILE_BONUS = 200;    // NEW: bonus for responses > 10 MB
  const MEDIUM_FILE_BONUS = 100;    // NEW: bonus for responses > 1 MB
  const PREVIEW_PENALTY = 200;    // NEW: penalty for preview/thumbnail videos
  const SEGMENT_PENALTY = 80;     // NEW: penalty for HLS/DASH segments
  const SMALL_FILE_PENALTY = 120;    // NEW: penalty for very small media files
  const CONSENT_DISMISS_DELAY_MS = 300;  // Reduced: modern sites react instantly to clicks
  const CONSENT_MAX_ATTEMPTS = 3;      // NEW: max attempts to dismiss overlays
  const VERY_HIGH_CONF_SCORE = 80;
  const SAME_SITE_BONUS = 300;     // NEW: strong preference for site-hosted media
  const AD_MEDIA_PENALTY = 2000;   // NEW: heavy penalty for heuristic-detected ads


  /* ═══════════════════════════════════════════════════════════════
   *  Viewport randomisation pool (§3.6)
   * ═══════════════════════════════════════════════════════════════ */
  const VIEWPORTS = [
    { width: 1118, height: 630 },
  ];

  /**
   * Clicks an element with human-like micro-jitter (§3.5).
   * Falls back to force-click if bounding box is unavailable.
   * @param {import('playwright').Page} page
   * @param {string} selector
   * @returns {Promise<boolean>}
   */
  const humanClick = async (page, selector) => {
    try {
      const el = await page.$(selector);
      if (!el) return false;
      const box = await el.boundingBox().catch(() => null);
      if (!box || box.width <= 0 || box.height <= 0) {
        await el.click({ force: true, timeout: 2000 }).catch(() => { });
        return true;
      }
      const x = box.x + box.width / 2 + (Math.random() - 0.5) * 4;
      const y = box.y + box.height / 2 + (Math.random() - 0.5) * 4;
      await page.mouse.move(x, y, { steps: 5 + Math.floor(Math.random() * 10) });
      await page.waitForTimeout(80 + Math.random() * 120);
      await page.mouse.down();
      await page.waitForTimeout(40 + Math.random() * 60);
      await page.mouse.up();
      return true;
    } catch {
      return false;
    }
  };

  /* ═══════════════════════════════════════════════════════════════
   *  Pre-emptive bypass cookies (injected before navigation)
   *  These silently bypass age gates and consent modals on many sites
   * ═══════════════════════════════════════════════════════════════ */
  const BYPASS_COOKIES = [
    // Age verification
    { name: 'age_verified', value: '1' },
    { name: 'age-verified', value: '1' },
    { name: 'ageVerified', value: 'true' },
    { name: 'is_adult', value: '1' },
    { name: 'isAdult', value: 'true' },
    { name: 'adult', value: '1' },
    { name: 'over18', value: '1' },
    { name: 'over_18', value: '1' },
    { name: '18plus', value: '1' },
    { name: 'age_gate_passed', value: '1' },
    { name: 'age_check', value: 'passed' },
    { name: 'mature_content', value: '1' },
    { name: 'confirm_age', value: '1' },
    { name: 'dob', value: '1990-01-01' },
    { name: 'birth_year', value: '1990' },
    // General confirmation/consent
    { name: 'confirmed', value: 'true' },
    { name: 'agreed', value: 'true' },
    { name: 'consent', value: '1' },
    { name: 'consented', value: 'true' },
    { name: 'accepted', value: 'true' },
    { name: 'terms_accepted', value: '1' },
    { name: 'tos_accepted', value: '1' },
    { name: 'disclaimer', value: 'accepted' },
    { name: 'warning_shown', value: '1' },
    { name: 'splash_closed', value: '1' },
    { name: 'popup_closed', value: '1' },
    { name: 'modal_closed', value: '1' },
    { name: 'overlay_dismissed', value: '1' },
    { name: 'first_visit', value: '0' },
    { name: 'returning_user', value: '1' },
    // GDPR/Cookie consent
    { name: 'cookie_consent', value: 'accepted' },
    { name: 'cookies_accepted', value: '1' },
    { name: 'gdpr_consent', value: '1' },
    { name: 'privacy_policy', value: 'accepted' },
    { name: 'euconsent', value: '1' },
    { name: 'cookieconsent_status', value: 'allow' },
    { name: 'CookieConsent', value: 'true' },
    // Site-specific common patterns
    { name: 'enterSite', value: '1' },
    { name: 'entered', value: '1' },
    { name: 'entry_confirmed', value: '1' },
    { name: 'kt_tcookie', value: '1' },  // Common adult site cookie
    { name: 'kt_agecheck', value: '1' },
    { name: 'has_js', value: '1' },
    { name: 'player_quality', value: '1080' },  // Some sites check this
  ];

  /* ═══════════════════════════════════════════════════════════════
   *  Pre-compiled patterns
   * ═══════════════════════════════════════════════════════════════ */
  const RE_MEDIA_EXT = /\.(m3u8|mpd|mp4|webm|mkv|mov|avi|m4v|flv|wmv|ts|m4s|f4v|ogv)(?:\/)?(?:\?|#|$)/i;
  const RE_SUBTITLE_EXT = /\.(vtt|srt|ass|ssa)(?:\/)?(?:\?|#|$)/i;
  const RE_BLANK_MP4 = /(?:blank|black[_\-]screen|placeholder|dummy)[\w\-\.]*\.(?:mp4|webm)/i;
  const RE_MASTER_M3U8 = /(?:master|main|_TPL_|hls-|dash-)\.m3u8/i;
  const RE_INDEX_M3U8 = /index\.m3u8/i;
  const RE_MPD = /\.mpd(?:\/)?(?:\?|#|$)/i;
  const RE_M3U8 = /\.m3u8(?:\/)?(?:\?|#|$)/i;
  const RE_MP4 = /\.mp4(?:\/)?(?:\?|#|$)/i;
  const RE_WEBM = /\.webm(?:\/)?(?:\?|#|$)/i;
  const RE_HOST_EXTRACT = /^https?:\/\/([^/:]+)/;
  const RE_RES_PATH = /\/(\d{3,4})(?:p|i)?\/(?:manifest|index|playlist|master)\.(?:mpd|m3u8)/i;
  const RE_RES_SEG = /(?:^|[/\-_])(240|360|480|720|1080|1440|2160)(?:p|i|m)?(?:\/|\?|#|-|_|$)/i;
  const RE_RES_FILE = /(?:^|[\/\-_.])(240|360|480|540|576|720|1080|1440|2160|4320)(?:p|i|m)?\.(?:mp4|webm|mkv|m3u8|mpd)(?:\/)?(?:\?|#|$)/i;
  const RE_AD_KEYWORDS = /(?:ads|adserver|banner|tracking|analytics|doubleclick|googlead|vast|vpaid|syndication|tsyndicate|trafficstars|exoclick|afcdn|pt-static|pre-?roll|mid-?roll|post-?roll|sponsored|monetiz|advert|marketing|popunder|interstitial|delivery|serve-?ads|pixel|beacon)/i;
  const RE_MEDIA_PATH = /\/(?:hls|dash)\/|\/manifest|mime=video\/|\/v\/[a-f0-9.|_\-]{15,}/i;
  const RE_BLOB_DATA = /^(?:blob:|data:)/;
  const RE_STATIC_ASSET = /\.(js|css|woff2?|ttf|eot|svg|ico|png|jpg|jpeg|gif|webp|avif|wasm)(\?|$)/i;
  const DOWNLOAD_PATH_PATTERNS = [
    /\/dload\//i,
    /\/download\//i,
    /\/get\//i,
    /\/dl\//i,
    /\/file\//i
  ];

  /* ── NEW: Thumbnail / preview / page URL detection ──────────── */
  const RE_THUMBNAIL_PATH = /\/(?:pics|gifs|thumbs?|thumbnails?|previews?|posters?|storyboards?|sprites?|images?|avatars?|covers?|banners?|icons?|screenshots?)[\/_]/i;
  const RE_PREVIEW_FILENAME = /(?:^|[\/_\-.])(?:thumb|preview|poster|small|mini|tiny|gif|sprite|placeholder|loading|sample_thumb|hover|black[_\-]screen|blank|dummy)[_\-.\d]*\.(?:mp4|webm|mkv)/i;
  const RE_PAGE_URL = /\.(?:php|html?|aspx?|jsp|do|action|cgi|py|rb|pl)(?:\?|#|$)/i;
  const RE_PAGE_PATH = /\/(?:view_video|watch|embed_player|play_video|show|article|post|page|index)\.(?:php|html?|aspx?)/i;

  /* ── NEW: Analytics / non-media CDN exclusion ───────────────── */
  const RE_ANALYTICS_HOSTNAME = /(?:debugbear|newrelic|datadoghq|datadog|sentry|bugsnag|logrocket|fullstory|hotjar|clarity|heap|mixpanel|amplitude|segment|rudderstack|mux\.com|rollbar|airbrake|appsignal|elastic|splunk|sumo|logz|papertrail|honeycomb|lightstep|instana|dynatrace|appdynamics|raygun|trackjs|atatus|whatfix|walkme|pendo|intercom|drift|crisp|zendesk|freshdesk|tawk|olark|livechat|hubspot|marketo|pardot|eloqua|mailchimp|sendgrid|twilio|braze|clevertap|onesignal|firebase|branch|adjust|appsflyer|kochava|singular|tune|impact|partnerize|cj\.com|shareasale|rakuten|tradedoubler|awin|webgains|admitad|skimlinks|viglink|rewardstyle|geniuslink|optimizely|vwo|abtasty|kameleoon|omniconvert|monetate|qubit|conductrics|evolv|statsig|launchdarkly|configcat|split\.io|flagsmith|unleash|growthbook|eppo|cloudflare-web-analytics)\./i;

  /* ── CDN / media-server hostname (refined) ──────────────────── */
  const RE_CDN_HOSTNAME = /(?:^|\.)(?:cache|cdn|media|video|stream|vod|play|content|assets|storage|userstorage|gfs|dl|download|files?|sv|node|edge|origin|proxy|deliver|bigcdn)[a-z0-9\-_]*\./i;
  const RE_MEDIA_SERVE_PATH = /\/(?:v|video|stream|play|watch|embed|media|file|get|dl|download|serve|content|view)\/[a-zA-Z0-9\-_\\.|%]{4,}/i;
  const RE_MEDIA_CONTENT_TYPE = /^(?:video\/|audio\/|application\/(?:x-mpegurl|vnd\.apple\.mpegurl|dash\+xml|octet-stream|mp4))/i;
  const RE_MEDIA_DISPOSITION = /filename[*]?=(?:UTF-8''|")?[^";\n]*\.(?:mp4|webm|mkv|m3u8|mpd|avi|mov|m4v|flv|ts|wmv)/i;
  const RE_RES_IN_TEXT = /(?:^|\D)(4k|8k|2160p?|1440p?|1080p?|720p?|480p?|360p?|240p?)(?:\D|$)/i;
  const RE_VIDEO_URL_IN_TEXT = /https?:[\\\/]+[^\s"'<>\]}{]+?(?:\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:[^\s"'<>\]}{]*)|\/(?:hls|dash|manifest|playlist|index|master)(?:[^\s"'<>\]}{]*))/gi;
  const RE_TEMPLATE_MEDIA = /(?:^|[\/_\-.])(?:template)(?:[\/_\-.]|$)/i;
  const RE_NUMERIC_MEDIA_ID = /(?:^|\D)(\d{6,12})(?!\d)/g;

  /* ── NEW: HLS/DASH segment detection (not the main manifest) ── */
  const RE_SEGMENT_URL = /\/(?:seg(?:ment)?|chunk|fragment|part|init)[_\-]\d|\.ts\?|\/[a-f0-9]+\.ts(?:\?|$)/i;
  const RE_SEGMENT_M3U8 = /(?:chunklist|media|audio|video|stream)_?\d*\.m3u8/i;

  /* ═══════════════════════════════════════════════════════════════
   *  Nuclear-block domains & fake media domains — imported from
   *  adblock-manager.cjs (single source of truth, G9).
   * ═══════════════════════════════════════════════════════════════ */
  const NUCLEAR_BLOCK_DOMAINS = AdBlockManager.NUCLEAR_BLOCK_DOMAINS;
  const FAKE_MEDIA_DOMAINS = AdBlockManager.FAKE_MEDIA_DOMAINS;
  const BLOCKED_RESOURCE_TYPES = new Set([]);

  /* ═══════════════════════════════════════════════════════════════
   *  Shared helpers
   * ═══════════════════════════════════════════════════════════════ */

  /** Extract hostname without full URL parse (faster hot-path) */
  const extractHostname = (url) => {
    const m = RE_HOST_EXTRACT.exec(url);
    return m ? m[1].toLowerCase() : '';
  };

  /** Walk hostname labels to check against the nuclear-block set */
  const isNuclearBlockedDomain = (hostname) => {
    if (!hostname) return false;
    const parts = hostname.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
      if (NUCLEAR_BLOCK_DOMAINS.has(parts.slice(i).join('.'))) return true;
    }
    return false;
  };

  /** Fast pre-filter for scoring penalties (regex keywords + nuclear domains + fake media domains).
   *  NOT used for route-level blocking — that uses adBlockManager.shouldBlockForCapture(). */
  const isLikelyAdUrl = (url) => {
    const hostname = extractHostname(url);
    if (isNuclearBlockedDomain(hostname)) return true;
    if (FAKE_MEDIA_DOMAINS.has(hostname)) return true;
    return RE_AD_KEYWORDS.test(url);
  };

  /** Check if hostname looks like a CDN/media server (REFINED: excludes analytics) */
  const isCdnHostname = (hostname) => {
    if (!hostname) return false;
    if (RE_ANALYTICS_HOSTNAME.test(hostname)) return false;
    return RE_CDN_HOSTNAME.test(hostname);
  };

  /** Check if URL looks like a media-serving path (extensionless) */
  const isMediaServePath = (url) => RE_MEDIA_SERVE_PATH.test(url);

  /** NEW: Check if URL looks like a web page rather than media content */
  const isLikelyPageUrl = (url) => {
    if (RE_PAGE_URL.test(url)) return true;
    if (RE_PAGE_PATH.test(url)) return true;
    // URLs with no path extension that look like page routes
    try {
      const u = new URL(url);
      const path = u.pathname;
      // If it has a media extension, it's not a page
      if (RE_MEDIA_EXT.test(path)) return false;

      // NEW: Root paths are almost always pages (e.g. https://player.example.com/?video=1)
      if (path === '/' || path === '') {
        const hasMediaParam = ['file', 'source', 'src', 'stream', 'video', 'm3u8'].some(p => u.searchParams.has(p));
        if (!hasMediaParam) return true;
      }

      // If the path looks like a typical page route
      if (/\/(?:view|watch|video|embed|play|episode|movie|show|series|channel|user|profile|category|tag|search)(?:\/|$)/i.test(path) && !RE_MEDIA_EXT.test(url)) {
        // Only a page URL if there's no media-related query params AND it's on a non-CDN host
        if (!u.searchParams.has('file') && !u.searchParams.has('source') && !u.searchParams.has('src')) {
          const host = extractHostname(url);
          if (!isCdnHostname(host)) return true;
        }
      }
    } catch { }
    return false;
  };

  /** NEW: Check if URL looks like a preview/thumbnail video (not main content) */
  const isLikelyPreviewMedia = (url) => {
    const lower = String(url || '').toLowerCase();
    // Path contains thumbnail/preview directories
    if (RE_THUMBNAIL_PATH.test(lower)) return true;
    // Filename indicates preview/thumbnail
    if (RE_PREVIEW_FILENAME.test(lower)) return true;
    // Very short GIF-like patterns (e.g., /gifs/, small numbered files)
    if (/\/gifs?\//i.test(lower) && RE_MP4.test(lower)) return true;
    return false;
  };

  /** NEW: Check if URL looks like an HLS/DASH segment or byte-range chunk (not a manifest) */
  const isLikelySegment = (url) => {
    const lower = String(url || '').toLowerCase();
    if (RE_SEGMENT_URL.test(lower)) return true;
    // .ts and .m4s files that aren't manifests
    if (/\.(ts|m4s)(\?|$)/i.test(lower) && !/manifest|master|playlist|index/i.test(lower)) return true;
    // Removed range-chunk regex because it falsely flags legitimate high-res MP4/WebM CDN URLs
    return false;
  };

  const isTemplateMediaUrl = (url) => RE_TEMPLATE_MEDIA.test(String(url || ''));
  const isTemplatePlaceholderMp4Url = (url) => {
    const value = String(url || '');
    return /(?:^|[\/_.-])_tpl_(?:[\/_.-]|$)/i.test(value) && RE_MP4.test(value) && !RE_M3U8.test(value) && !RE_MPD.test(value);
  };

  const collectAlphanumericSlugs = (value) => {
    const text = String(value || '');
    const ids = new Set();

    // Pattern 1: Pure digits (original numeric ID logic)
    const digitRe = /(?:^|\D)(\d{6,12})(?!\d)/g;
    let m;
    while ((m = digitRe.exec(text)) !== null) ids.add(m[1]);

    // Pattern 2: Alphanumeric slugs (common for Filester, etc.)
    // Look for 4-128 char alphanumeric strings after / or = (allowing dots, dashes, pipes, and percents as boundaries)
    const slugRe = /(?:[\/=])([a-zA-Z0-9\\.-]{4,128})(?:[|/%?#&]|$)/g;
    while ((m = slugRe.exec(text)) !== null) ids.add(m[1]);

    return ids;
  };

  const countSharedMediaIds = (left, right) => {
    const a = collectAlphanumericSlugs(left);
    const b = collectAlphanumericSlugs(right);
    let count = 0;
    for (const id of a) {
      if (b.has(id)) count += 1;
    }
    return count;
  };

  const STANDARD_RESOLUTIONS = [144, 240, 360, 480, 540, 576, 720, 1080, 1440, 2160, 4320];
  const isValidRes = (n) => {
    if (n < 100 || n > 5000) return false;
    // Reject year-like values
    if (n >= 1900 && n <= 2099) return false;
    // Must be within 40px of a known standard resolution to prevent
    // video IDs (e.g. 23413 -> 3413) from being misidentified as resolutions
    return STANDARD_RESOLUTIONS.some(std => Math.abs(n - std) <= 40);
  };

  /**
   * Universal structural expansion for CDNs that encode available resolutions in the path
   * (e.g. multi=...144p,...1080p,.../480p.h264.mp4 or .../480p.h264.mp4.m3u8).
   * Generates playable sibling URLs for every declared quality resolution while keeping
   * template manifests (`_TPL_`) intact as ABR master manifests.
   */
  const expandMultiQualityUrls = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return [];
    const lower = rawUrl.toLowerCase();
    const multiMatch = lower.match(/multi=(.*?)(?:\/|$)/);
    if (!multiMatch) return [];

    const resLabels = [...new Set([...multiMatch[1].matchAll(/(\d{3,4})p/g)].map(m => m[1]))];
    if (resLabels.length <= 1) return [];

    // Ignore HLS/DASH segment URLs when generating siblings from multi= paths
    if (/\/(?:seg(?:ment)?[-_]?\d+|init[-_]|chunk[-_]|frag[-_])/i.test(rawUrl) && /(?:media=hls|\/hls\/|\.m4s(?:\?|$))/i.test(rawUrl)) {
      return [];
    }

    // Strip segment, init, or chunk suffixes if present
    const cleanUrl = rawUrl.replace(/\/(?:seg(?:ment)?[-_]?\d+[^\/]*|init[^\/]*|chunk[^\/]*|frag[^\/]*)\.(?:m4s|mp4|ts)(?:\?.*)?$/i, '');

    // Do not fabricate single-rendition URLs out of an ABR master template like _TPL_.h264.mp4.m3u8
    if (/\/_tpl_(?:\.[a-z0-9]+)*\.(?:m3u8|mpd)(?:\/|$|\?|#)/i.test(cleanUrl)) {
      return [];
    }

    // Match both progressive MP4s (`/480p.h264.mp4`) and HLS/DASH rendition playlists (`/480p.h264.mp4.m3u8`, `/480p.m3u8`)
    const m = cleanUrl.match(/\/(\d{3,4}p)((?:\.[a-z0-9]+)*\.(?:mp4|webm|m4v)(?:\.(?:m3u8|mpd))?|\.(?:m3u8|mpd))(?:\/|$|\?|#)/i);
    if (!m) return [];

    const fullRenditionSegment = m[1] + m[2];
    const codec = (m[2].match(/^\.(av1|av01|h264|avc|hevc|h265|vp9)\./i) || [])[1]?.toLowerCase() || '';
    const isHlsPlaylist = /\.m3u8(?:\/|$|\?|#)/i.test(m[2]);
    const results = [];

    for (const res of resLabels) {
      const targetToken = `${res}p`;
      const targetSegment = `${targetToken}${m[2]}`;
      const synthUrl = cleanUrl.replace(fullRenditionSegment, targetSegment);
      results.push({ res: parseInt(res, 10), url: synthUrl, codec: codec || 'unknown' });

      // If codec is av1 on direct MP4, also synthesize h264 fallback (skip for HLS playlists where variant codecs are manifest-bound)
      if (codec === 'av1' && !isHlsPlaylist) {
        const h264Segment = targetSegment.replace(/\.av1\./i, '.h264.');
        const synthH264 = cleanUrl.replace(fullRenditionSegment, h264Segment);
        results.push({ res: parseInt(res, 10), url: synthH264, codec: 'h264' });
      }
    }

    return results;
  };

  const isMultiMasterTemplateUrl = (url) => {
    const lower = String(url || '').toLowerCase();
    if (!/multi=/.test(lower)) return false;
    const pathAfterMulti = lower.substring(lower.indexOf('multi='));
    const hasExplicitRendition = /[\/_-](\d{3,4})p(?:\.[a-z0-9]+)*(?:\.(?:mp4|webm|m4v))?(?:\.(?:m3u8|mpd))?(?:\/|$|\?|#)/i.test(pathAfterMulti);
    if (hasExplicitRendition) return false;
    return RE_MASTER_M3U8.test(lower) || RE_MPD.test(lower) || /\/_tpl_/i.test(lower);
  };

  const extractResolutionFromUrl = (url) => {
    const rawValue = String(url || '').trim();
    if (!rawValue) return 0;
    const lower = rawValue.toLowerCase();

    const multiMatch = lower.match(/multi=(.*?)(?:\/|$)/);
    if (multiMatch) {
      // Prioritize explicit file/rendition resolution AFTER multi= (works for both .mp4 and .mp4.m3u8!)
      const pathAfterMulti = lower.substring(lower.indexOf('multi=') + multiMatch[0].length - (multiMatch[0].endsWith('/') ? 1 : 0));
      const fileResMatch = pathAfterMulti.match(/[\/_-](\d{3,4})p(?:\.([a-z0-9]+))*(?:\.(?:mp4|webm|m4v))?(?:\.(?:m3u8|mpd))?(?:\/|$|\?|#)/i);
      if (fileResMatch) {
        const n = parseInt(fileResMatch[1], 10);
        if (isValidRes(n)) return n;
      }
      // If this URL is an ABR master template (_TPL_, master.m3u8, etc.) or has NO concrete rendition after multi=,
      // do NOT take Math.max() from `multi=` directory list (that mislabels ABR masters & unlabeled child playlists as 1080p!)
      if (RE_MASTER_M3U8.test(pathAfterMulti) || RE_MPD.test(pathAfterMulti) || /\/_tpl_/i.test(pathAfterMulti)) {
        return 0;
      }
    }

    // Never match digits/resolutions from inside the `multi=.../` catalog segment
    const inspectTarget = multiMatch ? lower.replace(/multi=.*?(?:\/|$)/i, '/') : lower;

    const fileQualityMatch = inspectTarget.match(/[-_\/](2160|1440|1080|720|480|360|240)p?(?:[-_.]|\?|#|$)/i);
    if (fileQualityMatch) {
      const n = parseInt(fileQualityMatch[1], 10);
      if (isValidRes(n)) return n;
    }

    const interlaceMatch = inspectTarget.match(/[-_]1080i(?:\.|\?|#|$)/i);
    if (interlaceMatch) {
      return 1080;
    }

    let m = RE_RES_FILE.exec(inspectTarget);
    if (m) { const n = parseInt(m[1], 10); if (isValidRes(n)) return n; }
    m = RE_RES_PATH.exec(inspectTarget);
    if (m) { const n = parseInt(m[1], 10); if (isValidRes(n)) return n; }
    m = RE_RES_SEG.exec(inspectTarget);
    if (m) { const n = parseInt(m[1], 10); if (isValidRes(n) && n !== 4172) return n; }
    try {
      const u = new URL(rawValue);
      for (const p of ['quality', 'res', 'height', 'h', 'resolution']) {
        const v = u.searchParams.get(p);
        if (!v) continue;
        const n = parseInt(v, 10);
        if (!Number.isNaN(n) && isValidRes(n)) return n;
      }
    } catch { }
    return 0;
  };

  /** Extract resolution context from page title or filename */
  const extractResolutionFromText = (text) => {
    if (!text) return 0;
    const m = RE_RES_IN_TEXT.exec(text);
    if (!m) return 0;
    const label = m[1].toLowerCase();
    if (label === '4k' || label === '2160p' || label === '2160') return 2160;
    if (label === '8k') return 4320;
    if (label === '1440p' || label === '1440') return 1440;
    if (label === '1080p' || label === '1080') return 1080;
    if (label === '720p' || label === '720') return 720;
    if (label === '480p' || label === '480') return 480;
    if (label === '360p' || label === '360') return 360;
    if (label === '240p' || label === '240') return 240;
    return 0;
  };

  /* ── URL scoring (5-stage bounded orthogonal evaluation) ───────── */
  const evaluateCandidate = (url, context = {}) => evaluateMediaCandidate(url, context, {
    pageExpectation: context.pageExpectation,
    isLikelyAdUrl,
    isLikelySegment,
    isLikelyPreviewMedia,
    isTemplateMediaUrl,
    isTemplatePlaceholderMp4Url,
    isCdnHostname,
    isAdMedia: (targetUrl, ctx) => adBlockManager?.isPotentialAdMedia({
      url: targetUrl,
      contentType: ctx.confirmedByContentType ? 'video/mp4' : null,
      contentLength: ctx.contentLength,
      pageUrl: ctx.pageUrl || null,
      sourceUrl: ctx.sourceUrl || null,
      duration: ctx.videoDuration,
    }),
  });

  const scoreUrl = (url, context = {}) => evaluateCandidate(url, context).score;

  /* ── Proxy headers (ENHANCED with segment support) ────────────── */
  const buildFallbackProxyHeaders = (sourcePageUrl, mediaUrl, options = {}) => {
    try {
      const pg = new URL(String(sourcePageUrl || '').trim());
      const md = new URL(String(mediaUrl || '').trim());
      const mediaStr = md.toString();
      const isBinary = isDirectBinaryMediaPath(md.pathname || mediaStr);
      const isHls = RE_M3U8.test(mediaStr);
      const isDash = RE_MPD.test(mediaStr);
      const isSegment = /\.(ts|m4s|fmp4|mp4|jpg|png|jpeg)(\?|$)/i.test(mediaStr) &&
        (/seg|chunk|fragment|init|index\d/i.test(mediaStr) || options.isSegment);

      // ── FIX 3c: Prefer the iframe's URL as Referer when available ──
      // If the media was captured from an iframe (e.g., megaplay.buzz loading
      // nekostream.site), the CDN expects the iframe's URL as the Referer,
      // not the top-level page URL.  options.frameOriginUrl carries this.
      let refererUrl = options.frameOriginUrl || pg.toString();
      if (isSegment && options.playlistUrl) {
        refererUrl = options.playlistUrl;
      } else if (isSegment && options.useMediaOriginReferer) {
        refererUrl = md.origin + '/';
      }

      const headers = {
        'user-agent': DESKTOP_USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        accept: isSegment || isBinary
          ? '*/*'
          : isHls
            ? 'application/vnd.apple.mpegurl,application/x-mpegurl,audio/mpegurl,*/*'
            : isDash
              ? 'application/dash+xml,text/xml,application/xml,*/*'
              : 'video/webm,video/ogg,video/mp4,video/*;q=0.9,*/*;q=0.8',
        referer: refererUrl,
        ...(isHls || isDash || isSegment ? { origin: pg.origin } : {}),
        'accept-encoding': isSegment ? 'identity' : 'gzip, deflate, br, identity',
        connection: 'keep-alive'
      };

      return headers;
    } catch {
      return {
        'user-agent': DESKTOP_USER_AGENT,
        'accept-language': 'en-US,en;q=0.9',
        'accept-encoding': 'identity',
        referer: String(sourcePageUrl || ''),
        connection: 'keep-alive'
      };
    }
  };

  /* ── Build base URL for resolving relative HLS/DASH paths ──────── */
  const getMediaBaseUrl = (mediaUrl) => {
    try {
      const url = new URL(mediaUrl);
      const pathParts = url.pathname.split('/');
      pathParts.pop(); // Remove filename
      url.pathname = pathParts.join('/') + '/';
      url.search = ''; // Base URL shouldn't have query params for resolution
      return url.toString();
    } catch {
      return null;
    }
  };

  /* ── Extract URL without query string (for some referer uses) ──── */
  const getUrlWithoutQuery = (mediaUrl) => {
    try {
      const url = new URL(mediaUrl);
      url.search = '';
      return url.toString();
    } catch {
      return mediaUrl;
    }
  };

  /* ── Resolve relative URL against a base URL (for HLS/DASH) ──────── */
  const resolveRelativeUrl = (relativePath, baseUrl, mediaOrigin) => {
    if (!relativePath) return null;
    // Already absolute
    if (relativePath.startsWith('http://') || relativePath.startsWith('https://')) {
      return relativePath;
    }
    // Absolute path (starts with /)
    if (relativePath.startsWith('/')) {
      if (mediaOrigin) {
        return mediaOrigin + relativePath;
      }
      try {
        return new URL(relativePath, baseUrl).toString();
      } catch {
        return null;
      }
    }
    // Relative path
    if (baseUrl) {
      try {
        // Ensure baseUrl ends with /
        const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
        return new URL(relativePath, base).toString();
      } catch {
        return null;
      }
    }
    return null;
  };

  /* ── Preserve query params when resolving (some CDNs need auth params) ── */
  const resolveUrlPreservingQuery = (relativePath, manifestUrl) => {
    if (!relativePath || !manifestUrl) return relativePath;
    // Already absolute with query - return as-is
    if (relativePath.startsWith('http') && relativePath.includes('?')) {
      return relativePath;
    }
    try {
      const manifest = new URL(manifestUrl);
      const resolved = resolveRelativeUrl(relativePath, getMediaBaseUrl(manifestUrl), manifest.origin);
      if (!resolved) return relativePath;

      // If resolved URL has no query but manifest does, append manifest's query
      const resolvedUrl = new URL(resolved);
      if (!resolvedUrl.search && manifest.search) {
        resolvedUrl.search = manifest.search;
        return resolvedUrl.toString();
      }
      return resolved;
    } catch {
      return relativePath;
    }
  };

  /* ═══════════════════════════════════════════════════════════════
   *  HLS/DASH Manifest Rewriter (for proxy to use)
   *  Rewrites relative URLs in manifests to absolute proxy URLs
   * ═══════════════════════════════════════════════════════════════ */

  /**
   * Rewrite an HLS (m3u8) manifest, converting all relative URLs to absolute
   * proxy URLs so the player fetches everything through the proxy.
   * 
   * @param {string} manifestContent - Raw m3u8 content
   * @param {string} manifestUrl - Full URL of this manifest (for resolving relative URLs)
   * @param {string} proxyBaseUrl - Base URL of your proxy, e.g. 'http://127.0.0.1:18652/proxy?url='
   * @param {object} options - Optional: { preserveQuery: true, rid: 'session-id' }
   * @returns {string} - Rewritten manifest content
   */
  const rewriteHlsManifest = (manifestContent, manifestUrl, proxyBaseUrl, options = {}) => {
    if (!manifestContent || !manifestUrl || !proxyBaseUrl) return manifestContent;

    const { preserveQuery = true, rid = '', extraParams = '' } = options;
    const lines = manifestContent.split('\n');
    const result = [];

    try {
      const manifestUrlObj = new URL(manifestUrl);
      const baseUrl = getMediaBaseUrl(manifestUrl);
      const origin = manifestUrlObj.origin;
      const manifestQuery = manifestUrlObj.search; // For auth token inheritance

      for (const line of lines) {
        const trimmed = line.trim();

        // Skip empty lines and comments (but not URI attributes)
        if (!trimmed || (trimmed.startsWith('#') && !trimmed.includes('URI='))) {
          result.push(line);
          continue;
        }

        // Handle #EXT-X-KEY, #EXT-X-MAP, #EXT-X-I-FRAME-STREAM-INF with URI="..."
        if (trimmed.includes('URI="')) {
          const rewritten = trimmed.replace(/URI="([^"]+)"/g, (match, uri) => {
            const resolved = resolveManifestUrl(uri, baseUrl, origin, manifestQuery, preserveQuery);
            const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
            return `URI="${proxyUrl}"`;
          });
          result.push(rewritten);
          continue;
        }

        // Handle #EXT-X-STREAM-INF and similar tags (the URL is on the next line)
        if (trimmed.startsWith('#')) {
          result.push(line);
          continue;
        }

        // This is a URL line (playlist or segment)
        const resolved = resolveManifestUrl(trimmed, baseUrl, origin, manifestQuery, preserveQuery);
        const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
        result.push(proxyUrl);
      }

      return result.join('\n');
    } catch (e) {
      console.error('[HLS-REWRITE] Error:', e.message);
      return manifestContent;
    }
  };

  /**
   * Rewrite a DASH (mpd) manifest, converting all relative URLs to absolute proxy URLs.
   * 
   * @param {string} manifestContent - Raw MPD XML content  
   * @param {string} manifestUrl - Full URL of this manifest
   * @param {string} proxyBaseUrl - Base URL of your proxy
   * @param {object} options - Optional: { preserveQuery: true, rid: 'session-id' }
   * @returns {string} - Rewritten manifest content
   */
  const rewriteDashManifest = (manifestContent, manifestUrl, proxyBaseUrl, options = {}) => {
    if (!manifestContent || !manifestUrl || !proxyBaseUrl) return manifestContent;

    const { preserveQuery = true, rid = '', extraParams = '' } = options;

    try {
      const manifestUrlObj = new URL(manifestUrl);
      const baseUrl = getMediaBaseUrl(manifestUrl);
      const origin = manifestUrlObj.origin;
      const manifestQuery = manifestUrlObj.search;

      // Pattern to match URLs in common DASH attributes
      const urlAttributes = [
        'initialization', 'media', 'sourceURL', 'href',
        'BaseURL', 'baseURL', 'contentURL'
      ];

      let result = manifestContent;

      // Rewrite BaseURL elements
      result = result.replace(/<BaseURL[^>]*>([^<]+)<\/BaseURL>/gi, (match, url) => {
        const trimmedUrl = url.trim();
        if (!trimmedUrl || trimmedUrl.startsWith('http')) {
          // Already absolute or empty
          const resolved = trimmedUrl.startsWith('http') ? trimmedUrl : baseUrl;
          const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
          return match.replace(url, proxyUrl);
        }
        const resolved = resolveManifestUrl(trimmedUrl, baseUrl, origin, manifestQuery, preserveQuery);
        const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
        return match.replace(url, proxyUrl);
      });

      // Rewrite URL-containing attributes
      for (const attr of urlAttributes) {
        const attrPattern = new RegExp(`(${attr}\\s*=\\s*["'])([^"']+)(["'])`, 'gi');
        result = result.replace(attrPattern, (match, prefix, url, suffix) => {
          if (url.startsWith('http')) {
            // Already absolute
            const proxyUrl = buildProxyUrl(url, proxyBaseUrl, rid, extraParams);
            return prefix + proxyUrl + suffix;
          }
          // Handle template URLs like $RepresentationID$/$Number$.m4s
          // Handle template URLs like $RepresentationID$/$Number$.m4s
          // We still want to prepend the proxy URL so that the DASH engine
          // fetches the resolved segments through our proxy.
          if (url.includes('$')) {
            const resolved = resolveManifestUrl(url, baseUrl, origin, manifestQuery, preserveQuery);
            const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
            return prefix + proxyUrl + suffix;
          }
          const resolved = resolveManifestUrl(url, baseUrl, origin, manifestQuery, preserveQuery);
          const proxyUrl = buildProxyUrl(resolved, proxyBaseUrl, rid, extraParams);
          return prefix + proxyUrl + suffix;
        });
      }

      return result;
    } catch (e) {
      console.error('[DASH-REWRITE] Error:', e.message);
      return manifestContent;
    }
  };

  /**
   * Helper to resolve a URL from manifest against base
   */
  const resolveManifestUrl = (url, baseUrl, origin, manifestQuery, preserveQuery) => {
    if (!url) return url;

    // Already absolute
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }

    // Absolute path
    if (url.startsWith('/')) {
      const resolved = origin + url;
      // Preserve auth query params if the resolved URL has none
      if (preserveQuery && manifestQuery && !url.includes('?')) {
        return resolved + manifestQuery;
      }
      return resolved;
    }

    // Relative path
    try {
      const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
      const resolvedUrl = new URL(url, base);

      // Preserve auth query params if needed
      if (preserveQuery && manifestQuery && !resolvedUrl.search) {
        resolvedUrl.search = manifestQuery;
      }

      return resolvedUrl.toString();
    } catch {
      return url;
    }
  };

  /**
   * Build a proxy URL from an absolute media URL
   */
  const buildProxyUrl = (absoluteUrl, proxyBaseUrl, rid, extraParams) => {
    if (!absoluteUrl || !proxyBaseUrl) return absoluteUrl;

    let proxyUrl = proxyBaseUrl + encodeURIComponent(absoluteUrl);

    if (rid) {
      proxyUrl += (proxyUrl.includes('?') ? '&' : '?') + 'rid=' + encodeURIComponent(rid);
    }

    if (extraParams) {
      proxyUrl += (proxyUrl.includes('?') ? '&' : '?') + extraParams;
    }

    return proxyUrl;
  };

  /**
   * Detect manifest type and rewrite accordingly
   */
  const rewriteManifest = (content, manifestUrl, proxyBaseUrl, options = {}) => {
    if (!content || !manifestUrl) return content;

    // Detect type by URL or content
    const isHls = RE_M3U8.test(manifestUrl) || content.trim().startsWith('#EXTM3U');
    const isDash = RE_MPD.test(manifestUrl) || content.includes('<MPD') || content.includes('</MPD>');

    if (isHls) {
      return rewriteHlsManifest(content, manifestUrl, proxyBaseUrl, options);
    }
    if (isDash) {
      return rewriteDashManifest(content, manifestUrl, proxyBaseUrl, options);
    }

    // Unknown type - return as-is
    return content;
  };

  /* ═══════════════════════════════════════════════════════════════
   *  URL cleaning / normalizing helper
   * ═══════════════════════════════════════════════════════════════ */
  const cleanExtractedUrl = (raw) => {
    if (!raw) return null;
    let cleaned = raw
      .replace(/\\u002F/gi, '/')
      .replace(/\\\//g, '/')
      .replace(/\\$/g, '')
      .replace(/["'\\,;}\]]+$/g, '')
      .trim();
    cleaned = cleaned.replace(/#$/, '');
    if (!cleaned || cleaned.length < 10) return null;
    try { new URL(cleaned); return cleaned; } catch { return null; }
  };

  /** Normalize a URL for deduplication (strip ONLY unambiguous cache-busting params).
   *  IMPORTANT: This blacklist must stay narrow. Never strip params that could be
   *  auth tokens, signed URLs, or access keys — doing so causes 403 Forbidden errors
   *  when the captured URL is forwarded to the proxy/player.
   *  Safe to strip: pure cache-busters with no security value.
   *  Never strip: anything that looks like a token, signature, hash, or key. */
  const normalizeForDedup = (url) => {
    try {
      const u = new URL(url);
      // BLACKLIST: only unambiguous cache-busting / tracking noise params.
      // Do NOT add generic single-letter params (e.g. 's', 'k', 'h') — they are
      // frequently used as abbreviated auth tokens on video CDNs.
      const VOLATILE_PARAMS = new Set([
        '_',          // jQuery cache-bust
        'cachebust',  // explicit cache-bust
        'nocache',    // explicit no-cache
        'rand',       // random cache-bust
        'random',     // random cache-bust
        'nc',         // no-cache (only safe when clearly not an auth param)
        'cb',         // cache-bust (only safe without other auth params present)
      ]);
      // Safety gate: if the URL has any params that look like auth tokens
      // (long alphanumeric strings, hashes, signatures), skip normalization entirely
      // to preserve the full URL and avoid accidental token stripping.
      const AUTH_LIKE = /^(?:token|sig(?:nature)?|auth|key|secret|hash|hmac|expires?|exp|iat|access|credential|x-amz|x-goog|awt|awsaccesskeyid)/i;
      for (const [key] of u.searchParams) {
        if (AUTH_LIKE.test(key)) return url; // Bail out — don't normalize auth URLs
        // Long opaque values (>= 20 chars) are likely tokens — skip normalization
        const val = u.searchParams.get(key);
        if (val && val.length >= 20 && /^[a-zA-Z0-9+/=_\-]+$/.test(val)) return url;
      }
      for (const p of VOLATILE_PARAMS) u.searchParams.delete(p);
      return u.toString();
    } catch {
      return url;
    }
  };

  const resolveCapturedUrlAgainstPage = (candidateUrl, basePageUrl) => {
    const value = String(candidateUrl || '').trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith('/')) {
      try {
        return new URL(value, basePageUrl).toString();
      } catch {
        return value;
      }
    }
    return value;
  };

  const extractMediaUrlsFromJson = (input, onUrl, depth = 0) => {
    if (!input || typeof input !== 'object' || typeof onUrl !== 'function' || depth > 6) return;
    if (Array.isArray(input)) {
      input.forEach((entry) => extractMediaUrlsFromJson(entry, onUrl, depth + 1));
      return;
    }

    const type = String(input['@type'] || '').toLowerCase();
    const mediaProps = ['contentUrl', 'embedUrl', 'url', 'thumbnailUrl', 'sourceUrl', 'videoUrl', 'streamUrl'];

    if (type && /video|media/i.test(type)) {
      for (const value of Object.values(input)) {
        if (typeof value === 'string' && value.startsWith('http') && /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts|m4s|mp4a|mp4v)(?:$|\?|#)/i.test(value)) {
          onUrl(value, { fromStructuredData: true });
        }
      }
    }

    for (const prop of mediaProps) {
      const value = input[prop];
      if (typeof value === 'string' && value.startsWith('http') && /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts|m4s|mp4a|mp4v)(?:$|\?|#)/i.test(value)) {
        onUrl(value, { fromStructuredData: true });
      }
    }

    Object.values(input).forEach((entry) => extractMediaUrlsFromJson(entry, onUrl, depth + 1));
  };

  /* ═══════════════════════════════════════════════════════════════
   *  Headful mode detection (module-level, persists across calls)
   *  Modern Playwright's headless: true uses the "new" headless
   *  engine (full Chrome with WASM/GPU). Some extreme anti-bot
   *  sites still detect even new-headless, so we fall back to
   *  headful with a standard human resolution for those domains.
   * ═══════════════════════════════════════════════════════════════ */
  // Win32 stealth hider is now managed by stealth-hider.cjs


  /* ═══════════════════════════════════════════════════════════════
   *  Main capture function
   * ═══════════════════════════════════════════════════════════════ */
  let globalActiveBrowser = null;
  let globalActiveSessionId = 0;

  function abortActiveCapture() {
    globalActiveSessionId++;
    if (globalActiveBrowser) {
      console.log('[PLAYWRIGHT] Aborting previous active capture session due to new request');
      try { globalActiveBrowser.close(); } catch (e) { }
      globalActiveBrowser = null;
    }
  }
  async function fetchMainPlayableVideoUrl(pageUrl, onProgress, depth = 0, customReferer = null) {
    const currentSessionId = globalActiveSessionId;
    const checkAbort = () => {
      if (currentSessionId !== globalActiveSessionId) {
        throw new Error('Capture aborted: superceded by a newer request');
      }
    };

    let globalCapturedDrmKeys = null;
    let globalCapturedDrmConfig = null;
    const createProgressReporter = ({ onProgress: cb, depth: sessionDepth, checkAbort: abortCheck }) => {
      let lastMsg = '';
      let lastAt = 0;
      let pendingTimer = null;
      const COOLDOWN_MS = 650;
      const HIGH_PRIORITY_PHASES = new Set(['fallback', 'retry', 'recovery', 'verify', 'manifest']);

      const clearPending = () => {
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
      };

      const emit = (text, phase) => {
        clearPending();
        lastMsg = text;
        lastAt = Date.now();
        const depthTag = sessionDepth > 0 ? `[depth=${sessionDepth}]` : '';
        const phaseTag = phase !== 'general' ? `[${phase}]` : '';
        console.log(`[PROGRESS]${depthTag}${phaseTag} ${text}`);
        if (typeof cb === 'function') cb(text, { phase, depth: sessionDepth });
      };

      const report = (msg, meta = {}) => {
        abortCheck();
        const phase = meta.phase || 'general';
        if (sessionDepth > 0 && phase === 'startup') return;
        const text = String(msg || '').trim();
        if (!text || text === lastMsg) return;
        const now = Date.now();
        const elapsed = now - lastAt;
        const force = meta.force === true || HIGH_PRIORITY_PHASES.has(phase);
        if (force || lastAt === 0 || elapsed >= COOLDOWN_MS) {
          emit(text, phase);
          return;
        }
        clearPending();
        const delayMs = COOLDOWN_MS - elapsed;
        pendingTimer = setTimeout(() => {
          pendingTimer = null;
          try {
            abortCheck();
            if (text !== lastMsg) emit(text, phase);
          } catch { }
        }, delayMs);
      };
      report.dispose = clearPending;
      return report;
    };
    const reportProgress = createProgressReporter({ onProgress, depth, checkAbort });
    if (!playwright) {
      console.log('Playwright not available for generic extraction');
      return null;
    }


    /* ── Header builder ────────────────────────────────────────── */
    const buildGenericProxyHeaders = (mediaUrl) => {
      if (providerRegistry?.buildProxyHeaders) {
        return providerRegistry.buildProxyHeaders(pageUrl, mediaUrl, buildFallbackProxyHeaders);
      }
      return buildFallbackProxyHeaders(pageUrl, mediaUrl);
    };

    /* ── Cache check ───────────────────────────────────────────── */
    const cacheKey = `generic:${pageUrl}`;
    const cached = genericPlaywrightCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      console.log('Using cached generic Playwright result for:', pageUrl);
      return cached.payload;
    }

    /* ── Per-request state ─────────────────────────────────────── */
    let browser = null;
    let activePageRef = null;
    const capturedUrls = new Set();
    const capturedNormalized = new Set();   // NEW: normalized URLs for dedup
    const capturedSubtitles = new Map();
    const providerState = {};
    const startTime = Date.now();

    // Track context about how each URL was discovered
    const urlContext = new Map();
    const capturedRequestHeaders = new Map();
    const blockedAdUrls = new Set();

    // ── FIX 3a: Track the originating frame URL for each captured media URL ──
    // When a media request is initiated from an iframe (e.g., megaplay.buzz
    // loading nekostream.site), the CDN expects the Referer to be the iframe's
    // URL, not the top-level page URL.  This map stores that association.
    const urlFrameOrigin = new Map(); // mediaUrl -> iframe URL that requested it

    const setUrlContext = (url, ctx) => {
      const resolved = resolveCapturedUrlAgainstPage(url, pageUrl) || url;
      const existing = urlContext.get(resolved) || {};
      urlContext.set(resolved, { ...existing, ...ctx });
    };
    const pickSafeBrowserHeaders = (headers) => {
      if (!headers || typeof headers !== 'object') return null;
      const allowed = new Set([
        'user-agent', 'referer', 'origin', 'cookie', 'authorization',
        'accept-language', 'accept', 'range'
      ]);
      const result = {};
      for (const [key, value] of Object.entries(headers)) {
        if (!key || value == null) continue;
        const normalizedKey = String(key).toLowerCase();
        if (!allowed.has(normalizedKey)) continue;
        result[normalizedKey] = String(value);
      }
      return Object.keys(result).length > 0 ? result : null;
    };
    const rememberRequestHeaders = (url, headers) => {
      if (!url) return;
      const safe = pickSafeBrowserHeaders(headers);
      if (!safe) return;
      const existing = capturedRequestHeaders.get(url) || {};
      capturedRequestHeaders.set(url, { ...existing, ...safe });
    };

    /** Deduplicating add – returns true if the URL was actually new */
    const addCapturedUrl = (url) => {
      const resolvedUrl = resolveCapturedUrlAgainstPage(url, pageUrl);
      if (!resolvedUrl) return false;
      if (blockedAdUrls.has(url) || blockedAdUrls.has(resolvedUrl)) return false;
      if (urlContext.get(resolvedUrl)?.isAd) return false;
      if (capturedUrls.has(resolvedUrl)) return false;
      const norm = normalizeForDedup(resolvedUrl);
      if (capturedNormalized.has(norm)) return false;
      capturedUrls.add(resolvedUrl);
      capturedNormalized.add(norm);
      if (activePageRef && !isOnTargetPage(activePageRef.url())) {
        setUrlContext(resolvedUrl, { fromOffPageNavigation: true });
      }
      return true;
    };

    /* ── Settle mechanism & Page Ground-Truth Profile ─────────── */
    let _settleResolve;
    let _settleTimer;
    let bestCapturedScore = 0;
    let mediaCaptureCount = 0;
    const settlePromise = new Promise(r => { _settleResolve = r; });

    const pageExpectation = {
      expectedDurationSec: 0,
      targetTitle: '',
      pageOrigin: (() => { try { return new URL(pageUrl).origin; } catch { return ''; } })(),
      pageSite: (() => {
        const host = extractHostname(pageUrl);
        const parts = host.split('.');
        return parts.length >= 2 ? parts.slice(-2).join('.') : host;
      })(),
      pageMediaIds: collectAlphanumericSlugs(pageUrl),
      pageBrandName: (() => {
        const host = extractHostname(pageUrl);
        const parts = host.split('.').filter(p => p.length >= 3 && !['com', 'org', 'net', 'edu', 'gov', 'co', 'www'].includes(p));
        return parts.length > 0 ? parts.reduce((a, b) => a.length > b.length ? a : b, '') : '';
      })(),
    };

    const isOnTargetPage = (currUrl) => {
      try {
        const u1 = new URL(String(currUrl || ''));
        const u2 = new URL(String(pageUrl || ''));
        const p1 = u1.pathname.replace(/\/+$/, '') || '/';
        const p2 = u2.pathname.replace(/\/+$/, '') || '/';
        return u1.origin === u2.origin && p1 === p2;
      } catch {
        return true;
      }
    };

    const buildEnrichedContext = (url, rawContext = {}) => {
      const baseContext = urlContext.get(url) || {};
      const merged = { ...baseContext, ...rawContext };
      const candidateOrigin = (() => { try { return new URL(url).origin; } catch { return ''; } })();
      const candidateHostname = extractHostname(url);
      const candidateSite = (() => {
        const parts = candidateHostname.split('.');
        return parts.length >= 2 ? parts.slice(-2).join('.') : candidateHostname;
      })();
      const sharedPageMediaIds = countSharedMediaIds(url, pageUrl);
      const isExactPageUrl = (() => {
        try {
          const u1 = new URL(url);
          const u2 = new URL(pageUrl);
          return u1.origin === u2.origin && u1.pathname === u2.pathname;
        } catch {
          return url === pageUrl;
        }
      })();
      const candidateSiteName = candidateSite.split('.')[0];
      const pageSiteName = (pageExpectation.pageSite || '').split('.')[0];
      const hasBrandAffinity = !!(pageExpectation.pageBrandName && candidateHostname.includes(pageExpectation.pageBrandName));

      return {
        ...merged,
        isAd: Boolean(merged.isAd || blockedAdUrls.has(url)),
        pageUrl: merged.pageUrl || pageUrl,
        sourceUrl: merged.sourceUrl || urlFrameOrigin.get(url) || pageUrl,
        sharedPageMediaIds,
        isExactPageUrl,
        isCurrentPageMedia: sharedPageMediaIds > 0,
        isForeignFeedMedia: sharedPageMediaIds === 0 && pageExpectation.pageMediaIds.size > 0,
        sameOriginAsPage: !!pageExpectation.pageOrigin && candidateOrigin === pageExpectation.pageOrigin,
        sameSiteAsPage: !!pageExpectation.pageSite && candidateSite === pageExpectation.pageSite,
        fuzzySiteMatch: !!pageSiteName && candidateSiteName === pageSiteName,
        hasBrandAffinity,
        pageExpectation,
      };
    };

    const scheduleSettle = (delayMs) => {
      if (_settleTimer) clearTimeout(_settleTimer);
      _settleTimer = setTimeout(() => _settleResolve('settled'), delayMs);
    };

    const recomputeBestCapturedScore = () => {
      let best = 0;
      for (const u of capturedUrls) {
        if (blockedAdUrls.has(u)) continue;
        const ctx = buildEnrichedContext(u);
        if (ctx.isAd) continue;
        const evalRes = evaluateCandidate(u, ctx);
        if (evalRes.tier === 'eligible' && evalRes.score > best) best = evalRes.score;
      }
      bestCapturedScore = best;
      if (bestCapturedScore < MIN_SETTLE_SCORE && _settleTimer) {
        clearTimeout(_settleTimer);
        _settleTimer = null;
      }
    };

    const markAdUrl = (rawUrl, reason = 'ad') => {
      if (!rawUrl) return;
      const resolved = resolveCapturedUrlAgainstPage(rawUrl, pageUrl) || rawUrl;
      blockedAdUrls.add(rawUrl);
      blockedAdUrls.add(resolved);
      capturedUrls.delete(rawUrl);
      capturedUrls.delete(resolved);
      capturedNormalized.delete(normalizeForDedup(rawUrl));
      capturedNormalized.delete(normalizeForDedup(resolved));
      setUrlContext(resolved, { isAd: true, adReason: reason });
      recomputeBestCapturedScore();
    };

    const onMediaCaptured = (url, context = {}) => {
      const resolved = resolveCapturedUrlAgainstPage(url, pageUrl) || url;
      const mergedCtx = buildEnrichedContext(resolved, {
        ...context,
        pageUrl: context.pageUrl || pageUrl,
        sourceUrl: context.sourceUrl || urlFrameOrigin.get(url) || urlFrameOrigin.get(resolved) || pageUrl,
      });
      if (mergedCtx.isAd || blockedAdUrls.has(url) || blockedAdUrls.has(resolved)) {
        return;
      }
      mediaCaptureCount++;
      const evalRes = evaluateCandidate(url, mergedCtx);
      const score = evalRes.score;

      // Expand multi-resolution CDN manifests/renditions if present
      if (!mergedCtx.fromMultiExpansion && url.includes('multi=')) {
        const siblings = expandMultiQualityUrls(url);
        for (const sib of siblings) {
          if (addCapturedUrl(sib.url)) {
            const origHeaders = capturedRequestHeaders.get(url);
            if (origHeaders) capturedRequestHeaders.set(sib.url, { ...origHeaders });
            const origFrame = urlFrameOrigin.get(url);
            if (origFrame) urlFrameOrigin.set(sib.url, origFrame);
            setUrlContext(sib.url, {
              ...mergedCtx,
              confirmedByContentType: true,
              fromMultiExpansion: true,
              source: 'multi-expansion',
              parentUrl: url
            });
            onMediaCaptured(sib.url, urlContext.get(sib.url));
          }
        }
      }

      const readiness = evaluateSettleReadiness(evalRes, mergedCtx, pageExpectation);
      if (!readiness.allowSettle || score < MIN_SETTLE_SCORE) {
        console.log(`[PLAYWRIGHT][HOLD-SETTLE] score=${score} tier=${evalRes.tier} reason=${readiness.reason} url=${url.substring(0, 100)}`);
        return;
      }

      if (bestCapturedScore >= HIGH_CONF_SCORE && score < HIGH_CONF_SCORE) return;
      if (mediaCaptureCount > FLOOD_THRESHOLD && score <= bestCapturedScore) return;
      if (score > bestCapturedScore) bestCapturedScore = score;

      scheduleSettle(readiness.delayMs);
    };

    /* ── Media-URL checker (REFINED) ───────────────────────────── */
    const isMediaUrl = (url) => {
      const lower = String(url || '').toLowerCase();

      // Skip blobs, data URIs
      if (RE_BLOB_DATA.test(lower)) return false;
      // Skip static assets (JS, CSS, fonts, images)
      if (RE_STATIC_ASSET.test(lower)) return false;
      // NEW: Skip page URLs
      if (isLikelyPageUrl(url)) return false;

      if (DOWNLOAD_PATH_PATTERNS.some((pattern) => pattern.test(lower))) return true;

      // Layer 1: Extension match
      if (RE_MEDIA_EXT.test(lower)) return true;
      // Layer 2: Media path keywords
      if (RE_MEDIA_PATH.test(lower)) return true;
      // Layer 3: Provider-specific (generic hook)
      if (providerRegistry?.shouldCaptureUrl?.({ pageUrl, url })) return true;
      // Layer 4: CDN hostname + media-serve path pattern
      const hostname = extractHostname(url);
      if (isCdnHostname(hostname) && isMediaServePath(url)) return true;
      // Layer 5: URL has video-related query parameters
      try {
        const u = new URL(url);
        if (u.searchParams.has('mime') && u.searchParams.get('mime').startsWith('video/')) return true;
        if (u.searchParams.has('type') && /^video\//i.test(u.searchParams.get('type'))) return true;
        if (u.searchParams.has('format') && /^(mp4|webm|hls|dash|m3u8|mpd)$/i.test(u.searchParams.get('format'))) return true;
      } catch { }
      return false;
    };

    /** NEW: Comprehensive validation before accepting a URL from any source.
     *  This runs AFTER isMediaUrl and provides a second layer of filtering
     *  to reject URLs that passed basic detection but are actually junk. */
    const shouldAcceptCapturedUrl = (url, source = 'unknown') => {
      if (!url) return false;
      const resolved = resolveCapturedUrlAgainstPage(url, pageUrl);
      if (blockedAdUrls.has(url) || (resolved && blockedAdUrls.has(resolved))) return false;
      if (urlContext.get(url)?.isAd || (resolved && urlContext.get(resolved)?.isAd)) return false;
      if (RE_BLANK_MP4.test(url)) return false;
      if (isTemplatePlaceholderMp4Url(url)) return false;
      if (isTemplateMediaUrl(url)) return false;
      if (isLikelyAdUrl(url)) return false;
      if (adBlockManager?.isPotentialAdMedia({
        url,
        pageUrl,
        sourceUrl: urlFrameOrigin.get(url) || pageUrl
      })) return false;
      if (isLikelyPageUrl(url)) return false;
      // Reject webpage /download/<res> HTML gates unless on a genuine media CDN host
      if (/\/download\/(?:\d{3,4}p|4k|hd|sd|mp4)?\/?(?:\?|$)/i.test(url) && !isCdnHostname(extractHostname(url))) {
        return false;
      }
      if (DOWNLOAD_PATH_PATTERNS.some((pattern) => pattern.test(url))) return true;
      // For DOM-DISCOVER source, be stricter
      if (source === 'dom-discover') {
        if (RE_STATIC_ASSET.test(url)) return false;
        // Require either media extension or strong CDN+path signal
        const hostname = extractHostname(url);
        const isKnownMediaNode = isCdnHostname(hostname) && !RE_ANALYTICS_HOSTNAME.test(hostname);
        if (!isMediaUrl(url) && !isKnownMediaNode) return false;

        // If it looks like a v/view/download link on a CDN, it's likely the stream
        if (isKnownMediaNode && /\/(?:v|view|download)\//i.test(url)) return true;
      }

      // Special case: if it's on a known media subdomain and has a v/view/download keyword, accept it
      if (isCdnHostname(extractHostname(url)) && /\/(?:v|view|download)\//i.test(url)) return true;
      return true;
    };

    /* ── DOM polling helper ──────────────────────────── */
    const pollDom = async (page) => {
      try {
        // Get in-page captured URLs from our injected interceptors
        // Also scan inline script content for ClearKey DRM patterns
        const intercepted = await page.evaluate(() => {
          const result = {
            mutationUrls: (window.__capturedMediaUrls || []).splice(0),
            fetchUrls: (window.__interceptedMediaFetches || []).splice(0),
            drmKeys: window.__aetherDrmKeys || null,
            drmConfig: window.__aetherDrmConfig || null
          };

          // If hooks didn't capture DRM keys, scan script content directly
          if (!result.drmKeys || !result.drmConfig) {
            try {
              const scripts = document.querySelectorAll('script:not([src])');
              for (const script of scripts) {
                const text = script.textContent || '';
                if (!text) continue;
                // Pattern 1: clearKeys: { 'hexKid': 'hexKey' } or clearKeys: { "hexKid": "hexKey" }
                if (!result.drmKeys) {
                  const ckMatch = text.match(/clearKeys\s*:\s*\{([^}]+)\}/i);
                  if (ckMatch) {
                    const inner = ckMatch[1];
                    const pairs = {};
                    const pairRe = /['"]([0-9a-fA-F]{16,64})['"]\s*:\s*['"]([0-9a-fA-F]{16,64})['"]/g;
                    let m;
                    while ((m = pairRe.exec(inner)) !== null) {
                      pairs[m[1]] = m[2];
                    }
                    if (Object.keys(pairs).length > 0) {
                      result.drmKeys = pairs;
                      window.__aetherDrmKeys = pairs;
                      console.log('[PLAYWRIGHT] Extracted DRM ClearKeys from script content:', JSON.stringify(pairs));
                    }
                  }
                }
                // Pattern 2: Widevine / PlayReady license servers in inline scripts
                if (!result.drmConfig) {
                  const srvMatch = text.match(/servers\s*:\s*\{([^}]+)\}/i);
                  if (srvMatch) {
                    const inner = srvMatch[1];
                    const servers = {};
                    const wv = inner.match(/['"]com\.widevine\.alpha['"]\s*:\s*['"](https?:\/\/[^'"]+)['"]/i);
                    const pr = inner.match(/['"]com\.microsoft\.playready['"]\s*:\s*['"](https?:\/\/[^'"]+)['"]/i);
                    if (wv) servers['com.widevine.alpha'] = wv[1];
                    if (pr) servers['com.microsoft.playready'] = pr[1];
                    if (Object.keys(servers).length > 0) {
                      result.drmConfig = {
                        scheme: servers['com.widevine.alpha'] ? 'widevine' : 'playready',
                        servers,
                      };
                      window.__aetherDrmConfig = result.drmConfig;
                    }
                  }
                }
              }
            } catch (e) {
              // Script scanning failed, non-fatal
            }
          }

          // Polling-based shaka hook: if shaka.Player exists but hooks didn't fire
          if (!result.drmKeys || !result.drmConfig) {
            try {
              if (typeof shaka !== 'undefined' && shaka && shaka.Player && shaka.Player.prototype) {
                const videos = document.querySelectorAll('video');
                for (const v of videos) {
                  const p = v['shaka.Player'];
                  if (p && typeof p.getConfiguration === 'function') {
                    const config = p.getConfiguration();
                    if (config && config.drm) {
                      if (!result.drmKeys && config.drm.clearKeys && Object.keys(config.drm.clearKeys).length > 0) {
                        result.drmKeys = config.drm.clearKeys;
                        window.__aetherDrmKeys = config.drm.clearKeys;
                        console.log('[PLAYWRIGHT] Extracted DRM ClearKeys from shaka player instance:', JSON.stringify(config.drm.clearKeys));
                      }
                      if (!result.drmConfig && config.drm.servers && Object.keys(config.drm.servers).length > 0) {
                        const servers = {};
                        for (const [ks, url] of Object.entries(config.drm.servers)) {
                          if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
                            servers[ks] = url;
                          }
                        }
                        if (Object.keys(servers).length > 0) {
                          result.drmConfig = {
                            scheme: servers['com.widevine.alpha'] ? 'widevine' : servers['com.microsoft.playready'] ? 'playready' : 'auto',
                            servers,
                          };
                          window.__aetherDrmConfig = result.drmConfig;
                        }
                      }
                    }
                    if (result.drmKeys || result.drmConfig) break;
                  }
                }
              }
            } catch (e) {
              // Shaka polling failed, non-fatal
            }
          }

          return result;
        }).catch(() => ({ mutationUrls: [], fetchUrls: [], drmKeys: null, drmConfig: null }));

        // Also drain captured URLs from child frames (cross-origin iframes).
        // addInitScript injects interceptors into ALL frames via
        // Page.addScriptToEvaluateOnNewDocument, but page.evaluate() only
        // reads the main frame. We must read child frames separately.
        for (const frame of page.frames()) {
          if (frame === page.mainFrame()) continue;
          try {
            const frameUrl = frame.url();
            const frameIntercepted = await Promise.race([
              frame.evaluate(() => {
                const r = {
                  mutationUrls: (window.__capturedMediaUrls || []).splice(0),
                  fetchUrls: (window.__interceptedMediaFetches || []).splice(0),
                  drmKeys: window.__aetherDrmKeys || null
                };
                // Scan iframe global playlist and player objects
                try {
                  const pl = window.playlist || window.jwPlaylist || window.jwconfig;
                  if (pl) {
                    const collect = (item) => {
                      if (!item) return;
                      if (Array.isArray(item)) item.forEach(collect);
                      else if (typeof item === 'object') {
                        const direct = item.file || item.src || item.url || item.streamUrl || item.videoUrl;
                        if (direct && typeof direct === 'string' && direct.startsWith('http') && !r.mutationUrls.includes(direct)) {
                          r.mutationUrls.push(direct);
                        }
                        if (item.sources) collect(item.sources);
                        if (item.allSources) collect(item.allSources);
                        if (item.playlist) collect(item.playlist);
                      }
                    };
                    collect(pl);
                  }
                } catch (e) { }

                // Scan inline scripts in iframe for ClearKey patterns and media URLs
                if (!r.drmKeys) {
                  try {
                    const scripts = document.querySelectorAll('script:not([src])');
                    for (const script of scripts) {
                      const text = script.textContent || '';
                      const ckMatch = text.match(/clearKeys\s*:\s*\{([^}]+)\}/i);
                      if (ckMatch) {
                        const inner = ckMatch[1];
                        const pairs = {};
                        const pairRe = /['"]([0-9a-fA-F]{16,64})['"]\s*:\s*['"]([0-9a-fA-F]{16,64})['"]/g;
                        let m;
                        while ((m = pairRe.exec(inner)) !== null) { pairs[m[1]] = m[2]; }
                        if (Object.keys(pairs).length > 0) {
                          r.drmKeys = pairs;
                          window.__aetherDrmKeys = pairs;
                          console.log('[PLAYWRIGHT] Extracted DRM ClearKeys from iframe script:', JSON.stringify(pairs));
                          break;
                        }
                      }
                    }
                  } catch (e) { }
                }
                return r;
              }),
              new Promise(r => setTimeout(() => r({ mutationUrls: [], fetchUrls: [], drmKeys: null }), 1000))
            ]).catch(() => ({ mutationUrls: [], fetchUrls: [], drmKeys: null }));
            if (frameIntercepted.mutationUrls.length > 0 || frameIntercepted.fetchUrls.length > 0) {
              console.log(`[PLAYWRIGHT][IFRAME-DRAIN] Frame ${frameUrl}: ${frameIntercepted.mutationUrls.length} mutation URLs, ${frameIntercepted.fetchUrls.length} fetch URLs`);
            }
            if (frameIntercepted.drmKeys && !intercepted.drmKeys) {
              console.log(`[PLAYWRIGHT][IFRAME-DRAIN] Frame ${frameUrl}: Found DRM Keys!`);
              intercepted.drmKeys = frameIntercepted.drmKeys;
            }
            for (const mu of frameIntercepted.mutationUrls) {
              if (frameUrl && !urlFrameOrigin.has(mu)) urlFrameOrigin.set(mu, frameUrl);
            }
            for (const fu of frameIntercepted.fetchUrls) {
              if (frameUrl && !urlFrameOrigin.has(fu)) urlFrameOrigin.set(fu, frameUrl);
            }
            intercepted.mutationUrls.push(...frameIntercepted.mutationUrls);
            intercepted.fetchUrls.push(...frameIntercepted.fetchUrls);
          } catch (e) {
            console.log(`[PLAYWRIGHT][IFRAME-DRAIN] Frame access error: ${e.message}`);
          }
        }

        // Comprehensive DOM scrape
        const domResult = await page.evaluate(() => {
          const videoSrcs = [];
          const discoveredUrls = [];
          const subs = [];
          const seen = new Set();

          const videoMeta = {};
          const expectedDurationHints = [];
          const addVideo = (src, elMeta = null) => {
            if (!src || src.startsWith('blob:') || src.startsWith('data:')) return;
            try {
              if (src === window.location.href) return;
              const srcUrl = new URL(src, window.location.href);
              const pUrl = new URL(window.location.href);
              if (srcUrl.origin === pUrl.origin && srcUrl.pathname === pUrl.pathname) return;
            } catch (e) { }
            if (elMeta) {
              const prev = videoMeta[src] || {};
              videoMeta[src] = {
                duration: Number.isFinite(elMeta.duration) && elMeta.duration > 0 ? elMeta.duration : (prev.duration || 0),
                inAdContainer: Boolean(elMeta.inAdContainer || prev.inAdContainer),
                loop: Boolean(elMeta.loop || prev.loop),
                muted: Boolean(elMeta.muted || prev.muted),
                videoWidth: Math.max(Number(elMeta.videoWidth || 0), Number(prev.videoWidth || 0)),
                videoHeight: Math.max(Number(elMeta.videoHeight || 0), Number(prev.videoHeight || 0)),
              };
            }
            if (seen.has(src)) return;
            seen.add(src);
            videoSrcs.push(src);
            console.log('[DEBUG-pollDom] Added video src:', src);
          };
          const addDiscovered = (src, source = 'dom') => {
            if (!src || src.startsWith('blob:') || src.startsWith('data:') || seen.has(src)) return;
            seen.add(src);
            discoveredUrls.push({ url: src, source });
          };

          /* ── 1. Native <video> / <source> elements ── */
          document.querySelectorAll('video').forEach(v => {
            const vCls = String(v.className || '') + ' ' + String(v.id || '') + ' ' +
              String(v.parentElement?.className || '') + ' ' + String(v.parentElement?.id || '');
            const inAdContainer = /(?:^|[\s_-])(?:ad-container|ad-overlay|jw-ad|jw-ima|vjs-ad|vjs-ima|fp-ad|fp-ima|preroll|ima-ad)(?:$|[\s_-])/i.test(vCls);
            const meta = {
              duration: v.duration || 0,
              inAdContainer,
              loop: Boolean(v.loop),
              muted: Boolean(v.muted),
              videoWidth: Number(v.videoWidth || 0),
              videoHeight: Number(v.videoHeight || 0),
            };
            addVideo(v.currentSrc || v.src, meta);
            if (v.src) addVideo(v.src, meta);
            ['data-src', 'data-video-src', 'data-url', 'data-file',
              'data-stream-url', 'data-hls', 'data-dash', 'data-mp4'].forEach(attr => {
                const val = v.getAttribute(attr);
                if (val) addVideo(val, meta);
              });
            v.querySelectorAll('source').forEach(src => {
              if (src.src) addVideo(src.src, meta);
              const dataSrc = src.getAttribute('data-src');
              if (dataSrc) addVideo(dataSrc, meta);
            });
          });

          /* ── 2. <track> elements (subtitles) ── */
          document.querySelectorAll('track').forEach(t => {
            if (t.src) subs.push({
              src: t.src, srclang: t.srclang || '', label: t.label || '', kind: t.kind || 'subtitles'
            });
          });

          /* ── 3. <meta> tags (og:video, twitter:player) ── */
          const metaSelectors = [
            'meta[property="og:video"]', 'meta[property="og:video:url"]',
            'meta[property="og:video:secure_url"]', 'meta[name="twitter:player:stream"]',
            'meta[itemprop="contentUrl"]', 'meta[itemprop="embedUrl"]'
          ];
          metaSelectors.forEach(sel => {
            document.querySelectorAll(sel).forEach(el => {
              const content = el.getAttribute('content');
              if (content && content.startsWith('http')) addDiscovered(content, 'meta');
            });
          });

          /* ── 4. Data attributes on any element ── */
          const dataAttrs = [
            'data-video-url', 'data-video-src', 'data-src', 'data-stream-url',
            'data-file-url', 'data-media-url', 'data-hls-url', 'data-dash-url',
            'data-mp4-url', 'data-source', 'data-video', 'data-hls', 'data-dash'
          ];
          dataAttrs.forEach(attr => {
            document.querySelectorAll(`[${attr}]`).forEach(el => {
              const val = el.getAttribute(attr);
              if (val && val.startsWith('http')) addDiscovered(val, 'data-attr');
            });
          });

          /* ── 4.5. Preloaded media/manifests via <link> ── */
          document.querySelectorAll('link[href]').forEach((el) => {
            const href = el.getAttribute('href') || '';
            const rel = String(el.getAttribute('rel') || '').toLowerCase();
            const asValue = String(el.getAttribute('as') || '').toLowerCase();
            const typeValue = String(el.getAttribute('type') || '').toLowerCase();
            if (!href) return;
            const looksMedia = /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:$|\?|#)/i.test(href) || /mpegurl|dash\+xml|video\//i.test(typeValue);
            if (!looksMedia) return;
            if (rel.includes('preload') || rel.includes('prefetch') || asValue === 'fetch' || asValue === 'video') {
              const finalHref = href.startsWith('//') ? window.location.protocol + href : href;
              if (finalHref.startsWith('http')) addDiscovered(finalHref, 'preload');
            }
          });

          /* ── 5. Schema.org / JSON-LD structured data ── */
          document.querySelectorAll('script[type="application/ld+json"]').forEach(el => {
            try {
              const data = JSON.parse(el.textContent);
              const extractMediaUrls = (obj, depth = 0) => {
                if (!obj || typeof obj !== 'object' || depth > 6) return;
                if (Array.isArray(obj)) {
                  obj.forEach(item => extractMediaUrls(item, depth + 1));
                  return;
                }
                const type = obj['@type'] || '';
                if (typeof type === 'string' && /video|media/i.test(type)) {
                  if (obj.duration) expectedDurationHints.push(String(obj.duration));
                  for (const [, val] of Object.entries(obj)) {
                    if (typeof val === 'string' && val.startsWith('http')) {
                      if (/\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:$|\?|#)/i.test(val)) {
                        addDiscovered(val, 'jsonld');
                      }
                    }
                  }
                }
                const mediaProps = ['contentUrl', 'embedUrl', 'url', 'sourceUrl', 'videoUrl', 'streamUrl'];
                for (const prop of mediaProps) {
                  const val = obj[prop];
                  if (typeof val === 'string' && val.startsWith('http') && /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:$|\?|#)/i.test(val)) {
                    addDiscovered(val, 'jsonld');
                  }
                }
                Object.values(obj).forEach(v => extractMediaUrls(v, depth + 1));
              };
              extractMediaUrls(data, 0);
            } catch { }
          });

          /* ── 6. Download / direct links ── */
          const downloadSelectors = [
            'a[download]',
            'a[href*="download"]',
            'a[href*="/dload/"]',
            'a[href*="/dl/"]',
            'a[href*="/get/"]',
            'a[href*="/file/"]',
            'a[href*="/stream/"]',
            'a[class*="download"]'
          ];
          document.querySelectorAll(downloadSelectors.join(',')).forEach(a => {
            if (a.href && a.href.startsWith('http')) addDiscovered(a.href, 'download');
          });

          // Additional generic direct media links
          document.querySelectorAll('a[href]').forEach(a => {
            const href = a.getAttribute('href');
            if (href && /\.(mp4|webm|mkv|m3u8|mpd)(?:\?|$)/i.test(href)) {
              if (a.href && a.href.startsWith('http')) addDiscovered(a.href, 'a-media-link');
            }
          });

          // Noscript tag fallbacks (common on tube sites for no-JS/direct playback)
          document.querySelectorAll('noscript').forEach(el => {
            const content = el.textContent || el.innerHTML || '';
            if (!content) return;
            const srcMatch = content.match(/(?:src|href)=["']([^"']+\.(?:mp4|webm|m3u8|mpd)[^"']*)["']/gi);
            if (srcMatch) {
              srcMatch.forEach(m => {
                const url = m.replace(/^(?:src|href)=["']/, '').replace(/["']$/g, '');
                if (url.startsWith('http') || url.startsWith('//')) {
                  const finalUrl = url.startsWith('//') ? window.location.protocol + url : url;
                  addDiscovered(finalUrl, 'noscript');
                }
              });
            }
          });

          /* ── 7. Inline <script> text mining (ENHANCED) ── */
          document.querySelectorAll('script:not([src])').forEach(el => {
            const text = el.textContent || '';
            if (text.length > 3000000) return; // Increased to 3MB to catch large state objects
            // ── 7a. Direct URL pattern: HTTP links with media extensions ──
            const urlPattern = /https?:[\\\/]+[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
            let match;
            while ((match = urlPattern.exec(text)) !== null) {
              let url = match[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/\\$/g, '').replace(/["'\\,;}\]]+$/g, '');
              if (url.startsWith('http')) addDiscovered(url);
            }
            // ── 7b. Extensionless CDN-like URLs ──
            const cdnPattern = /https?:\/\/(?:cache|cdn|media|video|stream|files?|sv|node|edge)\d*\.[^\s"'<>\]}{]{20,}/gi;
            while ((match = cdnPattern.exec(text)) !== null) {
              let url = match[0].replace(/["'\\,;}\]]+$/g, '');
              if (url.startsWith('http')) addDiscovered(url);
            }

            // ── 7c. JS object literal extraction ──
            // Extract blocks assigned to variables: var x={...} / window.x={...}
            // Then mine key:value pairs where key implies media and value is a URL.
            // This captures resolution-annotated sources (e.g. "1080p":"https://...")
            // that JSON.parse would fail on because they're JS object literals, not JSON.
            try {
              const objLiteralPat = /(?:(?:var|let|const)\s+\w+|window\.\w+|\w+)\s*=\s*(\{[^{}]{15,3000}\})/g;
              let om;
              while ((om = objLiteralPat.exec(text)) !== null) {
                const block = om[1];
                if (!block.includes('http')) continue;
                // Key : "url-value" pairs
                const kvPat = /["']?([\w.$-]{1,40})["']?\s*:\s*["'](https?:[^"']{10,600})["']/g;
                let kv;
                while ((kv = kvPat.exec(block)) !== null) {
                  const key = (kv[1] || '').toLowerCase();
                  const val = kv[2];
                  if (!val || !val.startsWith('http')) continue;
                  const isMediaKey = /url|src|file|stream|hls|dash|mp4|webm|video|media|play|link|path|cdn|direct|progressive|hd|sd|4k|2k|1080|720|480|360|240|quality|resolution|format|source|alt|fallback|backup|mirror/i.test(key);
                  const isMediaVal = /\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:\/)?(?:\?|#|$)/i.test(val) ||
                    /\/(?:hls|dash|manifest|stream|video|media)\//i.test(val);
                  if (isMediaKey || isMediaVal) {
                    const cleaned = val.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/["'\\,;}\]]+$/g, '');
                    if (cleaned.startsWith('http')) addDiscovered(cleaned);
                  }
                }
              }
            } catch { }

            // ── 7d. Array of source objects: [{src:"...", type:"..."}, ...] ──
            // Captures Video.js / JW Player / custom multi-source arrays
            try {
              const srcArrayPat = /\[\s*\{[^\[\]]{10,3000}\}\s*\]/g;
              let am;
              while ((am = srcArrayPat.exec(text)) !== null) {
                const block = am[0];
                if (!block.includes('http')) continue;
                const srcKvPat = /["'](?:src|file|url|source|link)["']\s*:\s*["'](https?:[^"']{10,600})["']/gi;
                let sm;
                while ((sm = srcKvPat.exec(block)) !== null) {
                  const url = sm[1].replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
                  if (url.startsWith('http')) addDiscovered(url);
                }
              }
            } catch { }

            // ── 7e. player.src("url") / player.source("url") patterns ──
            const playerSrcPattern = /(?:player|video|media)\.(?:src|source)\s*\(\s*["'](https?:\/\/[^"']+)["']/gi;
            let psMatch;
            while ((psMatch = playerSrcPattern.exec(text)) !== null) {
              addDiscovered(psMatch[1]);
            }
          });

          /* ── 8. Global JS variables (common player configs) ── */
          // EXPANDED: includes Flash-era naming, white-label player conventions,
          // Fluid Player globals, SSR data containers, and generic wrapper names.
          const globalVars = [
            // Modern standard names
            'videoUrl', 'videoSrc', 'videoSource', 'fileStreamURL', 'streamUrl',
            'hlsUrl', 'dashUrl', 'mp4Url', 'mediaUrl', 'playbackUrl',
            'playerSrc', 'sourceUrl', 'contentUrl', 'fileUrl', 'directUrl',
            // Flash-era / legacy PHP-embed variable passing
            'flashvars', 'flashVars', 'playerVars', 'embedVars',
            'file', 'filePath', 'fileURL', 'videoFile', 'videoPath',
            'video_url', 'video_src', 'video_file', 'stream_url', 'stream_file',
            'hls_url', 'dash_url', 'mp4_url', 'webm_url',
            // White-label / generic player option objects
            'playerOptions', 'videoOptions', 'mediaOptions', 'playerSettings',
            'videoSettings', 'mediaSettings', 'playerData', 'videoData', 'mediaData',
            'initVars', 'pageVars', 'siteVars', 'appVars',
            // Fluid Player and derivatives
            'fluidPlayerOptions', 'fpConfig',
            // Other prevalent white-label globals
            'xPlayerConfig', 'myPlayerConfig', 'vConfig', 'pConfig',
            'playerSetup', 'playerInit', 'videoInit', 'mediaInit',
            'jwConfig', 'vjsConfig',
            // SSR data containers
            '__INITIAL_STATE__', '__PRELOADED_STATE__', '__APP_STATE__',
            '__SERVER_DATA__', '__data__',
            // Uppercase env-style constants sometimes set on window
            'VIDEO_URL', 'STREAM_URL', 'HLS_URL', 'MEDIA_URL',
          ];
          const dynamicGlobalVars = [];
          try {
            for (const key in window) {
              const lowerKey = key.toLowerCase();
              if (lowerKey.startsWith('flashvars') || lowerKey.startsWith('player') || lowerKey.startsWith('media') || lowerKey.startsWith('video')) {
                dynamicGlobalVars.push(key);
              }
            }
          } catch { }

          const allGlobalVars = Array.from(new Set([...globalVars, ...dynamicGlobalVars]));
          allGlobalVars.forEach(varName => {
            try {
              const val = window[varName];
              if (typeof val === 'string' && val.startsWith('http')) {
                addDiscovered(val);
              } else if (val && typeof val === 'object') {
                // Also mine object-typed globals shallowly for nested URL strings
                try {
                  const json = JSON.stringify(val).substring(0, 300000);
                  const urlPat = /https?:[\\\/]+[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
                  let m;
                  while ((m = urlPat.exec(json)) !== null) {
                    let u = m[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/["'\\,;}\]]+$/g, '');
                    if (u.startsWith('http')) addDiscovered(u);
                  }
                } catch { }
              }
            } catch { }
          });

          // Check common config objects — EXPANDED list
          const configVars = [
            // Modern SSR / framework stores
            'playerConfig', 'videoConfig', 'mediaConfig', 'embedConfig',
            '__NEXT_DATA__', '__NUXT__', '__NUXT_DATA__', '__INITIAL_DATA__',
            '__REDUX_STATE__', '__MOBX_STATE__',
            // Fluid Player specific
            'fluidPlayerConfig', 'fluidPlayerInstance',
            // Site-specific but generically named config containers
            'siteConfig', 'appConfig', 'pageConfig', 'pageData', 'initialData',
            'bootstrapData', 'serverData', 'clientData', 'renderData',
            // Shaka / THEOplayer / Bitmovin configs
            'shakaConfig', 'theoplayerConfig', 'bitmovinConfig',
            // Generic wrapper names used by white-label streaming platforms
            'playerInfo', 'videoInfo', 'mediaInfo', 'streamInfo', 'contentInfo',
            'clipInfo', 'movieInfo', 'episodeInfo',
            'playlist', 'jwPlaylist', 'jwconfig',
          ];
          configVars.forEach(varName => {
            try {
              const obj = window[varName];
              if (!obj || typeof obj !== 'object') return;
              const json = JSON.stringify(obj).substring(0, 500000);
              const urlPattern = /https?:[\\\/]+[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
              let match;
              while ((match = urlPattern.exec(json)) !== null) {
                let url = match[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/["'\\,;}\]]+$/g, '');
                if (url.startsWith('http')) addDiscovered(url);
              }
            } catch { }
          });

          /* ── 9. Player API probes ── */
          // JW Player
          try {
            const jw = typeof jwplayer === 'function' ? jwplayer() : null;
            if (jw?.getPlaylistItem) {
              const item = jw.getPlaylistItem();
              if (item?.file) addVideo(item.file);
              if (item?.sources) item.sources.forEach(s => { if (s.file) addVideo(s.file); });
              if (item?.allSources) item.allSources.forEach(s => { if (s.file) addVideo(s.file); });
              const caps = jw.getCaptionsList?.() || [];
              caps.forEach(c => {
                if (c.id && c.id !== 'off') subs.push({ src: c.id, label: c.label || '', kind: 'subtitles', srclang: '' });
              });
            }
            if (typeof jwplayer === 'function' && jwplayer.api) {
              const instances = jwplayer.api.getPlayers?.() || [];
              instances.forEach(p => {
                try {
                  const item = p.getPlaylistItem?.();
                  if (item?.file) addVideo(item.file);
                  if (item?.sources) item.sources.forEach(s => { if (s.file) addVideo(s.file); });
                } catch { }
              });
            }
          } catch { }

          // Video.js
          try {
            const players = typeof videojs === 'function' && videojs.getPlayers ? videojs.getPlayers() : null;
            if (players) Object.values(players).forEach(p => {
              try {
                const s = p?.currentSource?.()?.src || p?.src?.();
                if (s && !s.startsWith('blob:')) addVideo(s);
                const sources = p?.currentSources?.() || [];
                sources.forEach(src => {
                  if (src.src && !src.src.startsWith('blob:')) addVideo(src.src);
                });
              } catch { }
            });
          } catch { }

          // Plyr
          try {
            const plyrEl = document.querySelector('.plyr');
            const plyr = plyrEl?.plyr;
            if (plyr?.source?.sources) {
              plyr.source.sources.forEach(s => {
                if (s.src && !s.src.startsWith('blob:')) addVideo(s.src);
              });
            }
            const media = plyrEl?.querySelector('video, audio');
            if (media?.src && !media.src.startsWith('blob:')) addVideo(media.src);
            if (media?.currentSrc && !media.currentSrc.startsWith('blob:')) addVideo(media.currentSrc);
          } catch { }

          // Flowplayer / generic flowplayer-style wrappers
          try {
            document.querySelectorAll('.flowplayer').forEach(fp => {
              if (fp.player?.video?.src) addVideo(fp.player.video.src);
              if (fp.player?.video?.sources && Array.isArray(fp.player.video.sources)) {
                fp.player.video.sources.forEach(s => {
                  const src = typeof s === 'string' ? s : (s?.src || s?.url || s?.file);
                  if (src && !src.startsWith('blob:')) addVideo(src);
                });
              }
            });

            const collectFlowplayerLikeInstance = (inst) => {
              if (!inst || typeof inst !== 'object') return;
              try {
                const direct = inst.video?.src || inst.src || inst.currentSrc || inst.source?.src || inst.clip?.url;
                if (typeof direct === 'string' && direct.startsWith('http') && !direct.startsWith('blob:')) {
                  addVideo(direct);
                }
                const sources = inst.video?.sources || inst.sources || inst.source?.sources || inst.playlist || [];
                if (Array.isArray(sources)) {
                  sources.forEach(s => {
                    const src = typeof s === 'string' ? s : (s?.src || s?.url || s?.file);
                    if (src && src.startsWith('http') && !src.startsWith('blob:')) addVideo(src);
                  });
                }
              } catch { }
            };

            if (typeof window.flowplayer === 'function') {
              try {
                const fps = window.flowplayer();
                if (Array.isArray(fps)) fps.forEach(collectFlowplayerLikeInstance);
                else collectFlowplayerLikeInstance(fps);
              } catch { }
            }

            if (window.flowplayer && typeof window.flowplayer === 'object') {
              try {
                Object.values(window.flowplayer).forEach(collectFlowplayerLikeInstance);
              } catch { }
            }

            [window.player, window.fp, window.fpPlayer, window.flowplayerInstance, window.flowplayerPlayers].forEach(v => {
              if (Array.isArray(v)) v.forEach(collectFlowplayerLikeInstance);
              else collectFlowplayerLikeInstance(v);
            });
          } catch { }

          // Clappr
          try {
            if (window.player?.options?.source) addVideo(window.player.options.source);
            if (window.player?.options?.sources) {
              window.player.options.sources.forEach(s => {
                const src = typeof s === 'string' ? s : s?.src;
                if (src) addVideo(src);
              });
            }
          } catch { }

          // MediaElement.js
          try {
            document.querySelectorAll('.mejs__container').forEach(el => {
              const media = el.querySelector('video, audio');
              if (media?.src) addVideo(media.src);
              if (media?.currentSrc) addVideo(media.currentSrc);
            });
          } catch { }

          // hls.js instance
          try {
            if (window.hls?.url) addVideo(window.hls.url);
            if (window.hlsPlayer?.url) addVideo(window.hlsPlayer.url);
          } catch { }

          // dash.js instance
          try {
            if (window.dashPlayer?.getSource?.()) addVideo(window.dashPlayer.getSource());
            if (window.player?.getSource?.()) addDiscovered(window.player.getSource());
          } catch { }

          // ── Fluid Player (ADDED) ──
          // Fluid Player exposes a global array `window.fluidPlayerObjects` containing
          // all active player instances. Each instance has an internal `_options` config
          // and holds a reference to its <video> DOM element.
          try {
            const fpObjects = window.fluidPlayerObjects || window.fluidPlayers || [];
            if (Array.isArray(fpObjects)) {
              fpObjects.forEach(fp => {
                try {
                  // Direct DOM video reference
                  const vid = fp.domRef?.player || fp.videoPlayer || fp._video;
                  if (vid) {
                    if (vid.currentSrc && !vid.currentSrc.startsWith('blob:')) addVideo(vid.currentSrc);
                    if (vid.src && !vid.src.startsWith('blob:')) addVideo(vid.src);
                    vid.querySelectorAll?.('source').forEach(s => {
                      if (s.src && !s.src.startsWith('blob:')) addVideo(s.src);
                    });
                  }
                  // Internal options / config
                  const opts = fp._options || fp.options || fp.config || {};
                  const sources = opts.sources || opts.src || opts.file || opts.videoSources || [];
                  if (typeof sources === 'string' && sources.startsWith('http')) addVideo(sources);
                  if (Array.isArray(sources)) {
                    sources.forEach(s => {
                      const src = typeof s === 'string' ? s : (s?.src || s?.file || s?.url);
                      if (src && !src.startsWith('blob:')) addVideo(src);
                    });
                  }
                } catch { }
              });
            }
            // Also check the Fluid Player constructor registry on window
            if (typeof fluidPlayer !== 'undefined' && fluidPlayer.instances) {
              Object.values(fluidPlayer.instances).forEach(fp => {
                try {
                  const el = fp.domRef?.player;
                  if (el?.currentSrc && !el.currentSrc.startsWith('blob:')) addVideo(el.currentSrc);
                } catch { }
              });
            }
          } catch { }

          // ── Shaka Player ──
          try {
            const shaka = window.shakaPlayer || window.player;
            if (shaka?.getAssetUri?.()) {
              const uri = shaka.getAssetUri();
              if (uri && !uri.startsWith('blob:')) addVideo(uri);
            }
            // Shaka can also be attached to a video element
            document.querySelectorAll('video').forEach(v => {
              if (v.shakaPlayer?.getAssetUri?.()) {
                const uri = v.shakaPlayer.getAssetUri();
                if (uri && !uri.startsWith('blob:')) addVideo(uri);
              }
            });
          } catch { }

          // ── THEOplayer ──
          try {
            const theo = window.player || window.theoPlayer;
            if (theo?.source?.sources) {
              theo.source.sources.forEach(s => {
                if (s.src && !s.src.startsWith('blob:')) addVideo(s.src);
              });
            }
          } catch { }

          // ── Bitmovin Player ──
          try {
            const bitmovin = window.bitmovinPlayer || window.player;
            if (bitmovin?.getSource?.()) {
              const src = bitmovin.getSource();
              if (src?.hls) addVideo(src.hls);
              if (src?.dash) addVideo(src.dash);
              if (src?.progressive) {
                const p = src.progressive;
                if (typeof p === 'string') addVideo(p);
                else if (Array.isArray(p)) p.forEach(e => { if (e?.url) addVideo(e.url); });
              }
            }
          } catch { }

          // ── Generic: scan all named window properties for player instances ──
          // Catches custom global player handles (e.g. window.myPlayer, window.vPlayer)
          try {
            const playerNamePat = /^(?:player|vplayer|xplayer|myplayer|videoPlayer|mediaPlayer|flvPlayer|hlsPlayer|playlist|jwPlaylist|jwconfig|jwplayer)$/i;
            Object.keys(window).forEach(key => {
              if (!playerNamePat.test(key)) return;
              try {
                const inst = window[key];
                if (!inst || typeof inst !== 'object') return;
                // Try common source-getter patterns
                const src = inst.currentSrc || inst.src || inst.url || inst.file ||
                  (typeof inst.getSource === 'function' ? inst.getSource() : null) ||
                  (typeof inst.getPlaylistItem === 'function' ? inst.getPlaylistItem()?.file : null);
                if (src && typeof src === 'string' && !src.startsWith('blob:') && src.startsWith('http')) {
                  addDiscovered(src);
                }

                // Handle sources or playlist arrays (common in JS-based players)
                let items = [];
                if (Array.isArray(inst)) {
                  items = inst;
                } else {
                  // Some players have sources/playlist as property, others as a function result
                  const rawList = inst.sources || inst.playlist || inst.videoSources || inst.clip?.sources;
                  if (Array.isArray(rawList)) {
                    items = rawList;
                  } else if (typeof inst.getSources === 'function') {
                    items = inst.getSources() || [];
                  } else if (typeof inst.playlist === 'function') {
                    items = inst.playlist() || [];
                  }
                }

                if (Array.isArray(items)) {
                  items.forEach(item => {
                    if (!item) return;
                    // item could be a direct source string or an object with file/src/url
                    const u = typeof item === 'string' ? item : (item.file || item.src || item.url);
                    if (u && typeof u === 'string' && u.startsWith('http') && !u.startsWith('blob:')) {
                      addDiscovered(u);
                    }
                    // Recursive check (playlist item containing its own sources array)
                    if (item.sources && Array.isArray(item.sources)) {
                      item.sources.forEach(s => {
                        const uu = typeof s === 'string' ? s : (s.file || s.src || s.url);
                        if (uu && typeof uu === 'string' && uu.startsWith('http') && !uu.startsWith('blob:')) {
                          addDiscovered(uu);
                        }
                      });
                    }
                  });
                }
              } catch { }
            });
          } catch { }

          /* ── 10. <object> / <embed> elements ── */
          document.querySelectorAll('object[data], embed[src]').forEach(el => {
            const src = el.getAttribute('data') || el.getAttribute('src');
            if (src && src.startsWith('http')) addDiscovered(src);
          });

          /* ── 11. <iframe> sources ── */
          document.querySelectorAll('iframe').forEach(el => {
            let src = el.src;
            if (src && src.startsWith('http') && /(?:embed|video|player|watch)/i.test(src)) {
              addDiscovered(src, 'iframe-candidate');
            }
          });

          /* ── 5.5. Page ground-truth expected video duration (meta & player UI) ── */
          document.querySelectorAll('meta[property="video:duration"], meta[itemprop="duration"]').forEach(el => {
            const c = el.getAttribute('content');
            if (c) expectedDurationHints.push(String(c));
          });
          document.querySelectorAll('[class*="vjs-duration-display"], [class*="jw-text-duration"], .plyr__time--duration, .shaka-duration, .fp-duration, [data-duration]').forEach(el => {
            const cls = String(el.className || '') + ' ' + String(el.parentElement?.className || '');
            if (/ima-|preroll|ad-/i.test(cls)) return;
            const dAttr = el.getAttribute('data-duration');
            if (dAttr) expectedDurationHints.push(dAttr);
            const txt = (el.textContent || '').trim();
            if (txt && txt !== '0:00' && txt !== '00:00') expectedDurationHints.push(txt);
          });

          return { videoSrcs, videoMeta, discoveredUrls, subs, expectedDurationHints };
        });

        return {
          videoSrcs: [...(domResult.videoSrcs || []), ...(intercepted.mutationUrls || [])],
          videoMeta: domResult.videoMeta || {},
          expectedDurationHints: domResult.expectedDurationHints || [],
          discoveredUrls: [
            ...(domResult.discoveredUrls || []),
            ...((intercepted.fetchUrls || []).map((url) => ({ url, source: 'intercepted-fetch' })))
          ],
          subs: domResult.subs || [],
          drmKeys: intercepted.drmKeys || null
        };
      } catch {
        return { videoSrcs: [], videoMeta: {}, expectedDurationHints: [], discoveredUrls: [], subs: [], drmKeys: null };
      }
    };

    /* ── Deep iframe polling ─────────────────────────────────────── */
    const pollIframes = async (page) => {
      const results = [];
      try {
        const frames = page.frames();
        for (const frame of frames) {
          if (frame === page.mainFrame()) continue;
          const frameUrl = frame.url();
          try {
            const frameSrcs = await Promise.race([
              frame.evaluate(() => {
                const found = [];
                const addFound = (u) => {
                  if (u && typeof u === 'string' && u.startsWith('http') && !u.startsWith('blob:') && !u.startsWith('data:')) {
                    if (!found.includes(u)) found.push(u);
                  }
                };

                const collectFromMediaObject = (obj, depth = 0) => {
                  if (!obj || depth > 5) return;
                  if (typeof obj === 'string') {
                    if (obj.startsWith('http') && /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v)(?:\/)?(?:\?|#|$)/i.test(obj)) {
                      addFound(obj);
                    }
                    return;
                  }
                  if (Array.isArray(obj)) {
                    for (const item of obj) collectFromMediaObject(item, depth + 1);
                    return;
                  }
                  if (typeof obj === 'object') {
                    const direct = obj.file || obj.src || obj.source || obj.url || obj.streamUrl || obj.videoUrl;
                    if (direct && typeof direct === 'string') addFound(direct);
                    if (obj.sources) collectFromMediaObject(obj.sources, depth + 1);
                    if (obj.allSources) collectFromMediaObject(obj.allSources, depth + 1);
                    if (obj.playlist) collectFromMediaObject(obj.playlist, depth + 1);
                    if (obj.items) collectFromMediaObject(obj.items, depth + 1);
                  }
                };

                // 1. Native <video> and <source>
                document.querySelectorAll('video').forEach(v => {
                  try { v.muted = true; } catch { }
                  try { v.play().catch(() => { }); } catch { }
                  addFound(v.currentSrc || v.src);
                  v.querySelectorAll('source').forEach(src => addFound(src.src));
                });

                // 2. Global window player & playlist configurations
                ['playlist', 'jwPlaylist', 'jwconfig', 'player', 'playerConfig', 'sources'].forEach(key => {
                  try {
                    if (window[key]) collectFromMediaObject(window[key]);
                  } catch (e) { }
                });

                // 3. JWPlayer API
                try {
                  if (typeof jwplayer === 'function') {
                    const jw = jwplayer();
                    if (jw && typeof jw.play === 'function') {
                      try { jw.setMute(true); } catch { }
                      try { jw.play(); } catch { }
                    }
                    if (typeof jw?.getPlaylist === 'function') collectFromMediaObject(jw.getPlaylist());
                    if (typeof jw?.getPlaylistItem === 'function') collectFromMediaObject(jw.getPlaylistItem());
                    if (typeof jw?.getConfig === 'function') collectFromMediaObject(jw.getConfig());
                  }
                  if (typeof jwplayer === 'function' && jwplayer.api?.getPlayers) {
                    jwplayer.api.getPlayers().forEach(p => {
                      try {
                        if (typeof p.getPlaylist === 'function') collectFromMediaObject(p.getPlaylist());
                        if (typeof p.getPlaylistItem === 'function') collectFromMediaObject(p.getPlaylistItem());
                      } catch (e) { }
                    });
                  }
                } catch { }

                // 4. Scan inline script tags in the iframe
                try {
                  document.querySelectorAll('script:not([src])').forEach(s => {
                    const text = s.textContent || '';
                    if (text.length > 2000000) return;
                    if (!text.includes('.mp4') && !text.includes('.m3u8') && !text.includes('.mpd') &&
                      !text.includes('playlist') && !text.includes('sources')) return;
                    const urlPattern = /https?:[\\\/]+[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
                    let match;
                    while ((match = urlPattern.exec(text)) !== null) {
                      let u = match[0].replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/["'\\,;}\]]+$/g, '');
                      addFound(u);
                    }
                  });
                } catch { }

                // 5. Drain intercepted URLs from addInitScript in this frame
                try {
                  const captured = (window.__capturedMediaUrls || []).splice(0);
                  captured.forEach(addFound);
                } catch { }

                return found;
              }),
              new Promise(r => setTimeout(() => r([]), 1500))
            ]).catch(() => []);

            for (const u of frameSrcs) {
              results.push({ url: u, frameUrl });
            }
          } catch { }
        }
      } catch { }
      return results;
    };

    /* ── Play-click helper ──────────────────────────────────────── */
    // ── Specific, known-safe play button selectors (no false positives) ──
    // ═══════════════════════════════════════════════════════════════
    // TIER 1: SAFE — Framework-specific selectors.
    // These CANNOT match anything except an actual player play button.
    // Skip isLikelyPlayElement validation (too strict, not needed).
    // ═══════════════════════════════════════════════════════════════
    const PLAY_SELECTORS_SAFE = [
      // Plyr
      '.plyr__control--overlaid',
      '.plyr__poster',
      '[data-plyr="play"]',
      // JW Player
      '.jw-display-icon-container',
      '.jw-icon-display',
      // Video.js / Brightcove
      '.vjs-big-play-button',
      // Kaltura
      '.playkit-pre-playback-play-button',
      '.playkit-icon-play',
      // Wistia
      '.w-big-play-button',
      // Dailymotion
      '.PlayerPlayButton',
      // YouTube-like
      '.ytp-large-play-button',
      // MEJS
      '.mejs__overlay-play',
      // Fluid Player
      '.fluid_initial_play_button',
      '.fluid_video_wrapper',
      // Accessible ARIA (explicit, unambiguous)
      'button[aria-label="Play Video"]',
      'button[aria-label="play video"]',
      // onclick-bound (these are always intentional)
      '[onclick*="loadVideo"]',
      '[onclick*="playVideo"]',
      '[onclick*="initVideo"]',
      '[onclick*="startPlay"]',
      '[onclick*="loadPlayer"]',
      '[onclick*="setupVideo"]',
      // data-action
      '[data-action="play"]',
      '[data-cmd="play"]',
    ];

    // ═══════════════════════════════════════════════════════════════
    // TIER 2: VALIDATED — Common class names used by play buttons,
    // BUT also used by other elements. Run isLikelyPlayElement first.
    // ═══════════════════════════════════════════════════════════════
    const PLAY_SELECTORS_VALIDATED = [
      // ARIA (non-specific — "Play" alone can be on a like-toggle button)
      'button[aria-label="Play"]',
      'button[aria-label="play"]',
      '[role="button"][aria-label="Play"]',
      // Generic classes — MUST validate before clicking
      '.play-button',
      '.play-btn',
      '.btn-play',
      '.icon-play',
      '.play-pause',
      '.poster',
      '#videoPlayOverlay',
      '[id*="play"][id*="overlay" i]',
      '[id*="video"][id*="overlay" i]',
      '[class*="play"][class*="overlay" i]',
      '[class*="overlay"][class*="play" i]',
      '[class*="initial"][class*="play" i]',
      '[class*="player"][class*="overlay" i]',
      '[class*="cover"][class*="play" i]',
      '[class*="splash"][class*="play" i]',
      '[class*="start"][class*="play" i]',
      // Flowplayer
      '.fp-play',
      '.fp-ui',
      // VideoPress
      '.vp-player-ui-overlays button',
      // Wistia fallback
      '[class*="wistia"][class*="play"]',
      // Custom data attributes
      '[data-event="play"]',
      // Video.js play control (small control bar button, not big overlay)
      '.vjs-play-control',
      // Fluid Player extras
      '.fluid_initial_play',
      '.fp-controls .fp-play',
      '[class*="fluid_"][class*="play"]',
      '[class*="fluid_"][class*="overlay"]',
      '[class*="fluid_initial"]',
      // YouTube-like control bar
      '.html5-video-player .ytp-play-button',
      // Dailymotion fallback
      '[class*="playButton"]',
      // UI wrapper patterns
      '[class*="ui-wrapper"][class*="play" i]',
      // Native video element (fallback)
      'video'
    ];

    // ═══════════════════════════════════════════════════════════════
    // TIER 3: FUZZY — Wildcard substring matches.
    // Full isLikelyPlayElement + additional scoring required.
    // ═══════════════════════════════════════════════════════════════
    const PLAY_SELECTORS_FUZZY = [
      '[class*="play" i]',
      '[class*="poster" i]',
    ];

    // Combined list for iframe use (iframes are isolated so false positives are rare)
    const PLAY_SELECTORS = [...PLAY_SELECTORS_SAFE, ...PLAY_SELECTORS_VALIDATED, ...PLAY_SELECTORS_FUZZY];

    const DOWNLOAD_SELECTORS = [
      'a[download]',
      'a[href*="download"]',
      'button:has-text("Download")',
      '[class*="download"]',
      'a:has-text("Download")',
      '#downloadButton',
      '.download-btn',
      '.download-button'
    ];

    const tryClickPlay = async (page) => {
      // Brief delay to allow critical player scripts to initialize
      await new Promise(r => setTimeout(r, 200));

      // ── Helper: validate whether a generically-matched element is a real play button ──
      // Returns true if the element looks like an actual play control, false if it's
      // a like button, related video link, navigation thumbnail, action-bar icon, etc.
      const isLikelyPlayElement = async (el, sel, frame) => {
        try {
          return await frame.evaluate((element, selector) => {
            const cls = String(element.className || '').toLowerCase();
            const id = String(element.id || '').toLowerCase();
            const tag = element.tagName;
            const text = (element.textContent || '').trim().toLowerCase();
            const ariaLabel = (element.getAttribute('aria-label') || '').toLowerCase();
            const title = (element.getAttribute('title') || '').toLowerCase();
            const href = element.getAttribute('href') || '';
            const combined = cls + ' ' + id + ' ' + ariaLabel + ' ' + title;

            // ── Reject: aria-hidden decorative icon elements that are NOT play icons ──
            // <i class="mdi mdi-playlist-plus" aria-hidden="true"> matches [class*="play"]
            // because "playlist" contains "play" — but it's an "Add to playlist" icon.
            // We allow only recognised play-state icons (mdi-play, fa-play, etc.).
            const isAriaHidden = element.getAttribute('aria-hidden') === 'true';
            if (isAriaHidden && (tag === 'I' || tag === 'SVG')) {
              const isKnownPlayIcon = /\b(mdi-play(?!list|back-speed|head|bar)|fa-play(?!list)|bi-play(?!list)|icon-play(?!list)|glyphicon-play(?!list))\b/i.test(cls);
              if (!isKnownPlayIcon) return false;
            }

            // ── Reject: known non-play patterns in class/id/aria/title ──
            // Covers social actions, account actions, and playlist management.
            // "playlist" is included because mdi-playlist-plus, add_to_playlist_btn, etc.
            // all contain "play" as a substring and would otherwise slip through.
            if (/\b(like|heart|fav(?:ou?rite)?|bookmark|save|share|report|dislike|rating|vote|subscribe|follow|comment|playlist|addto|queue|watchlater|notification|bell|download|info)\b/i.test(combined)) {
              return false;
            }

            // ── Reject: navigation links to other videos ──
            if (tag === 'A' && href && !href.startsWith('#') && !href.startsWith('javascript:')) {
              if (/\/(video|watch|hentai|episode|embed|clip|series)/i.test(href)) return false;
              // SPA router links that navigate to a different pathname
              try {
                const absHref = href.startsWith('http') ? href : (window.location.origin + href);
                const hrefUrl = new URL(absHref);
                if (hrefUrl.pathname !== window.location.pathname &&
                  /\/(video|watch|hentai|episode|embed|clip|series|anime|movie|show)/i.test(hrefUrl.pathname)) {
                  return false;
                }
              } catch { }
            }

            // ── Reject: related/sidebar/recommendation thumbnails or ad overlays ──
            if (/\b(related|sidebar|recommend|playlist-item|thumbnail|suggestion|next-video|up-next|card|series|episode-list|queue-item|ad-overlay|preroll|ima-ad|vjs-ad|jw-ad|popunder|sponsored)\b/i.test(cls + ' ' + id)) {
              return false;
            }
            if (tag === 'A' && href && /(?:exoclick|tsyndicate|trafficjunky|juicyads|popads|popcash|propellerads|doubleclick|a-ads)/i.test(href)) {
              return false;
            }

            // ── Reject: clear non-play text content ──
            const shortText = text.substring(0, 30).trim();
            if (/^(like|save|share|report|download|info|mp4|subscribe|follow|add|queue)$/i.test(shortText)) {
              return false;
            }

            // ── Reject: element lives inside an action bar / toolbar / social group ──
            // Walk up the DOM tree (5 levels) looking for containers that are clearly
            // not part of the player's overlay stack.
            let ancestor = element.parentElement;
            let ancestorDepth = 0;
            while (ancestor && ancestorDepth < 8) {
              const aCls = String(ancestor.className || '').toLowerCase();
              const aId = String(ancestor.id || '').toLowerCase();
              if (/\b(action[-_]?bar|toolbar|controls[-_]?bar|social|button[-_]?group|btn[-_]?group|like[-_]?bar|comment[-_]?bar|playlist|queue|add[-_]?to|hvpab)\b/i.test(aCls + ' ' + aId)) {
                return false;
              }
              ancestor = ancestor.parentElement;
              ancestorDepth++;
            }

            const rect = element.getBoundingClientRect();

            // ── Poster-specific size guard ──
            // [class*="poster"] can match small thumbnail images in sidebar playlists.
            // A real play-trigger poster must cover a significant area of the viewport.
            if (selector.includes('poster')) {
              const minWidth = Math.max(200, window.innerWidth * 0.25);
              if (rect.width < minWidth || rect.height < 80) return false;
            }

            // ── Reject: tiny elements that aren't the main play button ──
            // Real "big" play overlays are at least 30×30 px (Plyr=60, JW=54, vjs=80)
            if (rect.width < 30 || rect.height < 30) return false;

            // ── Reject: IMG tags — images are thumbnails, never play buttons ──
            if (tag === 'IMG') return false;

            // ── Proximity check: element must be inside or overlapping a video/player container ──
            // NOTE: <iframe> is intentionally excluded here — we don't want elements that
            // merely overlap an iframe's screen area to pass as "near player". Player iframes
            // are already handled in Phase 1, before this validation runs.
            // Also exclude player containers whose name contains "playlist" to avoid the
            // [class*="player"] selector matching, e.g., a playlist panel container.
            const playerContainers = document.querySelectorAll(
              'video, [class*="player" i]:not([class*="playlist" i]), [id*="player" i]:not([id*="playlist" i]), ' +
              '[class*="video-container" i], [class*="video-wrapper" i], [class*="video_wrapper" i], [class*="video-player" i]'
            );

            // Primary: DOM-tree containment (most reliable — no false positives from layout overlap)
            let inPlayerTree = false;
            for (const pc of playerContainers) {
              if (pc === element || pc.contains(element) || element.contains(pc)) {
                inPlayerTree = true;
                break;
              }
            }

            if (!inPlayerTree) {
              // Secondary: bounding-rect overlap (needed when element is a sibling overlay,
              // e.g. an absolutely-positioned play button sitting on top of the video)
              let nearPlayer = false;
              for (const pc of playerContainers) {
                const pcRect = pc.getBoundingClientRect();
                if (pcRect.width <= 0 || pcRect.height <= 0) continue;
                if (rect.left < pcRect.right && rect.right > pcRect.left &&
                  rect.top < pcRect.bottom && rect.bottom > pcRect.top) {
                  nearPlayer = true;
                  break;
                }
              }

              if (!nearPlayer && rect.top > 0) {
                // Not in or near any player — only allow if element is large enough
                // to plausibly be a full-page overlay or the player itself
                if (rect.width < 200 || rect.height < 100) return false;
              }
            }

            return true;
          }, element, sel).catch(() => true); // If evaluation fails, allow the click
        } catch {
          return true; // On error, default to allowing click
        }
      };

      // ── Helper: attempt native coordinate click on an element ──
      const doNativeClick = async (page, el, sel, attempt, isVisible) => {
        const box = await el.boundingBox().catch(() => null);
        if (!box || box.width <= 10 || box.height <= 10) return false;
        if (box.y > 1200) {
          console.log('[PLAYWRIGHT] Skipped out-of-bounds match: ' + sel + ' @ Y=' + box.y);
          return false;
        }
        try {
          // §3.5 — Human-like micro-jitter on coordinates
          const x = box.x + box.width / 2 + (Math.random() - 0.5) * 4;
          const y = box.y + box.height / 2 + (Math.random() - 0.5) * 4;
          // Defang transparent click-hijacking overlays above (x, y) before clicking play
          await page.evaluate(({ cx, cy }) => {
            try {
              for (let pass = 0; pass < 3; pass++) {
                const top = document.elementFromPoint(cx, cy);
                if (!top || top === document.body || top === document.documentElement) break;
                const tag = top.tagName;
                const cls = String(top.className || '') + ' ' + String(top.id || '');
                const st = window.getComputedStyle(top);
                const z = parseInt(st.zIndex, 10) || 0;
                const isAdHref = tag === 'A' && top.href && /(?:exoclick|tsyndicate|trafficjunky|juicyads|popads|popcash|doubleclick|adserver)/i.test(top.href);
                const isTransparentShield = (tag === 'DIV' || tag === 'A') && parseFloat(st.opacity) === 0 && (st.position === 'fixed' || st.position === 'absolute') && z >= 50;
                const isAdCls = /(?:ad-overlay|popup-ad|popunder|click-overlay)/i.test(cls);
                if (isAdHref || isTransparentShield || isAdCls) {
                  top.style.setProperty('pointer-events', 'none', 'important');
                  top.style.setProperty('display', 'none', 'important');
                  continue;
                }
                break;
              }
            } catch { }
          }, { cx: x, cy: y }).catch(() => { });
          await page.mouse.move(x, y, { steps: 5 + Math.floor(Math.random() * 5) });
          await new Promise(r => setTimeout(r, 40 + Math.random() * 60));
          await page.mouse.down();
          await new Promise(r => setTimeout(r, 30 + Math.random() * 50));
          await page.mouse.up();
          console.log('[PLAYWRIGHT] Native coordinate click: ' + sel + ' @ ' + x + ',' + y + ' (attempt ' + (attempt + 1) + ', visible=' + isVisible + ')');
          return true;
        } catch (err) {
          await el.click({ timeout: 2000, force: true, noWaitAfter: true }).catch(async () => {
            await el.evaluate(e => e.click()).catch(() => { });
          });
          console.log('[PLAYWRIGHT] Synthetic click fallback: ' + sel + ' (attempt ' + (attempt + 1) + ', visible=' + isVisible + ')');
          return true;
        }
      };

      // ── Helper: snapshot initial URL for navigation guard ──
      const initialUrl = page.url();

      // ── Helper: detect if a click caused SPA navigation (Bug F fix) ──
      const checkNavigation = async () => {
        await new Promise(r => setTimeout(r, 150));  // brief settle
        const currentUrl = page.url();
        if (currentUrl !== initialUrl && !currentUrl.startsWith('about:')) {
          console.log('[PLAYWRIGHT][NAV-GUARD] Page navigated after click! '
            + initialUrl + ' -> ' + currentUrl + ' — going back');
          try {
            await page.goBack({ timeout: 5000, waitUntil: 'domcontentloaded' });
          } catch { }
          return true;  // navigated = bad click
        }
        return false;
      };

      // ── Helper: confirm video actually started after a click (Bug E fix) ──
      const waitForVideoActivity = async (timeoutMs = 3000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          // 1. Check bestCapturedScore — media URL captured means network fired
          if (bestCapturedScore > 0) return true;

          // 2. Check video element state
          const state = await page.evaluate(() => {
            const v = document.querySelector('video');
            if (!v) return null;
            return {
              currentSrc: v.currentSrc || v.src || '',
              readyState: v.readyState,
              networkState: v.networkState,
              paused: v.paused,
              duration: v.duration || 0,
            };
          }).catch(() => null);

          if (state) {
            if (state.currentSrc && !state.currentSrc.includes('blob:')) return true;
            if (state.networkState === 2) return true;
            if (state.readyState > 0) return true;
            if (state.duration > 0 && !state.paused) return true;
          }

          // 3. Check iframes for video activity too
          const frames = page.frames().filter(f => f !== page.mainFrame());
          for (const frame of frames) {
            const frameState = await frame.evaluate(() => {
              const v = document.querySelector('video');
              if (!v) return null;
              return { currentSrc: v.currentSrc || v.src || '', networkState: v.networkState };
            }).catch(() => null);

            if (frameState?.currentSrc || frameState?.networkState === 2) return true;
          }

          await new Promise(r => setTimeout(r, 300));
        }
        return false;
      };

      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, 800));
        let clicked = false;

        // Scroll video into view
        await page.evaluate(() => {
          try {
            const video = document.querySelector('video');
            if (video) video.scrollIntoView({ block: 'center', inline: 'center' });
          } catch { }
        }).catch(() => { });

        // ── Detect player iframes ──
        // Player iframes are tried FIRST so we never accidentally click a social button
        // in the main frame when the actual play button lives inside an embedded player.
        //
        // Two-pass detection:
        //   Pass A – URL-based: frame URL contains player/embed/video/watch keywords.
        //   Pass B – DOM-based: <iframe> element attributes (src/class/id) look like a
        //            player even if the frame URL is about:blank or hasn't navigated yet.
        const frames = page.frames();
        const childFrames = frames.filter(f => f !== page.mainFrame());

        // Pass A: URL-based detection
        const playerIframesByUrl = new Set(childFrames.filter(f => {
          const url = f.url();
          if (!url || url === 'about:blank') return false;
          return /player|embed|video|watch|\.m3u8|\.mp4/i.test(url) &&
            !/ads?[./]|doubleclick|googlesyndication|adserver|tracker|analytics|consent|captcha/i.test(url);
        }));

        // Pass B: DOM-based detection (catches same-origin or lazy-loaded iframes)
        const domPlayerIframeSrcs = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('iframe')).filter(f => {
            const src = (f.src || f.getAttribute('src') || '').toLowerCase();
            const cls = (f.className || '').toLowerCase();
            const id = (f.id || '').toLowerCase();
            return /player|embed|video|watch/i.test(src + ' ' + cls + ' ' + id) &&
              !/ads?[./]|doubleclick|googlesyndication|adserver/i.test(src);
          }).map(f => f.src || '');
        }).catch(() => []);

        for (const src of domPlayerIframeSrcs) {
          const match = childFrames.find(f => f.url() === src);
          if (match) playerIframesByUrl.add(match);
        }

        const playerIframes = [...playerIframesByUrl];
        const nonPlayerIframes = childFrames.filter(f => !playerIframesByUrl.has(f));
        console.log('[PLAYWRIGHT][IFRAME-DEBUG] Found ' + childFrames.length + ' child frame(s) (' + playerIframes.length + ' player-like): ' + childFrames.map(f => f.url()).join(', '));

        // ── Phase 1: Try player iframes FIRST (highest priority when present) ──
        for (const frame of playerIframes) {
          try {
            // Find the first matching selector across specific + generic lists.
            // Specific selectors are safe to click immediately; generic ones are validated.
            const matchingSel = await Promise.race([
              frame.evaluate((selectors) => {
                for (const sel of selectors) {
                  if (document.querySelector(sel)) return sel;
                }
                return null;
              }, PLAY_SELECTORS),
              new Promise(r => setTimeout(() => r('TIMEOUT'), 500))
            ]).catch(() => null);

            if (matchingSel === 'TIMEOUT') {
              console.log('[PLAYWRIGHT][IFRAME-DEBUG] Player iframe unresponsive, skipping...');
              continue;
            }

            // Verify the frame actually contains a video player, not just matches keywords
            const frameHasPlayer = await Promise.race([
              frame.evaluate(() => {
                return !!(
                  document.querySelector('video') ||
                  typeof jwplayer === 'function' ||
                  typeof videojs !== 'undefined' ||
                  document.querySelector('.plyr, .jw-player, .vjs-player, [class*="player"]')
                );
              }),
              new Promise(r => setTimeout(() => r(false), 800))
            ]).catch(() => false);

            if (!frameHasPlayer) {
              console.log('[PLAYWRIGHT][IFRAME] No player detected in frame, skipping: ' + frame.url());
              continue;
            }

            if (matchingSel) {
              // For generic selectors inside the iframe, apply the same element
              // validation used for the main frame — player iframes can also contain
              // action bars (e.g. YouTube-like like/subscribe buttons alongside the video).
              const isGenericInFrame = PLAY_SELECTORS_FUZZY.includes(matchingSel);
              const candidates = isGenericInFrame
                ? await frame.$$(matchingSel).catch(() => [])
                : [await frame.$(matchingSel).catch(() => null)].filter(Boolean);

              let validEl = null;
              for (const candidate of candidates) {
                if (!candidate) continue;
                const valid = isGenericInFrame ? await isLikelyPlayElement(candidate, matchingSel, frame) : true;
                if (valid) { validEl = candidate; break; }
                const elInfo = await candidate.evaluate(e => ({ tag: e.tagName, cls: String(e.className || '').substring(0, 80) })).catch(() => ({}));
                console.log('[PLAYWRIGHT][IFRAME] Rejected generic false-positive in iframe: ' + matchingSel + ' -> ' + JSON.stringify(elInfo));
              }

              const el = validEl;
              if (el) {
                const box = await el.boundingBox().catch(() => null);
                if (box && box.width > 0 && box.height > 0) {
                  try {
                    const x = box.x + box.width / 2;
                    const y = box.y + box.height / 2;
                    await page.mouse.move(x, y, { steps: 5 });
                    await page.mouse.down();
                    await new Promise(r => setTimeout(r, 50));
                    await page.mouse.up();
                    console.log('[PLAYWRIGHT] Native coordinate click in player iframe: ' + matchingSel + ' @ ' + x + ',' + y);
                  } catch (err) {
                    await el.click({ timeout: 1500, force: true }).catch(() => { });
                    console.log('[PLAYWRIGHT] Synthetic click fallback in player iframe: ' + matchingSel);
                  }
                  clicked = true;
                }
              }
            }
          } catch { }

          // Always try programmatic play inside player iframes
          try {
            const frameSurface = await Promise.race([
              frame.evaluate(() => {
                const video = document.querySelector('video');
                if (video) {
                  try { video.muted = true; } catch { }
                  try { video.play().catch(() => { }); } catch { }
                  try { video.click(); } catch { }
                  const rect = video.getBoundingClientRect();
                  if (rect.width > 100 && rect.height > 50) {
                    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                  }
                }
                try {
                  const jw = typeof jwplayer === 'function' ? jwplayer() : null;
                  if (jw && typeof jw.play === 'function') {
                    try { jw.setMute(true); } catch { }
                    try { jw.play(); } catch { }
                  }
                } catch { }
                return null;
              }),
              new Promise(r => setTimeout(() => r(null), 1000))
            ]).catch(() => null);

            if (frameSurface) {
              try {
                await page.mouse.move(frameSurface.x, frameSurface.y, { steps: 5 });
                await page.mouse.down();
                await new Promise(r => setTimeout(r, 50));
                await page.mouse.up();
                console.log('[PLAYWRIGHT] Native coordinate click on player iframe surface @ ' + frameSurface.x + ',' + frameSurface.y);
              } catch (err) {
                console.log('[PLAYWRIGHT] Failed native click on player iframe surface:', err.message);
              }
              clicked = true;
            }
          } catch { }
        }

        // If we successfully clicked inside a player iframe, skip main frame to avoid false positives
        if (clicked && playerIframes.length > 0) {
          console.log('[PLAYWRIGHT] Player iframe click succeeded, skipping main frame selectors to avoid false positives');
          return true;
        }

        // ── Phase 2a: SAFE selectors — first match, no validation needed ──
        for (const sel of PLAY_SELECTORS_SAFE) {
          try {
            const el = await page.$(sel);
            if (!el) continue;
            const isVisible = await el.isVisible().catch(() => false);
            if (await doNativeClick(page, el, sel, attempt, isVisible)) {
              // Navigation guard
              const navigated = await checkNavigation();
              if (navigated) {
                console.log('[PLAYWRIGHT] Reverted navigation from bad SAFE click: ' + sel);
                continue;
              }
              clicked = true;
              console.log('[PLAYWRIGHT] Waiting for video activity after SAFE click: ' + sel);
              const confirmed = await waitForVideoActivity(3000);
              if (confirmed) {
                console.log('[PLAYWRIGHT] Video activity confirmed after click: ' + sel);
              } else {
                console.log('[PLAYWRIGHT] No video activity after SAFE click, continuing: ' + sel);
                clicked = false;
              }
              break;
            }
          } catch { }
        }

        // ── Phase 2b: VALIDATED selectors — validate + score before clicking ──
        if (!clicked) {
          const validCandidates = [];
          for (const sel of PLAY_SELECTORS_VALIDATED) {
            try {
              const elements = await page.$$(sel);
              for (const el of elements) {
                const box = await el.boundingBox().catch(() => null);
                if (!box || box.width <= 10 || box.height <= 10 || box.y > 1200) continue;

                const isPlay = await isLikelyPlayElement(el, sel, page);
                if (!isPlay) {
                  const info = await el.evaluate(e => ({
                    tag: e.tagName, cls: String(e.className || '').substring(0, 80)
                  })).catch(() => ({}));
                  console.log('[PLAYWRIGHT] Rejected validated false-positive: ' + sel + ' -> ' + JSON.stringify(info));
                  continue;
                }

                // Score candidates: larger + more central = better
                const vpWidth = 1280, vpHeight = 720;
                const centerX = box.x + box.width / 2;
                const centerY = box.y + box.height / 2;
                const distFromCenter = Math.sqrt(
                  Math.pow(centerX - vpWidth / 2, 2) +
                  Math.pow(centerY - vpHeight * 0.4, 2)
                );
                const area = box.width * box.height;
                let score = area / (distFromCenter + 1);

                // Boost for high-confidence indicator classes
                const cls = await el.evaluate(e => String(e.className || '').toLowerCase()).catch(() => '');
                if (/overlay|initial|splash|cover/.test(cls)) score += 50000;
                if (/poster/.test(cls) && box.width > 300) score += 30000;

                validCandidates.push({ el, sel, score, box });
              }
            } catch { }
          }

          // Sort best first and attempt
          validCandidates.sort((a, b) => b.score - a.score);
          for (const { el, sel, box } of validCandidates) {
            const isVisible = await el.isVisible().catch(() => false);
            if (await doNativeClick(page, el, sel, attempt, isVisible)) {
              const navigated = await checkNavigation();
              if (navigated) {
                console.log('[PLAYWRIGHT] Reverted navigation from bad VALIDATED click: ' + sel);
                continue;
              }
              clicked = true;
              console.log('[PLAYWRIGHT] Waiting for video activity after VALIDATED click: ' + sel);
              const confirmed = await waitForVideoActivity(3000);
              if (confirmed) {
                console.log('[PLAYWRIGHT] Video activity confirmed after VALIDATED click: ' + sel);
              } else {
                console.log('[PLAYWRIGHT] No video activity after VALIDATED click, continuing: ' + sel);
                clicked = false;
              }
              if (clicked) break;
            }
          }
        }

        // ── Phase 3: Main frame — FUZZY/broad selectors WITH validation + nav guard ──
        if (!clicked) {
          for (const sel of PLAY_SELECTORS_FUZZY) {
            try {
              const elements = await page.$$(sel);
              for (const el of elements) {
                const isVisible = await el.isVisible().catch(() => false);
                const box = await el.boundingBox().catch(() => null);
                if (!box || box.width <= 10 || box.height <= 10) continue;
                if (box.y > 1200) continue;

                const isPlay = await isLikelyPlayElement(el, sel, page);
                if (!isPlay) {
                  const elInfo = await el.evaluate(e => ({ tag: e.tagName, cls: String(e.className || '').substring(0, 80), id: e.id || '' })).catch(() => ({}));
                  console.log('[PLAYWRIGHT] Rejected false-positive fuzzy match: ' + sel + ' -> ' + JSON.stringify(elInfo));
                  continue;
                }

                if (await doNativeClick(page, el, sel, attempt, isVisible)) {
                  const navigated = await checkNavigation();
                  if (navigated) {
                    console.log('[PLAYWRIGHT] Reverted navigation from bad FUZZY click: ' + sel);
                    continue;
                  }
                  clicked = true;
                  break;
                }
              }
              if (clicked) break;
            } catch { }
          }
        }

        // ── Phase 4: Programmatic play + media surface click (main frame fallback) ──
        if (!clicked) try {
          const surface = await page.evaluate(() => {
            const candidates = Array.from(document.querySelectorAll(
              'video, [class*="player"], [class*="video"], [class*="play"], [class*="poster"], [class*="overlay"]'
            ));
            let best = null;
            let bestScore = -1;
            for (const el of candidates) {
              const rect = el.getBoundingClientRect();
              if (rect.width < 80 || rect.height < 40 || rect.top > 1000) continue;
              const style = window.getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') continue;
              // Reject non-play elements from surface scoring
              const cls = String(el.className || '').toLowerCase();
              const id = String(el.id || '').toLowerCase();
              if (/\b(like|heart|fav|favorite|bookmark|save|share|report|dislike|thumb|rating|vote|subscribe|related|sidebar|recommend)\b/i.test(cls + ' ' + id)) continue;
              let score = rect.width * rect.height;
              if (/player|video|play|poster|overlay/i.test(cls)) score += 50000;
              if (el.tagName === 'VIDEO') score += 100000;
              if (score > bestScore) {
                bestScore = score;
                best = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, tag: el.tagName, cls };
              }
            }

            const video = document.querySelector('video');
            if (video) {
              try { video.muted = true; } catch { }
              try { video.play().catch(() => { }); } catch { }
              try { video.click(); } catch { }
            }
            const globalVideoFns = [
              'loadVideo', 'playVideo', 'startVideo', 'initPlayer', 'initVideo',
              'startPlay', 'loadPlayer', 'play', 'startStream', 'loadStream',
              'setupVideo', 'renderVideo', 'initStream', 'triggerPlay'
            ];
            for (const fn of globalVideoFns) {
              try { if (typeof window[fn] === 'function') window[fn](); } catch { }
            }

            // REMOVED: Blind overlay clicker — was clicking sidebar panels and playlist items.
            // The video.play() call and window.player.play() below are sufficient as programmatic fallback.

            try { if (window.player && typeof window.player.play === 'function') window.player.play(); } catch { }
            try {
              if (typeof videojs !== 'undefined' && videojs.getPlayers) {
                const players = videojs.getPlayers();
                for (const p in players) players[p].play();
              }
            } catch { }

            return best;
          }).catch(() => null);

          if (surface) {
            try {
              await page.mouse.move(surface.x, surface.y, { steps: 5 });
              await page.mouse.down();
              await new Promise(r => setTimeout(r, 50));
              await page.mouse.up();
              console.log('[PLAYWRIGHT] Native coordinate click on media surface (' + surface.tag + ') (attempt ' + (attempt + 1) + ')');
              clicked = true;
            } catch (err) {
              console.log('[PLAYWRIGHT] Failed native click on surface:', err.message);
            }
          }
        } catch { }

        // ── Phase 5: Direct video element center click ──
        if (!clicked) try {
          const videoBox = await page.evaluate(() => {
            const video = document.querySelector('video');
            if (video) {
              const rect = video.getBoundingClientRect();
              if (rect.width > 100 && rect.height > 50) {
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
              }
            }
            return null;
          }).catch(() => null);

          if (videoBox) {
            await page.mouse.click(videoBox.x, videoBox.y);
            console.log('[PLAYWRIGHT] Clicked at video center (' + videoBox.x + ', ' + videoBox.y + ')');
            clicked = true;
          }
        } catch { }

        // ── Phase 6: Non-player iframes — ONLY if nothing was clicked yet ──
        if (!clicked) for (const frame of nonPlayerIframes) {
          try {
            const matchingSel = await Promise.race([
              frame.evaluate((selectors) => {
                for (const sel of selectors) {
                  if (document.querySelector(sel)) return sel;
                }
                return null;
              }, PLAY_SELECTORS),
              new Promise(r => setTimeout(() => r('TIMEOUT'), 500))
            ]).catch(() => null);

            if (matchingSel === 'TIMEOUT') {
              console.log('[PLAYWRIGHT][IFRAME-DEBUG] Non-player frame unresponsive, skipping...');
              continue;
            }

            if (matchingSel) {
              const el = await frame.$(matchingSel).catch(() => null);
              if (el) {
                const box = await el.boundingBox().catch(() => null);
                if (box && box.width > 0 && box.height > 0) {
                  try {
                    const x = box.x + box.width / 2;
                    const y = box.y + box.height / 2;
                    await page.mouse.move(x, y, { steps: 5 });
                    await page.mouse.down();
                    await new Promise(r => setTimeout(r, 50));
                    await page.mouse.up();
                    console.log('[PLAYWRIGHT] Native coordinate click in non-player iframe: ' + matchingSel + ' @ ' + x + ',' + y);
                  } catch (err) {
                    await el.click({ timeout: 1500, force: true }).catch(() => { });
                    console.log('[PLAYWRIGHT] Synthetic click fallback in non-player iframe: ' + matchingSel);
                  }
                  clicked = true;
                }
              }
            }
          } catch { }

          // Programmatic play in non-player iframes too
          try {
            const frameSurface = await Promise.race([
              frame.evaluate(() => {
                const video = document.querySelector('video');
                if (video) {
                  try { video.muted = true; } catch { }
                  try { video.play().catch(() => { }); } catch { }
                  try { video.click(); } catch { }
                  const rect = video.getBoundingClientRect();
                  if (rect.width > 100 && rect.height > 50) {
                    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
                  }
                }
                try {
                  const jw = typeof jwplayer === 'function' ? jwplayer() : null;
                  if (jw && typeof jw.play === 'function') {
                    try { jw.setMute(true); } catch { }
                    try { jw.play(); } catch { }
                  }
                } catch { }
                return null;
              }),
              new Promise(r => setTimeout(() => r(null), 1000))
            ]).catch(() => null);

            if (frameSurface) {
              try {
                await page.mouse.move(frameSurface.x, frameSurface.y, { steps: 5 });
                await page.mouse.down();
                await new Promise(r => setTimeout(r, 50));
                await page.mouse.up();
                console.log('[PLAYWRIGHT] Native coordinate click on non-player iframe surface @ ' + frameSurface.x + ',' + frameSurface.y);
              } catch (err) {
                console.log('[PLAYWRIGHT] Failed native click on non-player iframe surface:', err.message);
              }
              clicked = true;
            }
          } catch { }
        }

        if (clicked) return true;
      }
      return false;
    };

    /** NEW: Directly execute global initialization functions.
     * This bypasses ad overlays that hijack click events in tryClickPlay. */
    const tryProgrammaticVideoInit = async (page) => {
      await Promise.race([
        page.evaluate(() => {
          const globalVideoFns = [
            'loadVideo', 'playVideo', 'startVideo', 'initPlayer', 'initVideo',
            'startPlay', 'loadPlayer', 'play', 'startStream', 'loadStream',
            'setupVideo', 'renderVideo', 'initStream', 'triggerPlay'
          ];
          let triggered = false;
          for (const fn of globalVideoFns) {
            try {
              if (typeof window[fn] === 'function') {
                window[fn]();
                triggered = true;
              }
            } catch { }
          }

          // Also try specific known player APIs directly
          try { if (window.player && typeof window.player.play === 'function') window.player.play(); triggered = true; } catch { }
          try {
            if (typeof videojs !== 'undefined' && videojs.getPlayers) {
              const players = videojs.getPlayers();
              for (const p in players) { players[p].play(); triggered = true; }
            }
          } catch { }

          return triggered;
        }),
        new Promise(r => setTimeout(() => r(false), 2000))
      ]).catch(() => false);
    };

    const tryClickDownload = async (page) => {
      for (const sel of DOWNLOAD_SELECTORS) {
        try {
          const el = await page.$(sel);
          if (el) {
            const box = await el.boundingBox().catch(() => null);
            if (box && box.width > 0 && box.height > 0) {
              const tagName = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '');
              if (tagName === 'a') {
                const href = await el.evaluate(e => e.href).catch(() => '');
                if (href && href.startsWith('http') && href !== pageUrl) {
                  console.log(`[PLAYWRIGHT][DOWNLOAD-LINK] ${href}`);
                  return href;
                }
              }
              console.log(`[PLAYWRIGHT] Clicked download: ${sel}`);
              await el.click({ timeout: 2000 }).catch(() => { });
              await new Promise(r => setTimeout(r, 1500));
              return null;
            }
          }
        } catch { }
      }
      return null;
    };

    /* ═══════════════════════════════════════════════════════════════
     *  Age Gate / Consent Modal Dismissal (NEW)
     *  Text-based heuristics to find and click affirmative buttons
     * ═══════════════════════════════════════════════════════════════ */

    // Text patterns that indicate an affirmative/enter button (case-insensitive)
    const CONSENT_TEXT_PATTERNS = [
      // Age verification - exact phrases
      /^i am 18/i,
      /^i'm 18/i,
      /^im 18/i,
      /^18 or older/i,
      /^18\+/i,
      /^i am over 18/i,
      /^i am 18 or older/i,
      /^i am 18 years/i,
      /^i am an adult/i,
      /^i am of legal age/i,
      /^over 18/i,
      /^18 years/i,
      /^21\+/i,
      /^i am 21/i,
      /^i am over 21/i,
      // Entry confirmation
      /^enter$/i,
      /^enter site/i,
      /^enter now/i,
      /^continue$/i,
      /^continue to/i,
      /^proceed$/i,
      /^go to site/i,
      /^access site/i,
      /^view content/i,
      /^view site/i,
      /^let me in/i,
      /^i understand/i,
      /^i agree/i,
      /^i accept/i,
      /^agree$/i,
      /^accept$/i,
      /^ok$/i,
      /^okay$/i,
      /^yes$/i,
      /^yes,/i,
      /^confirm$/i,
      /^got it/i,
      /^i consent/i,
      /^accept.*continue/i,
      /^agree.*continue/i,
      // Cookie consent
      /^accept all/i,
      /^accept cookies/i,
      /^allow all/i,
      /^allow cookies/i,
      // Generic affirmative
      /^submit$/i,
      /^start$/i,
      /^begin$/i,
      /^launch$/i,
      /^watch$/i,
      /^play$/i,
    ];

    // CSS selectors for common consent/age gate containers
    const CONSENT_CONTAINER_SELECTORS = [
      '#age-gate', '#agegate', '#age_gate', '#ageGate',
      '#age-verification', '#age_verification', '#ageVerification',
      '#age-check', '#age_check', '#ageCheck',
      '#modal-age', '#modal_age', '#modalAge',
      '#entrance', '#entry', '#splash', '#interstitial',
      '#disclaimer', '#warning', '#confirm-age',
      '[class*="age-gate"]', '[class*="agegate"]', '[class*="age_gate"]',
      '[class*="age-verification"]', '[class*="age-check"]',
      '[class*="modal-age"]', '[class*="entrance"]', '[class*="interstitial"]',
      '[class*="splash-screen"]', '[class*="disclaimer"]',
      '[data-age-gate]', '[data-agegate]',
      '.age-popup', '.age-modal', '.age-overlay',
      '.consent-modal', '.consent-popup', '.consent-overlay',
      '.entrance-modal', '.entrance-popup',
      '.warning-modal', '.warning-popup', '.warning-overlay',
    ];

    // Direct button selectors for consent/age buttons
    const CONSENT_BUTTON_SELECTORS = [
      '#okButton', '#ok-button', '#okBtn', '#ok_button',
      '#enterButton', '#enter-button', '#enterBtn', '#enter_button',
      '#agreeButton', '#agree-button', '#agreeBtn', '#agree_button',
      '#acceptButton', '#accept-button', '#acceptBtn', '#accept_button',
      '#confirmButton', '#confirm-button', '#confirmBtn', '#confirm_button',
      '#yesButton', '#yes-button', '#yesBtn', '#yes_button',
      '#continueButton', '#continue-button', '#continueBtn',
      '#ageButton', '#age-button', '#ageBtn',
      '#verifyAge', '#verify-age', '#verify_age',
      '.age-yes', '.age-enter', '.age-confirm', '.age-accept',
      '[class*="age"][class*="button"]', '[class*="age"][class*="btn"]',
      '[class*="enter"][class*="button"]', '[class*="enter"][class*="btn"]',
      '[class*="consent"][class*="button"]', '[class*="consent"][class*="btn"]',
      '[class*="agree"][class*="button"]', '[class*="agree"][class*="btn"]',
      '[data-action="enter"]', '[data-action="confirm"]', '[data-action="accept"]',
      '[data-role="enter"]', '[data-role="confirm"]', '[data-role="accept"]',
    ];

    /**
     * Dismiss age gates, consent modals, and interstitial overlays.
     * Uses multiple strategies: direct selectors, text matching, and DOM analysis.
     * Returns true if something was clicked.
     */
    const dismissConsentOverlays = async (page, attempt = 1) => {
      console.log(`[PLAYWRIGHT][CONSENT] Attempting to dismiss overlays (attempt ${attempt}/${CONSENT_MAX_ATTEMPTS})`);
      const beforeClickUrl = page.url();
      let clicked = false;

      const revertIfNavigated = async (strategyName) => {
        await new Promise(r => setTimeout(r, CONSENT_DISMISS_DELAY_MS));
        const afterUrl = page.url();
        if (afterUrl && beforeClickUrl && afterUrl !== beforeClickUrl && !afterUrl.startsWith('about:')) {
          console.warn(`[PLAYWRIGHT][CONSENT][NAV-GUARD] ${strategyName} navigated (${beforeClickUrl} -> ${afterUrl}); reverting.`);
          await page.goto(beforeClickUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(async () => {
            await page.goBack({ timeout: 5000, waitUntil: 'domcontentloaded' }).catch(() => { });
          });
          return true;
        }
        return false;
      };

      const waitForOverlayToClear = async () => {
        for (let i = 0; i < 3; i++) {
          await new Promise(r => setTimeout(r, 150));
          const stillBlocking = await hasBlockingOverlay(page).catch(() => false);
          if (!stillBlocking) return true;
        }
        return false;
      };

      // Strategy 1: Try direct consent button selectors first (fastest)
      for (const sel of CONSENT_BUTTON_SELECTORS) {
        try {
          const el = await page.$(sel);
          if (el) {
            const isVisible = await el.isVisible().catch(() => false);
            if (isVisible) {
              await el.click({ force: true, timeout: 2000 }).catch(() => { });
              console.log(`[PLAYWRIGHT][CONSENT] Clicked direct selector: ${sel}`);
              clicked = true;
              break;
            }
          }
        } catch { }
      }

      if (clicked) {
        if (await revertIfNavigated('Strategy 1')) return false;
        await waitForOverlayToClear().catch(() => false);
        return true;
      }

      // Strategy 2: Text-based button search (strictly avoids page navigation <a href> links)
      try {
        clicked = await page.evaluate((patterns) => {
          const regexPatterns = patterns.map(p => new RegExp(p.source, p.flags));

          const clickables = Array.from(document.querySelectorAll(
            'button, a, div[role="button"], span[role="button"], input[type="button"], input[type="submit"], ' +
            '[onclick], [class*="button"], [class*="btn"], [tabindex="0"]'
          ));

          const containerSels = [
            '#age-gate', '#agegate', '#entrance', '#modal', '#overlay', '#popup',
            '[class*="age"]', '[class*="modal"]', '[class*="overlay"]', '[class*="popup"]',
            '[class*="entrance"]', '[class*="interstitial"]', '[class*="consent"]', '[role="dialog"]'
          ];

          for (const sel of containerSels) {
            try {
              const containers = document.querySelectorAll(sel);
              containers.forEach(c => {
                c.querySelectorAll('button, a, div, span, input').forEach(el => {
                  if (!clickables.includes(el)) clickables.push(el);
                });
              });
            } catch { }
          }

          const isInsideConsentContainer = (el) => {
            let cur = el;
            for (let d = 0; cur && d < 8; d++, cur = cur.parentElement) {
              const clsId = (String(cur.className || '') + ' ' + String(cur.id || '') + ' ' + String(cur.getAttribute?.('role') || '')).toLowerCase();
              if (/(?:age[-_]?gate|entrance|modal|overlay|popup|interstitial|consent|cookie|gdpr|dialog)/i.test(clsId)) {
                return true;
              }
              try {
                const st = window.getComputedStyle(cur);
                if (st.position === 'fixed' && (parseInt(st.zIndex, 10) || 0) >= 50) return true;
              } catch { }
            }
            return false;
          };

          const candidates = [];

          for (const el of clickables) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;

            // Never click regular navigation <a href="/..."> links (like playlist/profile items named "Ok")
            if (el.tagName === 'A') {
              const href = String(el.getAttribute('href') || '').trim();
              const isActionHref = !href || href === '#' || href.startsWith('javascript:');
              if (!isActionHref && !isInsideConsentContainer(el)) {
                continue;
              }
            }

            const text = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim();
            if (!text || text.length > 100) continue;

            let score = 0;
            for (const pattern of regexPatterns) {
              if (pattern.test(text)) {
                score = 100;
                if (/18|21|adult|age|enter|agree|accept|consent/i.test(text)) score += 50;
                break;
              }
            }

            if (score > 0) {
              if (isInsideConsentContainer(el)) score += 60;
              score += Math.min(rect.width * rect.height / 1000, 50);
              if (/btn|button/i.test(el.className)) score += 20;
              const centerX = rect.left + rect.width / 2;
              const windowCenter = window.innerWidth / 2;
              if (Math.abs(centerX - windowCenter) < 200) score += 30;
              const centerY = rect.top + rect.height / 2;
              if (centerY > window.innerHeight * 0.3) score += 20;

              candidates.push({ el, score, text: text.substring(0, 50) });
            }
          }

          candidates.sort((a, b) => b.score - a.score);

          if (candidates.length > 0) {
            const best = candidates[0];
            console.log('[CONSENT] Best candidate:', best.text, 'score:', best.score);
            best.el.click();
            return true;
          }

          return false;
        }, CONSENT_TEXT_PATTERNS.map(r => ({ source: r.source, flags: r.flags }))).catch(() => false);

        if (clicked) {
          console.log('[PLAYWRIGHT][CONSENT] Clicked text-matched button');
          if (await revertIfNavigated('Strategy 2')) return false;
          await waitForOverlayToClear().catch(() => false);
          return true;
        }
      } catch (e) {
        console.log('[PLAYWRIGHT][CONSENT] Text search error:', e.message);
      }

      // Strategy 3: Look for any prominent button inside overlay containers
      try {
        for (const containerSel of CONSENT_CONTAINER_SELECTORS) {
          const container = await page.$(containerSel);
          if (container) {
            const isVisible = await container.isVisible().catch(() => false);
            if (isVisible) {
              const buttons = await container.$$('button, a[href="#"], a[href^="javascript:"], div[role="button"], [class*="btn"]');
              for (const btn of buttons) {
                const btnVisible = await btn.isVisible().catch(() => false);
                if (btnVisible) {
                  await btn.click({ force: true, timeout: 2000 }).catch(() => { });
                  console.log(`[PLAYWRIGHT][CONSENT] Clicked button inside container: ${containerSel}`);
                  if (await revertIfNavigated('Strategy 3')) return false;
                  await waitForOverlayToClear().catch(() => false);
                  return true;
                }
              }
            }
          }
        }
      } catch { }

      // Strategy 4: Force-click any large centered overlay element (nuclear option)
      try {
        const forceClicked = await page.evaluate(() => {
          const overlays = Array.from(document.querySelectorAll('div, section, aside'))
            .filter(el => {
              const style = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              const isLarge = rect.width > window.innerWidth * 0.5 && rect.height > window.innerHeight * 0.3;
              const isPositioned = style.position === 'fixed' || style.position === 'absolute';
              const zIndex = parseInt(style.zIndex) || 0;
              const isOnTop = zIndex > 100 || style.zIndex === 'auto';
              const hasButtons = el.querySelector('button, a[href="#"], a[href^="javascript:"], [onclick], [class*="btn"]');

              return isLarge && isPositioned && isOnTop && hasButtons;
            });

          for (const overlay of overlays) {
            const btn = overlay.querySelector('button, a[href="#"], a[href^="javascript:"], [onclick], [class*="btn"], div[role="button"]');
            if (btn) {
              btn.click();
              return true;
            }
          }
          return false;
        }).catch(() => false);

        if (forceClicked) {
          console.log('[PLAYWRIGHT][CONSENT] Force-clicked overlay button');
          if (await revertIfNavigated('Strategy 4')) return false;
          await waitForOverlayToClear().catch(() => false);
          return true;
        }
      } catch { }

      console.log('[PLAYWRIGHT][CONSENT] No consent overlay found to dismiss');
      return false;
    };

    /**
     * Check if an overlay/modal is blocking the page content
     */
    const hasBlockingOverlay = async (page) => {
      try {
        return await page.evaluate(() => {
          // Check for common overlay indicators
          const indicators = [
            // Fixed/absolute positioned elements covering viewport
            ...Array.from(document.querySelectorAll('div, section')).filter(el => {
              const style = window.getComputedStyle(el);
              const rect = el.getBoundingClientRect();
              return (style.position === 'fixed' || style.position === 'absolute') &&
                rect.width > window.innerWidth * 0.5 &&
                rect.height > window.innerHeight * 0.5 &&
                parseInt(style.zIndex) > 10;
            }),
            // Known overlay selectors
            document.querySelector('#age-gate'),
            document.querySelector('#agegate'),
            document.querySelector('[class*="age-gate"]'),
            document.querySelector('[class*="age-verification"]'),
            document.querySelector('[class*="entrance"]'),
            document.querySelector('[class*="interstitial"]'),
            document.querySelector('[class*="modal"][class*="show"]'),
            document.querySelector('[class*="overlay"][class*="visible"]'),
          ].filter(Boolean);

          return indicators.length > 0;
        }).catch(() => false);
      } catch {
        return false;
      }
    };

    /* ════════════════════════════════════════════════════════════
     *  Main capture flow – "stealth-wealth" browser profile
     *  Uses headful mode for ALL domains to bypass extreme bot detection.
     *  Stealth hider ensures it remains invisible to the user.
     * ════════════════════════════════════════════════════════════ */
    const launchBrowser = async () => {
      const launchArgs = [
        // ── Minimal Stealth Configuration ──
        // A real browser does NOT launch with --disable-web-security or --disable-features.
        // Removing those unnatural flags prevents Cloudflare/Turnstile from instantly flagging us.
        '--no-sandbox',
        '--disable-blink-features=AutomationControlled',

        // Prevent chrome-extension:// "blocked page" errors — Playwright has no extensions
        '--disable-extensions',

        // Quality of life
        '--no-first-run',
        '--no-default-browser-check',
        '--password-store=basic',
        '--use-mock-keychain',
        '--autoplay-policy=no-user-gesture-required',

        // Basic HD resolution to fit any display
        '--window-size=1118,630',
        ...(ENABLE_STEALTH_HIDER ? [
          '--window-position=-32000,-32000',
          '--window-state=minimized'
        ] : [
          '--window-position=100,100'
        ]),
        '--mute-audio'
      ];
      const detectWindowsSystemProxy = () => {
        if (process.platform !== 'win32') return null;
        try {
          const { execSync } = require('child_process');

          // Check if proxy is enabled
          const enableOutput = execSync(
            'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyEnable',
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
          );
          const hasEnableMatch = enableOutput.match(/ProxyEnable\s+REG_DWORD\s+0x(1|0)/i);
          if (!hasEnableMatch || hasEnableMatch[1] !== '1') {
            return null;
          }

          // Get Proxy Server address
          const serverOutput = execSync(
            'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
          );
          const serverMatch = serverOutput.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
          if (serverMatch && serverMatch[1]) {
            const serverVal = serverMatch[1].trim();
            let server = serverVal;
            if (server.includes(';')) {
              const parts = server.split(';');
              const httpsPart = parts.find(p => p.startsWith('https='));
              const httpPart = parts.find(p => p.startsWith('http='));
              const fallbackPart = parts[0];
              const selected = httpsPart || httpPart || fallbackPart;
              server = selected.substring(selected.indexOf('=') + 1);
            }
            if (!server.includes('://')) {
              return `http://${server}`;
            }
            return server;
          }
        } catch (err) {
          // Ignore registry lookup failures
        }
        return null;
      };

      const exePath = playwrightExecutablePath || undefined;
      console.log('[PLAYWRIGHT] Launching browser with executablePath:', exePath);

      const launchOptions = {
        headless: scrapingOptions ? scrapingOptions.headless : false,
        executablePath: exePath,
        args: launchArgs,
        ignoreDefaultArgs: ['--enable-automation']
      };

      // Detect and apply system/environment proxy to bypass geoblocks and connection failures
      const proxyUrl = process.env.aether_DOWNLOADER_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy || detectWindowsSystemProxy();
      if (proxyUrl) {
        console.log('[PLAYWRIGHT] Automatically routing traffic through detected proxy server:', proxyUrl);
        launchOptions.proxy = {
          server: proxyUrl
        };
      }

      return playwright.chromium.launch(launchOptions);
    };

    try {
      reportProgress('Starting capture browser...', { phase: 'startup', force: true });
      console.log(`[PLAYWRIGHT] Launching for: ${pageUrl} (HEADFUL - bot detection bypass)`);

      // ── Win32 stealth watcher — starts BEFORE browser launch ────
      if (process.platform === 'win32' && ENABLE_STEALTH_HIDER) {
        startStealthHider();
        await new Promise(r => setTimeout(r, 100));
      }

      browser = await launchBrowser();
      checkAbort();
      globalActiveBrowser = browser;

      // Only intercept requests to add Referer/Origin if necessary, but do NOT override
      // global native headers (like sec-ch-ua), as hardcoded overrides cause fingerprint mismatches.
      const isYoutubeTarget = pageUrl.toLowerCase().includes('youtube.com/') || pageUrl.toLowerCase().includes('youtu.be/');
      const extraHeaders = {};
      if (!isYoutubeTarget) {
        extraHeaders['Referer'] = customReferer || pageUrl;
        try {
          extraHeaders['Origin'] = new URL(customReferer || pageUrl).origin;
        } catch { }
      }

      const sessionViewport = VIEWPORTS[Math.floor(Math.random() * VIEWPORTS.length)];
      console.log('[PLAYWRIGHT] Using randomised viewport:', sessionViewport.width + 'x' + sessionViewport.height);

      const context = await browser.newContext({
        // Do not override userAgent here; let Playwright use the native one for the bundled Chromium version!
        viewport: sessionViewport,
        deviceScaleFactor: 1,
        hasTouch: false,
        isMobile: false,
        locale: 'en-US',
        timezoneId: 'America/New_York',
        permissions: ['geolocation'],
        ignoreHTTPSErrors: true,
        bypassCSP: true,
        extraHTTPHeaders: extraHeaders,
        // Block Service Workers at the network level.
        // Sites use SWs to intercept and re-serve stream chunks, hiding them from
        // page.route. Native CDP-level blocking is more reliable than the JS override
        // (navigator.serviceWorker.register = ...) which can race with page load.
        serviceWorkers: 'block'
      });

      // Set default navigation timeout for all operations
      context.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
      context.setDefaultTimeout(30_000);


      /* ═══════════════════════════════════════════════════════════
       *  Pre-emptive Cookie Injection (before page load)
       *  This silently bypasses age gates on many sites.
       *  Major sites are excluded to prevent cookie pollution & blocks.
       * ═══════════════════════════════════════════════════════════ */
      try {
        const targetUrl = new URL(pageUrl);
        const domain = targetUrl.hostname;
        // Also prepare for common CDN/media subdomains
        const baseDomain = domain.split('.').slice(-2).join('.');

        const isMajorSite = /^(?:www\.)?(?:youtube\.com|youtu\.be|google\.com|gmail\.com|netflix\.com|amazon\.com|facebook\.com|twitter\.com|instagram\.com)$/i.test(domain);

        if (isMajorSite) {
          console.log(`[PLAYWRIGHT][COOKIES] Skipping bypass cookie injection for ${domain} to prevent conflicts`);
        } else {
          const isIP = /^(\d{1,3}\.){3}\d{1,3}$/.test(domain);
          const cookieDomain = isIP || domain === 'localhost' ? domain : ('.' + baseDomain);

          const cookiesToSet = BYPASS_COOKIES.map(c => ({
            name: c.name,
            value: c.value,
            domain: cookieDomain,
            path: '/',
            httpOnly: false,
            secure: targetUrl.protocol === 'https:',
            sameSite: 'Lax'
          }));

          await context.addCookies(cookiesToSet);
          console.log(`[PLAYWRIGHT][COOKIES] Injected ${cookiesToSet.length} bypass cookies for ${domain}`);
        }
      } catch (e) {
        console.log('[PLAYWRIGHT][COOKIES] Failed to inject bypass cookies:', e.message);
      }

      /* ═══════════════════════════════════════════════════════════
       *  Electron -> Playwright Cookie Bridge
       *  Playwright launches an isolated Chromium instance that has no
       *  knowledge of sessions established in the main Electron window.
       *  We bridge this gap by reading cookies for the target URL from
       *  Electron's session.defaultSession and injecting them into the
       *  Playwright context BEFORE navigation begins.
       *  This prevents 403 Forbidden on authenticated/paywalled streams.
       * ═══════════════════════════════════════════════════════════ */
      try {
        if (session?.defaultSession?.cookies) {
          const electronCookies = await session.defaultSession.cookies.get({ url: pageUrl });
          if (electronCookies && electronCookies.length > 0) {
            // Map Electron cookie format -> Playwright cookie format
            const playwrightCookies = electronCookies.map(c => {
              const cookie = {
                name: c.name,
                value: c.value,
                domain: c.domain.startsWith('.') ? c.domain : ('.' + c.domain),
                path: c.path || '/',
                httpOnly: c.httpOnly || false,
                secure: c.secure || false,
                sameSite: c.sameSite === 'strict' ? 'Strict'
                  : c.sameSite === 'lax' ? 'Lax'
                    : 'None'
              };
              // Playwright requires an explicit expiry for non-session cookies
              if (c.expirationDate) {
                cookie.expires = Math.floor(c.expirationDate);
              }
              return cookie;
            });
            await context.addCookies(playwrightCookies);
            console.log(`[PLAYWRIGHT][ELECTRON-COOKIES] Bridged ${playwrightCookies.length} Electron session cookie(s) into Playwright context for: ${pageUrl}`);
          } else {
            console.log(`[PLAYWRIGHT][ELECTRON-COOKIES] No Electron session cookies found for: ${pageUrl}`);
          }
        }
      } catch (e) {
        // Non-fatal: bridging may fail if session is unavailable (e.g., packaged without session)
        console.warn('[PLAYWRIGHT][ELECTRON-COOKIES] Cookie bridge failed (non-fatal):', e.message);
      }

      const page = await context.newPage();
      activePageRef = page;

      /* ═══════════════════════════════════════════════════════════
       *  Raw CDP WebSocket Frame Interception
       *  page.route() and page.on('response') are blind to WebSocket
       *  traffic. Some live sports / DRM-protected sites stream media
       *  chunks or exchange ClearKey JSON payloads entirely over WSS.
       *  We attach a raw CDP session to sniff WS frames for manifest
       *  URLs (.m3u8 / .mpd) and ClearKey JSON objects.
       * ═══════════════════════════════════════════════════════════ */
      let cdpClient = null;
      try {
        cdpClient = await context.newCDPSession(page);
        await cdpClient.send('Network.enable');

        cdpClient.on('Network.webSocketFrameReceived', ({ response }) => {
          try {
            const payload = response?.payloadData;
            if (!payload || typeof payload !== 'string') return;

            // ── 1. Sniff for manifest / segment URLs embedded in the frame ──
            const wsUrlMatches = payload.match(/https?:\/\/[^\s"'<>]{10,}/g) || [];
            for (const wsUrl of wsUrlMatches) {
              // Focus on manifests and direct media files
              if (!RE_MEDIA_EXT.test(wsUrl) && !RE_M3U8.test(wsUrl) && !RE_MPD.test(wsUrl)) continue;
              if (shouldAcceptCapturedUrl(wsUrl, 'websocket') && addCapturedUrl(wsUrl)) {
                console.log(`[PLAYWRIGHT][WEBSOCKET] Captured media URL from WS frame: ${wsUrl.substring(0, 120)}`);
                onMediaCaptured(wsUrl);
              }
            }

            // ── 2. Sniff for ClearKey JSON payloads ({"keys":[...],"type":"temporary"}) ──
            if (!globalCapturedDrmKeys && payload.includes('"keys"') && payload.includes('"type"')) {
              try {
                // ClearKey responses can arrive as bare JSON or wrapped in a larger object
                const jsonStart = payload.indexOf('{');
                const jsonEnd = payload.lastIndexOf('}');
                if (jsonStart !== -1 && jsonEnd > jsonStart) {
                  const candidate = JSON.parse(payload.slice(jsonStart, jsonEnd + 1));
                  // Standard ClearKey JWK Set format
                  if (Array.isArray(candidate.keys)) {
                    const pairs = {};
                    for (const k of candidate.keys) {
                      if (k.kid && k.k) {
                        // JWK keys are base64url-encoded; convert to hex
                        const kidHex = Buffer.from(k.kid, 'base64').toString('hex');
                        const keyHex = Buffer.from(k.k, 'base64').toString('hex');
                        pairs[kidHex] = keyHex;
                      }
                    }
                    if (Object.keys(pairs).length > 0) {
                      globalCapturedDrmKeys = pairs;
                      console.log('[PLAYWRIGHT][WEBSOCKET][DRM] Extracted ClearKeys from WS frame:', JSON.stringify(pairs));
                    }
                  }
                }
              } catch { /* not valid JSON — ignore */ }
            }

            // ── 3. Sniff for flat ClearKey hex pairs in raw text frames ──
            if (!globalCapturedDrmKeys) {
              const hexPairRe = /['"]([0-9a-fA-F]{32})['"][,\s]*:\s*['"]([0-9a-fA-F]{32})['"]/g;
              const pairs = {};
              let hm;
              while ((hm = hexPairRe.exec(payload)) !== null) {
                pairs[hm[1]] = hm[2];
              }
              if (Object.keys(pairs).length > 0) {
                globalCapturedDrmKeys = pairs;
                console.log('[PLAYWRIGHT][WEBSOCKET][DRM] Extracted raw hex ClearKeys from WS frame:', JSON.stringify(pairs));
              }
            }
          } catch { /* non-fatal */ }
        });

        // Also capture WebSocket URL itself if it carries a media scheme
        cdpClient.on('Network.webSocketCreated', ({ url: wsUrl }) => {
          try {
            if (!wsUrl) return;
            // Some sites embed the .m3u8 URL as the WS endpoint itself (unusual but seen in IPTV)
            if (RE_M3U8.test(wsUrl) || RE_MPD.test(wsUrl)) {
              const httpUrl = wsUrl.replace(/^wss?:\/\//, 'https://');
              if (shouldAcceptCapturedUrl(httpUrl, 'websocket-url') && addCapturedUrl(httpUrl)) {
                console.log(`[PLAYWRIGHT][WEBSOCKET] Captured manifest-like WS URL: ${httpUrl.substring(0, 120)}`);
                onMediaCaptured(httpUrl);
              }
            }
          } catch { /* non-fatal */ }
        });

        console.log('[PLAYWRIGHT][CDP] WebSocket interception enabled');
      } catch (e) {
        // CDP session may fail in some edge cases (e.g., page already closed)
        console.warn('[PLAYWRIGHT][CDP] Failed to attach CDP WebSocket listener (non-fatal):', e.message);
      }

      // Inject full AdGuard + Ghostery cosmetics, DOMMonitor, blocked-frame cleaner,
      // and document_start scriptlets (no duplicate page.route — handled below via
      // adBlockManager.evaluateCaptureRequest).
      if (adBlockManager?.initialized) {
        try {
          const adInitScript = adBlockManager.buildPlaywrightInitScript(pageUrl);
          if (adInitScript) {
            await page.addInitScript(adInitScript).catch(() => { });
          }
          await adBlockManager.attachPlaywrightCosmetics(page);
          console.log('[PLAYWRIGHT] AdGuard + Ghostery cosmetics & scriptlets attached');
        } catch (e) {
          console.warn('[PLAYWRIGHT] AdBlock cosmetic injection skipped:', e.message);
        }
      }

      /* ── Anti-detection & in-page interceptors ─────────────── */
      await page.addInitScript(() => {


        // Phase 9 (G14): Comprehensive popunder/popup neutralization
        window.open = () => {
          return {
            closed: false,
            close: function () { this.closed = true; },
            focus: function () { },
            blur: function () { },
            postMessage: function () { }
          };
        };

        // Neutralize showModalDialog (legacy popup vector)
        if (typeof window.showModalDialog !== 'undefined') {
          window.showModalDialog = () => undefined;
        }

        // Intercept synthetic target="_blank" clicks from ad scripts
        document.addEventListener('click', (e) => {
          const anchor = e.target?.closest?.('a[target="_blank"]');
          if (anchor) {
            const href = anchor.href || '';
            // Only block if the link looks like an ad redirect (not a legitimate navigation)
            const isAdRedirect = /(?:popads|popcash|realsrv|trafficstars|propellerads|exoclick|juicyads|adtng|tsyndicate|clickadu|hilltopads|popunder)/i.test(href)
              || /\/\/[^/]*\/.*(?:click|redir|track|pop|ads?)(?:[?/]|$)/i.test(href);
            if (isAdRedirect) {
              e.preventDefault();
              e.stopPropagation();
            }
          }
        }, true);

        // No-op beforeunload registrations from third-party ad scripts
        const _origAddEventListener = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (type, listener, options) {
          if (type === 'beforeunload' && this === window) {
            // Allow at most one beforeunload (the site's own), block ad-script ones
            if (window.__aetherBeforeUnloadSet) return;
            window.__aetherBeforeUnloadSet = true;
          }
          return _origAddEventListener.call(this, type, listener, options);
        };
        // Bypass sandboxed detector object onerror trigger
        let dummySandDetect = () => {
          console.log('[PLAYWRIGHT] window.sandDetect() bypass triggered');
        };
        Object.defineProperty(window, 'sandDetect', {
          get: () => dummySandDetect,
          set: (val) => {
            console.log('[PLAYWRIGHT] window.sandDetect set attempted (ignored)', typeof val);
          },
          configurable: true
        });

        // Hook Shaka Player / video player APIs to extract DRM ClearKeys and stream URLs
        // Instead of just hooking window.player, hook the shaka prototype directly
        // so we catch it even if they don't assign the player to window.player.
        let _shakaHooked = false;
        Object.defineProperty(window, 'shaka', {
          get: () => window._shaka,
          set: (val) => {
            window._shaka = val;
            if (val && val.Player && val.Player.prototype && !_shakaHooked) {
              _shakaHooked = true;

              const origConfigure = val.Player.prototype.configure;
              val.Player.prototype.configure = function (configOrPath, optionalValue) {
                console.log('[PLAYWRIGHT] shaka.Player.configure called:', typeof configOrPath === 'string' ? configOrPath : JSON.stringify(Object.keys(configOrPath || {})));
                // Handle object-style: configure({ drm: { clearKeys: {...} } })
                if (configOrPath && typeof configOrPath === 'object') {
                  if (configOrPath.drm && configOrPath.drm.clearKeys && Object.keys(configOrPath.drm.clearKeys).length > 0) {
                    window.__aetherDrmKeys = configOrPath.drm.clearKeys;
                    console.log('[PLAYWRIGHT] Intercepted DRM ClearKeys via configure({drm}):', JSON.stringify(configOrPath.drm.clearKeys));
                  }
                }
                // Handle path-style: configure('drm.clearKeys', { kid: key })
                if (typeof configOrPath === 'string' && optionalValue) {
                  if (configOrPath === 'drm.clearKeys' || configOrPath === 'drm') {
                    const keys = configOrPath === 'drm' && optionalValue.clearKeys ? optionalValue.clearKeys : optionalValue;
                    if (keys && typeof keys === 'object' && Object.keys(keys).length > 0) {
                      window.__aetherDrmKeys = keys;
                      console.log('[PLAYWRIGHT] Intercepted DRM ClearKeys via configure(path):', JSON.stringify(keys));
                    }
                  }
                }
                return origConfigure.apply(this, arguments);
              };

              const origLoad = val.Player.prototype.load;
              val.Player.prototype.load = function (manifestUri) {
                if (manifestUri && typeof manifestUri === 'string' && manifestUri.startsWith('http')) {
                  console.log('[PLAYWRIGHT] Intercepted player.load() URL via prototype:', manifestUri);
                  if (!window.__capturedMediaUrls) window.__capturedMediaUrls = [];
                  window.__capturedMediaUrls.push(manifestUri);
                }
                return origLoad.apply(this, arguments);
              };
            }
          },
          configurable: true
        });

        // Keep the old window.player hook as a fallback for non-shaka players
        let _player = null;
        Object.defineProperty(window, 'player', {
          get: () => _player,
          set: (val) => {
            _player = val;
            if (val && typeof val === 'object') {
              if (typeof val.configure === 'function' && !val.configure.__hooked) {
                const origConfigure = val.configure;
                val.configure = function (config) {
                  if (config && config.drm && config.drm.clearKeys) {
                    window.__aetherDrmKeys = config.drm.clearKeys;
                    console.log('[PLAYWRIGHT] Intercepted DRM ClearKeys via window.player:', JSON.stringify(config.drm.clearKeys));
                  }
                  return origConfigure.apply(this, arguments);
                };
                val.configure.__hooked = true;
              }
              if (typeof val.load === 'function' && !val.load.__hooked) {
                const origLoad = val.load;
                val.load = function (manifestUri) {
                  if (manifestUri && typeof manifestUri === 'string' && manifestUri.startsWith('http')) {
                    console.log('[PLAYWRIGHT] Intercepted player.load() URL via window.player:', manifestUri);
                    if (!window.__capturedMediaUrls) window.__capturedMediaUrls = [];
                    window.__capturedMediaUrls.push(manifestUri);
                  }
                  return origLoad.apply(this, arguments);
                };
                val.load.__hooked = true;
              }
            }
          },
          configurable: true
        });

        // Universal EME Hook: Intercept MediaKeySession.prototype.update
        // This is the lowest-level browser API where the player MUST pass the decrypted 
        // license (ClearKeys) to the CDM. No matter what player is used (Shaka, Video.js, Custom),
        // the keys will pass through here in a standard JSON format.
        if (window.MediaKeySession && window.MediaKeySession.prototype && window.MediaKeySession.prototype.update) {
          const origUpdate = window.MediaKeySession.prototype.update;
          window.MediaKeySession.prototype.update = function (response) {
            console.log('[PLAYWRIGHT] MediaKeySession.update called!');
            try {
              if (response instanceof Uint8Array || response instanceof ArrayBuffer) {
                const str = new TextDecoder().decode(response);
                console.log('[PLAYWRIGHT] MediaKeySession.update payload string:', str);
                const json = JSON.parse(str);
                if (json && Array.isArray(json.keys)) {
                  // This is a standard ClearKey license payload
                  const keysObj = {};
                  json.keys.forEach(k => {
                    if (k.kid && k.k) {
                      // dash.js requires base64url keys natively, so we just capture them as-is
                      // or we convert back to hex to maintain consistency with our pipeline.
                      // Let's capture the raw base64url or hex
                      const kid = k.kid;
                      const key = k.k;
                      keysObj[kid] = key;
                    }
                  });
                  if (Object.keys(keysObj).length > 0) {
                    window.__aetherDrmKeys = keysObj;
                    console.log('[PLAYWRIGHT] Intercepted DRM ClearKeys via MediaKeySession EME Hook:', JSON.stringify(keysObj));
                  }
                }
              }
            } catch (e) {
              // Not a JSON ClearKey payload (could be Widevine binary data), ignore.
            }
            return origUpdate.apply(this, arguments);
          };
        }

        // Hook fetch() to scan API responses for ClearKey DRM configuration
        // HARDENED: the scanning logic is fully guarded — if anything in this
        // hook throws, the page's own fetch() must still resolve normally.
        const origFetch = window.fetch;
        window.fetch = function () {
          return origFetch.apply(this, arguments).then(response => {
            try {
              if (window.__aetherDrmKeys) return response; // Already found
              const ct = (response.headers.get('content-type') || '').toLowerCase();
              if ((ct.includes('json') || ct.includes('javascript') || ct.includes('text/html')) && response.ok) {
                const cloned = response.clone();
                cloned.text().then(body => {
                  if (!body || window.__aetherDrmKeys) return;
                  // Pattern 1: clearKeys: { 'hexKid': 'hexKey' }
                  const ckMatch = body.match(/clearKeys\s*:\s*\{([^}]+)\}/i);
                  if (ckMatch) {
                    const inner = ckMatch[1];
                    const pairs = {};
                    const pairRe = /['"]([0-9a-fA-F]{16,64})['\"]\s*:\s*['"]([0-9a-fA-F]{16,64})['"]/g;
                    let m;
                    while ((m = pairRe.exec(inner)) !== null) {
                      pairs[m[1]] = m[2];
                    }
                    if (Object.keys(pairs).length > 0) {
                      window.__aetherDrmKeys = pairs;
                      console.log('[PLAYWRIGHT][FETCH-DRM] Extracted ClearKeys from fetch response:', JSON.stringify(pairs));
                    }
                  }
                  // Pattern 2: "kid":"hexValue","key":"hexValue" in JSON
                  if (!window.__aetherDrmKeys) {
                    const kidKeyMatch = body.match(/"kid"\s*:\s*"([0-9a-fA-F]{16,64})"\s*,\s*"key"\s*:\s*"([0-9a-fA-F]{16,64})"/i);
                    if (kidKeyMatch) {
                      window.__aetherDrmKeys = { [kidKeyMatch[1]]: kidKeyMatch[2] };
                      console.log('[PLAYWRIGHT][FETCH-DRM] Extracted kid/key from JSON:', JSON.stringify(window.__aetherDrmKeys));
                    }
                  }
                  // Pattern 3: "keys":[{"kid":"...","k":"..."}] (JWK format in responses)
                  if (!window.__aetherDrmKeys) {
                    try {
                      const json = JSON.parse(body);
                      const findKeys = (obj) => {
                        if (!obj || typeof obj !== 'object') return;
                        if (Array.isArray(obj.keys)) {
                          const keysObj = {};
                          obj.keys.forEach(k => {
                            if (k.kid && k.k) keysObj[k.kid] = k.k;
                          });
                          if (Object.keys(keysObj).length > 0) {
                            window.__aetherDrmKeys = keysObj;
                            console.log('[PLAYWRIGHT][FETCH-DRM] Extracted JWK keys from JSON response:', JSON.stringify(keysObj));
                          }
                        }
                        // Recurse into nested objects
                        for (const v of Object.values(obj)) {
                          if (typeof v === 'object' && v !== null) findKeys(v);
                          if (window.__aetherDrmKeys) return;
                        }
                      };
                      findKeys(json);
                    } catch (e) { /* not JSON */ }
                  }
                }).catch(() => { });
              }
            } catch (hookErr) {
              // Never let the DRM-scan hook break the page's own fetch
              try { console.log('[PLAYWRIGHT][FETCH-DRM] hook error (suppressed):', hookErr?.message || hookErr); } catch { }
            }
            return response;
          });
        };

        // Hook XMLHttpRequest to scan responses for ClearKey patterns
        const origXHROpen = XMLHttpRequest.prototype.open;
        const origXHRSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function () {
          this.__aetherUrl = arguments[1];
          return origXHROpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          this.addEventListener('load', function () {
            if (window.__aetherDrmKeys) return;
            try {
              const ct = (this.getResponseHeader('content-type') || '').toLowerCase();
              if (ct.includes('json') || ct.includes('javascript') || ct.includes('text/html')) {
                const body = this.responseText;
                if (!body) return;
                const ckMatch = body.match(/clearKeys\s*:\s*\{([^}]+)\}/i);
                if (ckMatch) {
                  const inner = ckMatch[1];
                  const pairs = {};
                  const pairRe = /['"]([0-9a-fA-F]{16,64})['"]\s*:\s*['"]([0-9a-fA-F]{16,64})['"]/g;
                  let m;
                  while ((m = pairRe.exec(inner)) !== null) {
                    pairs[m[1]] = m[2];
                  }
                  if (Object.keys(pairs).length > 0) {
                    window.__aetherDrmKeys = pairs;
                    console.log('[PLAYWRIGHT][XHR-DRM] Extracted ClearKeys from XHR:', JSON.stringify(pairs));
                  }
                }
              }
            } catch (e) { }
          });
          return origXHRSend.apply(this, arguments);
        };

        // The WASM crashes due to a cross-origin error if the PDF viewer extension is broken/disabled
        // We completely remove the sandDetect object as soon as it appears in the DOM
        new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node.id === 'sandDetect' || (node.tagName === 'OBJECT' && node.data?.includes('application/pdf'))) {
                node.remove();
                console.log('[PLAYWRIGHT] Removed sandDetect PDF object to prevent WASM crash');
              }
            }
          }
        }).observe(document, { childList: true, subtree: true });

        window.addEventListener('beforeunload', (e) => {
          e.preventDefault();
          e.returnValue = '';
        });
        // ═══ §3.1 — Comprehensive navigator/fingerprint stealth ═══

        // 1. Remove the webdriver flag entirely
        Object.defineProperty(navigator, 'webdriver', {
          get: () => undefined,
          configurable: true,
        });

        // 2. Restore chrome object that headless strips
        if (!window.chrome) {
          window.chrome = {
            app: { isInstalled: false, InstallState: {}, RunningState: {} },
            runtime: {},
            loadTimes: () => ({}),
            csi: () => ({}),
          };
        }

        // 3. Make permissions.query behave like a real browser
        try {
          const originalQuery = window.navigator.permissions.query.bind(window.navigator.permissions);
          window.navigator.permissions.query = (parameters) =>
            parameters.name === 'notifications'
              ? Promise.resolve({ state: Notification.permission })
              : originalQuery(parameters);
        } catch { }

        // 4. Fake a non-empty plugins list
        Object.defineProperty(navigator, 'plugins', {
          get: () => {
            const arr = [
              { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer', description: 'Portable Document Format', length: 1 },
              { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai', description: '', length: 1 },
              { name: 'Native Client', filename: 'internal-nacl-plugin', description: '', length: 2 },
            ];
            arr.item = (i) => arr[i];
            arr.namedItem = (n) => arr.find(p => p.name === n) || null;
            arr.refresh = () => { };
            try { Object.setPrototypeOf(arr, PluginArray.prototype); } catch { }
            return arr;
          },
        });

        // 5. Realistic language list
        Object.defineProperty(navigator, 'languages', {
          get: () => ['en-US', 'en'],
        });

        // 6. Spoof hardware concurrency to something normal
        Object.defineProperty(navigator, 'hardwareConcurrency', {
          get: () => 8,
        });

        // 7. Spoof device memory
        Object.defineProperty(navigator, 'deviceMemory', {
          get: () => 8,
        });

        // ═══ §3.4 — Canvas & WebGL noise ═══

        // Canvas noise — perturb pixel data slightly on every toDataURL call
        try {
          const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
          HTMLCanvasElement.prototype.toDataURL = function (type) {
            try {
              const ctx = this.getContext('2d');
              if (ctx && this.width > 0 && this.height > 0) {
                const imageData = ctx.getImageData(0, 0, this.width, this.height);
                for (let i = 0; i < imageData.data.length; i += 100) {
                  imageData.data[i] = imageData.data[i] ^ (Math.random() * 2 | 0);
                }
                ctx.putImageData(imageData, 0, 0);
              }
            } catch { }
            return origToDataURL.apply(this, arguments);
          };
        } catch { }

        // WebGL vendor/renderer spoof
        try {
          const origGetParameter = WebGLRenderingContext.prototype.getParameter;
          WebGLRenderingContext.prototype.getParameter = function (parameter) {
            if (parameter === 37445) return 'Intel Inc.';              // UNMASKED_VENDOR_WEBGL
            if (parameter === 37446) return 'Intel Iris OpenGL Engine'; // UNMASKED_RENDERER_WEBGL
            return origGetParameter.apply(this, arguments);
          };
          if (typeof WebGL2RenderingContext !== 'undefined') {
            const origGetParameter2 = WebGL2RenderingContext.prototype.getParameter;
            WebGL2RenderingContext.prototype.getParameter = function (parameter) {
              if (parameter === 37445) return 'Intel Inc.';
              if (parameter === 37446) return 'Intel Iris OpenGL Engine';
              return origGetParameter2.apply(this, arguments);
            };
          }
        } catch { }

        /* ── Block Service Workers ── */
        try {
          if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistrations().then(regs => {
              for (let r of regs) r.unregister();
            });
            navigator.serviceWorker.register = () => new Promise(() => { });
          }
        } catch { }

        /* ═══ In-page media URL interceptors ═══ */
        window.__capturedMediaUrls = [];
        window.__interceptedMediaFetches = [];

        const mediaExtPattern = /\.(m3u8|mpd|mp4|webm|mkv|mov|avi|m4v|flv|wmv|ts|f4v|ogv)(?:\/)?(?:\?|#|$)/i;
        const cdnHostPattern = /(?:^|\.)(?:cache|cdn|media|video|stream|vod|play|content|assets|storage|userstorage|gfs|dl|download|files?|sv|node|edge|origin|proxy|deliver)[a-z0-9\-_]*\./i;
        const mediaServePattern = /\/(?:v|video|stream|play|watch|embed|media|file|get|dl|download|serve|content|view)\/[a-zA-Z0-9\-_\\.]{4,}/i;
        // Exclude analytics hostnames inside the page interceptor too
        const analyticsHostPattern = /(?:debugbear|newrelic|datadoghq|datadog|sentry|bugsnag|logrocket|fullstory|hotjar|clarity|heap|mixpanel|amplitude|segment|rudderstack)\./i;

        const isLikelyMedia = (url) => {
          if (!url || typeof url !== 'string') return false;
          const lower = url.toLowerCase();
          if (lower.startsWith('blob:') || lower.startsWith('data:')) return false;
          if (mediaExtPattern.test(lower)) return true;
          try {
            const u = new URL(url);
            if (analyticsHostPattern.test(u.hostname)) return false;
            // High confidence pattern: known CDN + media path
            if (cdnHostPattern.test(u.hostname) && mediaServePattern.test(u.pathname)) return true;
            // Also check for 'view/download' in path on CDN
            if (cdnHostPattern.test(u.hostname) && /\/(?:v|view|download)\//i.test(u.pathname)) return true;
          } catch { }
          return false;
        };

        /* ── Worker Detection ── */
        const OrigWorker = window.Worker;
        window.Worker = function (scriptURL, options) {
          console.log('[PLAYWRIGHT][PAGE] Worker created:', scriptURL);
          return new OrigWorker(scriptURL, options);
        };
        const OrigSharedWorker = window.SharedWorker;
        window.SharedWorker = function (scriptURL, options) {
          console.log('[PLAYWRIGHT][PAGE] SharedWorker created:', scriptURL);
          return new OrigSharedWorker(scriptURL, options);
        };

        /* ── MutationObserver: catch dynamically added video elements ── */
        const capturedSet = new Set();
        const observer = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
              if (node.nodeType !== 1) continue;
              const checkElement = (el) => {
                if (!el || !el.tagName) return;
                const tag = el.tagName.toUpperCase();
                if (tag === 'VIDEO' || tag === 'SOURCE' || tag === 'AUDIO') {
                  const src = el.src || el.currentSrc || el.getAttribute('data-src');
                  if (src && !src.startsWith('blob:') && !src.startsWith('data:') && !capturedSet.has(src)) {
                    capturedSet.add(src);
                    window.__capturedMediaUrls.push(src);
                  }
                }
              };
              checkElement(node);
              if (node.querySelectorAll) {
                node.querySelectorAll('video, source, audio').forEach(checkElement);
              }
            }
            if (mutation.type === 'attributes' && mutation.target) {
              const el = mutation.target;
              const tag = el.tagName?.toUpperCase();
              if (tag === 'VIDEO' || tag === 'SOURCE') {
                const src = el.src || el.currentSrc;
                if (src && !src.startsWith('blob:') && !src.startsWith('data:') && !capturedSet.has(src)) {
                  capturedSet.add(src);
                  window.__capturedMediaUrls.push(src);
                }
              }
            }
          }
        });
        if (document.documentElement) {
          observer.observe(document.documentElement, {
            childList: true, subtree: true,
            attributes: true, attributeFilter: ['src', 'data-src']
          });
        }

        /* ── Fetch interception ── */
        const originalFetch = window.fetch;
        window.fetch = function (...args) {
          const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
          if (url && !url.includes('google-analytics') && !url.includes('doubleclick')) {
            console.log('[PLAYWRIGHT][PAGE-FETCH]', url);
          }
          try {
            if (url && isLikelyMedia(url) && !capturedSet.has(url)) {
              capturedSet.add(url);
              window.__interceptedMediaFetches.push(url);
            }
          } catch { }
          return originalFetch.apply(this, args);
        };

        /* ── XHR interception ── */
        const originalXHROpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url, ...rest) {
          const urlStr = String(url);
          if (urlStr && !urlStr.includes('google-analytics')) {
            console.log('[PLAYWRIGHT][PAGE-XHR]', urlStr);
          }
          try {
            if (isLikelyMedia(urlStr) && !capturedSet.has(urlStr)) {
              capturedSet.add(urlStr);
              window.__interceptedMediaFetches.push(urlStr);
            }
          } catch { }
          return originalXHROpen.apply(this, [method, url, ...rest]);
        };

        /* ── HTMLMediaElement.src / load() interception ── */
        try {
          const originalSrcDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
          if (originalSrcDescriptor && originalSrcDescriptor.set) {
            Object.defineProperty(HTMLMediaElement.prototype, 'src', {
              set(value) {
                try {
                  if (value && typeof value === 'string' && value.startsWith('http') && !capturedSet.has(value)) {
                    capturedSet.add(value);
                    window.__capturedMediaUrls.push(value);
                  }
                } catch { }
                return originalSrcDescriptor.set.call(this, value);
              },
              get: originalSrcDescriptor.get,
              configurable: true
            });
          }

          const originalLoad = HTMLMediaElement.prototype.load;
          HTMLMediaElement.prototype.load = function () {
            try {
              const src = this.src || this.currentSrc || this.getAttribute('src');
              if (src && typeof src === 'string' && src.startsWith('http') && !capturedSet.has(src)) {
                capturedSet.add(src);
                window.__capturedMediaUrls.push(src);
              }
            } catch { }
            return originalLoad.call(this);
          };
        } catch { }

        /* ── Player & playlist interception ── */
        window.__jwSetupCapturedUrls = [];
        window.__isLiveDetected = false;

        const extractFromMediaConfig = (cfg, depth = 0) => {
          if (!cfg || depth > 5) return;
          if (typeof cfg === 'string') {
            if (cfg.startsWith('http') && !capturedSet.has(cfg) &&
              /\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:$|\?|#)/i.test(cfg)) {
              capturedSet.add(cfg);
              window.__capturedMediaUrls.push(cfg);
              window.__jwSetupCapturedUrls.push(cfg);
            }
            return;
          }
          if (Array.isArray(cfg)) {
            for (const item of cfg) extractFromMediaConfig(item, depth + 1);
            return;
          }
          if (typeof cfg === 'object') {
            const direct = cfg.file || cfg.src || cfg.source || cfg.url || cfg.streamUrl || cfg.videoUrl;
            if (direct && typeof direct === 'string' && direct.startsWith('http') && !capturedSet.has(direct)) {
              capturedSet.add(direct);
              window.__capturedMediaUrls.push(direct);
              window.__jwSetupCapturedUrls.push(direct);
            }
            if (cfg.sources) extractFromMediaConfig(cfg.sources, depth + 1);
            if (cfg.allSources) extractFromMediaConfig(cfg.allSources, depth + 1);
            if (cfg.playlist) extractFromMediaConfig(cfg.playlist, depth + 1);
            if (cfg.items) extractFromMediaConfig(cfg.items, depth + 1);
          }
        };

        // Trap window.playlist (catches inline player configurations before setup() runs)
        try {
          let _globalPlaylist = window.playlist;
          Object.defineProperty(window, 'playlist', {
            configurable: true,
            enumerable: true,
            get() { return _globalPlaylist; },
            set(val) {
              _globalPlaylist = val;
              try { extractFromMediaConfig(val); } catch (e) { }
            }
          });
        } catch (e) { }

        const tryInterceptJwplayer = () => {
          try {
            if (typeof jwplayer !== 'function') return false;
            const origJwplayer = jwplayer;
            const proxyJwplayer = function (...args) {
              const instance = origJwplayer.apply(this, args);
              if (instance && instance.setup && !instance.__setupIntercepted) {
                const origSetup = instance.setup.bind(instance);
                instance.setup = function (config) {
                  try {
                    if (config) {
                      if (config.live === true || config.isLive === true) {
                        window.__isLiveDetected = true;
                      }
                      extractFromMediaConfig(config);
                    }
                  } catch (e) { }
                  return origSetup(config);
                };
                instance.__setupIntercepted = true;
              }
              return instance;
            };
            // Copy static properties (version, key, etc.)
            for (const key of Object.getOwnPropertyNames(origJwplayer)) {
              try { if (key !== 'length' && key !== 'name' && key !== 'prototype') proxyJwplayer[key] = origJwplayer[key]; } catch (e) { }
            }
            try { window.jwplayer = proxyJwplayer; } catch (e) { }
            return true;
          } catch (e) { return false; }
        };
        // Try immediately and then periodically (WASM may define jwplayer late)
        if (!tryInterceptJwplayer()) {
          let jwCheckCount = 0;
          const jwCheckInterval = setInterval(() => {
            if (tryInterceptJwplayer() || ++jwCheckCount > 100) clearInterval(jwCheckInterval);
          }, 200);
        }
      });

      /* ── Route handler ──────────────────────────── */
      await page.route('**/*', async (route) => {
        const request = route.request();
        const url = request.url();
        const resourceType = request.resourceType();
        const requestHeaders = request.headers();

        // ◄ [CHANGE 4] POST body media URL mining ──────────────────────────
        // Some custom players (especially proprietary IPTV panels and embed APIs)
        // request manifests via HTTP POST rather than GET. page.route only hands
        // us the URL — we must explicitly call request.postData() to inspect the
        // body.  We scan both raw text and JSON-encoded payloads for media URLs
        // before continuing with the rest of the route logic.
        if (request.method() === 'POST') {
          try {
            const postData = request.postData();
            if (postData && postData.length > 0 && postData.length < 65_536) {
              // ── Pass 1: scan raw text for bare URLs ──
              const rawMatches = postData.matchAll(RE_VIDEO_URL_IN_TEXT);
              for (const m of rawMatches) {
                const postUrl = m[0];
                if (shouldAcceptCapturedUrl(postUrl, 'post-body') && addCapturedUrl(postUrl)) {
                  console.log(`[PLAYWRIGHT][POST-BODY] Media URL in POST body: ${postUrl.substring(0, 120)}`);
                  onMediaCaptured(postUrl);
                }
              }
              // ── Pass 2: parse as JSON and scan stringified form ──
              if (postData.trimStart().startsWith('{') || postData.trimStart().startsWith('[')) {
                try {
                  const parsed = JSON.parse(postData);
                  const flatJson = JSON.stringify(parsed);
                  const jsonMatches = flatJson.matchAll(RE_VIDEO_URL_IN_TEXT);
                  for (const m of jsonMatches) {
                    const postUrl = m[0];
                    if (shouldAcceptCapturedUrl(postUrl, 'post-json') && addCapturedUrl(postUrl)) {
                      console.log(`[PLAYWRIGHT][POST-JSON] Media URL in POST JSON body: ${postUrl.substring(0, 120)}`);
                      onMediaCaptured(postUrl);
                    }
                  }
                } catch { /* not valid JSON — ignore */ }
              }
            }
          } catch { /* postData() unavailable on this request type — non-fatal */ }
        }

        // ─── Block chrome-extension:// & chrome:// URLs ───────────────────
        // Playwright's Chrome for Testing has no extensions installed.
        // Letting these requests through triggers Chromium's built-in
        // "This page has been blocked" error page, which can replace an
        // entire iframe (including the video player) with a sad-face icon.
        // Silently fulfill them with benign empty content instead.
        if (url.startsWith('chrome-extension://') || url.startsWith('chrome://')) {
          if (resourceType === 'subdocument' || resourceType === 'document') {
            return route.fulfill({
              status: 200,
              contentType: 'text/html',
              body: '<html><head></head><body></body></html>'
            }).catch(() => { });
          }
          if (resourceType === 'script') {
            return route.fulfill({
              status: 200,
              contentType: 'application/javascript',
              body: '/* chrome-extension blocked */'
            }).catch(() => { });
          }
          if (resourceType === 'stylesheet') {
            return route.fulfill({
              status: 200,
              contentType: 'text/css',
              body: '/* chrome-extension blocked */'
            }).catch(() => { });
          }
          return route.abort().catch(() => { });
        }

        // 0. Defensively harvest player iframes directly from the network layer!
        // This ensures we catch dynamically injected Vue/React players BEFORE the DOM scanner even runs.
        if (resourceType === 'document' || resourceType === 'subdocument') {
          console.log(`[PLAYWRIGHT][DEBUG-FRAME] ${resourceType}: ${url}`);
          try {
            const urlObj = new URL(url);
            const pageObj = new URL(pageUrl);
            const isPlayerPath = /(?:embed|video|player|watch)/i.test(urlObj.pathname);
            if (urlObj.hostname !== pageObj.hostname || isPlayerPath) {
              candidateIframes.add(url);
            }
          } catch { }
        }

        // 1. Block heavy resource types (skip for same-origin to prevent breakage)
        const isSameOrigin = extractHostname(url).endsWith(extractHostname(pageUrl));
        if (BLOCKED_RESOURCE_TYPES.has(resourceType) && !isSameOrigin) {
          return route.abort().catch(() => { });
        }

        // 2. Provider-specific interception (generic hook)
        const providerHandled = await providerRegistry?.runRouteInterceptors?.({
          pageUrl, route, request, page,
          capturedUrls, capturedSubtitles,
          state: providerState, parsePotentialJsonOutput
        });
        if (providerHandled?.handled) return;

        // 3. Block / shim ads & trackers (AdGuard parity: uses actual initiator frame URL + redirect shims)
        if (getAdblockEnabled()) {
          let requestFrame = null;
          let frameUrl = '';
          try {
            requestFrame = request.frame();
            frameUrl = requestFrame?.url() || '';
          } catch { }
          const isChildFrameDoc = resourceType === 'document' && requestFrame != null && requestFrame !== page.mainFrame();
          const evalResourceType = isChildFrameDoc ? 'subdocument' : resourceType;

          const fulfillRedirectShim = (shim) => {
            const body = shim.isBase64 ? Buffer.from(shim.body, 'base64') : String(shim.body ?? '');
            return route.fulfill({
              status: 200,
              contentType: shim.contentType || 'text/plain',
              headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': '*',
                'Cache-Control': 'no-store',
              },
              body,
            }).catch(() => { });
          };

          const silentlyKillRequest = () => {
            if (evalResourceType === 'subdocument' || evalResourceType === 'document') {
              return route.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><html><head><title></title></head><body></body></html>' }).catch(() => { });
            }
            if (evalResourceType === 'image') {
              const transparentGif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
              return route.fulfill({ status: 200, contentType: 'image/gif', body: transparentGif }).catch(() => { });
            }
            if (evalResourceType === 'script') {
              return route.fulfill({ status: 200, contentType: 'application/javascript', body: '(function() {})()' }).catch(() => { });
            }
            if (evalResourceType === 'stylesheet') {
              return route.fulfill({ status: 200, contentType: 'text/css', body: '' }).catch(() => { });
            }
            return route.abort().catch(() => { });
          };

          const decision = adBlockManager?.evaluateCaptureRequest
            ? adBlockManager.evaluateCaptureRequest({
              url,
              sourceUrl: frameUrl && frameUrl.startsWith('http') ? frameUrl : pageUrl,
              topLevelUrl: pageUrl,
              resourceType: evalResourceType,
              isMainFrame: evalResourceType === 'document' && !isChildFrameDoc,
            })
            : { action: adBlockManager?.shouldBlockForCapture?.(url, pageUrl, evalResourceType) ? 'block' : 'allow', redirect: null, reason: 'legacy-block' };

          if (decision.action !== 'allow') {
            markAdUrl(url, decision.reason || 'adblock-route');
            if (decision.action === 'redirect' && decision.redirect) {
              console.log(`[AdBlock][SHIM:${decision.redirect.filename || 'noop'}] (${decision.reason || 'adguard'}) ${url.substring(0, 120)}`);
              return fulfillRedirectShim(decision.redirect);
            }
            console.log(`[AdBlock][ENGINE] Blocked (${decision.reason || 'rule'}): ${url.substring(0, 120)}`);
            return silentlyKillRequest();
          }
          if (isNuclearBlockedDomain(extractHostname(url))) {
            markAdUrl(url, 'nuclear-domain');
            console.log(`[AdBlock][NUCLEAR] Blocked: ${url.substring(0, 120)}`);
            return silentlyKillRequest();
          }
          if (url.includes('disable-devtool')) {
            return silentlyKillRequest();
          }
        }

        // 4. Capture subtitles
        if (RE_SUBTITLE_EXT.test(url) && !isLikelyThumbnailUrl(url)) {
          const eligible = ['fetch', 'xhr', 'other', 'media'].includes(resourceType);
          if (eligible) {
            const language = extractLanguageFromUrl(url);
            console.log(`[SUBTITLE] Captured: ${url} (lang: ${language || 'unknown'})`);
            capturedSubtitles.set(url, buildCapturedSubtitleDescriptor({
              url, language, label: null, kind: 'subtitles'
            }));
          }
        }

        // 5. Capture media URLs (ENHANCED with validation)
        const isMedia = isMediaUrl(url);
        const isMediaResource = resourceType === 'media';

        if ((isMedia || isMediaResource) && !capturedUrls.has(url)) {
          // Run acceptance check
          if (shouldAcceptCapturedUrl(url, 'route')) {
            console.log(`[PLAYWRIGHT][CAPTURE] ${url} (type=${resourceType}${isMediaResource ? ' [browser-media]' : ''})`);
            addCapturedUrl(url);
            rememberRequestHeaders(url, requestHeaders);

            // ── FIX 3b: Record which frame initiated this media request ──
            // request.frame() returns the Playwright Frame object that made
            // this request.  For iframe-embedded players, this is the iframe's
            // frame, NOT the top-level page.  We store its URL so that the
            // correct Referer is used during playback.
            try {
              const requestFrame = request.frame();
              if (requestFrame && requestFrame !== page.mainFrame()) {
                const frameUrl = requestFrame.url();
                if (frameUrl && frameUrl !== 'about:blank' && !frameUrl.startsWith('data:')) {
                  urlFrameOrigin.set(url, frameUrl);
                  console.log(`[PLAYWRIGHT][FRAME-ORIGIN] ${url.substring(0, 80)} ← frame: ${frameUrl.substring(0, 80)}`);
                }
              }
            } catch { /* frame may have detached — non-fatal */ }

            if (isMediaResource) {
              setUrlContext(url, { confirmedByContentType: true, observedAsCurrentPlayback: true, fromMediaResource: true });
            } else {
              setUrlContext(url, { fromMediaResource: false });
            }
            onMediaCaptured(url, urlContext.get(url));
          }
        } else if ((isMedia || isMediaResource) && capturedUrls.has(url)) {
          rememberRequestHeaders(url, requestHeaders);
        }

        // ── Strip iframe-blocking headers for iframe (sub-frame) navigations ──
        // Playwright reports iframe navigations as resourceType 'document' (NOT
        // 'subdocument' — that type doesn't exist in Playwright/CDP).  We detect
        // iframe requests by checking if the request's frame is a child frame.
        // Sites return X-Frame-Options, COEP, COOP, CORP headers that cause
        // Chromium to show chrome-error://chromewebdata/ ("blocked by Chromium").
        // We intercept the response, strip those headers, and fulfill cleanly.
        const requestFrame = request.frame();
        const isIframeNavigation = resourceType === 'document'
          && requestFrame != null
          && requestFrame !== page.mainFrame();

        if (isIframeNavigation) {
          try {
            const response = await route.fetch();
            const headers = response.headers();
            // Strip all headers that can block iframe embedding
            delete headers['x-frame-options'];
            delete headers['content-security-policy'];
            delete headers['content-security-policy-report-only'];
            delete headers['cross-origin-embedder-policy'];
            delete headers['cross-origin-opener-policy'];
            delete headers['cross-origin-resource-policy'];
            // ── FIX 5: Set permissive Referrer-Policy on iframe responses ──
            // This ensures sub-requests from the iframe (e.g., megaplay.buzz
            // fetching from nekostream.site) carry the full iframe URL as the
            // Referer, which is what the CDN validates against.
            headers['referrer-policy'] = 'no-referrer-when-downgrade';
            console.log(`[PLAYWRIGHT][IFRAME-UNBLOCK] Stripped blocking headers for: ${url.substring(0, 120)}`);
            return route.fulfill({ response, headers }).catch(() => { });
          } catch (e) {
            console.log(`[PLAYWRIGHT][IFRAME-UNBLOCK] fetch/fulfill failed for ${url.substring(0, 80)}: ${e?.message || e}`);
            return route.continue().catch(() => { });
          }
        }

        return route.continue().catch(() => { });
      });

      /* ── Response listener (ENHANCED) ──────────────────────── */
      page.on('console', msg => {
        if (msg.type() === 'error' || msg.type() === 'warning') {
          console.log(`[PLAYWRIGHT][PAGE-LOG] ${msg.type()}: ${msg.text()}`);
        }
      });

      page.on('response', async (response) => {
        try {
          const url = response.url();
          const status = response.status();
          const headers = response.headers();
          const contentType = headers['content-type'] || '';
          const contentLength = parseInt(headers['content-length'] || '0', 10);
          const resourceType = response.request().resourceType();

          // Media Heuristic Check (context-aware — passes initiator frame + pageUrl)
          if (contentType.startsWith('video/') || resourceType === 'media') {
            // Exempt CENC-encrypted segments and DASH/HLS fragments from ad-media heuristic.
            // These use .mp4 extension but are legitimate stream segments, not ads.
            const isCencOrSegment = /(?:_cenc_|_init\.|seg(?:ment)?[-_]?\d|chunk[-_]?\d|frag(?:ment)?[-_]?\d)/i.test(url)
              || /\.(?:m4s|ts)(?:\/)?(?:\?|#|$)/i.test(url)
              || /[?&](?:bytestart|byteend|range)=\d+/i.test(url);
            let respFrameUrl = '';
            try { respFrameUrl = response.frame()?.url() || ''; } catch { }
            if (!isCencOrSegment && adBlockManager?.isPotentialAdMedia({
              url,
              contentType,
              contentLength,
              pageUrl,
              sourceUrl: respFrameUrl || urlFrameOrigin.get(url) || pageUrl
            })) {
              console.log(`[AdBlock][HEURISTIC] Flagged & purged potential ad-media: ${url} (${contentLength} bytes)`);
              markAdUrl(url, 'response-ad-heuristic');
              return;
            }
            if (contentLength > 0) {
              setUrlContext(url, { contentLength });
            }
          }
          const location = headers['location'];
          if (location) {
            const resolvedUrl = new URL(location, url).toString();
            if (isMediaUrl(resolvedUrl) && shouldAcceptCapturedUrl(resolvedUrl, 'redirect') && addCapturedUrl(resolvedUrl)) {
              console.log(`[PLAYWRIGHT][REDIRECT] ${resolvedUrl}`);
              onMediaCaptured(resolvedUrl);
            }
          }

          // ── ClearKey DRM extraction from HTML responses (iframe pages) ──
          // The iframe content can't be accessed via page.frames() in some cases,
          // but its HTML response IS captured here. Scan for clearKeys patterns.
          if (!globalCapturedDrmKeys && status >= 200 && status < 400) {
            const ctLower = (contentType || '').toLowerCase();
            if ((ctLower.includes('text/html') || ctLower.includes('json') || ctLower.includes('javascript')) && contentLength < 500000) {
              try {
                const body = await Promise.race([
                  response.text(),
                  new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))
                ]).catch(() => '');
                if (body && /clearKeys/i.test(body)) {
                  const ckMatch = body.match(/clearKeys\s*:\s*\{([^}]+)\}/i);
                  if (ckMatch) {
                    const inner = ckMatch[1];
                    const pairs = {};
                    const pairRe = /['"]([0-9a-fA-F]{16,64})['"]\s*:\s*['"]([0-9a-fA-F]{16,64})['"]/g;
                    let m;
                    while ((m = pairRe.exec(inner)) !== null) {
                      pairs[m[1]] = m[2];
                    }
                    if (Object.keys(pairs).length > 0) {
                      globalCapturedDrmKeys = pairs;
                      console.log('[PLAYWRIGHT][HTML-DRM] Extracted ClearKeys from HTML response:', url.substring(0, 80));
                      console.log('[PLAYWRIGHT][HTML-DRM] Keys:', JSON.stringify(pairs));
                    }
                  }
                }
              } catch (e) {
                // Non-fatal: body read failed
              }
            }
          }

          if (status < 200 || status >= 400) return;

          const ct = (headers['content-type'] || '').toLowerCase();
          const hostname = extractHostname(url);

          // NEW: Track content-length for all captured URLs
          if (contentLength > 0 && capturedUrls.has(url)) {
            setUrlContext(url, { contentLength });
          }

          // ─ A: Content-type based detection ─
          const isMediaCT = RE_MEDIA_CONTENT_TYPE.test(ct) && !(ct.includes('octet-stream') && !isMediaUrl(url));
          if (isMediaCT && !RE_BLANK_MP4.test(url) && shouldAcceptCapturedUrl(url, 'content-type') && addCapturedUrl(url)) {
            console.log(`[PLAYWRIGHT][CT-SNIFF] ${url} (${ct}, ${contentLength} bytes)`);
            setUrlContext(url, { confirmedByContentType: true, contentLength });
            onMediaCaptured(url, urlContext.get(url));
          } else if (isMediaCT && capturedUrls.has(url)) {
            // URL was already captured from route handler but lacked content-type confirmation.
            // Now that we have the response, enrich its context and re-trigger scoring.
            const existingCtx = urlContext.get(url) || {};
            if (!existingCtx.confirmedByContentType) {
              console.log(`[PLAYWRIGHT][CT-ENRICH] ${url} (${ct}, ${contentLength} bytes)`);
              setUrlContext(url, { confirmedByContentType: true, contentLength });
              onMediaCaptured(url, urlContext.get(url));
            }
          }

          // ─ B: Content-Disposition based detection ─
          const disposition = headers['content-disposition'] || '';
          if (disposition && RE_MEDIA_DISPOSITION.test(disposition) && shouldAcceptCapturedUrl(url, 'disposition') && addCapturedUrl(url)) {
            console.log(`[PLAYWRIGHT][DISPOSITION] ${url} (${disposition})`);
            setUrlContext(url, { confirmedByContentType: true, contentLength });
            onMediaCaptured(url, urlContext.get(url));
          }

          // ─ C: Large response from CDN hostname ─
          if (
            contentLength > 1_000_000 &&
            isCdnHostname(hostname) &&
            !RE_STATIC_ASSET.test(url) &&
            !isLikelyAdUrl(url) &&
            !isLikelyPreviewMedia(url) &&
            (ct.includes('octet-stream') || ct.includes('video') || ct === '' || !ct) &&
            addCapturedUrl(url)
          ) {
            console.log(`[PLAYWRIGHT][LARGE-CDN] ${url} (${contentLength} bytes, ct=${ct || 'none'})`);
            setUrlContext(url, { confirmedByContentType: !!ct.includes('video'), contentLength });
            onMediaCaptured(url, urlContext.get(url));
          }

          // ─ D: Accept-Ranges + large response ─
          if (
            headers['accept-ranges'] === 'bytes' &&
            contentLength > 5_000_000 &&
            !RE_STATIC_ASSET.test(url) &&
            !isLikelyAdUrl(url) &&
            !isLikelyPreviewMedia(url) &&
            addCapturedUrl(url)
          ) {
            console.log(`[PLAYWRIGHT][RANGE-STREAM] ${url} (${contentLength} bytes)`);
            setUrlContext(url, { contentLength });
            onMediaCaptured(url, urlContext.get(url));
          }

          // ─ E: Update content-length context for already-captured URLs ─
          if (contentLength > 0 && capturedUrls.has(url)) {
            setUrlContext(url, { contentLength });
          }

          // ─ E: Network Debugging (Fetch/XHR) ─
          const rt = response.request().resourceType();
          if ((rt === 'fetch' || rt === 'xhr') && !RE_STATIC_ASSET.test(url)) {
            console.log(`[PLAYWRIGHT][DEBUG] ${rt.toUpperCase()}: ${url.substring(0, 100)} (status=${status}, ct=${ct})`);
          }

          // ─ F: JSON mining ─
          if ((ct.includes('json') || ct.includes('ld+json')) && (rt === 'fetch' || rt === 'xhr')) {
            console.log(`[PLAYWRIGHT][DEBUG] Intercepted JSON response from: ${url.substring(0, 100)}`);
            const cl = parseInt(headers['content-length'] || '0', 10);
            if (cl > MAX_JSON_BODY) {
              console.log(`[PLAYWRIGHT][DEBUG] Skipping JSON: body too large (${cl} bytes)`);
              return;
            }
            const body = await Promise.race([
              response.text(),
              new Promise((_, rej) => setTimeout(() => rej(new Error('body timeout')), RESPONSE_BODY_TIMEOUT_MS))
            ]).catch(() => '');
            if (!body || body.length > MAX_JSON_BODY) return;

            // ── FIX D: Determine the iframe frame that issued THIS JSON request ──
            // When a player iframe (e.g. megaplay.buzz) fetches its source API and
            // the response body contains the real CDN URL (e.g. nekostream.site),
            // those mined URLs have never been "requested" by any frame directly, so
            // urlFrameOrigin has no entry for them.  buildFallbackProxyHeaders then
            // falls back to the top-level page URL, causing 403s from CDNs that
            // validate Referer against the embedding player (iframe) origin.
            // We capture the JSON request's frame here and inherit it to every URL
            // mined from this body.
            let _jsonFrameUrl = null;
            try {
              const _jsonFrame = response.request().frame();
              if (_jsonFrame && _jsonFrame !== page.mainFrame()) {
                const _furl = _jsonFrame.url();
                if (_furl && _furl !== 'about:blank' && !_furl.startsWith('data:')) {
                  _jsonFrameUrl = _furl;
                }
              }
            } catch { /* frame detached — non-fatal */ }

            // Helper: inherit frame origin for a newly captured JSON-mined URL
            const _inheritJsonFrame = (minedUrl) => {
              if (_jsonFrameUrl && !urlFrameOrigin.has(minedUrl)) {
                urlFrameOrigin.set(minedUrl, _jsonFrameUrl);
                console.log(
                  `[PLAYWRIGHT][FRAME-ORIGIN-INHERIT] ${minedUrl.substring(0, 60)} ← ${_jsonFrameUrl.substring(0, 60)}`
                );
              }
            };

            // Pattern 1: URLs with media extensions
            const urlPattern = /https?:[\\\\/]+[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts|m4s|mp4a|mp4v)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
            const matches = body.match(urlPattern);
            if (matches) {
              for (const raw of matches) {
                const cleaned = cleanExtractedUrl(raw);
                if (cleaned && shouldAcceptCapturedUrl(cleaned, 'json-mine')) {
                  const ctx = { fromApiJson: true, source: 'json-mine' };
                  setUrlContext(cleaned, ctx);
                  if (addCapturedUrl(cleaned)) {
                    _inheritJsonFrame(cleaned);
                    console.log(`[PLAYWRIGHT][JSON-MINE] ${cleaned}`);
                    onMediaCaptured(cleaned, urlContext.get(cleaned));
                  }
                }
              }
            }

            // Pattern 2: DASH objects (Deep Scanning)
            try {
              const jsonData = JSON.parse(body);
              const scanJson = (obj, depth = 0) => {
                if (!obj || typeof obj !== 'object' || depth > 8) return;

                // Look for DASH structures (Bilibili, etc.)
                if (obj.dash && typeof obj.dash === 'object') {
                  const d = obj.dash;
                  const streamUrls = [];
                  if (Array.isArray(d.video)) d.video.forEach(v => { if (v.base_url || v.baseUrl) streamUrls.push(v.base_url || v.baseUrl); });
                  if (Array.isArray(d.audio)) d.audio.forEach(a => { if (a.base_url || a.baseUrl) streamUrls.push(a.base_url || a.baseUrl); });

                  for (const su of streamUrls) {
                    const ctx = { source: 'json-dash-scan' };
                    setUrlContext(su, ctx);
                    if (addCapturedUrl(su)) {
                      console.log(`[PLAYWRIGHT][JSON-DASH] ${su}`);
                      onMediaCaptured(su, urlContext.get(su));
                    }
                  }
                }

                // Recursive scan
                for (const k in obj) {
                  if (Object.prototype.hasOwnProperty.call(obj, k)) scanJson(obj[k], depth + 1);
                }
              };
              scanJson(jsonData);
            } catch (e) {
              // Not a valid JSON or failed to parse
            }
            // Pattern 2b: Relative media paths in JSON (NEW)
            const relativeMediaPattern = /\/[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts|m4s|mp4a|mp4v)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
            const relMatches = body.match(relativeMediaPattern);
            if (relMatches) {
              for (const raw of relMatches) {
                try {
                  // ── FIX E: Skip protocol-relative fragments ──
                  // The relative regex may match the substring starting at the second
                  // slash of "://" in an absolute URL, producing "//host/path/file.m3u8".
                  // new URL('//host/…', pageUrl) resolves using pageUrl's protocol but
                  // keeps the double-slash in the path -> malformed URL -> dedup noise.
                  // These absolute URLs are already caught by Pattern 1 (urlPattern) above.
                  if (raw.startsWith('//')) continue;

                  const resolved = new URL(raw, pageUrl).toString();
                  // Collapse any double-slashes in the path that crept in via JSON escaping
                  const normalised = resolved.replace(/([^:])\/\/+/g, '$1/');
                  if (shouldAcceptCapturedUrl(normalised, 'json-relative-mine')) {
                    const ctx = { fromApiJson: true, source: 'json-relative-mine' };
                    setUrlContext(normalised, ctx);
                    if (addCapturedUrl(normalised)) {
                      _inheritJsonFrame(normalised); // FIX D (cont.)
                      console.log(`[PLAYWRIGHT][JSON-REL-MINE] ${normalised}`);
                      onMediaCaptured(normalised, urlContext.get(normalised));
                    }
                  }
                } catch { }
              }
            }
            // Pattern 2c: Extensionless CDN URLs in JSON
            const cdnPattern = /https?:[\\\/]+(?:cache|cdn|media|video|stream|files?|sv|node|edge)\d*\.[^\s"'<>\]}{]{20,}/gi;
            const cdnMatches = body.match(cdnPattern);
            if (cdnMatches) {
              for (const raw of cdnMatches) {
                const cleaned = cleanExtractedUrl(raw);
                if (cleaned && shouldAcceptCapturedUrl(cleaned, 'json-cdn-mine')) {
                  const ctx = { fromCdnJsonMine: true, source: 'json-cdn-mine' };
                  setUrlContext(cleaned, ctx);
                  if (addCapturedUrl(cleaned)) {
                    console.log(`[PLAYWRIGHT][JSON-CDN-MINE] ${cleaned}`);
                    onMediaCaptured(cleaned, urlContext.get(cleaned));
                  }
                }
              }
            }

            // Pattern 3: Parsed JSON field mining
            try {
              const json = JSON.parse(body);
              const mineObject = (obj, depth = 0) => {
                if (!obj || typeof obj !== 'object' || depth > 5) return;
                if (Array.isArray(obj)) { obj.forEach(item => mineObject(item, depth + 1)); return; }
                // EXPANDED mediaKeys: covers primary, alternative/HD/SD variant keys,
                // sequentially-numbered fallback URLs, and common white-label field names.
                const mediaKeys = [
                  // Primary / universal
                  'url', 'src', 'source', 'file', 'stream', 'path', 'link',
                  'hls', 'dash', 'mp4', 'webm', 'ogv',
                  // video_* / videoX snake_case + camelCase
                  'video_url', 'videoUrl', 'video_src', 'videoSrc',
                  'video_file', 'videoFile', 'video_link', 'videoLink',
                  'video_path', 'videoPath', 'video_stream', 'videoStream',
                  // stream_* / streamX
                  'stream_url', 'streamUrl', 'stream_src', 'streamSrc',
                  'stream_file', 'streamFile', 'stream_link', 'streamLink',
                  // playback_* / playbackX
                  'playback_url', 'playbackUrl', 'playback_src', 'playbackSrc',
                  // media_* / mediaX
                  'media_url', 'mediaUrl', 'media_src', 'mediaSrc',
                  'media_file', 'mediaFile', 'media_link', 'mediaLink',
                  // download_* / downloadX
                  'download_url', 'downloadUrl', 'download_src', 'downloadSrc',
                  'download_link', 'downloadLink',
                  // view_* / viewX
                  'view_url', 'viewUrl', 'view_src', 'viewSrc', 'view_link', 'viewLink',
                  // content_* / contentX
                  'content_url', 'contentUrl', 'content_src', 'contentSrc',
                  // manifest_* / manifestX
                  'manifest_url', 'manifestUrl', 'manifest_src', 'manifestSrc',
                  // hls_* / hlsX
                  'hls_url', 'hlsUrl', 'hls_src', 'hlsSrc', 'hls_link', 'hlsLink',
                  // dash_* / dashX
                  'dash_url', 'dashUrl', 'dash_src', 'dashSrc',
                  // progressive / direct
                  'progressive_url', 'progressiveUrl', 'direct_url', 'directUrl',
                  // Alternative / HD / SD variant keys (multi-quality patterns)
                  'url_alt', 'urlAlt', 'alt_url', 'altUrl',
                  'video_alt_url', 'videoAltUrl', 'alt_video_url', 'altVideoUrl',
                  'video_alt_src', 'videoAltSrc', 'alt_video_src', 'altVideoSrc',
                  'url_hd', 'urlHd', 'hd_url', 'hdUrl', 'hd_src', 'hdSrc',
                  'url_sd', 'urlSd', 'sd_url', 'sdUrl', 'sd_src', 'sdSrc',
                  'url_4k', 'url4k', 'url_2160p', 'url2160p',
                  'url_1080p', 'url1080p', 'url_720p', 'url720p',
                  'url_480p', 'url480p', 'url_360p', 'url360p', 'url_240p', 'url240p',
                  'src_hd', 'srcHd', 'src_sd', 'srcSd',
                  'src_1080p', 'src_720p', 'src_480p', 'src_360p',
                  // Sequentially numbered fallbacks (url1, url2, src1, src2, file1 …)
                  'url1', 'url2', 'url3', 'src1', 'src2', 'src3',
                  'file1', 'file2', 'file3', 'link1', 'link2', 'link3',
                  'alt_url1', 'alt_url2', 'alt_url3', 'altUrl1', 'altUrl2', 'altUrl3',
                  'video_alt_url1', 'video_alt_url2', 'video_alt_url3',
                  'videoAltUrl1', 'videoAltUrl2', 'videoAltUrl3',
                  'fallback_url1', 'fallback_url2', 'fallback_url3',
                  'backup_url1', 'backup_url2', 'backup_url3',
                  // Flash-era / white-label field names
                  'flashvars_url', 'flvUrl', 'flv_url', 'rtmpUrl', 'rtmp_url',
                  'fileUrl', 'file_url', 'videoURL', 'streamURL', 'mediaURL',
                  // Clip / episode / show fields
                  'clip_url', 'clipUrl', 'clip_src', 'clipSrc',
                  'episode_url', 'episodeUrl', 'show_url', 'showUrl',
                  // Raw / original / encoded variants
                  'raw_url', 'rawUrl', 'original_url', 'originalUrl',
                  'encoded_url', 'encodedUrl', 'transcoded_url', 'transcodedUrl',
                  // Fallback / backup / mirror
                  'fallback_url', 'fallbackUrl', 'backup_url', 'backupUrl',
                  'mirror_url', 'mirrorUrl', 'cdn_url', 'cdnUrl',
                ];
                for (const key of mediaKeys) {
                  const rawVal = obj[key];
                  if (typeof rawVal === 'string' && rawVal.length > 0) {
                    let val = rawVal;
                    // Auto-resolve relative paths found in API responses
                    if (val.startsWith('/')) {
                      try { val = new URL(val, pageUrl).toString(); } catch { }
                    }
                    if (val.startsWith('http') && !isLikelyAdUrl(val) && !isLikelyPageUrl(val)) {
                      // Relax the isMediaUrl check for known keys, but keep CDN check as fallback
                      if (isMediaUrl(val) || isCdnHostname(extractHostname(val)) || /view|download/i.test(key)) {
                        console.log(`[PLAYWRIGHT][JSON-KEY:${key}] Found candidate: ${val}`);
                        const structuredContext = {
                          fromApiJson: true,
                          apiKey: key,
                          fromStructuredData: /contenturl|embedurl|sourceurl|videourl|streamurl|viewurl|downloadurl/i.test(String(key || '').replace(/_/g, ''))
                        };
                        setUrlContext(val, structuredContext);
                        if (addCapturedUrl(val)) {
                          _inheritJsonFrame(val); // FIX D (cont.)
                          onMediaCaptured(val, structuredContext);
                        }
                      }
                    }
                  }
                }

                // Generic suffix-based mining for numbered/variant media keys not listed explicitly
                for (const [rawKey, rawVal] of Object.entries(obj)) {
                  if (typeof rawVal !== 'string' || !rawVal.startsWith('http') || isLikelyAdUrl(rawVal) || isLikelyPageUrl(rawVal)) continue;
                  const key = String(rawKey || '');
                  if (!/(?:^|[_-])(url|src|file|link|stream|video|media|source)(?:\d+)?$/i.test(key) &&
                    !/(?:alt|hd|sd|4k|2160p|1080p|720p|480p|360p|240p|fallback|backup|mirror)/i.test(key)) {
                    continue;
                  }
                  if ((isMediaUrl(rawVal) || isCdnHostname(extractHostname(rawVal)))) {
                    const sfxCtx = { fromApiJson: true };
                    setUrlContext(rawVal, sfxCtx);
                    if (addCapturedUrl(rawVal)) {
                      console.log(`[PLAYWRIGHT][JSON-SUFFIX-KEY:${key}] ${rawVal}`);
                      onMediaCaptured(rawVal, urlContext.get(rawVal));
                    }
                  }
                }

                Object.values(obj).forEach(v => mineObject(v, depth + 1));
              };
              mineObject(json);
              if (ct.includes('ld+json')) {
                extractMediaUrlsFromJson(json, (capturedUrl, context = {}) => {
                  if (shouldAcceptCapturedUrl(capturedUrl, 'jsonld-response') && addCapturedUrl(capturedUrl)) {
                    console.log(`[PLAYWRIGHT][JSONLD-RESPONSE] ${capturedUrl}`);
                    if (context && Object.keys(context).length > 0) setUrlContext(capturedUrl, context);
                    onMediaCaptured(capturedUrl, context);
                  }
                });
              }
            } catch { }
          }

          // ─ G: HTML response mining ─
          if (
            (ct.includes('html') || ct.includes('xhtml')) &&
            (rt === 'fetch' || rt === 'xhr' || rt === 'document') &&
            url !== pageUrl
          ) {
            const cl = parseInt(headers['content-length'] || '0', 10);
            if (cl > MAX_HTML_BODY) return;
            const body = await Promise.race([
              response.text(),
              new Promise((_, rej) => setTimeout(() => rej(new Error('body timeout')), RESPONSE_BODY_TIMEOUT_MS))
            ]).catch(() => '');
            if (!body || body.length > MAX_HTML_BODY) return;

            // Match both absolute (http/https) and protocol-relative (//) media URLs
            const htmlUrlPattern = /(?:https?:|)\/\/[^\s"'<>\]}{]+?\.(?:m3u8|mpd|mp4|webm|mkv)(?:\/)?(?:[^\s"'<>\]}{]*)/gi;
            const htmlMatches = body.match(htmlUrlPattern);
            if (htmlMatches) {
              for (let raw of htmlMatches) {
                // Resolve protocol-relative URLs
                if (raw.startsWith('//')) raw = 'https:' + raw;
                const cleaned = cleanExtractedUrl(raw);
                if (cleaned && shouldAcceptCapturedUrl(cleaned, 'html-mine') && addCapturedUrl(cleaned)) {
                  console.log(`[PLAYWRIGHT][HTML-MINE] ${cleaned}`);
                  onMediaCaptured(cleaned);
                }
              }
            }

            const srcPattern = /(?:src|data-src|data-video-src)\s*=\s*["']([^"']+)/gi;
            let srcMatch;
            while ((srcMatch = srcPattern.exec(body)) !== null) {
              let src = srcMatch[1];
              // Resolve protocol-relative URLs
              if (src && src.startsWith('//')) src = 'https:' + src;
              if (src && src.startsWith('http') && !RE_BLOB_DATA.test(src)) {
                if ((isMediaUrl(src) || isCdnHostname(extractHostname(src))) &&
                  shouldAcceptCapturedUrl(src, 'html-src') && addCapturedUrl(src)) {
                  console.log(`[PLAYWRIGHT][HTML-SRC] ${src}`);
                  onMediaCaptured(src);
                }
              }
            }
          }

          // ─ H: Main page HTML -> extract <iframe src> for candidateIframes ─
          // This is critical: even if iframe document requests time out or never reach
          // the route handler, we still populate candidateIframes from the raw HTML.
          if (url === pageUrl && (ct.includes('html') || ct.includes('xhtml')) && rt === 'document') {
            try {
              const cl = parseInt(headers['content-length'] || '0', 10);
              if (cl <= MAX_HTML_BODY) {
                const body = await Promise.race([
                  response.text(),
                  new Promise((_, rej) => setTimeout(() => rej(new Error('body timeout')), RESPONSE_BODY_TIMEOUT_MS))
                ]).catch(() => '');
                if (body && body.length <= MAX_HTML_BODY) {
                  // Extract iframe src attributes (handles both absolute and protocol-relative URLs)
                  const iframeSrcPattern = /<iframe[^>]+src\s*=\s*["']([^"']+)["']/gi;
                  let iframeMatch;
                  while ((iframeMatch = iframeSrcPattern.exec(body)) !== null) {
                    let iframeSrc = iframeMatch[1];
                    // Resolve protocol-relative URLs
                    if (iframeSrc.startsWith('//')) iframeSrc = 'https:' + iframeSrc;
                    // Only add player-like iframes (video/embed/player/watch paths or cross-origin)
                    try {
                      const iframeUrlObj = new URL(iframeSrc, pageUrl);
                      const pageUrlObj = new URL(pageUrl);
                      const isPlayerPath = /(?:embed|video|player|watch)/i.test(iframeUrlObj.pathname);
                      const isCrossOrigin = iframeUrlObj.hostname !== pageUrlObj.hostname;
                      if (isPlayerPath || isCrossOrigin) {
                        const fullUrl = iframeUrlObj.href;
                        // Skip known ad domains
                        if (!isNuclearBlockedDomain(extractHostname(fullUrl))) {
                          candidateIframes.add(fullUrl);
                          console.log(`[PLAYWRIGHT][HTML-IFRAME] Extracted iframe candidate: ${fullUrl}`);
                        }
                      }
                    } catch { }
                  }
                }
              }
            } catch { }
          }
        } catch { }
      });

      /* ── Block popups ──────────────────────────────────────── */
      page.on('popup', async (popup) => {
        try {
          const popupUrl = popup.url();
          if (popupUrl && isMediaUrl(popupUrl) && shouldAcceptCapturedUrl(popupUrl, 'popup') && addCapturedUrl(popupUrl)) {
            console.log(`[PLAYWRIGHT][POPUP-MEDIA] ${popupUrl}`);
            onMediaCaptured(popupUrl);
          }
        } catch { }
        console.log('[PLAYWRIGHT] Popup blocked');
        await popup.close().catch(() => { });
      });

      /* ── Download listener ─────────────────────────────────── */
      page.on('download', async (download) => {
        try {
          const downloadUrl = download.url();
          if (downloadUrl && shouldAcceptCapturedUrl(downloadUrl, 'download') && addCapturedUrl(downloadUrl)) {
            console.log(`[PLAYWRIGHT][DOWNLOAD-EVENT] ${downloadUrl}`);
            setUrlContext(downloadUrl, { confirmedByContentType: true });
            onMediaCaptured(downloadUrl, urlContext.get(downloadUrl));
          }
        } catch { }
        await download.cancel().catch(() => { });
      });

      /* ── Navigate with retry logic ─────────────────────────── */
      let navSuccess = false;
      let navError = null;

      for (let attempt = 0; attempt <= NAV_RETRY_COUNT && !navSuccess; attempt++) {
        try {
          if (attempt > 0) {
            console.log(`[PLAYWRIGHT] Navigation retry ${attempt}/${NAV_RETRY_COUNT}...`);
            await new Promise(r => setTimeout(r, NAV_RETRY_DELAY_MS));
          }

          // First attempt: try 'domcontentloaded' for faster start
          // Retry attempts: use 'commit' which is even faster (page started loading)
          const waitUntil = attempt === 0 ? 'domcontentloaded' : 'commit';
          const timeout = attempt === 0 ? NAV_TIMEOUT_MS : Math.floor(NAV_TIMEOUT_MS * 0.7);

          reportProgress(
            attempt > 0
              ? 'Retrying page...'
              : (depth > 0 ? 'Loading embedded player...' : 'Loading source page...'),
            { phase: attempt > 0 ? 'retry' : 'nav', force: attempt > 0 }
          );
          await page.goto(pageUrl, { waitUntil, timeout });
          navSuccess = true;
          console.log(`[PLAYWRIGHT] Navigation succeeded (attempt ${attempt + 1}, waitUntil=${waitUntil})`);
        } catch (err) {
          navError = err;
          console.log(`[PLAYWRIGHT] Navigation attempt ${attempt + 1} failed: ${err.message?.substring(0, 100)}`);

          // Check if page actually loaded despite the timeout
          try {
            const url = page.url();
            if (url && url !== 'about:blank' && url.includes(new URL(pageUrl).hostname)) {
              console.log(`[PLAYWRIGHT] Page partially loaded, continuing anyway...`);
              navSuccess = true;
            }
          } catch { }
        }
      }

      // If all attempts failed but page has some content, try to continue anyway
      if (!navSuccess) {
        try {
          const hasContent = await page.evaluate(() => {
            return document.body && document.body.innerHTML.length > 100;
          }).catch(() => false);

          if (hasContent) {
            console.log(`[PLAYWRIGHT] Page has content despite navigation errors, continuing...`);
            navSuccess = true;
          }
        } catch { }
      }

      if (!navSuccess) {
        throw navError || new Error('Navigation failed after all retries');
      }

      // Give the page a moment to stabilize after navigation
      await new Promise(r => setTimeout(r, 500));

      /* ── Dismiss age-gate / consent overlays ────────────────── */
      try {
        const dismissed = await page.evaluate(() => {
          // Common age-gate / consent button selectors (text + class patterns)
          const selectors = [
            // website-style age gate
            'button.js-closeAgeModal',
            'button.buttonOver18',
            // Generic age-verification patterns
            'button[data-event="age_verification"]',
            '[class*="age-gate"] button',
            '[class*="agegate"] button',
            '[class*="age_gate"] button',
            '[class*="age-verify"] button',
            '[id*="age-gate"] button',
            '[id*="agegate"] button',
            // Cookie consent (can block interaction)
            'button[id*="cookie-accept"]',
            'button[class*="cookie-accept"]',
            'button[class*="consent-accept"]',
          ];
          for (const sel of selectors) {
            const btn = document.querySelector(sel);
            if (btn && btn.offsetParent !== null) {
              btn.click();
              return sel;
            }
          }
          // Text-based fallback: find buttons with age-gate text
          const buttons = document.querySelectorAll('button, a.button, a.btn, [role="button"]');
          for (const btn of buttons) {
            const text = (btn.textContent || '').trim().toLowerCase();
            if (
              (text.includes('18') && (text.includes('enter') || text.includes('agree') || text.includes('older') || text.includes('yes'))) ||
              (text.includes('enter') && text.includes('site')) ||
              text === 'i agree' ||
              text === 'enter'
            ) {
              if (btn.offsetParent !== null) {
                btn.click();
                return `text:"${text.substring(0, 40)}"`;
              }
            }
          }
          return null;
        });
        if (dismissed) {
          console.log(`[PLAYWRIGHT][AGE-GATE] Dismissed overlay via: ${dismissed}`);
          reportProgress('Dismissing page overlays...', { phase: 'overlay' });
          await new Promise(r => setTimeout(r, 1500));
        }
      } catch (e) {
        console.log(`[PLAYWRIGHT][AGE-GATE] No overlay or dismiss failed: ${e.message || e}`);
      }

      /* ── Universal State-Based Media Scanner ────────────────── */
      console.log('[PLAYWRIGHT][SCANNER] Scanning global state for structured media...');
      try {
        const structuredMedia = await page.evaluate(() => {
          const results = [];
          const seen = new Set();

          function scan(obj, depth = 0) {
            if (!obj || typeof obj !== 'object' || depth > 5 || seen.has(obj)) return;
            seen.add(obj);

            // Look for DASH structures
            if (obj.dash && typeof obj.dash === 'object') {
              const d = obj.dash;
              if (Array.isArray(d.video)) d.video.forEach(v => { if (v.base_url || v.baseUrl) results.push(v.base_url || v.baseUrl); });
              if (Array.isArray(d.audio)) d.audio.forEach(a => { if (a.base_url || a.baseUrl) results.push(a.base_url || a.baseUrl); });
            }

            // Look for common media keys
            const mediaKeys = ['playurl', 'playUrl', 'stream', 'manifest', 'src', 'url'];
            for (const key of mediaKeys) {
              if (obj[key] && typeof obj[key] === 'string' && obj[key].startsWith('http')) {
                if (/\.(m3u8|mpd|mp4|m4s|mp4a|mp4v)(?:$|\?|#)/i.test(obj[key])) {
                  results.push(obj[key]);
                }
              }
            }

            // Recurse
            for (const key in obj) {
              try {
                if (Object.prototype.hasOwnProperty.call(obj, key)) scan(obj[key], depth + 1);
              } catch { }
            }
          }

          // Scan common global state holders
          const candidates = [
            window.__initialState, window.__INITIAL_STATE__,
            window.__playinfo__, window.__PLAYER_CONFIG__,
            window.ytplayer, window._pageData,
            window.initials, window.xplayerSettings,
            window.videoModel, window.flashvars
          ];

          candidates.forEach(c => { if (c) scan(c); });
          return [...new Set(results)];
        }).catch(() => []);

        if (structuredMedia && structuredMedia.length > 0) {
          console.log(`[PLAYWRIGHT][SCANNER] Found ${structuredMedia.length} candidate streams via state scan`);
          for (const u of structuredMedia) {
            if (addCapturedUrl(u)) {
              console.log(`[PLAYWRIGHT][STATE-CAPTURE] ${u}`);
              setUrlContext(u, { source: 'universal-state-scan' });
              onMediaCaptured(u, { source: 'universal-state-scan' });
            }
          }
        }
      } catch (scanErr) {
        console.warn('[PLAYWRIGHT][SCANNER] State scan failed:', scanErr.message);
      }

      /* ── Declared-quality source scan ───────────────────────────
       *  Many players expose their full quality list as structured page
       *  data long before any network request reveals it:
       *    · noodlemagazine:  window.playlist.sources = [{file, label:'720'}, …]
       *    · website:         window.flashvars.mediaDefinitions = [{format:'hls', videoUrl, quality:['1080']}, …]
       *  The network sniffer only ever sees the rendition that auto-plays,
       *  so without this pass the quality menu collapses to a single entry.
       *  Generic shape rules (URL field + resolution label), no domain
       *  hardcoding. Results are tagged source='site-declared' and flow
       *  through the normal scoring/quality pipeline.
       * ─────────────────────────────────────────────────────────── */
      try {
        const declaredSources = await page.evaluate(() => {
          const out = [];
          const seenUrls = new Set();
          const seenObjs = new Set();
          const MEDIA_EXT = /\.(m3u8|mpd|mp4|webm|mkv|m4a|mp3|aac|ts)(?:$|[?#])/i;
          const URL_KEYS = ['file', 'url', 'videoUrl', 'src', 'source', 'link'];
          const LABEL_KEYS = ['label', 'quality', 'height', 'res', 'resolution'];
          const FORMAT_KEYS = ['format', 'type', 'mimeType', 'container'];
          const GOOD_FORMATS = ['mp4', 'hls', 'dash', 'webm', 'mkv', 'm3u8', 'mpd', 'mpegurl', 'dash+xml'];
          const DENY_GLOBALS = new Set([
            'window', 'document', 'location', 'navigator', 'history', 'performance',
            'localStorage', 'sessionStorage', 'caches', 'top', 'parent', 'self',
            'frames', 'globalThis', 'chrome', 'external', 'origin', 'close',
            'closed', 'length', 'customElements'
          ]);
          const MAX_DEPTH = 6;
          const MAX_RESULTS = 32;

          const isHttpUrl = (s) => typeof s === 'string' && /^https?:\/\//i.test(s);
          const parseRes = (val) => {
            if (val == null) return 0;
            if (Array.isArray(val)) val = val[0]; // website quality: ['1080']
            if (typeof val === 'number') {
              const r = Math.round(val);
              return (r >= 144 && r <= 4320 && r !== 264 && r !== 265) ? r : 0;
            }
            const raw = String(val).trim();
            if (!raw || /^(?:h|x)?26[45]$/i.test(raw)) return 0;
            if (/^(?:4k|uhd)$/i.test(raw)) return 2160;
            if (/^(?:2k|qhd)$/i.test(raw)) return 1440;
            if (/^(?:full\s*hd|fhd)$/i.test(raw)) return 1080;
            const m = raw.match(/(?:^|[^a-z0-9])(\d{3,4})\s*p(?:\b|[^a-z0-9])|^\s*(\d{3,4})\s*$/i);
            const n = m ? parseInt(m[1] || m[2], 10) : 0;
            return (n >= 144 && n <= 4320 && n !== 264 && n !== 265) ? n : 0;
          };
          const acceptFormat = (fmt) => {
            if (fmt == null) return true; // extension check already decided
            const f = String(fmt).toLowerCase();
            return GOOD_FORMATS.some((k) => f.includes(k));
          };

          const scanArray = (arr, depth) => {
            let consumedAsQualityList = false;
            for (const entry of arr) {
              if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
              let url = null;
              for (const k of URL_KEYS) {
                if (isHttpUrl(entry[k])) { url = entry[k]; break; }
              }
              if (!url) continue;
              if (!MEDIA_EXT.test(url)) {
                let fmt = null;
                for (const k of FORMAT_KEYS) {
                  if (entry[k] != null && typeof entry[k] !== 'object') { fmt = entry[k]; break; }
                }
                if (!acceptFormat(fmt)) continue;
              }
              let label = null;
              for (const k of LABEL_KEYS) {
                const v = entry[k];
                if (v != null && (typeof v === 'string' || typeof v === 'number' || Array.isArray(v))) { label = v; break; }
              }
              const res = parseRes(label);
              if (res <= 0) continue; // only resolution-labeled entries count as quality declarations
              consumedAsQualityList = true;
              if (!seenUrls.has(url)) {
                seenUrls.add(url);
                out.push({ url, res });
                if (out.length >= MAX_RESULTS) return true;
              }
            }
            return consumedAsQualityList;
          };

          const scan = (obj, depth) => {
            if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH || out.length >= MAX_RESULTS) return;
            if (seenObjs.has(obj)) return;
            seenObjs.add(obj);
            if (Array.isArray(obj)) {
              if (!scanArray(obj, depth)) {
                for (const entry of obj) { scan(entry, depth + 1); if (out.length >= MAX_RESULTS) return; }
              }
              return;
            }
            // Only recurse into plain JSON-ish objects (skip host objects, nodes, maps…)
            const proto = Object.prototype.toString.call(obj);
            if (proto !== '[object Object]') return;

            // Also check dictionary-style declared sources: e.g. { "1080p": "https://...mp4", "720p": ... }
            for (const key of Object.keys(obj)) {
              const res = parseRes(key);
              if (res > 0) {
                const val = obj[key];
                if (typeof val === 'string' && isHttpUrl(val) && MEDIA_EXT.test(val)) {
                  if (!seenUrls.has(val)) {
                    seenUrls.add(val);
                    out.push({ url: val, res });
                  }
                } else if (val && typeof val === 'object' && !Array.isArray(val)) {
                  let fmt = null;
                  for (const fk of FORMAT_KEYS) {
                    if (val[fk] != null && typeof val[fk] !== 'object') { fmt = val[fk]; break; }
                  }
                  for (const k of URL_KEYS) {
                    const candidateUrl = val[k];
                    if (isHttpUrl(candidateUrl) && (MEDIA_EXT.test(candidateUrl) || (fmt != null && acceptFormat(fmt))) && !seenUrls.has(candidateUrl)) {
                      seenUrls.add(candidateUrl);
                      out.push({ url: candidateUrl, res });
                      break;
                    }
                  }
                }
              }
            }

            for (const key of Object.keys(obj)) {
              let v;
              try { v = obj[key]; } catch { continue; }
              if (!v || typeof v !== 'object') continue;
              scan(v, depth + 1);
              if (out.length >= MAX_RESULTS) return;
            }
          };

          // Iterate top-level globals (JSON-ish objects/arrays only)
          for (const key of Object.keys(window)) {
            if (DENY_GLOBALS.has(key)) continue;
            let v;
            try { v = window[key]; } catch { continue; }
            if (!v || typeof v !== 'object') continue;
            if (typeof Element !== 'undefined' && v instanceof Element) continue;
            if (typeof Node !== 'undefined' && v instanceof Node) continue;
            const proto = Object.prototype.toString.call(v);
            if (proto !== '[object Object]' && proto !== '[object Array]') continue;
            try { scan(v, 0); } catch { }
            if (out.length >= MAX_RESULTS) break;
          }
          return out;
        }).catch(() => []);

        if (declaredSources && declaredSources.length > 0) {
          console.log(`[PLAYWRIGHT][SCANNER] ${declaredSources.length} site-declared quality source(s) found`);
          for (const ds of declaredSources) {
            if (shouldAcceptCapturedUrl(ds.url, 'site-declared') && addCapturedUrl(ds.url)) {
              console.log(`[PLAYWRIGHT][SITE-DECLARED] ${ds.res}p ${ds.url.substring(0, 120)}`);
              setUrlContext(ds.url, { source: 'site-declared', fromStructuredData: true });
              onMediaCaptured(ds.url, urlContext.get(ds.url));
            }
          }
        }
      } catch (scanErr) {
        console.warn('[PLAYWRIGHT][SCANNER] Declared-quality scan failed:', scanErr.message);
      }

      /* ═══════════════════════════════════════════════════════════
       *  Phase 1: Dismiss Age Gates & Consent Modals (NEW)
       *  This runs BEFORE play buttons since overlays block everything
       * ═══════════════════════════════════════════════════════════ */
      if (isOnTargetPage(page.url())) {
        const earlyTitle = await page.title().catch(() => '');
        if (earlyTitle && !/just a moment/i.test(earlyTitle)) {
          pageExpectation.targetTitle = earlyTitle;
        }
      }
      let overlayDismissed = false;
      for (let attempt = 1; attempt <= CONSENT_MAX_ATTEMPTS; attempt++) {
        // Check if there's a blocking overlay
        const hasOverlay = await hasBlockingOverlay(page);
        if (!hasOverlay && attempt > 1) {
          console.log('[PLAYWRIGHT][CONSENT] No blocking overlay detected, proceeding');
          break;
        }

        // Try to dismiss it
        const dismissed = await dismissConsentOverlays(page, attempt);
        if (dismissed) {
          overlayDismissed = true;
          reportProgress('Dismissing page overlays...', { phase: 'overlay' });
          // Wait for DOM to update after dismissal
          await new Promise(r => setTimeout(r, CONSENT_DISMISS_DELAY_MS));
          // Check if overlay is really gone
          const stillBlocked = await hasBlockingOverlay(page);
          if (!stillBlocked) {
            console.log('[PLAYWRIGHT][CONSENT] Overlay successfully dismissed');
            break;
          }
          console.log('[PLAYWRIGHT][CONSENT] Overlay still present, retrying...');
        } else if (attempt === 1) {
          // First attempt found nothing - probably no overlay
          console.log('[PLAYWRIGHT][CONSENT] No consent overlay to dismiss');
          break;
        }
      }

      // Brief wait if we dismissed something to let the page initialize
      if (overlayDismissed) {
        await new Promise(r => setTimeout(r, 400));
        await page.waitForLoadState('domcontentloaded').catch(() => { });
        await Promise.race([
          page.waitForLoadState('networkidle'),
          new Promise(r => setTimeout(r, 800))
        ]).catch(() => { });
      }

      /* ── Phase 1.5: Native Video Player Detection ──────────────
       *  When the browser navigates directly to a media file (e.g. a CDN
       *  redirect lands on an MP4), the browser renders its built-in video
       *  player.  Detect this and short-circuit — no need for click
       *  strategies, recovery, etc.
       * ───────────────────────────────────────────────────────────── */
      try {
        const nativePlayerInfo = await page.evaluate(() => {
          // The browser's native video player page typically has a single <video>
          // element inside a minimal DOM (no complex JS players)
          const video = document.querySelector('video');
          if (!video) return null;
          const src = video.currentSrc || video.src || '';
          if (!src || src.startsWith('blob:') || src.startsWith('data:')) return null;
          // In native player pages, the body usually contains only the video
          // and very few other elements
          const bodyChildren = document.body ? document.body.children.length : 99;
          const isNativePage = bodyChildren <= 3 && document.querySelectorAll('video').length === 1;
          // Also check if the video src matches the page URL (after redirect)
          const pageUrl = window.location.href;
          const videoMatchesPage = src === pageUrl;
          return {
            src,
            pageUrl,
            bodyChildren,
            isNativePage,
            videoMatchesPage,
            readyState: video.readyState,
            duration: video.duration || 0
          };
        }).catch(() => null);

        if (nativePlayerInfo && (nativePlayerInfo.isNativePage || nativePlayerInfo.videoMatchesPage)) {
          const directUrl = nativePlayerInfo.src;
          console.log(`[PLAYWRIGHT][NATIVE-PLAYER] Detected direct media page: ${directUrl}`);
          console.log(`[PLAYWRIGHT][NATIVE-PLAYER] bodyChildren=${nativePlayerInfo.bodyChildren} videoMatchesPage=${nativePlayerInfo.videoMatchesPage} readyState=${nativePlayerInfo.readyState}`);

          // Close browser and return the direct URL immediately
          try { await browser?.close(); } catch { }
          browser = null;

          const result = {
            url: directUrl,
            audioUrl: null,
            title: 'Direct Stream',
            selectedQuality: 'Source',
            proxyHeaders: null,
            format: 'WEB',
            qualities: [{ label: 'Source', value: directUrl, format: 'WEB' }]
          };
          genericPlaywrightCache.set(cacheKey, {
            payload: result,
            expiresAt: Date.now() + CACHE_TTL_MS
          });
          return result;
        }
      } catch (e) {
        console.warn('[PLAYWRIGHT][NATIVE-PLAYER] Detection failed (non-fatal):', e.message);
      }

      /* ── Phase 2: Initial Interaction Trigger (NEW) ─────────── */
      reportProgress(depth > 0 ? 'Capturing embedded stream...' : 'Capturing media streams...', { phase: 'capture' });
      console.log('[PLAYWRIGHT] Initial programmatic interaction trigger...');
      const initialTriggered = await tryClickPlay(page).catch(() => false);
      if (initialTriggered) {
        console.log('[PLAYWRIGHT] Initial interaction successful, waiting for network settle...');
        await new Promise(r => setTimeout(r, 1500));
      }

      // NEW: Explicitly call global init functions to bypass click interceptors
      await tryProgrammaticVideoInit(page);

      /* ── Close other overlays / modals (cookie banners, etc.) ── */
      await page.evaluate(() => {
        const sels = [
          'button[aria-label="Close"]', '.close', '.modal-close', '.popup-close',
          'button:has-text("Close")', 'button:has-text("No thanks")',
          'button:has-text("Not now")', 'button:has-text("Cancel")',
          '[class*="dismiss"]',
          'button:has-text("Accept")', 'button:has-text("I agree")',
          'button:has-text("Got it")', 'button:has-text("OK")',
          '.cookie-close', '.consent-close', '#cookie-accept',
          '[class*="cookie"] button', '[class*="gdpr"] button'
        ];
        sels.forEach(s => {
          try {
            document.querySelectorAll(s).forEach(el => {
              // Don't click elements we might have already handled
              const text = (el.textContent || '').toLowerCase();
              if (!/18|age|enter|adult/.test(text)) {
                el.click();
              }
            });
          } catch { }
        });
      }).catch(() => { });

      /* ── Prime player initialization before click loop ───────── */
      await page.evaluate(() => {
        try {
          const video = document.querySelector('video');
          if (video) {
            try { video.load?.(); } catch { }
            try { video.muted = true; } catch { }
            try { video.play().catch(() => { }); } catch { }
          }
        } catch { }
      }).catch(() => { });

      /* ── Click play (background) ───────────────────────────── */
      const playPromise = tryClickPlay(page).catch(() => { });

      /* ── Helper: process DOM poll results (ENHANCED with filtering) ── */
      const candidateIframes = new Set();
      const processDomPollResults = (videoSrcs, discoveredUrls, subs, label = '', videoMeta = {}, expectedDurationHints = []) => {
        let newCaptures = 0;

        if (Array.isArray(expectedDurationHints) && expectedDurationHints.length > 0) {
          for (const hint of expectedDurationHints) {
            const parsedDur = parseDurationSeconds(hint);
            if (parsedDur > pageExpectation.expectedDurationSec) {
              pageExpectation.expectedDurationSec = parsedDur;
              console.log(`[PLAYWRIGHT][GROUND-TRUTH] Expected video duration=${parsedDur}s`);
            }
          }
        }

        // Video element sources: validate before capturing
        for (const url of videoSrcs) {
          // NEW: Filter out page URLs from video-src (e.g., view_video.php)
          if (isLikelyPageUrl(url)) {
            console.log(`[PLAYWRIGHT][SKIP-PAGE-URL] ${url}`);
            continue;
          }
          const meta = videoMeta?.[url];
          if (meta?.inAdContainer) {
            markAdUrl(url, 'dom-ad-container');
            console.log(`[AdBlock][DOM-AD] Skipped video inside ad container: ${url}`);
            continue;
          }
          if (meta) {
            setUrlContext(url, {
              ...(meta.duration > 0 ? { videoDuration: meta.duration } : {}),
              ...(meta.loop ? { videoLoop: true } : {}),
              ...(meta.muted ? { videoMuted: true } : {}),
              ...(meta.videoWidth > 0 ? { videoWidth: meta.videoWidth } : {}),
              ...(meta.videoHeight > 0 ? { videoHeight: meta.videoHeight } : {}),
            });
          }
          if (shouldAcceptCapturedUrl(url, 'video-src') && addCapturedUrl(url)) {
            const isPreview = isLikelyPreviewMedia(url);
            console.log(`[PLAYWRIGHT][${label}VIDEO-SRC]${isPreview ? '[PREVIEW]' : ''} ${url}`);
            setUrlContext(url, {
              fromVideoElement: true,
              isPreview,
              observedAsCurrentPlayback: !isPreview,
              ...(meta?.duration > 0 ? { videoDuration: meta.duration } : {}),
              ...(meta?.loop ? { videoLoop: true } : {}),
              ...(meta?.muted ? { videoMuted: true } : {}),
              ...(meta?.videoWidth > 0 ? { videoWidth: meta.videoWidth } : {}),
              ...(meta?.videoHeight > 0 ? { videoHeight: meta.videoHeight } : {}),
            });
            // Only trigger settle for non-preview video sources
            if (!isPreview) {
              onMediaCaptured(url, urlContext.get(url) || { fromVideoElement: true });
            }
            newCaptures++;
          }
        }

        // Discovered URLs: filter through isMediaUrl and acceptance check
        for (const entry of discoveredUrls) {
          const url = typeof entry === 'string' ? entry : String(entry?.url || '');
          const source = typeof entry === 'string' ? 'dom-discover' : String(entry?.source || 'dom-discover');
          if (!url) continue;

          if (source === 'iframe-candidate') {
            try {
              const urlObj = new URL(url);
              const pageObj = new URL(pageUrl);
              const isPlayerPath = /(?:embed|video|player|watch)/i.test(urlObj.pathname);
              if (urlObj.hostname !== pageObj.hostname || isPlayerPath) {
                candidateIframes.add(url);
              }
            } catch { }
          }

          if (shouldAcceptCapturedUrl(url, source)) {
            const hostname = extractHostname(url);
            // NEW: Require positive media signal, not just CDN hostname
            if (isMediaUrl(url) || (isCdnHostname(hostname) && !RE_STATIC_ASSET.test(url))) {
              if (addCapturedUrl(url)) {
                const isPreview = isLikelyPreviewMedia(url);
                const contextFlags = {
                  isPreview,
                  fromStructuredData: source === 'jsonld' || source === 'jsonld-response',
                  fromDownloadLink: source === 'download' || source === 'download-href',
                  fromPreloadLink: source === 'preload',
                  observedAsCurrentPlayback: source === 'preload'
                };
                console.log(`[PLAYWRIGHT][${label}${source.toUpperCase()}]${isPreview ? '[PREVIEW]' : ''} ${url}`);
                setUrlContext(url, contextFlags);
                if (!isPreview) onMediaCaptured(url, contextFlags);
                newCaptures++;
              }
            }
          }
        }

        // Subtitles
        for (const track of subs) {
          if (
            track.src &&
            RE_SUBTITLE_EXT.test(track.src) &&
            !isLikelyThumbnailUrl(track.src) &&
            !capturedSubtitles.has(track.src)
          ) {
            const lang = track.srclang || extractLanguageFromUrl(track.src);
            console.log(`[SUBTITLE] ${label}DOM-POLL: ${track.src} (lang: ${lang || 'unknown'})`);
            capturedSubtitles.set(track.src, buildCapturedSubtitleDescriptor({
              url: track.src,
              language: lang || null,
              label: track.label || null,
              kind: track.kind || 'subtitles'
            }));
          }
        }

        return newCaptures;
      };

      /* ── DOM polling loop ──────────────────────────────────── */
      let domPollRunning = true;
      const domPollLoop = (async () => {
        let pollCount = 0;
        while (domPollRunning) {
          pollCount++;
          const { videoSrcs, videoMeta, expectedDurationHints, discoveredUrls, subs, drmKeys, drmConfig } = await pollDom(page);
          if (drmKeys && !globalCapturedDrmKeys) {
            console.log('[PLAYWRIGHT] Found global DRM keys:', drmKeys);
            globalCapturedDrmKeys = drmKeys;
          }
          if (drmConfig && !globalCapturedDrmConfig) {
            console.log('[PLAYWRIGHT] Found global DRM config:', JSON.stringify(drmConfig));
            globalCapturedDrmConfig = drmConfig;
          }
          processDomPollResults(videoSrcs, discoveredUrls, subs, '', videoMeta, expectedDurationHints);

          // Every 3rd poll, also check iframes
          if (pollCount % 3 === 0) {
            const iframeUrls = await pollIframes(page);
            for (const url of iframeUrls) {
              if (!isLikelyPageUrl(url) && shouldAcceptCapturedUrl(url, 'iframe') && addCapturedUrl(url)) {
                const isPreview = isLikelyPreviewMedia(url);
                console.log(`[PLAYWRIGHT][IFRAME-SRC]${isPreview ? '[PREVIEW]' : ''} ${url}`);
                setUrlContext(url, { fromVideoElement: true, isPreview });
                if (!isPreview) onMediaCaptured(url, { fromVideoElement: true });
              }
            }
          }

          if (domPollRunning) await new Promise(r => setTimeout(r, DOM_POLL_INTERVAL_MS));
        }
      })();

      /* ── Wait for captures to settle ───────────────────────── */
      const pageProviders = providerRegistry?.getPageProviders ? providerRegistry.getPageProviders(pageUrl) : [];
      const hasWaitOverride = pageProviders.some(p => typeof p.waitAfterNavigation === 'function');

      if (hasWaitOverride) {
        reportProgress('Running site extractor...', { phase: 'provider' });
        await providerRegistry.waitAfterNavigation({
          pageUrl, page, capturedUrls, capturedSubtitles, state: providerState
        });
      } else {
        const elapsed = Date.now() - startTime;
        const remaining = Math.max(getOverallTimeout() - elapsed, 5_000);

        await Promise.race([
          settlePromise,
          new Promise(r => setTimeout(r, remaining))
        ]);

        // If nothing captured OR only previews captured, try harder
        const hasRealCapture = Array.from(capturedUrls).some(url => {
          const ctx = buildEnrichedContext(url);
          const isPreview = ctx.isPreview;
          const isSeg = isLikelySegment(url);
          const isAd = ctx.isAd;
          const evalRes = evaluateCandidate(url, ctx);
          const isMatch = !isAd && !isPreview && !isSeg && evalRes.tier === 'eligible' && evalRes.score >= MIN_SETTLE_SCORE;
          console.log(`[PLAYWRIGHT][DEBUG-SETTLE] URL: ${url} | tier: ${evalRes.tier} | score: ${evalRes.score} | isMatch: ${isMatch}`);
          return isMatch;
        });

        if (!hasRealCapture) {
          console.log('[PLAYWRIGHT] No reliable captures yet, trying recovery strategies…');

          const hasRealCaptureCheck = () => {
            return Array.from(capturedUrls).some(url => {
              const ctx = buildEnrichedContext(url);
              const isPreview = ctx.isPreview || isLikelyPreviewMedia(url);
              const isSeg = isLikelySegment(url);
              const evalRes = evaluateCandidate(url, ctx);
              return !ctx.isAd && !isPreview && !isSeg && evalRes.tier === 'eligible' && evalRes.score >= MIN_SETTLE_SCORE;
            });
          };

          recovery_block: {
            // Strategy 0 (NEW): Maybe the overlay wasn't dismissed - try again
            const stillHasOverlay = await hasBlockingOverlay(page);
            if (stillHasOverlay) {
              console.log('[PLAYWRIGHT][RECOVERY] Overlay still detected, attempting to dismiss again...');
              reportProgress('Dismissing blocking overlay...', { phase: 'recovery' });
              await dismissConsentOverlays(page, 1);
              await new Promise(r => setTimeout(r, 1000));
            }
            if (hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 0');
              break recovery_block;
            }

            // Strategy 1: Scroll to reveal lazy-loaded players
            reportProgress('Triggering video player...', { phase: 'recovery' });
            await page.evaluate(() => {
              window.scrollBy(0, window.innerHeight);
              const video = document.querySelector('video, .video-container, .player, [class*="player"], [class*="video"]');
              if (video) video.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }).catch(() => { });
            if (hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 1');
              break recovery_block;
            }

            // Strategy 2: Re-try play click (with force)
            const playTriggered = await tryClickPlay(page).catch(() => false);
            if (playTriggered) {
              console.log('[PLAYWRIGHT] Interaction triggered, waiting for network settle...');
              for (let i = 0; i < 6; i++) {
                await new Promise(r => setTimeout(r, 500));
                if (hasRealCaptureCheck()) {
                  console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 2 play-wait');
                  break recovery_block;
                }
              }
            }
            if (hasRealCaptureCheck()) break recovery_block;

            // Strategy 3: Try download button
            const downloadHref = await tryClickDownload(page).catch(() => null);
            if (downloadHref && shouldAcceptCapturedUrl(downloadHref, 'download-href') && addCapturedUrl(downloadHref)) {
              console.log(`[PLAYWRIGHT][DOWNLOAD-HREF] ${downloadHref}`);
              setUrlContext(downloadHref, { fromDownloadLink: true });
              onMediaCaptured(downloadHref, { fromDownloadLink: true });
            }
            if (hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 3');
              break recovery_block;
            }

            // Strategy 4: Wait for network idle (with timeout)
            reportProgress('Scanning page for streams...', { phase: 'recovery' });
            const idlePromise = page.waitForLoadState('networkidle').catch(() => { });
            const timeoutPromise = new Promise(async (resolve) => {
              for (let i = 0; i < 16; i++) { // 8 seconds total (16 * 500ms)
                await new Promise(r => setTimeout(r, 500));
                if (hasRealCaptureCheck()) {
                  resolve('early');
                  return;
                }
              }
              resolve('timeout');
            });
            const idleResult = await Promise.race([idlePromise, timeoutPromise]);
            if (idleResult === 'early' || hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 4 network wait');
              break recovery_block;
            }

            // Strategy 5: Wait a bit more for lazy loaders
            for (let i = 0; i < 4; i++) { // 2 seconds total (4 * 500ms)
              await new Promise(r => setTimeout(r, 500));
              if (hasRealCaptureCheck()) {
                console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 5 wait');
                break recovery_block;
              }
            }

            // Strategy 5.5 (NEW): Try clicking play AGAIN after network settled
            const secondTriggered = await tryClickPlay(page).catch(() => false);
            if (secondTriggered) {
              for (let i = 0; i < 4; i++) {
                await new Promise(r => setTimeout(r, 500));
                if (hasRealCaptureCheck()) {
                  console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 5.5 play-wait');
                  break recovery_block;
                }
              }
            }
            if (hasRealCaptureCheck()) break recovery_block;

            await tryProgrammaticVideoInit(page);
            await new Promise(r => setTimeout(r, 500));
            if (hasRealCaptureCheck()) break recovery_block;

            // Strategy 6: One more DOM poll
            const { videoSrcs, videoMeta: recoveryMeta, expectedDurationHints: recoveryDurHints, discoveredUrls, subs } = await pollDom(page);
            processDomPollResults(videoSrcs, discoveredUrls, subs, 'RECOVERY-', recoveryMeta, recoveryDurHints);
            if (hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 6');
              break recovery_block;
            }

            // Strategy 7: Check for video that started playing
            const playingVideoSrc = await page.evaluate(() => {
              const videos = Array.from(document.querySelectorAll('video'));
              for (const v of videos) {
                if (!v.paused && v.currentSrc && !v.currentSrc.startsWith('blob:')) {
                  return v.currentSrc;
                }
                // Also check readyState >= HAVE_CURRENT_DATA
                if (v.readyState >= 2 && v.currentSrc && !v.currentSrc.startsWith('blob:')) {
                  return v.currentSrc;
                }
              }
              return null;
            }).catch(() => null);

            if (playingVideoSrc && shouldAcceptCapturedUrl(playingVideoSrc, 'playing-video') && addCapturedUrl(playingVideoSrc)) {
              console.log(`[PLAYWRIGHT][RECOVERY-PLAYING] ${playingVideoSrc}`);
              setUrlContext(playingVideoSrc, { fromVideoElement: true, isPlaying: true });
              onMediaCaptured(playingVideoSrc, { fromVideoElement: true });
            }
            if (hasRealCaptureCheck()) {
              console.log('[PLAYWRIGHT][RECOVERY] Early exit: reliable stream captured during Strategy 7');
              break recovery_block;
            }

            // Strategy 8 (NEW): Mine global JS variables for configs/URLs
            const globalDiscovery = await page.evaluate(() => {
              const results = [];
              const commonGlobals = ['config', 'settings', 'player', 'video', 'options', 'data', 'vjs', 'jw', 'plyr', 'videojs'];

              const search = (obj, depth = 0) => {
                if (!obj || typeof obj !== 'object' || depth > 4) return;
                for (const k in obj) {
                  try {
                    const v = obj[k];
                    if (typeof v === 'string' && v.startsWith('http')) {
                      if (/\.(m3u8|mpd|mp4|webm|mkv|mov|m4v|flv|ts)(?:$|\?|#)/i.test(v)) results.push(v);
                    } else if (v && typeof v === 'object') {
                      search(v, depth + 1);
                    }
                  } catch (e) { }
                }
              };

              for (const g of commonGlobals) {
                try {
                  if (window[g]) search(window[g]);
                } catch { }
              }
              return results;
            }).catch(() => []);

            for (const url of globalDiscovery) {
              if (shouldAcceptCapturedUrl(url, 'global-mine') && addCapturedUrl(url)) {
                console.log(`[PLAYWRIGHT][GLOBAL-MINE] ${url}`);
                onMediaCaptured(url);
              }
            }
          }
        }
      }

      // Ensure play click finished
      await playPromise;
      // Stop DOM polling
      domPollRunning = false;

      /* ── Final DOM scrape ──────────────────────────────────── */
      const { videoSrcs: finalVideoSrcs, videoMeta: finalVideoMeta, expectedDurationHints: finalDurHints, discoveredUrls: finalDiscovered, subs: finalSubs } = await pollDom(page);
      processDomPollResults(finalVideoSrcs, finalDiscovered, finalSubs, 'FINAL-', finalVideoMeta, finalDurHints);

      // Final iframe check
      const finalIframeUrls = await pollIframes(page);
      for (const url of finalIframeUrls) {
        if (!isLikelyPageUrl(url) && shouldAcceptCapturedUrl(url, 'final-iframe') && addCapturedUrl(url)) {
          console.log(`[PLAYWRIGHT][FINAL-IFRAME] ${url}`);
          setUrlContext(url, { fromVideoElement: true });
        }
      }

      /* ── Provider resolution ───────────────────────────────── */
      const providerResult = await providerRegistry?.resolveCapturedPage?.({
        pageUrl, page, capturedUrls, capturedSubtitles,
        state: providerState, cacheKey
      });
      if (providerResult?.payload?.url) {
        genericPlaywrightCache.set(cacheKey, {
          payload: providerResult.payload,
          expiresAt: Date.now() + CACHE_TTL_MS
        });
        return providerResult.payload;
      }

      const tryIframeFallback = async (reasonLabel) => {
        if (depth === 0 && candidateIframes.size > 0) {
          console.log(`[PLAYWRIGHT] ${reasonLabel} Detected ${candidateIframes.size} cross-origin iframe(s). Attempting recursive fallback...`);
          let iframeIdx = 0;
          const totalIframes = candidateIframes.size;
          for (const iframeUrl of candidateIframes) {
            iframeIdx++;
            console.log(`[PLAYWRIGHT][IFRAME-FALLBACK] (${iframeIdx}/${totalIframes}) Navigating directly to iframe: ${iframeUrl}`);
            reportProgress('Checking embedded player...', { phase: 'fallback' });
            try {
              const result = await fetchMainPlayableVideoUrl(iframeUrl, onProgress, depth + 1, customReferer || pageUrl);
              if (result && result.url) {
                return result;
              }
            } catch (e) {
              console.warn(`[PLAYWRIGHT][IFRAME-FALLBACK] Fallback failed for ${iframeUrl}: ${e.message}`);
            }
          }
        }
        return null;
      };

      /* ── Process captured URLs (ENHANCED scoring & filtering) ─ */
      if (capturedUrls.size === 0) {
        const iframeResult = await tryIframeFallback('No media captured.');
        if (iframeResult) return iframeResult;
        console.error('[PLAYWRIGHT] No media URL captured');
        return null;
      }

      let pageTitle = (isOnTargetPage(page.url()) ? await page.title().catch(() => '') : '') || pageExpectation.targetTitle || await page.title().catch(() => 'Online Video') || 'Online Video';

      // Improve generic titles by extracting a stream name from the URL path
      const lowerTitle = pageTitle.toLowerCase().trim();
      if (lowerTitle === '' || lowerTitle === 'online video' || lowerTitle === 'watch' || lowerTitle.length <= 3 || lowerTitle.includes('embed')) {
        try {
          const pathName = new URL(pageUrl).pathname;
          const segments = pathName.split('/').filter(Boolean);
          const lastSegment = segments.pop();
          if (lastSegment && lastSegment.length > 2 && !lastSegment.includes('.php') && !lastSegment.includes('.html')) {
            pageTitle = lastSegment
              .replace(/[-_]/g, ' ')
              .replace(/\b\w/g, c => c.toUpperCase());
          }
        } catch { }
      }
      const titleRes = extractResolutionFromText(pageTitle);
      const pageOrigin = (() => { try { return new URL(pageUrl).origin; } catch { return ''; } })();
      const pageSite = (() => {
        const host = extractHostname(pageUrl);
        const parts = host.split('.');
        return parts.length >= 2 ? parts.slice(-2).join('.') : host;
      })();
      const pageMediaIds = collectAlphanumericSlugs(pageUrl);
      const pageBrandName = (() => {
        const host = extractHostname(pageUrl);
        const parts = host.split('.').filter(p => p.length >= 3 && !['com', 'org', 'net', 'edu', 'gov', 'co', 'www'].includes(p));
        return parts.length > 0 ? parts.reduce((a, b) => a.length > b.length ? a : b, '') : '';
      })();

      const evaluateAllCapturedUrls = () => Array.from(capturedUrls).map((url) => {
        const context = buildEnrichedContext(url);
        const evalRes = evaluateCandidate(url, context);
        return {
          url,
          score: evalRes.score,
          tier: evalRes.tier,
          res: evalRes.res,
          isManifest: evalRes.isManifest,
          isStub: evalRes.isStub,
          isPreview: evalRes.isPreview,
          isSegment: isLikelySegment(url),
          flags: evalRes.flags,
          breakdown: evalRes.breakdown,
          context,
        };
      });

      let evaluatedAll = evaluateAllCapturedUrls();
      let ranking = clusterAndRankCandidates(evaluatedAll, { collectAlphanumericSlugs });

      // Stage 5: Top-K Preflight verification on top clusters (guards against anti-hotlink stubs & 403/404/HTML error responses)
      const topCluster = ranking.winningCluster;
      const repTop = topCluster?.representative;
      const needsPreflight = Boolean(
        repTop &&
        (
          ranking.orderedClusters.length > 1 ||
          (!repTop.isManifest && !(repTop.context?.probedBytes > 5_000_000 || repTop.context?.contentLength > 5_000_000)) ||
          (pageExpectation.expectedDurationSec > 0 && !(repTop.context?.probedDuration > 0 || repTop.context?.videoDuration > 0))
        )
      );

      if (needsPreflight) {
        reportProgress(depth > 0 ? 'Verifying embedded stream...' : 'Verifying captured streams...', { phase: 'verify' });
        let preflightMutated = false;
        const urlsToProbe = new Map();
        for (const cluster of ranking.orderedClusters.slice(0, 3)) {
          if (cluster.representative?.url) {
            urlsToProbe.set(cluster.representative.url, { item: cluster.representative, isClusterRep: true, cluster });
          }
          // Also probe any download-gate (/dload/, /dl/) URL inside top clusters because gates frequently 429 or 302->na.mp4
          for (const it of cluster.items) {
            if (it?.url && it.flags?.includes('download-gate') && !urlsToProbe.has(it.url)) {
              urlsToProbe.set(it.url, { item: it, isClusterRep: false, cluster });
            }
          }
        }
        let passedEligibleCluster = false;
        for (const [, probeJob] of urlsToProbe) {
          const rep = probeJob.item;
          if (!rep?.url) continue;
          if (passedEligibleCluster && probeJob.isClusterRep) continue;
          const probeHeaders = {
            ...buildFallbackProxyHeaders(pageUrl, rep.url),
            ...(capturedRequestHeaders.get(rep.url) || {}),
          };
          const probeRes = await preflightCandidateUrl({
            url: rep.url,
            headers: probeHeaders,
            fetchFn: safeFetch,
            expectedDurationSec: pageExpectation.expectedDurationSec,
            knownDurationSec: rep.context?.videoDuration || rep.context?.probedDuration || 0,
            timeoutMs: 2500,
          });
          if (probeRes.contentLength > 0 || probeRes.probedDuration > 0) {
            setUrlContext(rep.url, {
              ...(probeRes.contentLength > 0 ? { probedBytes: probeRes.contentLength, contentLength: probeRes.contentLength } : {}),
              ...(probeRes.probedDuration > 0 ? { probedDuration: probeRes.probedDuration } : {}),
            });
            preflightMutated = true;
          }
          if (!probeRes.ok) {
            console.warn(`[PLAYWRIGHT][PREFLIGHT-FAIL] Demoting ${rep.url.substring(0, 100)} (${probeRes.reason})`);
            setUrlContext(rep.url, { isStubDemoted: true, preflightReason: probeRes.reason });
            preflightMutated = true;
          } else if (probeJob.isClusterRep && probeJob.cluster.isEligible) {
            passedEligibleCluster = true;
          }
        }
        if (preflightMutated) {
          evaluatedAll = evaluateAllCapturedUrls().map((item) => {
            if (item.context?.isStubDemoted) {
              return {
                ...item,
                tier: 'quarantined',
                isStub: true,
                score: Math.min(item.score, -120),
                flags: [...item.flags, `preflight-${item.context.preflightReason || 'failed'}`],
              };
            }
            return item;
          });
          ranking = clusterAndRankCandidates(evaluatedAll, { collectAlphanumericSlugs });
        }
      }

      const scored = ranking.allSorted;
      const winningCluster = ranking.winningCluster;
      let albumFiles = [];

      console.log(`[PLAYWRIGHT][PIPELINE] Ground-Truth Duration=${pageExpectation.expectedDurationSec}s | Clusters=${ranking.orderedClusters.length} | Total=${scored.length}`);
      for (const [ci, c] of ranking.orderedClusters.slice(0, 5).entries()) {
        const rep = c.representative;
        const b = rep?.breakdown || {};
        console.log(
          `  [Cluster #${ci + 1}] clusterScore=${c.clusterScore} eligible=${c.isEligible} items=${c.items.length} resCount=${c.distinctResCount}` +
          ` | topScore=${rep?.score} flags=[${(rep?.flags || []).join(',')}]` +
          ` (fmt=${b.fmt || 0} res=${b.res || 0} dur=${b.dur || 0} size=${b.sizeBps || 0} id=${b.identity || 0} dom=${b.dom || 0} pen=${b.penalty || 0})` +
          ` url=${String(rep?.url || '').substring(0, 100)}`
        );
      }

      // Stub / anti-hotlink gate: never return a stub-only video when no eligible stream exists
      if (winningCluster && !winningCluster.isEligible && (winningCluster.representative?.isStub || isStubOrErrorUrl(winningCluster.representative?.url))) {
        console.warn(`[PLAYWRIGHT][STUB-GUARD] Rejecting stub-only cluster: ${winningCluster.representative?.url}`);
        const iframeResult = await tryIframeFallback('Top cluster was stub/anti-hotlink.');
        if (iframeResult) return iframeResult;
        return null;
      }

      const clusteredScored = winningCluster ? winningCluster.items : [];
      const hasRealMedia = Boolean(winningCluster?.isEligible) && clusteredScored.some(item => item.tier === 'eligible' && !item.isPreview && !item.isStub);
      const qualityMap = new Map();
      const getVariantBucket = (url) => {
        const value = String(url || '').toLowerCase();
        const isManifest = /\.(m3u8|mpd)(?:\/)?(?:$|\?|#)/i.test(value) || /media=hls/i.test(value);
        const isAv1 = /(?:^|[\/_\-.,])(?:av1|av01)(?:[\/_\-.,]|$)/i.test(value);
        if (isManifest && isAv1) return 'manifest-av1';
        if (isManifest) return 'manifest';
        if (/\.mp4(?:\/)?(?:$|\?|#)/i.test(value) && isAv1) return 'mp4-av1';
        if (/\.mp4(?:\/)?(?:$|\?|#)/i.test(value)) return 'mp4';
        return 'other';
      };

      console.log(`[PLAYWRIGHT][QUALITY-BUILD] Building from winning cluster (${clusteredScored.length} items)`);
      for (const item of clusteredScored) {
        if (hasRealMedia && (item.isPreview || item.isStub || item.tier === 'quarantined')) continue;

        // If item contains multi=, guarantee all declared resolutions are populated into qualityMap
        const multiVariants = expandMultiQualityUrls(item.url);
        const candidatesForQuality = multiVariants.length > 0
          ? [item, ...multiVariants.map(v => ({
            url: v.url,
            score: item.score + (v.res >= 2000 ? 500 : v.res >= 1000 ? 300 : v.res >= 700 ? 150 : 0),
            context: { ...(item.context || {}), fromMultiExpansion: true }
          }))]
          : [item];

        for (const candidate of candidatesForQuality) {
          let res = extractResolutionFromUrl(candidate.url);
          const isAbrMaster = (
            res === 0 &&
            (RE_MASTER_M3U8.test(String(candidate.url || '')) ||
              RE_MPD.test(String(candidate.url || '')) ||
              isMultiMasterTemplateUrl(candidate.url))
          );
          if (res === 0 && !isAbrMaster && titleRes > 0 && candidate.context?.fromVideoElement) {
            res = titleRes;
          }

          const lowerUrl = String(candidate.url || '').toLowerCase();
          const isInterlace = /[-_]1080i(?:\.|\?|#|$)/i.test(lowerUrl);
          if (isInterlace && res === 1080) {
            res = -1080;
          }

          const variantBucket = getVariantBucket(candidate.url);
          const key = `${res}:${isAbrMaster ? 'master:' : ''}${variantBucket}`;
          console.log(`[PLAYWRIGHT][QUALITY-BUILD]   res=${res} master=${isAbrMaster} bucket=${variantBucket} key=${key} score=${candidate.score} url=${candidate.url.substring(0, 120)}`);
          const existing = qualityMap.get(key);
          if (!existing || existing.score < candidate.score) {
            qualityMap.set(key, { url: candidate.url, score: candidate.score, res, isAbrMaster, variantBucket, isInterlace });
          }
        }
      }

      const qualities = Array.from(qualityMap.values())
        .map((data) => {
          const absRes = Math.abs(data.res);
          const baseLabel = absRes > 0 ? `${absRes}p` : (data.isAbrMaster ? 'Auto' : 'undefined');
          const suffix = data.isInterlace ? ' (i)' :
            data.variantBucket === 'manifest-av1' ? ' (AV1 HLS/DASH)' :
              data.variantBucket === 'manifest' ? ' (HLS/DASH)' :
                data.variantBucket === 'mp4-av1' ? ' (AV1 MP4)' :
                  data.variantBucket === 'mp4' ? ' (MP4)' :
                    '';
          return { label: String(`${baseLabel}${suffix}`), value: data.url, variantBucket: data.variantBucket, isInterlace: data.isInterlace };
        })
        .filter(e => !RE_BLANK_MP4.test(String(e.value || '')) && !isStubOrErrorUrl(String(e.value || '')))
        .sort((a, b) => {
          const getRes = (label) => parseInt(label, 10) || 0;
          const resDiff = getRes(b.label) - getRes(a.label);
          if (resDiff !== 0) return resDiff;
          const isInterlaceA = /\(i\)/i.test(a.label) ? -1 : 0;
          const isInterlaceB = /\(i\)/i.test(b.label) ? -1 : 0;
          if (isInterlaceA !== isInterlaceB) return isInterlaceA - isInterlaceB;
          // Prefer universally hardware-decoded H.264/AVC manifests first; keep AV1 as secondary option
          const priority = (bucket) => (
            bucket === 'manifest' ? 4 :
              bucket === 'manifest-av1' ? 3 :
                bucket === 'mp4' ? 2 :
                  bucket === 'mp4-av1' ? 1 : 0
          );
          return priority(b.variantBucket) - priority(a.variantBucket);
        });

      if (qualities.length === 0) {
        const iframeResult = await tryIframeFallback('No valid media found.');
        if (iframeResult) return iframeResult;
        console.error('[PLAYWRIGHT] No valid media URL after filtering');
        return null;
      }

      // Pick the highest-scored non-preview, non-stub candidate from the winning cluster
      const bestScoredItem = (hasRealMedia ? clusteredScored.find(item => !item.isPreview && !item.isStub && item.tier === 'eligible') : clusteredScored[0]) || qualities[0] || { url: '', score: 0 };
      const bestUrl = bestScoredItem.url || bestScoredItem.value || '';
      console.log(`[PLAYWRIGHT] Final Selection: ${bestUrl} (score=${bestScoredItem.score || 0})`);
      console.log(`[PLAYWRIGHT][SUMMARY] captured=${capturedUrls.size} clusters=${ranking.orderedClusters.length} qualities=${qualities.length} subs=${capturedSubtitles.size} duration=${Date.now() - startTime}ms`);

      /* ── Capture cookies before closing browser ────────────── */
      let capturedCookies = [];
      try {
        const cookies = await context.cookies();
        // Filter to relevant cookies (media domains)
        const mediaHostname = extractHostname(bestUrl);
        const pageHostname = extractHostname(pageUrl);
        capturedCookies = cookies.filter(c => {
          const domain = (c.domain || '').toLowerCase().replace(/^\./, '');
          const mediaMatch = mediaHostname ? (domain.includes(mediaHostname.split('.').slice(-2).join('.')) || mediaHostname.includes(domain)) : false;
          return mediaMatch ||
            domain.includes(pageHostname.split('.').slice(-2).join('.')) ||
            pageHostname.includes(domain);
        }).map(c => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          secure: c.secure || false,
          httpOnly: c.httpOnly || false
        }));
        if (capturedCookies.length > 0) {
          console.log(`[PLAYWRIGHT][COOKIES] Captured ${capturedCookies.length} relevant cookies`);
        }

        // --- SYNC COOKIES TO ELECTRON ---
        // We sync ALL cookies from the context to Ensure Electron's net stack
        // exactly mirrors the "authorized" state Playwright just achieved.
        const playwrightCookies = await context.cookies();
        console.log(`[PLAYWRIGHT][COOKIES] Syncing ${playwrightCookies.length} cookies to Electron session`);
        for (const cookie of playwrightCookies) {
          try {
            const domainClean = cookie.domain.startsWith('.') ? cookie.domain.substring(1) : cookie.domain;
            const cookieUrl = `https://${domainClean}${cookie.path}`;
            await session.defaultSession.cookies.set({
              url: cookieUrl,
              name: cookie.name,
              value: cookie.value,
              domain: cookie.domain,
              path: cookie.path,
              secure: cookie.secure,
              httpOnly: cookie.httpOnly,
              expirationDate: cookie.expires
            });
          } catch (e) {
            // Silently ignore failures for specific domains (e.g. invalid URLs)
          }
        }
      } catch (e) {
        console.log('[PLAYWRIGHT][COOKIES] Failed to capture or sync cookies:', e.message);
      }

      /* ── Subtitles ─────────────────────────────────────────── */
      const normalizedSubtitles = Array.from(capturedSubtitles.values()).map(sub =>
        buildCapturedSubtitleDescriptor({
          url: sub.url,
          language: sub.language,
          label: sub.label,
          kind: sub.kind,
          isDefault: !!sub.isDefault
        })
      );

      const defaultSubtitleUrl =
        normalizedSubtitles.find(s => s.isDefault)?.url ||
        normalizedSubtitles.find(s => String(s.language || '').toLowerCase() === 'en')?.url ||
        normalizedSubtitles.find(s => /\.(ass|ssa|vtt)(\?|$)/i.test(String(s.url || '')))?.url ||
        normalizedSubtitles[0]?.url ||
        null;

      if (normalizedSubtitles.length) {
        console.log('[PLAYWRIGHT][SUBTITLES]',
          normalizedSubtitles.map(s => `${s.format || 'SUB'} ${s.label || s.language || 'Unknown'}`).join(', '));
      }

      /* ── Build result (ENHANCED with comprehensive proxy support) ── */
      const isHlsOrDash = bestUrl ? (RE_M3U8.test(bestUrl) || RE_MPD.test(bestUrl)) : false;
      const baseMediaUrl = bestUrl ? getMediaBaseUrl(bestUrl) : '';
      const mediaOrigin = (() => { try { return bestUrl ? new URL(bestUrl).origin : null; } catch { return null; } })();

      // Build cookie string for headers
      const cookieString = capturedCookies.map(c => `${c.name}=${c.value}`).join('; ');

      // Build headers for each quality level (with cookies if available)
      const buildHeadersWithCookies = (url, opts = {}) => {
        if (!url) return {};
        // ── FIX 3d: Inject frame-origin URL into header builder options ──
        const frameOriginUrl = urlFrameOrigin.get(url) || null;
        const mergedOpts = frameOriginUrl ? { frameOriginUrl, ...opts } : opts;
        const headers = buildFallbackProxyHeaders(pageUrl, url, mergedOpts);
        if (cookieString) {
          headers['cookie'] = cookieString;
        }
        return headers;
      };

      // Parse HLS master playlist variants (#EXT-X-STREAM-INF) into concrete qualities
      // and cache the manifest probe so detectLiveStream reuses it without duplicate fetches.
      const probedMasterCache = new Map();
      const parseHlsMasterVariants = (manifestText, masterUrl) => {
        if (!manifestText || !manifestText.includes('#EXT-X-STREAM-INF')) return [];
        const lines = manifestText.split(/\r?\n/);
        const variants = [];
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].trim();
          if (!/^#EXT-X-STREAM-INF:/i.test(line)) continue;
          let childUri = null;
          for (let j = i + 1; j < lines.length; j++) {
            const next = lines[j].trim();
            if (!next) continue;
            if (!next.startsWith('#')) {
              childUri = next;
              i = j;
              break;
            }
          }
          if (!childUri) continue;
          let resolvedUri = childUri;
          if (!/^https?:\/\//i.test(childUri)) {
            try { resolvedUri = new URL(childUri, masterUrl).toString(); } catch { }
          }
          let res = 0;
          const resMatch = line.match(/RESOLUTION\s*=\s*(\d+)x(\d+)/i);
          if (resMatch) {
            const w = parseInt(resMatch[1], 10);
            const h = parseInt(resMatch[2], 10);
            if (w > 0 && h > 0) res = Math.min(w, h);
          }
          if (res === 0) {
            res = extractResolutionFromUrl(resolvedUri);
          }
          if (res === 0) {
            const nameMatch = line.match(/NAME\s*=\s*"?([^",\r\n]+)"?/i);
            const labelMatch = nameMatch ? nameMatch[1].match(/(\d{3,4})p/i) : null;
            if (labelMatch) res = parseInt(labelMatch[1], 10);
          }
          const codecsMatch = line.match(/CODECS\s*=\s*"([^"]+)"/i);
          const codecs = codecsMatch ? codecsMatch[1] : '';
          const bwMatch = line.match(/BANDWIDTH\s*=\s*(\d+)/i);
          const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;
          const isAv1 = /(?:av01|av1)/i.test(codecs) || /(?:^|[\/_\-.,])(?:av1|av01)(?:[\/_\-.,]|$)/i.test(resolvedUri);
          if (res > 0 && !isStubOrErrorUrl(resolvedUri)) {
            variants.push({ res, bandwidth, resolvedUri, isAv1 });
          }
        }
        return variants;
      };

      const expandHlsMasterQualities = async () => {
        const masterUrl = (bestUrl && (RE_M3U8.test(bestUrl) || /media=hls/i.test(bestUrl)))
          ? bestUrl
          : qualities.find(q => q?.variantBucket === 'manifest' && /^Auto/i.test(q.label || ''))?.value;
        if (!masterUrl || !(/\.(m3u8)(?:$|\?|#)/i.test(masterUrl) || /media=hls/i.test(masterUrl))) return;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5500);
        let res = null;
        try {
          reportProgress('Resolving stream qualities...', { phase: 'manifest' });
          console.log(`[HLS-EXPAND] Inspecting master manifest for variants: ${masterUrl}`);
          res = await safeFetch(masterUrl, {
            method: 'GET',
            headers: buildHeadersWithCookies(masterUrl),
            signal: controller.signal
          }).catch(() => null);
          if (!res || !res.ok) {
            await consumeOrCancelResponse(res);
            return;
          }
          const text = await res.text().catch(() => '');
          probedMasterCache.set(masterUrl, text);
          const variants = parseHlsMasterVariants(text, masterUrl);
          if (variants.length === 0) return;

          const existingKeys = new Set(
            qualities.map(q => `${parseInt(q.label, 10) || 0}:${q.variantBucket || 'other'}`)
          );
          let addedCount = 0;
          // Prefer highest bandwidth variant when multiple streams share a resolution + codec bucket
          variants.sort((a, b) => (b.res - a.res) || (b.bandwidth - a.bandwidth));
          for (const v of variants) {
            const bucket = v.isAv1 ? 'manifest-av1' : 'manifest';
            const key = `${v.res}:${bucket}`;
            if (existingKeys.has(key)) continue;
            existingKeys.add(key);
            const label = v.isAv1 ? `${v.res}p (AV1 HLS/DASH)` : `${v.res}p (HLS/DASH)`;
            qualities.push({
              label,
              value: v.resolvedUri,
              variantBucket: bucket,
              isInterlace: false,
              masterUrl
            });
            addedCount++;
          }
          if (addedCount > 0) {
            qualities.sort((a, b) => {
              const getRes = (label) => parseInt(label, 10) || 0;
              const resDiff = getRes(b.label) - getRes(a.label);
              if (resDiff !== 0) return resDiff;
              const isInterlaceA = /\(i\)/i.test(a.label) ? -1 : 0;
              const isInterlaceB = /\(i\)/i.test(b.label) ? -1 : 0;
              if (isInterlaceA !== isInterlaceB) return isInterlaceA - isInterlaceB;
              const priority = (bucket) => (
                bucket === 'manifest' ? 4 :
                  bucket === 'manifest-av1' ? 3 :
                    bucket === 'mp4' ? 2 :
                      bucket === 'mp4-av1' ? 1 : 0
              );
              return priority(b.variantBucket) - priority(a.variantBucket);
            });
            console.log(`[HLS-EXPAND] Expanded ${addedCount} variant(s): ${qualities.map(q => q.label).join(', ')}`);
          }
        } catch (err) {
          console.warn(`[HLS-EXPAND] Failed to expand master manifest: ${err.message}`);
        } finally {
          clearTimeout(timeoutId);
          await consumeOrCancelResponse(res);
        }
      };

      await expandHlsMasterQualities();

      const qualityHeaders = {};
      for (const q of qualities) {
        const fallbackMaster = q.masterUrl || null;
        const browserHeaders = capturedRequestHeaders.get(q.value) || (fallbackMaster ? capturedRequestHeaders.get(fallbackMaster) : null) || null;
        // ── FIX 3f: Normalize Referer key casing before merge ──
        // buildFallbackProxyHeaders uses "referer" (lowercase) while browser-captured
        // headers may use "Referer" (titlecase) or "referer".  Normalize to lowercase
        // to prevent both keys coexisting in the merged object.
        const normalizedBrowserHeaders = browserHeaders ? { ...browserHeaders } : {};
        if (normalizedBrowserHeaders['Referer'] && !normalizedBrowserHeaders['referer']) {
          normalizedBrowserHeaders['referer'] = normalizedBrowserHeaders['Referer'];
          delete normalizedBrowserHeaders['Referer'];
        }
        qualityHeaders[q.value] = {
          ...buildHeadersWithCookies(q.value),
          ...normalizedBrowserHeaders
        };
      }

      // Build segment headers template (for HLS/DASH child requests)
      const segmentHeadersTemplate = buildHeadersWithCookies(bestUrl, {
        isSegment: true,
        playlistUrl: bestUrl,
        useMediaOriginReferer: false
      });

      // Construct comprehensive proxy configuration
      const proxyConfig = {
        // For manifest requests (master.m3u8, manifest.mpd)
        manifestHeaders: buildHeadersWithCookies(bestUrl),

        // For child playlists (index.m3u8, quality playlists)
        childPlaylistHeaders: buildHeadersWithCookies(bestUrl, {
          playlistUrl: bestUrl  // Use master manifest as referer
        }),

        // For segment requests (.ts, .m4s, .mp4 chunks)
        segmentHeaders: segmentHeadersTemplate,

        // URL resolution rules for HLS/DASH
        urlResolution: {
          baseUrl: baseMediaUrl,
          // If relative URL starts with '/', resolve against origin
          resolveAbsolute: (relativePath) => {
            if (!relativePath) return null;
            if (relativePath.startsWith('http://') || relativePath.startsWith('https://')) {
              return relativePath; // Already absolute
            }
            if (relativePath.startsWith('/')) {
              return mediaOrigin + relativePath;
            }
            return baseMediaUrl + relativePath;
          }
        },

        // Retry strategies for 403/404 errors
        retryStrategies: [
          // Strategy 1: Original headers (already tried)
          { name: 'original', headers: null },
          // Strategy 2: Media origin as referer
          {
            name: 'mediaOriginReferer',
            headers: {
              ...buildFallbackProxyHeaders(pageUrl, bestUrl, { useMediaOriginReferer: true }),
              ...(cookieString ? { cookie: cookieString } : {})
            }
          },
          // Strategy 3: Manifest URL as referer (common for segments)
          {
            name: 'manifestReferer',
            headers: {
              ...buildFallbackProxyHeaders(bestUrl, bestUrl, { playlistUrl: bestUrl }),
              ...(cookieString ? { cookie: cookieString } : {})
            }
          },
          // Strategy 4: No referer (some CDNs block foreign referers)
          {
            name: 'noReferer',
            headers: {
              'user-agent': DESKTOP_USER_AGENT,
              'accept-language': 'en-US,en;q=0.9',
              'accept': '*/*',
              'accept-encoding': 'identity',
              'connection': 'keep-alive',
              ...(cookieString ? { cookie: cookieString } : {})
            }
          },
          // Strategy 5: Minimal headers
          {
            name: 'minimal',
            headers: {
              'user-agent': DESKTOP_USER_AGENT,
              'accept': '*/*'
            }
          }
        ]
      };

      const detectLiveStream = async (targetUrl, pwPage) => {
        try {
          // 1. Check Playwright page for active live video elements
          const isLivePlayer = await pwPage.evaluate(() => {
            try {
              if (window.__isLiveDetected) return true;
              const videos = document.querySelectorAll('video');
              for (const v of videos) {
                if (v.duration === Infinity) return true;
              }
              const liveClasses = ['.vjs-live', '.jw-state-live', '.dplayer-live', '.plyr--live', '.shaka-live', '.fp-live', '.is-live'];
              if (document.querySelector(liveClasses.join(', '))) return true;
              if (window.player && typeof window.player.isLive === 'function' && window.player.isLive()) return true;
              if (window.jwplayer && typeof window.jwplayer === 'function') {
                const jw = window.jwplayer();
                if (typeof jw.getDuration === 'function' && jw.getDuration() < 0) return true;
              }
              return false;
            } catch { return false; }
          }).catch(() => false);

          if (isLivePlayer) return true;

          // 2. Fast manifest probe
          if (targetUrl && /\.(m3u8|mpd)(?:$|\?|#)/i.test(targetUrl)) {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000);
            // Force Node HTTP fetch (classic llhttp, not Undici) to bypass Chromium network_delegate Referer restrictions
            const fetchFn = safeFetch;
            let res = null;
            let childRes = null;

            try {
              let text = probedMasterCache.get(targetUrl) || '';
              if (!text) {
                console.log(`[LIVE-PROBE] Fetching manifest: ${targetUrl}`);
                res = await fetchFn(targetUrl, {
                  method: 'GET',
                  headers: buildHeadersWithCookies(targetUrl),
                  signal: controller.signal
                }).catch((err) => {
                  console.log(`[LIVE-PROBE] Fetch failed: ${err.message}`);
                  return null;
                });

                if (res && !res.ok) {
                  await consumeOrCancelResponse(res);
                } else if (res && res.ok) {
                  text = await res.text().catch(() => '');
                }
              }

              if (text) {
                if (/\.m3u8(?:$|\?|#)/i.test(targetUrl) || /media=hls/i.test(targetUrl)) {
                  if (text.includes('#EXT-X-STREAM-INF')) {
                    const lines = text.split('\n');
                    let childUri = null;
                    for (let i = 0; i < lines.length; i++) {
                      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
                        for (let j = i + 1; j < lines.length; j++) {
                          const line = lines[j].trim();
                          if (line && !line.startsWith('#')) {
                            childUri = line;
                            break;
                          }
                        }
                        break;
                      }
                    }
                    if (childUri) {
                      let resolvedUri = childUri;
                      if (!childUri.startsWith('http')) {
                        try { resolvedUri = new URL(childUri, targetUrl).toString(); } catch (e) { }
                      }
                      console.log(`[LIVE-PROBE] Fetching child playlist: ${resolvedUri}`);
                      childRes = await fetchFn(resolvedUri, {
                        method: 'GET', headers: buildHeadersWithCookies(resolvedUri), signal: controller.signal
                      }).catch((err) => {
                        console.log(`[LIVE-PROBE] Child fetch failed: ${err.message}`);
                        return null;
                      });
                      if (childRes && !childRes.ok) {
                        await consumeOrCancelResponse(childRes);
                      } else if (childRes && childRes.ok) {
                        const childText = await childRes.text().catch(() => '');
                        if (childText.includes('#EXTINF') && !childText.includes('#EXT-X-ENDLIST')) return true;
                      }
                    }
                  } else if (text.includes('#EXTINF') && !text.includes('#EXT-X-ENDLIST')) {
                    return true;
                  }
                } else if (/\.mpd(?:$|\?|#)/i.test(targetUrl)) {
                  if (text.includes('type="dynamic"')) {
                    return true;
                  }
                }
              }
            } finally {
              clearTimeout(timeoutId);
              await consumeOrCancelResponse(res);
              await consumeOrCancelResponse(childRes);
            }
          }
        } catch (e) {
          console.warn('[PLAYWRIGHT] Universal live detection failed:', e.message);
        }
        return false;
      };

      const isLiveUniversal = await detectLiveStream(bestUrl, page);

      const result = {
        url: bestUrl,
        title: pageTitle,
        qualities,
        selectedQuality: bestUrl,
        albumFiles: albumFiles.length > 0 ? albumFiles : null,
        albumName: null,
        youtubePlayerData: null,

        // Source information
        sourcePageUrl: pageUrl,
        sourcePageOrigin: pageOrigin,
        // ── FIX 3e: Expose the iframe URL that actually loaded the media ──
        // This is the URL that should be used as the Referer for playback.
        // Falls back to null if the media was loaded by the top-level page.
        sourceFrameUrl: urlFrameOrigin.get(bestUrl) || null,

        // Media URL information
        mediaOrigin: mediaOrigin,
        baseMediaUrl: baseMediaUrl,

        // Stream type flags
        isStreamingManifest: isHlsOrDash || /media=hls/i.test(bestUrl),
        isHls: RE_M3U8.test(bestUrl) || /media=hls/i.test(bestUrl) || (urlContext.get(bestUrl)?.confirmedByContentType && String(urlContext.get(bestUrl)?.contentType || '').includes('mpegurl')),
        isDash: RE_MPD.test(bestUrl),
        isLive: isLiveUniversal,

        // ── FIX 3f (continued): Same normalization for primary proxyHeaders ──
        proxyHeaders: (() => {
          const bestUrlBrowserHeaders = capturedRequestHeaders.get(bestUrl) || {};
          const normalizedBestHeaders = { ...bestUrlBrowserHeaders };
          if (normalizedBestHeaders['Referer'] && !normalizedBestHeaders['referer']) {
            normalizedBestHeaders['referer'] = normalizedBestHeaders['Referer'];
            delete normalizedBestHeaders['Referer'];
          }
          return {
            ...buildHeadersWithCookies(bestUrl),
            ...normalizedBestHeaders
          };
        })(),

        // Headers per quality level
        qualityHeaders,
        browserCapturedHeaders: Object.fromEntries(capturedRequestHeaders.entries()),

        // Comprehensive proxy configuration
        proxyConfig,

        // Captured cookies (raw, for proxy to use)
        cookies: capturedCookies,
        cookieString: cookieString || null,

        // Backward-compatibility fallback headers
        segmentHeaders: segmentHeadersTemplate,
        fallbackHeaders: {
          mediaOriginReferer: proxyConfig.retryStrategies[1].headers,
          noReferer: proxyConfig.retryStrategies[3].headers,
          manifestAsReferer: proxyConfig.retryStrategies[2].headers
        },

        subtitles: normalizedSubtitles,
        defaultSubtitleUrl,
        drmKeys: globalCapturedDrmKeys,
        drmConfig: globalCapturedDrmConfig,

        // ── Scored fallback URLs for 404/403/502 retry ──────────────────
        // Cross-cluster & intra-cluster non-preview, non-stub candidates in
        // descending score order so runner-up clusters remain available if
        // the primary selection fails upstream.
        scoredFallbackUrls: [
          ...clusteredScored.filter(item => item.url && item.url !== bestUrl && !item.isPreview && !item.isStub),
          ...ranking.orderedClusters.slice(1)
            .filter(c => c.isEligible && c.representative && !c.representative.isPreview && !c.representative.isStub)
            .map(c => c.representative),
        ]
          .filter((item, idx, arr) => {
            const u = item.url || '';
            return u && u !== bestUrl && arr.findIndex(x => x.url === u) === idx;
          })
          .slice(0, 8) // cap at 8 fallbacks to keep payload lean
          .map(item => ({
            url: item.url,
            score: item.score,
            headers: (() => {
              const browserHeaders = capturedRequestHeaders.get(item.url) || {};
              const normalized = { ...browserHeaders };
              if (normalized['Referer'] && !normalized['referer']) {
                normalized['referer'] = normalized['Referer'];
                delete normalized['Referer'];
              }
              return {
                ...buildHeadersWithCookies(item.url),
                ...normalized
              };
            })()
          }))
      };

      genericPlaywrightCache.set(cacheKey, {
        payload: result,
        expiresAt: Date.now() + CACHE_TTL_MS
      });

      return result;

    } catch (error) {
      if (currentSessionId !== globalActiveSessionId || error.message?.includes('Capture aborted')) {
        console.log('[PLAYWRIGHT] Capture aborted gracefully.');
        return null;
      }


      // If the error was due to the browser closing from an abort, don't log it as a big error
      if (error.message?.includes('Target closed') || error.message?.includes('Protocol error')) {
        console.log('[PLAYWRIGHT] Capture aborted (Target closed).');
        return null;
      }

      console.error('[PLAYWRIGHT] Error:', error.message || error);
      return null;
    } finally {
      try { reportProgress.dispose?.(); } catch { }
      if (_settleTimer) clearTimeout(_settleTimer);
      if (browser) {
        await browser.close().catch(() => { });
        browser = null;
      }
    }
  }

  return {
    fetchMainPlayableVideoUrl,
    abortActiveCapture,
    // Export helper functions for proxy to use
    helpers: {
      // URL resolution
      resolveRelativeUrl,
      resolveUrlPreservingQuery,
      resolveManifestUrl,
      getMediaBaseUrl,
      getUrlWithoutQuery,
      buildProxyUrl,

      // Manifest rewriters (THE KEY FUNCTIONS FOR FIXING 404s)
      rewriteManifest,        // Auto-detects HLS vs DASH
      rewriteHlsManifest,     // For .m3u8 files
      rewriteDashManifest,    // For .mpd files

      // URL analysis
      extractHostname,
      isCdnHostname,
      isLikelyAdUrl,
      isLikelySegment,

      // Header building
      buildFallbackProxyHeaders,

      // Constants for reference
      DESKTOP_USER_AGENT
    }
  };
};