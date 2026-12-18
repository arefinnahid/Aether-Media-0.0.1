import type { SubtitleTrack } from "../subtitle-utils.ts";
import {
  CLEARKEY_KEY_SYSTEM,
  PLAYREADY_KEY_SYSTEM,
  WIDEVINE_KEY_SYSTEM,
  mergeDrmConfigs,
  normalizeClearKeyHex,
  parseClearKeyInput,
  type DrmSessionConfig,
} from "./drm-config.ts";

export type ShakaStreamFormat = "DASH" | "HLS";

export interface ShakaQualityLevelOption {
  label: string;
  value: string;
  isNativeDashLevel: true;
  levelIndex: number;
  height: number;
  width: number;
  bitrate: number;
  format: ShakaStreamFormat;
}

export interface ShakaAudioTrackOption {
  id: string;
  index: number;
  label: string;
  title: string;
  language: string;
  channelsCount: number;
  audioCodec: string;
  audioId: any;
  audioRoles: string[];
  badges: string[];
  badge: string;
  isDashAudioTrack: true;
}

export interface BuildShakaConfigOptions {
  bufferTarget: number;
  bandwidthCapMbps: number;
  drmKeys?: Record<string, string> | null;
  drmConfig?: DrmSessionConfig | null;
}

/**
 * Builds unified Shaka Player streaming, ABR, manifest, codec preference, and DRM config.
 */
