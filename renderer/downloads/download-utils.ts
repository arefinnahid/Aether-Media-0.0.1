export interface DownloadInfo {
  percent: number;
  speed: string;
  downloaded: string;
  total: string;
  status: "idle" | "downloading" | "complete" | "error" | "paused" | "queued";
  fileName: string;
  label: string;
  format: string;
  url: string;
  audioUrl: string | null;
  pageUrl: string | null;
  qualityLabel: string;
  outputFormat?: "mp4" | "mkv" | "original";
  isLive?: boolean;
  isMerging?: boolean;
  errorMessage?: string;
  filePath?: string;
  startTime?: number;
  eta?: string;
  audioOnly?: boolean;
  audioCodec?: string;
  audioQuality?: string;
  selectedAudioTrackIds?: string[];
  failurePolicy?: "pause_ask" | "skip_failed_dubs";
  partialFailure?: boolean;
  failedTracks?: { id: string; label: string; error?: string }[];
  completedTracks?: (string | { id: string; label: string })[];
  skippedTracks?: { id: string; label: string; error?: string }[];
}

export const DL_THREAD_OPTIONS = [1, 2, 4, 8, 16, 24, 32] as const;
export const DL_CONCURRENT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const DL_RETRY_OPTIONS = [3, 5, 10, 15, 20] as const;
export const DL_MEMORY_BUDGET_OPTIONS = [32, 64, 128, 256] as const;
export const DL_WRITE_BUFFER_OPTIONS = [128, 256, 512, 1024] as const;

export const snapToNumericOption = (
  raw: unknown,
  options: readonly number[],
  fallback: number
): number => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  if (options.includes(n)) return n;
  let best = options[0] ?? fallback;
  let bestDist = Math.abs(n - best);
  for (const opt of options) {
    const dist = Math.abs(n - opt);
    if (dist < bestDist) {
      best = opt;
      bestDist = dist;
    }
  }
  return best;
};

export const clampMaxConcurrentDownloads = (raw: unknown): number => {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 3;
  return Math.max(1, Math.min(8, n));
};

export const normalizeDlOutputFormat = (
  raw: unknown,
  legacyRec?: unknown
): "mp4" | "mkv" | "original" => {
  if (raw === "mp4" || raw === "mkv" || raw === "original") return raw;
  if (legacyRec === "mp4" || legacyRec === "mkv") return legacyRec;
  return "mp4";
};

export const normalizeDlSpeedSmoothing = (
  raw: unknown
): "smooth" | "balanced" | "responsive" => {
  if (raw === "smooth" || raw === "balanced" || raw === "responsive") return raw;
  return "balanced";
};

export const normalizeDlMultiAudioPolicy = (
  raw: unknown
): "pause_ask" | "skip_failed_dubs" => {
  return raw === "skip_failed_dubs" ? "skip_failed_dubs" : "pause_ask";
};

export const normalizeRecOutputFormat = (
  raw: unknown
): "mp4" | "mkv" | "webm" => {
  if (raw === "mp4" || raw === "mkv" || raw === "webm") return raw;
  return "mp4";
};

export const normalizeRecBitratePreset = (
  raw: unknown
): "high" | "medium" | "low" => {
  if (raw === "high" || raw === "medium" || raw === "low") return raw;
  return "high";
};

export const getDownloadStorageBool = (
  primaryRaw: string | null,
  fallbackRaw: string | null,
  defaultVal = true
): boolean => {
  const chosen = primaryRaw !== null ? primaryRaw : fallbackRaw;
  if (chosen === null) return defaultVal;
  return chosen !== "false";
};

