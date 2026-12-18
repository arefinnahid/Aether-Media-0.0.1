export const formatTime = (time: number) => {
  if (isNaN(time)) return "0:00";
  const s = Math.floor(time % 60);
  const m = Math.floor(time / 60) % 60;
  const h = Math.floor(time / 3600);
  const ss = s < 10 ? `0${s}` : s;
  const mm = m < 10 ? `0${m}` : m;
  return h === 0 ? `${mm}:${ss}` : `${h}:${mm}:${ss}`;
};

export const resolveDirectVideoUrl = (rawUrl: string) => {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    const mimeType = String(parsed.searchParams.get("mime") || "").toLowerCase();

    const isDriveVideoPlayback =
      parsed.pathname.toLowerCase().includes("videoplayback") ||
      host.includes("googlevideo.com") ||
      host.endsWith(".c.drive.google.com") ||
      (host.includes("drive.google.com") && parsed.pathname.toLowerCase().includes("videoplayback"));
    const hasVideoMime =
      mimeType.startsWith("video/") ||
      mimeType.includes("mpegurl") ||
      mimeType.includes("x-mpegurl") ||
      mimeType.includes("dash+xml");
    const hasDirectMediaExt =
      /\.(?:m3u8|mpd|mp4|m4v|mkv|webm|mov|ts|m2ts|ogg|ogv|mp3|aac|m4a|flac|wav)(?:$|\?|#)/i.test(
        parsed.pathname
      );
    const isManifestLike = isHlsLikeUrl(rawUrl) || isDashLikeUrl(rawUrl);

    if (isDriveVideoPlayback || hasVideoMime || hasDirectMediaExt || isManifestLike) {
      const rawTitle = pathParts[pathParts.length - 1] || "Online Video";
      let decodedTitle = rawTitle;
      try {
        decodedTitle = decodeURIComponent(rawTitle);
      } catch { }
      return {
        url: rawUrl,
        title: decodedTitle,
      };
    }

    return null;
  } catch {
    return null;
  }
};

export const normalizeOnlineUrl = (rawUrl: string) => {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();

    const isYoutubeHost =
      host === "youtube.com" ||
      host === "www.youtube.com" ||
      host === "m.youtube.com" ||
      host === "music.youtube.com";

    if (isYoutubeHost) {
      const videoId = parsed.searchParams.get("v");
      if (videoId) {
        return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
      }
    }

    if (host === "youtu.be") {
      const videoId = parsed.pathname.split("/").filter(Boolean)[0];
      if (videoId) {
        return `https://youtu.be/${encodeURIComponent(videoId)}`;
      }
    }

    return trimmed;
  } catch {
    return trimmed;
  }
};

export const sanitizeOnlineUrl = (rawUrl: string) => {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  const matched = trimmed.match(/https?:\/\/\S+/i);
  const candidate = matched ? matched[0] : trimmed;
  return candidate.replace(/[\])}"'.,;!?\u2026]+$/g, "");
};

export const isDrivePlaybackLike = (rawUrl: string) => {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    return (
      pathname.includes("videoplayback") ||
      host.endsWith(".c.drive.google.com") ||
      (host.includes("drive.google.com") && pathname.includes("videoplayback"))
    );
  } catch {
    return /videoplayback/i.test(rawUrl);
  }
};

const isMuxedProxyPathname = (pathname: string) => {
  const lower = String(pathname || "").toLowerCase();
  return (
    lower === "/proxy-hls-mux" ||
    lower === "/api/proxy-hls-mux" ||
    lower === "/proxy-remux" ||
    lower === "/api/proxy-remux"
  );
};

