import type { Chapter, ChapterPart } from "../types/media.ts";
import {
  PLAYREADY_KEY_SYSTEM,
  WIDEVINE_KEY_SYSTEM,
  CLEARKEY_KEY_SYSTEM,
  mapDrmSchemeToKeySystem,
  mergeDrmConfigs,
  parseClearKeyInput,
  type DrmScheme,
  type DrmSessionConfig,
} from "../playback/drm-config.ts";

export interface RemuxUrlOptions {
  url: string;
  vindex?: number;
  aindex?: number;
  ss?: number;
  headers?: string;
}

export const PART_TITLE_PATTERN = /\b(part|act|disc|disk|season|volume|vol\.?)\s*[\divxlcIVXLC]+\b/i;

export const URL_UA_PRESETS: Record<string, string> = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  firefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0",
  safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
  android: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
};

export function buildRemuxUrl(
  opts: RemuxUrlOptions,
  origin = "http://127.0.0.1:18652",
): string {
  const params = new URLSearchParams({
    url: opts.url,
    vindex: String(opts.vindex ?? 0),
    aindex: String(opts.aindex ?? 0),
    ss: String(opts.ss ?? 0),
  });
  if (opts.headers) params.set("headers", opts.headers);
  return `${origin}/proxy-remux?${params.toString()}`;
}

export function extractChapterParts(chapters: Chapter[]): ChapterPart[] {
  if (chapters.length < 2) return [];
  const boundaries = chapters.filter((ch) => PART_TITLE_PATTERN.test(ch.title));
  if (boundaries.length < 2) return [];
  return boundaries.map((ch, i) => ({
    id: `part-${i}`,
    startTime: ch.startTime,
    title: ch.title,
  }));
}