export function buildShakaConfig({
  bufferTarget,
  bandwidthCapMbps,
  drmKeys,
  drmConfig,
}: BuildShakaConfigOptions): Record<string, any> {
  const effectiveBufferTarget = !bufferTarget || bufferTarget <= 0 ? 15 : bufferTarget;
  const maxBandwidthBits = bandwidthCapMbps > 0 ? bandwidthCapMbps * 1_000_000 : Infinity;

  const config: Record<string, any> = {
    streaming: {
      bufferingGoal: effectiveBufferTarget,
      rebufferingGoal: 2,
      bufferBehind: 30,
      gapDetectionThreshold: 0.3,
      gapJumpTimerTime: 0.25,
      gapPadding: 0.01,
      clearDecodingCache: true,
      inaccurateManifestTolerance: 2,
      stallEnabled: true,
      stallThreshold: 1.5,
      stallSkip: 0.25,
      allowMediaSourceRecoveries: true,
      retryParameters: {
        maxAttempts: 5,
        baseDelay: 1000,
        backoffFactor: 2,
        timeout: 30000,
        fuzzFactor: 0.5,
      },
    },
    abr: {
      enabled: true,
      defaultBandwidthEstimate: 20_000_000,
      switchInterval: 3,
      bandwidthUpgradeTarget: 0.85,
      bandwidthDowngradeTarget: 0.95,
      restrictions: {
        maxBandwidth: maxBandwidthBits,
      },
    },
    manifest: {
      dash: {
        ignoreMinBufferTime: true,
        autoCorrectDrift: true,
        enableFastSwitching: true,
      },
      hls: {
        ignoreTextStreamFailures: true,
        ignoreImageStreamFailures: true,
        disableClosedCaptionsDetection: true,
        // Keep timestamp (segments) mode so switching variants with clearBuffer=true
        // places the new rendition at its media PTS instead of appending past the old buffer end.
        sequenceMode: false,
      },
      defaultPresentationDelay: 10,
    },
    preferredVideo: [{ codec: "hvc1" }, { codec: "hev1" }, { codec: "av01" }, { codec: "avc1" }],
    preferredAudio: [{ codec: "mp4a" }, { codec: "opus" }, { codec: "ec-3" }, { codec: "ac-3" }],
  };

  if (drmConfig) {
    const merged = mergeDrmConfigs(
      drmKeys && Object.keys(drmKeys).length > 0
        ? { scheme: "clearkey", clearKeys: parseClearKeyInput(drmKeys) }
        : null,
      drmConfig
    );

    if (merged) {
      const drmBlock: Record<string, any> = {
        delayLicenseRequestUntilPlayed: false,
        parseInbandPsshEnabled: true,
        ignoreDuplicateInitData: true,
        retryParameters: {
          maxAttempts: 5,
          baseDelay: 800,
          backoffFactor: 2,
          timeout: 20000,
          fuzzFactor: 0.4,
        },
      };

      if (merged.clearKeys && Object.keys(merged.clearKeys).length > 0) {
        drmBlock.clearKeys = merged.clearKeys;
      }

      if (merged.servers && Object.keys(merged.servers).length > 0) {
        drmBlock.servers = { ...merged.servers };
      }

      const robustness =
        merged.robustnessTier && merged.robustnessTier !== "auto"
          ? merged.robustnessTier
          : "";
      const persistentStateRequired = merged.persistentState === "required";
      const distinctiveIdentifierRequired = merged.distinctiveIdentifier === "required";

      const hasWidevine =
        merged.scheme === "widevine" || Boolean(merged.servers?.[WIDEVINE_KEY_SYSTEM]);
      const hasPlayReady =
        merged.scheme === "playready" || Boolean(merged.servers?.[PLAYREADY_KEY_SYSTEM]);

      if (hasWidevine) {
        drmBlock.defaultVideoRobustnessForWidevine = robustness || "SW_SECURE_CRYPTO";
        drmBlock.defaultAudioRobustnessForWidevine = robustness || "SW_SECURE_CRYPTO";
      }

      if (hasWidevine || hasPlayReady) {
        const advanced: Record<string, any> = {};
        if (hasWidevine) {
          advanced[WIDEVINE_KEY_SYSTEM] = {
            videoRobustness: [robustness || "SW_SECURE_CRYPTO"],
            audioRobustness: [robustness || "SW_SECURE_CRYPTO"],
            persistentStateRequired,
            distinctiveIdentifierRequired,
            sessionType: persistentStateRequired ? "persistent-license" : "temporary",
          };
        }
        if (hasPlayReady) {
          advanced[PLAYREADY_KEY_SYSTEM] = {
            persistentStateRequired,
            distinctiveIdentifierRequired,
            sessionType: persistentStateRequired ? "persistent-license" : "temporary",
          };
        }
        drmBlock.advanced = advanced;
      }

      if (merged.scheme === "clearkey") {
        drmBlock.preferredKeySystems = [CLEARKEY_KEY_SYSTEM];
      } else if (merged.scheme === "playready") {
        drmBlock.preferredKeySystems = [PLAYREADY_KEY_SYSTEM, WIDEVINE_KEY_SYSTEM, CLEARKEY_KEY_SYSTEM];
      } else if (merged.scheme === "widevine") {
        drmBlock.preferredKeySystems = [WIDEVINE_KEY_SYSTEM, PLAYREADY_KEY_SYSTEM, CLEARKEY_KEY_SYSTEM];
      }

      config.drm = drmBlock;
    }
  } else if (drmKeys && Object.keys(drmKeys).length > 0) {
    config.drm = {
      clearKeys: drmKeys,
      parseInbandPsshEnabled: true,
      ignoreDuplicateInitData: true,
    };
  }

  return config;
}

function hexToBase64Url(hex: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function"
    ? btoa(bin)
    : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Normalizes non-standard plain-JSON `{ kidHex: keyHex }` ClearKey license server responses
 * into W3C ClearKey JWK JSON (`{ keys: [{ kty: "oct", kid, k }] }`) when needed.
 */
export function normalizeClearKeyLicenseResponse(data: ArrayBuffer | Uint8Array): Uint8Array | null {
  if (!data) return null;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 2 || bytes.byteLength > 65536) return null;

  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    return null;
  }

  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return null;

    if (Array.isArray(parsed.keys)) {
      let changed = false;
      const normalizedKeys = parsed.keys.map((entry: any) => {
        if (!entry || typeof entry !== "object") return entry;
        const kidHex = normalizeClearKeyHex(String(entry.kid || ""));
        const kHex = normalizeClearKeyHex(String(entry.k || entry.key || ""));
        if (kidHex && kHex && (/^[0-9a-f-]{32,36}$/i.test(String(entry.kid || "")) || entry.key)) {
          changed = true;
          return {
            kty: "oct",
            kid: hexToBase64Url(kidHex),
            k: hexToBase64Url(kHex),
          };
        }
        return entry;
      });
      if (!changed) return null;
      return new TextEncoder().encode(JSON.stringify({ keys: normalizedKeys, type: parsed.type || "temporary" }));
    }

    const keys: Array<{ kty: string; kid: string; k: string }> = [];
    for (const [rawKid, rawVal] of Object.entries(parsed)) {
      const kidHex = normalizeClearKeyHex(rawKid);
      const keyHex = normalizeClearKeyHex(String(rawVal || ""));
      if (kidHex && keyHex) {
        keys.push({
          kty: "oct",
          kid: hexToBase64Url(kidHex),
          k: hexToBase64Url(keyHex),
        });
      }
    }
    if (keys.length === 0) return null;
    return new TextEncoder().encode(JSON.stringify({ keys, type: "temporary" }));
  } catch {
    return null;
  }
}

