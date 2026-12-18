/**
 * AdBlock Manager — Comprehensive AdGuard-Grade Ad, Popup & Tracker Blocker
 *
 * Uses @ghostery/adblocker-electron (Electron session) and
 * @ghostery/adblocker-playwright (Playwright page cosmetics, scriptlets, and
 * request matching) backed by AdGuard + uBO + EasyList filter lists, AdGuard
 * scriptlet/CSS syntax normalization, and real AdGuard redirect shims
 * (`noopvast`, `noopvmap`, `google-ima3`, `prebid`, `noopmp4`, `noopframe`).
 *
 * Initialization strategy:
 *   1. Instant load from serialized engine cache (`pw-engine-v*.bin`) or
 *      bundled pre-compiled engine + `resources.json` shipped with the app.
 *   2. Instant fallback to bundled combined filter text + resources.
 *   3. Silent background refresh from AdGuard + uBO + EasyList CDNs when stale.
 */

const fs = require('fs');
const path = require('path');
const { safeFetch } = require('./safe-fetch.cjs');
const {
  normalizeFilterListText,
  loadBundledResourcesText,
  buildMergedResourcesJson,
  resolveAdguardShimForRequest,
  resolveAdblockAssetDirs,
} = require('./adblock-resources.cjs');

let ElectronBlocker, PlaywrightBlocker, Request, fetchResources, parseTld;
try {
  ({ ElectronBlocker } = require('@ghostery/adblocker-electron'));
  ({ PlaywrightBlocker } = require('@ghostery/adblocker-playwright'));
  ({ Request, fetchResources } = require('@ghostery/adblocker'));
  ({ parse: parseTld } = require('tldts-experimental'));
} catch (err) {
  console.warn('[AdBlock] Blocker packages failed to load:', err.message);
}

// Bump version whenever CUSTOM_FILTER_RULES, normalization, or resource schema changes
const ENGINE_VERSION = 11;

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // Re-download filter lists every 24 hours

/* ═══════════════════════════════════════════════════════════════════════
 *  Filter List Sources (AdGuard + EasyList + EasyPrivacy + uBlock Origin)
 *  Maintained, high-availability CDN mirrors used for background refresh.
 * ═══════════════════════════════════════════════════════════════════════ */
const FILTER_LIST_URLS = [
  'https://easylist.to/easylist/easylist.txt',                      // EasyList (ads, banners, popups)
  'https://easylist.to/easylist/easyprivacy.txt',                   // EasyPrivacy (analytics, trackers)
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0', // Peter Lowe
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', // uBO Filters (incl. popups)
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances-others.txt', // uBO Annoyances
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt', // uBO Badware / scams
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/resource-abuse.txt', // uBO crypto miners / abuse
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt', // uBO Quick Fixes
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt', // uBO Unbreak
  'https://filters.adtidy.org/extension/chromium/filters/2.txt',   // AdGuard Base (anti-adblock + video ads)
  'https://filters.adtidy.org/extension/chromium/filters/3.txt',   // AdGuard Tracking Protection
  'https://filters.adtidy.org/extension/chromium/filters/11.txt',  // AdGuard Mobile Ads
  'https://filters.adtidy.org/extension/chromium/filters/14.txt',  // AdGuard Annoyances
  'https://filters.adtidy.org/extension/chromium/filters/19.txt',  // AdGuard Popups
  'https://filters.adtidy.org/extension/chromium/filters/20.txt',  // AdGuard Mobile App Banners
];

/* ═══════════════════════════════════════════════════════════════════════
 *  Custom Rules Appended to Engine
 *  Strictly AdGuard-aligned:
 *    - NO blanket `@@$media` or `@@$subdocument` (those blinded all ad rules)
 *    - Surgical exceptions for CAPTCHAs & core player SDK JS only
 *    - AdGuard redirect shims for VAST / VMAP / IMA3 / Prebid / AdSense / GPT
 *    - Aggressive video-ad, pre-roll, and popunder network rules
 * ═══════════════════════════════════════════════════════════════════════ */
