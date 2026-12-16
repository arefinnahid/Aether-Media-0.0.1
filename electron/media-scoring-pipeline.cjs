'use strict';

/**
 * Production-grade 5-stage media candidate scoring, quarantine, clustering,
 * and preflight verification pipeline.
 *
 * Designed to eliminate stub/anti-hotlink captures (e.g. `static.website.com/na.mp4`),
 * pre-rolls, hover/preview loops, and single-cluster lock-in on wrong URLs.
 */

const RE_M3U8 = /\.m3u8(?:\/)?(?:$|\?|#)/i;
const RE_MASTER_M3U8 = /(?:master|playlist)[-_.]?\w*\.m3u8(?:$|\?|#)/i;
const RE_INDEX_M3U8 = /index[-_]?\w*\.m3u8(?:$|\?|#)/i;
const RE_MPD = /\.mpd(?:\/)?(?:$|\?|#)/i;
const RE_MP4 = /\.mp4(?:\/)?(?:$|\?|#)/i;
const RE_WEBM = /\.webm(?:\/)?(?:$|\?|#)/i;
const RE_MEDIA_EXT = /\.(m3u8|mpd|mp4|webm|mkv|mov|avi|flv|ts|m4s|m4v)(?:\/)?(?:$|\?|#)/i;
const RE_SEGMENT_M3U8 = /seg[-_]?\d+\.m3u8|chunk[-_]?\d+\.m3u8/i;

// Stub / error / anti-hotlink / placeholder slates
const RE_EXACT_SHORT_STUB = /\/(?:na|n_a)(?:[-_.](?:\d{3,4}[pi]?|hd|sd|lq|hq))?\.(?:mp4|webm|mkv|mov|m4v|ts|m3u8|mpd)(?:\/|$)/i;
const RE_STUB_OR_ERROR_MEDIA = /(?:^|[\/_\-.])(?:unavailable|not[-_]?available|novideo|no[-_]?video|hotlink|anti[-_]?hotlink|blocked|removed|deleted|missing|dmca|geo[-_]?blocked|error[-_]?video|error[-_]?slate|access[-_]?denied|forbidden|blank|black[_\-]screen|placeholder|dummy)(?:[\/_\-.]|$)/i;
const RE_PREVIEW_PATH = /\/(?:pics|gifs|thumbs?|thumbnails?|previews?|posters?|storyboards?|sprites?|images?|avatars?|covers?|banners?|icons?|screenshots?)[\/_]/i;
const RE_PREVIEW_FILENAME = /(?:^|[\/_\-.])(?:thumb|preview|poster|small|mini|tiny|gif|sprite|placeholder|loading|sample_thumb|hover|black[_\-]screen|blank|dummy|teaser|trailer)[_\-.\d]*\.(?:mp4|webm|mkv)/i;
const RE_STATIC_SUBDOMAIN = /^(?:static|assets?|img|images?|thumbs?|thumbnails?|media-static|s\d*)\d*\./i;
const RE_CDN_MEDIA_HOST = /^(?:cdn|vcdn|gcdn|vid|video|hls|edge|stream|media|cache|dl)[-\d.]*\./i;

const STANDARD_RESOLUTIONS = [144, 240, 360, 480, 540, 576, 720, 1080, 1440, 2160, 4320];

function isValidResolution(n) {
  if (!Number.isFinite(n) || n < 100 || n > 5000) return false;
  if (n >= 1900 && n <= 2099) return false;
  return STANDARD_RESOLUTIONS.some((std) => Math.abs(n - std) <= 40);
}

/**
 * Parse ISO-8601 duration (`PT21M44S`, `PT1H2M3S`, `P0DT0H1M5S`) or numeric seconds into seconds.
 * @param {string|number|null|undefined} raw
 * @returns {number}
 */
function parseDurationSeconds(raw) {
  if (raw == null || raw === '') return 0;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }
  const text = String(raw).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const n = parseFloat(text);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  }
  const iso = text.match(/^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (iso && (iso[1] || iso[2] || iso[3])) {
    const h = parseInt(iso[1] || '0', 10);
    const m = parseInt(iso[2] || '0', 10);
    const s = parseFloat(iso[3] || '0');
    const total = h * 3600 + m * 60 + s;
    return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
  }
  const hms = text.match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (hms) {
    const h = parseInt(hms[1] || '0', 10);
    const m = parseInt(hms[2] || '0', 10);
    const s = parseInt(hms[3] || '0', 10);
    return h * 3600 + m * 60 + s;
  }
  return 0;
}

/**
 * Extract concrete pixel height hint from a URL.
 * @param {string} url
 * @returns {number}
 */
function extractResolutionHint(url) {
  const value = String(url || '');
  if (!value || /multi=/i.test(value)) return 0;

  let m = value.match(/(?:^|[\/_.\-=&?])(\d{3,4})[pi](?:[\/_.\-&?#]|$)/i);
  if (m) {
    const num = parseInt(m[1], 10);
    if (isValidResolution(num)) return num;
  }
  m = value.match(/(?:^|[\/_.\-])\d{3,4}x(\d{3,4})(?:[\/_.\-]|$)/i);
  if (m) {
    const num = parseInt(m[1], 10);
    if (isValidResolution(num)) return num;
  }
  m = value.match(/(?:quality|res|resolution|height|label)=(\d{3,4})p?/i);
  if (m) {
    const num = parseInt(m[1], 10);
    if (isValidResolution(num)) return num;
  }
  return 0;
}

function getHostname(rawUrl) {
  try {
    return new URL(String(rawUrl || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isStaticAssetHost(hostname) {
  return Boolean(hostname) && RE_STATIC_SUBDOMAIN.test(hostname);
}

function isStubOrErrorUrl(rawUrl) {
  const str = String(rawUrl || '').trim();
  if (!str) return false;
  try {
    const u = new URL(str);
    const pathname = decodeURIComponent(u.pathname || '');
    if (RE_EXACT_SHORT_STUB.test(pathname) || RE_STUB_OR_ERROR_MEDIA.test(pathname)) return true;
  } catch {
    if (RE_EXACT_SHORT_STUB.test(str) || RE_STUB_OR_ERROR_MEDIA.test(str)) return true;
  }
  return false;
}

const GENERIC_CLUSTER_TOKENS = new Set([
  'master', 'master.m3u8', 'index', 'index.m3u8', 'playlist', 'playlist.m3u8', 'manifest', 'manifest.mpd',
  'index-v1-a1', 'index-v1-a1.m3u8', 'video', 'videos', 'media', 'stream', 'dload', 'download', 'static',
  'hls', 'dash', 'mp4', 'webm', 'm3u8', 'mpd', 'av1', 'h264', 'h265', 'aac', 'audio', 'init',
  'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'srv1', 'srv2', 'srv3', 'srv4', 'srv5', 'srv6',
  'website', 'www.website.com', 'urlset', 'thumb', 'thumbs', 'thumbs2', 'thumbs4',
]);

function extractMeaningfulAssetIds(rawUrl) {
  const ids = new Set();
  const str = String(rawUrl || '').trim();
  if (!str) return ids;
  let pathname = str;
  try {
    const parsed = new URL(str);
    pathname = decodeURIComponent(parsed.pathname || '');
  } catch { }

  // 1. Numeric media IDs (6-12 digits) from pathname (avoids IP octets & epoch query expiry)
  const digitRe = /(?:^|\D)(\d{6,11})(?!\d)/g;
  let m;
  while ((m = digitRe.exec(pathname)) !== null) {
    ids.add(m[1]);
  }

  // 2. Meaningful alphanumeric tokens / hashes from pathname segments
  const cleanSegments = pathname.split('/').filter(Boolean);
  for (const seg of cleanSegments) {
    const lower = seg.toLowerCase();
    if (GENERIC_CLUSTER_TOKENS.has(lower)) continue;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(seg)) continue;
    if (/^\d{3,4}[pi]?(?:-av1)?\.(?:mp4|m3u8|mpd|webm)$/i.test(seg)) continue;
    // Strip multi= urlset resolution suffix if present (keep prefix asset ID)
    const stripped = seg.replace(/[-_,]?(?:144p|240p|360p|480p|540p|720p|1080p|1440p|2160p|av1|h264|\.mp4|\.urlset|\.m3u8|\.mpd)/gi, '').replace(/^[-_.]+|[-_.]+$/g, '');
    if (stripped && stripped.length >= 6 && !GENERIC_CLUSTER_TOKENS.has(stripped.toLowerCase())) {
      ids.add(stripped);
    }
    if (seg.length >= 8 && !GENERIC_CLUSTER_TOKENS.has(lower) && !/^(?:index|master|playlist)/i.test(lower)) {
      ids.add(seg);
    }
  }
  return ids;
}

/**
 * Evaluate and classify a captured media URL using bounded orthogonal feature scoring.
 *
 * @param {string} url
 * @param {object} [context={}]
 * @param {object} [helpers={}]
 * @returns {{ score: number, tier: 'eligible'|'quarantined'|'rejected', res: number, isManifest: boolean, isStub: boolean, isPreview: boolean, flags: string[], breakdown: object }}
 */
function evaluateMediaCandidate(url, context = {}, helpers = {}) {
  const rawUrl = String(url || '').trim();
  const lower = rawUrl.toLowerCase();
  const hostname = getHostname(rawUrl);
  const pageExpectation = helpers.pageExpectation || context.pageExpectation || {};
  const expectedDurationSec = Number(pageExpectation.expectedDurationSec || context.expectedDurationSec || 0);

  const isAd = Boolean(
    context.isAd ||
    helpers.isLikelyAdUrl?.(rawUrl) ||
    helpers.isAdMedia?.(rawUrl, context)
  );
  const isSegment = Boolean(helpers.isLikelySegment?.(rawUrl));
  const isTemplate = Boolean(
    helpers.isTemplateMediaUrl?.(rawUrl) ||
    helpers.isTemplatePlaceholderMp4Url?.(rawUrl)
  );

  if (!rawUrl || isAd || isTemplate || (isSegment && !String(context.source || '').includes('json-dash'))) {
    return {
      score: -1000,
      tier: 'rejected',
      res: 0,
      isManifest: false,
      isStub: false,
      isPreview: false,
      flags: [isAd ? 'ad' : isSegment ? 'segment' : 'template'],
      breakdown: {},
    };
  }

  const isManifest = RE_M3U8.test(lower) || RE_MPD.test(lower);
  const isPreview = Boolean(
    context.isPreview ||
    helpers.isLikelyPreviewMedia?.(rawUrl) ||
    RE_PREVIEW_PATH.test(lower) ||
    RE_PREVIEW_FILENAME.test(lower) ||
    /(?:preview|sample|trailer|teaser|thumb|black[_\-]screen|dummy|blank)/i.test(lower)
  );
  const isStub = isStubOrErrorUrl(rawUrl);
  const isStaticHost = isStaticAssetHost(hostname);
  const res = Number(context.declaredRes || extractResolutionHint(rawUrl) || 0);

  const flags = [];
  const breakdown = {
    fmt: 0,
    res: 0,
    dur: 0,
    sizeBps: 0,
    identity: 0,
    dom: 0,
    penalty: 0,
  };

  // 1. Format & Manifest strength
  const multiMatch = lower.match(/multi=(.*?)(?:\/|$)/);
  const multiResCount = multiMatch ? [...multiMatch[1].matchAll(/(\d{3,4})p/g)].length : 0;
  if (RE_MASTER_M3U8.test(lower)) breakdown.fmt = 24;
  else if (multiResCount >= 3) breakdown.fmt = 25;
  else if (RE_INDEX_M3U8.test(lower)) breakdown.fmt = 20;
  else if (/manifest\.mpd/i.test(lower)) breakdown.fmt = 22;
  else if (RE_M3U8.test(lower) || RE_MPD.test(lower)) breakdown.fmt = 17;
  else if (RE_MP4.test(lower)) breakdown.fmt = 12;
  else if (RE_WEBM.test(lower)) breakdown.fmt = 8;
  else if (RE_MEDIA_EXT.test(lower)) breakdown.fmt = 6;
  if (/\/(?:hls|m3u8s?|dash)\//i.test(lower)) breakdown.fmt += 3;
  if (/(?:^|[\/_\-.,])(?:av1|av01)(?:[\/_\-.,]|$)/i.test(lower)) breakdown.fmt -= 2;

  // 2. Resolution hint (bounded)
  if (res >= 2000) breakdown.res = isManifest ? 22 : 18;
  else if (res >= 1000) breakdown.res = isManifest ? 17 : 14;
  else if (res >= 700) breakdown.res = isManifest ? 12 : 9;
  else if (res >= 400) breakdown.res = isManifest ? 6 : 4;

  // 3. Duration consistency against page ground truth
  const candidateDuration = Number(context.probedDuration || context.videoDuration || 0);
  let durationMismatch = false;
  let shortClip = false;
  let durationConfirmed = false;

  if (expectedDurationSec > 0 && candidateDuration > 0) {
    const ratio = candidateDuration / expectedDurationSec;
    if (ratio >= 0.80 && ratio <= 1.25) {
      breakdown.dur = 35;
      durationConfirmed = true;
      flags.push('dur-match');
    } else if (ratio >= 0.50 && ratio < 0.80) {
      breakdown.dur = 12;
      flags.push('dur-partial');
    } else if (ratio < 0.25 || (candidateDuration < 75 && expectedDurationSec >= 180)) {
      breakdown.dur = -60;
      durationMismatch = true;
      flags.push(`dur-mismatch(${candidateDuration}s/${expectedDurationSec}s)`);
    }
  } else if (!isManifest && candidateDuration > 0 && candidateDuration < 35) {
    breakdown.dur = -45;
    shortClip = true;
    flags.push(`short-clip(${candidateDuration}s)`);
  }

  // 4. Size & bitrate density authenticity check
  const size = Number(context.probedBytes || context.contentLength || 0);
  let lowBitrateSlate = false;
  if (size > 0 && candidateDuration >= 25 && !isManifest) {
    const kbps = (size * 8) / (candidateDuration * 1000);
    if (kbps < 260) {
      breakdown.sizeBps -= 45;
      lowBitrateSlate = true;
      flags.push(`low-bitrate(${Math.round(kbps)}kbps)`);
    } else if (kbps >= 1500) {
      breakdown.sizeBps += 14;
    } else if (kbps >= 700) {
      breakdown.sizeBps += 8;
    }
  }
  if (size > 25_000_000) breakdown.sizeBps += 18;
  else if (size > 10_000_000) breakdown.sizeBps += 12;
  else if (size > 1_500_000) breakdown.sizeBps += 5;
  else if (size > 0 && size < 150_000 && !isManifest) {
    breakdown.sizeBps -= 35;
    flags.push('tiny-file');
  }

  // 5. Identity, origin, and CDN distinction
  const sharedIds = Number(context.sharedPageMediaIds || 0);
  const hasIdMatch = Boolean(context.isCurrentPageMedia || sharedIds > 0);
  if (hasIdMatch) breakdown.identity += 18;
  if (context.source === 'site-declared' || context.source === 'json-dash-scan') breakdown.identity += 16;
  else if (context.fromApiJson || context.fromStructuredData || context.fromPreloadLink) breakdown.identity += 12;
  if (context.confirmedByContentType) breakdown.identity += 10;

  const isCdnHost = Boolean(helpers.isCdnHostname?.(hostname) || RE_CDN_MEDIA_HOST.test(hostname));
  if (isStaticHost && !hasIdMatch && !durationConfirmed) {
    breakdown.identity -= 30;
    flags.push('static-host-unmatched');
  } else {
    if (context.sameSiteAsPage || context.hasBrandAffinity) breakdown.identity += 10;
    else if (context.fuzzySiteMatch) breakdown.identity += 5;
    if (isCdnHost) breakdown.identity += 8;
  }

  if (context.fromOffPageNavigation) {
    breakdown.identity -= 55;
    flags.push('off-page-navigation');
  }

  if (/\/(?:dload|dl)\//i.test(lower)) {
    breakdown.identity -= 8;
    flags.push('download-gate');
  }

  if (context.isForeignFeedMedia && !context.hasBrandAffinity && !hasIdMatch) {
    breakdown.identity -= isManifest ? 6 : 24;
    flags.push('foreign-feed');
  }

  // 6. Validated DOM / active playback bonus (never blindly overrides duration/stub checks)
  const isLoopBanner = Boolean(context.videoLoop && context.videoMuted && !hasIdMatch);
  const tinyElement = Boolean(context.videoWidth > 0 && context.videoWidth < 260);
  const isUnhealthyPlayback = isStub || isPreview || durationMismatch || lowBitrateSlate || isLoopBanner || tinyElement || isStaticHost && !hasIdMatch && !durationConfirmed;

  if ((context.fromVideoElement || context.observedAsCurrentPlayback) && !isUnhealthyPlayback) {
    breakdown.dom += 18;
    if (context.fromVideoElement && context.observedAsCurrentPlayback) breakdown.dom += 6;
  } else if (isLoopBanner || tinyElement) {
    breakdown.dom -= 35;
    flags.push(isLoopBanner ? 'loop-banner' : 'tiny-video-el');
  }

  // 7. Penalties for stubs, previews, unverified regex text scans, or page URL collisions
  if (isStub) {
    breakdown.penalty -= 120;
    flags.push('stub-or-error-url');
  }
  if (isPreview) {
    breakdown.penalty -= 100;
    flags.push('preview');
  }
  if (RE_SEGMENT_M3U8.test(lower) && !RE_MASTER_M3U8.test(lower)) {
    breakdown.penalty -= 15;
  }
  if (
    context.isExactPageUrl &&
    !RE_MEDIA_EXT.test(lower) &&
    !context.fromVideoElement &&
    !context.fromMediaResource &&
    !context.confirmedByContentType
  ) {
    breakdown.penalty -= 120;
    flags.push('page-url');
  }

  const isUnverifiedScan =
    !context.fromVideoElement &&
    !context.fromMediaResource &&
    !context.confirmedByContentType &&
    !context.fromStructuredData &&
    !context.fromApiJson &&
    size === 0 &&
    !context.fromDownloadLink &&
    !context.fromPreloadLink &&
    context.source !== 'site-declared';
  if (isUnverifiedScan) {
    breakdown.penalty -= 20;
    flags.push('unverified-scan');
  }

  let totalScore =
    breakdown.fmt +
    breakdown.res +
    breakdown.dur +
    breakdown.sizeBps +
    breakdown.identity +
    breakdown.dom +
    breakdown.penalty;

  if (context.source === 'site-declared' && !isStub && !isPreview && !durationMismatch && totalScore < 20) {
    totalScore = 20;
  }

  const shouldQuarantine =
    isStub ||
    isPreview ||
    durationMismatch ||
    shortClip ||
    lowBitrateSlate ||
    isLoopBanner ||
    tinyElement ||
    (isStaticHost && !hasIdMatch && !durationConfirmed && size < 3_000_000);

  return {
    score: Math.round(totalScore),
    tier: shouldQuarantine ? 'quarantined' : 'eligible',
    res,
    isManifest,
    isStub,
    isPreview,
    flags,
    breakdown,
  };
}

/**
 * Derive a clustering key grouping renditions of the same logical video asset.
 * @param {string} url
 * @param {object} [helpers={}]
 * @returns {{ clusterKey: string, slugs: Set<string>, origin: string, dir: string }}
 */
function deriveClusterIdentity(url, helpers = {}) {
  const rawSlugs = extractMeaningfulAssetIds(url);
  const slugs = new Set();
  for (const s of rawSlugs) {
    if (!GENERIC_CLUSTER_TOKENS.has(String(s).toLowerCase())) {
      slugs.add(s);
    }
  }
  let origin = '';
  let dir = '';
  try {
    const parsed = new URL(String(url || ''));
    origin = parsed.origin.toLowerCase();
    dir = parsed.pathname.substring(0, parsed.pathname.lastIndexOf('/'));
  } catch { }

  // Prefer shared numeric/hash asset ID or origin+dir
  const strongIds = Array.from(slugs).filter((s) => /^\d{6,11}$/.test(s) || /^[a-zA-Z0-9_-]{8,}$/.test(s));
  const idPart = strongIds.sort().slice(0, 2).join('+');
  const clusterKey = idPart ? `id:${idPart}` : `dir:${origin}${dir}`;
  return { clusterKey, slugs, origin, dir };
}

/**
 * Group scored items into coherent Stream Clusters and rank holistically.
 * Quarantined clusters never beat Eligible clusters, and runner-up clusters are preserved for fallback.
 *
 * @param {Array<{ url: string, score: number, tier?: string, res?: number, isManifest?: boolean, context?: object, flags?: string[] }>} evaluatedItems
 * @param {object} [helpers={}]
 */
function clusterAndRankCandidates(evaluatedItems, helpers = {}) {
  const nonRejected = evaluatedItems.filter((item) => item && item.tier !== 'rejected');
  if (nonRejected.length === 0) {
    return { orderedClusters: [], winningCluster: null, allSorted: [] };
  }

  const clusters = [];

  for (const item of nonRejected) {
    const id = deriveClusterIdentity(item.url, helpers);
    let targetCluster = null;

    for (const c of clusters) {
      let overlap = false;
      for (const s of id.slugs) {
        if (c.slugs.has(s) && s.length >= 6) {
          overlap = true;
          break;
        }
      }
      if (!overlap && c.origin && id.origin === c.origin && c.dir && id.dir === c.dir) {
        overlap = true;
      }
      if (overlap) {
        targetCluster = c;
        break;
      }
    }

    if (!targetCluster) {
      targetCluster = {
        key: id.clusterKey,
        origin: id.origin,
        dir: id.dir,
        slugs: new Set(id.slugs),
        items: [],
      };
      clusters.push(targetCluster);
    } else {
      for (const s of id.slugs) targetCluster.slugs.add(s);
    }
    targetCluster.items.push(item);
  }

  for (const c of clusters) {
    c.items.sort((a, b) => b.score - a.score);
    const eligibleItems = c.items.filter((i) => i.tier === 'eligible');
    c.isEligible = eligibleItems.length > 0;
    const pool = c.isEligible ? eligibleItems : c.items;

    const distinctRes = new Set(pool.map((i) => Number(i.res || extractResolutionHint(i.url) || 0)).filter((r) => r > 0));
    const hasMultiManifest = pool.some((i) => /multi=|master/i.test(i.url) && i.isManifest);
    const hasSiteDeclared = pool.some((i) => i.context?.source === 'site-declared');
    const maxItemScore = pool[0]?.score ?? -1000;

    let ladderBonus = 0;
    if (distinctRes.size >= 3 || hasMultiManifest) ladderBonus = 22;
    else if (distinctRes.size === 2) ladderBonus = 12;
    if (hasSiteDeclared) ladderBonus += 10;

    c.clusterScore = maxItemScore + ladderBonus;
    c.representative = pool[0];
    c.distinctResCount = distinctRes.size;
  }

  clusters.sort((a, b) => {
    if (a.isEligible !== b.isEligible) return a.isEligible ? -1 : 1;
    return b.clusterScore - a.clusterScore;
  });

  const winningCluster = clusters[0] || null;
  const allSorted = clusters.flatMap((c) => c.items);

  return {
    orderedClusters: clusters,
    winningCluster,
    allSorted,
  };
}

/**
 * Determine whether Playwright capture has enough verified evidence to trigger fast settle,
 * guarding against early lock-in on an unverified stub `<video>` URL.
 *
 * @param {{ score: number, tier: string, isManifest: boolean, flags: string[] }} evalResult
 * @param {object} context
 * @param {object} [pageExpectation={}]
 * @returns {{ allowSettle: boolean, delayMs: number, reason: string }}
 */
function evaluateSettleReadiness(evalResult, context = {}, pageExpectation = {}) {
  if (!evalResult || evalResult.tier === 'rejected') {
    return { allowSettle: false, delayMs: 0, reason: 'rejected' };
  }
  if (evalResult.tier === 'quarantined') {
    // Allow delayed settle ONLY if score isn't deeply negative, wait longer (4.5s) in case real stream is still loading
    return { allowSettle: false, delayMs: 0, reason: `quarantined(${evalResult.flags.join(',')})` };
  }

  const expectedDurationSec = Number(pageExpectation.expectedDurationSec || 0);
  const candidateDuration = Number(context.probedDuration || context.videoDuration || 0);
  const size = Number(context.probedBytes || context.contentLength || 0);
  const hasDurationMatch =
    expectedDurationSec > 0 &&
    candidateDuration > 0 &&
    candidateDuration / expectedDurationSec >= 0.80;

  if (evalResult.score >= 55 && (evalResult.isManifest || hasDurationMatch || size > 15_000_000)) {
    return { allowSettle: true, delayMs: 1200, reason: 'high-conf-verified' };
  }
  if (evalResult.score >= 30) {
    return { allowSettle: true, delayMs: 2500, reason: 'standard-eligible' };
  }
  if (evalResult.score >= 12) {
    return { allowSettle: true, delayMs: 3200, reason: 'low-eligible-wait' };
  }
  return { allowSettle: false, delayMs: 0, reason: 'score-too-low' };
}

/**
 * Parse `#EXTINF` total duration and segment count from an HLS playlist string.
 * @param {string} m3u8Text
 * @returns {{ isMaster: boolean, segmentCount: number, durationSec: number }}
 */
function summarizeM3u8Text(m3u8Text) {
  const text = String(m3u8Text || '');
  if (!text) return { isMaster: false, segmentCount: 0, durationSec: 0 };
  if (text.includes('#EXT-X-STREAM-INF')) {
    return { isMaster: true, segmentCount: 0, durationSec: 0 };
  }
  let durationSec = 0;
  let segmentCount = 0;
  const re = /#EXTINF:\s*(\d+(?:\.\d+)?)/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    durationSec += parseFloat(m[1]) || 0;
    segmentCount += 1;
  }
  return { isMaster: false, segmentCount, durationSec: Math.round(durationSec) };
}

/**
 * Lightweight HTTP preflight probe for ambiguous top-cluster candidates before returning `bestUrl`.
 * Rejects HTTP error pages, stub Content-Length / bitrate slates, or stub HLS durations.
 *
 * @param {object} params
 * @returns {Promise<{ ok: boolean, reason: string, contentLength: number, probedDuration: number }>}
 */
async function preflightCandidateUrl({
  url,
  headers = {},
  fetchFn,
  expectedDurationSec = 0,
  knownDurationSec = 0,
  timeoutMs = 2500,
}) {
  const targetUrl = String(url || '').trim();
  if (!targetUrl || typeof fetchFn !== 'function') {
    return { ok: true, reason: 'skipped', contentLength: 0, probedDuration: 0 };
  }
  if (isStubOrErrorUrl(targetUrl)) {
    return { ok: false, reason: 'stub-url-pattern', contentLength: 0, probedDuration: 0 };
  }

  const isM3u8 = RE_M3U8.test(targetUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const reqHeaders = { ...headers };
    if (!isM3u8) reqHeaders['range'] = 'bytes=0-1';

    const res = await fetchFn(targetUrl, {
      method: 'GET',
      headers: reqHeaders,
      signal: controller.signal,
    });

    if (!res || !res.ok) {
      return {
        ok: false,
        reason: `http-${res?.status || 'fail'}`,
        contentLength: 0,
        probedDuration: 0,
      };
    }

    if (res.url && isStubOrErrorUrl(res.url)) {
      try { await res.body?.cancel?.(); } catch { }
      return {
        ok: false,
        reason: 'redirected-to-stub',
        contentLength: 0,
        probedDuration: 0,
      };
    }

    const ct = String(res.headers?.get?.('content-type') || res.headers?.['content-type'] || '').toLowerCase();
    if (ct.includes('text/html')) {
      return { ok: false, reason: 'html-response', contentLength: 0, probedDuration: 0 };
    }

    if (isM3u8) {
      const text = await res.text().catch(() => '');
      const summary = summarizeM3u8Text(text);
      if (summary.isMaster) {
        return { ok: true, reason: 'master-playlist', contentLength: 0, probedDuration: 0 };
      }
      if (summary.segmentCount === 0) {
        return { ok: false, reason: 'empty-m3u8', contentLength: 0, probedDuration: 0 };
      }
      if (
        expectedDurationSec >= 180 &&
        summary.durationSec > 0 &&
        summary.durationSec / expectedDurationSec < 0.25
      ) {
        return {
          ok: false,
          reason: `hls-duration-mismatch(${summary.durationSec}s/${expectedDurationSec}s)`,
          contentLength: 0,
          probedDuration: summary.durationSec,
        };
      }
      return { ok: true, reason: 'hls-ok', contentLength: 0, probedDuration: summary.durationSec };
    }

    // Parse full byte size from Content-Range (`bytes 0-1/123456`) or Content-Length
    const contentRange = String(res.headers?.get?.('content-range') || res.headers?.['content-range'] || '');
    const crMatch = contentRange.match(/\/(\d+)$/);
    const totalFromRange = crMatch ? parseInt(crMatch[1], 10) : 0;
    const clRaw = parseInt(String(res.headers?.get?.('content-length') || res.headers?.['content-length'] || '0'), 10) || 0;
    const totalBytes = totalFromRange || (res.status === 200 ? clRaw : 0);

    try { await res.body?.cancel?.(); } catch { }

    if (totalBytes > 0 && totalBytes < 100_000) {
      return { ok: false, reason: `tiny-mp4(${totalBytes}B)`, contentLength: totalBytes, probedDuration: 0 };
    }

    const effDuration = knownDurationSec || 0;
    if (totalBytes > 0 && effDuration >= 25) {
      const kbps = (totalBytes * 8) / (effDuration * 1000);
      if (kbps < 260) {
        return {
          ok: false,
          reason: `low-bitrate-slate(${Math.round(kbps)}kbps)`,
          contentLength: totalBytes,
          probedDuration: effDuration,
        };
      }
    }

    return { ok: true, reason: 'mp4-ok', contentLength: totalBytes, probedDuration: effDuration };
  } catch (err) {
    // Timeouts / aborted probe are inconclusive rather than hard rejection
    return { ok: true, reason: `probe-inconclusive(${err?.message || 'err'})`, contentLength: 0, probedDuration: 0 };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  RE_STUB_OR_ERROR_MEDIA,
  RE_STATIC_SUBDOMAIN,
  parseDurationSeconds,
  extractResolutionHint,
  isStaticAssetHost,
  isStubOrErrorUrl,
  evaluateMediaCandidate,
  deriveClusterIdentity,
  clusterAndRankCandidates,
  evaluateSettleReadiness,
  summarizeM3u8Text,
  preflightCandidateUrl,
};