/**
 * Resolves the license proxy endpoint URL for Electron (`/proxy`) or Web (`/api/proxy`).
 */
export function buildLicenseProxyUrl(
  licenseUrl: string,
  streamUrl: string,
  isElectronRuntime: boolean
): string {
  const raw = String(licenseUrl || "").trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return raw;
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/(?:api\/)?proxy/i.test(raw) || raw.startsWith("/api/proxy")) {
    return raw;
  }

  let ridPart = "";
  let streamOrigin = "";
  let streamPathname = "";
  let streamHostname = "";
  try {
    const parsedStream = new URL(streamUrl);
    streamOrigin = parsedStream.origin;
    streamPathname = parsedStream.pathname;
    streamHostname = parsedStream.hostname;
    const rid = parsedStream.searchParams.get("rid");
    if (rid) ridPart = `&rid=${encodeURIComponent(rid)}`;
  } catch { }

  if (isElectronRuntime) {
    if (
      (streamHostname === "127.0.0.1" || streamHostname === "localhost") &&
      streamPathname.startsWith("/proxy")
    ) {
      return `${streamOrigin}/proxy?url=${encodeURIComponent(raw)}${ridPart}&license=1`;
    }
    return raw;
  }

  const webOriginPrefix = streamOrigin && streamPathname.startsWith("/api/proxy") ? streamOrigin : "";
  return `${webOriginPrefix}/api/proxy?url=${encodeURIComponent(raw)}${ridPart}&license=1`;
}

/**
 * Ensures proxied MPD manifest URLs include `&drm=clearkey` when ClearKey mode is active,
 * or `&drm=preserve` when Widevine/PlayReady replaces a prior ClearKey URL.
 */
export function applyDrmModeToProxyUrl(url: string, drmConfig?: DrmSessionConfig | null): string {
  if (!url) return url;
  const isProxyUrl = /(?:^|\/)(?:api\/)?proxy(?:\/[^?]*)?\?/i.test(url);
  if (!isProxyUrl) return url;
  const hasClearKeys = Boolean(drmConfig?.clearKeys && Object.keys(drmConfig.clearKeys).length > 0);
  const isClearKey = drmConfig?.scheme === "clearkey" || (hasClearKeys && drmConfig?.scheme !== "widevine" && drmConfig?.scheme !== "playready");
  const targetMode = isClearKey ? "clearkey" : "preserve";
  if (/[?&]drm=/i.test(url)) {
    return url.replace(/([?&]drm=)[^&]*/i, `$1${targetMode}`);
  }
  return isClearKey ? `${url}&drm=clearkey` : url;
}

/**
 * Sniffs raw media segment bytes for MPEG-TS sync bytes (0x47) or ISO BMFF (fMP4) boxes
 * so Shaka's transmuxer receives the accurate MIME type even if an upstream proxy strips/mislabels it.
 */
export function detectSegmentContentType(data: ArrayBuffer, currentContentType = ""): string | null {
  if (!data || data.byteLength < 8) return null;

  const view = new Uint8Array(data, 0, Math.min(12, data.byteLength));
  const ct = String(currentContentType || "").toLowerCase();

  let looksLikeTs = false;
  for (let i = 0; i < Math.min(10, view.length); i++) {
    if (view[i] === 0x47) {
      if (data.byteLength > i + 188) {
        const view2 = new Uint8Array(data, i + 188, 1);
        if (view2[0] === 0x47) {
          looksLikeTs = true;
          break;
        }
      } else {
        looksLikeTs = true;
        break;
      }
    }
  }

  if (looksLikeTs && !ct.includes("mp2t")) {
    return "video/mp2t";
  }

  if (!looksLikeTs && view.length >= 8) {
    const boxType = String.fromCharCode(view[4], view[5], view[6], view[7]);
    if (["ftyp", "styp", "moof", "moov", "mdat", "sidx", "emsg"].includes(boxType)) {
      return "video/mp4";
    }
  }

  return null;
}

