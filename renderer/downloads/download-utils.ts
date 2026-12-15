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
  selectedAudioTrackIds?: string[];
  failurePolicy?: "pause_ask" | "skip_failed_dubs";
  partialFailure?: boolean;
  failedTracks?: { id: string; label: string; error?: string }[];
  completedTracks?: (string | { id: string; label: string })[];
  skippedTracks?: { id: string; label: string; error?: string }[];
}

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
