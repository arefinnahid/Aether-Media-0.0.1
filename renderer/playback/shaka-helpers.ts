import type { SubtitleTrack } from "../subtitle-utils.ts";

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
}

/**
 * Builds unified Shaka Player streaming, ABR, manifest, codec preference, and ClearKey DRM config.
 */
export function buildShakaConfig({
  bufferTarget,
  bandwidthCapMbps,
  drmKeys,
}: BuildShakaConfigOptions): Record<string, any> {
  const effectiveBufferTarget = !bufferTarget || bufferTarget === 20 ? 60 : bufferTarget;
  const maxBandwidthBits = bandwidthCapMbps > 0 ? bandwidthCapMbps * 1_000_000 : Infinity;

  const config: Record<string, any> = {
    streaming: {
      bufferingGoal: effectiveBufferTarget,
      rebufferingGoal: 2,
      bufferBehind: 30,
      gapDetectionThreshold: 0.3,
      gapJumpTimerTime: 0.25,
      stallEnabled: true,
      stallThreshold: 1,
      stallSkip: 0.1,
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
      defaultBandwidthEstimate: 6_000_000,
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
      },
      hls: {
        ignoreTextStreamFailures: true,
        ignoreImageStreamFailures: true,
        disableClosedCaptionsDetection: true,
        sequenceMode: true,
      },
      defaultPresentationDelay: 10,
    },
    preferredVideo: ["hvc1", "hev1", "av01", "avc1"],
    preferredAudio: ["mp4a", "opus"],
  };

  if (drmKeys && Object.keys(drmKeys).length > 0) {
    config.drm = {
      clearKeys: drmKeys,
    };
  }

  return config;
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
    if (!seen.has(key)) {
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