/**
 * Returns true when a Shaka variant track carries an audio stream.
 */
export function shakaVariantHasAudio(track: any): boolean {
  if (!track || typeof track !== "object") return false;
  if (typeof track.audioCodec === "string" && track.audioCodec.trim() !== "") return true;
  if (track.audioId !== null && track.audioId !== undefined) return true;
  if (typeof track.audioBandwidth === "number" && track.audioBandwidth > 0) return true;
  if (typeof track.channelsCount === "number" && track.channelsCount > 0) return true;
  if (typeof track.audioMimeType === "string" && track.audioMimeType.trim() !== "") return true;
  return false;
}

/**
 * Picks the highest-resolution (then highest-bitrate) Shaka variant track,
 * preferring tracks that contain audio over video-only variants and honoring
 * an optional bandwidth ceiling in bits/sec.
 */
export function pickHighestShakaVariant(variantTracks: any[], maxBandwidthBits = Infinity): any | null {
  if (!Array.isArray(variantTracks) || variantTracks.length === 0) return null;
  const withAudio = variantTracks.filter(shakaVariantHasAudio);
  const audioPool = withAudio.length > 0 ? withAudio : variantTracks;
  const hasCap = Number.isFinite(maxBandwidthBits) && maxBandwidthBits > 0;
  let pool = audioPool;
  if (hasCap) {
    const withinCap = audioPool.filter((t) => {
      const bw = Number(t?.bandwidth || t?.videoBandwidth || 0);
      return bw <= 0 || bw <= maxBandwidthBits;
    });
    if (withinCap.length > 0) {
      pool = withinCap;
    } else {
      return audioPool.reduce((lowest, candidate) => {
        if (!lowest) return candidate;
        const lowBw = Number(lowest?.bandwidth || lowest?.videoBandwidth || Infinity);
        const candBw = Number(candidate?.bandwidth || candidate?.videoBandwidth || Infinity);
        if (candBw !== lowBw) return candBw < lowBw ? candidate : lowest;
        const lowH = Number(lowest?.height || 0);
        const candH = Number(candidate?.height || 0);
        return candH < lowH ? candidate : lowest;
      }, null as any);
    }
  }
  return pool.reduce((best, candidate) => {
    if (!best) return candidate;
    const bestH = Number(best?.height || 0);
    const candH = Number(candidate?.height || 0);
    if (candH !== bestH) return candH > bestH ? candidate : best;
    const bestBw = Number(best?.bandwidth || best?.videoBandwidth || 0);
    const candBw = Number(candidate?.bandwidth || candidate?.videoBandwidth || 0);
    if (candBw !== bestBw) return candBw > bestBw ? candidate : best;
    return best;
  }, null as any);
}

/**
 * Selects a Shaka variant track for a requested quality (by track id or target height)
 * while preserving the currently active audio rendition when multiple audio tracks exist.
 */