export const buildDownloadEngineOptionsPayload = (params: {
  savePath: string;
  outputFormat: "mp4" | "mkv" | "original";
  overrideOutputFormat?: "mp4" | "mkv" | "original";
  recRemuxEnabled: boolean;
  recOutputFormat: "mp4" | "mkv" | "webm";
  recBitratePreset: "high" | "medium" | "low";
  proxy: string;
  threads: number;
  maxRetries: number;
  memoryBudget: number;
  speedSmoothing: "smooth" | "balanced" | "responsive";
  writeBuffer: number;
  adaptiveThreads: boolean;
  diskSpaceCheck: boolean;
  failurePolicy: "pause_ask" | "skip_failed_dubs";
}) => ({
  savePath: params.savePath,
  outputFormat: params.overrideOutputFormat || params.outputFormat,
  recRemuxEnabled: params.recRemuxEnabled,
  recOutputFormat: params.recOutputFormat,
  recBitratePreset: params.recBitratePreset,
  proxy: params.proxy,
  threads: snapToNumericOption(params.threads, DL_THREAD_OPTIONS, 16),
  maxRetries: snapToNumericOption(params.maxRetries, DL_RETRY_OPTIONS, 10),
  memoryBudget: snapToNumericOption(params.memoryBudget, DL_MEMORY_BUDGET_OPTIONS, 64),
  speedSmoothing: normalizeDlSpeedSmoothing(params.speedSmoothing),
  writeBuffer: snapToNumericOption(params.writeBuffer, DL_WRITE_BUFFER_OPTIONS, 512),
  adaptiveThreads: Boolean(params.adaptiveThreads),
  diskSpaceCheck: Boolean(params.diskSpaceCheck),
  failurePolicy: normalizeDlMultiAudioPolicy(params.failurePolicy),
});

const WINDOWS_RESERVED_STEM_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const UTF8_ENCODER = new TextEncoder();

export const sanitizeDownloadStem = (
  rawValue: unknown,
  fallback = "video",
  maxUtf8Bytes = 120
): string => {
  let cleaned = String(rawValue ?? "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!cleaned || cleaned === "." || cleaned === "..") {
    cleaned = fallback;
  }
  if (!cleaned) return "";

  if (WINDOWS_RESERVED_STEM_RE.test(cleaned)) {
    cleaned = `${cleaned}_`;
  }

  let out = "";
  let usedBytes = 0;
  for (const ch of cleaned) {
    const chBytes = UTF8_ENCODER.encode(ch).length;
    if (usedBytes + chBytes > maxUtf8Bytes) break;
    out += ch;
    usedBytes += chBytes;
  }

  out = out.trim().replace(/[. ]+$/g, "");
  if (!out || out === "." || out === "..") return fallback;
  if (WINDOWS_RESERVED_STEM_RE.test(out)) return `${out}_`;
  return out;
};

export const resolveDownloadExtension = ({
  url = "",
  streamFormat = "",
  outputFormat = "mp4",
  isMultiTrack = false,
  isAudioOnly = false,
  audioCodec = "aac",
  isLive = false,
  recRemuxEnabled = true,
  recOutputFormat = "mp4",
}: {
  url?: string;
  streamFormat?: string;
  outputFormat?: "mp4" | "mkv" | "original" | string;
  isMultiTrack?: boolean;
  isAudioOnly?: boolean;
  audioCodec?: string;
  isLive?: boolean;
  recRemuxEnabled?: boolean;
  recOutputFormat?: "mp4" | "mkv" | "webm" | string;
}): string => {
  if (isAudioOnly) {
    const map: Record<string, string> = {
      aac: "aac",
      ac3: "ac3",
      eac3: "eac3",
      mp3: "mp3",
      flac: "flac",
      opus: "opus",
      vorbis: "ogg",
      m4a: "m4a",
      wav: "wav",
    };
    const codec = String(audioCodec || "aac").toLowerCase();
    return map[codec] || codec.replace(/[^a-z0-9]/g, "") || "mp3";
  }
  if (isMultiTrack) return "mkv";
  if (isLive) {
    const recFmt = String(recOutputFormat || "mp4").toLowerCase();
    if (!recRemuxEnabled || recFmt === "webm") return "webm";
    return recFmt === "mkv" ? "mkv" : "mp4";
  }
  const normalizedFmt = String(outputFormat || "mp4").toLowerCase();
  if (normalizedFmt === "mp4" || normalizedFmt === "mkv") return normalizedFmt;

  // 'original': preserve source stream extension
  let upstream = String(url || "").trim();
  try {
    const parsed = new URL(upstream);
    if ((parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") && parsed.pathname.startsWith("/proxy")) {
      upstream = parsed.searchParams.get("url") || upstream;
    }
  } catch { }
  const cleanPath = upstream.toLowerCase().split("?")[0].split("#")[0];
  if (/\.m3u8(?:$|\/)/i.test(cleanPath) || String(streamFormat || "").toUpperCase() === "HLS") {
    return "ts";
  }
  const m = cleanPath.match(/\.([a-z0-9]{2,5})$/);
  if (m && ["mp4", "mkv", "webm", "mov", "avi", "ts", "m2ts", "m4v", "flv", "wmv"].includes(m[1])) {
    return m[1];
  }
  return "mp4";
};

export interface OutputFormatDisplayState {
  isMultiLangActive: boolean;
  isOverriddenToMkv: boolean;
  effectiveFormat: "mp4" | "mkv" | "original";
  savedFormat: "mp4" | "mkv" | "original";
  trackCount: number;
}

export const resolveOutputFormatDisplayState = ({
  outputFormat,
  isMultiTrackAvailable,
  selectedAudioTrackCount,
}: {
  outputFormat: "mp4" | "mkv" | "original";
  isMultiTrackAvailable: boolean;
  selectedAudioTrackCount: number;
}): OutputFormatDisplayState => {
  const trackCount = Math.max(0, Math.floor(Number(selectedAudioTrackCount) || 0));
  const isMultiLangActive = Boolean(isMultiTrackAvailable) && trackCount > 1;
  const effectiveFormat: "mp4" | "mkv" | "original" = isMultiLangActive ? "mkv" : outputFormat;
  return {
    isMultiLangActive,
    isOverriddenToMkv: isMultiLangActive && outputFormat !== "mkv",
    effectiveFormat,
    savedFormat: outputFormat,
    trackCount,
  };
};

const shortStableHash = (input: string): string => {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) - hash) + input.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
};