const CUSTOM_FILTER_RULES = `
! ── Bot-detection / CAPTCHA exceptions (never break Turnstile / reCAPTCHA / hCaptcha) ──
@@||challenges.cloudflare.com^
@@||turnstile.cloudflare.com^
@@||www.google.com/recaptcha/
@@||www.gstatic.com/recaptcha/
@@||hcaptcha.com/
@@||js.hcaptcha.com/
@@||newassets.hcaptcha.com/

! ── Core video player SDKs (unbroken; their ad/IMA plugins are shimmed separately) ──
@@||ssl.p.jwpcdn.com/player/*$script
@@||content.jwplatform.com/libraries/*$script
@@||vjs.zencdn.net/*$script,stylesheet
@@||cdn.dashjs.org/*$script

! ── AdGuard Video-Ad SDK / VAST / VMAP Shims (redirect cleanly instead of hard-abort) ──
||imasdk.googleapis.com/js/sdkloader/ima3.js$script,redirect=google-ima3.js
||imasdk.googleapis.com/js/sdkloader/ima3_dai.js$script,redirect=google-ima3-dai.js
||s0.2mdn.net/instream/html5/ima3.js$script,redirect=google-ima3.js
||pagead2.googlesyndication.com/pagead/js/adsbygoogle.js$script,redirect=googlesyndication-adsbygoogle.js
||securepubads.g.doubleclick.net/tag/js/gpt.js$script,redirect=googletagservices-gpt.js
||www.googletagservices.com/tag/js/gpt.js$script,redirect=googletagservices-gpt.js
||c.amazon-adsystem.com/aax2/apstag.js$script,redirect=amazon-apstag.js
||pubads.g.doubleclick.net/gampad/*$xmlhttprequest,redirect=noopvast-3.0
||googleads.g.doubleclick.net/pagead/ads*$xmlhttprequest,redirect=noopvast-3.0
||ad.doubleclick.net/ddm/pfadx/*$xmlhttprequest,redirect=noopvast-3.0
||syndication.exosrv.com/*vast*$xmlhttprequest,redirect=noopvast-3.0
||a.magsrv.com/*vast*$xmlhttprequest,redirect=noopvast-3.0
*/vast.xml$xmlhttprequest,redirect=noopvast-3.0
*/vast2.xml$xmlhttprequest,redirect=noopvast-2.0
*/vast3.xml$xmlhttprequest,redirect=noopvast-3.0
*/vmap.xml$xmlhttprequest,redirect=noopvmap-1.0

! ── Video Pre-Roll / Ad-Media & Ad-Iframe Networks ──
||popads.net^
||popcash.net^
||popunder.net^
||propellerads.com^
||realsrv.com^
||tsyndicate.com^
||trafficstars.com^
||trafficjunky.net^
||trafficjunky.com^
||exoclick.com^
||exosrv.com^
||juicyads.com^
||plugrush.com^
||adxad.com^
||twinred.com^
||clickadu.com^
||hilltopads.com^
||adsterra.com^
||galaksion.com^
||magsrv.com^
||awempire.com^
||a-ads.com^
||vidwestxyz.com^
||playhubconnect.com^
||acquiredeceasedundress.com^
||mndsrvr.com^
||adxpremium.click^
||adxprm.com^
||ero-advertising.com^
||afcdn.net^
||pt-static.com^
||adtng.com^
*/preroll*.mp4$media,redirect=noopmp4-1s
*/pre-roll*.mp4$media,redirect=noopmp4-1s
*/midroll*.mp4$media,redirect=noopmp4-1s
*/postroll*.mp4$media,redirect=noopmp4-1s
*/video-ads/*$media,redirect=noopmp4-1s

! ── Fake / placeholder media domains ──
||streamable.cloud^

! ── Native advertising & recommendation widgets ──
||outbrain.com^
||taboola.com^
||mgid.com^
||revcontent.com^
||admaven.com^
||primis.tech^
||anyclip.com^
||adtelligent.com^
||smartadserver.com^
||vertamedia.com^
||richaudience.com^
||lockerdome.com^
||adspyglass.com^
||33across.com^
||pubmatic.com^$third-party
||rubiconproject.com^$third-party
||openx.net^$third-party
||appnexus.com^$third-party

! ── Redirect/shortlink ad gates ──
||adf.ly^
||bc.vc^
||sh.st^
||exe.io^
||oke.io^
||bit.ly^$popup
||tinyurl.com^$popup

! ── First-party & third-party ad-path heuristics (AdGuard parity) ──
*/ads/*$script,xmlhttprequest,subdocument,media,domain=~jwplayer.com|~jwpcdn.com|~googleapis.com|~gstatic.com
*/adserver/*$script,xmlhttprequest,subdocument,media
*/ad-manager/*$script,xmlhttprequest,subdocument
*/native-ads/*$script,xmlhttprequest,subdocument
*/sponsored-content/*$script,xmlhttprequest,subdocument
*/ad-config/*$script,xmlhttprequest
*/prebid/*$script,xmlhttprequest
*/header-bidding/*$script,xmlhttprequest
`.trim();

/* ═══════════════════════════════════════════════════════════════════════
 *  Capture-critical allowlist patterns
 *  Protects core player JS & bot challenges (excluding explicit ad modules).
 * ═══════════════════════════════════════════════════════════════════════ */
const CAPTURE_ALLOW_PATTERNS = [
  // Core Player frameworks
  /^https?:\/\/[^/]*\.?jwp(?:layer|cdn|latform)\.com\//i,
  /^https?:\/\/ssl\.p\.jwpcdn\.com\//i,
  /^https?:\/\/[^/]*\.?flowplayer\.(?:com|org)\//i,
  /^https?:\/\/vjs\.zencdn\.net\//i,
  /^https?:\/\/[^/]*\.?plyr\.io\//i,
  /^https?:\/\/cdn\.dashjs\.org\//i,
  /^https?:\/\/cdn\.jsdelivr\.net\//i,
  /^https?:\/\/fastly\.jsdelivr\.net\//i,
  /^https?:\/\/cdnjs\.cloudflare\.com\//i,
  /^https?:\/\/unpkg\.com\//i,
  // Bot-detection / CAPTCHA
  /^https?:\/\/challenges\.cloudflare\.com\//i,
  /^https?:\/\/turnstile\.cloudflare\.com\//i,
  /^https?:\/\/[^/]*\.?hcaptcha\.com\//i,
  /^https?:\/\/www\.gstatic\.com\/recaptcha\//i,
  /^https?:\/\/www\.google\.com\/recaptcha\//i,
];

// Even on CDN URLs allowed above, explicit ad SDKs/VAST endpoints must still be shimmed/blocked
const ALLOW_AD_OVERRIDE_PATTERN = /(?:\/ima3?(?:_dai)?\.js|\/googima|\/vast|\/vpaid|\/vmap|\/prebid|\/adsbygoogle|\/adserver|\/ads\/)/i;

// Legitimate CAPTCHA / anti-bot domains that must never be touched by scriptlets or blocking
const CAPTCHA_HOST_RE = /(?:challenges\.cloudflare\.com|turnstile\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|gstatic\.com\/recaptcha|google\.com\/recaptcha)/i;

/* ═══════════════════════════════════════════════════════════════════════
 *  Ad-media URL patterns (used by evaluateCaptureRequest & isPotentialAdMedia)
 * ═══════════════════════════════════════════════════════════════════════ */