export function pickShakaVariantForQuality(
  variantTracks: any[],
  options: {
    targetId?: string | number | null;
    targetHeight?: number | null;
    activeTrack?: any | null;
  }
): any | null {
  if (!Array.isArray(variantTracks) || variantTracks.length === 0) return null;
  const active = options.activeTrack || variantTracks.find((t: any) => t?.active) || null;
  const exactById =
    options.targetId !== undefined && options.targetId !== null && String(options.targetId) !== ""
      ? variantTracks.find((t: any) => String(t?.id) === String(options.targetId)) || null
      : null;

  const desiredHeight =
    Number(options.targetHeight || 0) > 0
      ? Number(options.targetHeight)
      : Number(exactById?.height || 0);
  const desiredVideoBw = Number(exactById?.videoBandwidth || exactById?.bandwidth || 0);

  let candidates =
    desiredHeight > 0
      ? variantTracks.filter((t: any) => Number(t?.height || 0) === desiredHeight)
      : [];
  if (candidates.length === 0 && exactById) return exactById;
  if (candidates.length === 0) return null;

  // If the caller picked a specific bitrate tier of a duplicated height, keep that tier when available.
  if (exactById && desiredVideoBw > 0) {
    const sameBw = candidates.filter(
      (t: any) => Number(t?.videoBandwidth || t?.bandwidth || 0) === desiredVideoBw
    );
    if (sameBw.length > 0) candidates = sameBw;
  }

  const activeHasAudio = shakaVariantHasAudio(active);
  const activeAudioId = active?.audioId ?? null;
  const activeLang = String(active?.language || "").toLowerCase();
  const activeChannels = Number(active?.channelsCount || 0);
  const activeAudioCodec = String(active?.audioCodec || "").toLowerCase();
  const activeAudioRoles = Array.isArray(active?.audioRoles) ? active.audioRoles.join(",") : "";

  const score = (t: any): number => {
    let s = 0;
    if (shakaVariantHasAudio(t)) s += 1000;
    if (activeHasAudio) {
      if (activeAudioId !== null && t?.audioId === activeAudioId) s += 500;
      if (activeLang && String(t?.language || "").toLowerCase() === activeLang) s += 200;
      if (activeAudioRoles && Array.isArray(t?.audioRoles) && t.audioRoles.join(",") === activeAudioRoles) s += 100;
      if (activeChannels > 0 && Number(t?.channelsCount || 0) === activeChannels) s += 50;
      if (activeAudioCodec && String(t?.audioCodec || "").toLowerCase() === activeAudioCodec) s += 25;
    }
    if (!/av0?1/i.test(String(t?.videoCodec || t?.codecs || ""))) s += 10;
    if (exactById && t?.id === exactById.id) s += 5;
    return s;
  };

  return candidates.slice().sort((a: any, b: any) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return Number(b?.bandwidth || b?.videoBandwidth || 0) - Number(a?.bandwidth || a?.videoBandwidth || 0);
  })[0];
}

/**
 * Extracts deduplicated, height/bitrate-sorted quality options from Shaka variant tracks.
 */
export function buildShakaQualityLevels(
  variantTracks: any[],
  formatLabel: ShakaStreamFormat
): ShakaQualityLevelOption[] {
  if (!Array.isArray(variantTracks) || variantTracks.length === 0) return [];

  const seen = new Map<string, any>();
  for (const t of variantTracks) {
    const h = t.height || 0;
    const vb = t.videoBandwidth || t.bandwidth || 0;
    const key = `${h}-${vb}`;
    const existing = seen.get(key);
    if (!existing || (!shakaVariantHasAudio(existing) && shakaVariantHasAudio(t))) {
      seen.set(key, t);
    }
  }

  const nativeLevelOptions: ShakaQualityLevelOption[] = Array.from(seen.values())
    .map((t: any) => ({
      label: t.height > 0 ? `${t.height}p` : "Source",
      value: String(t.id),
      isNativeDashLevel: true as const,
      levelIndex: t.id,
      height: t.height || 0,
      width: t.width || 0,
      bitrate: t.bandwidth || t.videoBandwidth || 0,
      format: formatLabel,
    }))
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0));

  const heightCounts: Record<number, number> = {};
  for (const opt of nativeLevelOptions) {
    if (opt.height > 0) heightCounts[opt.height] = (heightCounts[opt.height] || 0) + 1;
  }

  for (const opt of nativeLevelOptions) {
    if (opt.height > 0 && heightCounts[opt.height] > 1 && opt.bitrate > 0) {
      const bitrateStr =
        opt.bitrate >= 1_000_000
          ? `${(opt.bitrate / 1_000_000).toFixed(2)}Mbps`
          : `${(opt.bitrate / 1_000).toFixed(0)}Kbps`;
      opt.label = `${opt.height}p (${bitrateStr})`;
    }
  }

  const dedupedByLabel = new Map<string, ShakaQualityLevelOption>();
  for (const opt of nativeLevelOptions) {
    const existing = dedupedByLabel.get(opt.label);
    if (!existing || opt.bitrate > existing.bitrate) {
      dedupedByLabel.set(opt.label, opt);
    }
  }

  return Array.from(dedupedByLabel.values()).sort(
    (a, b) => (b.height || 0) - (a.height || 0) || (b.bitrate || 0) - (a.bitrate || 0)
  );
}