export function stripTrackBadgePrefix(rawTitle?: string | null, badge?: string | null): string {
  const text = String(rawTitle || "").trim();
  if (badge) {
    const prefix = `[${badge}]`;
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  return text.replace(/^\[[A-Z0-9_-]+\]\s*/i, "").trim() || text;
}

export function isEditableElement(active: {
  isContentEditable?: boolean;
  tagName?: string;
  type?: string;
  readOnly?: boolean;
  disabled?: boolean;
  offsetParent?: unknown;
} | null | undefined): boolean {
  if (!active) return false;
  if (active.isContentEditable) return true;
  if (active.tagName === "TEXTAREA") return true;
  if (active.tagName !== "INPUT") return false;

  const type = String(active.type || "text").toLowerCase();
  const textLikeTypes = ["text", "search", "url", "email", "password", "tel", "number"];
  if (!textLikeTypes.includes(type)) return false;
  if (active.readOnly || active.disabled) return false;

  return active.offsetParent !== null;
}

export function normalizeYoutubeAudioTracks(audioTracks: unknown) {
  if (!Array.isArray(audioTracks)) return [];
  return audioTracks.map((track: any, index: number) => ({
    id: String(track?.id || `yt-audio-${index}`),
    index,
    label: String(track?.label || track?.title || `Track ${index + 1}`),
    title: String(track?.title || track?.label || `Track ${index + 1}`),
    badge: track?.badge || (/dub/i.test(String(track?.kind || track?.label || "")) ? "DUB" : "SUB"),
    language: typeof track?.language === "string" ? track.language : null,
    role: typeof track?.role === "string" ? track.role : null,
    isOriginal: !!track?.isOriginal,
    isDrc: !!track?.isDrc,
    url: typeof track?.url === "string" ? track.url : null,
    isMissingPot: !!track?.isMissingPot,
    selectedQuality: typeof track?.selectedQuality === "string" ? track.selectedQuality : null,
    qualities: Array.isArray(track?.qualities)
      ? track.qualities.map((entry: any) => ({
        label: entry.label || "Source",
        value: entry.value || entry.url || "",
        audioTrackId: entry.audioTrackId || track?.id,
      }))
      : [],
  }));
}

export function mapShakaCodecName(rawCodec: string, kind: "video" | "audio"): string {
  const lower = String(rawCodec || "").toLowerCase();
  if (kind === "video") {
    if (lower.startsWith("avc1") || lower.startsWith("avc3")) return "h264";
    if (lower.startsWith("hvc1") || lower.startsWith("hev1")) return "hevc";
    if (lower.startsWith("vp09")) return "vp9";
    if (lower.startsWith("av01")) return "av1";
    return lower;
  }
  if (lower.startsWith("mp4a")) return "aac";
  if (lower.startsWith("ac-3")) return "ac3";
  if (lower.startsWith("ec-3")) return "eac3";
  return lower;
}

export interface ParsedUrlLoaderInput {
  trimmedUrl: string;
  headers: Record<string, string>;
  drmKeys: Record<string, string>;
  drmConfig: DrmSessionConfig | null;
}

export function parseUrlLoaderInput(params: {
  urlInput: string;
  cookieInput?: string;
  originInput?: string;
  userAgentPreset?: string;
  drmScheme?: DrmScheme;
  clearKeyInput?: string;
  drmLicenseUrl?: string;
}): ParsedUrlLoaderInput {
  let trimmed = params.urlInput.trim();
  const finalHeaders: Record<string, string> = {};
  const finalDrmKeys: Record<string, string> = {};
  const finalServers: Record<string, string> = {};
  let detectedScheme: DrmScheme = params.drmScheme || "none";

  const assignClearKeys = (raw: string) => {
    const normalized = parseClearKeyInput(raw);
    if (Object.keys(normalized).length > 0) {
      Object.assign(finalDrmKeys, normalized);
      return;
    }
    // Fallback for custom literal kid:key test tokens
    for (const pair of raw.split(",")) {
      const sep = pair.includes(":") ? pair.indexOf(":") : pair.indexOf("=");
      if (sep <= 0) continue;
      const kid = pair.slice(0, sep).trim();
      const key = pair.slice(sep + 1).trim();
      if (kid && key) finalDrmKeys[kid] = key;
    }
  };

  const pipeIdx = trimmed.indexOf("|");
  if (pipeIdx > 0) {
    const pipeParams = trimmed.substring(pipeIdx + 1);
    trimmed = trimmed.substring(0, pipeIdx);
    for (const param of pipeParams.split("&")) {
      const eqIdx = param.indexOf("=");
      if (eqIdx > 0) {
        const pk = param.substring(0, eqIdx).trim().toLowerCase();
        const pv = param.substring(eqIdx + 1).trim();
        if (pk === "user-agent") finalHeaders["user-agent"] = pv;
        else if (pk === "referer" || pk === "referrer") finalHeaders["referer"] = pv;
        else if (pk === "origin") finalHeaders["origin"] = pv;
        else if (pk === "cookie") finalHeaders["cookie"] = pv;
        else if (pk === "drmscheme") {
          const lower = pv.toLowerCase();
          if (lower.includes("widevine")) detectedScheme = "widevine";
          else if (lower.includes("playready")) detectedScheme = "playready";
          else if (lower.includes("clearkey")) detectedScheme = "clearkey";
        } else if (pk === "drmlicense") {
          if (/^https?:\/\//i.test(pv)) {
            const ks = mapDrmSchemeToKeySystem(detectedScheme) || WIDEVINE_KEY_SYSTEM;
            finalServers[ks] = pv;
            if (detectedScheme === "none") {
              detectedScheme = ks === PLAYREADY_KEY_SYSTEM ? "playready" : ks === CLEARKEY_KEY_SYSTEM ? "clearkey" : "widevine";
            }
          } else {
            assignClearKeys(pv);
            if (detectedScheme === "none" && Object.keys(finalDrmKeys).length > 0) {
              detectedScheme = "clearkey";
            }
          }
        } else {
          finalHeaders[pk] = pv;
        }
      }
    }
  }

  if (params.cookieInput?.trim() && !finalHeaders["cookie"]) {
    finalHeaders["cookie"] = params.cookieInput.trim();
  }
  if (params.originInput?.trim() && !finalHeaders["origin"]) {
    finalHeaders["origin"] = params.originInput.trim();
  }
  if (params.userAgentPreset && params.userAgentPreset !== "default" && !finalHeaders["user-agent"]) {
    if (params.userAgentPreset !== "custom" && URL_UA_PRESETS[params.userAgentPreset]) {
      finalHeaders["user-agent"] = URL_UA_PRESETS[params.userAgentPreset];
    }
  }
  if (params.drmScheme === "clearkey" && params.clearKeyInput?.trim()) {
    assignClearKeys(params.clearKeyInput.trim());
    detectedScheme = "clearkey";
  }
  if ((params.drmScheme === "widevine" || params.drmScheme === "playready") && params.drmLicenseUrl?.trim()) {
    const ks = params.drmScheme === "playready" ? PLAYREADY_KEY_SYSTEM : WIDEVINE_KEY_SYSTEM;
    finalServers[ks] = params.drmLicenseUrl.trim();
    detectedScheme = params.drmScheme;
  }

  const drmConfig = mergeDrmConfigs(null, {
    scheme: detectedScheme,
    ...(Object.keys(finalDrmKeys).length > 0 ? { clearKeys: finalDrmKeys } : {}),
    ...(Object.keys(finalServers).length > 0 ? { servers: finalServers } : {}),
  });

  return {
    trimmedUrl: trimmed,
    headers: finalHeaders,
    drmKeys: finalDrmKeys,
    drmConfig,
  };
}