export const buildDownloadVariantId = ({
  baseId,
  kind,
  index = 0,
  label = "",
  ext = "mp4",
  audioTrackIds,
  audioCodec = "aac",
  audioBitrate = "best",
}: {
  baseId: string;
  kind: "quality" | "direct" | "audio";
  index?: number;
  label?: string;
  ext?: string;
  audioTrackIds?: string[];
  audioCodec?: string;
  audioBitrate?: string;
}): string => {
  const videoHash = shortStableHash(String(baseId || "video"));
  const safeExt = String(ext || "mp4").toLowerCase().replace(/[^a-z0-9]+/g, "") || "mp4";
  if (kind === "audio") {
    const safeCodec = String(audioCodec || "aac").toLowerCase().replace(/[^a-z0-9]+/g, "") || "aac";
    const safeBitrate = String(audioBitrate || "best").toLowerCase().replace(/[^a-z0-9]+/g, "") || "best";
    return `dl-audio-${videoHash}-${safeCodec}-${safeBitrate}`;
  }
  const trackSig = Array.isArray(audioTrackIds) && audioTrackIds.length > 0
    ? `-t${shortStableHash([...audioTrackIds].map(String).sort().join("|"))}`
    : "";
  if (kind === "direct") {
    return `dl-direct-${videoHash}-${safeExt}${trackSig}`;
  }
  const cleanLabel = String(label || "").replace(/\s+/g, "").replace(/[^a-zA-Z0-9_-]+/g, "");
  return `dl-${videoHash}-${index}-${cleanLabel}-${safeExt}${trackSig}`;
};

export const createDefaultDownloadInfo = (overrides: Partial<DownloadInfo> = {}): DownloadInfo => ({
  percent: 0,
  speed: "",
  downloaded: "0 B",
  total: "?",
  status: "downloading",
  fileName: "",
  label: "",
  format: "",
  url: "",
  audioUrl: null,
  pageUrl: null,
  qualityLabel: "",
  ...overrides,
});

export const formatEta = (rawEta?: string | null): string => {
  if (!rawEta) return "";
  const cleaned = String(rawEta).trim().replace(/^ETA\s*/i, "");
  if (!cleaned || cleaned === "Unknown" || cleaned === "--:--") return "";
  const parts = cleaned.split(":").map(Number);
  if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
    const [m, s] = parts;
    if (m === 0) return `${s}s`;
    return `${m}m ${s}s`;
  }
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    const [h, m, s] = parts;
    if (h === 0) return `${m}m ${s}s`;
    return `${h}h ${m}m`;
  }
  return cleaned;
};