/**
 * Extracts deduplicated audio tracks from Shaka variant tracks with readable language names & codec badges.
 */
export function discoverShakaAudioTracks(
  variantTracks: any[],
  idPrefix: "dash-audio" | "hls-audio",
  cleanTrackName: (name: string | null | undefined, language?: string | null) => string
): ShakaAudioTrackOption[] {
  if (!Array.isArray(variantTracks) || variantTracks.length === 0) return [];

  const audioMap = new Map<string, ShakaAudioTrackOption>();
  for (const v of variantTracks) {
    if (!shakaVariantHasAudio(v)) continue;
    const codecBase = (v.audioCodec || "").split(".")[0].toLowerCase();
    const roles = ((v as any).audioRoles || []).slice().sort().join(",");
    const key = `${v.language ?? "und"}-${v.channelsCount ?? 0}-${codecBase}-${roles}-${v.label || ""}`;
    if (audioMap.has(key)) continue;

    const cleanedLabel = cleanTrackName(v.label);
    let langName = cleanedLabel || v.language || "und";
    if (!cleanedLabel && v.language && v.language !== "und") {
      const lowerLang = v.language.toLowerCase();
      if (lowerLang === "mul") langName = "Ambient Sound";
      else if (lowerLang === "mis") langName = "Miscellaneous";
      else {
        try {
          langName = new Intl.DisplayNames(["en"], { type: "language" }).of(v.language) || v.language;
        } catch { }
      }
    }
    if (langName === "und") langName = `Audio ${audioMap.size + 1}`;

    const badges: string[] = [];
    const rawCodec = (v.audioCodec || "").toLowerCase();
    let codecName = rawCodec.split(".")[0].toUpperCase();
    if (codecName === "MP4A") codecName = "AAC";
    else if (codecName === "AC-3") codecName = "Dolby Digital";
    else if (codecName === "EC-3") codecName = "Dolby Digital Plus";
    else if (codecName === "AC-4") codecName = "Dolby AC-4";
    if (codecName) badges.push(codecName);

    audioMap.set(key, {
      id: `${idPrefix}-${v.audioId ?? audioMap.size}`,
      index: audioMap.size,
      label: langName,
      title: langName,
      language: v.language || "und",
      channelsCount: v.channelsCount || 0,
      audioCodec: v.audioCodec || "",
      audioId: v.audioId,
      audioRoles: (v as any).audioRoles || [],
      badges,
      badge: badges[0] || "AUD",
      isDashAudioTrack: true,
    });
  }

  return Array.from(audioMap.values());
}

/**
 * Selects a Shaka variant track matching a requested audio track (by audioId,
 * language, role, label, channel count) while preserving the currently active
 * video height and preferring non-AV1 codecs. Works cleanly on Shaka 5.x where
 * `selectAudioLanguage` was removed.
 */