const AD_MEDIA_PATTERNS = [
  /googleads\.g\.doubleclick\.net/i,
  /(?:pubads|ad)\.doubleclick\.net/i,
  /(?:exoclick|exosrv|tsyndicate|trafficjunky|juicyads|realsrv|magsrv|adtng)\./i,
  /\/vast(?:2|3|4)?(?:[./?&#]|$)/i,
  /\/vpaid(?:[./?&#]|$)/i,
  /\/vmap(?:[./?&#]|$)/i,
  /\/ima3?(?:[./?&#]|$)/i,
  /\/design\/tour\//i,
  /\/continuation\//i,
  /\/mediabuy/i,
  /(?:^|[\/_\-.])(?:ad|ads|preroll|pre[-_]?roll|mid[-_]?roll|post[-_]?roll)[_-]?(?:video|clip|creative|media)?\.(?:mp4|webm|m3u8)/i,
  /[_\-]?video[_\-]?ad(?:s|vert)?/i,
  /pre[_\-]?roll/i,
  /mid[_\-]?roll/i,
  /post[_\-]?roll/i,
  /\/advert(?:ising|isements?|s)?(?:[./?]|$)/i,
  /\/sponsor(?:ed|s)?(?:[./?]|$)/i,
  /[_\-]bumper[_\-.]?\d*\.(?:mp4|webm)/i,
  /\/(?:ad|ads|promo|commercials?)\/.*\.(?:mp4|webm|m3u8)/i,
  // Fake / placeholder media domains
  /^https?:\/\/streamable\.cloud\//i,
];

/* ═══════════════════════════════════════════════════════════════════════
 *  Fake/placeholder media domains
 * ═══════════════════════════════════════════════════════════════════════ */
const FAKE_MEDIA_DOMAINS = new Set([
  'streamable.cloud',
]);

/* ═══════════════════════════════════════════════════════════════════════
 *  Nuclear-block domains — aggressive popup/redirect/video-ad offenders.
 *  Single source of truth: generic-capture-main.cjs imports from here.
 * ═══════════════════════════════════════════════════════════════════════ */
const NUCLEAR_BLOCK_DOMAINS = new Set([
  'popads.net', 'popcash.net', 'realsrv.com',
  'playhubconnect.com', 'acquiredeceasedundress.com',
  'adtng.com', 'popunder.net', 'propellerads.com',
  'tsyndicate.com', 'trafficstars.com',
  'exoclick.com', 'exosrv.com', 'trafficjunky.net', 'trafficjunky.com',
  'juicyads.com', 'hilltopads.com', 'clickadu.com', 'adsterra.com',
  'magsrv.com', 'galaksion.com', 'plugrush.com',
  'a-ads.com', 'click.a-ads.com', 'static.a-ads.com', 'ad.a-ads.com',
]);

/* ═══════════════════════════════════════════════════════════════════════
 *  VAST/VMAP/Ad-SDK patterns — intercepted with AdGuard shims so players
 *  complete ad breaks cleanly and immediately load main content.
 * ═══════════════════════════════════════════════════════════════════════ */
const VAST_VMAP_PATTERNS = [
  /\/vast(?:2|3|4)?(?:\.xml|[\/?&#_-]|$)/i,
  /\/vpaid(?:[\/?&#.]|$)/i,
  /\/vmap(?:\.xml|[\/?&#_-]|$)/i,
  /\/ima3?(?:_dai)?(?:\.js|[\/?&#]|$)/i,
  /\/adbreak(?:[\/?&#]|$)/i,
  /output=(?:vast|xml_vast\d*|vmap)/i,
  /pubads\.g\.doubleclick\.net\/gampad\//i,
  /googleads\.g\.doubleclick\.net\/pagead\/ads/i,
  /imasdk\.googleapis\.com\/js\/sdkloader\/ima3/i,
  /pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle/i,
  /(?:www\.googletagservices\.com|securepubads\.g\.doubleclick\.net)\/tag\/js\/gpt/i,
  /\/prebid(?:-ads)?(?:\.min)?\.js/i,
  /\/design\/tour\//i,
  /\/mediabuy/i,
  /\/advert(?:ising|s)?[\/?]/i,
];

const RE_MANIFEST = /\.(?:m3u8|mpd)(?:\/)?(?:\?|#|$)/i;
const RE_SEGMENT_OR_CENC = /(?:_cenc_|_init\.|init\.mp4|seg(?:ment)?[-_]?\d|chunk[-_]?\d|frag(?:ment)?[-_]?\d|\.(?:m4s|ts)(?:\/)?(?:\?|#|$))/i;
const RE_BYTE_RANGE_CHUNK = /[?&](?:bytestart|byteend|range)=\d+/i;
const RE_RESOLUTION = /(?:^|\D)(?:2160|1440|1080|720|480|360|240)p?(?:\D|$)/i;
const RE_MEDIA_BINARY = /\.(?:mp4|webm|mkv|mov|avi|m4v|flv|ts|m4s)(?:\/)?(?:\?|#|$)/i;

// Comprehensive cosmetic shield specifically targeting video-player ad overlays
const VIDEO_PLAYER_AD_COSMETIC_CSS = `
[id*="ad-overlay"],[id*="adOverlay"],[class*="ad-overlay"],
[id*="popup-ad"],[class*="popup-ad"],
[data-ad],[data-ads],[data-advertisement],
.jw-ad-container,.jw-ima-container,
.fp-ad,.fp-ima,
.vjs-ad-container,.vjs-ima-container,.vjs-ad-playing .vjs-ad-control-bar,
.aa_container,.aa_panel,[class*="aa_container"],[class*="aa_panel"],
a[href*="a-ads.com"],iframe[src*="a-ads.com"],[src*="a-ads.com"],
iframe[src*="exoclick"],iframe[src*="tsyndicate"],iframe[src*="trafficjunky"],iframe[src*="juicyads"],iframe[src*="doubleclick.net"],
[class*="size300x250"],[class*="size728x90"],[class*="size160x600"],[class*="size300x600"],
[class*="ad-container"],[class*="ad_container"],[class*="ad-wrapper"],[class*="ad-slot"],[class*="ad_slot"],
[class*="ad-box"],[class*="ad_box"],[class*="ad-frame"],[id*="ad-container"],[id*="ad-slot"],
.ad-banner,.ad_banner,[class*="ad-banner"],[class*="ad_banner"],
div[style*="z-index: 999"],div[style*="z-index:999"],
div[style*="position: fixed"][style*="top: 0"][style*="left: 0"]:not([class*="captcha" i]):not([class*="turnstile" i]):not([id*="challenge" i])
{ display:none!important; visibility:hidden!important; pointer-events:none!important; opacity:0!important; max-height:0!important; overflow:hidden!important; }
`.trim();

function mapPlaywrightResourceType(resourceType) {
  switch (String(resourceType || '').toLowerCase()) {
    case 'fetch':
    case 'xhr':
    case 'xmlhttprequest':
      return 'xhr';
    case 'subdocument':
    case 'sub_frame':
    case 'subframe':
      return 'sub_frame';
    default:
      return resourceType || 'other';
  }
}

function normalizeGhosteryRedirect(redirect) {
  if (!redirect) return null;
  const rawCt = String(redirect.contentType || 'text/plain');
  const isBase64 = rawCt.endsWith(';base64');
  const contentType = isBase64 ? rawCt.slice(0, -7) : rawCt;
  return {
    filename: redirect.filename || 'adguard-shim',
    body: redirect.body ?? '',
    contentType: contentType === 'text/plain' && String(redirect.filename || '').includes('vast')
      ? 'application/xml'
      : contentType,
    isBase64,
  };
}

class AdBlockManager {
  constructor(appCacheDir) {
    this.cacheDir = path.join(appCacheDir, 'adblock');
    this.pwEnginePath = path.join(this.cacheDir, `pw-engine-v${ENGINE_VERSION}.bin`);
    this.elEnginePath = path.join(this.cacheDir, `el-engine-v${ENGINE_VERSION}.bin`);
    this.combinedListPath = path.join(this.cacheDir, `combined-v${ENGINE_VERSION}.txt`);
    this.resourcesJsonPath = path.join(this.cacheDir, 'resources.json');
    this.electronBlocker = null;
    this.playwrightBlocker = null;
    this._combinedFilters = null;
    this._resourcesText = null;
    this.initialized = false;
    this._initPromise = null;
    this._bgRefreshing = false;
  }

  /**
   * Initialize the adblocker engine. Safe to call multiple times (idempotent).
   */
  async initialize() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInitialize();
    return this._initPromise;
  }

  /** Wait until the engine is initialized before running page captures. */
  async waitForReady(timeoutMs = 5000) {
    if (this.initialized) return;
    if (!this._initPromise) this.initialize();
    await Promise.race([
      this._initPromise,
      new Promise(r => setTimeout(r, timeoutMs))
    ]);
  }

  /** Ensure loaded Ghostery engine always has AdGuard/uBO scriptlets & redirects loaded. */
  _ensureEngineResources(blocker) {
    if (!blocker || typeof blocker.updateResources !== 'function') return;
    const count = blocker.resources?.resources?.length || 0;
    const scCount = blocker.resources?.scriptlets?.length || 0;
    if (count > 0 && scCount > 0) return;

    try {
      if (!this._resourcesText) {
        this._resourcesText = loadBundledResourcesText(this.cacheDir);
      }
      if (this._resourcesText) {
        blocker.updateResources(this._resourcesText, `aether-adguard-v${ENGINE_VERSION}`);
      }
    } catch (err) {
      console.warn('[AdBlock] Failed to attach resources to engine:', err.message);
    }
  }

  /** Normalize filter rules and compile into a blocker instance with resources. */
  _parseEngine(BlockerClass, rawText, { loadCosmeticFilters = true } = {}) {
    if (!BlockerClass || !rawText) return null;
    const normalized = normalizeFilterListText(rawText);
    const blocker = BlockerClass.parse(normalized, {
      loadCosmeticFilters,
      loadNetworkFilters: true,
    });
    this._ensureEngineResources(blocker);
    return blocker;
  }

  /**
   * Enable ad blocking in an Electron session (only for embedded player windows).
   * Loads compiled Electron engine with network rules and AdGuard redirects.
   */
  async enableInElectron(electronSession) {
    if (!this.initialized) await this.initialize();
    try {
      if (!ElectronBlocker) return;

      // 1. Try serialized Electron engine cache
      if (fs.existsSync(this.elEnginePath)) {
        try {
          const data = await fs.promises.readFile(this.elEnginePath);
          this.electronBlocker = ElectronBlocker.deserialize(data);
          this._ensureEngineResources(this.electronBlocker);
        } catch {
          this.electronBlocker = null;
        }
      }

      // 2. Parse from normalized combined list (plus resources)
      if (!this.electronBlocker && this._combinedFilters) {
        this.electronBlocker = this._parseEngine(ElectronBlocker, this._combinedFilters, {
          loadCosmeticFilters: false,
        });
        if (this.electronBlocker) {
          fs.promises.writeFile(this.elEnginePath, this.electronBlocker.serialize()).catch(() => { });
        }
      }

      // 3. Fallback to prebuilt if combined text wasn't cached
      if (!this.electronBlocker) {
        this.electronBlocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(safeFetch, {
          path: this.elEnginePath,
          read: fs.promises.readFile,
          write: fs.promises.writeFile,
        });
        this._ensureEngineResources(this.electronBlocker);
      }

      this.electronBlocker.enableBlockingInSession(electronSession);
      console.log('[AdBlock] Enabled in Electron session');
    } catch (err) {
      console.error('[AdBlock] Failed to enable in Electron session:', err.message);
    }
  }

  /**
   * Enable full Ghostery + AdGuard blocking in a standalone Playwright page
   * (used outside generic-capture-main when no custom page.route exists).
   */
  async enableInPlaywrightPage(page) {
    if (!this.initialized) await this.initialize();
    if (this.playwrightBlocker && typeof this.playwrightBlocker.enableBlockingInPage === 'function') {
      try {
        await this.playwrightBlocker.enableBlockingInPage(page);
        await page.addStyleTag({ content: VIDEO_PLAYER_AD_COSMETIC_CSS }).catch(() => { });
        console.log('[AdBlock] Enabled in Playwright page');
      } catch (err) {
        console.warn('[AdBlock] Failed to enable in Playwright page:', err.message);
      }
    }
  }

  /**
   * Query per-URL cosmetic styles and AdGuard/uBO scriptlets from the engine.
   */
  getCosmeticsForUrl(url) {
    if (!this.playwrightBlocker || !url || !/^https?:\/\//i.test(url)) {
      return { active: false, styles: '', scripts: [] };
    }
    try {
      const parsed = parseTld ? parseTld(url) : null;
      const hostname = parsed?.hostname || this._extractHost(url);
      const domain = parsed?.domain || hostname;
      return this.playwrightBlocker.getCosmeticsFilters({
        domain,
        hostname,
        url,
        getBaseRules: true,
        getInjectionRules: true,
        getExtendedRules: true,
        getRulesFromHostname: true,
        getRulesFromDOM: false,
      });
    } catch {
      return { active: false, styles: '', scripts: [] };
    }
  }

  /**
   * Build a `document_start` script string (for `page.addInitScript`) containing
   * AdGuard-grade scriptlets matched for `targetUrl` + anti-adblock/popunder
   * baseline protections, running BEFORE inline page scripts execute.
   */
  buildPlaywrightInitScript(targetUrl) {
    const scripts = [];

    // 1. Safe global anti-adblock / ad-probe shims (AdGuard prebid-ads + popads defaults)
    scripts.push(`(() => {
  try {
    if (window.canRunAds === undefined) {
      Object.defineProperty(window, 'canRunAds', { value: true, writable: false, configurable: true });
    }
    if (window.isAdBlockActive === undefined) {
      Object.defineProperty(window, 'isAdBlockActive', { value: false, writable: false, configurable: true });
    }
  } catch {}
})();`);

    // 2. Host-matched scriptlets from AdGuard/uBO/Ghostery engine for initial frame URL
    const targetHost = this._extractHost(targetUrl);
    if (targetHost && !CAPTCHA_HOST_RE.test(targetUrl || '')) {
      const cosmetics = this.getCosmeticsForUrl(targetUrl);
      if (cosmetics?.active && Array.isArray(cosmetics.scripts) && cosmetics.scripts.length > 0) {
        // Limit to first 60 host-specific scriptlets to keep init budget snappy
        for (const sc of cosmetics.scripts.slice(0, 60)) {
          scripts.push(`try {\n${sc}\n} catch {}`);
        }
      }
    }

    return scripts.join('\n;\n');
  }

  /**
   * Attach Ghostery's per-frame cosmetic + scriptlet + DOMMonitor + blocked-iframe
   * remover to a Playwright page WITHOUT attaching Ghostery's duplicate `page.route`.
   */
  async attachPlaywrightCosmetics(page) {
    if (!this.initialized) await this.initialize();

    // Always inject video-player ad overlay CSS shield
    await page.addStyleTag({ content: VIDEO_PLAYER_AD_COSMETIC_CSS }).catch(() => { });

    const runEngineFrame = async (frame) => {
      try {
        const frameUrl = frame.url();
        if (!frameUrl || !frameUrl.startsWith('http')) return;
        if (CAPTCHA_HOST_RE.test(frameUrl)) return; // Never inject into Turnstile/reCAPTCHA/hCaptcha

        if (this.playwrightBlocker && typeof this.playwrightBlocker.onFrame === 'function') {
          this.playwrightBlocker.onFrame(frame).catch(() => { });
        }
        await frame.addStyleTag({ content: VIDEO_PLAYER_AD_COSMETIC_CSS }).catch(() => { });
      } catch { /* frame may detach */ }
    };

    for (const frame of page.frames()) {
      runEngineFrame(frame);
    }
    page.on('framenavigated', runEngineFrame);
  }

  /**
   * AdGuard-parity request evaluator for Playwright `page.route`.
   * Returns `{ action: 'allow' | 'block' | 'redirect', redirect?, reason?, isAdDomain }`.
   *
   * Key improvements over legacy boolean `shouldBlockForCapture`:
   *   1. Evaluates `media` requests through Ghostery/AdGuard rules (no `@@$media` bypass).
   *   2. Does NOT blindly allow same-host requests before checking VAST/VMAP/Ad-SDK/Ghostery.
   *   3. Uses actual initiator `sourceUrl` (child frame URL) instead of top-level page only.
   *   4. Returns real AdGuard shims (`noopvast`, `noopvmap`, `google-ima3`, `prebid`,
   *      `noopmp4`, `noopframe`) so video players cleanly finish ad phases and start
   *      main content instead of stalling or hitting anti-adblock fallbacks.
   */
  evaluateCaptureRequest({ url, sourceUrl = '', topLevelUrl = '', resourceType = 'other', isMainFrame = false } = {}) {
    const allowResult = { action: 'allow', redirect: null, reason: null, isAdDomain: false };
    if (!url || !/^https?:\/\//i.test(url)) return allowResult;

    const mappedType = mapPlaywrightResourceType(resourceType);
    const reqHost = this._extractHost(url);
    const effectiveSource = (sourceUrl && /^https?:\/\//i.test(sourceUrl))
      ? sourceUrl
      : (topLevelUrl && /^https?:\/\//i.test(topLevelUrl) ? topLevelUrl : url);
    const pageHost = this._extractHost(topLevelUrl || effectiveSource);
    const isSameHost = !!(reqHost && pageHost && reqHost === pageHost);
    const resources = this.playwrightBlocker?.resources || null;

    // 1. Top-level main navigation is allowed unless domain is explicitly nuclear/fake
    if (mappedType === 'document' && isMainFrame) {
      if (this._isNuclearOrFakeHost(reqHost)) {
        return {
          action: 'redirect',
          redirect: resolveAdguardShimForRequest(url, 'document', resources),
          reason: 'nuclear-main-doc',
          isAdDomain: true,
        };
      }
      return allowResult;
    }

    // 2. Protect CAPTCHA / Challenge workflows
    if (CAPTCHA_HOST_RE.test(url)) return allowResult;

    // 3. Protect core player frameworks (except explicit ad modules hosted on CDNs)
    if (CAPTURE_ALLOW_PATTERNS.some((p) => p.test(url)) && !ALLOW_AD_OVERRIDE_PATTERN.test(url)) {
      return allowResult;
    }

    // 4. Hard nuclear / fake-media domains — block or shim across ALL resource types
    if (this._isNuclearOrFakeHost(reqHost)) {
      const shim = resolveAdguardShimForRequest(url, mappedType, resources);
      return {
        action: shim ? 'redirect' : 'block',
        redirect: shim,
        reason: `nuclear-domain:${reqHost}`,
        isAdDomain: true,
      };
    }

    // 5. VAST / VMAP / IMA3 / Prebid / GPT / AdSense — ALWAYS shim regardless of host
    if (mappedType !== 'document' && mappedType !== 'image' && VAST_VMAP_PATTERNS.some((p) => p.test(url))) {
      const shim = resolveAdguardShimForRequest(url, mappedType, resources);
      return {
        action: shim ? 'redirect' : 'block',
        redirect: shim,
        reason: 'vast-vmap-ad-sdk',
        isAdDomain: true,
      };
    }

    // 6. Media resource evaluation
    if (mappedType === 'media') {
      // Explicit ad media URL patterns always get shimmed to noopmp4
      if (AD_MEDIA_PATTERNS.some((p) => p.test(url))) {
        const shim = resolveAdguardShimForRequest(url, 'media', resources);
        return {
          action: shim ? 'redirect' : 'block',
          redirect: shim,
          reason: 'ad-media-pattern',
          isAdDomain: true,
        };
      }

      // Never break genuine HLS/DASH media segments (.m4s/.ts/init/_cenc_) unless nuclear host (checked above)
      if (RE_SEGMENT_OR_CENC.test(url)) {
        return allowResult;
      }

      // Consult Ghostery/AdGuard engine for `$media` rules (now active since @@$media is gone)
      if (this.playwrightBlocker && Request) {
        try {
          const req = Request.fromRawDetails({ url, sourceUrl: effectiveSource, type: 'media' });
          const res = this.playwrightBlocker.match(req);
          if (res.redirect) {
            return {
              action: 'redirect',
              redirect: normalizeGhosteryRedirect(res.redirect),
              reason: `engine-media-redirect:${res.redirect.filename || 'shim'}`,
              isAdDomain: true,
            };
          }
          if (res.match) {
            const shim = resolveAdguardShimForRequest(url, 'media', resources);
            return {
              action: shim ? 'redirect' : 'block',
              redirect: shim,
              reason: 'engine-media-block',
              isAdDomain: true,
            };
          }
        } catch { /* non-fatal */ }
      }

      return allowResult;
    }

    // 7. Same-origin guard ONLY for non-ad HTML documents or same-origin player assets after VAST check
    if (isSameHost && (mappedType === 'stylesheet' || mappedType === 'font' || mappedType === 'image')) {
      return allowResult;
    }

    // 8. Consult full Ghostery + AdGuard compiled engine
    if (this.playwrightBlocker && Request) {
      try {
        const req = Request.fromRawDetails({
          url,
          sourceUrl: effectiveSource,
          type: mappedType,
        });
        const res = this.playwrightBlocker.match(req);

        if (res.redirect) {
          return {
            action: 'redirect',
            redirect: normalizeGhosteryRedirect(res.redirect),
            reason: `engine-redirect:${res.redirect.filename || 'shim'}`,
            isAdDomain: true,
          };
        }

        if (res.match) {
          // If an EasyList/AdGuard rule blocked an ad script/XHR/subdocument, return an AdGuard shim when helpful
          const shim = resolveAdguardShimForRequest(url, mappedType, resources);
          return {
            action: shim ? 'redirect' : 'block',
            redirect: shim,
            reason: `engine-block:${mappedType}`,
            isAdDomain: true,
          };
        }
      } catch {
        // Non-fatal
      }
    }

    return allowResult;
  }

  /**
   * Backward-compatible boolean wrapper for legacy callers.
   */
  shouldBlockForCapture(url, pageUrl, resourceType, sourceUrl = '', isMainFrame = false) {
    const decision = this.evaluateCaptureRequest({
      url,
      sourceUrl: sourceUrl || pageUrl,
      topLevelUrl: pageUrl,
      resourceType,
      isMainFrame,
    });
    return decision.action !== 'allow';
  }

  /**
   * Backward-compatible static helper: checks whether `url` would be blocked
   * relative to `sourceUrl` using AdGuard/Ghostery patterns and engine.
   */
  shouldBlock(url, sourceUrl, resourceType = 'script') {
    return this.shouldBlockForCapture(url, sourceUrl, resourceType, sourceUrl, false);
  }

  /**
   * Context-aware check whether a captured media URL is an ad/pre-roll/bumper
   * rather than the main feature content.
   *
   * Supports `{ url, contentType, contentLength, pageUrl, sourceUrl, duration }`.
   */
  isPotentialAdMedia({ url, contentType, contentLength, pageUrl, sourceUrl, duration }) {
    if (!url) return false;
    const lower = String(url).toLowerCase();

    // Explicit ad / VAST / nuclear host patterns always take priority
    const mediaHost = this._extractHost(url);
    if (this._isNuclearOrFakeHost(mediaHost)) return true;

    if (AD_MEDIA_PATTERNS.some((p) => p.test(url))) return true;
    if (VAST_VMAP_PATTERNS.some((p) => p.test(url))) return true;

    // Never flag genuine streaming segments, CENC init fragments, or DASH byte-range chunks as ads via size heuristics
    if (RE_SEGMENT_OR_CENC.test(url) || RE_BYTE_RANGE_CHUNK.test(url)) return false;

    // Consult Ghostery engine across media/xhr/other using real initiator URL
    const effectiveSource = sourceUrl || pageUrl || '';
    if (this.playwrightBlocker && Request) {
      for (const reqType of ['media', 'xmlhttprequest', 'other']) {
        try {
          const req = Request.fromRawDetails({
            url,
            sourceUrl: effectiveSource || url,
            type: reqType,
          });
          const res = this.playwrightBlocker.match(req);
          if (res.match || res.redirect) return true;
        } catch { /* non-fatal */ }
      }
    }

    const isManifest = RE_MANIFEST.test(lower);
    const mediaBase = this._getBaseDomain(mediaHost);
    const pageBase = pageUrl ? this._getBaseDomain(this._extractHost(pageUrl)) : '';
    const isSameBaseDomain = !!(pageBase && mediaBase && mediaBase === pageBase);

    // Short-duration HTMLMediaElement source (< 35s) when not a manifest is strongly indicative of pre-roll
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0 && duration < 35 && !isManifest) {
      return true;
    }

    // Small direct binary files (< 5 MB cross-origin MP4, or < 1.5 MB regardless) are typically ads/bumpers
    if (typeof contentLength === 'number' && contentLength > 0 && !isManifest && RE_MEDIA_BINARY.test(lower)) {
      if (contentLength < 1.5 * 1024 * 1024) return true;
      if (!isSameBaseDomain && contentLength < 5.5 * 1024 * 1024 && !RE_RESOLUTION.test(url)) return true;
    }

    return false;
  }

  /**
   * Strip known analytics/tracking query parameters from a URL.
   * SAFE: Never touches CDN auth signatures (`token`, `sig`, `expires`, `key`, `hdnts`, `Policy`, `Signature`, etc.).
   */
  stripTrackingParams(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
    try {
      const parsed = new URL(rawUrl);
      const TRACKING_PARAMS = new Set([
        'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
        'utm_id', 'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic',
        'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid',
        'msclkid', 'twclid', 'li_fat_id', 'mc_cid', 'mc_eid',
        'yclid', '_openstat', 'rb_clickid', 's_cid',
        'igshid', 'igsh', 'si',
        '_hsenc', '_hsmi', 'hsCtaTracking',
        'mkt_tok', 'vero_id', 'oly_enc_id', 'oly_anon_id',
        '__s', 'wickedid', 'irclickid', 'clickid', 'subid', 'aff_id',
      ]);

      let changed = false;
      for (const key of Array.from(parsed.searchParams.keys())) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) {
          parsed.searchParams.delete(key);
          changed = true;
        }
      }
      return changed ? parsed.toString() : rawUrl;
    } catch {
      return rawUrl;
    }
  }

  /* ── Private helpers ───────────────────────────────────────────────── */

  _extractHost(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  _getBaseDomain(hostname) {
    if (!hostname) return '';
    const parts = hostname.split('.');
    return parts.length >= 2 ? parts.slice(-2).join('.') : hostname;
  }

  _isNuclearOrFakeHost(hostname) {
    if (!hostname) return false;
    for (const d of NUCLEAR_BLOCK_DOMAINS) {
      if (hostname === d || hostname.endsWith('.' + d)) return true;
    }
    for (const d of FAKE_MEDIA_DOMAINS) {
      if (hostname === d || hostname.endsWith('.' + d)) return true;
    }
    return false;
  }

  _getBundledListPath() {
    for (const dir of resolveAdblockAssetDirs()) {
      const p = path.join(dir, 'bundled-filters.txt');
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  _getBundledEnginePath() {
    for (const dir of resolveAdblockAssetDirs()) {
      const p = path.join(dir, `pw-engine-v${ENGINE_VERSION}.bin`);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  async _doInitialize() {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      this._cleanOldCaches();
      this._resourcesText = loadBundledResourcesText(this.cacheDir);

      let combined = null;

      // 1a. Try serialized engine cache in userData (fastest)
      try {
        if (PlaywrightBlocker && fs.existsSync(this.pwEnginePath)) {
          const data = await fs.promises.readFile(this.pwEnginePath);
          this.playwrightBlocker = PlaywrightBlocker.deserialize(data);
          this._ensureEngineResources(this.playwrightBlocker);
          console.log('[AdBlock] Loaded engine from serialized cache (instant)');
          try {
            if (fs.existsSync(this.combinedListPath)) {
              this._combinedFilters = await fs.promises.readFile(this.combinedListPath, 'utf-8');
            }
          } catch { /* non-fatal */ }
          this.initialized = true;
          this._scheduleBackgroundRefresh();
          return;
        }
      } catch {
        this.playwrightBlocker = null;
      }

      // 1b. Try bundled serialized engine shipped with the app
      try {
        const bundledEnginePath = this._getBundledEnginePath();
        if (PlaywrightBlocker && bundledEnginePath && fs.existsSync(bundledEnginePath)) {
          const data = await fs.promises.readFile(bundledEnginePath);
          this.playwrightBlocker = PlaywrightBlocker.deserialize(data);
          this._ensureEngineResources(this.playwrightBlocker);
          console.log(`[AdBlock] Loaded engine from bundled serialized cache: ${bundledEnginePath}`);
          fs.promises.writeFile(this.pwEnginePath, data).catch(() => { });

          const bundledTxtPath = this._getBundledListPath();
          if (bundledTxtPath && fs.existsSync(bundledTxtPath)) {
            try {
              const combinedText = await fs.promises.readFile(bundledTxtPath, 'utf-8');
              this._combinedFilters = combinedText + '\n' + CUSTOM_FILTER_RULES;
              fs.promises.writeFile(this.combinedListPath, this._combinedFilters).catch(() => { });
            } catch { /* non-fatal */ }
          }

          this.initialized = true;
          this._scheduleBackgroundRefresh();
          return;
        }
      } catch (err) {
        console.warn('[AdBlock] Failed to load bundled serialized engine:', err.message);
        this.playwrightBlocker = null;
      }

      // 1c. Try appData combined text cache
      try {
        if (fs.existsSync(this.combinedListPath)) {
          combined = await fs.promises.readFile(this.combinedListPath, 'utf-8');
          if (combined.length > 10000) {
            console.log('[AdBlock] Loading from appData text cache');
          } else {
            combined = null;
          }
        }
      } catch { combined = null; }

      // 1d. Try bundled filter list
      if (!combined) {
        const bundledPath = this._getBundledListPath();
        if (bundledPath) {
          try {
            combined = await fs.promises.readFile(bundledPath, 'utf-8');
            console.log(`[AdBlock] Loading from bundled filter list: ${bundledPath}`);
            fs.promises.writeFile(this.combinedListPath, combined).catch(() => { });
          } catch (err) {
            console.warn('[AdBlock] Failed to read bundled filters:', err.message);
          }
        }
      }

      // 2. Parse combined text into engine with normalized AdGuard rules + resources
      if (combined) {
        const fullText = combined + '\n' + CUSTOM_FILTER_RULES;
        this._combinedFilters = fullText;
        this.playwrightBlocker = this._parseEngine(PlaywrightBlocker, fullText, {
          loadCosmeticFilters: true,
        });

        if (this.playwrightBlocker) {
          fs.promises.writeFile(this.pwEnginePath, this.playwrightBlocker.serialize())
            .then(() => console.log('[AdBlock] Engine serialized to cache for next launch'))
            .catch(err => console.warn('[AdBlock] Failed to cache engine:', err.message));
        }

        const filterCount = combined.split('\n').filter(l => l.trim() && !l.startsWith('!')).length;
        console.log(`[AdBlock] Engine initialized — ~${filterCount} rules + AdGuard resources`);
      } else {
        console.warn('[AdBlock] No local filters available, falling back to prebuilt EasyList');
        try {
          this.playwrightBlocker = PlaywrightBlocker ? await PlaywrightBlocker.fromPrebuiltAdsAndTracking(safeFetch, {
            path: this.pwEnginePath,
            read: fs.promises.readFile,
            write: fs.promises.writeFile,
          }) : null;
          this._ensureEngineResources(this.playwrightBlocker);
        } catch (err) {
          console.warn('[AdBlock] Prebuilt fallback failed:', err.message);
          this.playwrightBlocker = null;
        }
      }

      this.initialized = true;
      this._scheduleBackgroundRefresh();
    } catch (err) {
      console.error('[AdBlock] Initialization error (non-fatal):', err.message);
      this.initialized = true;
    }
  }

  _scheduleBackgroundRefresh() {
    if (this._bgRefreshing) return;
    setTimeout(async () => {
      try {
        let isStale = true;
        if (fs.existsSync(this.combinedListPath)) {
          const stat = await fs.promises.stat(this.combinedListPath);
          isStale = (Date.now() - stat.mtimeMs) > CACHE_TTL_MS;
        }
        if (!isStale) return;

        this._bgRefreshing = true;
        console.log('[AdBlock] Background: Refreshing filter lists...');
        await this._downloadAndRefresh();
      } catch (err) {
        console.warn('[AdBlock] Background refresh failed (non-fatal):', err.message);
      } finally {
        this._bgRefreshing = false;
      }
    }, 30000);
  }

  async _downloadAndRefresh() {
    const results = await Promise.allSettled(
      FILTER_LIST_URLS.map(async (url) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await safeFetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return await res.text();
        } finally {
          clearTimeout(timer);
        }
      })
    );

    const listTexts = results
      .filter(r => r.status === 'fulfilled')
      .map(r => r.value)
      .filter(t => {
        if (t.length === 0) return false;
        const firstLines = t.substring(0, 500).trimStart();
        return (
          firstLines.startsWith('!') ||
          firstLines.startsWith('[Adblock') ||
          firstLines.startsWith('||') ||
          firstLines.startsWith('@@') ||
          /^[a-z0-9.*|@!#$]/.test(firstLines)
        );
      });

    if (listTexts.length < 3) {
      console.warn('[AdBlock] Background refresh: too few lists downloaded, keeping current engine');
      return;
    }

    // Refresh uBO/AdGuard resources bundle too when online
    if (typeof fetchResources === 'function') {
      try {
        const rawUboResources = await fetchResources(safeFetch);
        const merged = buildMergedResourcesJson(rawUboResources);
        if (merged) {
          this._resourcesText = merged;
          await fs.promises.writeFile(this.resourcesJsonPath, merged).catch(() => { });
        }
      } catch { /* keep bundled resources */ }
    }

    console.log(`[AdBlock] Background: Downloaded ${listTexts.length}/${FILTER_LIST_URLS.length} lists`);

    const combined = listTexts.join('\n') + '\n' + CUSTOM_FILTER_RULES;
    await fs.promises.writeFile(this.combinedListPath, combined).catch(() => { });

    const newBlocker = this._parseEngine(PlaywrightBlocker, combined, {
      loadCosmeticFilters: true,
    });

    this.playwrightBlocker = newBlocker;
    this._combinedFilters = combined;

    if (newBlocker) {
      await fs.promises.writeFile(this.pwEnginePath, newBlocker.serialize()).catch(() => { });
    }

    const filterCount = combined.split('\n').filter(l => l.trim() && !l.startsWith('!')).length;
    console.log(`[AdBlock] Background refresh complete — ~${filterCount} rules hot-swapped`);
  }

  _cleanOldCaches() {
    try {
      const files = fs.readdirSync(this.cacheDir);
      const currentSuffix = `v${ENGINE_VERSION}`;
      for (const file of files) {
        if (
          (file.startsWith('pw-engine-') || file.startsWith('el-engine-') || file.startsWith('combined-')) &&
          !file.includes(currentSuffix)
        ) {
          try {
            fs.unlinkSync(path.join(this.cacheDir, file));
            console.log(`[AdBlock] Cleaned old cache: ${file}`);
          } catch { /* non-fatal */ }
        }
      }
      const legacyEngine = path.join(this.cacheDir, 'engine.bin');
      if (fs.existsSync(legacyEngine)) {
        try { fs.unlinkSync(legacyEngine); } catch { }
      }
    } catch { /* non-fatal */ }
  }
}

AdBlockManager.ENGINE_VERSION = ENGINE_VERSION;
AdBlockManager.CUSTOM_FILTER_RULES = CUSTOM_FILTER_RULES;
AdBlockManager.FAKE_MEDIA_DOMAINS = FAKE_MEDIA_DOMAINS;
AdBlockManager.NUCLEAR_BLOCK_DOMAINS = NUCLEAR_BLOCK_DOMAINS;
AdBlockManager.AD_MEDIA_PATTERNS = AD_MEDIA_PATTERNS;
AdBlockManager.VAST_VMAP_PATTERNS = VAST_VMAP_PATTERNS;
AdBlockManager.normalizeFilterListText = normalizeFilterListText;

module.exports = AdBlockManager;