export const getDisplayEta = (info: DownloadInfo): string => {
  if (info.isMerging || info.status !== "downloading" || info.total === "LIVE") return "";
  if (info.eta) {
    const formatted = formatEta(info.eta);
    if (formatted) return `ETA ${formatted}`;
  }
  try {
    const parseSize = (str: string) => {
      const m = String(str || "").match(/([\d.]+)\s*([A-Za-z]+)/);
      if (!m) return 0;
      const n = parseFloat(m[1]);
      const u = m[2].toLowerCase();
      if (u.startsWith("g")) return n * 1024 * 1024 * 1024;
      if (u.startsWith("m")) return n * 1024 * 1024;
      if (u.startsWith("k")) return n * 1024;
      return n;
    };
    const totalBytes = parseSize(info.total);
    const downloadedBytes = parseSize(info.downloaded);
    const speedBytes = parseSize(info.speed);
    if (totalBytes > 0 && downloadedBytes > 0 && speedBytes > 0 && totalBytes > downloadedBytes) {
      const remSec = Math.round((totalBytes - downloadedBytes) / speedBytes);
      if (remSec > 0 && remSec < 86400) {
        if (remSec < 60) return `ETA ${remSec}s`;
        if (remSec < 3600) return `ETA ${Math.floor(remSec / 60)}m ${remSec % 60}s`;
        return `ETA ${Math.floor(remSec / 3600)}h ${Math.floor((remSec % 3600) / 60)}m`;
      }
    }
  } catch { }
  return "";
};

export const formatByteSize = (bytes: number | null | undefined): string => {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 * 1024 * 1024) {
    return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  if (n >= 1024 * 1024) {
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (n >= 1024) {
    return `${(n / 1024).toFixed(0)} KB`;
  }
  return `${Math.round(n)} B`;
};

export const formatDownloadProgressSize = (info?: Partial<DownloadInfo> | null): string => {
  if (!info) return "";
  if (info.status === "complete") {
    if (info.total && info.total !== "?" && info.total !== "LIVE") return info.total;
    if (info.downloaded && info.downloaded !== "0 B") return info.downloaded;
    return "";
  }
  if (info.status === "downloading" || info.status === "paused") {
    if (info.total === "LIVE") {
      return info.downloaded && info.downloaded !== "0 B" ? info.downloaded : "";
    }
    const hasTotal = Boolean(info.total && info.total !== "?" && info.total !== "LIVE");
    const hasDownloaded = Boolean(info.downloaded && info.downloaded !== "0 B");
    if (hasTotal) {
      return `${info.downloaded || "0 B"} / ${info.total}`;
    }
    if (hasDownloaded) {
      return String(info.downloaded);
    }
  }
  return "";
};

export const formatQualityCardSize = (params: {
  opt?: any;
  existing?: Partial<DownloadInfo> | null;
  duration?: number | null;
  streamFileSize?: number | null;
}): string => {
  const { opt, existing, duration, streamFileSize } = params;
  if (existing?.status === "complete") {
    const completeSize = formatDownloadProgressSize(existing);
    if (completeSize) return completeSize;
  }
  if (existing && (existing.status === "downloading" || existing.status === "paused")) {
    const progSize = formatDownloadProgressSize(existing);
    if (progSize) return progSize;
  }
  if (opt) {
    if (typeof opt.fileSize === "number" && opt.fileSize > 0) {
      return formatByteSize(opt.fileSize);
    }
    if (typeof opt.fileSize === "string" && opt.fileSize.trim()) {
      return opt.fileSize.trim();
    }
    if (typeof opt.filesize === "number" && opt.filesize > 0) {
      return formatByteSize(opt.filesize);
    }
    if (typeof opt.size === "string" && opt.size.trim()) {
      return opt.size.trim();
    }
    if (typeof opt.size === "number" && opt.size > 0) {
      return formatByteSize(opt.size);
    }
    if (typeof opt.totalBytes === "number" && opt.totalBytes > 0) {
      return formatByteSize(opt.totalBytes);
    }
    const bitrate = Number(opt.bitrate || 0);
    const dur = Number(duration || 0);
    if (bitrate > 0 && dur > 0) {
      const estimatedBytes = Math.round((bitrate * 1000 * dur) / 8);
      return formatByteSize(estimatedBytes);
    }
  }
  if (typeof streamFileSize === "number" && streamFileSize > 1024) {
    return formatByteSize(streamFileSize);
  }
  return "";
};