export function pickShakaVariantForAudio(
  variantTracks: any[],
  target: {
    audioId?: number | string | null;
    language?: string | null;
    role?: string | null;
    channelsCount?: number | null;
    label?: string | null;
  },
  activeTrack?: any | null
): any | null {
  if (!Array.isArray(variantTracks) || variantTracks.length === 0) return null;
  const active = activeTrack || variantTracks.find((t: any) => t?.active) || null;
  const activeHeight = Number(active?.height || 0);
  const activeVideoBw = Number(active?.videoBandwidth || active?.bandwidth || 0);

  const wantAudioId = target.audioId !== undefined && target.audioId !== null ? String(target.audioId) : null;
  const wantLang = String(target.language || "").toLowerCase();
  const wantRole = String(target.role || "").toLowerCase();
  const wantChannels = Number(target.channelsCount || 0);
  const wantLabel = String(target.label || "").trim().toLowerCase();

  const scoreAudio = (t: any): number => {
    if (!shakaVariantHasAudio(t)) return -1;
    let s = 0;
    if (wantAudioId !== null && t?.audioId !== undefined && t?.audioId !== null && String(t.audioId) === wantAudioId) {
      s += 1000;
    }
    const tLang = String(t?.language || "und").toLowerCase();
    if (wantLang && wantLang !== "und" && tLang === wantLang) s += 400;
    const tRoles = Array.isArray(t?.audioRoles) ? t.audioRoles.map((r: any) => String(r).toLowerCase()) : [];
    if (wantRole && tRoles.includes(wantRole)) s += 200;
    if (wantChannels > 0 && Number(t?.channelsCount || 0) === wantChannels) s += 100;
    const tLabel = String(t?.label || "").trim().toLowerCase();
    if (wantLabel && tLabel && tLabel === wantLabel) s += 150;
    return s;
  };

  let bestAudioScore = -1;
  for (const t of variantTracks) {
    const s = scoreAudio(t);
    if (s > bestAudioScore) bestAudioScore = s;
  }
  if (bestAudioScore <= 0) return null;

  const matching = variantTracks.filter((t) => scoreAudio(t) === bestAudioScore);
  return matching.slice().sort((a: any, b: any) => {
    const aSameH = activeHeight > 0 && Number(a?.height || 0) === activeHeight ? 1 : 0;
    const bSameH = activeHeight > 0 && Number(b?.height || 0) === activeHeight ? 1 : 0;
    if (bSameH !== aSameH) return bSameH - aSameH;
    const aAv1 = /av0?1/i.test(String(a?.videoCodec || "")) ? 1 : 0;
    const bAv1 = /av0?1/i.test(String(b?.videoCodec || "")) ? 1 : 0;
    if (aAv1 !== bAv1) return aAv1 - bAv1;
    if (activeVideoBw > 0) {
      const aDiff = Math.abs(Number(a?.videoBandwidth || a?.bandwidth || 0) - activeVideoBw);
      const bDiff = Math.abs(Number(b?.videoBandwidth || b?.bandwidth || 0) - activeVideoBw);
      if (aDiff !== bDiff) return aDiff - bDiff;
    }
    return (
      Number(b?.height || 0) - Number(a?.height || 0) ||
      Number(b?.bandwidth || b?.videoBandwidth || 0) - Number(a?.bandwidth || a?.videoBandwidth || 0)
    );
  })[0];
}

/**
 * Finds the discovered audio-track UI option corresponding to an active Shaka variant track.
 */
export function findMatchingShakaAudioTrack(
  discoveredAudio: ShakaAudioTrackOption[],
  variant: any | null | undefined
): ShakaAudioTrackOption | null {
  if (!Array.isArray(discoveredAudio) || discoveredAudio.length === 0 || !variant) return null;
  if (variant.audioId !== undefined && variant.audioId !== null) {
    const byId = discoveredAudio.find((t) => t.audioId !== undefined && t.audioId !== null && String(t.audioId) === String(variant.audioId));
    if (byId) return byId;
  }
  const vLang = String(variant.language || "und").toLowerCase();
  const vChannels = Number(variant.channelsCount || 0);
  const vRoles = Array.isArray(variant.audioRoles) ? variant.audioRoles.slice().sort().join(",") : "";
  return (
    discoveredAudio.find((t) => {
      if (String(t.language || "und").toLowerCase() !== vLang) return false;
      if (vChannels > 0 && Number(t.channelsCount || 0) !== vChannels) return false;
      const tRoles = Array.isArray(t.audioRoles) ? t.audioRoles.slice().sort().join(",") : "";
      return tRoles === vRoles;
    }) ||
    discoveredAudio.find((t) => String(t.language || "und").toLowerCase() === vLang) ||
    null
  );
}

/**
 * Converts Shaka text track metadata into Aether `SubtitleTrack[]` descriptors.
 */
export function discoverShakaTextTracks(
  textTracks: any[],
  formatTrackLabel: (baseLabel: string, language?: string | null) => string
): SubtitleTrack[] {
  if (!Array.isArray(textTracks) || textTracks.length === 0) return [];
  return textTracks.map((t: any) => {
    const mime = String(t.mimeType || "");
    const format = mime.includes("ttml") ? "TTML" : "VTT";
    const badge = mime.includes("ttml") ? "TTML" : mime.includes("vtt") ? "VTT" : null;
    return {
      id: `shaka-${t.id}`,
      label: formatTrackLabel(t.label, t.language),
      badge,
      format,
      source: { type: "shaka", shakaTrackId: t.id },
    };
  });
}