export const isHlsLikeUrl = (rawUrl: string) => {
  const value = String(rawUrl || "").toLowerCase();
  if (!value) return false;
  try {
    const parsed = new URL(rawUrl, typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    if (isMuxedProxyPathname(parsed.pathname)) return false;
    if ((parsed.pathname.startsWith('/proxy') || parsed.pathname.startsWith('/api/proxy')) && parsed.searchParams.has('url')) {
      const target = decodeURIComponent(parsed.searchParams.get('url')!).toLowerCase();
      return /\.m3u8(?:$|\?|#)/i.test(target) || target.includes('mpegurl') || target.includes('media=hls') || target.includes('/hls/');
    }
  } catch { }
  if (/\.m3u8(?:$|\?|#)/i.test(value)) return true;
  if (value.includes("mpegurl")) return true;
  if (value.includes("media=hls") || value.includes("/hls/")) return true;
  if (/\/local-media\?path=.*\.m3u8/i.test(value)) return true;
  return false;
};

export const isDashLikeUrl = (rawUrl: string) => {
  const value = String(rawUrl || "").toLowerCase();
  if (!value) return false;
  try {
    const parsed = new URL(rawUrl, typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    if (isMuxedProxyPathname(parsed.pathname)) return false;
    if ((parsed.pathname.startsWith('/proxy') || parsed.pathname.startsWith('/api/proxy')) && parsed.searchParams.has('url')) {
      const target = decodeURIComponent(parsed.searchParams.get('url')!).toLowerCase();
      return /\.mpd(?:$|\?|#)/i.test(target) || /[?&](?:format|manifest|type)=dash\b|\/dash\//i.test(target);
    }
  } catch { }
  if (/\.mpd(?:$|\?|#)/i.test(value)) return true;
  if (isHlsLikeUrl(rawUrl)) return false;
  if (/[?&](?:format|manifest|type)=dash\b|\/dash\//i.test(value)) return true;
  return false;
};

export const isProtectedProxyUrl = (rawUrl: string) => {
  try {
    const parsed = new URL(String(rawUrl || "").trim(), typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    return (parsed.pathname.startsWith("/proxy") || parsed.pathname.startsWith("/api/proxy")) && parsed.searchParams.has("rid");
  } catch {
    return false;
  }
};

export const extractDriveId = (rawUrl: string) => {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isGoogleDriveHost =
      host === "drive.google.com" ||
      host === "drive.usercontent.google.com" ||
      host.endsWith(".c.drive.google.com") ||
      host.includes("googlevideo.com");

    if (!isGoogleDriveHost) return null;

    const queryId = parsed.searchParams.get("driveid") || parsed.searchParams.get("id");
    if (queryId) return queryId;

    const parts = parsed.pathname.split("/").filter(Boolean);
    const dIndex = parts.indexOf("d");
    if (dIndex >= 0 && parts[dIndex + 1]) return parts[dIndex + 1];

    const fileIndex = parts.indexOf("file");
    if (fileIndex >= 0 && parts[fileIndex + 2]) return parts[fileIndex + 2];
    return null;
  } catch {
    return null;
  }
};

export const getDriveRetryUrls = (rawUrl: string) => {
  const driveId = extractDriveId(rawUrl);
  if (!driveId) return [];

  return [
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`,
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`,
  ];
};

export const toFileProtocolUrl = (filePath: string) => {
  // Strip surrounding quotes that can appear in M3U entries or shell-style paths
  const normalized = String(filePath || "").replace(/^["']+|["']+$/g, "").trim().replace(/\\/g, "/");
  if (!normalized) return "";
  if (/^[a-zA-Z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  if (normalized.startsWith("/")) {
    return `file://${encodeURI(normalized)}`;
  }
  return `file://${encodeURI(normalized)}`;
};

export const getPreviewMediaSource = (rawUrl: string) => {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  return value;
};

export const isLikelyLocalFilesystemPath = (rawPath: string) => {
  const value = String(rawPath || "").trim().replace(/^["']|["']$/g, '');
  if (!value) return false;
  if (value.startsWith("file://")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
  if (value.startsWith("/")) return true;
  return false;
};

export const cleanQualityLabel = (label: string) => {
  return String(label || "").replace(/\s*\([^)]*\)\s*$/g, "").trim();
};

export const detectFormat = (url: string, label?: string, itemFormat?: string) => {
  if (itemFormat && itemFormat !== 'UND') return itemFormat;
  const val = String(url || "").toLowerCase();
  const rawLabel = String(label || "");

  if (rawLabel.includes('HEVC')) return 'HEVC';
  if (rawLabel.includes('AVC')) return 'AVC';
  if (rawLabel.includes('AV1')) return 'AV1';
  if (rawLabel.includes('VP9')) return 'VP9';
  if (rawLabel.includes('VP8')) return 'VP8';

  const labelMatch = rawLabel.match(/\(([^)]+)\)\s*$/);
  if (labelMatch) {
    const rawFmt = labelMatch[1].toUpperCase();
    if (rawFmt.includes('HLS') && rawFmt.includes('DASH')) return 'DASH';
    if (rawFmt.includes('HLS')) return 'HLS';
    if (rawFmt.includes('DASH')) return 'DASH';
    if (rawFmt.includes('AV1')) return 'AV1';
    if (rawFmt.includes('HEVC') || rawFmt.includes('H265')) return 'HEVC';
    if (rawFmt.includes('H264') || rawFmt.includes('AVC')) return 'AVC';
    if (rawFmt.includes('VP9')) return 'VP9';
    if (rawFmt.includes('MP4')) return 'MP4';
    if (rawFmt.includes('MKV')) return 'MKV';
    return rawFmt.split(/[ /]/)[0].trim();
  }

  try {
    const parsed = new URL(String(url || ""), typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    if (parsed.pathname.toLowerCase() === "/proxy-hls-mux" || parsed.pathname.toLowerCase() === "/api/proxy-hls-mux") {
      return String(parsed.searchParams.get("format") || "mp4").toLowerCase() === "matroska" ? "MKV" : "MP4";
    }
  } catch { }

  if (isHlsLikeUrl(url)) return 'HLS';
  if (isDashLikeUrl(url)) return 'DASH';

  if (/\.(mp4|m4v)(?:$|\?|#|\/)/i.test(val)) return 'AVC';
  if (/\.(mkv|webm)(?:$|\?|#|\/)/i.test(val)) return 'MKV';
  if (/\.flv(?:$|\?|#|\/)/i.test(val)) return 'FLV';
  if (/\.ts(?:$|\?|#|\/)/i.test(val)) return 'TS';
  if (/\.webm(?:$|\?|#|\/)/i.test(val)) return 'WEBM';
  if (/\.(m3u8|mpegurl)(?:$|\?|#|\/)/i.test(val)) return 'HLS';
  if (/\.mpd(?:$|\?|#|\/)/i.test(val)) return 'DASH';

  if (/[\?&]download[=&]|\/download[\/&?]|(?:^|&)download(?:&|$)/i.test(val)) return 'DL';

  return 'UND';
};

export const normalizeYoutubeQualityOptions = (rawQualities: any) => {
  if (!Array.isArray(rawQualities)) return [{ label: "undefined", value: "undefined", format: "UND" }];

  const normalized = rawQualities
    .map((opt: any) => {
      const val = String(opt?.value || opt?.label || "undefined");
      const rawLabel = String(opt?.label || opt?.value || "undefined");
      return {
        label: cleanQualityLabel(rawLabel),
        value: val,
        audioUrl: opt?.audioUrl || null,
        format: detectFormat(val, rawLabel, opt?.format),
      };
    })
    .filter((opt: any) => !!opt.label && !!opt.value)
    .filter((opt: any, index: number, self: any[]) => index === self.findIndex((t: any) => t.label === opt.label));

  return normalized.length > 0 ? normalized : [{ label: "undefined", value: "undefined", format: "UND" }];
};

export const unwrapProxyTargetUrl = (rawUrl: string) => {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s, typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    if (u.pathname === '/proxy-hls-mux' && u.searchParams.has('video')) {
      return decodeURIComponent(u.searchParams.get('video') || '').trim();
    }
    if ((u.pathname.startsWith('/proxy') || u.pathname.startsWith('/api/proxy')) && u.searchParams.has('url')) {
      return decodeURIComponent(u.searchParams.get('url') || '').trim();
    }
  } catch { }
  return s;
};

export const matchQualityOptionByUrl = (targetUrl: string, opts: Array<{ label: string; value: string }>) => {
  if (!targetUrl || !Array.isArray(opts) || opts.length === 0) return undefined;
  const exact = opts.find((o) => o.value === targetUrl);
  if (exact) return exact;
  const unwrappedTarget = unwrapProxyTargetUrl(targetUrl);
  if (unwrappedTarget) {
    const byTarget = opts.find((o) => unwrapProxyTargetUrl(o.value) === unwrappedTarget);
    if (byTarget) return byTarget;
  }
  const resMatch = unwrappedTarget.match(/[\/_-](2160|1440|1080|720|480|360|240)p?(?:[.\-_/]|$)/i);
  if (resMatch) {
    const resLabel = `${resMatch[1]}p`;
    return opts.find((o) => cleanQualityLabel(o.label) === resLabel);
  }
  return undefined;
};
