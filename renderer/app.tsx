import React, { useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from "react";
import type { HTMLAttributes } from "react";
import type { Transition, Variants } from "motion/react";
import { motion, useAnimation, AnimatePresence } from "motion/react";
import type shaka from 'shaka-player';
import {
  Volume2,
  Volume1,
  VolumeX,
  Settings,
  Gauge,
  ChevronRight,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  ArrowLeft,
  Check,
  X,
  Minus,
  CaptionsOff,
  Maximize2,
  Plus,
  Folder,
  Download,
  Trash2,
  ArrowDownToLine,
  CircleStop,
  CirclePause,
  CirclePlay,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Info,
  Search,
  Loader2,
  FilePlus2,
  ListVideo,
  CaptionsEnabledIcon,
  Globe,
  SquareArrowOutUpRight,
  ArrowRight,
  Star,
  StarFilled,
  GripVertical,
  Edit3,
  RefreshCw,
  AdjustIcon,
  SpeedIcon,
  NormalClosedCaptionIcon,
  AudioLinesIcon,
  FullScreenIcon,
  ClosedCaptionStatusIcon,
  SkipBackStatusIcon,
  SkipForwardStatusIcon,
  CopyIcon,
} from "./icons";
import MediaEncoder from "./media-encoder";
import { CustomSelect } from "./custom-select";
import { SettingsPanel } from "./SettingsPanel";
import { VRViewport } from './vr-engine';
import {
  getElectronApi,
  resolveLocalFilePath,
  authorizeUserLocalPath,
} from "./electron-bridge";
import type { VRProjection } from './vr-engine';
import {
  renderSafeSubtitleNodes,
  normalizeExtractedSubtitlesPayload,
  isAssSubtitleContent,
  parseSubtitles,
  type SubtitleTrack,
} from "./subtitle-utils";
import {
  createAudioSwitchState,
  beginAudioSwitch,
  applyAudioSwitchReply,
  shouldHoldFreezeForAudioSwitch,
  evaluateAudioSwitchReadiness,
  finishAudioSwitch,
  type AudioSwitchState,
} from "./playback-helpers";
import {
  getRuntimeMediaProxyOrigin,
  setRuntimeMediaProxyOrigin,
} from "./subtitles/ass-fonts";
import {
  sanitizeDownloadStem,
  resolveDownloadExtension,
  createDefaultDownloadInfo,
  getDisplayEta,
} from "./downloads/download-utils";
import { useDownloads } from "./hooks/useDownloads";
import { useSubtitles } from "./hooks/useSubtitles";
import { usePlaybackEngine } from "./hooks/usePlaybackEngine";

// Compile-time feature flag: true when built with `npm run build:pw`
declare const __AETHER_PW__: boolean;

const RoundedPlay = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M6 5.653c0-1.426 1.529-2.33 2.779-1.643l10.54 6.348c1.295.712 1.295 2.573 0 3.285L9.32 19.991c-1.25.687-2.779-.217-2.779-1.643V5.653z" />
  </svg>
);

const RoundedPause = ({ className }: { className?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <rect x="6" y="4" width="4" height="16" rx="1.5" />
    <rect x="14" y="4" width="4" height="16" rx="1.5" />
  </svg>
);

const CustomPictureInPicture = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <path d="M2 10h6V4M2 4l5.2 5.2" />
    <path d="M21 10V7a2 2 0 0 0-2-2h-7" />
    <path d="M3 14v2a2 2 0 0 0 2 2h3" />
    <rect x="12" y="14" width="10" height="7" rx="1" />
  </svg>
);

const RectangleGoggles = ({ className, strokeWidth = 2.5, fill = "none", style }: { className?: string; strokeWidth?: number; fill?: string; style?: React.CSSProperties }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill={fill}
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    style={style}
  >
    <path d="M20 6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-4a2 2 0 0 1-1.6-.8l-1.6-2.13a1 1 0 0 0-1.6 0L9.6 17.2A2 2 0 0 1 8 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
  </svg>
);

export interface LoaderCircleIconHandle {
  startAnimation: () => void;
  stopAnimation: () => void;
}

interface LoaderCircleIconProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
}

const G_VARIANTS: Variants = {
  normal: { rotate: 0 },
  animate: {
    rotate: 360,
    transition: {
      repeat: Number.POSITIVE_INFINITY,
      duration: 0.8,
      ease: "linear",
    },
  },
};

const DEFAULT_TRANSITION: Transition = {
  type: "spring",
  stiffness: 50,
  damping: 10,
};

const LoaderCircleIcon = forwardRef<
  LoaderCircleIconHandle,
  LoaderCircleIconProps
>(({ onMouseEnter, onMouseLeave, className, size = 16, ...props }, ref) => {
  const controls = useAnimation();
  const isControlledRef = useRef(false);

  useImperativeHandle(ref, () => {
    isControlledRef.current = true;

    return {
      startAnimation: () => controls.start("animate"),
      stopAnimation: () => controls.start("normal"),
    };
  });

  // Auto-start animation and keep it running
  useEffect(() => {
    controls.start("animate");
  }, [controls]);

  return (
    <div
      className={className || ""}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size }}
      {...props}
    >
      <svg
        fill="none"
        height="100%"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        viewBox="0 0 24 24"
        width="100%"
        xmlns="http://www.w3.org/2000/svg"
      >
        <motion.path
          animate={controls}
          d="M21 12a9 9 0 1 1-6.219-8.56"
          style={{ transformOrigin: "12px 12px" }}
          transition={DEFAULT_TRANSITION}
          variants={G_VARIANTS}
        />
      </svg>
    </div>
  );
});

LoaderCircleIcon.displayName = "LoaderCircleIcon";

const ShimmerTitle = ({ text, isShimmering, isLive, onOverflowChange, onInfoClick, onOpenFileDialog }: { text: string, isShimmering: boolean, isLive?: boolean, onOverflowChange?: (overflowing: boolean) => void, onInfoClick?: () => void, onOpenFileDialog?: () => void }) => {
  const [displayText, setDisplayText] = useState(text);
  const [displayLive, setDisplayLive] = useState(!!isLive);
  const [displayShimmering, setDisplayShimmering] = useState(isShimmering);
  const [animState, setAnimState] = useState<"idle" | "entering" | "exiting">("idle");
  const [iconAnimState, setIconAnimState] = useState<"idle" | "entering" | "exiting">("idle");
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iconTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const animStateRef = useRef(animState);
  animStateRef.current = animState;
  const iconAnimStateRef = useRef(iconAnimState);
  iconAnimStateRef.current = iconAnimState;
  const textRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    if (text === displayText && !!isLive === displayLive) {
      if (animStateRef.current === "idle") return;
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      setAnimState("entering");
      timeoutRef.current = setTimeout(() => {
        setAnimState("idle");
      }, 350);
      return;
    }

    // Clear any pending transition
    if (timeoutRef.current) clearTimeout(timeoutRef.current);

    // Start exit animation
    setAnimState("exiting");

    // After exit completes (250ms), swap text and enter
    timeoutRef.current = setTimeout(() => {
      setDisplayText(text);
      setDisplayLive(!!isLive);
      setAnimState("entering");

      // After enter completes (350ms), go idle
      timeoutRef.current = setTimeout(() => {
        setAnimState("idle");
      }, 350);
    }, 250);

    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, [text, isLive]);

  // Handle independent icon animation state based on shimmering
  useEffect(() => {
    if (isShimmering === displayShimmering) {
      if (iconAnimStateRef.current === "idle") return;
      if (iconTimeoutRef.current) clearTimeout(iconTimeoutRef.current);
      setIconAnimState("entering");
      iconTimeoutRef.current = setTimeout(() => {
        setIconAnimState("idle");
      }, 350);
      return;
    }

    if (iconTimeoutRef.current) clearTimeout(iconTimeoutRef.current);
    setIconAnimState("exiting");

    iconTimeoutRef.current = setTimeout(() => {
      setDisplayShimmering(isShimmering);
      setIconAnimState("entering");

      iconTimeoutRef.current = setTimeout(() => {
        setIconAnimState("idle");
      }, 350);
    }, 250);

    return () => {
      if (iconTimeoutRef.current) clearTimeout(iconTimeoutRef.current);
    };
  }, [isShimmering, displayShimmering]);

  // Check if text overflows and calculate scroll distance
  useEffect(() => {
    const checkOverflow = () => {
      const textEl = measureRef.current;
      const containerEl = containerRef.current;
      if (textEl && containerEl) {
        const textWidth = textEl.scrollWidth;
        const containerWidth = containerEl.clientWidth;
        const overflows = textWidth > containerWidth + 2;
        if (isOverflowing !== overflows) {
          setIsOverflowing(overflows);
          onOverflowChange?.(overflows);
        }
      }
    };
    checkOverflow();
    const raf = requestAnimationFrame(checkOverflow);
    return () => cancelAnimationFrame(raf);
  }, [displayText, onOverflowChange, isOverflowing]);

  let IconComponent: any = Plus;
  const lowerText = displayText.toLowerCase();

  if (lowerText.includes("connecting")) IconComponent = LoaderCircleIcon;
  else if (lowerText.includes("resolving") || lowerText.includes("detecting") || lowerText.includes("analyzing") || lowerText.includes("seeking")) IconComponent = Search;
  else if (
    lowerText.includes("loading") ||
    lowerText.includes("preparing") ||
    lowerText.includes("buffering") ||
    lowerText.includes("transcoding") ||
    lowerText.includes("retrying") ||
    lowerText.includes("reconnecting") ||
    lowerText.includes("backup")
  ) IconComponent = Loader2;
  else if (displayShimmering) IconComponent = LoaderCircleIcon;
  else if (!displayShimmering && lowerText !== "awaiting media source") IconComponent = Info;
  else IconComponent = Plus;

  return (
    <div className={`title-status-wrapper w-full ${animState}`}>
      <div className={`icon-anim-wrapper flex shrink-0 ${iconAnimState}`}>
        {IconComponent === Info && onInfoClick ? (
          <IconComponent
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onInfoClick();
            }}
            className="h-4 w-4 shrink-0 text-white/80 hover:text-white transition-colors cursor-pointer"
            title="Media Details"
          />
        ) : IconComponent === Plus ? (
          <IconComponent
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onOpenFileDialog?.();
            }}
            className="h-4 w-4 shrink-0 text-white/80 hover:text-white transition-colors cursor-pointer"
            title="Open file (Ctrl+O)"
          />
        ) : (
          <IconComponent className={`h-4 w-4 shrink-0 text-white/80 ${IconComponent === Loader2 ? 'animate-spin' : ''}`} />
        )}
      </div>
      <div ref={containerRef} className="title-marquee-container">
        <div
          ref={textRef}
          className={`title-marquee-wrapper ${isOverflowing ? 'overflowing' : ''}`}
        >
          <span ref={measureRef} className={`title-status-text ${isShimmering ? 'is-shimmering' : ''}`}>
            {displayText}
          </span>
          {isOverflowing && (
            <span className={`title-status-text ${isShimmering ? 'is-shimmering' : ''}`} style={{ paddingLeft: '48px' }}>
              {displayText}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

// ── Frame Rate Row for Media Info modal ──
// Uses ffprobe's streamFps when available, otherwise measures FPS from the video element.
const FrameRateRow = ({ videoRef, streamFps }: { videoRef: React.RefObject<HTMLVideoElement | null>; streamFps: number | null }) => {
  const [measuredFps, setMeasuredFps] = useState<number | null>(null);
  const [measureDone, setMeasureDone] = useState(false);

  useEffect(() => {
    if (streamFps) { setMeasureDone(true); return; }
    const video = videoRef.current;
    if (!video || !('requestVideoFrameCallback' in video)) {
      setMeasureDone(true);
      return;
    }

    let startMediaTime = -1;
    let frameCount = 0;
    let rafId: number | null = null;
    let settled = false;

    const snapToCommon = (raw: number): number => {
      const targets = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];
      for (const t of targets) {
        if (Math.abs(raw - t) <= 1.2) return Math.round(t);
      }
      return Math.round(raw);
    };

    const finalize = (fc: number, elapsed: number) => {
      if (fc >= 3 && elapsed > 0.05) {
        const rawFps = fc / elapsed;
        if (rawFps >= 5 && rawFps <= 120) {
          setMeasuredFps(snapToCommon(rawFps));
        }
      }
      setMeasureDone(true);
    };

    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      if (settled) return;

      if (startMediaTime < 0) {
        startMediaTime = metadata.mediaTime;
        frameCount = 0;
        rafId = (video as any).requestVideoFrameCallback(onFrame);
        return;
      }

      frameCount++;
      const elapsed = metadata.mediaTime - startMediaTime;

      // Primary: 15+ frames over 0.3s+ of media time
      if (frameCount >= 15 && elapsed >= 0.3) {
        settled = true;
        finalize(frameCount, elapsed);
        return;
      }

      rafId = (video as any).requestVideoFrameCallback(onFrame);
    };

    rafId = (video as any).requestVideoFrameCallback(onFrame);

    // Safety timeout: after 4 seconds, accept whatever we have
    const safetyTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (rafId !== null) {
        try { (video as any).cancelVideoFrameCallback(rafId); } catch { }
      }
      const elapsed = startMediaTime >= 0 ? ((video as any).currentTime - startMediaTime) : 0;
      finalize(frameCount, elapsed > 0 ? elapsed : 0);
    }, 4000);

    return () => {
      settled = true;
      clearTimeout(safetyTimer);
      if (rafId !== null) {
        try { (video as any).cancelVideoFrameCallback(rafId); } catch { }
      }
    };
  }, [streamFps, videoRef]);

  const fps = streamFps || measuredFps;

  return (
    <div className="flex justify-between items-center">
      <span className="text-sm text-white">Frame Rate</span>
      <span className="text-sm text-white/50">
        {fps ? `${fps} fps` : (measureDone ? '-' : 'Measuring...')}
      </span>
    </div>
  );
};

const ModalMarqueeTitle = ({ text }: { text: string }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    const checkOverflow = () => {
      if (containerRef.current && measureRef.current) {
        const containerWidth = containerRef.current.offsetWidth;
        const textWidth = measureRef.current.offsetWidth;
        setIsOverflowing(textWidth > containerWidth);
      }
    };
    checkOverflow();
    const raf = requestAnimationFrame(checkOverflow);
    return () => cancelAnimationFrame(raf);
  }, [text]);

  return (
    <div ref={containerRef} className={`title-marquee-container flex max-w-[60%] ${isOverflowing ? 'justify-start' : 'justify-end'}`}>
      <div className={`title-marquee-wrapper ${isOverflowing ? 'overflowing' : ''}`}>
        <span ref={measureRef} className="text-sm text-white/50 font-medium whitespace-nowrap">
          {text}
        </span>
        {isOverflowing && (
          <span className="text-sm text-white/50 font-medium whitespace-nowrap" style={{ paddingLeft: '48px' }}>
            {text}
          </span>
        )}
      </div>
    </div>
  );
};


const formatTime = (time: number) => {
  if (isNaN(time)) return "0:00";
  const s = Math.floor(time % 60);
  const m = Math.floor(time / 60) % 60;
  const h = Math.floor(time / 3600);
  const ss = s < 10 ? `0${s}` : s;
  const mm = m < 10 ? `0${m}` : m;
  return h === 0 ? `${mm}:${ss}` : `${h}:${mm}:${ss}`;
};

const resolveDirectVideoUrl = (rawUrl: string) => {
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
    const hasVideoMime = mimeType.startsWith("video/") || mimeType.includes("mpegurl") || mimeType.includes("x-mpegurl");

    if (isDriveVideoPlayback || hasVideoMime) {
      return {
        url: rawUrl,
        title: pathParts[pathParts.length - 1] || "Online Video",
      };
    }

    return null;
  } catch {
    return null;
  }
};

const normalizeOnlineUrl = (rawUrl: string) => {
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

const sanitizeOnlineUrl = (rawUrl: string) => {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  const matched = trimmed.match(/https?:\/\/\S+/i);
  const candidate = matched ? matched[0] : trimmed;
  return candidate.replace(/[\])}"'.,;!?\u2026]+$/g, "");
};

const isDrivePlaybackLike = (rawUrl: string) => {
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
// Shaka Player handles stream playback for HLS and DASH.



const isHlsLikeUrl = (rawUrl: string) => {
  const value = String(rawUrl || "").toLowerCase();
  if (!value) return false;
  if (/\.m3u8(?:$|\?|#)/i.test(value)) return true;
  if (value.includes("mpegurl")) return true;
  if (value.includes("media=hls") || value.includes("/hls/")) return true;
  if (/\/local-media\?path=.*\.m3u8/i.test(value)) return true;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith('/proxy') && parsed.searchParams.has('url')) {
      const target = decodeURIComponent(parsed.searchParams.get('url')!).toLowerCase();
      return /\.m3u8(?:$|\?|#)/i.test(target) || target.includes('mpegurl') || target.includes('media=hls') || target.includes('/hls/');
    }
  } catch { }
  return false;
};

const isDashLikeUrl = (rawUrl: string) => {
  const value = String(rawUrl || "").toLowerCase();
  if (/\.mpd(?:$|\?|#)/i.test(value)) return true;
  if (value.includes('dash')) return true;

  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.startsWith('/proxy') && parsed.searchParams.has('url')) {
      const target = decodeURIComponent(parsed.searchParams.get('url')!).toLowerCase();
      return /\.mpd(?:$|\?|#)/i.test(target) || target.includes('dash');
    }
  } catch { }
  return false;
};

const isProtectedProxyUrl = (rawUrl: string) => {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    return parsed.pathname.startsWith("/proxy") && parsed.searchParams.has("rid");
  } catch {
    return false;
  }
};

const extractDriveId = (rawUrl: string) => {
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

const getDriveRetryUrls = (rawUrl: string) => {
  const driveId = extractDriveId(rawUrl);
  if (!driveId) return [];

  return [
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`,
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`,
  ];
};

const toFileProtocolUrl = (filePath: string) => {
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

const getPreviewMediaSource = (rawUrl: string) => {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  return value;
};


const isLikelyLocalFilesystemPath = (rawPath: string) => {
  const value = String(rawPath || "").trim().replace(/^["']|["']$/g, '');
  if (!value) return false;
  if (value.startsWith("file://")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
  if (value.startsWith("/")) return true;
  return false;
};

const normalizeYoutubeQualityOptions = (rawQualities: any) => {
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

const detectFormat = (url: string, label?: string, itemFormat?: string) => {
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

const cleanQualityLabel = (label: string) => {
  return String(label || "").replace(/\s*\([^)]*\)\s*$/g, "").trim();
};

const unwrapProxyTargetUrl = (rawUrl: string) => {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.pathname.startsWith('/proxy') && u.searchParams.has('url')) {
      return decodeURIComponent(u.searchParams.get('url') || '').trim();
    }
  } catch { }
  return s;
};

const matchQualityOptionByUrl = (targetUrl: string, opts: Array<{ label: string; value: string }>) => {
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

const getLanguageDisplayName = (language?: string | null, label?: string | null) => {
  const cleanLanguage = String(language || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  const primaryLanguage = cleanLanguage.split("-")[0] || "";

  if (["pt-br"].includes(cleanLanguage)) return "Portuguese (Brazil)";
  if (["es-419", "es-mx"].includes(cleanLanguage)) return "Spanish (Latin America)";
  if (["zh-hans", "zh-cn"].includes(cleanLanguage)) return "Chinese (Simplified)";
  if (["zh-hant", "zh-tw", "zh-hk"].includes(cleanLanguage)) return "Chinese (Traditional)";

  if (["eng", "en", "english"].includes(primaryLanguage)) return "English";
  if (["ara", "ar", "arabic"].includes(primaryLanguage)) return "Arabic";
  if (["spa", "es", "spanish"].includes(primaryLanguage)) return "Spanish";
  if (["jpn", "ja", "japanese"].includes(primaryLanguage)) return "Japanese";
  if (["kor", "ko", "korean"].includes(primaryLanguage)) return "Korean";
  if (["chi", "zho", "zh", "chs", "cht", "chinese"].includes(primaryLanguage)) return "Chinese";
  if (["fre", "fra", "fr", "french"].includes(primaryLanguage)) return "French";
  if (["ger", "deu", "de", "german"].includes(primaryLanguage)) return "German";
  if (["hin", "hi", "hindi"].includes(primaryLanguage)) return "Hindi";
  if (["ind", "id", "in", "indonesian"].includes(primaryLanguage)) return "Indonesian";
  if (["tel", "te", "telugu"].includes(primaryLanguage)) return "Telugu";
  if (["tam", "ta", "tamil"].includes(primaryLanguage)) return "Tamil";
  if (["mal", "ml", "malayalam"].includes(primaryLanguage)) return "Malayalam";
  if (["kan", "kn", "kannada"].includes(primaryLanguage)) return "Kannada";
  if (["ben", "bn", "bangla", "bengali"].includes(primaryLanguage)) return "Bangla";
  if (["mar", "mr", "marathi"].includes(primaryLanguage)) return "Marathi";
  if (["guj", "gu", "gujarati"].includes(primaryLanguage)) return "Gujarati";
  if (["pun", "pan", "pa", "panjabi", "punjabi"].includes(primaryLanguage)) return "Punjabi";
  if (["por", "pt", "portuguese"].includes(primaryLanguage)) return "Portuguese";
  if (["rus", "ru", "russian"].includes(primaryLanguage)) return "Russian";
  if (["urd", "ur", "urdu"].includes(primaryLanguage)) return "Urdu";
  if (["ita", "it", "italian"].includes(primaryLanguage)) return "Italian";
  if (["tur", "tr", "turkish"].includes(primaryLanguage)) return "Turkish";
  if (["vie", "vi", "vietnamese"].includes(primaryLanguage)) return "Vietnamese";
  if (["tha", "th", "thai"].includes(primaryLanguage)) return "Thai";
  if (["pol", "pl", "polish"].includes(primaryLanguage)) return "Polish";
  if (["ukr", "uk", "ukrainian"].includes(primaryLanguage)) return "Ukrainian";
  if (["dut", "nld", "nl", "dutch"].includes(primaryLanguage)) return "Dutch";
  if (["gre", "ell", "el", "greek"].includes(primaryLanguage)) return "Greek";
  if (["swe", "sv", "swedish"].includes(primaryLanguage)) return "Swedish";
  if (["rum", "ron", "ro", "romanian"].includes(primaryLanguage)) return "Romanian";
  if (["hun", "hu", "hungarian"].includes(primaryLanguage)) return "Hungarian";
  if (["cze", "ces", "cs", "czech"].includes(primaryLanguage)) return "Czech";
  if (["per", "fas", "fa", "persian", "farsi"].includes(primaryLanguage)) return "Persian";
  if (["fil", "tgl", "tl", "filipino", "tagalog"].includes(primaryLanguage)) return "Filipino";

  const lowerLabel = String(label || "").trim().toLowerCase();
  if (/\beng(?:lish)?\b/.test(lowerLabel)) return "English";
  if (/\bara(?:bic)?\b/.test(lowerLabel)) return "Arabic";
  if (/\bspa(?:nish)?\b/.test(lowerLabel)) return "Spanish";
  if (/\bjpn|japanese\b/.test(lowerLabel)) return "Japanese";
  if (/\bkor|korean\b/.test(lowerLabel)) return "Korean";
  if (/\bchi|chinese\b/.test(lowerLabel)) return "Chinese";
  if (/\bger|german\b/.test(lowerLabel)) return "German";
  if (/\bfra|fre|french\b/.test(lowerLabel)) return "French";
  if (/\bhin|hindi\b/.test(lowerLabel)) return "Hindi";
  if (/\bind|indonesian\b/.test(lowerLabel)) return "Indonesian";
  if (/\btel|telugu\b/.test(lowerLabel)) return "Telugu";
  if (/\btam|tamil\b/.test(lowerLabel)) return "Tamil";
  if (/\bmal|malayalam\b/.test(lowerLabel)) return "Malayalam";
  if (/\bkan|kannada\b/.test(lowerLabel)) return "Kannada";
  if (/\bben|bengali\b/.test(lowerLabel)) return "Bengali";
  if (/\bmar|marathi\b/.test(lowerLabel)) return "Marathi";
  if (/\bguj|gujarati\b/.test(lowerLabel)) return "Gujarati";
  if (/\bpun|punjabi\b/.test(lowerLabel)) return "Punjabi";
  if (/\bpor|portuguese\b/.test(lowerLabel)) return "Portuguese";
  if (/\brus|russian\b/.test(lowerLabel)) return "Russian";
  if (/\burdu\b/.test(lowerLabel)) return "Urdu";
  if (/\bita|italian\b/.test(lowerLabel)) return "Italian";
  if (/\btur|turkish\b/.test(lowerLabel)) return "Turkish";
  if (/\bvie|vietnamese\b/.test(lowerLabel)) return "Vietnamese";
  if (/\btha|thai\b/.test(lowerLabel)) return "Thai";
  if (/\bpol|polish\b/.test(lowerLabel)) return "Polish";
  if (/\bukr|ukrainian\b/.test(lowerLabel)) return "Ukrainian";
  if (/\bdut|dutch\b/.test(lowerLabel)) return "Dutch";
  if (/\bgre|greek\b/.test(lowerLabel)) return "Greek";
  if (/\bswe|swedish\b/.test(lowerLabel)) return "Swedish";
  if (/\brum|romanian\b/.test(lowerLabel)) return "Romanian";
  if (/\bhun|hungarian\b/.test(lowerLabel)) return "Hungarian";
  if (/\bcze|czech\b/.test(lowerLabel)) return "Czech";
  if (/\bper|persian|farsi\b/.test(lowerLabel)) return "Persian";

  return "";
};

const resolvePreferredAudioLanguage = (prefLang: string | null): string => {
  const code = String(prefLang || 'media').trim().toLowerCase();
  if (code === 'media') return 'media';
  if (code === 'system') {
    try {
      const navLang = navigator.language || (navigator.languages && navigator.languages[0]) || 'en';
      return navLang.split(/[-_]/)[0].toLowerCase();
    } catch {
      return 'en';
    }
  }
  return code;
};
const cleanTrackName = (name: string | null | undefined, language?: string | null) => {
  if (!name) return "";
  let cleaned = String(name).replace(/[\s\-\[\]\(\)]*[A-Za-z0-9\-]+\.(?:com|org|net|me|co|tv|xyz|io|us|uk|in|biz|info|site|online)\b[\s\-\[\]\(\)]*/ig, '');
  // Strip trailing bracketed/parenthesized language tags: e.g. [eng], (hin), [en], [hi], [und]
  cleaned = cleaned.replace(/\s*[\(\[]\s*(?:[a-z]{2,3}|und)\s*[\)\]]\s*$/i, '');
  // Strip trailing or leading delimiter language tags: e.g. "- eng", "- hin", "– eng", ": hin"
  cleaned = cleaned.replace(/\s*[-–—:]\s*(?:[a-z]{2,3}|und)\s*$/i, '');
  cleaned = cleaned.replace(/^\s*(?:[a-z]{2,3}|und)\s*[-–—:]\s*/i, '');
  if (language) {
    const l = String(language).trim().toLowerCase();
    cleaned = cleaned.replace(new RegExp(`\\s*[-–—:]\\s*${l}\\s*$`, 'i'), '');
    cleaned = cleaned.replace(new RegExp(`\\s*[\\[\\(]\\s*${l}\\s*[\\]\\)]\\s*$`, 'i'), '');
  }
  cleaned = cleaned.replace(/^[\s\-\|:]+|[\s\-\|:]+$/g, '').trim();
  if (cleaned.startsWith('(') && !cleaned.includes(')')) cleaned = cleaned.slice(1).trim();
  if (cleaned.startsWith('[') && !cleaned.includes(']')) cleaned = cleaned.slice(1).trim();
  if (cleaned.endsWith(')') && !cleaned.includes('(')) cleaned = cleaned.slice(0, -1).trim();
  if (cleaned.endsWith(']') && !cleaned.includes('[')) cleaned = cleaned.slice(0, -1).trim();
  if (cleaned.includes('(') && !cleaned.includes(')')) cleaned += ')';
  if (cleaned.includes('[') && !cleaned.includes(']')) cleaned += ']';
  return cleaned;
};

const buildLocalTrackTitle = (
  baseLabel: string,
  language?: string | null,
  disposition?: any,
  trackType?: 'audio' | 'subtitle'
) => {
  let cleanBase = cleanTrackName(String(baseLabel || "").trim(), language);
  const langName = getLanguageDisplayName(language || cleanBase);
  const lowerBase = cleanBase.toLowerCase();
  const cleanLang = String(language || "").trim().toLowerCase();

  // If cleanBase is just an ISO code or matches language / generic words, clear it so it doesn't duplicate
  if (
    lowerBase === cleanLang ||
    ["eng", "en", "hin", "hi", "und", "jpn", "ja", "spa", "es", "fre", "fra", "fr", "ger", "de", "kor", "ko", "chi", "zho", "zh"].includes(lowerBase) ||
    (langName && lowerBase === langName.toLowerCase()) ||
    lowerBase.startsWith("track ") ||
    lowerBase.startsWith("subtitle ") ||
    lowerBase.startsWith("audio track ") ||
    lowerBase.startsWith("audio ")
  ) {
    cleanBase = "";
  }

  // Determine disposition suffix (Forced, SDH, Commentary, etc.)
  let dispTag = "";
  const isForced = Number(disposition?.forced) === 1 || Boolean(disposition?.forced);
  const isHearingImpaired = Number(disposition?.hearing_impaired) === 1 || Boolean(disposition?.hearing_impaired) || Number(disposition?.captions) === 1;
  const isCommentary = Number(disposition?.comment) === 1 || Number(disposition?.commentary) === 1;
  const isDesc = Number(disposition?.descriptions) === 1 || Number(disposition?.visual_impaired) === 1;

  if (isForced && !/forced/i.test(cleanBase)) {
    dispTag = "Forced";
  } else if (isHearingImpaired && !/sdh|cc|impaired/i.test(cleanBase)) {
    dispTag = "SDH";
  } else if (isCommentary && !/commentary/i.test(cleanBase)) {
    dispTag = "Commentary";
  } else if (isDesc && !/descriptive|description/i.test(cleanBase)) {
    dispTag = "Audio Description";
  }

  // If cleanBase is a standalone tag like "SDH", "CC", "Forced", format it cleanly
  if (/^[\(\[]?(?:sdh|cc|forced|commentary|dubtitle|signs|songs)[\)\]]?$/i.test(cleanBase)) {
    dispTag = cleanBase.replace(/[\(\)\[\]]/g, '').toUpperCase();
    cleanBase = "";
  }

  // Construct base title:
  let finalTitle = "";
  if (cleanBase) {
    if (langName && !cleanBase.toLowerCase().includes(langName.toLowerCase())) {
      finalTitle = `${langName} - ${cleanBase}`;
    } else {
      finalTitle = cleanBase;
    }
  } else {
    finalTitle = langName || String(baseLabel || "").trim() || (trackType === 'subtitle' ? "Subtitle" : "Track");
  }

  // Append disposition tag if present and not already in finalTitle
  if (dispTag && !finalTitle.toLowerCase().includes(dispTag.toLowerCase())) {
    finalTitle = `${finalTitle} (${dispTag})`;
  }

  return finalTitle;
};

const disambiguateTrackTitles = <T extends { title?: string | null; label?: string }>(tracks: T[]): T[] => {
  const counts = new Map<string, number>();
  for (const t of tracks) {
    const name = t.title || t.label || "";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const seen = new Map<string, number>();
  return tracks.map((t) => {
    const name = t.title || t.label || "";
    if ((counts.get(name) || 0) > 1) {
      const idx = (seen.get(name) || 0) + 1;
      seen.set(name, idx);
      const uniqueName = `${name} (${idx})`;
      return { ...t, title: uniqueName, label: uniqueName };
    }
    return t;
  });
};

const deriveLocalSubtitleBadge = (track: any, rawLabel: string) => {
  const candidates = [
    track?.format,
    track?.codec,
    track?.codecName,
    track?.codec_name,
    track?.type,
    track?.mimeType,
    rawLabel,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim());

  for (const value of candidates) {
    const lower = value.toLowerCase();
    if (/\bass\b|\bssa\b/.test(lower)) return "ASS";
    if (/\bsrt\b|subrip/.test(lower)) return "SRT";
    if (/\bvtt\b|webvtt/.test(lower)) return "VTT";
    if (/\bpgs\b/.test(lower)) return "PGS";
    if (/\bsub\b|vobsub/.test(lower)) return "SUB";
    if (/\bttml\b/.test(lower)) return "TTML";
  }

  return "SUB";
};

const deriveLocalAudioBadge = (track: any, rawLabel: string) => {
  const candidates = [
    track?.format,
    track?.codec,
    track?.codecName,
    track?.codec_name,
    track?.mimeType,
    rawLabel,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim());

  for (const value of candidates) {
    const lower = value.toLowerCase();
    if (/\baac\b/.test(lower)) return "AAC";
    if (/\be-?ac-?3\b|\bddp\b|dolby digital plus/.test(lower)) return "EAC3";
    if (/\bac-?3\b|\bdd\b|dolby digital/.test(lower)) return "AC3";
    if (/\bmp3\b|mpeg layer 3/.test(lower)) return "MP3";
    if (/\bflac\b/.test(lower)) return "FLAC";
    if (/\bopus\b/.test(lower)) return "OPUS";
    if (/\bvorbis\b/.test(lower)) return "VORBIS";
    if (/\bpcm\b|\blpcm\b/.test(lower)) return "PCM";
    if (/\btruehd\b/.test(lower)) return "TRUEHD";
    if (/\bdts[- ]?hd\b/.test(lower)) return "DTS-HD";
    if (/\bdts\b/.test(lower)) return "DTS";
  }

  return "AUD";
};

const formatTrackLabel = (baseLabel: string, language?: string | null, disposition?: any, trackType?: 'audio' | 'subtitle') => {
  return buildLocalTrackTitle(baseLabel, language, disposition, trackType);
};

interface Chapter {
  id: number | string;
  startTime: number;
  endTime: number;
  title: string;
}

interface ChapterPart {
  id: string;
  startTime: number;
  title: string;
}

interface PlaylistEntry {
  id: string;
  name: string;
  url: string;
  duration: number;
  group: string;
  logo: string;
  originalIndex: number;
  isHidden: boolean;
  isFavorite: boolean;
  httpHeaders?: Record<string, string>;
  drmKeys?: Record<string, string>;
}

interface Playlist {
  id: string;
  name: string;
  source: 'local' | 'remote';
  sourceUrl: string;
  entries: PlaylistEntry[];
  groups: string[];
  lastUpdated: number;
  autoRefresh: boolean;
}

const RecordingTimer = ({ startTime }: { startTime: number }) => {
  const [elapsed, setElapsed] = useState(Date.now() - startTime);

  useEffect(() => {
    const interval = setInterval(() => {
      setElapsed(Date.now() - startTime);
    }, 1000);
    return () => clearInterval(interval);
  }, [startTime]);

  const s = Math.floor(elapsed / 1000) % 60;
  const m = Math.floor(elapsed / 60000) % 60;
  const h = Math.floor(elapsed / 3600000);

  const ss = s < 10 ? `0${s}` : s;
  const mm = m < 10 ? `0${m}` : m;

  if (h > 0) {
    const hh = h < 10 ? `0${h}` : h;
    return <span>{hh}:{mm}:{ss}</span>;
  }
  return <span>{mm}:{ss}</span>;
}; const PlCardMarquee = ({ text, className, textClassName, style }: { text: string, className?: string, textClassName?: string, style?: React.CSSProperties }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    // Check overflow once on mount
    if (textRef.current && containerRef.current) {
      setIsOverflowing(textRef.current.scrollWidth > containerRef.current.clientWidth + 2);
    }
  }, [text]);

  return (
    <div ref={containerRef} className={`title-marquee-container ${className || ''}`} style={style}>
      <div className={`title-marquee-wrapper ${isOverflowing ? 'can-overflow' : 'justify-center h-full'}`}>
        <span ref={textRef} className={`${textClassName || ''} truncate-when-not-hovered`}>
          {text}
        </span>
        {isOverflowing && (
          <span className={`${textClassName || ''} marquee-duplicate`} style={{ paddingLeft: '48px' }}>
            {text}
          </span>
        )}
      </div>
    </div>
  );
};

const loadedLogoCache = new Set<string>();

const PlaylistEntryLogo = React.memo(({ logo }: { logo?: string; fallbackIcon?: string }) => {
  const [isLoaded, setIsLoaded] = useState(() => Boolean(logo && loadedLogoCache.has(logo)));
  const [hasError, setHasError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (!logo) {
      setIsLoaded(false);
      setHasError(false);
      return;
    }

    if (loadedLogoCache.has(logo)) {
      setIsLoaded(true);
      setHasError(false);
      return;
    }

    setIsLoaded(false);
    setHasError(false);

    // Immediate preload probe so cached or parallel network images resolve instantly
    const probe = new Image();
    probe.src = logo;
    if (probe.complete && probe.naturalWidth > 0) {
      loadedLogoCache.add(logo);
      setIsLoaded(true);
      return;
    }

    probe.onload = () => {
      loadedLogoCache.add(logo);
      setIsLoaded(true);
    };

    probe.onerror = () => {
      if (!loadedLogoCache.has(logo)) {
        setHasError(true);
      }
    };
  }, [logo]);

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      if (logo) loadedLogoCache.add(logo);
      setIsLoaded(true);
    }
  });

  if (!logo || hasError) {
    return (
      <div className="w-full h-full flex items-center justify-center rounded-xl bg-white/[0.02]">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="lucide lucide-image preview-icon w-6 h-6 text-white/20 select-none pointer-events-none"
        >
          <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
        </svg>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full flex items-center justify-center overflow-hidden">
      {!isLoaded && (
        <div className="pl-logo-skeleton absolute inset-0 flex items-center justify-center rounded-xl bg-white/[0.04] border border-white/[0.06]">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="lucide lucide-image preview-icon w-6 h-6 text-white/35 select-none pointer-events-none"
          >
            <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
            <circle cx="9" cy="9" r="2" />
            <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
          </svg>
        </div>
      )}
      <img
        ref={imgRef}
        src={logo}
        alt=""
        className={`w-full h-full object-contain p-1 select-none pointer-events-none transition-all duration-400 ease-[cubic-bezier(0.16,1,0.3,1)] ${isLoaded
          ? 'opacity-100 scale-100 blur-0'
          : 'opacity-0 scale-90 blur-sm pointer-events-none absolute inset-0'
          }`}
        onLoad={() => {
          if (logo) loadedLogoCache.add(logo);
          setIsLoaded(true);
        }}
        onError={() => {
          if (!logo || !loadedLogoCache.has(logo)) {
            setHasError(true);
          }
        }}
      />
    </div>
  );
});

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const activeEngineRef = useRef<'shaka' | 'native' | null>(null);
  const ttmlRenderingRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const canvasRecorderRef = useRef<MediaRecorder | null>(null);
  const canvasRecordingIdRef = useRef<string>('');
  const audioOutputDeviceIdRef = useRef<string>(localStorage.getItem('pref_audioOutputDevice') || 'default');

  const applyAudioSinkId = useCallback(async (element: HTMLMediaElement | null, sinkId: string) => {
    if (!element || typeof (element as any).setSinkId !== 'function') return;
    try {
      const targetId = (sinkId === 'default' || !sinkId) ? '' : sinkId;
      await (element as any).setSinkId(targetId);
      console.log(`[AUDIO-DEVICE] Successfully applied sinkId "${targetId || 'default'}" to element`);
    } catch (err: any) {
      console.warn(`[AUDIO-DEVICE] Failed to apply sinkId "${sinkId}":`, err);
      if (sinkId !== 'default' && sinkId !== '') {
        try { await (element as any).setSinkId(''); } catch { }
      }
    }
  }, []);

  const updateMediaAudioSink = useCallback(async (deviceId?: string) => {
    const target = deviceId ?? audioOutputDeviceIdRef.current ?? 'default';
    audioOutputDeviceIdRef.current = target;
    await Promise.all([
      applyAudioSinkId(videoRef.current, target),
      applyAudioSinkId(audioRef.current, target),
    ]);
  }, [applyAudioSinkId]);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressAreaRef = useRef<HTMLDivElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const hideControlsTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRetrySeekTimeRef = useRef<number | null>(null);
  const statusHideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsCloseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preserveQualityOptionsRef = useRef(false);
  const preserveAudioTracksRef = useRef(false);
  const userManualAudioSelectionRef = useRef(false);
  const shakaDestroyPromiseRef = useRef<Promise<void> | null>(null);
  const suppressMediaErrorsUntilRef = useRef<number>(0);
  const qualityVariantsByLabelRef = useRef<Record<string, string[]>>({});
  const qualityOptionsRef = useRef<any[]>([]);
  const baseHttpQualityOptionsRef = useRef<any[]>([]);
  const pauseTimeRef = useRef<number | null>(null);
  // Tracks a pending stall-recovery timeout so we can clear it when the
  // stream recovers on its own (onPlaying fires).
  const stallRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playingWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Counts consecutive stall-recovery attempts so we can escalate from
  // micro-seek to a full source reload if the first attempt doesn't help.
  const stallRecoveryAttemptRef = useRef(0);
  // Tracks consecutive auto-reload attempts for live HLS/DASH streams whose
  // manifest/segment 404s at the origin (e.g. wall-clock-addressed panel IPTV
  // sources with a short retention window). Reset whenever videoSrc changes.
  const liveReloadAttemptsRef = useRef(0);
  const liveReloadPendingRef = useRef(false);
  const youtubeProgressiveAudioRecoveryRef = useRef(0);
  const deadStreamTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [videoSrc, setVideoSrc] = useState("");
  const [activeOnlineUrl, setActiveOnlineUrl] = useState<string | null>(null);
  const activeOnlineUrlRef = useRef<string | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const revokeActiveObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch { }
      activeObjectUrlRef.current = null;
    }
  }, []);
  useEffect(() => () => revokeActiveObjectUrl(), [revokeActiveObjectUrl]);
  const [tlsCertPrompt, setTlsCertPrompt] = useState<{
    url: string;
    host: string;
    error: string;
    fingerprint?: string | null;
  } | null>(null);
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const [videoTitle, setVideoTitle] = useState("Awaiting Media Source");
  const stableVideoTitleRef = useRef("Awaiting Media Source");

  const [mediaProxyOrigin, setMediaProxyOrigin] = useState<string | null>(() => getRuntimeMediaProxyOrigin());

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  useEffect(() => { isMutedRef.current = isMuted; }, [isMuted]);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const [isPrefsOpen, setIsPrefsOpen] = useState(false);
  const [prefsCategory, setPrefsCategory] = useState<'playback' | 'video' | 'audio' | 'subtitles' | 'downloads' | 'network' | 'interface' | 'shortcuts' | 'about' | 'scraping'>('playback');

  // ── VR / 360° State ──────────────────────────────────────────────
  const [vrModeActive, setVrModeActive] = useState(false);
  const [vrProjection, setVrProjection] = useState<VRProjection>(() =>
    (localStorage.getItem('pref_vrProjection') as VRProjection) || 'equirectangular'
  );
  const [vrEye, setVrEye] = useState<'mono' | 'left' | 'right'>(() =>
    (localStorage.getItem('pref_vrEye') as 'mono' | 'left' | 'right') || 'mono'
  );
  const [vrFov, setVrFov] = useState(() => Number(localStorage.getItem('pref_vrFov')) || 90);
  const [vrSensitivity, setVrSensitivity] = useState(() => Number(localStorage.getItem('pref_vrSensitivity')) || 1.0);
  const [vrInvertY, setVrInvertY] = useState(() => localStorage.getItem('pref_vrInvertY') === 'true');
  const [vrResetSignal, setVrResetSignal] = useState(0);

  // Persist VR preferences
  useEffect(() => { localStorage.setItem('pref_vrProjection', vrProjection); }, [vrProjection]);
  useEffect(() => { localStorage.setItem('pref_vrEye', vrEye); }, [vrEye]);
  useEffect(() => { localStorage.setItem('pref_vrFov', String(vrFov)); }, [vrFov]);
  useEffect(() => { localStorage.setItem('pref_vrSensitivity', String(vrSensitivity)); }, [vrSensitivity]);
  useEffect(() => { localStorage.setItem('pref_vrInvertY', String(vrInvertY)); }, [vrInvertY]);


  // Listen for VR settings changes from the SettingsPanel
  useEffect(() => {
    const handler = (e: Event) => {
      const { key, value } = (e as CustomEvent).detail || {};
      switch (key) {
        case 'vrProjection': setVrProjection(value as VRProjection); break;
        case 'vrEye': setVrEye(value as 'mono' | 'left' | 'right'); break;
        case 'vrFov': setVrFov(Number(value)); break;
        case 'vrSensitivity': setVrSensitivity(Number(value)); break;
        case 'vrInvertY': setVrInvertY(Boolean(value)); break;
        case 'vrResetView': setVrResetSignal(s => s + 1); break;
      }
    };
    window.addEventListener('vr-settings-changed', handler);
    return () => window.removeEventListener('vr-settings-changed', handler);
  }, []);

  const [playbackSpeed, setPlaybackSpeed] = useState(() => Number(localStorage.getItem('pref_defaultSpeed')) || 1);
  const [subtitleFontSize, setSubtitleFontSize] = useState(() => Number(localStorage.getItem('pref_subtitleFontSize')) || 28);
  const [subtitleFontFamily, setSubtitleFontFamily] = useState(() => localStorage.getItem('pref_subtitleFontFamily') || 'Google Sans');
  const [subtitleColor, setSubtitleColor] = useState(() => localStorage.getItem('pref_subtitleColor') || '#ffffff');
  const [subtitleFontWeight, setSubtitleFontWeight] = useState(() => Number(localStorage.getItem('pref_subtitleFontWeight')) || 400);
  const [subtitleBgFill, setSubtitleBgFill] = useState(() => localStorage.getItem('pref_subtitleBgFill') || 'none');
  const [subtitleTextBorder, setSubtitleTextBorder] = useState(() => localStorage.getItem('pref_subtitleTextBorder') || 'thick');
  const [subtitleBorderColor, setSubtitleBorderColor] = useState(() => localStorage.getItem('pref_subtitleBorderColor') || '#000000');
  const [quality, setQuality] = useState("Auto");
  const [qualityOptions, setQualityOptions] = useState<{ label: string; value: string; audioUrl?: string | null; format?: string }[]>([{ label: "Auto", value: "Auto", format: "UND" }]);
  const [format, setFormat] = useState("UND");
  const [isYoutubeStream, setIsYoutubeStream] = useState(false);
  const [isYoutubeLive, setIsYoutubeLive] = useState(false);
  const isYoutubeStreamRef = useRef(false);
  const selectedQualityValueRef = useRef("Auto");
  const selectedYoutubeQualityIdRef = useRef("Auto");
  const preferredYoutubeQualityIdRef = useRef("Auto");
  const currentQualityLabelRef = useRef("Auto");
  const youtubeQualitySwitchPendingRef = useRef(false);
  const youtubeRecoveryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const youtubeRecoveryInFlightRef = useRef(false);
  const youtubeAutoUpgradeDoneRef = useRef(false);
  const youtubeAutoUpgradeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeAfterQualitySwitchRef = useRef(false);
  const resumeAfterAudioSwitchRef = useRef(false);
  const isAudioSwitchingRef = useRef(false);
  const audioSwitchSeqRef = useRef(0);
  const targetAudioSwitchTimeRef = useRef<number>(0);
  const audioSwitchStateRef = useRef<AudioSwitchState>(createAudioSwitchState(0));
  const audioSwitchWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasNativeMultiLevelQualityRef = useRef(false);

  const [audioTrack, setAudioTrack] = useState("Default");
  const [selectedAudioTrackId, setSelectedAudioTrackId] = useState("default");
  const selectedAudioTrackIdRef = useRef(selectedAudioTrackId);
  useEffect(() => {
    selectedAudioTrackIdRef.current = selectedAudioTrackId;
  }, [selectedAudioTrackId]);
  const [availableAudioTracks, setAvailableAudioTracks] =
    useState<{ id: string; label: string; index: number; badge?: string | null; badges?: string[]; title?: string | null; url?: string | null; language?: string | null; role?: string | null; isOriginal?: boolean; isDrc?: boolean; codec?: string | null; qualities?: { label: string; value: string; audioTrackId?: string }[]; selectedQuality?: string | null }[]>([]);
  const animeAudioTrackMapRef = useRef<Record<string, { id: string; label: string; title?: string | null; url?: string | null; qualities?: { label: string; value: string; audioTrackId?: string }[]; selectedQuality?: string | null }>>({});

  const [folderFiles, setFolderFiles] = useState<{ name: string; id: string; url?: string; filePath?: string }[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>("None");
  const [, setFolderName] = useState<string>("None");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [isDemuxedLocalFile, setIsDemuxedLocalFile] = useState(false);
  const [currentLocalFilePath, setCurrentLocalFilePath] = useState<string>("");
  const currentLocalFilePathRef = useRef<string>("");

  // ── Remote Remux state (for non-web-native containers like MKV/AVI over HTTP) ──
  const isRemoteRemuxRef = useRef(false);
  const remoteRemuxRawUrlRef = useRef('');
  const remoteRemuxHeadersRef = useRef('');
  const remoteRemuxSeekOffsetRef = useRef(0);
  const remoteRemuxVindexRef = useRef(0);
  const remoteRemuxAindexRef = useRef(0);
  const remoteRemuxDurationRef = useRef(0);
  const remoteRemuxStreamsRef = useRef<any[]>([]);
  const defaultExtractedSubtitleUrlRef = useRef<string | null>(null);

  // ── Subtitle & ASS rendering (managed by useSubtitles) ──
  const {
    subtitles,
    setSubtitles,
    setSubtitleDelay,
    subtitleDelayRef,
    embeddedSubtitleText,
    setEmbeddedSubtitleText,
    nativeTextTrackFallbackRef,
    assMode,
    assInstanceRef,
    subtitleCacheRef,
    subtitleSessionRef,
    inFlightSubFetchesRef,
    caption,
    setCaption,
    selectedSubtitleLabel,
    setSelectedSubtitleLabel,
    selectedSubtitleId,
    setSelectedSubtitleId,
    selectedSubtitleIdRef,
    availableTextTracks,
    setAvailableTextTracks,
    finalSubtitleText,
    disableEmbeddedTracks,
    setAssSourceFromText,
    disableAssMode,
    selectSubtitle,
    openSubtitleFileDialog,
    handleCustomSubtitleLoad,
    pickPreferredExtractedSubtitle,
    toggleCaptions,
  } = useSubtitles({
    videoRef,
    shakaRef,
    subtitleInputRef,
    videoSrc,
    currentTime,
    isDemuxedLocalFile,
    currentLocalFilePath,
    currentLocalFilePathRef,
    isRemoteRemuxRef,
    remoteRemuxSeekOffsetRef,
    defaultExtractedSubtitleUrlRef,
    mediaProxyOrigin,
    setMediaProxyOrigin,
    isLikelyLocalFilesystemPath,
  });

  // ── Helper: build /proxy-remux URL for remote MKV/AVI stream-remux ──
  const buildRemuxUrl = (opts: { url: string; vindex?: number; aindex?: number; ss?: number; headers?: string }) => {
    const params = new URLSearchParams({
      url: opts.url,
      vindex: String(opts.vindex ?? 0),
      aindex: String(opts.aindex ?? 0),
      ss: String(opts.ss ?? 0),
    });
    if (opts.headers) params.set('headers', opts.headers);
    return `http://127.0.0.1:18652/proxy-remux?${params.toString()}`;
  };

  const [showControls, setShowControls] = useState(true);

  const [statusOverlay, setStatusOverlay] = useState({ active: false, icon: "play", text: "" });
  const [rippleLeft, setRippleLeft] = useState(false);
  const [rippleRight, setRippleRight] = useState(false);

  const [isHoveringProgress, setIsHoveringProgress] = useState(false);
  const [hoverX, setHoverX] = useState(0);
  const [hoverTime, setHoverTime] = useState(0);
  const [previewVideoEnabled, setPreviewVideoEnabled] = useState(false);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const pendingPreviewTimeRef = useRef<number | null>(null);
  const previewSeekInFlightRef = useRef(false);
  const previewLastAppliedTimeRef = useRef<number | null>(null);
  const previewCanPlayRetryHandlerRef = useRef<(() => void) | null>(null);

  const [isLoaderOpen, setIsLoaderOpen] = useState(false);
  const [loaderOnlyPlaylist, setLoaderOnlyPlaylist] = useState(false);
  const [isEncoderOpen, setIsEncoderOpen] = useState(false);
  const [isTopMenuExpanded, setIsTopMenuExpanded] = useState(true);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const topMenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const topSubmenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTopMenuTimers = useCallback(() => {
    if (topMenuCloseTimerRef.current) {
      clearTimeout(topMenuCloseTimerRef.current);
      topMenuCloseTimerRef.current = null;
    }
    if (topSubmenuCloseTimerRef.current) {
      clearTimeout(topSubmenuCloseTimerRef.current);
      topSubmenuCloseTimerRef.current = null;
    }
  }, []);

  const openTopMenu = useCallback((menuId: string) => {
    clearTopMenuTimers();
    setActiveMenu(menuId);
    setActiveSubmenu(null);
  }, [clearTopMenuTimers]);

  const closeTopMenuNow = useCallback(() => {
    clearTopMenuTimers();
    setActiveMenu(null);
    setActiveSubmenu(null);
  }, [clearTopMenuTimers]);

  const scheduleTopMenuClose = useCallback((delayMs = 320) => {
    if (topMenuCloseTimerRef.current) clearTimeout(topMenuCloseTimerRef.current);
    topMenuCloseTimerRef.current = setTimeout(() => {
      topMenuCloseTimerRef.current = null;
      setActiveMenu(null);
      setActiveSubmenu(null);
    }, delayMs);
  }, []);

  const openTopSubmenu = useCallback((submenuId: string) => {
    clearTopMenuTimers();
    setActiveSubmenu(submenuId);
  }, [clearTopMenuTimers]);

  const scheduleTopSubmenuClose = useCallback((delayMs = 320) => {
    if (topSubmenuCloseTimerRef.current) clearTimeout(topSubmenuCloseTimerRef.current);
    topSubmenuCloseTimerRef.current = setTimeout(() => {
      topSubmenuCloseTimerRef.current = null;
      setActiveSubmenu(null);
    }, delayMs);
  }, []);

  useEffect(() => () => clearTopMenuTimers(), [clearTopMenuTimers]);
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(false);
  const [isMediaDetailsOpen, setIsMediaDetailsOpen] = useState(false);
  const [isSourceUrlCopied, setIsSourceUrlCopied] = useState(false);

  // ── Scraping options (PW build only) ──────────────────────────────────
  const [scrapingHeadless, setScrapingHeadless] = useState(() => {
    try { return localStorage.getItem('pref_scrapingHeadless') !== 'false'; } catch { return true; }
  });
  const [scrapingStealth, setScrapingStealth] = useState(() => {
    try { return localStorage.getItem('pref_scrapingStealth') !== 'false'; } catch { return true; }
  });
  const [scrapingAdblock, setScrapingAdblock] = useState(() => {
    try { return localStorage.getItem('pref_scrapingAdblock') !== 'false'; } catch { return true; }
  });
  const [scrapingTimeout, setScrapingTimeoutState] = useState(() => {
    try { const v = Number(localStorage.getItem('pref_scrapingTimeout')); return v > 0 ? v : 60; } catch { return 60; }
  });

  const sendScrapingOptions = useCallback((opts: { headless: boolean; stealth: boolean; adblock: boolean; timeout: number }) => {
    try {
      getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', opts);
    } catch { /* not in electron */ }
  }, []);

  const toggleScrapingHeadless = useCallback(() => {
    setScrapingHeadless(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingHeadless', String(next));
      sendScrapingOptions({ headless: next, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingStealth, scrapingAdblock, scrapingTimeout, sendScrapingOptions]);

  const toggleScrapingStealth = useCallback(() => {
    setScrapingStealth(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingStealth', String(next));
      sendScrapingOptions({ headless: scrapingHeadless, stealth: next, adblock: scrapingAdblock, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingHeadless, scrapingAdblock, scrapingTimeout, sendScrapingOptions]);

  const toggleScrapingAdblock = useCallback(() => {
    setScrapingAdblock(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingAdblock', String(next));
      sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: next, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingHeadless, scrapingStealth, scrapingTimeout, sendScrapingOptions]);

  const setScrapingTimeout = useCallback((val: number) => {
    setScrapingTimeoutState(val);
    localStorage.setItem('pref_scrapingTimeout', String(val));
    sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: val });
  }, [scrapingHeadless, scrapingStealth, scrapingAdblock, sendScrapingOptions]);

  // Send initial scraping options to main process on mount
  useEffect(() => {
    if (getElectronApi() || (typeof __AETHER_PW__ !== 'undefined' && __AETHER_PW__)) {
      sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [urlInput, setUrlInput] = useState("");
  const [refererInput, setRefererInput] = useState("");
  const [advancedStreamOpen, setAdvancedStreamOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [originInput, setOriginInput] = useState("");
  const [userAgentPreset, setUserAgentPreset] = useState("default");
  const [drmScheme, setDrmScheme] = useState<"none" | "clearkey" | "widevine">("none");
  const [clearKeyInput, setClearKeyInput] = useState("");
  const [drmLicenseUrl, setDrmLicenseUrl] = useState("");

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isOnlineLoading, setIsOnlineLoading] = useState(false);
  const [isProbingUrl, setIsProbingUrl] = useState(false);
  const [titleOverflows, setTitleOverflows] = useState(false);
  const [onlineLoadingText, setOnlineLoadingText] = useState("Resolving stream...");

  const [streamFormat, setStreamFormat] = useState<string | null>(null);
  const [streamFileSize, setStreamFileSize] = useState<number | null>(null);
  const [streamVideoCodec, setStreamVideoCodec] = useState<string | null>(null);
  const [streamAudioCodec, setStreamAudioCodec] = useState<string | null>(null);
  const [hdrType, setHdrType] = useState<string | null>(null);
  const streamDrmKeysRef = useRef<any>(null);
  const [streamFps, setStreamFps] = useState<number | null>(null);
  const streamFpsRef = useRef<number | null>(null);
  useEffect(() => { streamFpsRef.current = streamFps; }, [streamFps]);
  const [streamBitrate, setStreamBitrate] = useState<number | null>(null);
  const [isProbing, setIsProbing] = useState(false);
  const isProbingRef = useRef(false);
  const [shakaStats, setShakaStats] = useState<any>(null);

  const probeCurrentMedia = useCallback(async () => {
    const urlToProbe = videoSrc;
    console.log('[probeCurrentMedia] Started. urlToProbe:', urlToProbe, 'isProbingRef:', isProbingRef.current);
    if (!urlToProbe) {
      console.log('[probeCurrentMedia] Skipped because urlToProbe is empty.');
      return;
    }
    // Skip probing for bare .m3u playlists — ffprobe cannot probe them as media streams
    if (/\.m3u(?!8)(?:[?&#]|$)/i.test(urlToProbe) || /[?&]path=.*\.m3u(?!8)/i.test(urlToProbe)) {
      console.log('[probeCurrentMedia] Skipped because urlToProbe is an .m3u playlist (not a media stream).');
      return;
    }
    if (isProbingRef.current) {
      console.log('[probeCurrentMedia] Skipped because isProbingRef is true.');
      return;
    }

    setIsProbing(true);
    isProbingRef.current = true;
    console.log('[probeCurrentMedia] Invoking IPC with urlToProbe:', urlToProbe);
    try {
      const electron = getElectronApi();
      console.log('[probeCurrentMedia] electron API found:', !!electron, 'ipcRenderer:', !!electron?.ipcRenderer);
      const result = await electron?.ipcRenderer?.invoke('probe-current-media', urlToProbe);
      console.log('[probeCurrentMedia] IPC result:', result);
      if (result) {
        if (result.format) setStreamFormat(result.format);
        if (result.videoCodec) setStreamVideoCodec(result.videoCodec);
        if (result.audioCodec) setStreamAudioCodec(result.audioCodec);
        if (result.fileSize) setStreamFileSize(result.fileSize);
        if (result.fps) setStreamFps(result.fps);
        if (result.bitrate) setStreamBitrate(result.bitrate);

        // ── Preserve multi-level quality selection ──
        // CRITICAL: When native HLS/DASH multi-level quality options are present
        // (Auto + individual levels), do NOT overwrite the selected quality.
        // The probe returns a resolution string like "1280 x 720" which doesn't match
        // any native level option value ("-1", "0", "1", etc.), causing the tick mark
        // to disappear from the quality menu.
        if (result.resolution) {
          // Check if we have native multi-level quality options (HLS/DASH with Auto)
          const hasNativeMultiLevelOptions = hasNativeMultiLevelQualityRef.current;

          if (hasNativeMultiLevelOptions || preserveQualityOptionsRef.current) {
            // Don't touch quality selection — the native HLS/DASH level system
            // or the pre-resolved YouTube system is managing it correctly. Auto mode uses 
            // selectedQualityValueRef = '-1' and individual levels use their index. 
            // Overwriting with the probe resolution string would break the tick mark matching.
            console.log(`[probeCurrentMedia] Skipping quality override — native/pre-resolved levels present. Current selection: ${selectedQualityValueRef.current}, probed: ${result.resolution}`);

            // However, if any level has a "Source" label (height=0 in manifest),
            // update it with the probed resolution so the user sees e.g. "720p" instead of "Source".
            setQualityOptions(prev => {
              const hasSourceLabel = prev.some(opt => opt.label === 'Source');
              if (!hasSourceLabel) return prev;
              return prev.map(opt => opt.label === 'Source' ? { ...opt, label: result.resolution } : opt);
            });
            // Also update the displayed quality text if the current selection had "Source"
            setQuality(prev => prev === 'Source' ? result.resolution : prev);
          } else if (
            selectedQualityValueRef.current === "undefined" ||
            selectedQualityValueRef.current === "Default" ||
            selectedQualityValueRef.current === "Auto" ||
            selectedQualityValueRef.current !== result.resolution
          ) {
            console.log(`[probeCurrentMedia] Updating quality from ${selectedQualityValueRef.current} to ${result.resolution}`);
            selectedQualityValueRef.current = result.resolution;
            currentQualityLabelRef.current = result.resolution;
            setQuality(result.resolution);

            setQualityOptions(prev => {
              // If an option with this label already exists (e.g. from HLS manifest), do not duplicate it
              const alreadyExists = prev.some(opt => opt.label === result.resolution);
              if (alreadyExists) return prev;

              // Find if there's an option that matches the current videoSrc
              const currentSrcOptionIdx = prev.findIndex(opt => opt.value === videoSrc);

              if (currentSrcOptionIdx !== -1) {
                // Update the label of the currently playing source
                const next = [...prev];
                next[currentSrcOptionIdx] = { ...next[currentSrcOptionIdx], label: result.resolution };
                return next;
              } else if (prev.length === 1) {
                // If there's only one option (placeholder or native level), just update its label
                return [{ ...prev[0], label: result.resolution }];
              } else {
                // Otherwise just add it
                return [...prev, { label: result.resolution, value: videoSrc || result.resolution, format: result.format ? result.format.toUpperCase() : "UND" }];
              }
            });
          }
        }

        // ── Renderer-side codec fallback ──
        // If the backend probe didn't find codecs, try extracting from Shaka Player
        let needVideoCodec = !result.videoCodec;
        let needAudioCodec = !result.audioCodec;



        // Try Shaka Player variant tracks
        if ((needVideoCodec || needAudioCodec) && shakaRef.current) {
          try {
            const tracks = shakaRef.current.getVariantTracks();
            const activeTrack = tracks.find((t: any) => t.active) || tracks[0];
            if (activeTrack && needVideoCodec && activeTrack.videoCodec) {
              const vc = activeTrack.videoCodec.toLowerCase();
              let friendly = vc;
              if (vc.startsWith('avc1') || vc.startsWith('avc3')) friendly = 'h264';
              else if (vc.startsWith('hvc1') || vc.startsWith('hev1')) friendly = 'hevc';
              else if (vc.startsWith('vp09')) friendly = 'vp9';
              else if (vc.startsWith('av01')) friendly = 'av1';
              setStreamVideoCodec(friendly);
            }
            if (activeTrack && needAudioCodec && activeTrack.audioCodec) {
              const ac = activeTrack.audioCodec.toLowerCase();
              let friendly = ac;
              if (ac.startsWith('mp4a')) friendly = 'aac';
              else if (ac.startsWith('ac-3')) friendly = 'ac3';
              else if (ac.startsWith('ec-3')) friendly = 'eac3';
              setStreamAudioCodec(friendly);
            }
          } catch (shakaCodecErr) {
            console.warn('[probeCurrentMedia] Shaka codec extraction error:', shakaCodecErr);
          }
        }
      } else {
        console.warn('[probeCurrentMedia] IPC returned falsy result:', result);
      }
    } catch (err) {
      console.error('[probeCurrentMedia] renderer error:', err);
    } finally {
      setIsProbing(false);
      isProbingRef.current = false;
    }
  }, [videoSrc]);

  useEffect(() => {
    if (videoSrc && !isDemuxedLocalFile) {
      // For remote remux, videoSrc changes on every seek (new ss= parameter).
      // Skip clearing metadata and re-probing — it's the same media at a different offset.
      if (isRemoteRemuxRef.current) {
        return;
      }

      // Clear stale metadata and UI options from previous source
      setStreamFormat(null);
      setStreamFileSize(null);
      setStreamVideoCodec(null);
      setStreamAudioCodec(null);
      setHdrType(null);
      setStreamFps(null);
      setStreamBitrate(null);

      // Only reset quality/audio UI if we don't have pre-populated options from media-ready/youtube
      if (!preserveQualityOptionsRef.current) {
        setQualityOptions([]);
        setQuality("Auto");
      }
      if (!preserveAudioTracksRef.current) {
        setAvailableAudioTracks([]);
        setAudioTrack("Default");
        setSelectedAudioTrackId("default");
      }
      setAvailableTextTracks([]);
      setCaption("Off");
      setSelectedSubtitleId("off");

      hasNativeMultiLevelQualityRef.current = false;
      // Don't reset preserveQualityOptionsRef here — media-ready controls it

      // Small delay to let the video element initialize before probing
      const timer = setTimeout(() => probeCurrentMedia(), 300);
      return () => clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoSrc]);

  // ── Shaka Stats Polling ──
  // Poll Shaka's getStats() while the Media Information panel is open (HLS / DASH streams only)
  useEffect(() => {
    if (!isMediaDetailsOpen) {
      setShakaStats(null);
      return;
    }

    const isLocalMedia = isDemuxedLocalFile ||
      (typeof videoSrc === 'string' && (videoSrc.startsWith('file://') || videoSrc.startsWith('safe-file://'))) ||
      Boolean(currentLocalFilePath);

    if (isLocalMedia || activeEngineRef.current !== 'shaka' || !shakaRef.current) {
      setShakaStats(null);
      return;
    }

    const poll = () => {
      try {
        if (activeEngineRef.current !== 'shaka' || !shakaRef.current) {
          setShakaStats(null);
          return;
        }

        const stats = shakaRef.current.getStats();
        const variants = shakaRef.current.getVariantTracks();
        const activeVariant = variants.find((v: any) => v.active);

        setShakaStats({
          ...stats,
          _videoCodec: activeVariant?.videoCodec,
          _audioCodec: activeVariant?.audioCodec,
          _nativeWidth: videoRef.current?.videoWidth || 0,
          _nativeHeight: videoRef.current?.videoHeight || 0,
          _volume: videoRef.current?.muted ? 0 : (videoRef.current?.volume ?? 0),
        });
      } catch { /* player may have been destroyed */ }
    };
    poll(); // immediate first read
    const id = setInterval(poll, 1000);
    return () => clearInterval(id);
  }, [isMediaDetailsOpen, isDemuxedLocalFile, videoSrc, currentLocalFilePath]);

  // ── Buffer Speed Measurement Removed ──

  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const frozenTimeRef = useRef<number | null>(null);

  const freezeFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = overlayCanvasRef.current;
    if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        try {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.style.transition = 'none';
          canvas.style.opacity = '1';
          frozenTimeRef.current = video.currentTime;
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }, []);

  const unfreezeFrame = useCallback((instant = false) => {
    const canvas = overlayCanvasRef.current;
    if (canvas && (frozenTimeRef.current !== null || canvas.style.opacity !== '0')) {
      canvas.style.transition = instant ? 'none' : 'opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1)';
      canvas.style.opacity = '0';
    }
    frozenTimeRef.current = null;
  }, []);

  const autoPlayPendingRef = useRef(false);
  const audioDriftIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastVideoProgressRef = useRef<{ currentTime: number; timestamp: number } | null>(null);
  const isVideoStalledDetectionRef = useRef<boolean>(false);
  const bufferStallPlaybackRateRef = useRef<number | null>(null);
  const lastAudioHardSyncTimeRef = useRef<number>(0);
  const isAudioBufferingSeekRef = useRef<boolean>(false);
  const isMutedRef = useRef(false);
  const loadedUrlInputRef = useRef("");
  const driveRetryUrlsRef = useRef<string[]>([]);
  const streamRetryUrlsRef = useRef<string[]>([]);
  const streamRetryTotalRef = useRef<number>(0);
  const streamRetryAttemptRef = useRef<number>(0);
  const isRetryingStreamRef = useRef<boolean>(false);
  const hasPlaybackStartedForSrcRef = useRef<boolean>(false);
  const streamLoadGuardTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driveExtractorFallbackTriedRef = useRef(false);
  const driveProxyRetryUrlRef = useRef<string | null>(null);
  const [previewDisabled, setPreviewDisabled] = useState(false);
  const subtitleTimeRafRef = useRef<number | null>(null);
  const playNextEntryRef = useRef<() => void>(() => { });
  const playPrevEntryRef = useRef<() => void>(() => { });
  const localFolderQueueRef = useRef<{ name: string; filePath: string }[]>([]);
  const multiFileQueueRef = useRef<{ name: string; filePath?: string; file?: File | null }[]>([]);
  const multiFileQueueIndexRef = useRef<number>(-1);
  const activePlaylistIdRef = useRef<string | null>(null);
  const plPlayingEntryIdRef = useRef<string | null>(null);
  const playlistsRef = useRef<Playlist[]>([]);
  const folderFilesRef = useRef<{ name: string; id: string; url?: string; filePath?: string }[]>([]);
  const selectedFolderRef = useRef<string | null>(null);
  const hasEndedTriggeredRef = useRef<boolean>(false);
  const pendingDrmKeysForNextStreamRef = useRef<Record<string, string> | null>(null);

  // ── Download feature state (managed by useDownloads) ──
  const {
    isDownloadOpen,
    setIsDownloadOpen,
    dlTab,
    setDlTab,
    dlSavePath,
    setDlSavePath,
    dlOutputFormat,
    setDlOutputFormat,
    dlProgress,
    setDlProgress,
    dlThreads,
    setDlThreads,
    dlProxy,
    setDlProxy,
    dlMaxConcurrent,
    setDlMaxConcurrent,
    dlMemoryBudget,
    setDlMemoryBudget,
    dlMaxRetries,
    setDlMaxRetries,
    dlSpeedSmoothing,
    setDlSpeedSmoothing,
    dlWriteBuffer,
    setDlWriteBuffer,
    dlAdaptiveThreads,
    setDlAdaptiveThreads,
    dlDiskSpaceCheck,
    setDlDiskSpaceCheck,
    dlMultiAudioPolicy,
    setDlMultiAudioPolicy,
    selectedDlAudioTrackIds,
    setSelectedDlAudioTrackIds,
    isDlAudioExpanded,
    setIsDlAudioExpanded,
    audioCodecPref,
    setAudioCodecPref,
    audioBitratePref,
    setAudioBitratePref,
    recRemuxEnabled,
    setRecRemuxEnabled,
    recOutputFormat,
    setRecOutputFormat,
    recBitratePreset,
    setRecBitratePreset,
    deleteConfirm,
    setDeleteConfirm,
    buildDownloadEngineOptions,
    eligibleDlAudioTracks,
    handleRetryDownload,
  } = useDownloads({
    isYoutubeStream,
    availableAudioTracks,
    activeOnlineUrl,
  });

  const [loaderTab, setLoaderTab] = useState<"local" | "online" | "playlist">("local");
  const [isCustomPipActive, setIsCustomPipActive] = useState(false);

  // Auto-disable VR when PiP is active
  useEffect(() => { if (isCustomPipActive) setVrModeActive(false); }, [isCustomPipActive]);

  const toggleVRMode = useCallback(() => {
    if (isCustomPipActive) return; // VR incompatible with PiP
    setVrModeActive(prev => !prev);
  }, [isCustomPipActive]);

  const [deadStreamNotify, setDeadStreamNotify] = useState<{ streamName: string; entryId: string; hasNext: boolean } | null>(null);
  const [scrapeFailedNotify, setScrapeFailedNotify] = useState<{ url: string; reason: string } | null>(null);
  const [ytdlpRateLimitNotify, setYtdlpRateLimitNotify] = useState<boolean>(false);

  // ── Playlist state ──
  const [playlists, setPlaylists] = useState<Playlist[]>([]);

  useEffect(() => {
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('load-playlists').then((data: any) => {
        if (Array.isArray(data)) setPlaylists(data);
      }).catch((e: any) => {
        console.error('Failed to load playlists via IPC', e);
      });
    }
  }, []);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [plSearchQuery, setPlSearchQuery] = useState('');
  const [plGroupFilter, setPlGroupFilter] = useState('all');
  const [plSortMode, setPlSortMode] = useState<'original' | 'az' | 'za' | 'duration'>('original');
  const [plShowFavoritesOnly, setPlShowFavoritesOnly] = useState(false);
  const [plPlayingEntryId, setPlPlayingEntryId] = useState<string | null>(null);
  const [plEditingEntryId, setPlEditingEntryId] = useState<string | null>(null);
  const [plListRenamingId, setPlListRenamingId] = useState<string | null>(null);
  const [plDragOverId, setPlDragOverId] = useState<string | null>(null);
  const [plImportMode, setPlImportMode] = useState(false);
  const [plImportUrl, setPlImportUrl] = useState('');
  const [plRefreshing, setPlRefreshing] = useState(false);
  const [localPathInput, setLocalPathInput] = useState('');
  const localPathInputRef = useRef<HTMLInputElement>(null);
  const [inputCtxMenu, setInputCtxMenu] = useState<{ x: number; y: number; target: HTMLInputElement } | null>(null);
  const inputCtxMenuRef = useRef<HTMLDivElement>(null);
  const plScrollRef = useRef<HTMLDivElement>(null);
  const plSentinelRef = useRef<HTMLDivElement>(null);
  const [plVisibleCount, setPlVisibleCount] = useState(50);

  // ── Sync initial preferences (tooltip delay, audio output device) ──
  useEffect(() => {
    const rawDelay = localStorage.getItem('pref_tooltipDelay');
    const delay = rawDelay !== null ? (Number(rawDelay) || 400) : 400;
    document.documentElement.style.setProperty('--tooltip-delay', `${delay}ms`);

    // Check & apply audio output device with fallback to system default if not present
    const checkAndApplyAudioDevice = async () => {
      try {
        if (!navigator?.mediaDevices?.enumerateDevices) return;
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter(d => d.kind === 'audiooutput');

        const savedId = localStorage.getItem('pref_audioOutputDevice') || 'default';
        let effectiveId = 'default';

        if (savedId !== 'default' && savedId !== '') {
          const found = outputs.some(d => d.deviceId === savedId);
          if (found) {
            effectiveId = savedId;
          } else {
            console.log(`[AUDIO-DEVICE] Saved device "${savedId}" not found among available devices, falling back to system default.`);
            effectiveId = 'default';
            localStorage.setItem('pref_audioOutputDevice', 'default');
            window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'audioOutputDevice', value: 'default' } }));
          }
        }

        audioOutputDeviceIdRef.current = effectiveId;
        updateMediaAudioSink(effectiveId);
      } catch (err) {
        console.warn('[AUDIO-DEVICE] Error checking audio output devices:', err);
      }
    };

    checkAndApplyAudioDevice();

    if (navigator?.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', checkAndApplyAudioDevice);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', checkAndApplyAudioDevice);
      };
    }
  }, [updateMediaAudioSink]);

  useEffect(() => {
    if (audioRef.current) {
      applyAudioSinkId(audioRef.current, audioOutputDeviceIdRef.current);
    }
  }, [audioSrc, applyAudioSinkId]);

  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer) return;

    const handleCustomPipState = (_: any, isActive: boolean) => {
      setIsCustomPipActive(isActive);
      if (!isActive) {
        // Force browser relayout after window restores from PiP
        const forceRepaint = () => {
          window.dispatchEvent(new Event('resize'));
          // When paused, Chromium's video compositor doesn't repaint on resize.
          // Nudge currentTime to force a frame redraw.
          const video = videoRef.current;
          if (video && video.paused) {
            video.currentTime = video.currentTime;
          }
        };
        requestAnimationFrame(forceRepaint);
        setTimeout(forceRepaint, 100);
        setTimeout(forceRepaint, 300);
        setTimeout(forceRepaint, 600);
        setTimeout(forceRepaint, 1000);
      }
    };

    electron.ipcRenderer.on('custom-pip-state', handleCustomPipState);
    return () => {
      if (electron.ipcRenderer.removeListener) {
        electron.ipcRenderer.removeListener('custom-pip-state', handleCustomPipState);
      }
    };
  }, []);

  // ── Auto-focus the correct input when loader opens or tab switches ──
  useEffect(() => {
    if (isLoaderOpen) {
      const delay = setTimeout(async () => {
        if (loaderTab === "online") {
          urlInputRef.current?.focus();
          // Auto-paste clipboard URL if the input is empty
          if (!urlInputRef.current?.value) {
            try {
              const clip = await navigator.clipboard.readText();
              if (clip && /^https?:\/\//i.test(clip.trim())) {
                setUrlInput(clip.trim());
                // Select the pasted text so user can see it and overwrite easily
                setTimeout(() => { urlInputRef.current?.select(); }, 20);
              }
            } catch { /* clipboard permission denied or empty */ }
          } else {
            urlInputRef.current?.select();
          }
        } else if (loaderTab === "local") {
          localPathInputRef.current?.focus();
          localPathInputRef.current?.select();
        }
      }, 60);
      return () => clearTimeout(delay);
    } else {
      // Blur the input when modal closes to restore keyboard shortcuts to the window
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
  }, [isLoaderOpen, loaderTab]);

  // ── Global right-click context menu for ALL text inputs/textareas ──
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      // Only intercept text-like inputs and textareas
      if (
        (el instanceof HTMLInputElement && ["text", "search", "url", "email", "password", "tel", "number", ""].includes(el.type)) ||
        el instanceof HTMLTextAreaElement
      ) {
        e.preventDefault();
        const x = Math.min(e.clientX, window.innerWidth - 200);
        const y = Math.min(e.clientY, window.innerHeight - 220);
        setInputCtxMenu({ x, y, target: el as HTMLInputElement });
      }
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // ── Dismiss context menu on click outside / Escape / scroll ──
  useEffect(() => {
    if (!inputCtxMenu) return;
    const dismiss = () => setInputCtxMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };
    const onClick = (e: MouseEvent) => {
      if (inputCtxMenuRef.current && !inputCtxMenuRef.current.contains(e.target as Node)) dismiss();
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [inputCtxMenu]);

  const execCtxAction = useCallback(async (action: "cut" | "copy" | "paste" | "selectAll" | "clear") => {
    const input = inputCtxMenu?.target;
    if (!input) return;
    input.focus();
    switch (action) {
      case "cut":
        document.execCommand("cut");
        break;
      case "copy":
        document.execCommand("copy");
        break;
      case "paste": {
        try {
          const text = await navigator.clipboard.readText();
          document.execCommand("insertText", false, text);
        } catch {
          document.execCommand("paste");
        }
        break;
      }
      case "selectAll":
        input.select();
        break;
      case "clear":
        // Fire a React-compatible change event by setting nativeInputValueSetter
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (nativeSetter) {
          nativeSetter.call(input, "");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        break;
    }
    setInputCtxMenu(null);
  }, [inputCtxMenu]);

  const isHlsSource = isHlsLikeUrl(videoSrc);
  const isDashSource = isDashLikeUrl(videoSrc);
  const previewVideoSrc = getPreviewMediaSource(videoSrc);
  const isProtectedProxyStream = isProtectedProxyUrl(videoSrc);
  const isAuthenticatedStream =
    isYoutubeStream ||
    isDrivePlaybackLike(videoSrc) ||
    isProtectedProxyStream;
  const isOnlineVideo = /^https?:\/\//i.test(videoSrc || "");
  const canUseDedicatedPreview = !previewDisabled && !!videoSrc && !isHlsLikeUrl(videoSrc) && !isDashSource && !isAuthenticatedStream && !isOnlineVideo;

  useEffect(() => {
    if (/drive\.google\.com\/uc\?export=download/i.test(String(videoSrc || "")) && !/drive\.google\.com|googlevideo\.com|driveusercontent\.google\.com/i.test(String(loadedUrlInputRef.current || ""))) {
      console.warn("[RETRY STATE] Non-Google source is currently using a stale Drive fallback URL", {
        loadedUrl: loadedUrlInputRef.current,
        videoSrc,
      });
    }
  }, [videoSrc]);

  useEffect(() => {
    const electron = getElectronApi();
    if (!electron) return;

    const handleProxyReady = (_event: any, origin: string) => {
      console.log("Media proxy ready at:", origin);
      setRuntimeMediaProxyOrigin(origin);
      setMediaProxyOrigin(origin);
    };

    electron.ipcRenderer.on("media-proxy-ready", handleProxyReady);

    electron.ipcRenderer.invoke("get-media-proxy-origin")
      .then((origin: string | null) => {
        if (origin) {
          setRuntimeMediaProxyOrigin(origin);
          setMediaProxyOrigin(origin);
        }
      })
      .catch(() => { });

    const handleMediaTranscoded = (_event: any, payload: { url: string; filePath: string; mode: string }) => {
      console.log("[TRANSCODE] Media transcoded successfully", payload);
      setIsOnlineLoading(false);
      if (payload.url) {
        setVideoSrc(payload.url);
        setAudioSrc(null);
        setIsDemuxedLocalFile(true);
        // If transcoded, we know it's H.264
        const newFormat = payload.mode === 'transcode' || payload.mode === 'transcode-fallback' ? 'H264' : format;
        setFormat(newFormat);
        setQualityOptions(prev => prev.map(opt =>
          (opt.label === "Default" || opt.label === "Auto") ? { ...opt, format: newFormat } : opt
        ));
        // Trigger manual load/play if needed as src change might not always trigger it if URL is same
        if (videoRef.current) {
          videoRef.current.load();
          videoRef.current.play().catch(() => { });
        }
      }
    };

    const handleTranscodeError = (_event: any, payload: { message: string }) => {
      console.error("[TRANSCODE] Error:", payload.message);
      setIsOnlineLoading(false);
      setVideoTitle("Transcoding failed: " + payload.message);
    };

    electron.ipcRenderer.on("media-transcoded", handleMediaTranscoded);
    electron.ipcRenderer.on("transcode-error", handleTranscodeError);

    return () => {
      electron.ipcRenderer.removeListener("media-proxy-ready", handleProxyReady);
      electron.ipcRenderer.removeListener("media-transcoded", handleMediaTranscoded);
      electron.ipcRenderer.removeListener("transcode-error", handleTranscodeError);
    };
  }, []);

  const applyPreviewSeek = useCallback((targetTime?: number) => {
    const preview = previewVideoRef.current;
    if (!preview || !canUseDedicatedPreview) return;

    const nextTime = typeof targetTime === "number" ? targetTime : pendingPreviewTimeRef.current;
    if (typeof nextTime !== "number" || !Number.isFinite(nextTime)) return;

    if (preview.readyState < 2) {
      pendingPreviewTimeRef.current = nextTime;
      if (previewCanPlayRetryHandlerRef.current) {
        preview.removeEventListener("canplay", previewCanPlayRetryHandlerRef.current);
      }
      const onCanPlay = () => {
        preview.removeEventListener("canplay", onCanPlay);
        if (previewCanPlayRetryHandlerRef.current === onCanPlay) {
          previewCanPlayRetryHandlerRef.current = null;
        }
        applyPreviewSeek(nextTime);
      };
      previewCanPlayRetryHandlerRef.current = onCanPlay;
      preview.addEventListener("canplay", onCanPlay, { once: true });
      return;
    }

    if (previewSeekInFlightRef.current) {
      pendingPreviewTimeRef.current = nextTime;
      return;
    }

    const durationSafe = Number.isFinite(preview.duration) && preview.duration > 0;
    const boundedTime = durationSafe
      ? Math.max(0, Math.min(nextTime, preview.duration - 0.05))
      : Math.max(0, nextTime);

    const lastApplied = previewLastAppliedTimeRef.current;
    const minDelta = 0.12;
    if (lastApplied != null && Math.abs(lastApplied - boundedTime) < minDelta) return;

    previewSeekInFlightRef.current = true;
    previewLastAppliedTimeRef.current = boundedTime;
    pendingPreviewTimeRef.current = null;

    try {
      if (typeof (preview as HTMLVideoElement & { fastSeek?: (time: number) => void }).fastSeek === "function") {
        (preview as HTMLVideoElement & { fastSeek?: (time: number) => void }).fastSeek?.(boundedTime);
      } else {
        preview.currentTime = boundedTime;
      }
    } catch {
      previewSeekInFlightRef.current = false;
    }
  }, [canUseDedicatedPreview]);

  const tryAutoPlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !autoPlayPendingRef.current) return;

    if (video.readyState < 3) {
      const waitAndPlay = () => {
        video.removeEventListener("canplay", waitAndPlay);
        setTimeout(() => {
          if (!autoPlayPendingRef.current) return;
          const playPromise = video.play();
          if (playPromise && typeof playPromise.then === "function") {
            playPromise.then(() => {
              autoPlayPendingRef.current = false;
              setIsPlaying(true);
              if (audioRef.current && audioSrcRef.current) {
                audioRef.current.currentTime = video.currentTime;
                audioRef.current.playbackRate = video.playbackRate;
                audioRef.current.play().catch(() => { });
              }
            }).catch(() => { });
          } else {
            autoPlayPendingRef.current = false;
            setIsPlaying(true);
            if (audioRef.current && audioSrcRef.current) {
              audioRef.current.currentTime = video.currentTime;
              audioRef.current.playbackRate = video.playbackRate;
              audioRef.current.play().catch(() => { });
            }
          }
        }, 400); // 400ms buffer fill delay
      };
      video.addEventListener("canplay", waitAndPlay);
      return;
    }

    const playPromise = video.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise
        .then(() => {
          autoPlayPendingRef.current = false;
          setIsPlaying(true);
          if (audioRef.current && audioSrcRef.current) {
            audioRef.current.currentTime = video.currentTime;
            audioRef.current.playbackRate = video.playbackRate;
            audioRef.current.play().catch(() => { });
          }
        })
        .catch(() => { });
    } else {
      autoPlayPendingRef.current = false;
      setIsPlaying(true);
      if (audioRef.current && audioSrcRef.current) {
        audioRef.current.currentTime = video.currentTime;
        audioRef.current.playbackRate = video.playbackRate;
        audioRef.current.play().catch(() => { });
      }
    }
  }, []);

  const resetRetryState = useCallback(() => {
    streamRetryUrlsRef.current = [];
    streamRetryTotalRef.current = 0;
    streamRetryAttemptRef.current = 0;
    isRetryingStreamRef.current = false;
  }, []);

  // ── Playback Engine (Shaka DASH/HLS, retries, dead-stream recovery) ──
  const {
    clearDeadStreamTimer,
    triggerDeadStreamCheck,
    retryNextStream,
    stableHandleVideoError,
    destroyActivePlayer,
  } = usePlaybackEngine({
    videoRef,
    shakaRef,
    activeEngineRef,
    fileInputRef,
    videoSrc,
    isHlsSource,
    isDashSource,
    currentLocalFilePath,
    qualityOptions,
    qualityOptionsRef,
    baseHttpQualityOptionsRef,
    shakaDestroyPromiseRef,
    suppressMediaErrorsUntilRef,
    pendingRetrySeekTimeRef,
    autoPlayPendingRef,
    youtubeQualitySwitchPendingRef,
    streamDrmKeysRef,
    loadedUrlInputRef,
    driveExtractorFallbackTriedRef,
    streamRetryUrlsRef,
    streamRetryTotalRef,
    streamRetryAttemptRef,
    isRetryingStreamRef,
    hasPlaybackStartedForSrcRef,
    deadStreamTimerRef,
    liveReloadAttemptsRef,
    liveReloadPendingRef,
    plPlayingEntryIdRef,
    activePlaylistIdRef,
    playlistsRef,
    stableVideoTitleRef,
    preserveQualityOptionsRef,
    isYoutubeStreamRef,
    currentQualityLabelRef,
    selectedQualityValueRef,
    hasNativeMultiLevelQualityRef,
    preserveAudioTracksRef,
    isRemoteRemuxRef,
    setIsOnlineLoading,
    setOnlineLoadingText,
    setIsPlaying,
    setVideoTitle,
    setDeadStreamNotify,
    setScrapeFailedNotify,
    setQualityOptions,
    setQuality,
    setVideoSrc,
    setAudioSrc,
    setIsYoutubeLive,
    setAvailableAudioTracks,
    setAudioTrack,
    setSelectedAudioTrackId,
    setAvailableTextTracks,
    isHlsLikeUrl,
    isDashLikeUrl,
    isDrivePlaybackLike,
    matchQualityOptionByUrl,
    cleanTrackName,
    formatTrackLabel,
    buildRemuxUrl,
    tryAutoPlay,
    unfreezeFrame,
  });

  const handleMinimize = () => {
    const electron = getElectronApi();
    if (electron) electron.ipcRenderer.send("window-minimize");
  };

  const handleMaximize = () => {
    const electron = getElectronApi();
    if (electron) electron.ipcRenderer.send("window-maximize");
  };

  const handleClose = () => {
    const electron = getElectronApi();
    if (electron) electron.ipcRenderer.send("window-close");
  };

  const applyDemuxTrackState = useCallback((tracks: any) => {
    if (!tracks || tracks.error) return;

    console.log("[DEMUX UI] applyDemuxTrackState:input", tracks);

    const audioTracks = Array.isArray(tracks.audio)
      ? tracks.audio.map((track: any) => {
        const rawLabel = String(track.title || track.label || `Audio Track ${track.trackNumber || track.index}`);
        const title = buildLocalTrackTitle(rawLabel, track.language, track.disposition, 'audio');
        return {
          index: Number(track.index),
          id: String(track.index),
          label: title,
          badge: deriveLocalAudioBadge(track, rawLabel) || (videoSrc?.toLowerCase().includes('.mp4') ? 'AAC' : undefined),
          title: title,
          language: track.language || null,
          codec: track.codec || null,
          disposition: track.disposition || {},
        };
      })
      : [];

    const subtitleTracks: SubtitleTrack[] = Array.isArray(tracks.subtitles)
      ? tracks.subtitles.map((track: any) => {
        const rawLabel = String(track.title || track.label || `Subtitle ${track.trackNumber || track.index}`);
        const badge = deriveLocalSubtitleBadge(track, rawLabel);
        const title = buildLocalTrackTitle(rawLabel, track.language, track.disposition, 'subtitle');
        return {
          id: `demux-${track.index}`,
          label: title,
          badge: badge,
          format: badge,
          title: title,
          source: { type: 'demux', trackIndex: Number(track.index) },
          disposition: track.disposition || {},
        };
      })
      : [];

    setAvailableAudioTracks(disambiguateTrackTitles(audioTracks));
    setAvailableTextTracks(disambiguateTrackTitles(subtitleTracks));

    // Update video format badge
    const videoTracks = Array.isArray(tracks.video) ? tracks.video : [];
    if (videoTracks.length > 0) {
      const currentVideoIndex = tracks.current?.video;
      const currentVideo = videoTracks.find((t: any) => t.index === currentVideoIndex) || videoTracks[0];
      const codec = String(currentVideo.codec || "").toLowerCase();
      let formatLabel = "UND";
      if (codec.includes("h264") || codec.includes("avc")) formatLabel = "AVC";
      else if (codec.includes("hevc") || codec.includes("h265")) formatLabel = "HEVC";
      else if (codec.includes("vp9")) formatLabel = "VP9";
      else if (codec.includes("vp8")) formatLabel = "VP8";
      else if (codec.includes("av1")) formatLabel = "AV1";
      else if (codec.includes("mpeg")) formatLabel = "MPG";
      else if (codec !== "unknown") formatLabel = codec.toUpperCase();

      setFormat(formatLabel);
      setQualityOptions(prev => {
        if (prev.length === 0) return [{ label: "Auto", value: "Auto", format: formatLabel }];
        // If there's only one item, update its format
        if (prev.length === 1) return [{ ...prev[0], format: formatLabel }];
        // Fallback: update any item that matches Default, Auto, or undefined
        return prev.map(opt =>
          (opt.label === "Default" || opt.label === "Auto" || opt.label === "undefined") ? { ...opt, format: formatLabel } : opt
        );
      });

      // Populate stream info fields for the Info modal
      setStreamVideoCodec(codec || null);

      // Derive HDR type from video track color/HDR metadata
      (() => {
        if (currentVideo.hdr?.dolbyVision?.dvProfile != null) {
          setHdrType('Dolby Vision');
        } else if (currentVideo.colorTransfer === 'smpte2084') {
          // SMPTE ST 2084 PQ transfer = HDR10 (or HDR10+ if dynamic metadata present)
          setHdrType('HDR10');
        } else if (currentVideo.colorTransfer === 'arib-std-b67') {
          setHdrType('HLG');
        } else if (
          currentVideo.bitsPerRawSample &&
          parseInt(String(currentVideo.bitsPerRawSample), 10) >= 10 &&
          currentVideo.colorPrimaries === 'bt2020'
        ) {
          setHdrType('HDR');
        } else {
          setHdrType(null);
        }
      })();

      if (currentVideo.fps) {
        setStreamFps(currentVideo.fps);
      } else if (currentVideo.r_frame_rate) {
        const fpsRaw = String(currentVideo.r_frame_rate);
        const fpsParts = fpsRaw.split('/');
        if (fpsParts.length === 2 && parseInt(fpsParts[1], 10) > 0) {
          setStreamFps(Math.round((parseInt(fpsParts[0], 10) / parseInt(fpsParts[1], 10)) * 100) / 100);
        } else {
          setStreamFps(parseFloat(fpsRaw) || null);
        }
      }
    }

    // Set audio codec from the current audio track
    const allAudioTracks = Array.isArray(tracks.audio) ? tracks.audio : [];
    const currentAudioForCodec = allAudioTracks.find((t: any) => t.index === tracks.current?.audio) || allAudioTracks[0];
    if (currentAudioForCodec?.codec) {
      setStreamAudioCodec(String(currentAudioForCodec.codec).toLowerCase());
    }

    const currentAudio = audioTracks.find((track: { id: string; label: string; index: number; title?: string | null }) => track.index === tracks.current?.audio);
    if (currentAudio) {
      setAudioTrack(currentAudio.title || currentAudio.label);
      setSelectedAudioTrackId(currentAudio.id);
    }

    const currentSubtitle = subtitleTracks.find((track: SubtitleTrack) => track.source.type === 'demux' && track.source.trackIndex === tracks.current?.subtitle);
    if (currentSubtitle) {
      setSelectedSubtitleLabel(currentSubtitle.label);
      setSelectedSubtitleId(currentSubtitle.id);
      setCaption(currentSubtitle.label);
    } else {
      setSelectedSubtitleLabel("Off");
      setSelectedSubtitleId("off");
      setCaption("Off");
    }
  }, []);

  const loadDemuxedSubtitleText = useCallback(async (force = false, targetTrackIndex?: number | null) => {
    const electron = getElectronApi();
    console.log("[DEMUX-SUB] loadDemuxedSubtitleText called", { force, isDemuxedLocalFile, targetTrackIndex });
    if (!electron?.ipcRenderer?.invoke || (!isDemuxedLocalFile && !force)) {
      console.log("[DEMUX-SUB] Skipped: guard failed", { hasInvoke: !!electron?.ipcRenderer?.invoke, isDemuxedLocalFile, force });
      return;
    }

    try {
      console.log("[DEMUX-SUB] Calling demux:getSubtitles...", targetTrackIndex);
      const subtitleResult = await electron.ipcRenderer.invoke(
        "demux:getSubtitles",
        targetTrackIndex != null ? { index: targetTrackIndex } : undefined
      );
      console.log("[DEMUX-SUB] demux:getSubtitles result:", {
        supported: subtitleResult?.supported,
        error: subtitleResult?.error,
        subtitleIndex: subtitleResult?.subtitleIndex,
        codec: subtitleResult?.codec,
        format: subtitleResult?.format,
        textLength: subtitleResult?.text?.length ?? 0,
        isPreview: subtitleResult?.isPreview,
      });
      if (!subtitleResult || subtitleResult.error) return;
      if (!subtitleResult.supported) {
        setSubtitles([]);
        setEmbeddedSubtitleText(subtitleResult.reason || "");
        return;
      }

      const rawSubtitleText = String(subtitleResult.text || "").replace(/\uFEFF/g, "").replace(/\0/g, "");
      const trackIndex = subtitleResult.subtitleIndex;

      if (!rawSubtitleText || rawSubtitleText.trim().length === 0) {
        console.warn("[DEMUX-SUB] Subtitle result text was empty for track", trackIndex);
        return;
      }

      const isAss = isAssSubtitleContent(rawSubtitleText);

      if (trackIndex != null) {
        subtitleCacheRef.current.set(`demux-${trackIndex}`, { rawText: rawSubtitleText, cues: isAss ? [] : parseSubtitles(rawSubtitleText), isAss });
        subtitleCacheRef.current.set(trackIndex, { rawText: rawSubtitleText, cues: isAss ? [] : parseSubtitles(rawSubtitleText), isAss });
      }

      if (isAss) {
        console.log("[ASS] Embedded subtitle");
        setSubtitles([]);
        setEmbeddedSubtitleText("");
        if (!selectedSubtitleLabel || selectedSubtitleLabel === "Off") {
          setCaption("Demux");
        }
        setAssSourceFromText(rawSubtitleText, "Embedded ASS subtitle detected");
        return;
      }

      disableAssMode();
      const subtitleText = rawSubtitleText
        .replace(/\{\\[^}]*\}/g, "")
        .replace(/\\N/g, "\n")
        .replace(/\\n/g, "\n");
      const cues = parseSubtitles(subtitleText);
      console.log("[DEMUX-SUB] Parsed cues:", cues.length);
      setSubtitles(cues);
      setEmbeddedSubtitleText("");
      if (cues.length > 0) {
        setCaption("Demux");
      } else {
        setCaption("Off");
      }
    } catch (err) {
      console.error("[DEMUX-SUB] loadDemuxedSubtitleText error:", err);
    }
  }, [isDemuxedLocalFile]);

  const resetTrackUiState = useCallback(() => {
    defaultExtractedSubtitleUrlRef.current = null;
    animeAudioTrackMapRef.current = {};
    subtitleSessionRef.current += 1;
    inFlightSubFetchesRef.current.clear();
    subtitleCacheRef.current.clear();
    preserveAudioTracksRef.current = false;
    userManualAudioSelectionRef.current = false;
    setAvailableAudioTracks([]);
    setAvailableTextTracks([]);
    setSubtitles([]);
    setCaption("Off");
    setSelectedSubtitleLabel("Off");
    setSelectedSubtitleId("off");
    setAudioTrack("Default");
    setSelectedAudioTrackId("default");
    setEmbeddedSubtitleText("");
    setCurrentLocalFilePath("");
    setIsDemuxedLocalFile(false);
    setChapters([]);
    // Disable all stale DOM text tracks so they don't get re-picked up by loadedmetadata
    const vid = videoRef.current as any;
    if (vid && vid.textTracks) {
      for (let i = 0; i < vid.textTracks.length; i++) {
        const t = vid.textTracks[i];
        if (t.kind === "subtitles" || t.kind === "captions") {
          t.mode = "disabled";
        }
      }
    }
    // Reset remote remux state
    isRemoteRemuxRef.current = false;
    remoteRemuxRawUrlRef.current = '';
    remoteRemuxHeadersRef.current = '';
    remoteRemuxSeekOffsetRef.current = 0;
    remoteRemuxVindexRef.current = 0;
    remoteRemuxAindexRef.current = 0;
    remoteRemuxDurationRef.current = 0;
    remoteRemuxStreamsRef.current = [];
  }, []);

  const clearOldDemuxTempOutputs = useCallback(async (keepActive = false) => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;
    try {
      await electron.ipcRenderer.invoke("demux:clearTempOutputs", { keepActive });
    } catch {
      // Best-effort cleanup only.
    }
  }, []);

  const loadLocalFileSource = useCallback(async (input: {
    fileName: string;
    filePath?: string;
    file?: File | null;
  }) => {
    disableAssMode();
    const electron = getElectronApi();
    const fileName = String(input.fileName || "");
    // Defensive path normalization: strip quotes, handle file:// URLs, trim whitespace
    let filePath = String(input.filePath || "").trim().replace(/^["']+|["']+$/g, '');
    if (filePath.startsWith('file://')) {
      filePath = decodeURIComponent(filePath.replace(/^file:\/\/\/?/, ''));
      // On Windows, convert forward slashes back to backslashes for filesystem APIs
      if (/^[a-zA-Z]:/.test(filePath)) filePath = filePath.replace(/\//g, '\\');
    }
    const file = input.file || null;

    await clearOldDemuxTempOutputs(false);
    const lowerName = fileName.toLowerCase();
    const isPlaylistFile =
      /\.(m3u8|m3u)$/i.test(fileName) || String(file?.type || "").toLowerCase().includes("mpegurl");
    const shouldUseDemuxer =
      !!electron?.ipcRenderer?.invoke &&
      isLikelyLocalFilesystemPath(filePath) &&
      !isPlaylistFile &&
      /\.(mkv|avi|mov|wmv|flv|ts|m2ts|webm|mp4|m4v|mpg|mpeg|vob|ogv|3gp|asf|divx|f4v|flv)$/i.test(lowerName);

    console.log("[LOCAL LOAD DECISION]", {
      fileName,
      filePath,
      lowerName,
      isPlaylistFile,
      hasElectronInvoke: !!electron?.ipcRenderer?.invoke,
      isLikelyLocalFilesystemPath: isLikelyLocalFilesystemPath(filePath),
      shouldUseDemuxer,
      hasBrowserFile: !!file,
    });

    // ── Tear down any active online stream before loading a local file ──
    // Destroy HLS/DASH instances immediately so they don't fight with the new source
    if (shakaRef.current) {
      try { await shakaRef.current.destroy(); } catch { }
      shakaRef.current = null;
    }
    // Stop current video element to prevent error events from the dying stream
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
      } catch { }
    }
    // Clear stall recovery timers that could override the local source
    if (stallRecoveryTimerRef.current) {
      clearTimeout(stallRecoveryTimerRef.current);
      stallRecoveryTimerRef.current = null;
    }
    stallRecoveryAttemptRef.current = 0;
    // Clear YouTube recovery/upgrade timers
    if (youtubeRecoveryTimeoutRef.current) {
      clearTimeout(youtubeRecoveryTimeoutRef.current);
      youtubeRecoveryTimeoutRef.current = null;
    }
    youtubeRecoveryInFlightRef.current = false;
    if (youtubeAutoUpgradeTimerRef.current) {
      clearTimeout(youtubeAutoUpgradeTimerRef.current);
      youtubeAutoUpgradeTimerRef.current = null;
    }
    youtubeQualitySwitchPendingRef.current = false;
    // Reset all stream-specific state so late IPC responses don't overwrite the local source
    setIsYoutubeLive(false);
    setActiveOnlineUrl(null);
    loadedUrlInputRef.current = "";
    driveProxyRetryUrlRef.current = null;
    driveRetryUrlsRef.current = [];
    preserveQualityOptionsRef.current = false;
    preserveAudioTracksRef.current = false;
    userManualAudioSelectionRef.current = false;
    autoPlayPendingRef.current = true;
    // Clear audio element if separate audio was in use (e.g. YouTube video-only + audio)
    setAudioSrc(null);
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current.load();
      } catch { }
    }

    hasEndedTriggeredRef.current = false;
    setCurrentFolderId(null);
    pendingRetrySeekTimeRef.current = null;
    resetTrackUiState();

    // Authorize local path for this session before invoking demuxer/folder/media server IPC
    if (filePath && electron && isLikelyLocalFilesystemPath(filePath)) {
      const auth = await authorizeUserLocalPath(filePath);
      if (auth.filePath) filePath = auth.filePath;
    }

    // ── Auto-discover folder sibling media files for natural queue & album menu ──
    if (filePath && electron?.ipcRenderer?.invoke && isLikelyLocalFilesystemPath(filePath)) {
      const alreadyInFolderQueue = localFolderQueueRef.current.some(f => f.filePath === filePath);
      if (alreadyInFolderQueue) {
        setSelectedFolder(filePath);
        selectedFolderRef.current = filePath;
      } else {
        electron.ipcRenderer.invoke('get-folder-media-files', filePath).then((files: Array<{ name: string; path: string }>) => {
          if (Array.isArray(files) && files.length > 0) {
            localFolderQueueRef.current = files.map(f => ({ name: f.name, filePath: f.path }));
            const items = files.map(f => ({
              id: f.path,
              name: f.name,
              filePath: f.path,
            }));
            setFolderFiles(items);
            folderFilesRef.current = items;
            setSelectedFolder(filePath);
            selectedFolderRef.current = filePath;
            const dirParts = filePath.replace(/\\/g, '/').split('/');
            dirParts.pop();
            setFolderName(dirParts.pop() || "Folder");
          }
        }).catch((e: any) => console.error('[FOLDER-SCAN] Error:', e));
      }
    } else if (!file && multiFileQueueRef.current.length === 0) {
      setFolderFiles([]);
      folderFilesRef.current = [];
    }

    revokeActiveObjectUrl();
    let createdObjectUrl: string | null = null;
    if (!(isPlaylistFile && filePath) && file) {
      createdObjectUrl = URL.createObjectURL(file);
      activeObjectUrlRef.current = createdObjectUrl;
    }
    let mediaUrl = createdObjectUrl || "";
    if (filePath && electron?.ipcRenderer?.invoke && (isPlaylistFile || !createdObjectUrl)) {
      try {
        const localServerUrl = await electron.ipcRenderer.invoke("get-local-media-url", filePath);
        if (localServerUrl) mediaUrl = String(localServerUrl);
      } catch { }
    }
    if (!mediaUrl && filePath && !electron) {
      mediaUrl = toFileProtocolUrl(filePath);
    }

    setVideoTitle(fileName || "Local Video");
    stableVideoTitleRef.current = fileName || "Local Video";
    setOnlineLoadingText("Loading local file...");
    setIsOnlineLoading(true);
    setIsPlaying(true);
    setIsYoutubeStream(false);
    isYoutubeStreamRef.current = false;
    setIsYoutubeLive(false);
    setQuality("Auto");
    // Initial guess based on extension, will be refined by demuxer analysis
    const initialFormat = lowerName.endsWith(".webm") ? "VP9" :
      (lowerName.endsWith(".mp4") || lowerName.endsWith(".m4v")) ? "AVC" :
        lowerName.endsWith(".mkv") ? "MKV" :
          lowerName.endsWith(".ts") ? "TS" :
            lowerName.endsWith(".avi") ? "AVI" : "UND";
    setFormat(initialFormat);
    setQualityOptions([{ label: "Auto", value: "Auto", format: initialFormat }]);
    hasNativeMultiLevelQualityRef.current = false;
    setPreviewDisabled(false);
    resetTrackUiState();
    resetRetryState();
    clearDeadStreamTimer();
    setDeadStreamNotify(null);
    setScrapeFailedNotify(null);
    setCurrentLocalFilePath(filePath || "");

    if (shouldUseDemuxer) {
      try {
        console.log("[DEMUX] analyze:start", { filePath });
        const preferredAudioLang = localStorage.getItem('pref_preferredAudioLang') || 'media';
        const analysis = await electron.ipcRenderer.invoke("demux:analyze", { filePath, preferredAudioLang });
        console.log("[DEMUX] analyze:result", analysis);
        if (!analysis?.error) {
          console.log("[DEMUX] analyze:tracks", analysis.tracks);
          applyDemuxTrackState(analysis.tracks);
          setChapters(Array.isArray(analysis.chapters) ? analysis.chapters : []);

          // Auto-enable VR mode if spherical metadata detected
          if (analysis.spherical?.isVR) {
            console.log('[VR] Auto-detected VR content:', analysis.spherical);
            const proj = analysis.spherical.projection || 'equirectangular';
            const stereo = analysis.spherical.stereoMode || 'mono';
            setVrProjection(proj as VRProjection);
            if (stereo === 'sbs') { setVrProjection('sbs'); setVrEye('left'); }
            else if (stereo === 'tb') { setVrProjection('tb'); setVrEye('left'); }
            else { setVrEye('mono'); }
            setVrModeActive(true);
          } else {
            setVrModeActive(false);
          }

          // Start subtitle extraction concurrently with remuxing so preview is ready when playback starts
          const activeSubIndex = analysis.tracks?.current?.subtitle;
          if (activeSubIndex != null) {
            loadDemuxedSubtitleText(true, activeSubIndex).catch(e => console.error("Auto-load subtitle failed:", e));
          }

          console.log("[DEMUX] remux:start", { filePath, time: 0 });
          const remuxResult = await electron.ipcRenderer.invoke("demux:remuxForPlayback", {
            filePath,
            time: 0,
          });
          console.log("[DEMUX] remux:result", remuxResult);
          if (remuxResult?.error) {
            console.error("[DEMUX] remux:error", remuxResult.error);
          }
          if (remuxResult?.url && !remuxResult.error) {
            setIsDemuxedLocalFile(true);
            setVideoSrc(remuxResult.url);
            setAudioSrc(remuxResult.audioUrl || null);
            if (remuxResult.audioUrl) {
              isAudioBufferingSeekRef.current = true;
            }
            // Fallback ensure subtitle extraction triggered if not already in cache
            if (activeSubIndex != null && !subtitleCacheRef.current.has(`demux-${activeSubIndex}`)) {
              loadDemuxedSubtitleText(true, activeSubIndex).catch(e => console.error("Auto-load subtitle failed:", e));
            }

            setTimeout(() => {
              if (videoRef.current) {
                videoRef.current.src = remuxResult.url;
                videoRef.current.load();
                if (remuxResult.audioUrl) {
                  isAudioBufferingSeekRef.current = true;
                  bufferStallPlaybackRateRef.current = videoRef.current.playbackRate || 1;
                  videoRef.current.playbackRate = 0;
                  setIsOnlineLoading(true);
                }
                videoRef.current.play().catch(() => { });
              }
              // Start the audio proxy element if present (split mode)
              if (remuxResult.audioUrl && audioRef.current) {
                audioRef.current.src = remuxResult.audioUrl;
                audioRef.current.load();
                audioRef.current.volume = volume;
                audioRef.current.play().catch(() => { });
              }
            }, 150);

            setTimeout(() => {
              void clearOldDemuxTempOutputs(true);
            }, 800);
            return;
          }
        } else {
          console.error("[DEMUX] analyze:error", analysis?.error);
        }
      } catch (error) {
        console.error("[DEMUX] loadLocalFileSource:fallback", error);
      }
    }

    setChapters([]);
    setVideoSrc(mediaUrl);
    setAudioSrc(null);

    setTimeout(() => {
      if (videoRef.current && !isHlsLikeUrl(mediaUrl) && !isDashLikeUrl(mediaUrl)) {
        videoRef.current.play().catch(() => { });
      }
    }, 100);

    if (electron && filePath) {
      console.log("[LOCAL TRACK FALLBACK] get-media-tracks:send", { filePath });
      electron.ipcRenderer.send("get-media-tracks", filePath);
    }
  }, [applyDemuxTrackState, loadDemuxedSubtitleText, resetTrackUiState]);

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const resolvedFilePath = resolveLocalFilePath(file);

    // ── Route M3U/M3U8 IPTV playlists to Playlist Manager ──
    const ext = file.name.toLowerCase().slice(file.name.lastIndexOf('.'));
    if (ext === '.m3u' || ext === '.m3u8') {
      try {
        const text = await file.text();
        // Multi-entry IPTV playlist (not a single-stream HLS manifest)
        if (
          text.trimStart().startsWith('#EXTM3U') &&
          !text.includes('#EXT-X-TARGETDURATION') &&
          !text.includes('#EXT-X-STREAM-INF')
        ) {
          const name = file.name.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
          const { entries, groups } = parseM3U(text, name);
          const pl: Playlist = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            source: 'local',
            sourceUrl: resolvedFilePath || file.name,
            entries,
            groups,
            lastUpdated: Date.now(),
            autoRefresh: false,
          };
          persistPlaylists([...playlists, pl]);
          setActivePlaylistId(pl.id);
          setLoaderTab('playlist');
          setLoaderOnlyPlaylist(false);
          setIsLoaderOpen(true);
          (e.target as HTMLInputElement).value = '';
          (e.target as HTMLInputElement).blur();
          return;
        }
      } catch (err) {
        console.error('[PLAYLIST] Failed to parse M3U file from file input', err);
      }
    }

    // ── Default: load as local media file ──
    await loadLocalFileSource({
      fileName: file.name,
      filePath: resolvedFilePath,
      file,
    });
    (e.target as HTMLInputElement).value = '';
    (e.target as HTMLInputElement).blur();
  };

  // ── Drag & Drop ──
  const [isDragOver, setIsDragOver] = useState(false);
  const dragCounterRef = useRef(0);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragOver(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);

    const rawFiles = Array.from(e.dataTransfer.files || []);
    const videoExts = [".mp4", ".mkv", ".avi", ".mov", ".webm", ".flv", ".wmv", ".mpg", ".mpeg", ".m4v", ".ts", ".m2ts", ".3gp", ".ogv", ".m3u8", ".m3u"];
    const videoFiles = rawFiles.filter(f => {
      const ext = f.name.toLowerCase().slice(f.name.lastIndexOf("."));
      return f.type.startsWith("video/") || videoExts.includes(ext);
    });

    if (videoFiles.length === 0) return;

    const file = videoFiles[0];
    const resolvedFirstPath = resolveLocalFilePath(file);
    const ext = file.name.toLowerCase().slice(file.name.lastIndexOf("."));

    if (ext === '.m3u' || ext === '.m3u8') {
      try {
        const text = await file.text();
        if (text.includes('#EXTM3U') && !text.includes('#EXT-X-TARGETDURATION') && !text.includes('#EXT-X-STREAM-INF')) {
          const name = file.name.replace(/\.(m3u8?|m3u)$/i, '') || 'Dropped Playlist';
          const { entries, groups } = parseM3U(text, name);
          const pl: Playlist = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            source: 'local',
            sourceUrl: resolvedFirstPath || file.name,
            entries,
            groups,
            lastUpdated: Date.now(),
            autoRefresh: false,
          };
          persistPlaylists([...playlists, pl]);
          setActivePlaylistId(pl.id);
          setLoaderTab("playlist");
          setLoaderOnlyPlaylist(false);
          setIsLoaderOpen(true);
          return;
        }
      } catch (err) {
        console.error('[PLAYLIST] Failed to parse dropped M3U file', err);
      }
    }

    if (videoFiles.length > 1) {
      const queueItems = videoFiles.map(f => ({
        name: f.name,
        filePath: resolveLocalFilePath(f),
        file: f,
      }));
      multiFileQueueRef.current = queueItems;
      multiFileQueueIndexRef.current = 0;
      const items = videoFiles.map(f => {
        const fp = resolveLocalFilePath(f);
        return {
          id: fp || f.name,
          name: f.name,
          filePath: fp,
        };
      });
      setFolderFiles(items);
      folderFilesRef.current = items;
      setSelectedFolder(resolvedFirstPath || file.name);
      selectedFolderRef.current = resolvedFirstPath || file.name;
      setFolderName(`Queue (${videoFiles.length} items)`);
    } else {
      multiFileQueueRef.current = [];
      multiFileQueueIndexRef.current = -1;
    }

    await loadLocalFileSource({
      fileName: file.name,
      filePath: resolvedFirstPath,
      file,
    });
    setAvailableTextTracks([]);
  };

  const playAlbumFile = (url: string, title: string) => {
    pendingRetrySeekTimeRef.current = null;
    autoPlayPendingRef.current = true;
    setVideoSrc(url);
    setAudioSrc(null);
    setQualityOptions([{ label: "Source", value: url, format: "WEB" }]);
    selectedQualityValueRef.current = url;
    setQuality("Source");
    setAvailableTextTracks([]);
    setAvailableAudioTracks([]);
    setVideoTitle(title);
    stableVideoTitleRef.current = title;
    setOnlineLoadingText("Connecting to source...");
    setIsOnlineLoading(true);
    setIsPlaying(true);
    if (videoRef.current) {
      videoRef.current.src = url;
      videoRef.current.load();
      tryAutoPlay();
    }
  };

  const playAlbumFileWithCdn = async (_fileId: string, _fileName: string) => {
  };

  const playFolderFile = async (_folderId: string, _fileName: string) => {

  };

  const handleLoadUrl = async (url: string, customReferer?: string, httpHeaders?: Record<string, string>, isFromPlaylist: boolean = false) => {
    if (!url.trim() && !customReferer?.trim()) return;
    setIsOnlineLoading(true);

    // ── Immediately tear down old stream so old frames don't bleed through ──
    if (shakaRef.current) {
      try { await shakaRef.current.destroy(); } catch { }
      shakaRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
      } catch { }
    }
    setVideoSrc("");
    setAudioSrc(null);
    if (stallRecoveryTimerRef.current) {
      clearTimeout(stallRecoveryTimerRef.current);
      stallRecoveryTimerRef.current = null;
    }
    stallRecoveryAttemptRef.current = 0;

    void clearOldDemuxTempOutputs(false);
    setTimeout(() => {
      void clearOldDemuxTempOutputs(false);
    }, 1200);
    resetTrackUiState();
    clearDeadStreamTimer();
    setDeadStreamNotify(null);
    setScrapeFailedNotify(null);
    if (!isFromPlaylist) {
      setPlPlayingEntryId(null);
      plPlayingEntryIdRef.current = null;
    }
    setFolderFiles([]);
    setCurrentFolderId(null);
    pendingRetrySeekTimeRef.current = null;
    const trimmedUrl = normalizeOnlineUrl(sanitizeOnlineUrl(url));
    const lowerUrl = trimmedUrl.toLowerCase();
    const isYouTubeUrl = lowerUrl.includes("youtube.com") || lowerUrl.includes("youtu.be");
    const directSource = resolveDirectVideoUrl(trimmedUrl);
    const driveRetries = getDriveRetryUrls(trimmedUrl);
    loadedUrlInputRef.current = trimmedUrl;
    driveExtractorFallbackTriedRef.current = false;

    driveProxyRetryUrlRef.current = null;
    driveRetryUrlsRef.current = driveRetries;
    resetRetryState();
    setPreviewDisabled(false);
    setActiveOnlineUrl(null);
    setIsYoutubeLive(false);

    autoPlayPendingRef.current = true;

    const electron = getElectronApi();


    if (!directSource) {
      setIsYoutubeStream(isYouTubeUrl);
      isYoutubeStreamRef.current = isYouTubeUrl;
      setQuality("Auto");
      setFormat("UND");
      setQualityOptions([{ label: "Auto", value: "Auto" }]);
      hasNativeMultiLevelQualityRef.current = false;
      baseHttpQualityOptionsRef.current = [];
      preserveQualityOptionsRef.current = false; // Allow DASH/HLS quality list to update for new stream
      preserveAudioTracksRef.current = false;
      userManualAudioSelectionRef.current = false;

      const loadingText = "Loading online video...";
      setVideoTitle(loadingText);
      if (!isFromPlaylist) {
        stableVideoTitleRef.current = loadingText;
      }

      setOnlineLoadingText("Resolving stream...");
      setIsOnlineLoading(true);

      if (electron) {
        if (isYouTubeUrl) {
          setActiveOnlineUrl(trimmedUrl);
          electron.ipcRenderer.send("fetch-online-video", { url: trimmedUrl, referer: customReferer, httpHeaders, isFromPlaylist });
        } else {
          setActiveOnlineUrl(trimmedUrl);
          electron.ipcRenderer.send("fetch-online-video", { url: trimmedUrl, referer: customReferer, httpHeaders, isFromPlaylist });
        }
      } else {
        setVideoSrc("");
        setAudioSrc(null);
        setIsPlaying(false);
        setVideoTitle("Online extraction unavailable (Electron bridge not found)");
      }
    } else {
      const isDirectManifestSource = isHlsLikeUrl(directSource.url) || isDashLikeUrl(directSource.url);

      if ((isDrivePlaybackLike(trimmedUrl) || isDirectManifestSource) && electron) {
        setIsYoutubeStream(false);
        isYoutubeStreamRef.current = false;
        setQuality("Auto");
        setFormat("UND");
        setQualityOptions([{ label: "Auto", value: "Auto" }]);
        hasNativeMultiLevelQualityRef.current = false;
        baseHttpQualityOptionsRef.current = [];
        preserveQualityOptionsRef.current = false;
        preserveAudioTracksRef.current = false;
        userManualAudioSelectionRef.current = false;

        const loadingText = isDrivePlaybackLike(trimmedUrl) ? "Loading Drive video..." : "Loading stream manifest...";
        setVideoTitle(loadingText);
        if (!isFromPlaylist) {
          stableVideoTitleRef.current = loadingText;
        }

        setOnlineLoadingText("Resolving stream...");
        setIsOnlineLoading(true);
        electron.ipcRenderer.send("fetch-online-video", { url: trimmedUrl, referer: customReferer, httpHeaders, isFromPlaylist });
        return;
      }

      setIsYoutubeStream(false);
      isYoutubeStreamRef.current = false;
      setQuality("Auto");
      setFormat("UND");
      setQualityOptions([{ label: "Auto", value: "Auto" }]);
      hasNativeMultiLevelQualityRef.current = false;
      baseHttpQualityOptionsRef.current = [];
      preserveQualityOptionsRef.current = false;
      preserveAudioTracksRef.current = false;
      userManualAudioSelectionRef.current = false;

      setVideoSrc(directSource.url);
      setAudioSrc(null);
      setVideoTitle(directSource.title);
      stableVideoTitleRef.current = directSource.title;
      setOnlineLoadingText("Connecting to source...");
      setIsOnlineLoading(true);
      driveProxyRetryUrlRef.current = null;
      setIsPlaying(true);
      if (videoRef.current && !isHlsLikeUrl(directSource.url) && !isDashLikeUrl(directSource.url)) {
        videoRef.current.src = directSource.url;
        videoRef.current.load();
        tryAutoPlay();
      }
    }
  };

  const submitUrlInput = async () => {
    if (!urlInput.trim()) return;
    let trimmed = urlInput.trim();
    let finalHeaders: Record<string, string> = {};
    let finalDrmKeys: Record<string, string> = {};

    const pipeIdx = trimmed.indexOf('|');
    if (pipeIdx > 0) {
      const pipeParams = trimmed.substring(pipeIdx + 1);
      trimmed = trimmed.substring(0, pipeIdx);
      for (const param of pipeParams.split('&')) {
        const eqIdx = param.indexOf('=');
        if (eqIdx > 0) {
          const pk = param.substring(0, eqIdx).trim().toLowerCase();
          const pv = param.substring(eqIdx + 1).trim();
          if (pk === 'user-agent') finalHeaders['user-agent'] = pv;
          else if (pk === 'referer' || pk === 'referrer') finalHeaders['referer'] = pv;
          else if (pk === 'origin') finalHeaders['origin'] = pv;
          else if (pk === 'cookie') finalHeaders['cookie'] = pv;
          else if (pk === 'drmscheme' || pk === 'drmlicense') {
            if (pk === 'drmlicense' && pv.includes(':')) {
              for (const p of pv.split(',')) {
                const [kid, k] = p.split(':');
                if (kid && k) finalDrmKeys[kid.trim()] = k.trim();
              }
            }
          }
          else finalHeaders[pk] = pv;
        }
      }
    }

    // ── Merge advanced UI fields (UI values are lower priority than pipe-params) ──
    if (cookieInput.trim() && !finalHeaders['cookie']) finalHeaders['cookie'] = cookieInput.trim();
    if (originInput.trim() && !finalHeaders['origin']) finalHeaders['origin'] = originInput.trim();
    if (userAgentPreset !== 'default' && !finalHeaders['user-agent']) {
      const UA_PRESETS: Record<string, string> = {
        chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
        safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
        android: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36',
        iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      };
      if (userAgentPreset === 'custom') {
        // custom UA is stored in the same field; handled via pipe params or not at all
      } else if (UA_PRESETS[userAgentPreset]) {
        finalHeaders['user-agent'] = UA_PRESETS[userAgentPreset];
      }
    }
    if (drmScheme === 'clearkey' && clearKeyInput.trim()) {
      for (const pair of clearKeyInput.trim().split(',')) {
        const [kid, key] = pair.split(':');
        if (kid?.trim() && key?.trim()) finalDrmKeys[kid.trim()] = key.trim();
      }
    }
    if (drmScheme === 'widevine' && drmLicenseUrl.trim()) {
      finalHeaders['x-drm-scheme'] = 'widevine';
      finalHeaders['x-drm-license-url'] = drmLicenseUrl.trim();
    }

    // ── Route local filesystem paths entered in URL input ──
    if (isLikelyLocalFilesystemPath(trimmed)) {
      const normalizedPath = trimmed.startsWith('file://')
        ? decodeURIComponent(trimmed.replace(/^file:\/\/\/?/, '').replace(/\//g, '\\'))
        : trimmed;
      const fileName = normalizedPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Local Video';
      const fileExt = fileName.toLowerCase().slice(fileName.lastIndexOf('.'));

      // Check if it's an IPTV M3U playlist before routing to local loader
      if (fileExt === '.m3u' || fileExt === '.m3u8') {
        try {
          const electron = getElectronApi();
          if (electron) {
            await authorizeUserLocalPath(normalizedPath);
          }
          const text = electron?.ipcRenderer?.invoke
            ? await electron.ipcRenderer.invoke('read-file-text', normalizedPath)
            : null;
          if (
            text &&
            text.trimStart().startsWith('#EXTM3U') &&
            !text.includes('#EXT-X-TARGETDURATION') &&
            !text.includes('#EXT-X-STREAM-INF')
          ) {
            const name = fileName.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
            const { entries, groups } = parseM3U(text, name);
            const pl: Playlist = {
              id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              name,
              source: 'local',
              sourceUrl: normalizedPath,
              entries,
              groups,
              lastUpdated: Date.now(),
              autoRefresh: false,
            };
            persistPlaylists([...playlists, pl]);
            setActivePlaylistId(pl.id);
            setLoaderTab('playlist');
            setLoaderOnlyPlaylist(false);
            setIsLoaderOpen(true);
            setUrlInput('');
            setRefererInput('');
            return;
          }
        } catch (err) {
          console.error('[PLAYLIST] submitUrlInput local M3U parse failed:', err);
        }
      }

      setIsLoaderOpen(false);
      setUrlInput('');
      setRefererInput('');
      await loadLocalFileSource({ fileName, filePath: normalizedPath, file: null });
      return;
    }

    setIsProbingUrl(true);
    // Fast universal probe for playlist signatures (only for HTTP(S) URLs)
    const isHttpUrl = /^https?:\/\//i.test(trimmed);
    if (isHttpUrl) try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500); // 1.5s max wait for probe

      // Fetch the first few bytes to check if it's a playlist
      const resp = await fetch(trimmed, {
        headers: { Range: 'bytes=0-4096' },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const text = await resp.text();
      // If it starts with #EXTM3U and lacks single-stream markers, it's an IPTV playlist
      if (text.trimStart().startsWith('#EXTM3U') && !text.includes('#EXT-X-TARGETDURATION') && !text.includes('#EXT-X-STREAM-INF')) {
        await importPlaylistFromUrl(trimmed);
        setIsLoaderOpen(true);
        setLoaderTab("playlist");
        setLoaderOnlyPlaylist(false);
        setUrlInput("");
        setRefererInput("");
        setIsProbingUrl(false);
        return;
      }
    } catch (err) {
      // Ignore errors (timeout, not text, etc.) and fallback to normal media load
    }
    setIsProbingUrl(false);

    if (Object.keys(finalDrmKeys).length > 0) {
      pendingDrmKeysForNextStreamRef.current = finalDrmKeys;
    }
    await handleLoadUrl(trimmed, finalHeaders['referer'] || refererInput, finalHeaders);
    setIsLoaderOpen(false);
    setUrlInput("");
    setRefererInput("");
    setCookieInput("");
    setOriginInput("");
    setUserAgentPreset("default");
    setDrmScheme("none");
    setClearKeyInput("");
    setDrmLicenseUrl("");
    setAdvancedStreamOpen(false);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };


  // ── Playlist Logic ─────────────────────────────────────────────────────────


  const persistPlaylists = useCallback((updated: Playlist[]) => {
    setPlaylists(updated);
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('save-playlists', updated).catch(() => { });
    } else {
      try { localStorage.setItem('aether_playlists', JSON.stringify(updated)); } catch { }
    }
  }, []);

  const parseM3U = useCallback((text: string, _sourceName: string): { entries: PlaylistEntry[]; groups: string[] } => {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const entries: PlaylistEntry[] = [];
    const groupSet = new Set<string>();
    let pendingDuration = -1;
    let pendingName = '';
    let pendingLogo = '';
    let pendingGroup = '';
    let pendingHeaders: Record<string, string> = {};
    let pendingDrmKeys: Record<string, string> = {};
    let idx = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line === '#EXTM3U') continue;

      // Parse #EXTVLCOPT directives (e.g. http-user-agent, http-referrer)
      if (line.startsWith('#EXTVLCOPT:')) {
        const optVal = line.substring(11);
        const eqIdx = optVal.indexOf('=');
        if (eqIdx > 0) {
          const optKey = optVal.substring(0, eqIdx).trim().toLowerCase();
          const optData = optVal.substring(eqIdx + 1).trim();
          if (optKey === 'http-user-agent') pendingHeaders['user-agent'] = optData;
          else if (optKey === 'http-referrer' || optKey === 'http-referer') pendingHeaders['referer'] = optData;
          else if (optKey === 'http-origin') pendingHeaders['origin'] = optData;
        }
        continue;
      }

      // Parse #EXTHTTP JSON headers (e.g. {"cookie":"..."})
      if (line.startsWith('#EXTHTTP:')) {
        try {
          const jsonStr = line.substring(9).trim();
          const parsed = JSON.parse(jsonStr);
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string') pendingHeaders[k.toLowerCase()] = v;
            }
          }
        } catch { /* ignore malformed JSON */ }
        continue;
      }

      // Parse KODIPROP DRM keys and headers
      if (line.startsWith('#KODIPROP:')) {
        const propVal = line.substring(10);
        const eqIdx = propVal.indexOf('=');
        if (eqIdx > 0) {
          const key = propVal.substring(0, eqIdx).trim().toLowerCase();
          const val = propVal.substring(eqIdx + 1).trim();
          if (key === 'inputstream.adaptive.license_key') {
            // Check if it's a Kodi 4-pipe format (license_url|headers|body|response)
            // vs simple ClearKey hex (KID:KEY or KID1:KEY1,KID2:KEY2)
            if (val.includes('|')) {
              // 4-pipe Widevine/PlayReady format — not supported for playback,
              // but store the raw value so the app knows DRM is present
              console.log('[KODIPROP] Skipping non-ClearKey license_key (pipe format):', val.substring(0, 60) + '...');
            } else {
              const keysArray = val.split(',');
              for (const kPair of keysArray) {
                if (kPair.includes(':')) {
                  const [kid, k] = kPair.split(':');
                  pendingDrmKeys[kid] = k;
                } else {
                  pendingDrmKeys['00000000000000000000000000000000'] = kPair;
                }
              }
            }
          } else if (key === 'inputstream.adaptive.manifest_headers' || key === 'inputstream.adaptive.stream_headers') {
            // Parse &-separated Key=Value header pairs
            for (const hdr of val.split('&')) {
              const hdrEq = hdr.indexOf('=');
              if (hdrEq > 0) {
                const hk = hdr.substring(0, hdrEq).trim().toLowerCase();
                const hv = decodeURIComponent(hdr.substring(hdrEq + 1).trim());
                if (hk === 'user-agent') pendingHeaders['user-agent'] = hv;
                else if (hk === 'referer' || hk === 'referrer') pendingHeaders['referer'] = hv;
                else if (hk === 'origin') pendingHeaders['origin'] = hv;
                else if (hk === 'cookie') pendingHeaders['cookie'] = hv;
                else pendingHeaders[hk] = hv;
              }
            }
          }
          // Other KODIPROP keys (inputstream, manifest_type, etc.) are informational — skip silently
        }
        continue;
      }

      // Skip other comment/directive lines (but NOT #EXTINF)
      if (line.startsWith('#') && !line.startsWith('#EXTINF')) continue;

      if (line.startsWith('#EXTINF:')) {
        // Parse: #EXTINF:duration tvg-logo="..." group-title="...",Track Name
        const afterTag = line.substring(8);

        let inQuotes = false;
        let commaIdx = -1;
        for (let i = 0; i < afterTag.length; i++) {
          if (afterTag[i] === '"') {
            inQuotes = !inQuotes;
          } else if (afterTag[i] === ',' && !inQuotes) {
            commaIdx = i;
            break;
          }
        }

        const metaPart = commaIdx >= 0 ? afterTag.substring(0, commaIdx) : afterTag;
        pendingName = commaIdx >= 0 ? afterTag.substring(commaIdx + 1).trim() : '';

        // Parse duration (first number)
        const durMatch = metaPart.match(/^-?\d+/);
        pendingDuration = durMatch ? parseInt(durMatch[0]) : -1;

        // Parse tvg-logo (supports both quoted and unquoted values)
        const logoMatch = metaPart.match(/tvg-logo=(?:"([^"]*)"|([^\s]+))/i);
        pendingLogo = logoMatch ? (logoMatch[1] || logoMatch[2]) : '';

        // Parse group-title (supports both quoted and unquoted values)
        const groupMatch = metaPart.match(/group-title=(?:"([^"]*)"|([^\s]+))/i);
        pendingGroup = groupMatch ? (groupMatch[1] || groupMatch[2]) : '';
        if (pendingGroup) groupSet.add(pendingGroup);
        continue;
      }

      if (!line.startsWith('#')) {
        // This is a URL/path line — also parse pipe-separated headers (|key=val&key=val)
        let url = line;
        const pipeIdx = url.indexOf('|');
        if (pipeIdx > 0) {
          const pipeParams = url.substring(pipeIdx + 1);
          url = url.substring(0, pipeIdx);
          // Parse key=value pairs separated by &
          for (const param of pipeParams.split('&')) {
            const eqIdx = param.indexOf('=');
            if (eqIdx > 0) {
              const pk = param.substring(0, eqIdx).trim().toLowerCase();
              const pv = param.substring(eqIdx + 1).trim();
              if (pk === 'user-agent') pendingHeaders['user-agent'] = pv;
              else if (pk === 'referer' || pk === 'referrer') pendingHeaders['referer'] = pv;
              else if (pk === 'origin') pendingHeaders['origin'] = pv;
              else if (pk === 'cookie') pendingHeaders['cookie'] = pv;
              else if (pk === 'drmscheme' || pk === 'drmlicense') {
                if (pk === 'drmlicense' && pv.includes(':')) {
                  for (const p of pv.split(',')) {
                    const [kid, k] = p.split(':');
                    if (kid && k) pendingDrmKeys[kid.trim()] = k.trim();
                  }
                }
              }
              else pendingHeaders[pk] = pv;
            }
          }
        }

        const entryName = pendingName || url.split('/').pop()?.split('?')[0] || `Track ${idx + 1}`;
        const entryId = `pl-${idx}-${Math.abs(url.split('').reduce((a, b) => ((a << 5) - a) + b.charCodeAt(0), 0)).toString(36)}`;
        const hasHeaders = Object.keys(pendingHeaders).length > 0;
        const hasDrmKeys = Object.keys(pendingDrmKeys).length > 0;

        entries.push({
          id: entryId,
          name: entryName,
          url,
          duration: pendingDuration,
          group: pendingGroup,
          logo: pendingLogo,
          originalIndex: idx,
          isHidden: false,
          isFavorite: false,
          ...(hasHeaders ? { httpHeaders: { ...pendingHeaders } } : {}),
          ...(hasDrmKeys ? { drmKeys: { ...pendingDrmKeys } } : {}),
        });
        idx++;
        pendingDuration = -1;
        pendingName = '';
        pendingLogo = '';
        pendingGroup = '';
        pendingHeaders = {};
        pendingDrmKeys = {};
      }
    }

    return { entries, groups: Array.from(groupSet).sort() };
  }, []);

  const importPlaylistFromFile = useCallback(async () => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;
    try {
      const result = await electron.ipcRenderer.invoke('dialog:openFile', {
        title: 'Open Playlist',
        filters: [
          { name: 'M3U Playlists', extensions: ['m3u', 'm3u8'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (!result) return;

      const filePath = typeof result === 'string' ? result : result?.path || result?.filePaths?.[0];
      if (!filePath) return;

      const content = await electron.ipcRenderer.invoke('read-file-text', filePath);
      if (!content) return;

      // ── Direct video playback fallback ──
      if (!content.trimStart().startsWith('#EXTM3U')) {
        const fileName = String(filePath).split(/[\\/]/).pop() || 'Local Video';
        setPlImportMode(false);
        await loadLocalFileSource({ fileName, filePath, file: null });
        setIsLoaderOpen(false);
        return;
      }

      const name = String(filePath).split(/[\\/]/).pop()?.replace(/\.(m3u8?|m3u)$/i, '') || 'Untitled Playlist';
      const { entries, groups } = parseM3U(content, name);

      const pl: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        source: 'local',
        sourceUrl: filePath,
        entries,
        groups,
        lastUpdated: Date.now(),
        autoRefresh: false,
      };

      persistPlaylists([...playlists, pl]);
      setActivePlaylistId(pl.id);
      setPlImportMode(false);
    } catch (err) {
      console.error('[PLAYLIST] Import failed:', err);
    }
  }, [playlists, parseM3U, persistPlaylists, loadLocalFileSource]);

  const importPlaylistFromUrl = useCallback(async (url: string) => {
    if (!url.trim()) return;
    setPlRefreshing(true);
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();

      // ── Direct video URL fallback ──
      const isM3U = text.trimStart().startsWith('#EXTM3U');
      if (!isM3U) {
        const directVideoExts = /\.(mp4|mkv|avi|mov|webm|flv|wmv|ts|m2ts|mpg|mpeg|m4v|3gp|ogv)(\?|$)/i;
        const contentType = resp.headers.get('content-type') || '';
        const looksLikeVideo =
          directVideoExts.test(url) ||
          contentType.startsWith('video/') ||
          contentType.includes('octet-stream');

        if (looksLikeVideo) {
          setPlImportMode(false);
          setPlImportUrl('');
          setPlRefreshing(false);
          setLoaderTab('online');
          await handleLoadUrl(url);
          setIsLoaderOpen(false);
          return;
        }

        console.warn('[PLAYLIST] URL does not appear to be an M3U playlist or direct video:', url);
        setPlRefreshing(false);
        return;
      }

      const name = url.split('/').pop()?.split('?')[0]?.replace(/\.(m3u8?|m3u)$/i, '') || 'Remote Playlist';
      const { entries, groups } = parseM3U(text, name);

      const pl: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        source: 'remote',
        sourceUrl: url,
        entries,
        groups,
        lastUpdated: Date.now(),
        autoRefresh: true,
      };

      persistPlaylists([...playlists, pl]);
      setActivePlaylistId(pl.id);
      setPlImportMode(false);
      setPlImportUrl('');
    } catch (err) {
      console.error('[PLAYLIST] Remote import failed:', err);
    } finally {
      setPlRefreshing(false);
    }
  }, [playlists, parseM3U, persistPlaylists, handleLoadUrl]);

  const refreshPlaylist = useCallback(async (playlistId: string) => {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl) return;
    setPlRefreshing(true);

    try {
      let text = '';
      if (pl.source === 'remote') {
        const resp = await fetch(pl.sourceUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        text = await resp.text();
      } else {
        const electron = getElectronApi();
        if (electron?.ipcRenderer?.invoke) {
          text = await electron.ipcRenderer.invoke('read-file-text', pl.sourceUrl);
        }
      }

      if (!text) { setPlRefreshing(false); return; }

      const { entries: newEntries, groups } = parseM3U(text, pl.name);

      // Preserve favorites and hidden status from old entries
      const oldMap = new Map(pl.entries.map(e => [e.url, e]));
      for (const entry of newEntries) {
        const old = oldMap.get(entry.url);
        if (old) {
          entry.isFavorite = old.isFavorite;
          entry.isHidden = old.isHidden;
          if (old.name !== entry.name && old.name !== entry.url.split('/').pop()?.split('?')[0]) {
            entry.name = old.name; // Preserve user renames
          }
        }
      }

      const updated = playlists.map(p => p.id === playlistId ? {
        ...p,
        entries: newEntries,
        groups,
        lastUpdated: Date.now(),
      } : p);
      persistPlaylists(updated);
    } catch (err) {
      console.error('[PLAYLIST] Refresh failed:', err);
    } finally {
      setPlRefreshing(false);
    }
  }, [playlists, parseM3U, persistPlaylists]);

  // Auto-refresh remote playlists on startup
  useEffect(() => {
    const toRefresh = playlists.filter(p => p.source === 'remote' && p.autoRefresh);
    if (toRefresh.length === 0) return;
    const timer = setTimeout(() => {
      toRefresh.forEach(p => {
        void refreshPlaylist(p.id);
      });
    }, 3000); // Delay to not block startup
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only on mount

  const deletePlaylist = useCallback((playlistId: string) => {
    persistPlaylists(playlists.filter(p => p.id !== playlistId));
    if (activePlaylistId === playlistId) setActivePlaylistId(null);
  }, [playlists, activePlaylistId, persistPlaylists]);

  const togglePlaylistAutoRefresh = useCallback((playlistId: string) => {
    const updated = playlists.map(p => p.id === playlistId ? { ...p, autoRefresh: !p.autoRefresh } : p);
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const toggleFavorite = useCallback((playlistId: string, entryId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, isFavorite: !e.isFavorite } : e) };
    });
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const renamePlaylistEntry = useCallback((playlistId: string, entryId: string, newName: string) => {
    if (!newName.trim()) return;
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, name: newName.trim() } : e) };
    });
    persistPlaylists(updated);
    setPlEditingEntryId(null);
  }, [playlists, persistPlaylists]);

  const renamePlaylist = useCallback((playlistId: string, newName: string) => {
    if (!newName.trim()) {
      setPlListRenamingId(null);
      return;
    }
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, name: newName.trim() };
    });
    persistPlaylists(updated);
    setPlListRenamingId(null);
  }, [playlists, persistPlaylists]);

  const deletePlaylistEntry = useCallback((playlistId: string, entryId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, isHidden: true } : e) };
    });
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const reorderPlaylistEntries = useCallback((playlistId: string, fromId: string, toId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      const arr = [...p.entries];
      const fromIdx = arr.findIndex(e => e.id === fromId);
      const toIdx = arr.findIndex(e => e.id === toId);
      if (fromIdx < 0 || toIdx < 0) return p;
      const [moved] = arr.splice(fromIdx, 1);
      arr.splice(toIdx, 0, moved);
      return { ...p, entries: arr };
    });
    persistPlaylists(updated);
    setPlDragOverId(null);
  }, [playlists, persistPlaylists]);

  const playPlaylistEntry = useCallback((entry: PlaylistEntry) => {
    setPlPlayingEntryId(entry.id);
    setIsLoaderOpen(false);
    // Strip surrounding quotes that some M3U editors/tools leave around file paths
    const url = entry.url.replace(/^["']+|["']+$/g, "").trim();
    if (/^[a-zA-Z]:[\\/]/.test(url) || url.startsWith('/') || url.startsWith('file://')) {
      void loadLocalFileSource({ fileName: entry.name, filePath: url, file: null });
    } else {
      // Pass IPTV httpHeaders (cookie, user-agent, referer) from M3U metadata
      const referer = entry.httpHeaders?.['referer'] || undefined;
      pendingDrmKeysForNextStreamRef.current = entry.drmKeys || null;
      void handleLoadUrl(url, referer, entry.httpHeaders, true);
    }
    setVideoTitle(entry.name);
    stableVideoTitleRef.current = entry.name;
  }, [handleLoadUrl, loadLocalFileSource]);

  const playNextEntry = useCallback(() => {
    console.log('[QUEUE] playNextEntry triggered');

    // ── 1. Check Active M3U Playlist ──
    const plId = activePlaylistIdRef.current || activePlaylistId;
    if (plId) {
      const plList = playlistsRef.current.length ? playlistsRef.current : playlists;
      const pl = plList.find(p => p.id === plId);
      if (pl) {
        const visible = pl.entries.filter(e => !e.isHidden);
        const playingId = plPlayingEntryIdRef.current || plPlayingEntryId;
        let currentIdx = visible.findIndex(e => e.id === playingId);
        if (currentIdx < 0) {
          const curUrl = currentLocalFilePathRef.current || activeOnlineUrlRef.current || videoSrcRef.current;
          currentIdx = visible.findIndex(e => e.url === curUrl || e.name === videoTitle);
        }
        if (currentIdx >= 0 && currentIdx < visible.length - 1) {
          const next = visible[currentIdx + 1];
          if (next) {
            console.log('[QUEUE] Playing next playlist entry:', next.name);
            playPlaylistEntry(next);
            return;
          }
        }
      }
    }

    // ── 2. Check Multi-File Dropped/Picked Queue ──
    if (multiFileQueueRef.current.length > 1) {
      const q = multiFileQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = multiFileQueueIndexRef.current;
      if (curIdx < 0) {
        curIdx = q.findIndex(item => (item.filePath && item.filePath === curPath) || item.name === videoTitle);
      }
      if (curIdx >= 0 && curIdx < q.length - 1) {
        const nextIdx = curIdx + 1;
        const next = q[nextIdx];
        multiFileQueueIndexRef.current = nextIdx;
        setSelectedFolder(next.filePath || next.name);
        selectedFolderRef.current = next.filePath || next.name;
        console.log('[QUEUE] Playing next multi-file queue entry:', next.name);
        void loadLocalFileSource({
          fileName: next.name,
          filePath: next.filePath,
          file: next.file || null,
        });
        return;
      }
    }

    // ── 3. Check Online Album / Folder Files (`folderFiles`) ──
    const ff = folderFilesRef.current.length ? folderFilesRef.current : folderFiles;
    if (ff.length > 1) {
      const curSelected = selectedFolderRef.current || selectedFolder;
      const curLocal = currentLocalFilePathRef.current;
      const curOnline = activeOnlineUrlRef.current;
      let curIdx = ff.findIndex(f => f.id === curSelected || (f.filePath && f.filePath === curLocal) || (f.url && f.url === curOnline) || f.name === videoTitle);
      if (curIdx >= 0 && curIdx < ff.length - 1) {
        const next = ff[curIdx + 1];
        console.log('[QUEUE] Playing next album/folder entry:', next.name);
        setSelectedFolder(next.id);
        selectedFolderRef.current = next.id;
        if (next.url) {
          playAlbumFile(next.url, next.name);
        } else if (currentFolderId) {
          playFolderFile(currentFolderId, next.name);
        } else if ((next as any).filePath) {
          void loadLocalFileSource({ fileName: next.name, filePath: (next as any).filePath, file: null });
        } else {
          void playAlbumFileWithCdn(next.id, next.name);
        }
        return;
      }
    }

    // ── 4. Check Local Folder Sibling Queue ──
    if (localFolderQueueRef.current.length > 1) {
      const lq = localFolderQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = lq.findIndex(f => f.filePath === curPath || f.name === videoTitle);
      if (curIdx >= 0 && curIdx < lq.length - 1) {
        const next = lq[curIdx + 1];
        console.log('[QUEUE] Playing next local folder sibling entry:', next.name);
        setSelectedFolder(next.filePath);
        selectedFolderRef.current = next.filePath;
        void loadLocalFileSource({ fileName: next.name, filePath: next.filePath, file: null });
        return;
      }
    }

    console.log('[QUEUE] No next entry available to play');
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry, folderFiles, selectedFolder, currentFolderId, videoTitle, loadLocalFileSource]);

  useEffect(() => {
    playNextEntryRef.current = playNextEntry;
  }, [playNextEntry]);

  const playPrevEntry = useCallback(() => {
    console.log('[QUEUE] playPrevEntry triggered');

    // ── 1. Check Active M3U Playlist ──
    const plId = activePlaylistIdRef.current || activePlaylistId;
    if (plId) {
      const plList = playlistsRef.current.length ? playlistsRef.current : playlists;
      const pl = plList.find(p => p.id === plId);
      if (pl) {
        const visible = pl.entries.filter(e => !e.isHidden);
        const playingId = plPlayingEntryIdRef.current || plPlayingEntryId;
        let currentIdx = visible.findIndex(e => e.id === playingId);
        if (currentIdx < 0) {
          const curUrl = currentLocalFilePathRef.current || activeOnlineUrlRef.current || videoSrcRef.current;
          currentIdx = visible.findIndex(e => e.url === curUrl || e.name === videoTitle);
        }
        if (currentIdx > 0) {
          const prev = visible[currentIdx - 1];
          if (prev) {
            console.log('[QUEUE] Playing previous playlist entry:', prev.name);
            playPlaylistEntry(prev);
            return;
          }
        }
      }
    }

    // ── 2. Check Multi-File Dropped/Picked Queue ──
    if (multiFileQueueRef.current.length > 1) {
      const q = multiFileQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = multiFileQueueIndexRef.current;
      if (curIdx < 0) {
        curIdx = q.findIndex(item => (item.filePath && item.filePath === curPath) || item.name === videoTitle);
      }
      if (curIdx > 0) {
        const prevIdx = curIdx - 1;
        const prev = q[prevIdx];
        multiFileQueueIndexRef.current = prevIdx;
        setSelectedFolder(prev.filePath || prev.name);
        selectedFolderRef.current = prev.filePath || prev.name;
        console.log('[QUEUE] Playing previous multi-file queue entry:', prev.name);
        void loadLocalFileSource({
          fileName: prev.name,
          filePath: prev.filePath,
          file: prev.file || null,
        });
        return;
      }
    }

    // ── 3. Check Online Album / Folder Files (`folderFiles`) ──
    const ff = folderFilesRef.current.length ? folderFilesRef.current : folderFiles;
    if (ff.length > 1) {
      const curSelected = selectedFolderRef.current || selectedFolder;
      const curLocal = currentLocalFilePathRef.current;
      const curOnline = activeOnlineUrlRef.current;
      let curIdx = ff.findIndex(f => f.id === curSelected || (f.filePath && f.filePath === curLocal) || (f.url && f.url === curOnline) || f.name === videoTitle);
      if (curIdx > 0) {
        const prev = ff[curIdx - 1];
        console.log('[QUEUE] Playing previous album/folder entry:', prev.name);
        setSelectedFolder(prev.id);
        selectedFolderRef.current = prev.id;
        if (prev.url) {
          playAlbumFile(prev.url, prev.name);
        } else if (currentFolderId) {
          playFolderFile(currentFolderId, prev.name);
        } else if ((prev as any).filePath) {
          void loadLocalFileSource({ fileName: prev.name, filePath: (prev as any).filePath, file: null });
        } else {
          void playAlbumFileWithCdn(prev.id, prev.name);
        }
        return;
      }
    }

    // ── 4. Check Local Folder Sibling Queue ──
    if (localFolderQueueRef.current.length > 1) {
      const lq = localFolderQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = lq.findIndex(f => f.filePath === curPath || f.name === videoTitle);
      if (curIdx > 0) {
        const prev = lq[curIdx - 1];
        console.log('[QUEUE] Playing previous local folder sibling entry:', prev.name);
        setSelectedFolder(prev.filePath);
        selectedFolderRef.current = prev.filePath;
        void loadLocalFileSource({ fileName: prev.name, filePath: prev.filePath, file: null });
        return;
      }
    }

    console.log('[QUEUE] No previous entry available to play');
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry, folderFiles, selectedFolder, currentFolderId, videoTitle, loadLocalFileSource]);

  useEffect(() => {
    playPrevEntryRef.current = playPrevEntry;
  }, [playPrevEntry]);

  // Lazy loading: IntersectionObserver for sentinel
  useEffect(() => {
    let observer: IntersectionObserver | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attach = () => {
      const sentinel = plSentinelRef.current;
      if (!sentinel) {
        // Sentinel may not be in DOM yet (AnimatePresence), retry shortly
        retryTimer = setTimeout(attach, 150);
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setPlVisibleCount(prev => prev + 50);
          }
        },
        { root: plScrollRef.current, threshold: 0.1 }
      );
      observer.observe(sentinel);
    };

    attach();

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      if (observer) observer.disconnect();
    };
  }, [activePlaylistId, plSearchQuery, plGroupFilter, plSortMode, plShowFavoritesOnly, plVisibleCount]);

  // Reset visible count when filters change
  useEffect(() => {
    setPlVisibleCount(50);
  }, [plSearchQuery, plGroupFilter, plSortMode, plShowFavoritesOnly, activePlaylistId]);


  useEffect(() => {
    if (!isLoaderOpen) {
      window.focus();
      return;
    }
    const focusTimer = setTimeout(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    }, 20);
    return () => clearTimeout(focusTimer);
  }, [isLoaderOpen]);

  useEffect(() => {
    if (streamLoadGuardTimeoutRef.current) {
      clearTimeout(streamLoadGuardTimeoutRef.current);
      streamLoadGuardTimeoutRef.current = null;
    }

    const video = videoRef.current;
    if (!video) return;
    if (!/^https?:\/\//i.test(videoSrc)) return;
    const hasRetries = streamRetryUrlsRef.current.length > 0;
    const isPlaylistEntry = Boolean(plPlayingEntryIdRef.current && activePlaylistIdRef.current);
    if (!hasRetries && !isPlaylistEntry) return;

    const isManifestStream = isHlsLikeUrl(videoSrc) || isDashLikeUrl(videoSrc);
    const guardDelayMs = hasRetries
      ? (isManifestStream ? 22000 : 8000)
      : (isManifestStream ? 16000 : 12000);

    streamLoadGuardTimeoutRef.current = setTimeout(() => {
      const hasBufferedData = video.buffered && video.buffered.length > 0;
      const shakaLoadedTracks = !!(shakaRef.current && (shakaRef.current.getVariantTracks?.()?.length || 0) > 0);
      const stalledAtStart =
        (video.currentTime || 0) < 0.05 &&
        video.readyState < 2 &&
        !hasBufferedData &&
        !(shakaLoadedTracks && video.readyState >= 1);
      if (stalledAtStart) {
        if (hasRetries) {
          retryNextStream("backup");
        } else if (plPlayingEntryIdRef.current && activePlaylistIdRef.current) {
          triggerDeadStreamCheck(0);
        }
      }
    }, guardDelayMs);

    return () => {
      if (streamLoadGuardTimeoutRef.current) {
        clearTimeout(streamLoadGuardTimeoutRef.current);
        streamLoadGuardTimeoutRef.current = null;
      }
    };
  }, [videoSrc, retryNextStream, triggerDeadStreamCheck]);

  const PART_TITLE_PATTERN = /\b(part|act|disc|disk|season|volume|vol\.?)\s*[\divxlcIVXLC]+\b/i;

  const parts = useMemo<ChapterPart[]>(() => {
    if (chapters.length < 2) return [];
    const boundaries = chapters.filter((ch) => PART_TITLE_PATTERN.test(ch.title));
    if (boundaries.length < 2) return [];
    return boundaries.map((ch, i) => ({
      id: `part-${i}`,
      startTime: ch.startTime,
      title: ch.title,
    }));
  }, [chapters]);

  const showStatus = (icon: string, text: string = "") => {
    if (statusHideTimeoutRef.current) {
      clearTimeout(statusHideTimeoutRef.current);
      statusHideTimeoutRef.current = null;
    }
    setStatusOverlay({ active: true, icon, text });
    statusHideTimeoutRef.current = setTimeout(() => {
      setStatusOverlay((prev) => ({ ...prev, active: false }));
      statusHideTimeoutRef.current = null;
    }, 500);
  };

  const closeSettingsPanel = useCallback((afterClose?: () => void) => {
    if (settingsCloseTimeoutRef.current) {
      clearTimeout(settingsCloseTimeoutRef.current);
      settingsCloseTimeoutRef.current = null;
    }

    if (!isSettingsOpen) {
      afterClose?.();
      return;
    }

    setIsSettingsOpen(false);
    setActiveSubmenu(null);

    settingsCloseTimeoutRef.current = setTimeout(() => {
      settingsCloseTimeoutRef.current = null;
      afterClose?.();
    }, 320);
  }, [isSettingsOpen]);

  const openLocalFileDialog = useCallback(async () => {
    closeSettingsPanel();
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      try {
        const picked = await electron.ipcRenderer.invoke("open-local-media-file");
        if (!picked || !picked.path) {
          return; // User cancelled
        }

        setIsLoaderOpen(false);
        if (picked?.path) {
          const pickedPath = String(picked.path);
          const pickedName = String(picked.name || pickedPath.split(/[\\/]/).pop() || "Local Video");
          const pickedExt = pickedName.toLowerCase().slice(pickedName.lastIndexOf('.'));

          // ── Route M3U/M3U8 IPTV playlists to Playlist Manager ──
          if (pickedExt === '.m3u' || pickedExt === '.m3u8') {
            try {
              const text = await electron.ipcRenderer.invoke('read-file-text', pickedPath);
              if (
                text &&
                text.trimStart().startsWith('#EXTM3U') &&
                !text.includes('#EXT-X-TARGETDURATION') &&
                !text.includes('#EXT-X-STREAM-INF')
              ) {
                const name = pickedName.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
                const { entries, groups } = parseM3U(text, name);
                const pl: Playlist = {
                  id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  name,
                  source: 'local',
                  sourceUrl: pickedPath,
                  entries,
                  groups,
                  lastUpdated: Date.now(),
                  autoRefresh: false,
                };
                persistPlaylists([...playlists, pl]);
                setActivePlaylistId(pl.id);
                setLoaderTab('playlist');
                setLoaderOnlyPlaylist(false);
                setIsLoaderOpen(true);
                return;
              }
            } catch (err) {
              console.error('[PLAYLIST] Browse M3U parse failed:', err);
            }
          }

          // ── Multi-file selection support ──
          if (picked.allFiles && picked.allFiles.length > 1) {
            const queueItems = picked.allFiles.map((f: any) => ({
              name: f.name,
              filePath: f.path,
              file: null,
            }));
            multiFileQueueRef.current = queueItems;
            multiFileQueueIndexRef.current = 0;
            const items = picked.allFiles.map((f: any) => ({
              id: f.path,
              name: f.name,
              filePath: f.path,
            }));
            setFolderFiles(items);
            folderFilesRef.current = items;
            setSelectedFolder(pickedPath);
            selectedFolderRef.current = pickedPath;
            setFolderName(`Queue (${picked.allFiles.length} items)`);
          }

          // ── Default: load as local media file ──
          await loadLocalFileSource({
            fileName: pickedName,
            filePath: pickedPath,
            file: null,
          });
          return;
        }
      } catch (err) {
        console.error('[OPEN-FILE] Error opening media file dialog:', err);
      }
    }

    // Fallback for non-electron environments
    setIsLoaderOpen(false);
    fileInputRef.current?.click();
  }, [closeSettingsPanel, playlists, persistPlaylists, loadLocalFileSource]);

  const handlePlayPause = useCallback(() => {
    const video = videoRef.current;
    if (!video || !videoSrc) return;

    if (video.paused || video.ended) {
      pauseTimeRef.current = null;
      stallRecoveryAttemptRef.current = 0;

      // Show spinner immediately — don't wait 2-4 s for the 'waiting' event.
      if (/^https?:\/\//i.test(video.currentSrc || videoSrc || '')) {
        setIsOnlineLoading(true);
        setOnlineLoadingText('');
      }

      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            setIsPlaying(true);
            if (audioRef.current && audioSrc) {
              if (Math.abs(audioRef.current.currentTime - video.currentTime) > 0.3) {
                audioRef.current.currentTime = video.currentTime;
              }
              const targetRate = bufferStallPlaybackRateRef.current ?? (video.playbackRate > 0 ? video.playbackRate : (playbackSpeed || 1));
              audioRef.current.playbackRate = targetRate;
              console.log(`[AUDIO] handlePlayPause: triggering audio play (readyState=${audioRef.current.readyState}, audioTime=${audioRef.current.currentTime.toFixed(2)}, videoTime=${video.currentTime.toFixed(2)})`);
              audioRef.current.play().catch((err) => {
                console.warn('[AUDIO] handlePlayPause play() error:', err);
              });
            }
            showStatus("pause");
          })
          .catch(() => {
            setIsPlaying(false);
          });
      } else {
        setIsPlaying(true);
        if (audioRef.current && audioSrc) {
          audioRef.current.currentTime = video.currentTime;
          const targetRate = bufferStallPlaybackRateRef.current ?? (video.playbackRate > 0 ? video.playbackRate : (playbackSpeed || 1));
          audioRef.current.playbackRate = targetRate;
          audioRef.current.play().catch(() => { });
        }
        showStatus("pause");
      }
      return;
    }

    video.pause();
    pauseTimeRef.current = Date.now();
    if (bufferStallPlaybackRateRef.current !== null) {
      video.playbackRate = bufferStallPlaybackRateRef.current;
      bufferStallPlaybackRateRef.current = null;
    }
    if (audioRef.current) audioRef.current.pause();
    setIsPlaying(false);
    showStatus("play");
  }, [audioSrc, videoSrc, playbackSpeed]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !videoSrc) return;

    if (video.paused) {
      pauseTimeRef.current = null;
      stallRecoveryAttemptRef.current = 0;

      // Show spinner immediately — don't wait 2-4 s for the 'waiting' event.
      if (/^https?:\/\//i.test(video.currentSrc || videoSrc || '')) {
        setIsOnlineLoading(true);
        setOnlineLoadingText('');
      }

      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            setIsPlaying(true);
            showStatus("pause");
            if (audioRef.current) {
              audioRef.current.currentTime = video.currentTime;
              const targetRate = bufferStallPlaybackRateRef.current ?? (video.playbackRate > 0 ? video.playbackRate : (playbackSpeed || 1));
              audioRef.current.playbackRate = targetRate;
              audioRef.current.play().catch(() => { });
            }
          })
          .catch(() => {
            setIsPlaying(false);
          });
      } else {
        setIsPlaying(true);
        showStatus("pause");
      }
      return;
    }

    video.pause();
    pauseTimeRef.current = Date.now();
    if (bufferStallPlaybackRateRef.current !== null) {
      video.playbackRate = bufferStallPlaybackRateRef.current;
      bufferStallPlaybackRateRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
    }
    setIsPlaying(false);
    showStatus("play");
  }, [videoSrc, playbackSpeed]);

  const triggerRipple = (side: "left" | "right") => {
    if (side === "left") {
      setRippleLeft(false);
      setTimeout(() => setRippleLeft(true), 10);
    } else {
      setRippleRight(false);
      setTimeout(() => setRippleRight(true), 10);
    }
  };

  const stripTrackBadgePrefix = (rawTitle?: string | null, badge?: string | null): string => {
    const text = String(rawTitle || "").trim();
    if (badge) {
      const prefix = `[${badge}]`;
      if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
    }
    return text.replace(/^\[[A-Z0-9_-]+\]\s*/i, "").trim() || text;
  };

  const handleAudioTrackChange = async (index: number, label: string, isAutoSelect = false) => {
    const electron = getElectronApi();
    const matchedTrack = availableAudioTracks.find((track) => track.index === index);
    if (!isAutoSelect) {
      userManualAudioSelectionRef.current = true;
    }

    if (isYoutubeStream && electron && matchedTrack?.id) {
      // Already playing this track — nothing to do.
      if (String(matchedTrack.id) === selectedAudioTrackId) return;

      preserveQualityOptionsRef.current = true;
      preserveAudioTracksRef.current = true;
      setAudioTrack(stripTrackBadgePrefix(matchedTrack.title || matchedTrack.label || label, matchedTrack.badge));
      setSelectedAudioTrackId(String(matchedTrack.id));

      const video = videoRef.current;
      freezeFrame();
      const wasPlaying = !!video && !video.paused && !video.ended;
      resumeAfterQualitySwitchRef.current = wasPlaying;
      autoPlayPendingRef.current = wasPlaying;
      if (video) {
        video.pause();
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
      setOnlineLoadingText("");
      setIsOnlineLoading(true);
      youtubeAutoUpgradeDoneRef.current = true;
      if (youtubeAutoUpgradeTimerRef.current) {
        clearTimeout(youtubeAutoUpgradeTimerRef.current);
        youtubeAutoUpgradeTimerRef.current = null;
      }

      electron.ipcRenderer.send("set-youtube-audio-track", {
        audioTrackId: matchedTrack.id,
        qualityId: selectedYoutubeQualityIdRef.current,
        currentTime: video?.currentTime || 0
      });
      return;
    }

    // ── DASH/HLS audio track switching via Shaka ──
    if (matchedTrack && (matchedTrack as any).isDashAudioTrack && shakaRef.current) {
      if (String(matchedTrack.id) === selectedAudioTrackId) return;
      setAudioTrack(matchedTrack.title || label);
      setSelectedAudioTrackId(String(matchedTrack.id));
      try {
        const lang = (matchedTrack as any).language || 'und';
        const role = ((matchedTrack as any).audioRoles || [])[0] || '';
        const channelsCount = (matchedTrack as any).channelsCount || 0;
        // Use role-aware selection for proper switching when multiple tracks
        // share the same language (e.g. stereo vs 5.1, or commentary tracks)
        if (role) {
          (shakaRef.current as any).selectAudioLanguage(lang, role);
        } else {
          (shakaRef.current as any).selectAudioLanguage(lang);
        }
        // If there are tracks with matching language but different channel counts,
        // further narrow by selecting a specific variant with the right channelsCount
        if (channelsCount > 0) {
          try {
            const allVariants = (shakaRef.current as any).getVariantTracks();
            const targetVariant = allVariants.find((vt: any) =>
              (vt.language || 'und') === lang &&
              (vt.channelsCount || 0) === channelsCount &&
              vt.active !== true
            );
            if (targetVariant) {
              (shakaRef.current as any).selectVariantTrack(targetVariant, /* clearBuffer */ true);
            }
          } catch { /* fallback to language-only selection above */ }
        }
        console.log('[SHAKA-AUDIO] Switched to audio language:', lang, 'role:', role, 'channels:', channelsCount, 'track:', matchedTrack.title);
      } catch (e) {
        console.warn('[SHAKA-AUDIO] Failed to switch audio track:', e);
      }
      return;
    }

    if (isDemuxedLocalFile) {
      const video = videoRef.current;
      const currentPos = video?.currentTime || 0;
      const wasPlaying = isPlaying || (!!video && !video.paused && !video.ended) || audioSwitchStateRef.current.resumeAfter;

      try {
        setAudioTrack(matchedTrack?.title || label);
        setSelectedAudioTrackId(String(index));

        const switchSeq = ++audioSwitchSeqRef.current;
        audioSwitchStateRef.current = beginAudioSwitch(switchSeq, currentPos, wasPlaying);
        isAudioSwitchingRef.current = true;
        resumeAfterAudioSwitchRef.current = wasPlaying;
        targetAudioSwitchTimeRef.current = currentPos;

        freezeFrame();
        setIsOnlineLoading(true);
        setOnlineLoadingText("Switching audio track...");

        if (video && !video.paused) {
          video.pause();
        }
        if (audioRef.current && !audioRef.current.paused) {
          audioRef.current.pause();
        }

        if (audioSwitchWatchdogRef.current) {
          clearTimeout(audioSwitchWatchdogRef.current);
        }
        audioSwitchWatchdogRef.current = setTimeout(() => {
          audioSwitchWatchdogRef.current = null;
          if (audioSwitchStateRef.current.active && audioSwitchSeqRef.current === switchSeq) {
            console.warn("[DEMUX AUDIO] Switch watchdog expired — unfreezing");
            const shouldResume = audioSwitchStateRef.current.resumeAfter;
            audioSwitchStateRef.current = finishAudioSwitch(switchSeq);
            isAudioSwitchingRef.current = false;
            resumeAfterAudioSwitchRef.current = false;
            targetAudioSwitchTimeRef.current = 0;
            unfreezeFrame(false);
            setIsOnlineLoading(false);
            setOnlineLoadingText("");
            if (shouldResume && videoRef.current) {
              setIsPlaying(true);
              if (audioRef.current && audioSrcRef.current) {
                audioRef.current.play().catch(() => { });
              }
              videoRef.current.play().catch(() => { });
            }
          }
        }, 8000);

        if (electron?.ipcRenderer) {
          electron.ipcRenderer.send("set-audio-track", {
            index,
            currentTime: currentPos,
            duration: video?.duration || 0,
            filePath: currentLocalFilePath,
          });
        }
      } catch (error) {
        console.error("[DEMUX AUDIO] switch:error", error);
        if (audioSwitchWatchdogRef.current) {
          clearTimeout(audioSwitchWatchdogRef.current);
          audioSwitchWatchdogRef.current = null;
        }
        audioSwitchStateRef.current = finishAudioSwitch(audioSwitchSeqRef.current);
        isAudioSwitchingRef.current = false;
        resumeAfterAudioSwitchRef.current = false;
        setIsOnlineLoading(false);
        setOnlineLoadingText("");
        unfreezeFrame(true);
      }
      return;
    }

    // ── Remote Remux: switch audio track by rebuilding proxy-remux URL ──
    if (isRemoteRemuxRef.current && matchedTrack && (matchedTrack as any).isRemuxTrack) {
      const video = videoRef.current;
      const currentDisplayTime = (video?.currentTime || 0) + remoteRemuxSeekOffsetRef.current;
      const wasPlaying = isPlaying || (!!video && !video.paused && !video.ended);
      const newAindex = (matchedTrack as any).index ?? 0;

      remoteRemuxAindexRef.current = newAindex;
      remoteRemuxSeekOffsetRef.current = currentDisplayTime;

      setAudioTrack(matchedTrack.title || label);
      setSelectedAudioTrackId(String(matchedTrack.id));

      setCurrentTime(currentDisplayTime);
      setIsOnlineLoading(true);
      setOnlineLoadingText("");
      freezeFrame();

      autoPlayPendingRef.current = wasPlaying;
      const newSrc = buildRemuxUrl({
        url: remoteRemuxRawUrlRef.current,
        vindex: remoteRemuxVindexRef.current,
        aindex: newAindex,
        ss: currentDisplayTime,
        headers: remoteRemuxHeadersRef.current
      });
      setVideoSrc(newSrc);
      setIsPlaying(wasPlaying);
      return;
    }

    const animeTrack = matchedTrack?.id ? animeAudioTrackMapRef.current[String(matchedTrack.id)] : null;
    if (animeTrack) {
      const currentQualityLabel = quality;
      const nextQualityOptions = Array.isArray(animeTrack.qualities) && animeTrack.qualities.length > 0
        ? animeTrack.qualities
        : [{ label: 'Auto', value: animeTrack.url || videoSrc, audioTrackId: animeTrack.id }];
      const preferredMatch = nextQualityOptions.find((entry) => entry.label === currentQualityLabel) ||
        nextQualityOptions.find((entry) => entry.value === animeTrack.selectedQuality) ||
        nextQualityOptions[0];
      const currentPos = videoRef.current?.currentTime || 0;
      const wasPlaying = !!videoRef.current && !videoRef.current.paused && !videoRef.current.ended;

      animeAudioTrackMapRef.current[String(animeTrack.id)] = {
        ...animeTrack,
        selectedQuality: preferredMatch?.value || animeTrack.url || null
      };

      setAudioTrack(animeTrack.title || animeTrack.label || label);
      setSelectedAudioTrackId(String(animeTrack.id));
      setQualityOptions(nextQualityOptions);
      selectedQualityValueRef.current = preferredMatch?.value || nextQualityOptions[0]?.value || 'Default';
      setQuality(preferredMatch?.label || nextQualityOptions[0]?.label || 'Default');
      pendingRetrySeekTimeRef.current = currentPos;
      autoPlayPendingRef.current = wasPlaying;
      setVideoSrc(preferredMatch?.value || animeTrack.url || videoSrc);
      setAudioSrc(null);
      return;
    }

    setAudioTrack(matchedTrack?.title || label);
    setSelectedAudioTrackId(String(index));
    if (electron) {
      const video = videoRef.current;
      const wasPlaying = !!video && !video.paused && !video.ended;
      const currentTime = video?.currentTime || 0;

      setIsOnlineLoading(true);
      setOnlineLoadingText("");
      if (video) video.pause();
      autoPlayPendingRef.current = wasPlaying;

      electron.ipcRenderer.send("set-audio-track", { index, currentTime });
    } else {
      const vid = videoRef.current as any;
      if (vid && vid.audioTracks) {
        for (let i = 0; i < vid.audioTracks.length; i++) {
          vid.audioTracks[i].enabled = i === index;
        }
      }
    }
  };

  const handleQualityChange = (value: string, label: string) => {
    selectedQualityValueRef.current = value;
    const selectedOption = qualityOptions.find(opt => opt.value === value);

    const isNativeDashLevel = !!(selectedOption as any)?.isNativeDashLevel && !!shakaRef.current;

    if (isYoutubeStream && value !== selectedYoutubeQualityIdRef.current) {
      if (isNativeDashLevel) {
        if (shakaRef.current) {
          if (value === '-1') {
            // Auto ABR
            shakaRef.current.configure({ abr: { enabled: true } });
          } else {
            // Manual quality selection
            shakaRef.current.configure({ abr: { enabled: false } });
            const tracks = shakaRef.current.getVariantTracks();
            const targetTrack = tracks.find((t: any) => String(t.id) === String(value));
            if (targetTrack) {
              shakaRef.current.selectVariantTrack(targetTrack, /* clearBuffer */ false);
            }
          }
          setQuality(label);
        }
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      freezeFrame();
      const wasPlaying = !video.paused && !video.ended;
      resumeAfterQualitySwitchRef.current = wasPlaying;
      autoPlayPendingRef.current = wasPlaying;

      // Synchronously pause playback so both audio and video stop at the exact frozen frame
      video.pause();
      if (audioRef.current) {
        audioRef.current.pause();
      }

      youtubeAutoUpgradeDoneRef.current = true;
      preferredYoutubeQualityIdRef.current = value;
      if (youtubeAutoUpgradeTimerRef.current) {
        clearTimeout(youtubeAutoUpgradeTimerRef.current);
        youtubeAutoUpgradeTimerRef.current = null;
      }

      setOnlineLoadingText("");
      setIsOnlineLoading(true);

      preserveQualityOptionsRef.current = true;
      preserveAudioTracksRef.current = availableAudioTracks.length > 0;
      setQuality(label);
      const electron = getElectronApi();
      if (electron) {
        electron.ipcRenderer.send("set-youtube-quality", {
          qualityId: value,
          audioTrackId: selectedAudioTrackIdRef.current,
          currentTime: video.currentTime || 0,
        });
      }
      return;
    }

    if (!isYoutubeStream && qualityOptions.length > 1) {
      const video = videoRef.current;
      if (!video) return;

      const currentPos = video.currentTime;

      const selectedOption = qualityOptions.find(opt => opt.value === value);
      if (!selectedOption) return;

      const isNativeDashLevel = !!(selectedOption as any).isNativeDashLevel && !!shakaRef.current;

      if (isNativeDashLevel) {
        if (shakaRef.current) {
          currentQualityLabelRef.current = cleanQualityLabel(label);
          if (value === '-1') {
            console.log('[SHAKA-QUALITY] Setting ABR to auto');
            shakaRef.current.configure({ abr: { enabled: true } });
            selectedQualityValueRef.current = '-1';
          } else {
            console.log('[SHAKA-QUALITY] Setting manual quality, track id:', value);
            shakaRef.current.configure({ abr: { enabled: false } });
            const tracks = shakaRef.current.getVariantTracks();
            const wantedHeight = Number((selectedOption as any).height || 0);
            let targetTrack = tracks.find((t: any) => String(t.id) === String(value));
            if (!targetTrack && wantedHeight > 0) {
              const heightMatches = tracks.filter((t: any) => Number(t.height || 0) === wantedHeight);
              targetTrack =
                heightMatches.find((t: any) => !/av0?1/i.test(String(t.videoCodec || t.codecs || ''))) ||
                heightMatches[0];
            }
            if (targetTrack) {
              shakaRef.current.selectVariantTrack(targetTrack, /* clearBuffer */ true);
              selectedQualityValueRef.current = String(targetTrack.id);
            }
          }
          setQuality(label);
        }
        return;
      }

      // If qualityOptions still had orphaned Shaka track IDs after fallback/teardown,
      // resolve against preserved HTTP options and never treat a numeric ID as a URL.
      let effectiveOption: any = selectedOption;
      if ((selectedOption as any).isNativeDashLevel && !shakaRef.current) {
        const cleanedTarget = cleanQualityLabel(label);
        const restoredHttp = baseHttpQualityOptionsRef.current;
        if (restoredHttp.length > 0) {
          setQualityOptions(restoredHttp);
          qualityOptionsRef.current = restoredHttp;
        }
        const matchedHttp =
          restoredHttp.find((o: any) => cleanQualityLabel(o.label) === cleanedTarget) ||
          restoredHttp.find((o: any) => o.label === label);
        if (!matchedHttp) {
          console.warn('[QUALITY] Cannot switch orphaned native level without active Shaka:', value, label);
          return;
        }
        effectiveOption = matchedHttp;
        selectedQualityValueRef.current = matchedHttp.value;
      }

      const originalSelectedValue = String(effectiveOption.originalValue || '');
      const nextValue = String(effectiveOption.value || '');
      if (!originalSelectedValue && (nextValue === '-1' || /^\d+$/.test(nextValue))) {
        console.warn('[QUALITY] Ignoring invalid non-URL quality value:', nextValue);
        return;
      }
      const qualitySourceValue = originalSelectedValue || nextValue;

      const currentAnimeAudioTrack = animeAudioTrackMapRef.current[selectedAudioTrackId];
      if (currentAnimeAudioTrack) {
        animeAudioTrackMapRef.current[selectedAudioTrackId] = {
          ...currentAnimeAudioTrack,
          selectedQuality: effectiveOption.value
        };
      }

      if (nextValue === videoSrc && (effectiveOption.audioUrl || null) === audioSrc) {
        setQuality(label);
        return;
      }

      freezeFrame();
      autoPlayPendingRef.current = true;
      setIsPlaying(true);
      pendingRetrySeekTimeRef.current = currentPos;
      currentQualityLabelRef.current = cleanQualityLabel(label);
      setQuality(label);
      setOnlineLoadingText("");
      setIsOnlineLoading(true);

      const electron = getElectronApi();
      const shouldReResolveProtectedQuality = !!electron && !!originalSelectedValue;

      if (shouldReResolveProtectedQuality) {
        // Only clear preserve flag & reset player immediately when doing a full IPC re-resolve,
        // since videoSrc won't synchronously trigger the playback effect teardown yet.
        destroyActivePlayer();
        preserveQualityOptionsRef.current = false;
        preserveAudioTracksRef.current = false;
        electron!.ipcRenderer.send('fetch-online-video', qualitySourceValue);
        return;
      }

      // Restrict retries on manual quality switch strictly to alternate codecs for THIS resolution,
      // so switching to 1080p can never silently downgrade to 720p or broken /download HTML routes.
      const cleanedTargetLabel = cleanQualityLabel(label);
      const sameResVariants = qualityVariantsByLabelRef.current[cleanedTargetLabel] || [];
      const filteredVariants = sameResVariants.filter((u) => !!u && u !== nextValue);
      streamRetryUrlsRef.current = filteredVariants;
      streamRetryTotalRef.current = filteredVariants.length;
      streamRetryAttemptRef.current = 0;
      isRetryingStreamRef.current = false;

      // useEffect([videoSrc]) performs serialized Shaka MSE teardown + re-attach cleanly without race.
      setVideoSrc(nextValue);
      setAudioSrc(effectiveOption.audioUrl || null);
      return;
    }

    setQuality(label);
  };

  const requestYoutubeQualityRefresh = useCallback(() => {
    const electron = getElectronApi();
    const video = videoRef.current;
    if (!electron || !video || !isYoutubeStreamRef.current || !audioSrc) return false;
    if (youtubeRecoveryInFlightRef.current || youtubeQualitySwitchPendingRef.current) return false;

    const qualityId = selectedYoutubeQualityIdRef.current;
    if (!qualityId || qualityId === "Default") return false;

    youtubeRecoveryInFlightRef.current = true;
    youtubeQualitySwitchPendingRef.current = true;
    setVideoTitle(`Refreshing ${currentQualityLabelRef.current || quality}...`);
    electron.ipcRenderer.send("set-youtube-quality", {
      qualityId,
      audioTrackId: selectedAudioTrackIdRef.current,
      currentTime: video.currentTime || 0,
    });
    return true;
  }, [audioSrc, quality]);

  const requestYoutubePreferredUpgrade = useCallback(() => {
    const electron = getElectronApi();
    const video = videoRef.current;
    const preferredQualityId = preferredYoutubeQualityIdRef.current;
    const currentQualityId = selectedYoutubeQualityIdRef.current;

    if (!electron || !video || !isYoutubeStreamRef.current) return false;
    if (!preferredQualityId || preferredQualityId === "Default") return false;
    if (!currentQualityId || currentQualityId === preferredQualityId) return false;
    if (youtubeQualitySwitchPendingRef.current || youtubeRecoveryInFlightRef.current) return false;

    youtubeAutoUpgradeDoneRef.current = true;
    youtubeQualitySwitchPendingRef.current = true;
    resumeAfterQualitySwitchRef.current = !video.paused && !video.ended;
    setVideoTitle(`Switching to ${currentQualityLabelRef.current || quality}...`);
    electron.ipcRenderer.send("set-youtube-quality", {
      qualityId: preferredQualityId,
      audioTrackId: selectedAudioTrackIdRef.current,
      currentTime: video.currentTime || 0,
    });
    return true;
  }, [quality]);

  const videoSrcRef = useRef(videoSrc);
  useEffect(() => {
    videoSrcRef.current = videoSrc;
    // Subtitle cues are loaded ONCE with absolute timestamps and persist across seeks.
    // No need to re-extract on videoSrc change.
  }, [videoSrc]);

  const audioSrcRef = useRef(audioSrc);
  audioSrcRef.current = audioSrc;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const playbackSpeedRef = useRef(playbackSpeed);
  playbackSpeedRef.current = playbackSpeed;

  const completeAudioSwitchIfReady = useCallback((audio: HTMLAudioElement | null) => {
    const state = audioSwitchStateRef.current;
    if (!state.active || state.phase !== 'loading-audio') return false;
    const video = videoRef.current;
    if (!audio || !video || !audioSrcRef.current) return false;

    const readiness = evaluateAudioSwitchReadiness(state, {
      readyState: audio.readyState,
      seeking: audio.seeking,
      currentTime: audio.currentTime,
    });

    if (readiness.decision === 'ignore' || readiness.decision === 'wait') {
      return false;
    }

    if (readiness.decision === 'seek-audio') {
      console.log(`[AUDIO-SYNC] Seeking switched audio to target ${readiness.targetTime.toFixed(2)}s (was ${audio.currentTime.toFixed(2)}s)`);
      try {
        audio.currentTime = readiness.targetTime;
      } catch { }
      return false;
    }

    if (audioSwitchWatchdogRef.current) {
      clearTimeout(audioSwitchWatchdogRef.current);
      audioSwitchWatchdogRef.current = null;
    }

    audioSwitchStateRef.current = finishAudioSwitch(audioSwitchSeqRef.current);
    isAudioSwitchingRef.current = false;
    resumeAfterAudioSwitchRef.current = false;
    targetAudioSwitchTimeRef.current = 0;
    isAudioBufferingSeekRef.current = false;

    const targetRate = bufferStallPlaybackRateRef.current !== null
      ? bufferStallPlaybackRateRef.current
      : (video.playbackRate > 0 ? video.playbackRate : (playbackSpeedRef.current || 1));

    audio.volume = volumeRef.current;
    audio.muted = isMutedRef.current;
    audio.playbackRate = targetRate;
    if (Math.abs(audio.currentTime - video.currentTime) > 0.35 && !audio.seeking) {
      try { audio.currentTime = video.currentTime; } catch { }
    }

    if (bufferStallPlaybackRateRef.current !== null) {
      video.playbackRate = bufferStallPlaybackRateRef.current;
      bufferStallPlaybackRateRef.current = null;
    } else if (video.playbackRate === 0) {
      video.playbackRate = playbackSpeedRef.current || 1;
    }

    console.log(`[AUDIO-SYNC] Switch ready at ${audio.currentTime.toFixed(2)}s (readyState=${audio.readyState}), resume=${readiness.resumeAfter}`);
    unfreezeFrame(false);
    setIsOnlineLoading(false);
    setOnlineLoadingText("");

    if (readiness.resumeAfter) {
      setIsPlaying(true);
      audio.play().catch(() => { });
      video.play().catch(() => { });
    }
    return true;
  }, [unfreezeFrame]);

  useEffect(() => { activeOnlineUrlRef.current = activeOnlineUrl; }, [activeOnlineUrl]);
  useEffect(() => { currentLocalFilePathRef.current = currentLocalFilePath; }, [currentLocalFilePath]);
  useEffect(() => { activePlaylistIdRef.current = activePlaylistId; }, [activePlaylistId]);
  useEffect(() => { plPlayingEntryIdRef.current = plPlayingEntryId; }, [plPlayingEntryId]);
  useEffect(() => { playlistsRef.current = playlists; }, [playlists]);
  useEffect(() => { folderFilesRef.current = folderFiles; }, [folderFiles]);
  useEffect(() => { selectedFolderRef.current = selectedFolder; }, [selectedFolder]);

  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty('--sub-font-size', `${subtitleFontSize}px`);
    root.setProperty('--sub-font-family', `"${subtitleFontFamily}", sans-serif`);
    root.setProperty('--sub-color', subtitleColor);
    root.setProperty('--sub-font-weight', String(subtitleFontWeight));
    root.setProperty('--sub-border-color', subtitleBorderColor);

    // Background fill
    if (subtitleBgFill === 'subtle') {
      root.setProperty('--sub-bg-color', 'rgba(0, 0, 0, 0.45)');
      root.setProperty('--sub-bg-padding', '4px 14px');
      root.setProperty('--sub-border-radius', '6px');
    } else if (subtitleBgFill === 'semi') {
      root.setProperty('--sub-bg-color', 'rgba(0, 0, 0, 0.75)');
      root.setProperty('--sub-bg-padding', '4px 14px');
      root.setProperty('--sub-border-radius', '6px');
    } else if (subtitleBgFill === 'solid') {
      root.setProperty('--sub-bg-color', 'rgba(0, 0, 0, 0.95)');
      root.setProperty('--sub-bg-padding', '4px 14px');
      root.setProperty('--sub-border-radius', '6px');
    } else {
      root.setProperty('--sub-bg-color', 'transparent');
      root.setProperty('--sub-bg-padding', '0px');
      root.setProperty('--sub-border-radius', '0px');
    }

    // Text border / stroke / shadow
    if (subtitleTextBorder === 'thin') {
      root.setProperty('--sub-text-stroke', `1.5px ${subtitleBorderColor}`);
      root.setProperty('--sub-text-shadow', '0 1px 3px rgba(0,0,0,0.7)');
    } else if (subtitleTextBorder === 'medium') {
      root.setProperty('--sub-text-stroke', `2.5px ${subtitleBorderColor}`);
      root.setProperty('--sub-text-shadow', '0 2px 5px rgba(0,0,0,0.8)');
    } else if (subtitleTextBorder === 'thick') {
      root.setProperty('--sub-text-stroke', `4px ${subtitleBorderColor}`);
      root.setProperty('--sub-text-shadow', '0 3px 8px rgba(0,0,0,0.9)');
    } else if (subtitleTextBorder === '3d') {
      root.setProperty('--sub-text-stroke', '0px transparent');
      root.setProperty('--sub-text-shadow', `2px 2px 0 ${subtitleBorderColor}, 3px 3px 0 ${subtitleBorderColor}, 4px 4px 6px rgba(0,0,0,0.9)`);
    } else if (subtitleTextBorder === 'none') {
      root.setProperty('--sub-text-stroke', '0px transparent');
      root.setProperty('--sub-text-shadow', 'none');
    } else {
      // Default: soft shadow
      root.setProperty('--sub-text-stroke', '0px transparent');
      root.setProperty('--sub-text-shadow', '0 0 4px rgba(0, 0, 0, 0.8), 0 2px 4px rgba(0, 0, 0, 0.8), 0 4px 10px rgba(0, 0, 0, 1)');
    }
  }, [subtitleFontSize, subtitleFontFamily, subtitleColor, subtitleFontWeight, subtitleBgFill, subtitleTextBorder, subtitleBorderColor]);

  useEffect(() => {
    const onPrefChanged = (e: Event) => {
      const { key, value } = (e as CustomEvent).detail || {};
      if (key === 'defaultSpeed') {
        const speed = Number(value) || 1;
        changeSpeed(speed);
      } else if (key === 'subtitleFontSize') {
        setSubtitleFontSize(Number(value) || 28);
      } else if (key === 'subtitleFontFamily') {
        setSubtitleFontFamily(String(value || 'Google Sans'));
      } else if (key === 'subtitleColor') {
        setSubtitleColor(String(value || '#ffffff'));
      } else if (key === 'subtitleFontWeight') {
        setSubtitleFontWeight(Number(value) || 400);
      } else if (key === 'subtitleBgFill') {
        setSubtitleBgFill(String(value || 'none'));
      } else if (key === 'subtitleTextBorder') {
        setSubtitleTextBorder(String(value || 'thick'));
      } else if (key === 'subtitleBorderColor') {
        setSubtitleBorderColor(String(value || '#000000'));
      } else if (key === 'subtitleSyncOffset') {
        // Stored in ms, subtitleDelay is in seconds
        const ms = Number(value) || 0;
        setSubtitleDelay(ms / 1000);
      } else if (key === 'preferredAudioLang') {
        // Apply new preferred language to currently available tracks
        const langCode = String(value || 'media');
        if (langCode === 'media') {
          // Switch to native default track or first track in media sequence
          const nativeDefault = availableAudioTracks.find(t => (t as any).isDefault || (t as any).disposition?.default === 1) || availableAudioTracks[0];
          if (nativeDefault && String(nativeDefault.id) !== selectedAudioTrackId) {
            handleAudioTrackChange(nativeDefault.index, nativeDefault.title || nativeDefault.label || '');
          }
          return;
        }
        const effectiveLang = resolvePreferredAudioLanguage(langCode);
        const prefDisplay = getLanguageDisplayName(effectiveLang);
        if (!prefDisplay) return;
        const match = availableAudioTracks.find(t => {
          if (t.language) {
            const tLangDisplay = getLanguageDisplayName(t.language);
            if (tLangDisplay && prefDisplay && tLangDisplay.toLowerCase() === prefDisplay.toLowerCase()) return true;
            const cleanTLang = t.language.toLowerCase().replace(/[^a-z0-9-]/g, '');
            if (cleanTLang === effectiveLang || (effectiveLang === 'en' && ['eng', 'en'].includes(cleanTLang))) return true;
          }
          const tDisplay = getLanguageDisplayName(null, t.label) || getLanguageDisplayName(null, t.title || '');
          return tDisplay && prefDisplay && tDisplay.toLowerCase() === prefDisplay.toLowerCase();
        });
        if (match && String(match.id) !== selectedAudioTrackId) {
          handleAudioTrackChange(match.index, match.label || match.title || '');
        } else if (!match) {
          // Fallback to native first/default track if language doesn't match
          const nativeDefault = availableAudioTracks.find(t => (t as any).isDefault || (t as any).disposition?.default === 1) || availableAudioTracks[0];
          if (nativeDefault && String(nativeDefault.id) !== selectedAudioTrackId) {
            handleAudioTrackChange(nativeDefault.index, nativeDefault.title || nativeDefault.label || '');
          }
        }
      } else if (key === 'tooltipDelay') {
        const delay = Number(value) || 400;
        document.documentElement.style.setProperty('--tooltip-delay', `${delay}ms`);
      } else if (key === 'bufferTarget') {
        const target = Number(value) || 60;
        shakaRef.current?.configure({
          streaming: { bufferingGoal: target }
        });
      } else if (key === 'bandwidthCap') {
        const mbps = Number(value) || 0;
        const capBits = mbps > 0 ? mbps * 1_000_000 : Infinity;
        shakaRef.current?.configure({
          abr: { restrictions: { maxBandwidth: capBits } }
        });
      } else if (key === 'audioOutputDevice') {
        const deviceId = String(value || 'default');
        audioOutputDeviceIdRef.current = deviceId;
        updateMediaAudioSink(deviceId);
      }
    };
    window.addEventListener('pref_changed', onPrefChanged);
    return () => window.removeEventListener('pref_changed', onPrefChanged);
  }, [availableAudioTracks, selectedAudioTrackId, updateMediaAudioSink]);

  // ── Auto-select preferred audio language whenever tracks become available ──
  useEffect(() => {
    if (availableAudioTracks.length === 0) return;
    if (userManualAudioSelectionRef.current) return;
    const langCode = localStorage.getItem('pref_preferredAudioLang') || 'media';
    if (langCode === 'media') {
      // Follow media track sequence: leave native default track untouched
      return;
    }
    const effectiveLang = resolvePreferredAudioLanguage(langCode);
    const prefDisplay = getLanguageDisplayName(effectiveLang);
    if (!prefDisplay) return;
    const match = availableAudioTracks.find(t => {
      if (t.language) {
        const tLangDisplay = getLanguageDisplayName(t.language);
        if (tLangDisplay && prefDisplay && tLangDisplay.toLowerCase() === prefDisplay.toLowerCase()) return true;
        const cleanTLang = t.language.toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (cleanTLang === effectiveLang || (effectiveLang === 'en' && ['eng', 'en'].includes(cleanTLang))) return true;
      }
      const tDisplay = getLanguageDisplayName(null, t.label) || getLanguageDisplayName(null, t.title || '');
      return tDisplay && prefDisplay && tDisplay.toLowerCase() === prefDisplay.toLowerCase();
    });
    if (match && String(match.id) !== selectedAudioTrackId) {
      console.log('[PREF-AUDIO] Auto-selecting preferred audio language:', prefDisplay, '→ track:', match.label || match.title);
      handleAudioTrackChange(match.index, match.label || match.title || '', true);
    }
    // If no match: leaves native first/default track as is!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availableAudioTracks]);

  useEffect(() => {
    const video = videoRef.current as any;
    if (!video) return;

    const clearYoutubeRecoveryTimeout = () => {
      if (youtubeRecoveryTimeoutRef.current) {
        clearTimeout(youtubeRecoveryTimeoutRef.current);
        youtubeRecoveryTimeoutRef.current = null;
      }
    };

    const clearYoutubeAutoUpgradeTimer = () => {
      if (youtubeAutoUpgradeTimerRef.current) {
        clearTimeout(youtubeAutoUpgradeTimerRef.current);
        youtubeAutoUpgradeTimerRef.current = null;
      }
    };

    const scheduleYoutubePreferredUpgrade = () => {
      if (!isYoutubeStreamRef.current) return;
      if (youtubeAutoUpgradeDoneRef.current) return;
      if (youtubeQualitySwitchPendingRef.current || youtubeRecoveryInFlightRef.current) return;
      if (!preferredYoutubeQualityIdRef.current || preferredYoutubeQualityIdRef.current === "Default") return;
      if (preferredYoutubeQualityIdRef.current === selectedYoutubeQualityIdRef.current) {
        youtubeAutoUpgradeDoneRef.current = true;
        return;
      }
      if (video.paused || video.ended) return;

      clearYoutubeAutoUpgradeTimer();
      youtubeAutoUpgradeTimerRef.current = setTimeout(() => {
        youtubeAutoUpgradeTimerRef.current = null;
        const currentPosition = Number(video.currentTime || 0);
        const healthyPlayback = !video.paused && !video.ended && video.readyState >= 3 && currentPosition >= 8;
        if (!healthyPlayback) return;
        requestYoutubePreferredUpgrade();
      }, 3500);
    };

    const scheduleYoutubeRecovery = () => {
      if (
        !isYoutubeStreamRef.current ||
        youtubeQualitySwitchPendingRef.current ||
        youtubeRecoveryInFlightRef.current ||
        !audioSrcRef.current
      ) {
        return;
      }

      const stalledAt = Number(video.currentTime || 0);
      if (stalledAt < 20) return;

      clearYoutubeRecoveryTimeout();
      youtubeRecoveryTimeoutRef.current = setTimeout(() => {
        const currentPosition = Number(video.currentTime || 0);
        const hasNotProgressed = Math.abs(currentPosition - stalledAt) < 0.2;
        const isActuallyStalled =
          !video.paused && !video.ended && video.readyState < 2 && hasNotProgressed;

        if (isActuallyStalled) {
          requestYoutubeQualityRefresh();
        }
      }, 5000);
    };

    // ── Resume-playback: throttled position saver ──
    let lastSavedPositionTime = 0;
    const SAVE_POSITION_INTERVAL = 3000; // save at most every 3 seconds
    const saveResumePosition = () => {
      const now = Date.now();
      if (now - lastSavedPositionTime < SAVE_POSITION_INTERVAL) return;
      lastSavedPositionTime = now;
      if (localStorage.getItem('pref_resumePlayback') === 'false') return;
      const mediaId = activeOnlineUrlRef.current || currentLocalFilePathRef.current || videoSrcRef.current;
      if (!mediaId || video.duration <= 0 || !isFinite(video.duration)) return;
      const offset = isRemoteRemuxRef.current ? remoteRemuxSeekOffsetRef.current : 0;
      const pos = video.currentTime + offset;
      // Don't save if near the start or end (within 5s)
      if (pos < 5 || pos > video.duration - 5) {
        try { localStorage.removeItem('resume_' + btoa(mediaId)); } catch { }
        return;
      }
      try {
        localStorage.setItem('resume_' + btoa(mediaId), JSON.stringify({ pos, dur: video.duration, ts: now }));
      } catch { }
    };

    const updateTime = () => {
      if (frozenTimeRef.current === null) {
        // For remote remux, add the seek offset so the displayed time is correct
        const offset = isRemoteRemuxRef.current ? remoteRemuxSeekOffsetRef.current : 0;
        setCurrentTime(video.currentTime + offset);
      }
      syncSeparateAudio();
      clearYoutubeRecoveryTimeout();
      youtubeRecoveryInFlightRef.current = false;
      scheduleYoutubePreferredUpgrade();
      saveResumePosition();

      // ── End-of-stream detection watchdog ──
      if (
        video.duration > 0 &&
        isFinite(video.duration) &&
        video.currentTime >= video.duration - 0.25 &&
        !video.paused &&
        !hasEndedTriggeredRef.current
      ) {
        hasEndedTriggeredRef.current = true;
        onEnded();
        return;
      }
      if (video.textTracks) {
        let textFound = false;
        if (nativeTextTrackFallbackRef.current) {
          for (let i = 0; i < video.textTracks.length; i++) {
            const track = video.textTracks[i];

            if (track.mode === "hidden" || track.mode === "showing") {
              if (track.activeCues && track.activeCues.length > 0) {
                const text = Array.from(track.activeCues).map((c: any) => c.text).join("\n");
                setEmbeddedSubtitleText(text);
                textFound = true;
                break;
              }
            }
          }
        }
        if (!textFound && embeddedSubtitleText !== "") setEmbeddedSubtitleText("");
      }
    };

    const updateSubtitleClock = () => {
      if (frozenTimeRef.current === null) {
        setCurrentTime((prev) => {
          const offset = isRemoteRemuxRef.current ? remoteRemuxSeekOffsetRef.current : 0;
          const next = video.currentTime + offset;
          return Math.abs(prev - next) > 0.01 ? next : prev;
        });
      }

      if (video.textTracks) {
        let textFound = false;
        if (nativeTextTrackFallbackRef.current) {
          for (let i = 0; i < video.textTracks.length; i++) {
            const track = video.textTracks[i];

            if (track.mode === "hidden" || track.mode === "showing") {
              if (track.activeCues && track.activeCues.length > 0) {
                const text = Array.from(track.activeCues).map((c: any) => c.text).join("\n");
                setEmbeddedSubtitleText((prev) => (prev === text ? prev : text));
                textFound = true;
                break;
              }
            }
          }
        }
        if (!textFound) {
          setEmbeddedSubtitleText((prev) => (prev === "" ? prev : ""));
        }
      }
    };

    const stopSubtitleClock = () => {
      if (subtitleTimeRafRef.current != null) {
        cancelAnimationFrame(subtitleTimeRafRef.current);
        subtitleTimeRafRef.current = null;
      }
    };

    const startSubtitleClock = () => {
      stopSubtitleClock();
      const tick = () => {
        updateSubtitleClock();
        if (!video.paused && !video.ended) {
          subtitleTimeRafRef.current = requestAnimationFrame(tick);
        } else {
          subtitleTimeRafRef.current = null;
        }
      };
      subtitleTimeRafRef.current = requestAnimationFrame(tick);
    };

    const updateDuration = () => {
      // For remote remux, use the ffprobe-reported duration since piped streams lack Content-Length
      if (isRemoteRemuxRef.current && remoteRemuxDurationRef.current > 0) {
        setDuration(remoteRemuxDurationRef.current);
      } else {
        setDuration(video.duration);
      }
      if (video.duration === Infinity && !isRemoteRemuxRef.current) {
        setIsYoutubeLive(true);
      }
    };

    const updateQualityText = () => {
      if (isYoutubeStreamRef.current) return;
      if (shakaRef.current) return;

      // The qualityOptions array from the closure may be stale (length 1) even if DASH/HLS
      // has populated multiple bitrates in state. We must check the fresh prev state.
      setQualityOptions((prev) => {
        if (prev.some((o: any) => o?.isNativeDashLevel)) {
          if (baseHttpQualityOptionsRef.current.length > 0) {
            console.log('[QUALITY-DEBUG] updateQualityText: restoring', baseHttpQualityOptionsRef.current.length, 'HTTP qualities over orphaned native tracks');
            return baseHttpQualityOptionsRef.current;
          }
          // Fall through and replace orphaned native track IDs with the probed quality
        } else if (prev.length > 1) {
          console.log('[QUALITY-DEBUG] updateQualityText: preserving', prev.length, 'qualities');
          return prev;
        }
        console.log('[QUALITY-DEBUG] updateQualityText: overwriting (prev.length=' + prev.length + ') with single quality');

        const height = video.videoHeight;
        const width = video.videoWidth;
        let label = "Auto";
        if (width > 0 || height > 0) {
          if (width >= 3800 || height >= 2160) label = "2160p";
          else if (width >= 2500 || height >= 1440) label = "1440p";
          else if (width >= 1900 || height >= 1080) label = "1080p";
          else if (width >= 1200 || height >= 720) label = "720p";
          else label = `${height}p`;
        }

        // We only want to set Quality text if we are actually falling back
        setTimeout(() => setQuality((qPrev) => (qPrev === label ? qPrev : label)), 0);

        const currentFormat = format || "UND";
        if (prev.length === 1) {
          if (prev[0].label === label && prev[0].format === currentFormat) {
            return prev;
          }
          const existingValue = prev[0].value;
          const newValue = existingValue && existingValue !== "undefined" && existingValue !== "Default" && existingValue !== "Auto" && existingValue !== prev[0].label
            ? existingValue
            : (videoSrcRef.current || label);
          return [{ ...prev[0], label, value: newValue, format: currentFormat }];
        }
        return [{ label, value: videoSrcRef.current || label, format: currentFormat }];
      });
    };

    const updateTracks = () => {
      if (isDemuxedLocalFile) {
        return;
      }

      if (isYoutubeStreamRef.current) {
        return;
      }

      if (video.audioTracks) {
        const aTracks: { id: string; label: string; index: number; badge?: string | null; title?: string | null }[] = [];
        for (let i = 0; i < video.audioTracks.length; i++) {
          const track = video.audioTracks[i];
          const rawLabel = String(track.label || `Audio Track ${i + 1}`);
          const title = buildLocalTrackTitle(rawLabel, track.language, (track as any).disposition, 'audio');
          aTracks.push({
            index: i,
            id: track.id || String(i),
            label: title,
            badge: deriveLocalAudioBadge(track, rawLabel),
            title: title,
          });
          if (track.enabled) {
            setAudioTrack(aTracks[i].title || aTracks[i].label);
            setSelectedAudioTrackId(aTracks[i].id || String(i));
          }
        }
        if (aTracks.length > 0) setAvailableAudioTracks(disambiguateTrackTitles(aTracks));
      }
      if (video.textTracks && !shakaRef.current) {
        const tTracks: SubtitleTrack[] = [];
        for (let i = 0; i < video.textTracks.length; i++) {
          const track = video.textTracks[i];
          // Skip disabled tracks from previous stream
          if (track.mode === "disabled") continue;
          if (track.kind === "subtitles" || track.kind === "captions") {
            const rawLabel = String(track.label || `Subtitle ${tTracks.length + 1}`);
            const badge = deriveLocalSubtitleBadge(track, rawLabel);
            const title = buildLocalTrackTitle(rawLabel, track.language, (track as any).disposition, 'subtitle');
            tTracks.push({
              id: `native-${i}`,
              label: title,
              badge: badge,
              format: badge || 'SUB',
              title: title,
              source: { type: 'native', trackIndex: i },
            });
            if (track.mode === "showing") {
              track.mode = "hidden";
            }
          }
        }
        if (tTracks.length > 0) {
          setAvailableTextTracks(prev => {
            const next = [...prev];
            tTracks.forEach(t => { if (!next.some(e => e.id === t.id)) next.push(t); });
            return disambiguateTrackTitles(next);
          });
        }
      }
    };

    const onPlay = () => {
      hasEndedTriggeredRef.current = false;
      setIsPlaying(true);
      startSubtitleClock();
      if (audioRef.current && audioSrcRef.current) {
        if (youtubeQualitySwitchPendingRef.current) {
          audioRef.current.pause();
          return;
        }
        // If separate audio is still buffering from proxy, hold video playhead (rate=0) without pausing!
        if (!isAudioSwitchingRef.current && (isAudioBufferingSeekRef.current || audioRef.current.readyState < 2 || audioRef.current.seeking)) {
          console.log(`[AUDIO-SYNC] onPlay: separate audio is buffering (readyState=${audioRef.current.readyState}, seeking=${audioRef.current.seeking}, flag=${isAudioBufferingSeekRef.current}). Holding video rate=0.`);
          if (bufferStallPlaybackRateRef.current === null && !shakaRef.current) {
            bufferStallPlaybackRateRef.current = video.playbackRate || 1;
            video.playbackRate = 0;
          }
          setIsOnlineLoading(true);
          audioRef.current.play().catch(() => { });
          return;
        }
        if (video.currentTime > 0.5) {
          syncSeparateAudio(true);
        }
        audioRef.current.play().catch(() => { });
      }
    };
    const onPause = () => {
      setIsPlaying(false);
      stopSubtitleClock();
      clearYoutubeAutoUpgradeTimer();
      if (bufferStallPlaybackRateRef.current !== null && videoRef.current) {
        videoRef.current.playbackRate = bufferStallPlaybackRateRef.current;
        bufferStallPlaybackRateRef.current = null;
      }
      if (audioRef.current) audioRef.current.pause();
      if (playingWatchdogRef.current) { clearTimeout(playingWatchdogRef.current); playingWatchdogRef.current = null; }
    };
    const onEnded = () => {
      hasEndedTriggeredRef.current = true;
      setIsPlaying(false);
      stopSubtitleClock();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      }
      if (playingWatchdogRef.current) { clearTimeout(playingWatchdogRef.current); playingWatchdogRef.current = null; }

      // ── Clear saved resume position (we reached the end) ──
      const mediaId = activeOnlineUrlRef.current || currentLocalFilePathRef.current || videoSrcRef.current;
      if (mediaId) {
        try { localStorage.removeItem('resume_' + btoa(mediaId)); } catch { }
      }

      // ── Autoplay next in queue (if preference enabled) ──
      const autoPlayPref = localStorage.getItem('pref_autoplayNext');
      console.log('[AUTOPLAY-NEXT] onEnded triggered, pref_autoplayNext:', autoPlayPref);
      if (autoPlayPref !== 'false') {
        setTimeout(() => {
          console.log('[AUTOPLAY-NEXT] executing playNextEntryRef.current()');
          playNextEntryRef.current();
        }, 300);
      }
    };
    const onSeeking = () => {
      hasEndedTriggeredRef.current = false;
      stopSubtitleClock();
      clearYoutubeAutoUpgradeTimer();
      if (!shakaRef.current) {
        setOnlineLoadingText("");
        setIsOnlineLoading(true);
      }
      if (playingWatchdogRef.current) { clearTimeout(playingWatchdogRef.current); playingWatchdogRef.current = null; }
    };
    const onSeeked = () => {
      updateSubtitleClock();
      if (!video.paused && !video.ended) {
        startSubtitleClock();
      } else if (assInstanceRef.current && video.videoWidth > 0 && video.videoHeight > 0) {
        assInstanceRef.current.manualRender({
          expectedDisplayTime: performance.now(),
          mediaTime: video.currentTime || 0,
          width: video.videoWidth,
          height: video.videoHeight,
        }, true).catch(() => { });
      }
      if (bufferStallPlaybackRateRef.current === null) {
        syncSeparateAudio(true);
      }

      // For online streams: `seeked` fires when the single current frame is ready.
      // But if the video is supposed to be playing, it might still take several seconds to buffer
      // enough future frames to actually resume smoothly. We must keep the spinner visible until
      // playback actually advances.
      const isOnline = /^https?:\/\//i.test(video.currentSrc || videoSrcRef.current || "");
      if (isOnline && !video.paused) {
        setIsOnlineLoading(true);
        // Playback watchdog: ensure the spinner stays visible until playback ACTUALLY resumes.
        // DO NOT nudge currentTime here, it aborts the HTTP request for progressive streams!
        if (seekWatchdogRef.current) clearTimeout(seekWatchdogRef.current);
        const ctAtSeeked = video.currentTime;

        const checkPlaybackResumed = () => {
          seekWatchdogRef.current = null;
          const v = videoRef.current;
          if (!v || v.paused || v.ended) {
            setIsOnlineLoading(false);
            return;
          }
          if (v.currentTime > ctAtSeeked + 0.15) {
            // Playback is actively advancing.
            setIsOnlineLoading(false);
            return;
          }
          // Still frozen waiting for data. Ensure spinner is on, and poll again.
          console.warn('[SEEK WATCHDOG] Still buffering after seek. Keeping spinner visible.');
          setIsOnlineLoading(true);
          seekWatchdogRef.current = setTimeout(checkPlaybackResumed, 500);
        };

        seekWatchdogRef.current = setTimeout(checkPlaybackResumed, 1500);
      } else if (isOnline && video.paused && !isRetryingStreamRef.current) {
        setIsOnlineLoading(false);
      }

      // If we are frozen from a quality switch and the new frame just decoded, we can instantly
      // drop the freeze frame to reveal the new quality. By using `instant: true`, we bypass the
      // fade out to prevent crossfade "ghosting" or shaking caused by slight keyframe differences.
      if (youtubeQualitySwitchPendingRef.current) {
        if (!resumeAfterQualitySwitchRef.current) {
          youtubeQualitySwitchPendingRef.current = false;
          unfreezeFrame(true);
        }
      } else if (shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current)) {
        const st = audioSwitchStateRef.current;
        if (st.phase === 'restoring-primary' && !video.seeking && video.readyState >= 2) {
          if (audioSwitchWatchdogRef.current) {
            clearTimeout(audioSwitchWatchdogRef.current);
            audioSwitchWatchdogRef.current = null;
          }
          const shouldResume = st.resumeAfter;
          audioSwitchStateRef.current = finishAudioSwitch(audioSwitchSeqRef.current);
          isAudioSwitchingRef.current = false;
          resumeAfterAudioSwitchRef.current = false;
          targetAudioSwitchTimeRef.current = 0;
          video.muted = isMutedRef.current;
          unfreezeFrame(false);
          setIsOnlineLoading(false);
          setOnlineLoadingText("");
          if (shouldResume) {
            setIsPlaying(true);
            video.play().catch(() => { });
          }
        }
      }
    };
    const onWaiting = () => {
      const isOnline = /^https?:\/\//i.test(video.currentSrc || videoSrcRef.current || "");
      if (video.paused && !isOnline) return;
      if (video.readyState >= 3) return;
      if (audioRef.current && !audioRef.current.seeking && audioRef.current.readyState >= 3) {
        audioRef.current.pause();
      }
      // For streams with a SEPARATE audio element (YouTube demuxed, etc.),
      // freeze playback to keep them in sync while buffering.
      // For DASH streams, Shaka Player handles A/V sync internally through MSE —
      // setting playbackRate = 0 here conflicts with liveCatchup and causes
      // the slow-motion / fast-forward / audio-overlap desync loop.
      if (audioSrcRef.current && !shakaRef.current && video && bufferStallPlaybackRateRef.current === null) {
        bufferStallPlaybackRateRef.current = video.playbackRate;
        video.playbackRate = 0;
      }
      setIsOnlineLoading(true);
      if (!isRetryingStreamRef.current) setOnlineLoadingText("");
      scheduleYoutubeRecovery();

      // Generic stall recovery: if still buffering after 2 s, use flush-seek
      // to cancel the stale pending request without a full source reload.
      // Escalation: flush-seek -> source reload (last resort).
      if (stallRecoveryTimerRef.current) clearTimeout(stallRecoveryTimerRef.current);
      const ctAtWaiting = video.currentTime;
      stallRecoveryTimerRef.current = setTimeout(() => {
        stallRecoveryTimerRef.current = null;
        const v = videoRef.current;
        if (!v || v.paused || v.ended) return;
        // Playhead moved — buffer refilled naturally. Not a real stall.
        if (v.currentTime > ctAtWaiting + 0.5) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }
        if (v.readyState >= 3) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }

        if (!shakaRef.current) {
          // Native progressive streams do not need stall recovery. 
          // Forcing a seek or source reload here aborts the active HTTP request and destroys buffering.
          return;
        }

        const ct = v.currentTime;
        const attempt = stallRecoveryAttemptRef.current;
        stallRecoveryAttemptRef.current = attempt + 1;

        if (attempt >= 3) {
          console.warn('[STALL RECOVERY] Max attempts reached, stopping');
          if (!isRetryingStreamRef.current) setIsOnlineLoading(false);
          stallRecoveryAttemptRef.current = 0;
          if (plPlayingEntryIdRef.current && activePlaylistIdRef.current && v.readyState < 2) {
            triggerDeadStreamCheck(2000);
          }
          return;
        }

        if (attempt >= 2 && videoSrcRef.current && /^https?:\/\//i.test(v.currentSrc || videoSrcRef.current)) {
          // For DASH/HLS streams, NEVER do raw src assignment — it destroys the MSE pipeline.
          // Instead, use the library's seek to force segment re-fetch.
          if (shakaRef.current) {
            console.log('[STALL RECOVERY] DASH seek recovery at', ct);
            v.currentTime = ct;
          } else {
            console.log('[STALL RECOVERY] Source reload at', ct);
            pendingRetrySeekTimeRef.current = ct;
            autoPlayPendingRef.current = true;
            setOnlineLoadingText('Reconnecting...');
            v.src = videoSrcRef.current;
            v.load();
          }
        } else {
          // Zero-offset seek: re-set currentTime to the same position to force
          // Chromium to issue a fresh byte-range request without ever rendering
          // a frame from a different position (avoids ghost-frame flicker).
          console.log('[STALL RECOVERY] Zero-offset seek attempt', attempt + 1, 'at', ct);
          if (shakaRef.current) {
            v.currentTime = ct;
          } else {
            v.currentTime = ct;
          }
        }
      }, video.readyState === 0 ? 20_000 : 2_000);
    };
    const onStalled = () => {
      const isOnline = /^https?:\/\//i.test(video.currentSrc || videoSrcRef.current || "");
      if (video.paused && !isOnline) return;
      if (video.readyState >= 3) return;
      if (audioRef.current && !audioRef.current.seeking && audioRef.current.readyState >= 3) {
        audioRef.current.pause();
      }
      setIsOnlineLoading(true);
      if (!isRetryingStreamRef.current) setOnlineLoadingText("");
      scheduleYoutubeRecovery();

      if (stallRecoveryTimerRef.current) clearTimeout(stallRecoveryTimerRef.current);
      const ctAtStalled = video.currentTime;
      stallRecoveryTimerRef.current = setTimeout(() => {
        stallRecoveryTimerRef.current = null;
        const v = videoRef.current;
        if (!v || v.paused || v.ended) return;
        if (v.currentTime > ctAtStalled + 0.5) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }
        if (v.readyState >= 3) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }

        if (!shakaRef.current) {
          // Native progressive streams do not need stall recovery.
          // Forcing a seek or source reload here aborts the active HTTP request and destroys buffering.
          return;
        }

        const ct = v.currentTime;
        const attempt = stallRecoveryAttemptRef.current;
        stallRecoveryAttemptRef.current = attempt + 1;

        if (attempt >= 3) {
          console.warn('[STALL RECOVERY] Max attempts reached, stopping');
          if (!isRetryingStreamRef.current) setIsOnlineLoading(false);
          stallRecoveryAttemptRef.current = 0;
          if (plPlayingEntryIdRef.current && activePlaylistIdRef.current && v.readyState < 2) {
            triggerDeadStreamCheck(2000);
          }
          return;
        }

        if (attempt >= 2 && videoSrcRef.current && /^https?:\/\//i.test(v.currentSrc || videoSrcRef.current)) {
          // For DASH/HLS streams, NEVER do raw src assignment — it destroys the MSE pipeline.
          if (shakaRef.current) {
            console.log('[STALL RECOVERY] DASH seek recovery at', ct);
            v.currentTime = ct;
          } else {
            console.log('[STALL RECOVERY] Source reload at', ct);
            pendingRetrySeekTimeRef.current = ct;
            autoPlayPendingRef.current = true;
            setOnlineLoadingText('Reconnecting...');
            v.src = videoSrcRef.current;
            v.load();
          }
        } else {
          console.log('[STALL RECOVERY] Zero-offset seek attempt', attempt + 1, 'at', ct);
          if (shakaRef.current) {
            v.currentTime = ct;
          } else {
            v.currentTime = ct;
          }
        }
      }, video.readyState === 0 ? 20_000 : 3_000);
    };
    const onLoadedMetadata = () => {
      updateMediaAudioSink();
      updateQualityText();
      updateTracks();
      if (!shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current) && !isAudioSwitchingRef.current && !audioSrcRef.current && !/^https?:\/\//i.test(video.currentSrc || videoSrcRef.current)) {
        setIsOnlineLoading(false);
      }
      if (pendingRetrySeekTimeRef.current !== null) {
        try {
          console.log("Restoring seek time to:", pendingRetrySeekTimeRef.current);
          const hasFiniteDuration = Number.isFinite(video.duration) && video.duration > 0;
          video.currentTime = hasFiniteDuration
            ? Math.min(pendingRetrySeekTimeRef.current, video.duration)
            : pendingRetrySeekTimeRef.current;
        } catch (e) { }
        pendingRetrySeekTimeRef.current = null;
      } else {
        // ── Resume playback: restore saved position ──
        if (localStorage.getItem('pref_resumePlayback') !== 'false') {
          const mediaId = activeOnlineUrlRef.current || currentLocalFilePathRef.current || videoSrcRef.current;
          if (mediaId) {
            try {
              const raw = localStorage.getItem('resume_' + btoa(mediaId));
              if (raw) {
                const data = JSON.parse(raw);
                if (data.pos > 5 && data.pos < (video.duration || Infinity) - 5) {
                  console.log('[RESUME] Restoring playback position to:', data.pos);
                  video.currentTime = data.pos;
                  if (audioRef.current) {
                    audioRef.current.currentTime = data.pos;
                  }
                }
              }
            } catch { }
          }
        }
      }
      // ── Apply default playback speed preference ──
      const defSpeed = Number(localStorage.getItem('pref_defaultSpeed')) || 1;
      if (videoRef.current) {
        videoRef.current.playbackRate = defSpeed;
        if (audioRef.current) audioRef.current.playbackRate = defSpeed;
        setPlaybackSpeed(defSpeed);
      }
      if (!shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current)) {
        tryAutoPlay();
      }
    };
    const onPlaying = () => {
      if (shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current) || isAudioSwitchingRef.current) {
        return;
      }
      unfreezeFrame();
      // Ensure isPlaying is true — after a buffer stall the browser fires
      // pause→waiting→playing, and onPause sets isPlaying=false.
      setIsPlaying(true);
      startSubtitleClock();
      // Restore playback rate if we froze it during a buffer stall (only for non-DASH streams)
      if (bufferStallPlaybackRateRef.current !== null && !shakaRef.current) {
        if (audioRef.current && audioSrcRef.current && (isAudioBufferingSeekRef.current || audioRef.current.readyState < 3 || audioRef.current.seeking)) {
          video.playbackRate = 0;
        } else {
          video.playbackRate = bufferStallPlaybackRateRef.current;
          bufferStallPlaybackRateRef.current = null;
        }
      }
      // Stream recovered — cancel any pending stall-recovery seek
      if (stallRecoveryTimerRef.current) {
        clearTimeout(stallRecoveryTimerRef.current);
        stallRecoveryTimerRef.current = null;
      }
      if (seekWatchdogRef.current) {
        clearTimeout(seekWatchdogRef.current);
        seekWatchdogRef.current = null;
      }
      if (playingWatchdogRef.current) {
        clearTimeout(playingWatchdogRef.current);
        playingWatchdogRef.current = null;
      }
      // Reset escalation counter since playback recovered successfully
      stallRecoveryAttemptRef.current = 0;
      clearYoutubeRecoveryTimeout();

      // 'playing' is the definitive signal that the video element is actively
      // decoding and rendering frames. Always hide the loading spinner here.
      hasPlaybackStartedForSrcRef.current = true;
      clearDeadStreamTimer();
      isRetryingStreamRef.current = false;
      streamRetryAttemptRef.current = 0;
      setIsOnlineLoading(false);
      setOnlineLoadingText("");

      if (stableVideoTitleRef.current) {
        setVideoTitle(stableVideoTitleRef.current);
      }

      // Playback resumed successfully — reset live reload backoff counter
      liveReloadAttemptsRef.current = 0;

      if (youtubeQualitySwitchPendingRef.current) {
        youtubeQualitySwitchPendingRef.current = false;
      }
      youtubeRecoveryInFlightRef.current = false;
      if (audioRef.current) {
        if (video.currentTime > 0.5) {
          syncSeparateAudio(true);
        }
        audioRef.current.play().catch(() => { });
      }
      scheduleYoutubePreferredUpgrade();
    };
    const onCanPlay = () => {
      if (youtubeQualitySwitchPendingRef.current) return;
      if (shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current) || isAudioSwitchingRef.current) return;
      unfreezeFrame();

      // Stream started — cancel any pending dead-stream grace timer.
      if (deadStreamTimerRef.current) {
        clearTimeout(deadStreamTimerRef.current);
        deadStreamTimerRef.current = null;
        console.log('[PLAYLIST] Stream recovered (canplay) — cancelled dead-stream timer');
        setOnlineLoadingText('');
      }

      const isOnline = /^https?:\/\//i.test(video.currentSrc || videoSrcRef.current || "");
      if (!audioSrcRef.current && !isRetryingStreamRef.current && (video.paused || !isOnline)) {
        setIsOnlineLoading(false);
      }

      tryAutoPlay();
    };
    const onCanPlayThrough = () => {
      if (youtubeQualitySwitchPendingRef.current) return;
      if (shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current) || isAudioSwitchingRef.current) return;

      // Stream fully buffered — cancel any pending dead-stream grace timer.
      if (deadStreamTimerRef.current) {
        clearTimeout(deadStreamTimerRef.current);
        deadStreamTimerRef.current = null;
        console.log('[PLAYLIST] Stream recovered (canplaythrough) — cancelled dead-stream timer');
        setOnlineLoadingText('');
      }

      const isOnline = /^https?:\/\//i.test(video.currentSrc || videoSrcRef.current || "");
      if (!audioSrcRef.current && !isRetryingStreamRef.current && (video.paused || !isOnline)) {
        setIsOnlineLoading(false);
      }
    };
    const onRateChange = () => {
      syncSeparateAudio();
    };
    const onVolumeChange = () => {
      if (!audioRef.current) return;
      audioRef.current.volume = video.volume;
      // If audioSrc is active, video is intentionally muted. Don't copy that mute state!
      if (!audioSrcRef.current) {
        audioRef.current.muted = video.muted;
      }
    };
    const onFullscreenChange = () => {
      setIsFullscreen(!!(document.fullscreenElement || (document as any).webkitFullscreenElement));
    };

    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);

    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("loadeddata", updateDuration);
    video.addEventListener("durationchange", updateDuration);
    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("canplay", onCanPlay);

    if (video.audioTracks) video.audioTracks.addEventListener("addtrack", updateTracks);
    if (video.textTracks) video.textTracks.addEventListener("addtrack", updateTracks);

    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onEnded);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onStalled);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("canplaythrough", onCanPlayThrough);
    video.addEventListener("ratechange", onRateChange);
    video.addEventListener("volumechange", onVolumeChange);

    if (video.readyState >= 1) {
      updateQualityText();
      updateTracks();
      updateSubtitleClock();
    }

    if (!video.paused && !video.ended) {
      startSubtitleClock();
    }

    const electron = getElectronApi();

    let handleTracksInfo: any;
    let handleExtractedCues: any;
    let handleDemuxSubtitlesUpdated: any;
    let handleTrackSwitched: any;
    let handleStreamReady: any;
    let handleStreamError: any;
    let handleLocalTrackError: any;
    let handleCaptureProgress: any;
    let handleYoutubeStreamReady: any;
    let handleTlsCertRejected: any;

    if (electron) {
      handleTracksInfo = (_event: any, data: { audioTracks: any[]; subtitleTracks: any[] }) => {
        console.log("[IPC EVENT] media-tracks-info", data);
        if (data.audioTracks && data.audioTracks.length > 0) {
          const rawAudio = data.audioTracks.map((track: any) => {
            const rawLabel = String(track.title || track.label || `Audio Track ${Number(track.index || 0) + 1}`);
            const title = buildLocalTrackTitle(rawLabel, track.language, track.disposition, 'audio');
            return {
              ...track,
              label: title,
              badge: deriveLocalAudioBadge(track, rawLabel),
              title: title,
              language: track.language || null,
              codec: track.codec || null,
            };
          });
          const normalizedAudioTracks = disambiguateTrackTitles(rawAudio);
          setAvailableAudioTracks(normalizedAudioTracks);

          const currentId = selectedAudioTrackIdRef.current;
          const matched = normalizedAudioTracks.find(t => String(t.id) === currentId || String(t.index) === currentId);
          if (matched) {
            setAudioTrack(matched.title || matched.label);
            setSelectedAudioTrackId(String(matched.id || matched.index));
          } else if (!currentId || currentId === 'default') {
            setAudioTrack(normalizedAudioTracks[0].title || normalizedAudioTracks[0].label || "Track 1");
            setSelectedAudioTrackId(String(normalizedAudioTracks[0].id || normalizedAudioTracks[0].index || "default"));
          }
        }
        if (data.subtitleTracks && data.subtitleTracks.length > 0) {
          const rawSubs = data.subtitleTracks.map((track: any) => {
            const rawLabel = String(track.title || track.label || `Subtitle ${Number(track.index || 0) + 1}`);
            const title = buildLocalTrackTitle(rawLabel, track.language, track.disposition, 'subtitle');
            return {
              ...track,
              label: title,
              badge: deriveLocalSubtitleBadge(track, rawLabel),
              title: title,
              source: track.source || { type: 'demux', trackIndex: track.index },
            };
          });
          const normalizedSubtitleTracks = disambiguateTrackTitles(rawSubs);
          setAvailableTextTracks(normalizedSubtitleTracks);
        }
      };

      handleExtractedCues = (_event: any, payload: any) => {
        disableAssMode();
        const { cues, imageInfo } = normalizeExtractedSubtitlesPayload(payload);
        setSubtitles(cues);
        setCaption(imageInfo ? `Image Subtitles (${imageInfo.codec.toUpperCase()})` : "Custom");
      };

      handleDemuxSubtitlesUpdated = (_event: any, data: { subtitleIndex: number; text: string; format?: string; isAss?: boolean }) => {
        if (!data || !data.text) return;
        const trackIndex = Number(data.subtitleIndex);
        const currentSubId = selectedSubtitleIdRef.current;
        const rawSubtitleText = String(data.text || "").replace(/\uFEFF/g, "").replace(/\0/g, "");
        const isAss = isAssSubtitleContent(rawSubtitleText);

        subtitleCacheRef.current.set(`demux-${trackIndex}`, { rawText: rawSubtitleText, cues: isAss ? [] : parseSubtitles(rawSubtitleText), isAss });
        subtitleCacheRef.current.set(trackIndex, { rawText: rawSubtitleText, cues: isAss ? [] : parseSubtitles(rawSubtitleText), isAss });

        const isCurrentlyActive = currentSubId === `demux-${trackIndex}` || currentSubId === String(trackIndex);
        if (isCurrentlyActive) {
          if (isAss) {
            console.log("[ASS] Full subtitles updated via IPC for active track", trackIndex);
            setAssSourceFromText(rawSubtitleText, "Full ASS subtitles updated");
          } else {
            console.log("[DEMUX-SUB] Full subtitles updated via IPC for active track", trackIndex);
            const cues = parseSubtitles(rawSubtitleText);
            setSubtitles(cues);
          }
        }
      };

      handleTrackSwitched = (_event: any, data: { streamUrl: string; audioUrl?: string | null; currentTime: number; instant?: boolean }) => {
        const video = videoRef.current;
        const currentVideoTime = video?.currentTime || 0;
        const currentSeq = audioSwitchSeqRef.current;
        const decision = applyAudioSwitchReply(
          audioSwitchStateRef.current,
          currentSeq,
          data,
          currentVideoTime,
        );

        if (decision.action === 'ignore') {
          return;
        }

        audioSwitchStateRef.current = decision.state;
        targetAudioSwitchTimeRef.current = decision.targetTime;

        if (decision.action === 'load-separate-audio') {
          audioSrcRef.current = decision.audioUrl;
          setAudioSrc(decision.audioUrl);
          if (video) {
            video.muted = true;
            if (decision.needsVideoSeek) {
              video.currentTime = decision.targetTime;
            }
          }
          if (!data.instant && data.streamUrl) {
            setVideoSrc(data.streamUrl);
          }
          if (audioRef.current && audioRef.current.currentSrc === decision.audioUrl) {
            audioRef.current.volume = volumeRef.current;
            audioRef.current.muted = isMutedRef.current;
            audioRef.current.playbackRate = video?.playbackRate || playbackSpeedRef.current || 1;
            completeAudioSwitchIfReady(audioRef.current);
          }
          return;
        }

        // Restoring native primary audio track embedded in the video container
        audioSrcRef.current = null;
        setAudioSrc(null);
        if (video) {
          video.muted = isMutedRef.current;
          if (decision.needsVideoSeek) {
            video.currentTime = decision.targetTime;
            return; // onSeeked completes unfreeze + auto-resume once aligned
          }
        }

        requestAnimationFrame(() => {
          if (audioSwitchSeqRef.current !== currentSeq) return;
          if (audioSwitchWatchdogRef.current) {
            clearTimeout(audioSwitchWatchdogRef.current);
            audioSwitchWatchdogRef.current = null;
          }
          const shouldResume = decision.resumeAfter;
          audioSwitchStateRef.current = finishAudioSwitch(currentSeq);
          isAudioSwitchingRef.current = false;
          resumeAfterAudioSwitchRef.current = false;
          targetAudioSwitchTimeRef.current = 0;
          unfreezeFrame(false);
          setIsOnlineLoading(false);
          setOnlineLoadingText("");
          if (shouldResume && videoRef.current) {
            setIsPlaying(true);
            videoRef.current.play().catch(() => { });
          }
        });
      };

      handleStreamReady = async (_event: any, payload: any) => {
        // Guard: if the user switched to a local file, ignore stale stream responses
        if (!loadedUrlInputRef.current) return;
        disableAssMode();
        resetTrackUiState();
        setCaption("Off");
        setSelectedSubtitleLabel("Off");
        setSelectedSubtitleId("off");
        if (videoRef.current) {
          videoRef.current.pause();
          videoRef.current.src = "";
          videoRef.current.load();
        }
        if (shakaRef.current) {
          shakaRef.current.destroy().catch(() => { });
          shakaRef.current = null;
        }
        pendingRetrySeekTimeRef.current = null;

        const streamUrl = typeof payload === "string" ? payload : payload?.url;
        const streamAudioUrl = typeof payload === "string" ? null : payload?.audioUrl || null;
        const streamTitle = typeof payload === "string" ? "Online Video" : payload?.title || "Online Video";
        const fallbackUrl = typeof payload === "string" ? null : payload?.fallbackUrl || null;
        if (!streamUrl) return;

        setStreamFormat(payload?.format || null);
        setStreamFileSize(payload?.fileSize || null);
        setStreamVideoCodec(payload?.videoCodec || null);
        setStreamAudioCodec(payload?.audioCodec || null);

        const nextDrmKeys = payload?.drmKeys || pendingDrmKeysForNextStreamRef.current || null;
        streamDrmKeysRef.current = nextDrmKeys;
        pendingDrmKeysForNextStreamRef.current = null;
        console.log('[IPC-DRM] Resolved drmKeys for stream:', streamDrmKeysRef.current ? JSON.stringify(streamDrmKeysRef.current) : 'NONE');

        if (payload?.disablePreview) {
          setPreviewDisabled(true);
        }

        const pendingSeekTime = pendingRetrySeekTimeRef.current;

        if (payload && typeof payload === "object" && Array.isArray(payload.albumFiles)) {
          setFolderFiles(payload.albumFiles);
          setFolderName(payload.albumName || "Album");
          const matchedFile = payload.albumFiles.find((f: any) => f.originalUrl === payload.url || f.url === streamUrl);
          if (matchedFile) {
            setSelectedFolder(matchedFile.id);
          } else {
            setSelectedFolder(payload.albumFiles[0].id);
          }
        } else {
          setFolderFiles([]);
          setCurrentFolderId(null);
        }

        if (isDrivePlaybackLike(loadedUrlInputRef.current)) {
          const derivedRetryUrls = getDriveRetryUrls(streamUrl);
          driveRetryUrlsRef.current = derivedRetryUrls.filter((url) => url !== streamUrl);
        }

        let finalTitle = streamTitle;

        const isStableTitlePlaceholder = !stableVideoTitleRef.current ||
          stableVideoTitleRef.current === "Awaiting Media Source" ||
          stableVideoTitleRef.current === "Loading online video..." ||
          stableVideoTitleRef.current === "Loading stream manifest..." ||
          stableVideoTitleRef.current === "Loading Drive video...";

        if (!isStableTitlePlaceholder) {
          // If we have a custom title (e.g. from playPlaylistEntry), preserve it over the extracted title
          finalTitle = stableVideoTitleRef.current;
        }

        // ── Remote Remux: build /proxy-remux URL for non-web-native containers ──
        if (payload?.isRemoteRemux) {
          isRemoteRemuxRef.current = true;
          remoteRemuxRawUrlRef.current = streamUrl;
          remoteRemuxHeadersRef.current = payload.remuxFfmpegHeaders || '';
          remoteRemuxSeekOffsetRef.current = 0;
          remoteRemuxVindexRef.current = 0;
          remoteRemuxAindexRef.current = 0;
          remoteRemuxDurationRef.current = payload.remoteDuration || 0;
          remoteRemuxStreamsRef.current = Array.isArray(payload.remoteStreams) ? payload.remoteStreams : [];

          let remuxFormat = 'MKV';
          if (payload.format) {
            const parts = payload.format.split(',');
            const preferred = parts.find((f: string) => f === 'mp4' || f === 'matroska' || f === 'webm') || parts[0];
            remuxFormat = preferred === 'matroska' ? 'MKV' : preferred.toUpperCase();
          }
          setFormat(remuxFormat);

          // Build initial proxy-remux URL
          const remuxSrc = buildRemuxUrl({
            url: streamUrl,
            vindex: 0,
            aindex: 0,
            ss: 0,
            headers: payload.remuxFfmpegHeaders || ''
          });

          setVideoSrc(remuxSrc);
          setAudioSrc(null);
          setVideoTitle(finalTitle);
          stableVideoTitleRef.current = finalTitle;

          // Populate audio tracks from probed streams for the track selector
          const audioStreams = remoteRemuxStreamsRef.current.filter((s: any) => s.codec_type === 'audio');
          if (audioStreams.length > 0) {
            const remuxAudioTracks = audioStreams.map((s: any, i: number) => {
              let langName = s.language;
              if (s.language && s.language !== 'und') {
                try {
                  langName = new Intl.DisplayNames(['en'], { type: 'language' }).of(s.language) || s.language;
                } catch (e) { }
              }
              const displayTitle = langName || s.title || `Audio ${i + 1}`;

              return {
                id: `remux-audio-${i}`,
                index: i,
                streamIndex: s.index,
                label: displayTitle,
                title: displayTitle,
                badge: s.codec_name ? s.codec_name.toUpperCase() : (s.language ? s.language.toUpperCase().slice(0, 3) : 'AUD'),
                codec: s.codec_name || '',
                isRemuxTrack: true
              };
            });
            setAvailableAudioTracks(remuxAudioTracks);
            setAudioTrack(remuxAudioTracks[0].title);
            setSelectedAudioTrackId(remuxAudioTracks[0].id);
          }

          // Populate subtitle tracks from probed streams via /proxy-remux-subtitle extraction
          const subStreams = remoteRemuxStreamsRef.current.filter((s: any) => s.codec_type === 'subtitle');
          if (subStreams.length > 0) {
            console.log('[REMOTE-REMUX] Found subtitle tracks:', subStreams.map((s: any) => s.title || s.language));
            const codec = (s: any) => String(s.codec_name || '').toLowerCase();
            const remuxSubtitles = subStreams
              .filter((s: any) => codec(s) !== 'hdmv_pgs_subtitle' && codec(s) !== 'pgs') // Skip image-based subs
              .map((s: any, i: number) => {
                const isAss = codec(s) === 'ass' || codec(s) === 'ssa';
                const subParams = new URLSearchParams({
                  url: streamUrl,
                  sindex: String(s.index),
                  headers: payload.remuxFfmpegHeaders || '',
                  format: isAss ? 'ass' : 'srt'
                });
                let langName = s.language;
                if (s.language && s.language !== 'und') {
                  try {
                    langName = new Intl.DisplayNames(['en'], { type: 'language' }).of(s.language) || s.language;
                  } catch (e) { }
                }

                let displayTitle = "";
                if (s.title) {
                  if (langName && langName !== 'und' && !s.title.toLowerCase().includes(langName.toLowerCase())) {
                    displayTitle = `${langName} - ${s.title}`;
                  } else {
                    displayTitle = s.title;
                  }
                } else {
                  displayTitle = langName || `Subtitle ${i + 1}`;
                }

                return {
                  id: `remux-${i}`,
                  label: displayTitle,
                  badge: isAss ? 'ASS' : 'SRT',
                  format: isAss ? 'ASS' : 'SRT',
                  source: { type: 'extracted' as const, url: `http://127.0.0.1:18652/proxy-remux-subtitle?${subParams.toString()}` }
                };
              });
            if (remuxSubtitles.length > 0) {
              setAvailableTextTracks(prev => {
                const next = [...prev];
                remuxSubtitles.forEach(t => { if (!next.some(e => e.id === t.id)) next.push(t); });
                return next;
              });
            }
          }

          setIsPlaying(true);
          setIsOnlineLoading(false);
          setOnlineLoadingText("");
          return;
        }

        // ── Reset remote remux state for non-remux sources ──
        isRemoteRemuxRef.current = false;
        remoteRemuxRawUrlRef.current = '';
        remoteRemuxSeekOffsetRef.current = 0;

        setVideoSrc(streamUrl);
        setAudioSrc(streamAudioUrl);
        setVideoTitle(finalTitle);
        stableVideoTitleRef.current = finalTitle;

        const normalizedAnimeAudioTracks = Array.isArray(payload?.audioTracks)
          ? payload.audioTracks.map((track: any, index: number) => ({
            id: String(track?.id || `anime-audio-${index}`),
            index,
            label: String(track?.label || track?.title || `Track ${index + 1}`),
            title: String(track?.title || track?.label || `Track ${index + 1}`),
            badge: /dub/i.test(String(track?.kind || track?.label || '')) ? 'DUB' : 'SUB',
            url: typeof track?.url === 'string' ? track.url : null,
            selectedQuality: typeof track?.selectedQuality === 'string' ? track.selectedQuality : null,
            qualities: Array.isArray(track?.qualities)
              ? track.qualities.map((entry: any) => ({
                label: cleanQualityLabel(String(entry?.label || 'undefined')),
                value: String(entry?.value || track?.url || streamUrl),
                audioTrackId: String(entry?.audioTrackId || track?.id || `anime-audio-${index}`)
              })).filter((opt: any, index: number, self: any[]) => index === self.findIndex((t: any) => t.label === opt.label))
              : []
          }))
          : [];

        animeAudioTrackMapRef.current = Object.fromEntries(
          normalizedAnimeAudioTracks.map((track: any) => [track.id, track])
        );

        if (normalizedAnimeAudioTracks.length > 0) {
          preserveAudioTracksRef.current = true;
          setAvailableAudioTracks(normalizedAnimeAudioTracks);
          const selectedAudioTrack =
            normalizedAnimeAudioTracks.find((track: any) => track.id === String(payload?.selectedAudioTrackId || '')) ||
            normalizedAnimeAudioTracks.find((track: any) => track.url === streamUrl) ||
            normalizedAnimeAudioTracks[0];

          if (selectedAudioTrack) {
            setAudioTrack(selectedAudioTrack.title || selectedAudioTrack.label);
            setSelectedAudioTrackId(selectedAudioTrack.id);
            const trackQualities = Array.isArray(selectedAudioTrack.qualities) && selectedAudioTrack.qualities.length > 0
              ? selectedAudioTrack.qualities.map((q: any) => ({
                ...q,
                format: q.format || detectFormat(String(q.value || ''), String(q.label || ''))
              }))
              : [{ label: 'undefined', value: selectedAudioTrack.url || streamUrl, audioTrackId: selectedAudioTrack.id, format: 'UND' }];
            setQualityOptions(trackQualities);
            const matchingTrackQuality = trackQualities.find((opt: any) => opt.value === streamUrl) ||
              trackQualities.find((opt: any) => opt.value === selectedAudioTrack.selectedQuality) ||
              trackQualities[0];
            setQuality(matchingTrackQuality?.label || 'Default');
          }
        }

        const normalizedIncomingSubtitles: SubtitleTrack[] = Array.isArray(payload?.subtitles)
          ? payload.subtitles
            .filter((sub: any) => sub && typeof sub.url === "string" && sub.url.trim())
            .map((sub: any, i: number) => {
              const url = String(sub.url).trim();
              const isAss = /\.(ass|ssa)(?:$|\?)/i.test(url) || (sub.format || '').toLowerCase() === 'ass';
              return {
                id: `extracted-${i}`,
                label: sub.label || sub.title || `Subtitle ${i + 1}`,
                badge: isAss ? 'ASS' : (sub.format || 'VTT').toUpperCase(),
                format: isAss ? 'ASS' : (sub.format || 'VTT'),
                source: { type: 'extracted', url }
              };
            })
          : [];
        defaultExtractedSubtitleUrlRef.current = typeof payload?.defaultSubtitleUrl === "string"
          ? String(payload.defaultSubtitleUrl)
          : null;
        if (normalizedIncomingSubtitles.length > 0) {
          setAvailableTextTracks(prev => {
            const next = [...prev];
            normalizedIncomingSubtitles.forEach(t => { if (!next.some(e => e.id === t.id)) next.push(t); });
            return next;
          });
          const preferredSubtitle = pickPreferredExtractedSubtitle(normalizedIncomingSubtitles);
          if (preferredSubtitle) {
            selectSubtitle(preferredSubtitle).catch((error) => {
              console.error("Failed to auto-load preferred extracted subtitle", error);
            });
          }
        }

        if (normalizedAnimeAudioTracks.length === 0) {
          if (payload?.qualities && Array.isArray(payload.qualities)) {
            const filtered = payload.qualities.filter((q: any) => {
              const val = q.value || q.url || '';
              return !val.includes('blank.mp4') && !val.includes('cdn.plyr.io/static/blank');
            });
            const rawOpts = filtered.map((q: any) => {
              const url = String(q.value || q.videoUrl || q.url || streamUrl);
              const rawLabel = String(q.label || "undefined");
              return {
                label: cleanQualityLabel(rawLabel),
                rawLabel,
                value: url,
                audioUrl: q.audioUrl || null,
                format: detectFormat(url, rawLabel, q.format || payload.format)
              };
            });
            // Group all codec/transport variants per resolution label (H.264/non-AV1 first) for clean retry
            const variantsByLabel: Record<string, string[]> = {};
            for (const opt of rawOpts) {
              if (!variantsByLabel[opt.label]) variantsByLabel[opt.label] = [];
              if (!variantsByLabel[opt.label].includes(opt.value)) {
                variantsByLabel[opt.label].push(opt.value);
              }
            }
            for (const lbl of Object.keys(variantsByLabel)) {
              variantsByLabel[lbl].sort((a, b) => {
                const aAv1 = /(?:av1|av01)/i.test(a) ? 1 : 0;
                const bAv1 = /(?:av1|av01)/i.test(b) ? 1 : 0;
                return aAv1 - bAv1;
              });
            }
            qualityVariantsByLabelRef.current = variantsByLabel;

            // Deduplicate by cleaned label, preferring the option matching active streamUrl/selectedQuality
            // and otherwise preferring universally hardware-decoded H.264/non-AV1 over AV1.
            const dedupedMap = new Map<string, any>();
            for (const opt of rawOpts) {
              const existing = dedupedMap.get(opt.label);
              if (!existing) {
                dedupedMap.set(opt.label, opt);
              } else {
                const optMatchesActive = opt.value === streamUrl || (payload?.selectedQuality && opt.value === payload.selectedQuality);
                const existingMatchesActive = existing.value === streamUrl || (payload?.selectedQuality && existing.value === payload.selectedQuality);
                if (optMatchesActive && !existingMatchesActive) {
                  dedupedMap.set(opt.label, opt);
                } else if (!existingMatchesActive && /\bav1\b/i.test(existing.rawLabel) && !/\bav1\b/i.test(opt.rawLabel)) {
                  dedupedMap.set(opt.label, opt);
                }
              }
            }
            const qOpts = Array.from(dedupedMap.values());
            console.log('[QUALITY-DEBUG] media-ready qOpts:', qOpts.length, qOpts.map((q: any) => `${q.label}|${q.format}`));
            baseHttpQualityOptionsRef.current = qOpts;
            setQualityOptions(qOpts);

            const findQualityByLabel = (label: string) => qOpts.find((opt: any) => opt.label === label);

            // Ground-truth matching: prefer the option whose URL matches streamUrl (what actually plays),
            // including unwrapped ?url= proxy targets and URL resolution tokens so it never falls back to "Auto" when matched.
            const matchingStreamOpt = matchQualityOptionByUrl(streamUrl, qOpts);
            const selectedPayloadVal = (payload?.selectedQuality && payload.selectedQuality !== 'undefined' && payload.selectedQuality !== 'Default')
              ? String(payload.selectedQuality)
              : null;
            const selectedByValue = matchingStreamOpt || (selectedPayloadVal ? matchQualityOptionByUrl(selectedPayloadVal, qOpts) : undefined);
            const selectedByLabel = !selectedByValue && selectedPayloadVal ? findQualityByLabel(cleanQualityLabel(selectedPayloadVal)) : undefined;
            const chosenOpt = selectedByValue || selectedByLabel || null;

            if (chosenOpt) {
              selectedQualityValueRef.current = chosenOpt.value;
              currentQualityLabelRef.current = chosenOpt.label;
              setQuality(chosenOpt.label);
            } else {
              selectedQualityValueRef.current = streamUrl || "Auto";
              currentQualityLabelRef.current = "Auto";
              setQuality("Auto");
              if (qOpts.length === 0) setFormat("UND");
            }

            if (qOpts.length > 1 && chosenOpt?.label !== 'Auto') {
              preserveQualityOptionsRef.current = true;
            } else {
              preserveQualityOptionsRef.current = false;
            }
          } else {
            baseHttpQualityOptionsRef.current = [];
            setQualityOptions([{ label: "undefined", value: "undefined", format: "UND" }]);
            selectedQualityValueRef.current = "undefined";
            currentQualityLabelRef.current = "undefined";
            setQuality("undefined");
          }
        }

        const incomingRetryUrls = Array.isArray(payload?.retryUrls)
          ? payload.retryUrls.filter((u: string) => typeof u === "string" && u.trim())
          : [];
        const mergedRetries = [...incomingRetryUrls];
        if (fallbackUrl) mergedRetries.push(fallbackUrl);
        const filteredRetries = mergedRetries.filter(
          (u, i, arr) => !!u && u !== streamUrl && arr.indexOf(u) === i
        );
        streamRetryUrlsRef.current = filteredRetries;
        streamRetryTotalRef.current = filteredRetries.length;
        streamRetryAttemptRef.current = 0;
        isRetryingStreamRef.current = false;
        driveProxyRetryUrlRef.current = fallbackUrl;
        const isManifestTransport = isHlsLikeUrl(streamUrl) || isDashLikeUrl(streamUrl) || payload?.format === 'hls' || payload?.format === 'dash';
        setIsYoutubeStream(false);
        isYoutubeStreamRef.current = false;
        setIsYoutubeLive(!!payload?.isLive);
        setFormat(payload?.format || 'UND');
        setIsPlaying(true);
        autoPlayPendingRef.current = true;
        if (videoRef.current) {
          const restorePendingSeek = () => {
            if (pendingSeekTime !== null && videoRef.current) {
              try {
                console.log("Restoring seek time to:", pendingSeekTime);
                videoRef.current.currentTime = Math.min(
                  pendingSeekTime,
                  videoRef.current.duration || pendingSeekTime
                );
              } catch { }
              pendingRetrySeekTimeRef.current = null;
            }
            videoRef.current?.removeEventListener("loadedmetadata", restorePendingSeek);
          };

          videoRef.current.addEventListener("loadedmetadata", restorePendingSeek);
          if (!isManifestTransport) {
            videoRef.current.src = streamUrl;
            videoRef.current.load();
          }
          if (!isManifestTransport) {
            tryAutoPlay();
          }
        }
      };

      handleStreamError = (_event: any, data: { message?: string, isRateLimit?: boolean }) => {
        baseHttpQualityOptionsRef.current = [];
        preserveQualityOptionsRef.current = false;
        preserveAudioTracksRef.current = false;
        userManualAudioSelectionRef.current = false;
        const message = data?.message || "No valid media link found on this page.";
        youtubeQualitySwitchPendingRef.current = false;
        youtubeRecoveryInFlightRef.current = false;
        setIsOnlineLoading(false);
        setOnlineLoadingText("");
        setVideoSrc("");
        setAudioSrc(null);
        driveProxyRetryUrlRef.current = null;
        resetRetryState();
        clearDeadStreamTimer();
        setIsPlaying(false);
        setIsYoutubeStream(false);
        setFormat("UND");
        isYoutubeStreamRef.current = false;

        if (data?.isRateLimit) {
          setVideoTitle(message);
          setYtdlpRateLimitNotify(true);
        } else if (plPlayingEntryIdRef.current && activePlaylistIdRef.current) {
          triggerDeadStreamCheck(0);
        } else {
          setVideoTitle("No media found");
          setScrapeFailedNotify({
            url: activeOnlineUrlRef.current || loadedUrlInputRef.current || '',
            reason: message
          });
        }
      };

      handleLocalTrackError = (_event: any, data: { message?: string }) => {
        const message = data?.message || "Failed to switch local track.";
        console.error("[LOCAL TRACK ERROR]", message);
        setIsOnlineLoading(false);
        setVideoTitle(message);
      };

      handleCaptureProgress = (_event: any, data: { message: string }) => {
        setVideoTitle(data.message);
        setOnlineLoadingText(data.message);
      };

      handleTlsCertRejected = (_event: any, data: { url: string; host: string; error: string; fingerprint?: string | null }) => {
        if (!data?.host) return;
        setTlsCertPrompt(data);
      };

      electron.ipcRenderer.on("capture-progress", handleCaptureProgress);
      electron.ipcRenderer.on("tls-certificate-rejected", handleTlsCertRejected);
      electron.ipcRenderer.on("media-tracks-info", handleTracksInfo);
      electron.ipcRenderer.on("extracted-subtitles", handleExtractedCues);
      electron.ipcRenderer.on("demux:subtitlesUpdated", handleDemuxSubtitlesUpdated);
      electron.ipcRenderer.on("audio-track-switched", handleTrackSwitched);
      electron.ipcRenderer.on("media-stream-ready", handleStreamReady);
      electron.ipcRenderer.on("stream-error", handleStreamError);
      electron.ipcRenderer.on("local-track-error", handleLocalTrackError);

      handleYoutubeStreamReady = (_event: any, data: any) => {
        // Guard: if the user switched to a local file, ignore stale stream responses
        if (!loadedUrlInputRef.current) return;
        console.log("youtube-stream-ready", data);
        const streamUrl = data?.url || (typeof data === "string" ? data : "");
        const transport = String(data?.transport || "direct");
        const isManifestTransport = transport === "dash-manifest" || transport === "hls-manifest" || isDashLikeUrl(streamUrl) || isHlsLikeUrl(streamUrl);
        const aUrl = isManifestTransport ? null : (data?.audioUrl || null);
        const title = data?.title || "YouTube Video";
        if (!streamUrl) return;
        youtubeProgressiveAudioRecoveryRef.current = 0;

        setCaption("Off");
        setSelectedSubtitleLabel("Off");
        setSelectedSubtitleId("off");

        const normalizedQualities = normalizeYoutubeQualityOptions(data?.qualities);
        const normalizedIncomingSubtitles: SubtitleTrack[] = Array.isArray(data?.subtitles)
          ? data.subtitles
            .filter((sub: any) => sub && typeof sub.url === "string" && sub.url.trim())
            .map((sub: any, i: number) => {
              const url = String(sub.url).trim();
              const isAss = /\.(ass|ssa)(?:$|\?)/i.test(url) || (sub.format || '').toLowerCase() === 'ass';
              return {
                id: `extracted-${i}`,
                label: sub.label || sub.title || `Subtitle ${i + 1}`,
                badge: isAss ? 'ASS' : (sub.format || 'VTT').toUpperCase(),
                format: isAss ? 'ASS' : (sub.format || 'VTT'),
                source: { type: 'extracted', url }
              };
            })
          : [];

        const normalizedYoutubeAudioTracks = Array.isArray(data?.audioTracks)
          ? data.audioTracks.map((track: any, index: number) => ({
            id: String(track?.id || `yt-audio-${index}`),
            index,
            label: String(track?.label || track?.title || `Track ${index + 1}`),
            title: String(track?.title || track?.label || `Track ${index + 1}`),
            badge: track?.badge || (/dub/i.test(String(track?.kind || track?.label || '')) ? 'DUB' : 'SUB'),
            language: typeof track?.language === 'string' ? track.language : null,
            role: typeof track?.role === 'string' ? track.role : null,
            isOriginal: !!track?.isOriginal,
            isDrc: !!track?.isDrc,
            url: typeof track?.url === 'string' ? track.url : null,
            isMissingPot: !!track?.isMissingPot,
            selectedQuality: typeof track?.selectedQuality === 'string' ? track.selectedQuality : null,
            qualities: Array.isArray(track?.qualities)
              ? track.qualities.map((entry: any) => ({
                label: entry.label || "Source",
                value: entry.value || entry.url || "",
                audioTrackId: entry.audioTrackId || track?.id
              }))
              : []
          }))
          : [];

        setVideoSrc(streamUrl);
        setAudioSrc(aUrl);
        setVideoTitle(title);
        stableVideoTitleRef.current = title;
        setIsYoutubeStream(true);
        isYoutubeStreamRef.current = true;
        setIsYoutubeLive(!!data?.isLive);
        setIsPlaying(true);
        setQualityOptions(normalizedQualities);
        preserveQualityOptionsRef.current = normalizedQualities.length > 1;
        preserveAudioTracksRef.current = normalizedYoutubeAudioTracks.length > 0;
        setAvailableAudioTracks(normalizedYoutubeAudioTracks);
        if (normalizedYoutubeAudioTracks.length > 0) {
          const initialTrack =
            (data?.selectedAudioTrackId
              ? normalizedYoutubeAudioTracks.find((t: any) => t.id === String(data.selectedAudioTrackId))
              : null) ||
            normalizedYoutubeAudioTracks.find((t: any) => t.isOriginal) ||
            normalizedYoutubeAudioTracks[0];
          if (initialTrack) {
            setSelectedAudioTrackId(initialTrack.id);
            setAudioTrack(stripTrackBadgePrefix(initialTrack.title || initialTrack.label, initialTrack.badge));
          }
        }
        defaultExtractedSubtitleUrlRef.current = typeof data?.defaultSubtitleUrl === "string"
          ? String(data.defaultSubtitleUrl)
          : null;

        if (normalizedIncomingSubtitles.length > 0) {
          setAvailableTextTracks(prev => {
            const next = [...prev];
            normalizedIncomingSubtitles.forEach(t => { if (!next.some(e => e.id === t.id)) next.push(t); });
            return next;
          });
          const preferredSubtitle = pickPreferredExtractedSubtitle(normalizedIncomingSubtitles);
          if (preferredSubtitle) {
            selectSubtitle(preferredSubtitle).catch((error) => {
              console.error("Failed to auto-load preferred extracted subtitle", error);
            });
          }
        }

        youtubeAutoUpgradeDoneRef.current = false;
        if (youtubeAutoUpgradeTimerRef.current) {
          clearTimeout(youtubeAutoUpgradeTimerRef.current);
          youtubeAutoUpgradeTimerRef.current = null;
        }

        if (data?.selectedQuality) {
          const selectedQualityValue = String(data.selectedQuality);
          selectedYoutubeQualityIdRef.current = selectedQualityValue;
          selectedQualityValueRef.current = selectedQualityValue;
          const selected = normalizedQualities.find((opt) => opt.value === selectedQualityValue);
          const nextLabel = selected?.label || selectedQualityValue;
          currentQualityLabelRef.current = nextLabel;
          setQuality(nextLabel);
        } else {
          selectedYoutubeQualityIdRef.current = normalizedQualities[0]?.value || "Auto";
          selectedQualityValueRef.current = normalizedQualities[0]?.value || "Auto";
          currentQualityLabelRef.current = normalizedQualities[0]?.label || "Auto";
          setQuality(normalizedQualities[0]?.label || "Auto");
        }

        preferredYoutubeQualityIdRef.current = String(data?.preferredQuality || data?.selectedQuality || normalizedQualities[0]?.value || "Default");
        if (preferredYoutubeQualityIdRef.current === selectedYoutubeQualityIdRef.current) {
          youtubeAutoUpgradeDoneRef.current = true;
        }

        if (videoRef.current) {
          videoRef.current.preload = "auto";
          if (!isManifestTransport) {
            videoRef.current.src = streamUrl;
            videoRef.current.load();
          }
        }
        if (aUrl && audioRef.current) {
          audioRef.current.preload = "auto";
          audioRef.current.src = aUrl;
          audioRef.current.load();
        }
        autoPlayPendingRef.current = true;
        if (!isManifestTransport) {
          tryAutoPlay();
        }
      };
      electron.ipcRenderer.on("youtube-stream-ready", handleYoutubeStreamReady);
    }

    return () => {
      clearYoutubeAutoUpgradeTimer();
      if (electron) {
        electron.ipcRenderer.removeListener("media-tracks-info", handleTracksInfo);
        electron.ipcRenderer.removeListener("extracted-subtitles", handleExtractedCues);
        electron.ipcRenderer.removeListener("demux:subtitlesUpdated", handleDemuxSubtitlesUpdated);
        electron.ipcRenderer.removeListener("audio-track-switched", handleTrackSwitched);
        electron.ipcRenderer.removeListener("media-stream-ready", handleStreamReady);
        electron.ipcRenderer.removeListener("stream-error", handleStreamError);
        electron.ipcRenderer.removeListener("local-track-error", handleLocalTrackError);
        electron.ipcRenderer.removeListener("capture-progress", handleCaptureProgress);
        electron.ipcRenderer.removeListener("tls-certificate-rejected", handleTlsCertRejected);
        electron.ipcRenderer.removeListener("youtube-stream-ready", handleYoutubeStreamReady);
      }
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("loadeddata", updateDuration);
      video.removeEventListener("durationchange", updateDuration);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("play", onPlay);
      clearYoutubeRecoveryTimeout();
      if (stallRecoveryTimerRef.current) {
        clearTimeout(stallRecoveryTimerRef.current);
        stallRecoveryTimerRef.current = null;
      }
      if (playingWatchdogRef.current) {
        clearTimeout(playingWatchdogRef.current);
        playingWatchdogRef.current = null;
      }
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onStalled);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("canplaythrough", onCanPlayThrough);
      video.removeEventListener("ratechange", onRateChange);
      video.removeEventListener("volumechange", onVolumeChange);
      if (video.audioTracks) video.audioTracks.removeEventListener("addtrack", updateTracks);
      if (video.textTracks) video.textTracks.removeEventListener("addtrack", updateTracks);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
      stopSubtitleClock();
    };
  }, [tryAutoPlay, requestYoutubeQualityRefresh, stableHandleVideoError, resetTrackUiState, resetRetryState, clearDeadStreamTimer, triggerDeadStreamCheck, isDemuxedLocalFile]);

  useEffect(() => {
    const electron = getElectronApi();
    if (!electron) return;

    const onYoutubeQualitySwitched = (_event: any, data: any) => {
      console.log("youtube-quality-switched", data);
      const streamUrl = data?.url || "";
      const transport = String(data?.transport || "direct");
      const isManifestTransport = transport === "dash-manifest" || transport === "hls-manifest" || isDashLikeUrl(streamUrl) || isHlsLikeUrl(streamUrl);
      const aUrl = isManifestTransport ? null : (data?.audioUrl || null);
      const seekTime = Number(data?.currentTime || 0);
      if (!streamUrl) return;

      // Always restore seek time via the central HTML5 loadedmetadata handler
      pendingRetrySeekTimeRef.current = seekTime;

      const normalizedQualities = normalizeYoutubeQualityOptions(data?.qualities);

      const normalizedYoutubeAudioTracks = Array.isArray(data?.audioTracks)
        ? data.audioTracks.map((track: any, index: number) => ({
          id: String(track?.id || `yt-audio-${index}`),
          index,
          label: String(track?.label || track?.title || `Track ${index + 1}`),
          title: String(track?.title || track?.label || `Track ${index + 1}`),
          badge: track?.badge || (/dub/i.test(String(track?.kind || track?.label || '')) ? 'DUB' : 'SUB'),
          language: typeof track?.language === 'string' ? track.language : null,
          role: typeof track?.role === 'string' ? track.role : null,
          isOriginal: !!track?.isOriginal,
          isDrc: !!track?.isDrc,
          url: typeof track?.url === 'string' ? track.url : null,
          isMissingPot: !!track?.isMissingPot,
          selectedQuality: typeof track?.selectedQuality === 'string' ? track.selectedQuality : null,
          qualities: Array.isArray(track?.qualities)
            ? track.qualities.map((entry: any) => ({
              label: entry.label || "Source",
              value: entry.value || entry.url || "",
              audioTrackId: entry.audioTrackId || track?.id
            }))
            : []
        }))
        : [];

      youtubeQualitySwitchPendingRef.current = true;

      // Reset the HLS/DASH instances synchronously to clear internal browser source buffers
      // before setting the state variables, just like other manifest-based online videos do.
      if (isManifestTransport) {
        try {
          shakaRef.current?.destroy().catch(() => { });
        } catch { }
        shakaRef.current = null;

        if (videoRef.current) {
          try {
            videoRef.current.removeAttribute('src');
            videoRef.current.load();
          } catch { }
        }
      }

      setVideoSrc(streamUrl);
      setAudioSrc(aUrl);
      setIsYoutubeStream(true);
      isYoutubeStreamRef.current = true;
      setIsYoutubeLive(!!data?.isLive);
      autoPlayPendingRef.current = resumeAfterQualitySwitchRef.current;
      setIsPlaying(resumeAfterQualitySwitchRef.current);
      setQualityOptions(normalizedQualities);
      preserveQualityOptionsRef.current = normalizedQualities.length > 1;
      if (normalizedYoutubeAudioTracks.length > 0) {
        preserveAudioTracksRef.current = true;
        setAvailableAudioTracks(normalizedYoutubeAudioTracks);
        const targetTrackId = String(data?.selectedAudioTrackId || selectedAudioTrackIdRef.current || '');
        const matchedActiveTrack =
          (targetTrackId ? normalizedYoutubeAudioTracks.find((t: any) => t.id === targetTrackId) : null) ||
          normalizedYoutubeAudioTracks.find((t: any) => t.isOriginal) ||
          normalizedYoutubeAudioTracks[0];
        if (matchedActiveTrack) {
          setSelectedAudioTrackId(matchedActiveTrack.id);
          setAudioTrack(stripTrackBadgePrefix(matchedActiveTrack.title || matchedActiveTrack.label, matchedActiveTrack.badge));
        }
      }

      youtubeAutoUpgradeDoneRef.current = true;
      if (youtubeAutoUpgradeTimerRef.current) {
        clearTimeout(youtubeAutoUpgradeTimerRef.current);
        youtubeAutoUpgradeTimerRef.current = null;
      }

      if (data?.selectedQuality) {
        const selectedQualityValue = String(data.selectedQuality);
        selectedYoutubeQualityIdRef.current = selectedQualityValue;
        selectedQualityValueRef.current = selectedQualityValue;
        preferredYoutubeQualityIdRef.current = selectedQualityValue;
        const selected = normalizedQualities.find((opt) => opt.value === selectedQualityValue);
        const nextLabel = selected?.label || selectedQualityValue;
        currentQualityLabelRef.current = nextLabel;
        setQuality(nextLabel);
      }

      const videoEl = videoRef.current;
      if (!videoEl) return;

      // Synchronously configure separate audio track properties so they are ready for event listeners
      if (audioRef.current) {
        audioRef.current.pause();
        if (aUrl) {
          audioRef.current.src = aUrl;
          audioRef.current.load();
          audioRef.current.playbackRate = videoEl.playbackRate || playbackSpeed;
        } else {
          audioRef.current.removeAttribute("src");
          audioRef.current.load();
        }
      }

      // Synchronously mute the video if a separate audio track is present
      videoEl.muted = aUrl ? true : isMuted;
      videoEl.preload = "auto";

      // For non-manifest progressive transports, we need to imperatively assign
      // the new source and trigger load, letting standard HTML5 'canplay'/'playing'
      // event listeners seamlessly trigger unfreezeFrame() and tryAutoPlay().
      if (!isManifestTransport) {
        videoEl.src = streamUrl;
        videoEl.load();
      }
    };

    const onStreamError = (_event: any, data: any) => {
      preserveQualityOptionsRef.current = false;
      preserveAudioTracksRef.current = false;
      userManualAudioSelectionRef.current = false;
      const message = data?.message || "Failed to load this online URL.";
      youtubeQualitySwitchPendingRef.current = false;
      youtubeRecoveryInFlightRef.current = false;
      unfreezeFrame();
      setIsPlaying(false);
      setVideoSrc("");
      setAudioSrc(null);
      resetRetryState();
      setIsYoutubeStream(false);
      isYoutubeStreamRef.current = false;
      setVideoTitle(message);
      setQuality("Auto");
      setFormat("UND");
      setQualityOptions([{ label: "Auto", value: "Auto" }]);
      hasNativeMultiLevelQualityRef.current = false;
    };

    // Fired while main process runs Playwright to resolve a MISSING POT dubbed URL.
    // freezeFrame() is already active from handleAudioTrackChange — just log.
    const onYoutubeAudioResolving = (_event: any, data: any) => {
      console.log("[YT-AUDIO] Resolving dubbed track via Playwright:", data?.trackLabel);
    };

    // Fired when Playwright resolution failed. Restore playback and show brief error.
    const onYoutubeAudioUnavailable = (_event: any, data: any) => {
      console.warn("[YT-AUDIO] Dubbed track unavailable:", data?.reason, data?.trackLabel);
      unfreezeFrame();
      autoPlayPendingRef.current = resumeAfterQualitySwitchRef.current;
      tryAutoPlay();
      const msg = data?.reason === 'pot_resolution_failed'
        ? `⚠️ Could not load "${data?.trackLabel || 'Dubbed track'}" — try again`
        : `⚠️ "${data?.trackLabel || 'Dubbed track'}" is not available`;
      setVideoTitle(msg);
      setTimeout(() => setVideoTitle((prev: string) => (prev === msg ? "" : prev)), 4000);
    };

    electron.ipcRenderer.on("youtube-quality-switched", onYoutubeQualitySwitched);
    electron.ipcRenderer.on("stream-error", onStreamError);
    electron.ipcRenderer.on("youtube-audio-resolving", onYoutubeAudioResolving);
    electron.ipcRenderer.on("youtube-audio-unavailable", onYoutubeAudioUnavailable);

    return () => {
      electron.ipcRenderer.removeListener("youtube-quality-switched", onYoutubeQualitySwitched);
      electron.ipcRenderer.removeListener("stream-error", onStreamError);
      electron.ipcRenderer.removeListener("youtube-audio-resolving", onYoutubeAudioResolving);
      electron.ipcRenderer.removeListener("youtube-audio-unavailable", onYoutubeAudioUnavailable);
    };
  }, [tryAutoPlay, audioSrc, playbackSpeed]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(".topmenu-dropdown") ||
        target?.closest(".topmenu-item") ||
        target?.closest(".topmenu-bar") ||
        target?.closest("#top-controls-bar")
      ) {
        return;
      }
      if (
        isSettingsOpen &&
        settingsMenuRef.current &&
        !settingsMenuRef.current.contains(e.target as Node) &&
        settingsBtnRef.current &&
        !settingsBtnRef.current.contains(e.target as Node)
      ) {
        setIsSettingsOpen(false);
        setActiveSubmenu(null);
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [isSettingsOpen]);

  useEffect(() => {
    if (!activeMenu) return;
    const closeOnOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(".topmenu-bar") ||
        target?.closest(".topmenu-dropdown") ||
        target?.closest(".topmenu-submenu")
      ) {
        return;
      }
      closeTopMenuNow();
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [activeMenu, closeTopMenuNow]);

  // ── Canvas Recording IPC handlers (MediaRecorder + captureStream) ──
  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer) return;

    const handleStartCanvasRecording = (_event: any, data: any) => {
      const downloadId = String(data?.downloadId || '');
      if (!downloadId) return;

      const video = videoRef.current;
      if (!video || video.paused || video.ended) {
        electron.ipcRenderer.send('canvas-recording-error', {
          downloadId,
          message: 'No video is currently playing'
        });
        return;
      }

      try {
        // captureStream() throws on DRM-protected content (EME)
        const stream = (video as any).captureStream();

        // Negotiate best mimeType — prefer VP8 (fast HW encoding, less CPU) over VP9
        const mimeTypes = [
          'video/webm;codecs=vp8,opus',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8',
          'video/webm;codecs=vp9',
          'video/webm'
        ];
        let selectedMime = 'video/webm';
        for (const mt of mimeTypes) {
          if (MediaRecorder.isTypeSupported(mt)) {
            selectedMime = mt;
            break;
          }
        }

        // Adaptive bitrate based on video resolution + user preset
        const h = video.videoHeight || 720;
        const preset = localStorage.getItem('rec_bitrate_preset') || 'high';
        const bitrateTable: Record<string, number[]> = {
          // [4K, 2K, FHD, HD, SD]
          high: [25_000_000, 14_000_000, 7_000_000, 4_000_000, 2_000_000],
          medium: [16_000_000, 10_000_000, 5_000_000, 3_000_000, 1_500_000],
          low: [10_000_000, 6_000_000, 3_000_000, 2_000_000, 1_000_000],
        };
        const tiers = bitrateTable[preset] || bitrateTable.high;
        let bitsPerSecond: number;
        if (h >= 2160) bitsPerSecond = tiers[0];
        else if (h >= 1440) bitsPerSecond = tiers[1];
        else if (h >= 1080) bitsPerSecond = tiers[2];
        else if (h >= 720) bitsPerSecond = tiers[3];
        else bitsPerSecond = tiers[4];

        const recorder = new MediaRecorder(stream, {
          mimeType: selectedMime,
          videoBitsPerSecond: bitsPerSecond
        });

        // Promise queue to ensure chunks are sent in strict order
        // (async arrayBuffer() can complete out of order if events fire close together)
        let chunkQueue = Promise.resolve();

        recorder.ondataavailable = (e: BlobEvent) => {
          if (e.data && e.data.size > 0) {
            chunkQueue = chunkQueue.then(async () => {
              try {
                const arrayBuffer = await e.data.arrayBuffer();
                electron.ipcRenderer.send('canvas-recording-chunk', {
                  downloadId,
                  chunk: new Uint8Array(arrayBuffer)
                });
              } catch (err) {
                console.error('[CANVAS-REC] Failed to send chunk:', err);
              }
            });
          }
        };

        recorder.onstop = () => {
          // Wait for all queued chunks to flush before signaling done
          chunkQueue.then(() => {
            console.log('[CANVAS-REC] MediaRecorder stopped for:', downloadId);
            canvasRecorderRef.current = null;
            canvasRecordingIdRef.current = '';
            electron.ipcRenderer.send('canvas-recording-done', { downloadId, remuxEnabled: localStorage.getItem('rec_remux_enabled') !== 'false', outputFormat: localStorage.getItem('rec_output_format') || 'mp4' });
          });
        };

        recorder.onerror = (e: any) => {
          console.error('[CANVAS-REC] MediaRecorder error:', e);
          canvasRecorderRef.current = null;
          canvasRecordingIdRef.current = '';
          electron.ipcRenderer.send('canvas-recording-error', {
            downloadId,
            message: `Recording error: ${e?.error?.message || 'Unknown error'}`
          });
        };

        canvasRecorderRef.current = recorder;
        canvasRecordingIdRef.current = downloadId;

        // Start recording with 2-second timeslice (larger = less overhead)
        recorder.start(2000);
        console.log(`[CANVAS-REC] Started: ${downloadId} (${selectedMime}, ${h}p, ${(bitsPerSecond / 1_000_000).toFixed(0)} Mbps)`);

      } catch (err: any) {
        console.error('[CANVAS-REC] Failed to start:', err);
        const isDRM = err?.name === 'NotSupportedError' || err?.message?.includes('protected');
        electron.ipcRenderer.send('canvas-recording-error', {
          downloadId,
          message: isDRM
            ? 'DRM-protected streams cannot be recorded'
            : `Cannot start recording: ${err?.message || 'Unknown error'}`
        });
      }
    };

    const handleStopCanvasRecording = (_event: any, data: any) => {
      const downloadId = String(data?.downloadId || '');
      if (canvasRecorderRef.current && canvasRecordingIdRef.current === downloadId) {
        console.log(`[CANVAS-REC] Stopping: ${downloadId}`);
        try {
          if (canvasRecorderRef.current.state !== 'inactive') {
            canvasRecorderRef.current.stop();
          }
        } catch (err) {
          console.error('[CANVAS-REC] Stop error:', err);
          canvasRecorderRef.current = null;
          canvasRecordingIdRef.current = '';
          electron.ipcRenderer.send('canvas-recording-done', { downloadId, remuxEnabled: localStorage.getItem('rec_remux_enabled') !== 'false', outputFormat: localStorage.getItem('rec_output_format') || 'mp4' });
        }
      } else {
        // Recorder not found or mismatched ID — send done anyway to unblock
        electron.ipcRenderer.send('canvas-recording-done', { downloadId, remuxEnabled: localStorage.getItem('rec_remux_enabled') !== 'false', outputFormat: localStorage.getItem('rec_output_format') || 'mp4' });
      }
    };

    electron.ipcRenderer.on('start-canvas-recording', handleStartCanvasRecording);
    electron.ipcRenderer.on('stop-canvas-recording', handleStopCanvasRecording);

    return () => {
      electron.ipcRenderer.removeListener('start-canvas-recording', handleStartCanvasRecording);
      electron.ipcRenderer.removeListener('stop-canvas-recording', handleStopCanvasRecording);
      // Cleanup any active recorder on unmount
      if (canvasRecorderRef.current && canvasRecorderRef.current.state !== 'inactive') {
        try { canvasRecorderRef.current.stop(); } catch { }
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      const canPlayRetryHandler = previewCanPlayRetryHandlerRef.current;
      if (canPlayRetryHandler && previewVideoRef.current) {
        previewVideoRef.current.removeEventListener("canplay", canPlayRetryHandler);
        previewCanPlayRetryHandlerRef.current = null;
      }
      if (statusHideTimeoutRef.current) {
        clearTimeout(statusHideTimeoutRef.current);
        statusHideTimeoutRef.current = null;
      }
      if (settingsCloseTimeoutRef.current) {
        clearTimeout(settingsCloseTimeoutRef.current);
        settingsCloseTimeoutRef.current = null;
      }
    };
  }, []);

  const toggleMute = () => {
    if (!videoRef.current) return;
    const newMuted = !isMuted;
    setIsMuted(newMuted);
    videoRef.current.muted = newMuted;
    if (!newMuted && volume === 0) {
      setVolume(0.5);
      videoRef.current.volume = 0.5;
    }
  };

  const applyVolume = useCallback((nextRawVolume: number) => {
    const nextVolume = Math.max(0, Math.min(1, nextRawVolume));
    const shouldMute = nextVolume === 0;

    setVolume(nextVolume);
    setIsMuted(shouldMute);

    if (videoRef.current) {
      videoRef.current.volume = nextVolume;
      // If audio proxy is active, the video MUST remain muted
      videoRef.current.muted = audioSrc ? true : shouldMute;
    }

    if (audioRef.current) {
      audioRef.current.volume = nextVolume;
      audioRef.current.muted = shouldMute;
    }
  }, [audioSrc]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      // If we are using the audio proxy (audioSrc is present), force mute the video
      // so the native embedded audio track doesn't overlap with the proxy audio.
      video.muted = audioSrc ? true : isMuted;
      video.volume = volume;
    }

    const audio = audioRef.current;
    if (audio) {
      audio.muted = isMuted;
      audio.volume = volume;
    }
  }, [isMuted, volume, videoSrc, audioSrc]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && !(document as any).webkitFullscreenElement) {
        if (containerRef.current?.requestFullscreen) {
          await containerRef.current.requestFullscreen();
        } else if ((containerRef.current as any)?.webkitRequestFullscreen) {
          await (containerRef.current as any).webkitRequestFullscreen();
        }
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if ((document as any).webkitExitFullscreen) {
        await (document as any).webkitExitFullscreen();
      }
    } catch { }
  };

  const togglePip = async () => {
    try {
      const electron = getElectronApi();
      if (electron?.ipcRenderer?.send) {
        const entering = !isCustomPipActive;
        const video = videoRef.current;
        const videoWidth = video?.videoWidth || 1920;
        const videoHeight = video?.videoHeight || 1080;
        electron.ipcRenderer.send('toggle-custom-pip', entering, videoWidth, videoHeight);
      }
    } catch { }
  };

  const changeSpeed = (speed: number) => {
    setPlaybackSpeed(speed);
    if (videoRef.current) videoRef.current.playbackRate = speed;
    if (audioRef.current) audioRef.current.playbackRate = speed;
  };

  // ── Menu Bar Handlers ──
  const handleStop = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    video.currentTime = 0;
    setIsPlaying(false);
  }, []);

  const handleScreenshot = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/png");
      const electron = getElectronApi();
      if (electron?.ipcRenderer) {
        await electron.ipcRenderer.invoke("save-screenshot", dataUrl);
      } else {
        // Browser fallback: download directly
        const a = document.createElement("a");
        a.href = dataUrl;
        a.download = `screenshot_${Date.now()}.png`;
        a.click();
      }
    } catch (err) {
      console.error("[Screenshot] Error:", err);
    }
  }, []);

  const toggleAlwaysOnTop = useCallback(async () => {
    try {
      const electron = getElectronApi();
      if (!electron?.ipcRenderer) return;
      const newState = await electron.ipcRenderer.invoke("toggle-always-on-top");
      setIsAlwaysOnTop(newState);
    } catch (err) {
      console.error("[AlwaysOnTop] Error:", err);
    }
  }, []);

  const syncSeparateAudio = useCallback((hardSync = false) => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!video || !audio || !audioSrcRef.current) return;

    // Both paused — nothing to sync
    if (video.paused && audio.paused) return;

    // Never interfere if the audio element is currently seeking
    if (audio.seeking) return;

    // Audio hasn't loaded metadata yet
    if (audio.readyState < 2) return;

    // Check if the video is stalling/buffering (playhead not advancing during playback)
    const now = Date.now();
    const currentVideoTime = video.currentTime;

    let isStalled = false;

    if (!video.paused && !video.ended) {
      if (lastVideoProgressRef.current) {
        const timeDiff = now - lastVideoProgressRef.current.timestamp;
        const progressDiff = currentVideoTime - lastVideoProgressRef.current.currentTime;

        // Only declare a stall if 1000ms+ has elapsed in wall clock time, playhead hasn't moved,
        // and the video element itself is actively waiting for data (readyState < 3 or seeking)
        if (timeDiff >= 1000 && progressDiff <= 0.03 && (video.readyState < 3 || video.seeking)) {
          isStalled = true;
        }
      }

      // Update the tracker ref with current values
      lastVideoProgressRef.current = {
        currentTime: currentVideoTime,
        timestamp: now
      };
    } else {
      // If paused or ended, clear the progress tracker
      lastVideoProgressRef.current = null;
    }

    if (isStalled) {
      // Pause the audio immediately to match the stalled video playhead
      if (!audio.paused) {
        console.log("[AUDIO-SYNC] Video stall detected via playhead monitoring. Pausing audio.");
        audio.pause();
        setIsOnlineLoading(true);
        isVideoStalledDetectionRef.current = true;
      }
      return;
    } else {
      // If we recovered from a detected stall, resume the audio
      if (isVideoStalledDetectionRef.current && audio.paused && !video.paused && !video.ended) {
        console.log("[AUDIO-SYNC] Video stall recovered. Resuming audio.");
        if (Math.abs(video.currentTime - audio.currentTime) > 0.15) {
          audio.currentTime = video.currentTime;
        }
        audio.play().catch(() => { });
        if (bufferStallPlaybackRateRef.current !== null) {
          video.playbackRate = bufferStallPlaybackRateRef.current;
          bufferStallPlaybackRateRef.current = null;
        } else if (video.playbackRate === 0) {
          video.playbackRate = 1;
        }
        setIsOnlineLoading(false);
        isVideoStalledDetectionRef.current = false;
      }
    }

    const drift = video.currentTime - audio.currentTime;
    const absDrift = Math.abs(drift);

    // If audio is buffering or seeking while video is playing:
    // Hold video playhead (rate=0) so video doesn't run ahead leaving audio behind!
    if (isAudioBufferingSeekRef.current || audio.readyState < 2 || audio.seeking) {
      if (!video.paused && !video.ended && bufferStallPlaybackRateRef.current === null && !shakaRef.current) {
        console.log(`[AUDIO-SYNC] Holding video playback (rate=0) while separate audio buffers (readyState=${audio.readyState}, seeking=${audio.seeking})`);
        bufferStallPlaybackRateRef.current = video.playbackRate || 1;
        video.playbackRate = 0;
        setIsOnlineLoading(true);
      }
      return;
    } else if (bufferStallPlaybackRateRef.current !== null && !isAudioSwitchingRef.current) {
      // Audio is ready and no longer buffering: release hold if still held
      video.playbackRate = bufferStallPlaybackRateRef.current;
      bufferStallPlaybackRateRef.current = null;
      setIsOnlineLoading(false);
    }

    // Cooldown check for hard sync: at most one hard seek every 2 seconds unless forced
    const HARD_SYNC_COOLDOWN = 2000;
    const canHardSync = hardSync || (now - lastAudioHardSyncTimeRef.current > HARD_SYNC_COOLDOWN);

    // Soft correction via proportional playback rate nudging for 30-400ms drift
    // Imperceptible to the ear and avoids seek latency completely
    if (absDrift > 0.03 && absDrift < 0.4) {
      audio.playbackRate = Math.max(0.75, Math.min(1.25, video.playbackRate * (1 + drift * 0.5)));
    } else if (absDrift <= 0.03) {
      if (audio.playbackRate !== video.playbackRate) {
        audio.playbackRate = video.playbackRate;
      }
    } else if (absDrift >= 0.4 && canHardSync) {
      console.log(`[AUDIO-SYNC] Hard sync: drift=${drift.toFixed(3)}s (video=${video.currentTime.toFixed(3)}, audio=${audio.currentTime.toFixed(3)})`);
      lastAudioHardSyncTimeRef.current = now;
      audio.currentTime = video.currentTime;
      audio.playbackRate = video.playbackRate;
    }
  }, []);

  useEffect(() => {
    if (audioDriftIntervalRef.current) {
      clearInterval(audioDriftIntervalRef.current);
      audioDriftIntervalRef.current = null;
    }

    if (!audioSrc || !isPlaying) return;

    // Sync more frequently but gently (250ms instead of 500ms)
    audioDriftIntervalRef.current = setInterval(() => {
      syncSeparateAudio();
    }, 250);

    return () => {
      if (audioDriftIntervalRef.current) {
        clearInterval(audioDriftIntervalRef.current);
        audioDriftIntervalRef.current = null;
      }
    };
  }, [audioSrc, isPlaying, syncSeparateAudio]);

  const performRemoteRemuxSeek = useCallback((seekTime: number) => {
    remoteRemuxSeekOffsetRef.current = seekTime;
    setCurrentTime(seekTime);
    setIsOnlineLoading(true);
    setOnlineLoadingText("");
    freezeFrame();
    autoPlayPendingRef.current = true;

    const newSrc = buildRemuxUrl({
      url: remoteRemuxRawUrlRef.current,
      vindex: remoteRemuxVindexRef.current,
      aindex: remoteRemuxAindexRef.current,
      ss: seekTime,
      headers: remoteRemuxHeadersRef.current
    });
    setVideoSrc(newSrc);

    // Subtitle cues are already loaded in state (from initial load).
    // Since currentTime = video.currentTime + seekOffset, the activeCue memo
    // will automatically match the correct cue at the new seek position.
    // We do NOT re-call loadExtractedSubtitle here — it has side effects
    // (disableEmbeddedTracks, caption state changes) that disrupt the display.

    // Update ASS timeOffset for the new seek position.
    if (assInstanceRef.current) {
      assInstanceRef.current.timeOffset = -seekTime + subtitleDelayRef.current;
    }
  }, [freezeFrame]);

  const seekTo = useCallback((time: number) => {
    if (!videoRef.current) return;
    if (isRemoteRemuxRef.current) {
      performRemoteRemuxSeek(time);
    } else {
      videoRef.current.currentTime = time;
      if (audioRef.current && audioSrcRef.current) {
        isAudioBufferingSeekRef.current = true;
        audioRef.current.currentTime = time;
        if (!videoRef.current.paused && !videoRef.current.ended && !shakaRef.current) {
          if (bufferStallPlaybackRateRef.current === null) {
            bufferStallPlaybackRateRef.current = videoRef.current.playbackRate || 1;
            videoRef.current.playbackRate = 0;
            setIsOnlineLoading(true);
          }
        }
      }
    }
  }, [performRemoteRemuxSeek]);

  const goToNextChapter = useCallback(() => {
    if (!chapters.length) return;
    const next = chapters.find((ch) => ch.startTime > currentTime + 0.5);
    if (next) seekTo(next.startTime);
  }, [chapters, currentTime, seekTo]);

  const goToPrevChapter = useCallback(() => {
    if (!chapters.length) return;
    const idx = chapters.findIndex((ch) => currentTime >= ch.startTime && currentTime < ch.endTime);
    if (idx > 0 && currentTime - chapters[idx].startTime < 3) {
      seekTo(chapters[idx - 1].startTime);
    } else if (idx >= 0) {
      seekTo(chapters[idx].startTime);
    } else {
      seekTo(0);
    }
  }, [chapters, currentTime, seekTo]);

  const goToNextPart = useCallback(() => {
    if (!parts.length) return;
    const next = parts.find((p) => p.startTime > currentTime + 0.5);
    if (next) seekTo(next.startTime);
  }, [parts, currentTime, seekTo]);

  const goToPrevPart = useCallback(() => {
    if (!parts.length) return;
    const idx = [...parts].reverse().findIndex((p) => currentTime >= p.startTime);
    const realIdx = idx === -1 ? -1 : parts.length - 1 - idx;
    if (realIdx > 0 && currentTime - parts[realIdx].startTime < 3) {
      seekTo(parts[realIdx - 1].startTime);
    } else if (realIdx >= 0) {
      seekTo(parts[realIdx].startTime);
    } else {
      seekTo(0);
    }
  }, [parts, currentTime, seekTo]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();

      // ── Modifier shortcuts (Ctrl/Cmd + key) ──
      if (e.ctrlKey || e.metaKey) {
        if (k === "o") {
          e.preventDefault();
          setLoaderTab("local");
          setLoaderOnlyPlaylist(false);
          setIsLoaderOpen(true);
          return;
        }
        if (k === "d") {
          e.preventDefault();
          setIsDownloadOpen(prev => !prev);
          return;
        }
        if (k === "e") {
          e.preventDefault();
          setIsEncoderOpen(prev => !prev);
          return;
        }
        if (k === "i" && !e.shiftKey) {
          e.preventDefault();
          setIsMediaDetailsOpen(prev => !prev);
          return;
        }
        if (e.shiftKey && k === "s") {
          e.preventDefault();
          setIsSettingsOpen(prev => !prev);
          return;
        }
        if (k === ",") {
          e.preventDefault();
          setIsPrefsOpen(prev => !prev);
          return;
        }
        return;
      }

      // ── Escape: close panels in priority order, then exit fullscreen ──
      if (k === "escape") {
        if (isPrefsOpen) { setIsPrefsOpen(false); return; }
        if (isSettingsOpen) { setIsSettingsOpen(false); return; }
        if (isEncoderOpen) { setIsEncoderOpen(false); return; }
        if (isDownloadOpen) { setIsDownloadOpen(false); return; }
        if (isLoaderOpen) { setIsLoaderOpen(false); return; }
        if (isMediaDetailsOpen) { setIsMediaDetailsOpen(false); return; }
        if (isFullscreen) { toggleFullscreen(); return; }
        return;
      }

      if (e.altKey) return;
      if (isTypingInEditableField()) return;

      const isShortcut = [" ", "k", "f", "i", "m", "arrowup", "arrowdown", "arrowleft", "arrowright", "l", "j", "g", "h", "v", "a", "backspace", ".", ",", "n", "p"].includes(k)
        || (!isNaN(Number(k)) && e.code.startsWith("Digit"))
        || (e.shiftKey && (e.key === ">" || e.key === "<" || e.key === "." || e.key === ","));

      if (isShortcut && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }

      // ── Subtitle delay ──
      if (k === "g") {
        setSubtitleDelay(prev => {
          const next = prev - 0.25;
          showStatus("sub-delay-left", `Sub Delay: ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
          return next;
        });
        return;
      }

      if (k === "h") {
        setSubtitleDelay(prev => {
          const next = prev + 0.25;
          showStatus("sub-delay-right", `Sub Delay: ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
          return next;
        });
        return;
      }

      // ── Fullscreen ──
      if (k === "f") {
        toggleFullscreen();
        return;
      }

      // ── Mute ──
      if (k === "m") {
        toggleMute();
        showStatus(isMuted ? "volume-2" : "volume-x");
        return;
      }

      // ── Cycle subtitle tracks (V) ──
      if (k === "v") {
        void toggleCaptions();
        return;
      }

      // ── Cycle audio tracks (A) ──
      if (k === "a") {
        if (availableAudioTracks.length > 1) {
          const currentIdx = availableAudioTracks.findIndex(t => String(t.id) === selectedAudioTrackId || t.label === audioTrack);
          const nextIdx = (currentIdx + 1) % availableAudioTracks.length;
          const nextTrack = availableAudioTracks[nextIdx];
          void handleAudioTrackChange(nextTrack.index, nextTrack.label);
        }
        return;
      }

      // ── Reset playback speed (Backspace) ──
      if (k === "backspace") {
        e.preventDefault();
        changeSpeed(1);
        showStatus("gauge", "1x");
        return;
      }

      // ── Volume Up/Down ──
      if (k === "arrowup") {
        e.preventDefault();
        const baseVolume = isMuted ? 0 : volume;
        const newVol = Math.min(1, baseVolume + 0.05);
        applyVolume(newVol);
        showStatus(newVol > 0.5 ? "volume-2" : "volume-1", Math.round(newVol * 100) + "%");
        return;
      }

      if (k === "arrowdown") {
        e.preventDefault();
        const baseVolume = isMuted ? 0 : volume;
        const newVol = Math.max(0, baseVolume - 0.05);
        applyVolume(newVol);
        showStatus(
          newVol === 0 ? "volume-x" : newVol > 0.5 ? "volume-2" : "volume-1",
          Math.round(newVol * 100) + "%"
        );
        return;
      }

      const video = videoRef.current;
      if (!video || !videoSrc) return;

      // ── Play/Pause ──
      if (k === " " || k === "k") {
        e.preventDefault();
        handlePlayPause();

        // ── Picture-in-Picture ──
      } else if (k === "i") {
        togglePip();

        // ── Seek: Shift+Arrow = 30s, plain Arrow/J/L = 5s ──
      } else if (e.shiftKey && k === "arrowright") {
        e.preventDefault();
        if (isRemoteRemuxRef.current) {
          const newTime = Math.min((video.currentTime + remoteRemuxSeekOffsetRef.current) + 30, remoteRemuxDurationRef.current);
          performRemoteRemuxSeek(newTime);
        } else {
          video.currentTime += 30;
        }
        triggerRipple("right");
        showStatus("fast-forward", "+30s");

      } else if (e.shiftKey && k === "arrowleft") {
        e.preventDefault();
        if (isRemoteRemuxRef.current) {
          const newTime = Math.max((video.currentTime + remoteRemuxSeekOffsetRef.current) - 30, 0);
          performRemoteRemuxSeek(newTime);
        } else {
          video.currentTime -= 30;
        }
        triggerRipple("left");
        showStatus("rewind", "-30s");

      } else if (k === "arrowright" || k === "l") {
        const step = Number(localStorage.getItem("pref_seekStep")) || 5;
        if (isRemoteRemuxRef.current) {
          const newTime = Math.min((video.currentTime + remoteRemuxSeekOffsetRef.current) + step, remoteRemuxDurationRef.current);
          performRemoteRemuxSeek(newTime);
        } else {
          video.currentTime += step;
          if (audioRef.current && audioSrcRef.current) {
            isAudioBufferingSeekRef.current = true;
            audioRef.current.currentTime = video.currentTime;
            if (!video.paused && !video.ended && !shakaRef.current) {
              if (bufferStallPlaybackRateRef.current === null) {
                bufferStallPlaybackRateRef.current = video.playbackRate || 1;
                video.playbackRate = 0;
                setIsOnlineLoading(true);
              }
            }
          }
        }
        triggerRipple("right");
      } else if (k === "arrowleft" || k === "j") {
        const step = Number(localStorage.getItem("pref_seekStep")) || 5;
        if (isRemoteRemuxRef.current) {
          const newTime = Math.max((video.currentTime + remoteRemuxSeekOffsetRef.current) - step, 0);
          performRemoteRemuxSeek(newTime);
        } else {
          video.currentTime -= step;
          if (audioRef.current && audioSrcRef.current) {
            isAudioBufferingSeekRef.current = true;
            audioRef.current.currentTime = video.currentTime;
            if (!video.paused && !video.ended && !shakaRef.current) {
              if (bufferStallPlaybackRateRef.current === null) {
                bufferStallPlaybackRateRef.current = video.playbackRate || 1;
                video.playbackRate = 0;
                setIsOnlineLoading(true);
              }
            }
          }
        }
        triggerRipple("left");

        // ── Frame stepping (when paused): . = forward, , = back ──
      } else if (!e.shiftKey && (e.key === "." || k === ".")) {
        if (video.paused) {
          e.preventDefault();
          const frameTime = 1 / 30;  // assume 30fps
          video.currentTime = Math.min(video.currentTime + frameTime, video.duration);
          showStatus("skip-forward", "Frame ->");
        }
      } else if (!e.shiftKey && (e.key === "," || k === ",")) {
        if (video.paused) {
          e.preventDefault();
          const frameTime = 1 / 30;
          video.currentTime = Math.max(video.currentTime - frameTime, 0);
          showStatus("skip-back", "Frame");
        }

        // ── Number keys: jump to percentage ──
      } else if (!isNaN(Number(k)) && e.code.startsWith("Digit")) {
        const targetDur = isRemoteRemuxRef.current ? remoteRemuxDurationRef.current : (duration || 0);
        const targetTime = (parseInt(k) / 10) * targetDur;
        if (isRemoteRemuxRef.current) {
          performRemoteRemuxSeek(targetTime);
        } else {
          video.currentTime = targetTime;
        }
        showStatus("play", k + "0%");

      } else if (k === "pageup" || k === "pagedown") {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          k === "pageup" ? goToPrevPart() : goToNextPart();
          showStatus(k === "pageup" ? "skip-back" : "skip-forward", k === "pageup" ? "Previous Part" : "Next Part");
        } else {
          k === "pageup" ? goToPrevChapter() : goToNextChapter();
          showStatus(k === "pageup" ? "skip-back" : "skip-forward", k === "pageup" ? "Previous Chapter" : "Next Chapter");
        }

        // ── Speed up/down (Shift + > / <) ──
      } else if (e.shiftKey && (e.key === ">" || e.key === ".")) {
        const newSpeed = Math.min(2, playbackSpeed + 0.25);
        changeSpeed(newSpeed);
        showStatus("gauge", newSpeed + "x");
      } else if (e.shiftKey && (e.key === "<" || e.key === ",")) {
        const newSpeed = Math.max(0.25, playbackSpeed - 0.25);
        changeSpeed(newSpeed);
        showStatus("gauge", newSpeed + "x");

        // ── Next / Previous in queue (N / P) ──
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && k === "n") {
        e.preventDefault();
        playNextEntryRef.current();
        showStatus("skip-forward", "Next");
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && k === "p") {
        e.preventDefault();
        playPrevEntryRef.current();
        showStatus("skip-back", "Previous");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isMuted, volume, playbackSpeed, duration, handlePlayPause, applyVolume, videoSrc,
    isSettingsOpen, isEncoderOpen, isDownloadOpen, isLoaderOpen, isMediaDetailsOpen, isFullscreen,
    toggleCaptions, selectedSubtitleId, availableAudioTracks, selectedAudioTrackId, audioTrack,
    chapters, parts, goToNextChapter, goToPrevChapter, goToNextPart, goToPrevPart, openLocalFileDialog]);

  const resetControlsTimer = () => {
    setShowControls(true);
    if (hideControlsTimeout.current) {
      clearTimeout(hideControlsTimeout.current);
      hideControlsTimeout.current = null;
    }
    if (!isPlaying || isSettingsOpen || activeMenu) return;
    hideControlsTimeout.current = setTimeout(() => {
      setShowControls(false);
      hideControlsTimeout.current = null;
    }, 3000);
  };

  const hideControlsNow = () => {
    if (hideControlsTimeout.current) {
      clearTimeout(hideControlsTimeout.current);
      hideControlsTimeout.current = null;
    }
    if (isPlaying && !isSettingsOpen && !activeMenu) {
      setShowControls(false);
    }
  };

  useEffect(() => {
    resetControlsTimer();
    return () => {
      if (hideControlsTimeout.current) {
        clearTimeout(hideControlsTimeout.current);
        hideControlsTimeout.current = null;
      }
    };
  }, [isPlaying, isSettingsOpen, activeMenu]);

  useEffect(() => {
    // Ensure the window is focused on mount so shortcuts work immediately
    window.focus();
  }, []);

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressAreaRef.current || !videoRef.current) return;
    const rect = progressAreaRef.current.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    const effectiveDuration = isRemoteRemuxRef.current ? remoteRemuxDurationRef.current : duration;
    const seekTime = percent * effectiveDuration;

    if (isRemoteRemuxRef.current) {
      performRemoteRemuxSeek(seekTime);
    } else {
      videoRef.current.currentTime = seekTime;
      if (audioRef.current && audioSrcRef.current) {
        isAudioBufferingSeekRef.current = true;
        audioRef.current.currentTime = seekTime;
        if (!videoRef.current.paused && !videoRef.current.ended && !shakaRef.current) {
          if (bufferStallPlaybackRateRef.current === null) {
            bufferStallPlaybackRateRef.current = videoRef.current.playbackRate || 1;
            videoRef.current.playbackRate = 0;
            setIsOnlineLoading(true);
          }
        }
      }
    }
  };

  const handleProgressMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressAreaRef.current || !duration) return;
    const rect = progressAreaRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;

    const time = Math.max(0, Math.min(duration, (x / rect.width) * duration));
    setHoverTime(time);

    const previewWidth = 140;
    const halfWidth = previewWidth / 2;
    let boundedX = x;
    if (boundedX < halfWidth) boundedX = halfWidth;
    if (boundedX > rect.width - halfWidth) boundedX = rect.width - halfWidth;
    setHoverX(boundedX);

    pendingPreviewTimeRef.current = time;
    applyPreviewSeek(time);
  };

  useEffect(() => {
    setPreviewVideoEnabled(canUseDedicatedPreview);
    previewSeekInFlightRef.current = false;
    previewLastAppliedTimeRef.current = null;
    pendingPreviewTimeRef.current = null;
  }, [canUseDedicatedPreview, previewVideoSrc]);

  useEffect(() => {
    console.log("Preview decision:", {
      videoSrc,
      isHlsLikeUrl: isHlsLikeUrl(videoSrc),
      isDashSource,
      isAuthenticatedStream,
      canUseDedicatedPreview,
      previewVideoSrc,
      previewVideoEnabled,
    });

    const existingCanPlayRetryHandler = previewCanPlayRetryHandlerRef.current;
    if (existingCanPlayRetryHandler && previewVideoRef.current) {
      previewVideoRef.current.removeEventListener("canplay", existingCanPlayRetryHandler);
      previewCanPlayRetryHandlerRef.current = null;
    }

    previewSeekInFlightRef.current = false;
    previewLastAppliedTimeRef.current = null;

    const preview = previewVideoRef.current;
    if (!preview || !canUseDedicatedPreview || !previewVideoSrc || !previewVideoEnabled) return;

    const onLoadedMetadata = () => {
      console.log("Preview video metadata loaded, duration:", preview.duration);
      if (pendingPreviewTimeRef.current != null) {
        applyPreviewSeek(pendingPreviewTimeRef.current);
      }
    };

    const onCanPlay = () => {
      if (pendingPreviewTimeRef.current != null) {
        applyPreviewSeek(pendingPreviewTimeRef.current);
      }
    };

    const onSeeked = () => {
      previewSeekInFlightRef.current = false;
      if (pendingPreviewTimeRef.current != null) {
        applyPreviewSeek(pendingPreviewTimeRef.current);
      }
    };

    const onError = (e: Event) => {
      console.error("Preview video error:", e, (e.target as HTMLVideoElement).error);
      previewSeekInFlightRef.current = false;
      setPreviewVideoEnabled(false);
    };

    preview.addEventListener("loadedmetadata", onLoadedMetadata);
    preview.addEventListener("canplay", onCanPlay);
    preview.addEventListener("seeked", onSeeked);
    preview.addEventListener("error", onError);
    preview.load();

    return () => {
      const canPlayRetryHandler = previewCanPlayRetryHandlerRef.current;
      if (canPlayRetryHandler) {
        preview.removeEventListener("canplay", canPlayRetryHandler);
        previewCanPlayRetryHandlerRef.current = null;
      }
      preview.removeEventListener("loadedmetadata", onLoadedMetadata);
      preview.removeEventListener("canplay", onCanPlay);
      preview.removeEventListener("seeked", onSeeked);
      preview.removeEventListener("error", onError);
    };
  }, [previewVideoSrc, canUseDedicatedPreview, previewVideoEnabled, applyPreviewSeek, videoSrc, isAuthenticatedStream]);

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    applyVolume(val);
  };

  function isTypingInEditableField() {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return false;
    if (active.isContentEditable) return true;
    if (active.tagName === "TEXTAREA") return true;
    if (active.tagName !== "INPUT") return false;

    const input = active as HTMLInputElement;
    const type = String(input.type || "text").toLowerCase();
    const textLikeTypes = ["text", "search", "url", "email", "password", "tel", "number"];
    if (!textLikeTypes.includes(type)) return false;
    if (input.readOnly || input.disabled) return false;

    return input.offsetParent !== null;
  }

  const renderStatusIcon = () => {
    const s = statusOverlay;
    if (!s.icon) return null;
    let IconComp: any = RoundedPlay;
    switch (s.icon) {
      case "play":
        IconComp = RoundedPlay;
        break;
      case "pause":
        IconComp = RoundedPause;
        break;
      case "volume-x":
        IconComp = VolumeX;
        break;
      case "volume-1":
        IconComp = Volume1;
        break;
      case "volume-2":
        IconComp = Volume2;
        break;
      case "gauge":
        IconComp = Gauge;
        break;
      case "sub-delay-left":
        IconComp = ArrowLeft;
        break;
      case "sub-delay-right":
        IconComp = ArrowRight;
        break;
      case "audio-track":
        IconComp = AudioLinesIcon;
        break;
      case "subtitles":
        IconComp = ClosedCaptionStatusIcon;
        break;
      case "skip-back":
      case "rewind":
        IconComp = SkipBackStatusIcon;
        break;
      case "skip-forward":
      case "fast-forward":
        IconComp = SkipForwardStatusIcon;
        break;
    }
    return (
      <>
        {IconComp && <IconComp className={s.text ? "mb-1 h-8 w-8" : "h-10 w-10"} />}
        {s.text && <span className="text-lg font-medium text-center whitespace-nowrap">{s.text}</span>}
      </>
    );
  };

  void togglePlay;
  const VolumeIcon = isMuted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  return (
    <>
      <style>{`
        .spinner {
          width: 38px;
          height: 38px;
          animation: rotate 1.8s linear infinite;
        }
        .path {
          fill: none;
          stroke: #ffffff;
          stroke-width: 3.5;
          stroke-linecap: round;
          animation: dash 1.5s cubic-bezier(0.4, 0.0, 0.2, 1) infinite;
        }
        @keyframes rotate {
          100% { transform: rotate(360deg); }
        }
        @keyframes dash {
          0% { stroke-dasharray: 1, 150; stroke-dashoffset: 0; }
          50% { stroke-dasharray: 90, 150; stroke-dashoffset: -35px; }
          100% { stroke-dasharray: 90, 150; stroke-dashoffset: -124px; }
        }
        @media (prefers-reduced-motion: reduce) {
          .spinner {
            animation: rotate 3.6s linear infinite;
          }
          .path {
            animation: none;
            stroke-dasharray: 90, 150;
            stroke-dashoffset: -35px;
          }
        }

        .settings-scroll-area::-webkit-scrollbar {
          width: 8px;
        }
        .settings-scroll-area::-webkit-scrollbar-track {
          background: transparent;
        }
        .settings-scroll-area::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.2);
          border-radius: 10px;
        }
        .settings-scroll-area::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.3);
        }
        .settings-scroll-area {
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 255, 255, 0.2) transparent;
        }
        .submenu-options {
          max-height: 300px;
          overflow-y: auto;
        }
        .settings-pane .settings-scroll-area {
          max-height: 300px;
          overflow-y: auto;
        }

        .libassjs-canvas-parent,
        .JASSUB {
          z-index: 3 !important;
          pointer-events: none !important;
        }
        .libassjs-canvas-parent canvas {
          z-index: 3 !important;
          pointer-events: none !important;
        }
        .subtitle-overlay {
          z-index: 2147483647 !important;
        }
        .settings-menu {
          z-index: 500 !important;
        }
        .video-controls {
          z-index: 600 !important;
        }
        .progress-area,
        .control-bar-content {
          position: relative;
          z-index: 610 !important;
        }
      `}</style>
      <div
        className={`main-wrapper relative flex h-screen w-screen flex-col items-center justify-center bg-black ${isCustomPipActive ? "custom-pip-mode" : ""}`}
        ref={containerRef}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {/* ── Drop Zone Overlay ── */}
        <div
          className={`drop-zone-overlay ${isDragOver ? "active" : ""}`}
        >
          <div className="drop-zone-content">
            <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-white/60"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
            <span className="text-sm font-medium text-white/60 tracking-wide">Drop media file to play</span>
          </div>
        </div>

        <div
          className={`fixed inset-0 z-[900] flex items-center justify-center ${isMediaDetailsOpen ? "pointer-events-auto" : "pointer-events-none"
            }`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${isMediaDetailsOpen
              ? "bg-black/40 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"
              }`}
            onClick={() => setIsMediaDetailsOpen(false)}
          ></div>

          <div
            className={`glass-panel app-modal-window relative z-10 mx-4 flex transform flex-col gap-6 p-6 shadow-xl shadow-black/20 transition-all duration-300 ease-out overflow-hidden ${isMediaDetailsOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"
              }`}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <h3 className="text-lg font-normal text-white flex items-center gap-2">
                <Info className="h-5 w-5" /> Media Information
              </h3>
              <button
                onClick={() => setIsMediaDetailsOpen(false)}
                className="rounded-full p-1 text-white/40 transition-colors hover:bg-white/5 hover:text-white/80"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex flex-col gap-2 overflow-y-auto flex-1 pr-2 custom-scrollbar">
              <div className="flex flex-col gap-3 p-2">
                <div className="flex justify-between items-center gap-4">
                  <span className="text-sm text-white shrink-0">Title</span>
                  <ModalMarqueeTitle text={videoTitle} />
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Type</span>
                  <span className="text-sm text-white/50">{isOnlineVideo ? "Online Stream" : "Local File"}</span>
                </div>
                {isOnlineVideo && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Format</span>
                    <span className="text-sm text-white/50">
                      {streamFormat && streamFormat !== "WEB" ? (
                        (() => {
                          const parts = streamFormat.split(',');
                          const preferred = parts.find(f => f === 'mp4' || f === 'matroska' || f === 'webm') || parts[0];
                          return preferred === 'matroska' ? 'MKV' : preferred.toUpperCase();
                        })()
                      ) : (isHlsSource ? "HLS (.m3u8)" : isDashSource ? "DASH (.mpd)" : (isProbing ? "Probing..." : "-"))}
                    </span>
                  </div>
                )}
                {(!isYoutubeLive && !isHlsSource && !isDashSource && streamFileSize != null && Number(streamFileSize) > 1024) && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">File Size</span>
                    <span className="text-sm text-white/50">
                      {streamFileSize >= 1024 * 1024 * 1024
                        ? (streamFileSize / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
                        : (streamFileSize / (1024 * 1024)).toFixed(2) + ' MB'}
                    </span>
                  </div>
                )}
                {(streamBitrate != null && Number(streamBitrate) >= 1000) && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Bitrate</span>
                    <span className="text-sm text-white/50">
                      {streamBitrate >= 1000 * 1000
                        ? (streamBitrate / (1000 * 1000)).toFixed(2) + ' Mbps'
                        : (streamBitrate / 1000).toFixed(0) + ' Kbps'}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Video Codec</span>
                  <span className="text-sm text-white/50">
                    {streamVideoCodec && streamVideoCodec !== "Unknown"
                      ? streamVideoCodec.toUpperCase()
                      : (isProbing ? "Probing..." : "-")}
                  </span>
                </div>
                {hdrType && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">HDR</span>
                    <span className="text-sm" style={{ color: hdrType === 'Dolby Vision' ? '#d4af37' : hdrType === 'HDR10' ? '#00bfff' : hdrType === 'HLG' ? '#7fdbca' : 'rgba(255,255,255,0.5)' }}>
                      {hdrType}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Audio Codec</span>
                  <span className="text-sm text-white/50">
                    {streamAudioCodec && streamAudioCodec !== "Unknown"
                      ? streamAudioCodec.toUpperCase()
                      : (isProbing ? "Probing..." : "-")}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Resolution</span>
                  <span className="text-sm text-white/50">
                    {videoRef.current?.videoWidth || 0} x {videoRef.current?.videoHeight || 0}
                  </span>
                </div>
                <FrameRateRow videoRef={videoRef} streamFps={streamFps} />

                {isYoutubeLive && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Live Latency</span>
                    <span className="text-sm text-white/50">
                      {shakaStats?.liveLatency != null
                        ? `${shakaStats.liveLatency.toFixed(1)} s`
                        : '-'}
                    </span>
                  </div>
                )}

                {(activeEngineRef.current === 'shaka') && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Buffer Health</span>
                    <span className="text-sm text-white/50">
                      {(() => {
                        if (!videoRef.current) return '-';
                        const buf = videoRef.current.buffered;
                        const curr = videoRef.current.currentTime;
                        if (buf.length > 0) {
                          let health = 0;
                          for (let i = 0; i < buf.length; i++) {
                            if (curr >= buf.start(i) && curr <= buf.end(i) + 0.1) {
                              health = Math.max(0, buf.end(i) - curr);
                              break;
                            }
                          }
                          return health.toFixed(1) + ' s';
                        }
                        return '0.0 s';
                      })()}
                    </span>
                  </div>
                )}

                {!isYoutubeLive && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Duration</span>
                    <span className="text-sm text-white/50">
                      {formatTime(videoRef.current?.duration || 0)}
                    </span>
                  </div>
                )}
                {(!isYoutubeLive && isOnlineVideo && qualityOptions.length > 1) && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Video Qualities</span>
                    <span className="text-sm text-white/50">{qualityOptions.length}</span>
                  </div>
                )}
                {!isYoutubeLive && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Audio Tracks</span>
                    <span className="text-sm text-white/50">{availableAudioTracks.length || 1} Tracks</span>
                  </div>
                )}
                {!isYoutubeLive && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Subtitles</span>
                    <span className="text-sm text-white/50">{availableTextTracks.length} Tracks</span>
                  </div>
                )}
                <div className="flex flex-col gap-1 mt-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-white">Source URL</span>
                    {(() => {
                      const currentSourceUrl = (isOnlineVideo && loadedUrlInputRef.current)
                        ? loadedUrlInputRef.current
                        : (videoSrc ? decodeURIComponent(videoSrc) : "");
                      if (!currentSourceUrl || currentSourceUrl === "No active source") return null;
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(currentSourceUrl);
                            setIsSourceUrlCopied(true);
                            setTimeout(() => setIsSourceUrlCopied(false), 2000);
                          }}
                          className="p-1 rounded text-white/50 hover:text-white transition-colors flex items-center justify-center active:scale-90 cursor-pointer"
                          title="Copy Source URL"
                        >
                          {isSourceUrlCopied ? (
                            <Check className="w-3.5 h-3.5 text-white" />
                          ) : (
                            <CopyIcon className="w-3.5 h-3.5" />
                          )}
                        </button>
                      );
                    })()}
                  </div>
                  <p className="text-xs text-white/50 break-all select-all font-mono leading-relaxed mt-1">
                    {(isOnlineVideo && loadedUrlInputRef.current)
                      ? loadedUrlInputRef.current
                      : (videoSrc ? decodeURIComponent(videoSrc) : "No active source")}
                  </p>
                </div>

                {!isProbing && isOnlineVideo && (!streamVideoCodec || streamVideoCodec === "Unknown") && (!streamFormat || streamFormat === "WEB" || streamFormat === "Unknown") && (
                  <div className="mt-3 mb-1 flex items-center gap-2">
                    <Info className="w-3.5 h-3.5 shrink-0 text-white/40" />
                    <span className="text-[11px] text-white/40 italic">
                      Some detailed media information could not be fetched due to network timeout or server restrictions.
                    </span>
                  </div>
                )}


                {/* ── Shaka Playback Stats (HLS / DASH streams only) ── */}
                {shakaStats && activeEngineRef.current === 'shaka' && !isDemuxedLocalFile && !videoSrc.startsWith('file://') && !videoSrc.startsWith('safe-file://') && !currentLocalFilePath && (
                  <>
                    <div className="border-t border-white/10 mt-2 pt-3">
                      <span className="text-xs font-medium text-white/60 uppercase tracking-wider">Playback Stats</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Est. Bandwidth</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.estimatedBandwidth >= 1_000_000
                          ? (shakaStats.estimatedBandwidth / 1_000_000).toFixed(2) + ' Mbps'
                          : (shakaStats.estimatedBandwidth / 1_000).toFixed(0) + ' Kbps'}
                      </span>
                    </div>
                    {shakaStats.width > 0 && shakaStats.height > 0 && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Optimal Res</span>
                        <span className="text-sm text-white/50">{shakaStats.width}x{shakaStats.height}</span>
                      </div>
                    )}
                    {shakaStats._nativeWidth > 0 && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Viewport / Frames</span>
                        <span className="text-sm text-white/50">{shakaStats._nativeWidth}x{shakaStats._nativeHeight}</span>
                      </div>
                    )}
                    {(shakaStats._videoCodec || shakaStats._audioCodec) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Codecs</span>
                        <span className="text-sm text-white/50 truncate max-w-[200px] text-right" title={`${shakaStats._videoCodec || ''} / ${shakaStats._audioCodec || ''}`}>
                          {shakaStats._videoCodec || 'Unknown'} / {shakaStats._audioCodec ? shakaStats._audioCodec.split('.')[0] : 'Unknown'}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Volume</span>
                      <span className="text-sm text-white/50">{Math.round((shakaStats._volume ?? 1) * 100)}%</span>
                    </div>
                    {(shakaStats.streamBandwidth != null && shakaStats.streamBandwidth > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Stream Bandwidth</span>
                        <span className="text-sm text-white/50">
                          {shakaStats.streamBandwidth >= 1_000_000
                            ? (shakaStats.streamBandwidth / 1_000_000).toFixed(2) + ' Mbps'
                            : (shakaStats.streamBandwidth / 1_000).toFixed(0) + ' Kbps'}
                        </span>
                      </div>
                    )}
                    {(shakaStats.loadLatency != null && shakaStats.loadLatency > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Load Latency</span>
                        <span className="text-sm text-white/50">{(shakaStats.loadLatency * 1000).toFixed(0)} ms</span>
                      </div>
                    )}
                    {(shakaStats.bufferingTime != null && shakaStats.bufferingTime > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Buffering Time</span>
                        <span className="text-sm text-white/50">{shakaStats.bufferingTime.toFixed(1)}s</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Decoded Frames</span>
                      <span className="text-sm text-white/50">{shakaStats.decodedFrames ?? 0}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Dropped Frames</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.droppedFrames ?? 0}
                        {shakaStats.decodedFrames > 0 && (
                          <span className="text-white/30 ml-1">
                            ({((shakaStats.droppedFrames / shakaStats.decodedFrames) * 100).toFixed(1)}%)
                          </span>
                        )}
                      </span>
                    </div>
                    {(shakaStats.stallsDetected != null && shakaStats.stallsDetected > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Stalls</span>
                        <span className="text-sm text-white/50">{shakaStats.stallsDetected}</span>
                      </div>
                    )}
                    {(shakaStats.gapsJumped != null && shakaStats.gapsJumped > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Gaps Jumped</span>
                        <span className="text-sm text-white/50">{shakaStats.gapsJumped}</span>
                      </div>
                    )}
                    {(shakaStats.liveLatency != null && shakaStats.liveLatency > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-sm text-white">Live Latency</span>
                        <span className="text-sm text-white/50">{shakaStats.liveLatency.toFixed(1)}s</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        <div
          className={`fixed inset-0 z-[900] flex items-center justify-center ${isLoaderOpen ? "pointer-events-auto" : "pointer-events-none"
            }`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${isLoaderOpen
              ? "bg-black/40 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"
              }`}
            onClick={() => setIsLoaderOpen(false)}
          ></div>

          <div
            className={`glass-panel app-modal-window relative z-10 mx-4 flex transform flex-col p-6 shadow-xl shadow-black/20 transition-all duration-300 ease-out ${isLoaderOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"
              }`}
          >
            {/* ── Animated Header and Tabs ── */}
            <div
              className={`flex flex-col transition-all duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] overflow-hidden origin-top ${(loaderTab === "playlist" && activePlaylistId)
                ? "max-h-0 opacity-0 transform -translate-y-4 pointer-events-none mb-0 gap-0"
                : `max-h-[150px] opacity-100 transform translate-y-0 ${loaderOnlyPlaylist ? "mb-4 gap-4" : "mb-6 gap-6"}`
                }`}
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-4">
                <h3 className="text-lg font-medium text-white/80">{loaderOnlyPlaylist ? "Playlists" : "Open Media"}</h3>
                <button
                  onClick={() => setIsLoaderOpen(false)}
                  className="rounded-full p-1 text-white/40 transition-colors hover:bg-white/5 hover:text-white/80"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {!loaderOnlyPlaylist && (
                <div className="dl-tabs" ref={(el) => {
                  if (!el) return;
                  const activeBtn = el.querySelector('.dl-tab.active') as HTMLElement;
                  const indicator = el.querySelector('.dl-tab-indicator') as HTMLElement;
                  if (activeBtn && indicator) {
                    indicator.style.left = `${activeBtn.offsetLeft}px`;
                    indicator.style.width = `${activeBtn.offsetWidth}px`;
                  }
                }}>
                  <button className={`dl-tab ${loaderTab === "local" ? "active" : ""}`} onClick={() => setLoaderTab("local")}>Local Media</button>
                  <button className={`dl-tab ${loaderTab === "online" ? "active" : ""}`} onClick={() => setLoaderTab("online")}>Online Stream</button>
                  <button className={`dl-tab ${loaderTab === "playlist" ? "active" : ""}`} onClick={() => { setLoaderTab("playlist"); setPlImportMode(false); }}>Playlist</button>
                  <div className="dl-tab-indicator" />
                </div>
              )}
            </div>

            {/* ── Content area ── */}
            <div className={`dl-content ${(loaderTab === "playlist" && activePlaylistId) ? '!pt-0 !px-0' : ''}`}>
              {loaderTab === "local" && (
                <div className="w-[72%] mx-auto flex flex-col gap-4 pt-4 pb-8">
                  <span className="text-sm font-medium text-white/60">Local File</span>
                  <button
                    onClick={() => { void openLocalFileDialog(); }}
                    className="bg-white/[0.03] border border-white/5 rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-normal text-white/70 transition-all hover:bg-white/10 cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Browse files
                  </button>

                  {/* ── paste path directly ── */}
                  <div className="flex items-center gap-2 text-white/20 text-xs">
                    <div className="flex-1 h-px bg-white/10" />
                    <span>or paste path</span>
                    <div className="flex-1 h-px bg-white/10" />
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      ref={localPathInputRef}
                      value={localPathInput}
                      onChange={e => setLocalPathInput(e.target.value)}
                      onKeyDown={async e => {
                        if (e.key === 'Enter' && localPathInput.trim()) {
                          const p = localPathInput.trim().replace(/^["']|["']$/g, '');
                          const ext = p.toLowerCase().slice(p.lastIndexOf('.'));
                          setIsLoaderOpen(false);
                          setLocalPathInput('');
                          if (ext === '.m3u' || ext === '.m3u8') {
                            try {
                              const electronApi = getElectronApi();
                              if (electronApi) {
                                await authorizeUserLocalPath(p);
                              }
                              const text = electronApi?.ipcRenderer?.invoke
                                ? await electronApi.ipcRenderer.invoke('read-file-text', p)
                                : null;
                              if (text && text.trimStart().startsWith('#EXTM3U') && !text.includes('#EXT-X-TARGETDURATION') && !text.includes('#EXT-X-STREAM-INF')) {
                                const name = p.replace(/\\/g, '/').split('/').pop()?.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
                                const { entries, groups } = parseM3U(text, name);
                                const pl: Playlist = { id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, source: 'local', sourceUrl: p, entries, groups, lastUpdated: Date.now(), autoRefresh: false };
                                persistPlaylists([...playlists, pl]);
                                setActivePlaylistId(pl.id);
                                setLoaderTab('playlist');
                                setLoaderOnlyPlaylist(false);
                                setIsLoaderOpen(true);
                                return;
                              }
                            } catch (err) { console.error('[PLAYLIST] paste-path M3U parse failed', err); }
                          }
                          const fileName = p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Local Video';
                          await loadLocalFileSource({ fileName, filePath: p, file: null });
                        }
                      }}
                      placeholder="C:\Videos\movie.mkv  or  /home/user/video.mp4"
                      className="bg-white/[0.03] border border-white/5 rounded-lg flex-1 px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                    />
                    <button
                      onClick={async () => {
                        if (!localPathInput.trim()) return;
                        const p = localPathInput.trim().replace(/^["']|["']$/g, '');
                        const ext = p.toLowerCase().slice(p.lastIndexOf('.'));
                        setIsLoaderOpen(false);
                        setLocalPathInput('');
                        if (ext === '.m3u' || ext === '.m3u8') {
                          try {
                            const electronApi = getElectronApi();
                            if (electronApi) {
                              await authorizeUserLocalPath(p);
                            }
                            const text = electronApi?.ipcRenderer?.invoke
                              ? await electronApi.ipcRenderer.invoke('read-file-text', p)
                              : null;
                            if (text && text.trimStart().startsWith('#EXTM3U') && !text.includes('#EXT-X-TARGETDURATION') && !text.includes('#EXT-X-STREAM-INF')) {
                              const name = p.replace(/\\/g, '/').split('/').pop()?.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
                              const { entries, groups } = parseM3U(text, name);
                              const pl: Playlist = { id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name, source: 'local', sourceUrl: p, entries, groups, lastUpdated: Date.now(), autoRefresh: false };
                              persistPlaylists([...playlists, pl]);
                              setActivePlaylistId(pl.id);
                              setLoaderTab('playlist');
                              setLoaderOnlyPlaylist(false);
                              setIsLoaderOpen(true);
                              return;
                            }
                          } catch (err) { console.error('[PLAYLIST] paste-path M3U parse failed', err); }
                        }
                        const fileName = p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Local Video';
                        await loadLocalFileSource({ fileName, filePath: p, file: null });
                      }}
                      className="bg-white/[0.03] border border-white/5 rounded-lg px-5 py-2 text-sm text-white/70 hover:bg-white/10 transition-all cursor-pointer"
                    >
                      Load
                    </button>
                  </div>
                </div>
              )}

              {loaderTab === "online" && (
                <div className="dl-scroll-area">
                  <div className="w-[72%] mx-auto flex flex-col gap-4 pt-1 pb-8">
                    <div className="flex flex-col gap-2">
                      <span className="text-sm font-medium text-white/60">Online Video URL</span>
                      <input
                        type="text"
                        ref={urlInputRef}
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void submitUrlInput();
                          }
                        }}
                        placeholder="https://example.com/video.mp4"
                        className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <span className="text-sm font-medium text-white/60">Custom Referer (Optional)</span>
                      <input
                        type="text"
                        value={refererInput}
                        onChange={(e) => setRefererInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void submitUrlInput();
                          }
                        }}
                        placeholder="https://example.com"
                        className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                      />
                    </div>

                    {/* ── Advanced Options Toggle ── */}
                    <button
                      onClick={() => setAdvancedStreamOpen(prev => !prev)}
                      className="flex items-center gap-2 text-xs font-medium text-white/40 hover:text-white/60 transition-colors cursor-pointer self-start"
                    >
                      <motion.span
                        animate={{ rotate: advancedStreamOpen ? 180 : 0 }}
                        transition={{ duration: 0.2, ease: "easeOut" }}
                        className="flex items-center"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </motion.span>
                      Advanced Options
                    </button>

                    <AnimatePresence initial={false}>
                      {advancedStreamOpen && (
                        <motion.div
                          key="advanced-opts"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
                          className="overflow-hidden"
                        >
                          <div className="flex flex-col gap-4 pb-1">
                            {/* Cookie */}
                            <div className="flex flex-col gap-1.5">
                              <span className="text-xs font-medium text-white/40">Cookie</span>
                              <input
                                type="text"
                                value={cookieInput}
                                onChange={(e) => setCookieInput(e.target.value)}
                                placeholder="session_id=abc123; token=xyz"
                                className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                              />
                            </div>

                            {/* Origin */}
                            <div className="flex flex-col gap-1.5">
                              <span className="text-xs font-medium text-white/40">Origin</span>
                              <input
                                type="text"
                                value={originInput}
                                onChange={(e) => setOriginInput(e.target.value)}
                                placeholder="https://example.com"
                                className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                              />
                            </div>

                            {/* User-Agent */}
                            <div className="flex flex-col gap-1.5">
                              <span className="text-xs font-medium text-white/40">User-Agent</span>
                              <CustomSelect
                                value={userAgentPreset}
                                onChange={setUserAgentPreset}
                                options={[
                                  { label: 'Default', value: 'default' },
                                  { label: 'Chrome', value: 'chrome' },
                                  { label: 'Firefox', value: 'firefox' },
                                  { label: 'Safari', value: 'safari' },
                                  { label: 'Edge', value: 'edge' },
                                  { label: 'Android', value: 'android' },
                                  { label: 'iPhone', value: 'iphone' }
                                ]}
                              />
                            </div>

                            {/* DRM Scheme */}
                            <div className="flex flex-col gap-1.5">
                              <span className="text-xs font-medium text-white/40">DRM Scheme</span>
                              <CustomSelect
                                value={drmScheme}
                                onChange={(v) => setDrmScheme(v as "none" | "clearkey" | "widevine")}
                                options={[
                                  { label: 'None', value: 'none' },
                                  { label: 'ClearKey', value: 'clearkey' },
                                  { label: 'Widevine', value: 'widevine' }
                                ]}
                              />
                            </div>

                            {/* ClearKey Input - shown when clearkey selected */}
                            <AnimatePresence initial={false}>
                              {drmScheme === "clearkey" && (
                                <motion.div
                                  key="clearkey-input"
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: "auto", opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                  className="overflow-hidden"
                                >
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-xs font-medium text-white/40">ClearKey (kid:key)</span>
                                    <input
                                      type="text"
                                      value={clearKeyInput}
                                      onChange={(e) => setClearKeyInput(e.target.value)}
                                      placeholder="kid1:key1,kid2:key2"
                                      className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                                    />
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>

                            {/* Widevine License URL - shown when widevine selected */}
                            <AnimatePresence initial={false}>
                              {drmScheme === "widevine" && (
                                <motion.div
                                  key="widevine-input"
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: "auto", opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                                  className="overflow-hidden"
                                >
                                  <div className="flex flex-col gap-1.5">
                                    <span className="text-xs font-medium text-white/40">License URL</span>
                                    <input
                                      type="text"
                                      value={drmLicenseUrl}
                                      onChange={(e) => setDrmLicenseUrl(e.target.value)}
                                      placeholder="https://license-server.example.com/wv"
                                      className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                                    />
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Load Button */}
                    <div className="flex justify-end">
                      <button
                        onClick={() => {
                          void submitUrlInput();
                        }}
                        disabled={isProbingUrl}
                        className="bg-white/[0.03] border border-white/5 rounded-lg px-6 py-2.5 text-sm font-normal text-white/70 transition-all hover:bg-white/10 disabled:opacity-50 flex items-center justify-center min-w-[80px] cursor-pointer"
                      >
                        {isProbingUrl ? <LoaderCircleIcon size={16} className="text-white/50" /> : "Load"}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ── Playlist tab ── */}
              {loaderTab === "playlist" && (
                <div className="flex flex-col gap-0 h-full overflow-hidden">
                  <AnimatePresence mode="wait" initial={false}>
                    {!activePlaylistId ? (
                      /* ── Playlist Manager View ── */
                      <motion.div
                        key="manager"
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: -10 }}
                        transition={{ duration: 0.15, ease: "easeOut" }}
                        className="w-[72%] mx-auto flex flex-col gap-4 h-full pt-4 pb-8"
                      >
                        <AnimatePresence mode="wait" initial={false}>
                          {!plImportMode ? (
                            <motion.div
                              key="list"
                              initial={{ opacity: 0, scale: 0.97 }}
                              animate={{ opacity: 1, scale: 1 }}
                              exit={{ opacity: 0, scale: 0.97 }}
                              transition={{ duration: 0.15, ease: "easeOut" }}
                              className="flex flex-col gap-3 h-full"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-white/60">My Playlists</span>
                                <button
                                  onClick={() => setPlImportMode(true)}
                                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-white/60 hover:text-white bg-white/5 hover:bg-white/10 rounded-full transition-colors border-none cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" /> Import
                                </button>
                              </div>

                              {playlists.length === 0 ? (
                                <div className="flex flex-col items-center justify-center py-12 gap-3">
                                  <ListVideo className="w-8 h-8 text-white/10" />
                                  <span className="text-xs text-white/25">No playlists yet</span>
                                  <button
                                    onClick={() => setPlImportMode(true)}
                                    className="mt-2 px-4 py-2 text-xs text-white/50 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors border-none cursor-pointer"
                                  >
                                    Import your first playlist
                                  </button>
                                </div>
                              ) : (
                                <div className="pl-scroll-area" style={{ maxHeight: '340px', overflowY: 'auto' }}>
                                  {playlists.map(pl => (
                                    <div
                                      key={pl.id}
                                      className="pl-card"
                                      onClick={() => { setActivePlaylistId(pl.id); setPlSearchQuery(''); setPlGroupFilter('all'); setPlSortMode('original'); setPlShowFavoritesOnly(false); }}
                                    >
                                      <div className="flex items-center gap-3 min-w-0 flex-1">
                                        <div className="w-9 h-9 rounded-lg bg-white/5 flex items-center justify-center flex-shrink-0">
                                          <ListVideo className="w-4 h-4 text-white/30" />
                                        </div>
                                        <div className="flex flex-col min-w-0 flex-1">
                                          {plListRenamingId === pl.id ? (
                                            <input
                                              autoFocus
                                              defaultValue={pl.name}
                                              onClick={e => e.stopPropagation()}
                                              onBlur={e => renamePlaylist(pl.id, e.target.value)}
                                              onKeyDown={e => {
                                                if (e.key === 'Enter') renamePlaylist(pl.id, (e.target as HTMLInputElement).value);
                                                if (e.key === 'Escape') setPlListRenamingId(null);
                                              }}
                                              className="bg-black/40 border border-white/20 rounded px-2 py-0.5 text-sm text-white focus:outline-none focus:border-white/40 w-full"
                                            />
                                          ) : (
                                            <span className="text-sm text-white/90 truncate">{pl.name}</span>
                                          )}
                                          <div className="flex items-center gap-2 mt-0.5">
                                            <span className="text-[10px] text-white/30">{pl.entries.filter(e => !e.isHidden).length} items</span>
                                            <span className="text-[10px] text-white/20">&middot;</span>
                                            <span className="text-[10px] text-white/30 uppercase">{pl.source}</span>
                                            {pl.autoRefresh && <span className="text-[10px] text-white/20">&middot; Auto-refresh</span>}
                                          </div>
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-1 flex-shrink-0" onClick={e => e.stopPropagation()}>
                                        <button
                                          className="p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                                          title="Rename Playlist"
                                          onClick={(e) => { e.stopPropagation(); setPlListRenamingId(pl.id); }}
                                        >
                                          <Edit3 className="w-3.5 h-3.5" />
                                        </button>
                                        {pl.source === 'remote' && (
                                          <button
                                            className={`p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer ${pl.autoRefresh ? 'text-white/40' : ''}`}
                                            title={pl.autoRefresh ? 'Auto-refresh ON' : 'Auto-refresh OFF'}
                                            onClick={() => togglePlaylistAutoRefresh(pl.id)}
                                          >
                                            <RefreshCw className={`w-3.5 h-3.5 ${pl.autoRefresh ? 'text-white/50' : ''}`} />
                                          </button>
                                        )}
                                        <button
                                          className="p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                                          title="Delete Playlist"
                                          onClick={() => deletePlaylist(pl.id)}
                                        >
                                          <X className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </motion.div>
                          ) : (
                            /* ── Import Mode ── */
                            <motion.div
                              key="import"
                              initial={{ opacity: 0, scale: 0.97 }}
                              animate={{ opacity: 1, scale: 1 }}
                              exit={{ opacity: 0, scale: 0.97 }}
                              transition={{ duration: 0.15, ease: "easeOut" }}
                              className="flex flex-col gap-4"
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-sm font-medium text-white/60">Import Playlist</span>
                                <button
                                  onClick={() => { setPlImportMode(false); setPlImportUrl(''); }}
                                  className="p-1 rounded-full text-white/40 hover:text-white/80 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>

                              <button
                                onClick={() => void importPlaylistFromFile()}
                                className="bg-white/[0.03] border border-white/5 rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-normal text-white/70 transition-all hover:bg-white/10 cursor-pointer"
                              >
                                <FilePlus2 className="h-4 w-4" />
                                Browse .m3u / .m3u8 file
                              </button>

                              <div className="flex items-center gap-2 text-white/20 text-xs">
                                <div className="flex-1 h-px bg-white/10" />
                                <span>or paste URL</span>
                                <div className="flex-1 h-px bg-white/10" />
                              </div>

                              <div className="flex gap-2">
                                <input
                                  type="text"
                                  value={plImportUrl}
                                  onChange={e => setPlImportUrl(e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') void importPlaylistFromUrl(plImportUrl); }}
                                  placeholder="https://example.com/playlist.m3u"
                                  className="bg-white/[0.03] border border-white/5 rounded-lg flex-1 px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                                />
                                <button
                                  onClick={() => void importPlaylistFromUrl(plImportUrl)}
                                  disabled={plRefreshing || !plImportUrl.trim()}
                                  className="bg-white/[0.03] border border-white/5 rounded-lg px-5 py-2 text-sm text-white/70 hover:bg-white/10 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-default"
                                >
                                  {plRefreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Load'}
                                </button>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    ) : (
                      /* ── Playlist Detail View ── */
                      (() => {
                        const pl = playlists.find(p => p.id === activePlaylistId);
                        if (!pl) { setActivePlaylistId(null); return null; }

                        // Filter & sort entries
                        let filtered = pl.entries.filter(e => !e.isHidden);
                        if (plShowFavoritesOnly) filtered = filtered.filter(e => e.isFavorite);
                        if (plGroupFilter !== 'all') filtered = filtered.filter(e => e.group === plGroupFilter);
                        if (plSearchQuery) {
                          const q = plSearchQuery.toLowerCase();
                          filtered = filtered.filter(e => e.name.toLowerCase().includes(q) || e.group.toLowerCase().includes(q));
                        }
                        if (plSortMode === 'az') filtered.sort((a, b) => a.name.localeCompare(b.name));
                        else if (plSortMode === 'za') filtered.sort((a, b) => b.name.localeCompare(a.name));
                        else if (plSortMode === 'duration') filtered.sort((a, b) => b.duration - a.duration);

                        const visibleEntries = filtered.slice(0, plVisibleCount);
                        const hasMore = filtered.length > plVisibleCount;

                        return (
                          <motion.div
                            key="active"
                            initial={{ opacity: 0, x: 10 }}
                            animate={{ opacity: 1, x: 0 }}
                            exit={{ opacity: 0, x: 10 }}
                            transition={{ duration: 0.15, ease: "easeOut" }}
                            className="flex flex-col gap-2 h-full overflow-hidden"
                          >
                            {/* Top bar */}
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => setActivePlaylistId(null)}
                                className="p-1 rounded-full text-white/40 hover:text-white/80 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer flex-shrink-0"
                              >
                                <ArrowLeft className="w-4 h-4" />
                              </button>
                              <div className="flex flex-col min-w-0 flex-1">
                                <span className="text-sm text-white/80 font-medium truncate">{pl.name}</span>
                                <span className="text-[10px] text-white/30">{filtered.length} / {pl.entries.filter(e => !e.isHidden).length} items</span>
                              </div>
                              <div className="relative flex items-center bg-white/5 rounded-full px-2.5 py-1 border border-white/5 w-44">
                                <Search className="w-3 h-3 text-white/30 mr-1.5 flex-shrink-0" />
                                <input
                                  type="text"
                                  value={plSearchQuery}
                                  onChange={(e) => setPlSearchQuery(e.target.value)}
                                  placeholder="Search playlist..."
                                  className="bg-transparent border-none outline-none text-[11px] text-white/80 placeholder-white/25 w-full"
                                />
                                {plSearchQuery && (
                                  <button
                                    onClick={() => setPlSearchQuery('')}
                                    className="text-white/30 hover:text-white/70 border-none bg-transparent cursor-pointer p-0 ml-1"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                              <button
                                onClick={() => refreshPlaylist(pl.id)}
                                disabled={plRefreshing}
                                title="Refresh playlist"
                                className="p-1.5 rounded-full text-white/40 hover:text-white/80 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer flex-shrink-0 disabled:opacity-40"
                              >
                                <RotateCcw className={`w-3.5 h-3.5 ${plRefreshing ? 'animate-spin' : ''}`} />
                              </button>
                            </div>

                            {/* Group filter, favorites & sort bar */}
                            <div className="flex items-center gap-2">
                              <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar">
                                <button
                                  className={`px-2.5 py-1 rounded-full text-[10px] whitespace-nowrap transition-colors border-none cursor-pointer ${plGroupFilter === 'all' ? 'bg-white/15 text-white' : 'bg-white/5 text-white/40 hover:bg-white/10 hover:text-white/60'}`}
                                  onClick={() => setPlGroupFilter('all')}
                                >
                                  All
                                </button>
                                {pl.groups.map(g => (
                                  <button
                                    key={g}
                                    className={`px-2.5 py-1 rounded-full text-[10px] whitespace-nowrap transition-colors border-none cursor-pointer ${plGroupFilter === g ? 'bg-white/15 text-white' : 'bg-white/5 text-white/40 hover:bg-white/10 hover:text-white/60'}`}
                                    onClick={() => setPlGroupFilter(g)}
                                  >
                                    {g}
                                  </button>
                                ))}
                              </div>

                              {/* Favorites toggle */}
                              <button
                                className={`p-1.5 rounded-full transition-colors border-none cursor-pointer ${plShowFavoritesOnly ? 'bg-white/15 text-yellow-400' : 'bg-white/5 text-white/30 hover:text-white/60'}`}
                                onClick={() => setPlShowFavoritesOnly(!plShowFavoritesOnly)}
                                title="Show favorites only"
                              >
                                {plShowFavoritesOnly ? <StarFilled className="w-3 h-3" /> : <Star className="w-3 h-3" />}
                              </button>

                              {/* Sort dropdown */}
                              <CustomSelect
                                value={plSortMode}
                                onChange={(v) => setPlSortMode(v)}
                                triggerClassName="bg-white/5 text-white/50 text-[10px] rounded-full px-2.5 py-1 flex items-center gap-1.5 transition-colors hover:text-white/80 hover:bg-white/10"
                                options={[
                                  { label: 'Original', value: 'original' },
                                  { label: 'A → Z', value: 'az' },
                                  { label: 'Z → A', value: 'za' },
                                  { label: 'Duration', value: 'duration' }
                                ]}
                              />
                            </div>

                            {/* Entry list */}
                            <div className="pl-scroll-area flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4 p-2" ref={plScrollRef} style={{ minHeight: 0, alignContent: "start" }}>
                              {visibleEntries.length === 0 ? (
                                <div className="flex flex-col items-center justify-center py-12 gap-2 col-span-full">
                                  <Search className="w-6 h-6 text-white/10" />
                                  <span className="text-xs text-white/25">{plSearchQuery ? 'No matches found' : 'No entries'}</span>
                                </div>
                              ) : (
                                visibleEntries.map((entry, idx) => (
                                  <div
                                    key={entry.id}
                                    className={`pl-entry group ${plPlayingEntryId === entry.id ? 'playing' : ''} ${plDragOverId === entry.id ? 'drag-over' : ''}`}
                                    style={{ animationDelay: `${Math.min(idx, 20) * 15}ms` }}
                                    draggable
                                    onDragStart={e => { e.dataTransfer.setData('text/plain', entry.id); e.dataTransfer.effectAllowed = 'move'; }}
                                    onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setPlDragOverId(entry.id); }}
                                    onDragLeave={() => setPlDragOverId(null)}
                                    onDrop={e => { e.preventDefault(); const fromId = e.dataTransfer.getData('text/plain'); if (fromId && fromId !== entry.id) reorderPlaylistEntries(pl.id, fromId, entry.id); }}
                                    onClick={() => playPlaylistEntry(entry)}
                                  >
                                    {/* Drag handle */}
                                    <div className="pl-drag-handle absolute top-2 left-2 z-10" onMouseDown={e => e.stopPropagation()}>
                                      <GripVertical className="w-4 h-4" />
                                    </div>

                                    {/* Logo */}
                                    <div className="pl-logo-square flex-shrink-0 relative w-16 h-16 rounded-xl overflow-hidden flex items-center justify-center mb-3 transition-transform duration-300 group-hover:scale-105">
                                      <PlaylistEntryLogo logo={entry.logo} />
                                    </div>

                                    {/* Info */}
                                    <div className="flex flex-col min-w-0 w-full flex-1 gap-1.5 items-center text-center overflow-hidden">
                                      {plEditingEntryId === entry.id ? (
                                        <input
                                          autoFocus
                                          defaultValue={entry.name}
                                          className="bg-white/10 text-white text-xs rounded px-1.5 py-0.5 outline-none border border-white/20 w-full text-center"
                                          onBlur={e => renamePlaylistEntry(pl.id, entry.id, e.target.value)}
                                          onKeyDown={e => { if (e.key === 'Enter') renamePlaylistEntry(pl.id, entry.id, (e.target as HTMLInputElement).value); if (e.key === 'Escape') setPlEditingEntryId(null); }}
                                          onClick={e => e.stopPropagation()}
                                        />
                                      ) : (
                                        <PlCardMarquee text={entry.name} className="w-full" textClassName="text-xs font-medium text-white/90 leading-tight w-full" />
                                      )}
                                      <div className="flex items-center gap-1.5 justify-center flex-nowrap w-full overflow-hidden">
                                        {entry.group && (
                                          <PlCardMarquee
                                            text={entry.group}
                                            className="max-w-[60px] flex-shrink-0"
                                            textClassName="text-[10px] text-white/50 uppercase leading-none"
                                            style={{ flex: '0 1 auto' }}
                                          />
                                        )}
                                        {entry.duration > 0 && (
                                          <span className="text-[10px] text-white/25 flex-shrink-0">
                                            {entry.duration >= 3600
                                              ? `${Math.floor(entry.duration / 3600)}:${String(Math.floor((entry.duration % 3600) / 60)).padStart(2, '0')}:${String(entry.duration % 60).padStart(2, '0')}`
                                              : `${Math.floor(entry.duration / 60)}:${String(entry.duration % 60).padStart(2, '0')}`
                                            }
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    {/* Actions */}
                                    <div className="absolute top-2 right-2 flex flex-col items-center gap-1 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={e => e.stopPropagation()}>
                                      <button
                                        className="p-1.5 rounded-full text-white/20 hover:text-yellow-400 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                                        onClick={() => toggleFavorite(pl.id, entry.id)}
                                        title="Toggle favorite"
                                      >
                                        {entry.isFavorite ? <StarFilled className="w-3.5 h-3.5 text-yellow-400" /> : <Star className="w-3.5 h-3.5" />}
                                      </button>
                                      <button
                                        className="p-1.5 rounded-full text-white/20 hover:text-white/80 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                                        onClick={() => setPlEditingEntryId(entry.id)}
                                        title="Rename"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        className="p-1.5 rounded-full text-white/20 hover:text-red-400 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                                        onClick={() => deletePlaylistEntry(pl.id, entry.id)}
                                        title="Remove"
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                ))
                              )}
                              {/* Lazy loading sentinel */}
                              {hasMore && <div ref={plSentinelRef} className="col-span-full h-12 flex items-center justify-center w-full mt-2"><Loader2 className="w-5 h-5 text-white/20 animate-spin" /></div>}
                            </div>
                          </motion.div>
                        );
                      })()
                    )}
                  </AnimatePresence>
                </div>
              )}
            </div>
          </div>
        </div>


        <div
          className={`fixed inset-0 z-[900] flex items-center justify-center ${isDownloadOpen ? "pointer-events-auto" : "pointer-events-none"}`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${isDownloadOpen
              ? "bg-black/40 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"}`}
            onClick={() => setIsDownloadOpen(false)}
          ></div>

          <div
            className={`glass-panel app-modal-window relative z-10 mx-4 shadow-xl shadow-black/20 transition-all duration-300 ease-out ${isDownloadOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"}`}
          >
            {/* ── Header ── */}
            <div className="dl-header">
              <div className="dl-header-title">
                <ArrowDownToLine className="h-4 w-4 text-white/35 flex-shrink-0" />
                <h3>Download Manager</h3>
              </div>
              <button className="dl-header-close" onClick={() => setIsDownloadOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* ── Tabs with animated i
... [truncated for diff preview]
          {/* ── Tabs with animated indicator ── */}
            <div className="dl-tabs" ref={(el) => {
              if (!el) return;
              const activeBtn = el.querySelector('.dl-tab.active') as HTMLElement;
              const indicator = el.querySelector('.dl-tab-indicator') as HTMLElement;
              if (activeBtn && indicator) {
                indicator.style.left = `${activeBtn.offsetLeft}px`;
                indicator.style.width = `${activeBtn.offsetWidth}px`;
              }
            }}>
              {(() => {
                const isYoutubePage = activeOnlineUrl && (activeOnlineUrl.includes('youtube.com') || activeOnlineUrl.includes('youtu.be'));
                return (
                  <>
                    <button className={`dl-tab ${dlTab === "links" ? "active" : ""}`} onClick={() => setDlTab("links")}>Video</button>
                    <button
                      className={`dl-tab ${dlTab === "audio" ? "active" : ""} ${!isYoutubePage ? "opacity-50 cursor-not-allowed" : ""}`}
                      title={!isYoutubePage ? "Audio download is available for YouTube only" : ""}
                      onClick={() => {
                        if (isYoutubePage) setDlTab("audio");
                      }}
                    >
                      Audio
                    </button>
                  </>
                );
              })()}
              <button className={`dl-tab ${dlTab === "progress" ? "active" : ""}`} onClick={() => setDlTab("progress")}>
                <div className="flex items-center justify-center gap-2">
                  Progress
                  {(() => {
                    const isActive = Object.values(dlProgress).some(d => d.status === "downloading" || d.status === "queued");
                    if (!isActive) return null;
                    return (
                      <span className="h-1.5 w-1.5 rounded-full bg-white opacity-80" />
                    );
                  })()}
                </div>
              </button>
              <button className={`dl-tab ${dlTab === "settings" ? "active" : ""}`} onClick={() => setDlTab("settings")}>Settings</button>
              <div className="dl-tab-indicator" />
            </div>

            {/* ── Content area ── */}
            <div className="dl-content">

              {/* ── Qualities tab ── */}
              {dlTab === "links" && (
                <div className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-1">
                  {!videoSrc ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-white/30">No video is currently loaded</div>
                  ) : isDemuxedLocalFile || videoSrc.startsWith("file://") || videoSrc.startsWith("safe-file://") ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-white/30">Local file — nothing to download</div>
                  ) : streamDrmKeysRef.current && Object.keys(streamDrmKeysRef.current).length > 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center gap-2 px-6 py-8 text-center">
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white/20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                      <span className="text-xs text-white/40 leading-relaxed">This stream is DRM-protected.<br />Downloading encrypted content is not supported.</span>
                    </div>
                  ) : qualityOptions.length > 0 && qualityOptions[0]?.value !== "undefined" && qualityOptions[0]?.value !== "Default" ? (
                    <>
                      {isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1 && (() => {
                        const allSelected = selectedDlAudioTrackIds.length === eligibleDlAudioTracks.length;
                        const defaultTrack = eligibleDlAudioTracks.find((t) => t.isOriginal) || eligibleDlAudioTracks[0];
                        const defaultOnlySelected =
                          Boolean(defaultTrack) &&
                          selectedDlAudioTrackIds.length === 1 &&
                          selectedDlAudioTrackIds[0] === defaultTrack.id;
                        const orderedTracks = [...eligibleDlAudioTracks].sort((a, b) => {
                          if (a.isOriginal && !b.isOriginal) return -1;
                          if (!a.isOriginal && b.isOriginal) return 1;
                          return 0;
                        });
                        const formatCleanTrackChip = (track: any) => {
                          let base = stripTrackBadgePrefix(track.title || track.label || "", track.badge);
                          let tag = "";
                          if (track.isOriginal || /\(Original\)/i.test(base)) {
                            base = base.replace(/\s*\(Original\)\s*$/i, "").trim();
                            tag = "Original";
                          } else {
                            const roleMatch = base.match(/\s*\(([^)]+)\)\s*$/);
                            if (roleMatch) {
                              const roleText = roleMatch[1].trim();
                              if (/auto[- ]?dub/i.test(roleText)) tag = "Auto";
                              else if (/audio\s*description/i.test(roleText)) tag = "AD";
                              else if (!/^dub$/i.test(roleText)) tag = roleText;
                              base = base.slice(0, roleMatch.index).trim();
                            }
                          }
                          return { name: base || track.label, tag };
                        };

                        return (
                          <>
                            <div className={`dl-audio-panel ${isDlAudioExpanded ? "expanded" : ""}`}>
                              <div
                                className="dl-audio-header"
                                onClick={() => setIsDlAudioExpanded((prev) => !prev)}
                                title={isDlAudioExpanded ? "Collapse audio tracks" : "Expand audio tracks"}
                              >
                                <div className="dl-audio-header-left">
                                  <AudioLinesIcon className="h-3.5 w-3.5 dl-audio-icon" />
                                  <span className="dl-audio-title">Audio Tracks</span>
                                  <span className="dl-audio-meta">
                                    <span>{selectedDlAudioTrackIds.length}/{eligibleDlAudioTracks.length}</span>
                                    <span className="dl-audio-meta-sep">&middot;</span>
                                    <span className="dl-audio-meta-container">
                                      {selectedDlAudioTrackIds.length > 1 ? "MKV" : "MP4"}
                                    </span>
                                  </span>
                                </div>

                                <div className="dl-audio-header-actions">
                                  <div
                                    className="dl-audio-mode"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      className={`dl-audio-mode-btn ${allSelected ? "active" : ""}`}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setSelectedDlAudioTrackIds(eligibleDlAudioTracks.map((t) => t.id));
                                      }}
                                    >
                                      All
                                    </button>
                                    <button
                                      type="button"
                                      className={`dl-audio-mode-btn ${defaultOnlySelected ? "active" : ""}`}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        if (defaultTrack) setSelectedDlAudioTrackIds([defaultTrack.id]);
                                      }}
                                    >
                                      Original
                                    </button>
                                  </div>
                                  <span className="dl-audio-chevron" aria-hidden="true">
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  </span>
                                </div>
                              </div>

                              <div className="dl-audio-collapse-wrap">
                                <div className="dl-audio-collapse-inner">
                                  <div className="dl-audio-tray">
                                    {orderedTracks.map((track) => {
                                      const isChecked = selectedDlAudioTrackIds.includes(track.id);
                                      const { name, tag } = formatCleanTrackChip(track);
                                      return (
                                        <button
                                          key={track.id}
                                          type="button"
                                          title={track.label}
                                          onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            setSelectedDlAudioTrackIds((prev) => {
                                              if (prev.includes(track.id)) {
                                                return prev.length > 1 ? prev.filter((id) => id !== track.id) : prev;
                                              }
                                              return [...prev, track.id];
                                            });
                                          }}
                                          className={`dl-audio-chip ${isChecked ? "selected" : ""}`}
                                        >
                                          <span className="dl-audio-chip-indicator" />
                                          <span>{name}</span>
                                          {tag && <span className="dl-audio-origin-tag">{tag}</span>}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            </div>

                            <div className="my-2 flex items-center gap-3 px-1 opacity-40">
                              <div className="h-px flex-1 bg-white/40"></div>
                              <span className="text-[9px] font-medium tracking-widest text-white/50 uppercase">Video Quality</span>
                              <div className="h-px flex-1 bg-white/40"></div>
                            </div>
                          </>
                        );
                      })()}
                      {qualityOptions.map((opt: any, i: number) => {
                        const baseId = activeOnlineUrl || videoSrc || videoTitle || "video";
                        let hash = 0;
                        for (let j = 0; j < baseId.length; j++) {
                          hash = ((hash << 5) - hash) + baseId.charCodeAt(j);
                          hash |= 0;
                        }
                        const videoHash = Math.abs(hash).toString(36);
                        const dlId = `dl-${videoHash}-${i}-${String(opt.label || "").replace(/\s+/g, "")}`;
                        const existing = dlProgress[dlId];
                        const isMultiTrackJob = isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1 && selectedDlAudioTrackIds.length > 1;
                        const displayFormat = isMultiTrackJob
                          ? "MKV"
                          : (dlOutputFormat === "mp4" || dlOutputFormat === "mkv"
                              ? dlOutputFormat.toUpperCase()
                              : opt.format);
                        return (
                          <div key={dlId} className="dl-item">
                            <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-white/70 truncate">{opt.label || "Unknown"}</span>

                                {existing && existing.status === "error" && (
                                  <span className="text-[10px] text-red-500/90 flex items-center gap-1 flex-shrink-0 ml-1">
                                    <AlertCircle className="h-3 w-3" /> Failed
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              {displayFormat && displayFormat !== "UND" && (
                                <span className="dl-quality-badge">{displayFormat}</span>
                              )}
                              <div className="flex items-center justify-center w-[30px] h-[30px]">
                                {existing && existing.status === "downloading" ? (
                                  <button className={`dl-btn ${existing.total === 'LIVE' ? '' : 'cancel'}`} title={existing.total === 'LIVE' ? 'Finish Recording' : 'Cancel'} onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: existing?.filePath }); }}>
                                    <CircleStop className="h-5 w-5" />
                                  </button>
                                ) : existing && existing.status === "complete" && !isYoutubeLive ? (
                                  <CheckCircle2 className="h-4.5 w-4.5 text-green-400/70" />
                                ) : (
                                  <button
                                    className="dl-btn"
                                    title="Download"
                                    onClick={(e) => {
                                      e.preventDefault(); e.stopPropagation();
                                      const electron = getElectronApi();
                                      if (!electron?.ipcRenderer) return;
                                      const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                                      const qualityLabel = String(opt.label || "") === "undefined" ? "" : sanitizeDownloadStem(opt.label, "", 40);
                                      const rawOptVal = String(opt.value || "");
                                      const isUrl = /^(https?|file|blob):/.test(rawOptVal);
                                      const isYoutubePage = activeOnlineUrl && (activeOnlineUrl.includes('youtube.com') || activeOnlineUrl.includes('youtu.be'));
                                      const targetUrl = (isUrl ? rawOptVal : (isYoutubePage ? activeOnlineUrl : (videoSrc || activeOnlineUrl))) || "";
                                      const ext = resolveDownloadExtension({
                                        url: targetUrl,
                                        streamFormat: String(opt.format || ""),
                                        outputFormat: dlOutputFormat,
                                        isMultiTrack: isMultiTrackJob,
                                        isAudioOnly: false,
                                        isLive: isYoutubeLive,
                                        recRemuxEnabled,
                                        recOutputFormat,
                                      });
                                      const fileName = qualityLabel && qualityLabel !== "undefined" ? `${safeTitle} [${qualityLabel}].${ext}` : `${safeTitle}.${ext}`;
                                      const selectedAudioIds = (isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1 && selectedDlAudioTrackIds.length > 0)
                                        ? [...selectedDlAudioTrackIds]
                                        : undefined;
                                      const failurePolicy = isMultiTrackJob ? dlMultiAudioPolicy : undefined;
                                      const metadata = {
                                        url: targetUrl,
                                        audioUrl: opt.audioUrl || null,
                                        pageUrl: activeOnlineUrl,
                                        qualityLabel: opt.label || "",
                                        format: isMultiTrackJob ? "MKV" : (String(opt.format || "").toUpperCase() || ext.toUpperCase()),
                                        outputFormat: dlOutputFormat,
                                        isLive: isYoutubeLive,
                                        selectedAudioTrackIds: selectedAudioIds,
                                        failurePolicy,
                                      };
                                      setDlProgress((prev) => ({
                                        ...prev,
                                        [dlId]: { percent: 0, speed: "", downloaded: "0 B", total: isYoutubeLive ? "LIVE" : "?", status: "downloading", fileName, label: opt.label || "", startTime: Date.now(), ...metadata }
                                      }));
                                      electron.ipcRenderer.send("start-download", { downloadId: dlId, ...metadata, fileName, ...buildDownloadEngineOptions() });
                                    }}
                                  >
                                    <Download className="h-4.5 w-4.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {/* ── Subtitle Downloads ── */}
                      {availableTextTracks.some(t => t.source?.type === 'extracted') && (
                        <>
                          <div className="my-1.5 flex items-center gap-3 px-1 opacity-40">
                            <div className="h-px flex-1 bg-white/40"></div>
                            <span className="text-[9px] font-medium tracking-widest text-white/50 uppercase">Subtitles</span>
                            <div className="h-px flex-1 bg-white/40"></div>
                          </div>
                          {availableTextTracks.filter(t => t.source?.type === 'extracted').map((sub, si) => {
                            const sourceUrl = (sub.source as any).url;
                            const subExt = String(sub.format || sourceUrl.split('.').pop()?.split('?')[0] || "srt").toLowerCase().replace(/[^a-z0-9]+/g, "") || "srt";
                            const subTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                            const subLabel = sanitizeDownloadStem(sub.label, "sub", 40);
                            const subFileName = `${subTitle} [${subLabel}].${subExt}`;
                            return (
                              <div key={`sub-dl-${si}`} className="dl-item">
                                <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                                  <span className="text-xs font-medium text-white/70 truncate">{sub.label || `Subtitle ${si + 1}`}</span>
                                </div>
                                <div className="flex items-center gap-3">
                                  <span className="dl-quality-badge">{subExt.toUpperCase()}</span>
                                  <div className="flex items-center justify-center w-[30px] h-[30px]">
                                    <button className="dl-btn" title="Download subtitle" onClick={async () => {
                                      try {
                                        const resp = await fetch(sourceUrl);
                                        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                                        const blob = await resp.blob();
                                        const a = document.createElement("a");
                                        a.href = URL.createObjectURL(blob);
                                        a.download = subFileName;
                                        document.body.appendChild(a);
                                        a.click();
                                        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                                      } catch (err) { console.error("[DL] Subtitle download failed:", err); }
                                    }}>
                                      <Download className="h-4.5 w-4.5" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </>
                      )}
                    </>
                  ) : (
                    (() => {
                      const baseId = activeOnlineUrl || videoSrc || videoTitle || "video";
                      let hash = 0;
                      for (let j = 0; j < baseId.length; j++) {
                        hash = ((hash << 5) - hash) + baseId.charCodeAt(j);
                        hash |= 0;
                      }
                      const videoHash = Math.abs(hash).toString(36);
                      const directDlId = `dl-direct-${videoHash}`;
                      const ex = dlProgress[directDlId];
                      return (
                        <>
                          <div className="dl-item">
                            <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium text-white/70 truncate">{videoTitle || "Current video"}</span>

                                {ex?.status === "error" && <span className="text-[10px] text-red-500/90 flex items-center gap-1 flex-shrink-0 ml-1"><AlertCircle className="h-3 w-3" /> Failed</span>}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              {format && format !== "UND" && <span className="dl-quality-badge">{format}</span>}
                              <div className="flex items-center justify-center w-[30px] h-[30px]">
                                {ex?.status === "downloading" ? (
                                  <button className={`dl-btn ${ex?.total === 'LIVE' ? '' : 'cancel'}`} title={ex?.total === 'LIVE' ? 'Finish Recording' : 'Cancel'} onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: directDlId, filePath: ex?.filePath }); }}>
                                    <CircleStop className="h-5 w-5" />
                                  </button>
                                ) : ex?.status === "complete" && !isYoutubeLive ? (
                                  <CheckCircle2 className="h-4.5 w-4.5 text-green-400/70" />
                                ) : (
                                  <button className="dl-btn" title="Download" onClick={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    const electron = getElectronApi();
                                    if (!electron?.ipcRenderer || !videoSrc) return;
                                    const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                                    const directExt = resolveDownloadExtension({
                                      url: videoSrc,
                                      streamFormat: format || "",
                                      outputFormat: dlOutputFormat,
                                      isAudioOnly: false,
                                      isLive: isYoutubeLive,
                                      recRemuxEnabled,
                                      recOutputFormat,
                                    });
                                    const fileName = `${safeTitle}.${directExt}`;
                                    const metadata = { url: videoSrc, audioUrl: audioSrc || null, pageUrl: activeOnlineUrl, qualityLabel: "Default", outputFormat: dlOutputFormat, isLive: isYoutubeLive };
                                    setDlProgress((prev) => ({ ...prev, [directDlId]: { percent: 0, speed: "", downloaded: "0 B", total: isYoutubeLive ? "LIVE" : "?", status: "downloading", fileName, label: "Default", format: directExt.toUpperCase(), startTime: Date.now(), ...metadata } }));
                                    electron.ipcRenderer.send("start-download", { downloadId: directDlId, ...metadata, fileName, ...buildDownloadEngineOptions() });
                                  }}>
                                    <Download className="h-5 w-5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* ── Subtitle Downloads (single-quality fallback) ── */}
                          {availableTextTracks.some(t => t.source?.type === 'extracted') && (
                            <>
                              <div className="my-1.5 flex items-center gap-3 px-1 opacity-40">
                                <div className="h-px flex-1 bg-white/40"></div>
                                <span className="text-[9px] font-medium tracking-widest text-white/50 uppercase">Subtitles</span>
                                <div className="h-px flex-1 bg-white/40"></div>
                              </div>
                              {availableTextTracks.filter(t => t.source?.type === 'extracted').map((sub, si) => {
                                const sourceUrl = (sub.source as any).url;
                                const subExt = String(sub.format || sourceUrl.split('.').pop()?.split('?')[0] || "srt").toLowerCase().replace(/[^a-z0-9]+/g, "") || "srt";
                                const subTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                                const subLabel = sanitizeDownloadStem(sub.label, "sub", 40);
                                const subFileName = `${subTitle} [${subLabel}].${subExt}`;
                                return (
                                  <div key={`sub-dl-${si}`} className="dl-item">
                                    <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                                      <span className="text-xs font-medium text-white/70 truncate">{sub.label || `Subtitle ${si + 1}`}</span>
                                    </div>
                                    <div className="flex items-center gap-3">
                                      <span className="dl-quality-badge">{subExt.toUpperCase()}</span>
                                      <div className="flex items-center justify-center w-[30px] h-[30px]">
                                        <button className="dl-btn" title="Download subtitle" onClick={async () => {
                                          try {
                                            const resp = await fetch(sourceUrl);
                                            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                                            const blob = await resp.blob();
                                            const a = document.createElement("a");
                                            a.href = URL.createObjectURL(blob);
                                            a.download = subFileName;
                                            document.body.appendChild(a);
                                            a.click();
                                            setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
                                          } catch (err) { console.error("[DL] Subtitle download failed:", err); }
                                        }}>
                                          <Download className="h-4.5 w-4.5" />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </>
                          )}
                        </>
                      );
                    })()
                  )}
                </div>
              )}

              {/* ── Audio tab ── */}
              {dlTab === "audio" && (
                <div className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-5 px-2 py-4">
                  {(() => {
                    const isYoutubePage = activeOnlineUrl && (activeOnlineUrl.includes('youtube.com') || activeOnlineUrl.includes('youtu.be'));
                    if (!isYoutubePage) {
                      return <div className="flex-1 flex items-center justify-center text-xs text-white/30 text-center px-4">Audio download is available for YouTube only</div>;
                    }

                    const audioCodecs = [
                      { id: "aac", label: "AAC" },
                      { id: "mp3", label: "MP3" },
                      { id: "opus", label: "Opus" },
                      { id: "flac", label: "FLAC" },
                      { id: "wav", label: "PCM (WAV)" },
                      { id: "eac3", label: "EAC-3" },
                      { id: "ac3", label: "AC-3" },
                    ];

                    const bitrates = [
                      { id: "best", label: "Best Available" },
                      { id: "320", label: "320 kbps" },
                      { id: "256", label: "256 kbps" },
                      { id: "192", label: "192 kbps" },
                      { id: "160", label: "160 kbps" },
                      { id: "128", label: "128 kbps" },
                      { id: "96", label: "96 kbps" },
                      { id: "64", label: "64 kbps" },
                    ];

                    return (
                      <>
                        <div className="flex flex-col gap-2">
                          <span className="text-[10px] font-medium tracking-widest text-white/50 uppercase ml-1">Format / Codec</span>
                          <div className="flex flex-wrap gap-2">
                            {audioCodecs.map((codec) => (
                              <button
                                key={codec.id}
                                onClick={() => setAudioCodecPref(codec.id)}
                                className={`px-3 py-1.5 rounded-full text-xs transition-colors duration-200 ${audioCodecPref === codec.id ? "bg-white/15 text-white" : "bg-white/5 text-white/60 hover:bg-white/10 hover:text-white/80"}`}
                              >
                                {codec.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="flex flex-col gap-2">
                          <span className="text-[10px] font-medium tracking-widest text-white/50 uppercase ml-1">Audio Quality</span>
                          <div className="relative">
                            <CustomSelect
                              value={audioBitratePref}
                              onChange={setAudioBitratePref}
                              triggerClassName="w-full rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white transition-colors hover:border-white/20 flex items-center justify-between"
                              options={bitrates.map(b => ({ label: b.label, value: b.id }))}
                            />
                          </div>
                        </div>

                        <div className="mt-4 pt-4 border-t border-white/10">
                          {(() => {
                            const baseId = activeOnlineUrl || videoSrc || videoTitle || "audio";
                            let hash = 0;
                            for (let j = 0; j < baseId.length; j++) {
                              hash = ((hash << 5) - hash) + baseId.charCodeAt(j);
                              hash |= 0;
                            }
                            const videoHash = Math.abs(hash).toString(36);
                            const dlId = `dl-audio-${videoHash}-${audioCodecPref}`;
                            const existing = dlProgress[dlId];

                            if (existing && existing.status === "downloading") {
                              return (
                                <button
                                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/15 text-white py-3 text-sm font-medium transition-colors border border-white/5"
                                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: existing?.filePath }); }}
                                >
                                  <CircleStop className="h-5 w-5" />
                                  Cancel Download
                                </button>
                              );
                            }

                            if (existing && existing.status === "complete") {
                              return (
                                <button className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/5 text-white/50 py-3 text-sm font-medium cursor-default border border-white/5">
                                  <CheckCircle2 className="h-5 w-5" />
                                  Download Complete
                                </button>
                              );
                            }

                            return (
                              <button
                                className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/15 text-white py-3 text-sm font-medium transition-colors border border-white/5 shadow-[0_0_15px_rgba(255,255,255,0.05)] hover:shadow-[0_0_20px_rgba(255,255,255,0.1)]"
                                onClick={(e) => {
                                  e.preventDefault(); e.stopPropagation();
                                  const electron = getElectronApi();
                                  if (!electron?.ipcRenderer) return;
                                  const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                                  const ext = audioCodecPref === 'aac' ? 'aac' : audioCodecPref === 'ac3' ? 'ac3' : audioCodecPref === 'eac3' ? 'eac3' : audioCodecPref;
                                  const fileName = `${safeTitle} [Audio].${ext}`;

                                  const metadata = {
                                    url: activeOnlineUrl,
                                    audioUrl: null,
                                    pageUrl: activeOnlineUrl,
                                    qualityLabel: `${audioCodecPref.toUpperCase()}${audioBitratePref !== 'best' ? ' ' + audioBitratePref + 'kbps' : ''}`,
                                    format: "AUDIO",
                                    isLive: isYoutubeLive,
                                    audioOnly: true,
                                    audioCodec: audioCodecPref,
                                    audioQuality: audioBitratePref
                                  };

                                  setDlProgress((prev) => ({
                                    ...prev,
                                    [dlId]: { percent: 0, speed: "", downloaded: "0 B", total: isYoutubeLive ? "LIVE" : "?", status: "downloading", fileName, label: metadata.qualityLabel, startTime: Date.now(), ...metadata }
                                  }));

                                  electron.ipcRenderer.send("start-download", { downloadId: dlId, ...metadata, fileName, ...buildDownloadEngineOptions() });
                                }}
                              >
                                <Download className="h-5 w-5" />
                                Download Audio
                              </button>
                            );
                          })()}
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {/* ── Progress tab ── */}
              {dlTab === "progress" && (
                <div className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-2 pb-6">
                  {Object.keys(dlProgress).length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-xs text-white/30">No downloads yet</div>
                  ) : (
                    Object.entries(dlProgress).map(([dlId, info]) => {
                      const isComplete = info.status === "complete";
                      const isError = info.status === "error";
                      const isPaused = info.status === "paused";
                      const isDownloading = info.status === "downloading";
                      const isQueued = info.status === "queued";
                      return (
                        <div key={dlId} className="dl-item flex-col !items-start !gap-2">
                          <div className="flex items-center gap-2 w-full">
                            <div className="min-w-0 flex-1">
                              <span className="text-xs font-medium text-white/70 truncate block">{info.fileName || info.label}</span>
                            </div>
                            <div className="flex gap-1 flex-shrink-0">
                              {isQueued && (
                                <button className="dl-btn cancel" title="Cancel" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: info.filePath, forceCancel: true }); }}>
                                  <X className="h-5 w-5" />
                                </button>
                              )}
                              {isDownloading && (
                                <>
                                  {info.total === 'LIVE' ? (
                                    <button className="dl-btn" title="Finish Recording" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: info.filePath }); }}>
                                      <CircleStop className="h-5 w-5" />
                                    </button>
                                  ) : (
                                    <>
                                      <button className="dl-btn" title="Pause" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("pause-download", { downloadId: dlId }); }}>
                                        <CirclePause className="h-5 w-5" />
                                      </button>
                                      <button className="dl-btn cancel" title="Cancel" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: info.filePath, forceCancel: true }); }}>
                                        <X className="h-5 w-5" />
                                      </button>
                                    </>
                                  )}
                                </>
                              )}
                              {isPaused && info.total !== 'LIVE' && (
                                <>
                                  <button className="dl-btn" title={info.partialFailure ? "Retry Failed Tracks" : "Resume"} onClick={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    const metadata = {
                                      url: info.url,
                                      audioUrl: info.audioUrl || null,
                                      pageUrl: info.pageUrl,
                                      qualityLabel: info.qualityLabel || "",
                                      format: info.format,
                                      isLive: info.isLive,
                                      selectedAudioTrackIds: info.selectedAudioTrackIds,
                                      failurePolicy: info.failurePolicy || dlMultiAudioPolicy,
                                    };
                                      setDlProgress((prev) => ({ ...prev, [dlId]: { ...createDefaultDownloadInfo(prev[dlId]), status: "downloading" as const, partialFailure: false } }));
                                      getElectronApi()?.ipcRenderer?.send("start-download", { downloadId: dlId, ...metadata, fileName: info.fileName, isResume: true, ...buildDownloadEngineOptions(info.outputFormat) });
                                  }}>
                                    <CirclePlay className="h-5 w-5" />
                                  </button>
                                  {info.partialFailure && (
                                    <button className="dl-btn" title="Save Available Tracks" onClick={(e) => {
                                      e.preventDefault(); e.stopPropagation();
                                      setDlProgress((prev) => ({ ...prev, [dlId]: { ...createDefaultDownloadInfo(prev[dlId]), status: "downloading" as const, isMerging: true, partialFailure: false } }));
                                      getElectronApi()?.ipcRenderer?.send("finalize-partial-download", { downloadId: dlId });
                                    }}>
                                      <CheckCircle2 className="h-4.5 w-4.5" />
                                    </button>
                                  )}
                                  <button className="dl-btn cancel" title="Delete" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: info.filePath }); }}>
                                    <X className="h-5 w-5" />
                                  </button>
                                </>
                              )}
                              {isError && (
                                <>
                                  <button className="dl-btn" title="Retry" onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleRetryDownload(dlId); }}>
                                    <RotateCcw className="h-4.5 w-4.5" />
                                  </button>
                                  <button className="dl-btn cancel" title="Delete" onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: info.filePath }); }}>
                                    <X className="h-4.5 w-4.5" />
                                  </button>
                                </>
                              )}
                              {isComplete && (
                                <>
                                  <div className="flex items-center justify-center w-[30px] h-[30px] mr-1">
                                    <CheckCircle2 className="h-4.5 w-4.5 text-white/50" />
                                  </div>
                                  <button className="dl-btn cancel" title="Delete File & Remove" onClick={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    setDeleteConfirm({ dlId, filePath: info.filePath });
                                  }}>
                                    <X className="h-4.5 w-4.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {!isComplete && !isError && !isQueued && info.total !== 'LIVE' && (
                            <div className="w-full">
                              <div className="dl-progress-track">
                                <div className="dl-progress-fill" style={{ width: `${info.percent}%` }}></div>
                              </div>
                            </div>
                          )}

                          <div className="flex items-center justify-between w-full">
                            <span className="text-[10px] text-white/30">
                              {isQueued && (
                                <span className="text-amber-300/80 flex items-center gap-1.5">
                                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                                  <span>Waiting in queue...</span>
                                </span>
                              )}
                              {isDownloading && (
                                info.total === 'LIVE'
                                  ? <span className="text-white font-medium flex items-center gap-1.5">
                                    <span className="recording-text-anim tracking-wide">Recording</span>
                                    <span className="opacity-40">&bull;</span>
                                    <RecordingTimer startTime={info.startTime || Date.now()} />
                                    <span className="opacity-40">&bull;</span>
                                    <span>{info.downloaded}</span>
                                  </span>
                                  : `${info.downloaded} / ${info.total}`
                              )}
                              {isComplete && (
                                info.skippedTracks && info.skippedTracks.length > 0
                                  ? `Complete (${info.skippedTracks.length} dub${info.skippedTracks.length === 1 ? '' : 's'} skipped)`
                                  : "Download Complete"
                              )}
                              {isError && (
                                <span className="text-red-400/80 flex items-start gap-1.5 pt-0.5 whitespace-normal break-words leading-tight flex-1 min-w-0 pr-4" title={info.errorMessage}>
                                  <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-[1px]" />
                                  <span>{info.errorMessage || "Error"}</span>
                                </span>
                              )}
                              {isPaused && (
                                info.partialFailure
                                  ? `${info.failedTracks?.length || 1} track${(info.failedTracks?.length || 1) === 1 ? '' : 's'} failed (${info.completedTracks?.length || 0} ready)`
                                  : `Paused (${info.percent}%)`
                              )}
                            </span>
                            {isQueued && (
                              <span className="text-[10px] text-amber-300/70 font-medium tracking-wide">
                                Queued
                              </span>
                            )}
                            {(isDownloading || isPaused || isComplete) && (
                              <span className="text-[10px] text-white/40 flex-shrink-0 text-right">
                                {info.isMerging ? (
                                  <span className="text-white/70 animate-pulse">{info.fileName?.includes('[Audio]') ? "Processing audio format..." : "Merging video & audio..."}</span>
                                ) : isComplete ? (
                                  info.format || ""
                                ) : (
                                  info.total === 'LIVE' ? info.speed : (() => {
                                    const etaStr = getDisplayEta(info);
                                    const parts = [info.speed, `${info.percent}%`];
                                    if (etaStr) parts.push(etaStr);
                                    return parts.filter(Boolean).join(" · ");
                                  })()
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* ── Settings tab ── */}
              {dlTab === "settings" && (
                <div className="dl-settings-group w-[76%] mx-auto dl-scroll-area" style={{ maxHeight: '360px' }}>

                  {/* ── General Section ── */}
                  <div className="dl-settings-section-label">General</div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Save Location</span>
                    <div className="dl-save-path">
                      <Folder className="h-3.5 w-3.5 text-white/25 flex-shrink-0" />
                      <span className="dl-save-path-text">{dlSavePath || "Default downloads folder"}</span>
                      <button
                        className="dl-save-browse"
                        onClick={async () => {
                          const electron = getElectronApi();
                          if (!electron?.ipcRenderer?.invoke) return;
                          try {
                            const result = await electron.ipcRenderer.invoke("pick-download-folder");
                            if (result && typeof result === "string") {
                              setDlSavePath(result);
                              try {
                                localStorage.setItem("dl_save_path", result);
                                localStorage.setItem("pref_downloadSavePath", result);
                                window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadSavePath', value: result } }));
                              } catch { }
                            }
                          } catch { }
                        }}
                      >Browse</button>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Output Format</span>
                    <div className="dl-segment-options">
                      {([["mp4", "MP4", "Universal (remuxes HLS/TS)"], ["mkv", "MKV", "Flexible (lossless multi-codec)"], ["original", "Original", "Keep raw source stream"]] as const).map(([val, label, desc]) => (
                        <button
                          key={val}
                          className={`dl-segment-option ${dlOutputFormat === val ? "active" : ""}`}
                          onClick={() => {
                            setDlOutputFormat(val);
                            localStorage.setItem("dl_output_format", val);
                            localStorage.setItem("pref_downloadOutputFormat", val);
                            window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadOutputFormat', value: val } }));
                          }}
                        >
                          <span className="dl-segment-option-label">{label}</span>
                          <span className="dl-segment-option-desc">{desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Max Concurrent Downloads</span>
                    <div className="dl-threads-container">
                      <span className="dl-threads-label">Simultaneous active file transfers</span>
                      <div className="dl-threads-control">
                        {(() => {
                          const opts = [1, 2, 3, 4, 5, 6, 7, 8];
                          const idx = opts.indexOf(dlMaxConcurrent);
                          const safeIdx = idx >= 0 ? idx : 2;
                          return (
                            <>
                              <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                                if (safeIdx > 0) {
                                  const val = opts[safeIdx - 1];
                                  setDlMaxConcurrent(val);
                                  localStorage.setItem("pref_maxConcurrentDownloads", String(val));
                                  const electron = getElectronApi();
                                  if (electron?.ipcRenderer?.send) electron.ipcRenderer.send('set-max-concurrent-downloads', val);
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'maxConcurrentDownloads', value: val } }));
                                }
                              }}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <div key={dlMaxConcurrent} className="dl-thread-value animate-thread">{dlMaxConcurrent}</div>
                              <button className="dl-thread-nav" disabled={safeIdx >= opts.length - 1} onClick={() => {
                                if (safeIdx < opts.length - 1) {
                                  const val = opts[safeIdx + 1];
                                  setDlMaxConcurrent(val);
                                  localStorage.setItem("pref_maxConcurrentDownloads", String(val));
                                  const electron = getElectronApi();
                                  if (electron?.ipcRenderer?.send) electron.ipcRenderer.send('set-max-concurrent-downloads', val);
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'maxConcurrentDownloads', value: val } }));
                                }
                              }}>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Proxy Server</span>
                    <div className="flex items-center w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 transition-all duration-300 focus-within:border-white/20 focus-within:bg-white/10 gap-2">
                      <Globe className="h-4 w-4 text-white/40 flex-shrink-0" />
                      <input
                        type="text"
                        placeholder="e.g. http://127.0.0.1:7890"
                        className="bg-transparent text-white placeholder-white/25 text-xs outline-none border-none w-full"
                        value={dlProxy}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDlProxy(v);
                          localStorage.setItem("dl_proxy", v);
                          window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadProxy', value: v } }));
                        }}
                      />
                    </div>
                  </div>

                  {/* ── Connection Engine Section ── */}
                  <div className="dl-settings-section-label" style={{ marginTop: 8 }}>Connection Engine</div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Max Threads</span>
                    <div className="dl-threads-container">
                      <span className="dl-threads-label">Parallel download connections</span>
                      <div className="dl-threads-control">
                        {(() => {
                          const opts = [1, 2, 4, 8, 16, 24, 32];
                          const idx = opts.indexOf(dlThreads);
                          return (
                            <>
                              <button className="dl-thread-nav" disabled={idx <= 0} onClick={() => {
                                if (idx > 0) {
                                  const val = opts[idx - 1];
                                  setDlThreads(val);
                                  localStorage.setItem("dl_threads", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadThreads', value: val } }));
                                }
                              }}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <div key={dlThreads} className="dl-thread-value animate-thread">{dlThreads}</div>
                              <button className="dl-thread-nav" disabled={idx >= opts.length - 1} onClick={() => {
                                if (idx < opts.length - 1) {
                                  const val = opts[idx + 1];
                                  setDlThreads(val);
                                  localStorage.setItem("dl_threads", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadThreads', value: val } }));
                                }
                              }}>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <div className="dl-toggle-row">
                      <div className="dl-toggle-info">
                        <span className="dl-setting-label" style={{ marginBottom: 0 }}>Adaptive Threads</span>
                        <span className="dl-toggle-desc">Auto-adjust thread count based on file size</span>
                      </div>
                      <button
                        className={`dl-toggle ${dlAdaptiveThreads ? "active" : ""}`}
                        onClick={() => {
                          const v = !dlAdaptiveThreads;
                          setDlAdaptiveThreads(v);
                          localStorage.setItem("dl_adaptive_threads", String(v));
                          window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadAdaptiveThreads', value: v } }));
                        }}
                      >
                        <div className="dl-toggle-knob" />
                      </button>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Max Retries per Segment</span>
                    <div className="dl-threads-container">
                      <span className="dl-threads-label">Circuit breaker after consecutive failures</span>
                      <div className="dl-threads-control">
                        {(() => {
                          const opts = [3, 5, 10, 15, 20];
                          const idx = opts.indexOf(dlMaxRetries);
                          const safeIdx = idx >= 0 ? idx : 2;
                          return (
                            <>
                              <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                                if (safeIdx > 0) {
                                  const val = opts[safeIdx - 1];
                                  setDlMaxRetries(val);
                                  localStorage.setItem("dl_max_retries", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadMaxRetries', value: val } }));
                                }
                              }}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <div key={dlMaxRetries} className="dl-thread-value animate-thread">{dlMaxRetries}</div>
                              <button className="dl-thread-nav" disabled={safeIdx >= opts.length - 1} onClick={() => {
                                if (safeIdx < opts.length - 1) {
                                  const val = opts[safeIdx + 1];
                                  setDlMaxRetries(val);
                                  localStorage.setItem("dl_max_retries", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadMaxRetries', value: val } }));
                                }
                              }}>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  {/* ── Performance Section ── */}
                  <div className="dl-settings-section-label" style={{ marginTop: 8 }}>Performance</div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Memory Budget</span>
                    <div className="dl-threads-container">
                      <span className="dl-threads-label">Global write buffer limit</span>
                      <div className="dl-threads-control">
                        {(() => {
                          const opts = [32, 64, 128, 256];
                          const idx = opts.indexOf(dlMemoryBudget);
                          const safeIdx = idx >= 0 ? idx : 1;
                          return (
                            <>
                              <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                                if (safeIdx > 0) {
                                  const val = opts[safeIdx - 1];
                                  setDlMemoryBudget(val);
                                  localStorage.setItem("dl_memory_budget", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadMemoryBudget', value: val } }));
                                }
                              }}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <div key={dlMemoryBudget} className="dl-thread-value animate-thread">{dlMemoryBudget} MB</div>
                              <button className="dl-thread-nav" disabled={safeIdx >= opts.length - 1} onClick={() => {
                                if (safeIdx < opts.length - 1) {
                                  const val = opts[safeIdx + 1];
                                  setDlMemoryBudget(val);
                                  localStorage.setItem("dl_memory_budget", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadMemoryBudget', value: val } }));
                                }
                              }}>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Write Buffer Size</span>
                    <div className="dl-threads-container">
                      <span className="dl-threads-label">Coalesce chunks before disk flush</span>
                      <div className="dl-threads-control">
                        {(() => {
                          const opts = [128, 256, 512, 1024];
                          const idx = opts.indexOf(dlWriteBuffer);
                          const safeIdx = idx >= 0 ? idx : 1;
                          return (
                            <>
                              <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                                if (safeIdx > 0) {
                                  const val = opts[safeIdx - 1];
                                  setDlWriteBuffer(val);
                                  localStorage.setItem("dl_write_buffer", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadWriteBuffer', value: val } }));
                                }
                              }}>
                                <ChevronLeft className="h-3.5 w-3.5" />
                              </button>
                              <div key={dlWriteBuffer} className="dl-thread-value animate-thread">{dlWriteBuffer} KB</div>
                              <button className="dl-thread-nav" disabled={safeIdx >= opts.length - 1} onClick={() => {
                                if (safeIdx < opts.length - 1) {
                                  const val = opts[safeIdx + 1];
                                  setDlWriteBuffer(val);
                                  localStorage.setItem("dl_write_buffer", String(val));
                                  window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadWriteBuffer', value: val } }));
                                }
                              }}>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            </>
                          );
                        })()}
                      </div>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Speed Display</span>
                    <div className="dl-segment-options">
                      {([["smooth", "Smooth", "Less jitter, slower response"], ["balanced", "Balanced", "Default EWMA (α=0.3)"], ["responsive", "Responsive", "Fast reaction, more jitter"]] as const).map(([val, label, desc]) => (
                        <button
                          key={val}
                          className={`dl-segment-option ${dlSpeedSmoothing === val ? "active" : ""}`}
                          onClick={() => {
                            setDlSpeedSmoothing(val);
                            localStorage.setItem("dl_speed_smoothing", val);
                            window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadSpeedSmoothing', value: val } }));
                          }}
                        >
                          <span className="dl-segment-option-label">{label}</span>
                          <span className="dl-segment-option-desc">{desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* ── Live Recording Section ── */}
                  <div className="dl-settings-section-label" style={{ marginTop: 8 }}>Live Recording</div>

                  <div className="dl-setting-row">
                    <div className="dl-toggle-row">
                      <div className="dl-toggle-info">
                        <span className="dl-setting-label" style={{ marginBottom: 0 }}>Auto-Remux to AVC</span>
                        <span className="dl-toggle-desc">Convert WebM recording to H.264/AAC after capture</span>
                      </div>
                      <button
                        className={`dl-toggle ${recRemuxEnabled ? "active" : ""}`}
                        onClick={() => {
                          const v = !recRemuxEnabled;
                          setRecRemuxEnabled(v);
                          localStorage.setItem("rec_remux_enabled", String(v));
                          window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'recRemuxEnabled', value: v } }));
                        }}
                      >
                        <div className="dl-toggle-knob" />
                      </button>
                    </div>
                  </div>

                  {recRemuxEnabled && (
                    <div className="dl-setting-row">
                      <span className="dl-setting-label">Recording Output Format</span>
                      <div className="dl-segment-options">
                        {([["mp4", "MP4", "H.264 + AAC (universal)"], ["mkv", "MKV", "H.264 + AAC (flexible)"], ["webm", "WebM", "Keep original (VP8/VP9)"]] as const).map(([val, label, desc]) => (
                          <button
                            key={val}
                            className={`dl-segment-option ${recOutputFormat === val ? "active" : ""}`}
                            onClick={() => {
                              setRecOutputFormat(val);
                              localStorage.setItem("rec_output_format", val);
                              window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'recOutputFormat', value: val } }));
                            }}
                          >
                            <span className="dl-segment-option-label">{label}</span>
                            <span className="dl-segment-option-desc">{desc}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Recording Bitrate</span>
                    <div className="dl-segment-options">
                      {([["high", "High", "4K:25 / 2K:14 / FHD:7 Mbps"], ["medium", "Medium", "4K:16 / 2K:10 / FHD:5 Mbps"], ["low", "Low", "4K:10 / 2K:6 / FHD:3 Mbps"]] as const).map(([val, label, desc]) => (
                        <button
                          key={val}
                          className={`dl-segment-option ${recBitratePreset === val ? "active" : ""}`}
                          onClick={() => {
                            setRecBitratePreset(val);
                            localStorage.setItem("rec_bitrate_preset", val);
                            window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'recBitratePreset', value: val } }));
                          }}
                        >
                          <span className="dl-segment-option-label">{label}</span>
                          <span className="dl-segment-option-desc">{desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* ── Safety Section ── */}
                  <div className="dl-settings-section-label" style={{ marginTop: 8 }}>Safety</div>

                  <div className="dl-setting-row">
                    <div className="dl-toggle-row">
                      <div className="dl-toggle-info">
                        <span className="dl-setting-label" style={{ marginBottom: 0 }}>Disk Space Check</span>
                        <span className="dl-toggle-desc">Verify free space before starting download</span>
                      </div>
                      <button
                        className={`dl-toggle ${dlDiskSpaceCheck ? "active" : ""}`}
                        onClick={() => {
                          const v = !dlDiskSpaceCheck;
                          setDlDiskSpaceCheck(v);
                          localStorage.setItem("dl_disk_space_check", String(v));
                          window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadDiskSpaceCheck', value: v } }));
                        }}
                      >
                        <div className="dl-toggle-knob" />
                      </button>
                    </div>
                  </div>

                  <div className="dl-setting-row">
                    <span className="dl-setting-label">Multi-Track Failure Policy</span>
                    <div className="dl-segment-options">
                      {([["pause_ask", "Ask First", "Pause to retry failed dubs or save available"], ["skip_failed_dubs", "Auto-Skip", "Mux all downloaded tracks automatically"]] as const).map(([val, label, desc]) => (
                        <button
                          key={val}
                          className={`dl-segment-option ${dlMultiAudioPolicy === val ? "active" : ""}`}
                          onClick={() => {
                            setDlMultiAudioPolicy(val);
                            localStorage.setItem("dl_multi_audio_policy", val);
                          }}
                        >
                          <span className="dl-segment-option-label">{label}</span>
                          <span className="dl-segment-option-desc">{desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                </div>
              )}

            </div>
          </div>
        </div>

        {/* ── Delete Confirm Modal ── */}
        <div
          className={`fixed inset-0 z-[1000] flex items-center justify-center ${deleteConfirm ? "pointer-events-auto" : "pointer-events-none"}`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${deleteConfirm
              ? "bg-black/60 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"}`}
            onClick={() => setDeleteConfirm(null)}
          ></div>

          <div
            className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${deleteConfirm ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4">
              <Trash2 className="w-5 h-5 text-white" />
              <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Delete File</h3>
            </div>

            <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
              This will permanently delete the file from your computer and clear it from your progress list.
            </p>

            <div className="flex justify-center gap-6 w-full">
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => setDeleteConfirm(null)}
              >
                Cancel
              </button>
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => {
                  if (deleteConfirm) {
                    getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: deleteConfirm.dlId, filePath: deleteConfirm.filePath });
                  }
                  setDeleteConfirm(null);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>

        {/* ── Dead Stream Notification Modal ── */}
        <div
          className={`fixed inset-0 z-[1000] flex items-center justify-center ${deadStreamNotify ? "pointer-events-auto" : "pointer-events-none"}`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${deadStreamNotify
              ? "bg-black/60 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"}`}
            onClick={() => setDeadStreamNotify(null)}
          ></div>

          <div
            className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${deadStreamNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4">
              <AlertCircle className="w-5 h-5 text-white" />
              <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Dead Stream</h3>
            </div>

            <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
              "{deadStreamNotify?.streamName}" is currently offline or unplayable.
            </p>

            <div className="flex justify-center gap-6 w-full">
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => setDeadStreamNotify(null)}
              >
                {deadStreamNotify?.hasNext ? 'Cancel' : 'Dismiss'}
              </button>
              {deadStreamNotify?.hasNext && (
                <button
                  className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                  onClick={() => {
                    setDeadStreamNotify(null);
                    playNextEntryRef.current();
                  }}
                >
                  Skip to Next
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ── No Valid Media Found Modal ── */}
        <div
          className={`fixed inset-0 z-[1000] flex items-center justify-center ${scrapeFailedNotify ? "pointer-events-auto" : "pointer-events-none"}`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${scrapeFailedNotify
              ? "bg-black/60 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"}`}
            onClick={() => setScrapeFailedNotify(null)}
          ></div>

          <div
            className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${scrapeFailedNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4">
              <AlertCircle className="w-5 h-5 text-white" />
              <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">No Media Found</h3>
            </div>

            <p className="text-center text-[13px] text-white/70 leading-relaxed m-0 px-2 mb-8 max-w-[90%] mx-auto">
              {scrapeFailedNotify?.reason || "No valid media link could be found for this page."}
            </p>

            <div className="flex justify-center gap-6 w-full">
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => setScrapeFailedNotify(null)}
              >
                Dismiss
              </button>
              {scrapeFailedNotify?.url && (
                <button
                  className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                  onClick={() => {
                    const retryUrl = scrapeFailedNotify.url;
                    setScrapeFailedNotify(null);
                    void handleLoadUrl(retryUrl);
                  }}
                >
                  Retry
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ── Rate Limit Error Modal ── */}
        <div
          className={`fixed inset-0 z-[1000] flex items-center justify-center ${ytdlpRateLimitNotify ? "pointer-events-auto" : "pointer-events-none"}`}
        >
          <div
            className={`absolute inset-0 transition-all duration-300 ease-out ${ytdlpRateLimitNotify
              ? "bg-black/60 opacity-100"
              : "bg-transparent opacity-0 pointer-events-none"}`}
            onClick={() => setYtdlpRateLimitNotify(false)}
          ></div>

          <div
            className={`glass-panel relative z-10 mx-4 w-full max-w-[480px] shadow-2xl shadow-black/50 transition-all duration-300 ease-out ${ytdlpRateLimitNotify ? "scale-100 opacity-100" : "scale-95 opacity-0"} flex flex-col p-8`}
          >
            <div className="flex items-center justify-center gap-2.5 mb-4">
              <AlertCircle className="w-5 h-5 text-red-400" />
              <h3 className="text-lg font-medium text-white tracking-wide m-0 leading-none mt-1">Extraction Blocked</h3>
            </div>

            <div className="flex flex-col gap-2 mb-8 items-center text-center">
              <p className="text-[14px] text-white/90 leading-relaxed m-0 px-2 max-w-[90%] mx-auto font-medium">
                YouTube is currently rate-limiting your connection (HTTP 429).
              </p>
              <p className="text-[13px] text-white/60 leading-relaxed m-0 px-2 max-w-[90%] mx-auto">
                Try connecting to a VPN or waiting a few minutes to resolve this issue.
              </p>
            </div>

            <div className="flex justify-center gap-6 w-full">
              <button
                className="py-2.5 px-8 text-sm font-medium text-white/90 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-colors border-none cursor-pointer"
                onClick={() => setYtdlpRateLimitNotify(false)}
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>

        <div
          className={`video-container group ${!isPlaying ? "paused" : ""} ${isSettingsOpen ? "settings-open" : ""
            } ${!showControls && isPlaying && !isSettingsOpen ? "fade-out" : ""}`}
          id="video-container"
          onMouseMove={resetControlsTimer}
          onMouseLeave={hideControlsNow}
        >
          <video
            id="main-video"
            ref={videoRef}
            src={(!isHlsSource && !isDashSource) ? videoSrc || undefined : undefined}
            playsInline
            preload="auto"
            onError={stableHandleVideoError}
            onClick={(e) => {
              if (e.detail === 1) handlePlayPause();
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              toggleFullscreen();
            }}
            style={vrModeActive ? { opacity: 0, pointerEvents: 'none' } : undefined}
          ></video>

          {/* VR / 360° WebGL Canvas Overlay */}
          <VRViewport
            videoRef={videoRef}
            projection={vrProjection}
            eye={vrEye}
            fov={vrFov}
            active={vrModeActive}
            sensitivity={vrSensitivity}
            invertY={vrInvertY}
            onFovChange={setVrFov}
            resetSignal={vrResetSignal}
          />

          {/* TTML rendering div for Shaka Player encrypted TTML/IMSC1 subtitles */}
          <div
            ref={ttmlRenderingRef}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 2,
              overflow: 'hidden',
            }}
          />

          <canvas
            ref={overlayCanvasRef}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              pointerEvents: 'none',
              zIndex: 2,
              opacity: 0,
            }}
          />

          {isCustomPipActive && (
            <div className="custom-pip-overlay">
              <div className="custom-pip-top-bar">
                <button onClick={(e) => { e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("window-minimize"); }}>
                  <Minus className="h-4 w-4" />
                </button>
                <button onClick={(e) => { e.stopPropagation(); togglePip(); }}>
                  <SquareArrowOutUpRight className="h-4 w-4" />
                </button>
                <button onClick={(e) => { e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("window-close"); }}>
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="custom-pip-center">
                <button className="custom-pip-btn large" onClick={(e) => { e.stopPropagation(); handlePlayPause(); }}>
                  {isPlaying ? <RoundedPause className="h-8 w-8 text-white" /> : <RoundedPlay className="h-8 w-8 text-white" />}
                </button>
              </div>
            </div>
          )}
          {audioSrc && <audio
            ref={audioRef}
            src={audioSrc}
            preload="auto"
            style={{ display: 'none' }}
            onLoadStart={() => {
              console.log('[AUDIO-EL] loadstart');
            }}
            onLoadedMetadata={() => {
              const audio = audioRef.current;
              const video = videoRef.current;
              if (!audio || !video) return;
              console.log(`[AUDIO-EL] loadedmetadata: dur=${audio.duration.toFixed(2)}, videoTime=${video.currentTime.toFixed(2)}, audioTime=${audio.currentTime.toFixed(2)}`);
              audio.volume = volumeRef.current;
              audio.muted = isMutedRef.current;
              audio.playbackRate = video.playbackRate || playbackSpeedRef.current || 1;

              if (audioSwitchStateRef.current.active) {
                completeAudioSwitchIfReady(audio);
              } else {
                const target = targetAudioSwitchTimeRef.current;
                if (target > 0.05 && Math.abs(audio.currentTime - target) > 0.3) {
                  audio.currentTime = target;
                }
              }
            }}
            onCanPlay={() => {
              const audio = audioRef.current;
              const video = videoRef.current;
              if (!audio || !video) return;
              isAudioBufferingSeekRef.current = false;

              if (audioSwitchStateRef.current.active) {
                completeAudioSwitchIfReady(audio);
                return;
              }

              // Release video hold if video was waiting for audio to buffer
              if (bufferStallPlaybackRateRef.current !== null && !shakaRef.current) {
                console.log('[AUDIO-SYNC] Separate audio ready — releasing video hold (rate=' + bufferStallPlaybackRateRef.current + ')');
                video.playbackRate = bufferStallPlaybackRateRef.current;
                bufferStallPlaybackRateRef.current = null;
                setIsOnlineLoading(false);
              }

              if (!video.paused && !video.ended && audio.paused) {
                audio.play().catch(e => console.warn('[AUDIO-EL] canplay play error:', e));
              }
            }}
            onCanPlayThrough={() => {
              const audio = audioRef.current;
              if (!audio) return;
              if (audioSwitchStateRef.current.active) {
                completeAudioSwitchIfReady(audio);
              }
            }}
            onPlaying={() => {
              const audio = audioRef.current;
              const video = videoRef.current;
              isAudioBufferingSeekRef.current = false;

              if (audioSwitchStateRef.current.active) {
                completeAudioSwitchIfReady(audio);
                return;
              }

              if (bufferStallPlaybackRateRef.current !== null && video && !shakaRef.current) {
                console.log('[AUDIO-SYNC] Audio playing — releasing video hold');
                video.playbackRate = bufferStallPlaybackRateRef.current;
                bufferStallPlaybackRateRef.current = null;
                setIsOnlineLoading(false);
              }
            }}
            onPause={() => {
              console.log(`[AUDIO-EL] pause at audioTime=${audioRef.current?.currentTime.toFixed(2)}`);
            }}
            onWaiting={() => {
              console.log(`[AUDIO-EL] waiting: readyState=${audioRef.current?.readyState}, audioTime=${audioRef.current?.currentTime.toFixed(2)}`);
            }}
            onSeeking={() => {
              console.log(`[AUDIO-EL] seeking: audioTime=${audioRef.current?.currentTime.toFixed(2)}`);
            }}
            onSeeked={() => {
              console.log(`[AUDIO-EL] seeked: audioTime=${audioRef.current?.currentTime.toFixed(2)}`);
              const audio = audioRef.current;
              const video = videoRef.current;
              if (!audio || !video) return;
              isAudioBufferingSeekRef.current = false;

              if (audioSwitchStateRef.current.active) {
                completeAudioSwitchIfReady(audio);
              }
            }}
            onError={(e) => {
              console.error('[AUDIO-EL] error:', (e.target as HTMLAudioElement)?.error);
              if (
                isYoutubeStreamRef.current &&
                audioSrcRef.current &&
                youtubeProgressiveAudioRecoveryRef.current < 1
              ) {
                youtubeProgressiveAudioRecoveryRef.current += 1;
                console.warn('[AUDIO-EL] Attempting single-shot YouTube progressive recovery...');
                if (requestYoutubeQualityRefresh()) {
                  return;
                }
              }
              if (audioSwitchWatchdogRef.current) {
                clearTimeout(audioSwitchWatchdogRef.current);
                audioSwitchWatchdogRef.current = null;
              }
              audioSwitchStateRef.current = finishAudioSwitch(audioSwitchSeqRef.current);
              isAudioSwitchingRef.current = false;
              resumeAfterAudioSwitchRef.current = false;
              setIsOnlineLoading(false);
              setOnlineLoadingText("");
              unfreezeFrame(true);
              if (videoRef.current) {
                videoRef.current.muted = isMutedRef.current;
              }
            }}
          ></audio>}

          <div
            className={`online-loading-overlay ${isOnlineLoading ? "active" : ""}`}
            role="status"
            aria-hidden={!isOnlineLoading}
            aria-label={onlineLoadingText || "Loading media"}
          >
            <div className="frosted-spinner-backdrop">
              <svg className="spinner" viewBox="0 0 50 50" aria-hidden="true">
                <circle className="path" cx="25" cy="25" r="20"></circle>
              </svg>
            </div>
          </div>

          {!isFullscreen && !isCustomPipActive && (
            <>
              {/* Invisible full-width drag region at the top */}
              <div
                className="absolute top-0 left-0 w-full h-10 z-[510]"
                style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
              />
              <div
                className="absolute top-4 right-4 z-[520] flex gap-2 transition-opacity duration-300"
                style={{
                  opacity: showControls || !isPlaying || isSettingsOpen || activeMenu ? 1 : 0,
                  pointerEvents: showControls || !isPlaying || isSettingsOpen || activeMenu ? "auto" : "none",
                } as React.CSSProperties}
              >
                <button
                  onClick={handleMinimize}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[rgba(20,20,20,0.58)] transition-colors hover:bg-white/10"
                  style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                  title="Minimize"
                >
                  <Minus className="h-4 w-4 text-white/80" />
                </button>
                <button
                  onClick={handleMaximize}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[rgba(20,20,20,0.58)] transition-colors hover:bg-white/10"
                  style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                  title="Maximize"
                >
                  <Maximize2 className="h-4 w-4 text-white/80" />
                </button>
                <button
                  onClick={handleClose}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-[rgba(20,20,20,0.58)] transition-colors hover:bg-white/10"
                  style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
                  title="Close"
                >
                  <X className="h-4 w-4 text-white/80" />
                </button>
              </div>
            </>
          )}

          {/* ── Top-Left Collapsible Menu Bar ── */}
          {!isCustomPipActive && (
            <motion.div
              className={`topmenu-bar absolute top-4 left-4 z-[520] flex items-center rounded-full bg-[rgba(20,20,20,0.58)] shadow-xl transition-opacity duration-300 ${isTopMenuExpanded ? "" : "overflow-hidden"}`}
              style={{
                opacity: showControls || !isPlaying || isSettingsOpen || activeMenu ? 1 : 0,
                pointerEvents: showControls || !isPlaying || isSettingsOpen || activeMenu ? "auto" : "none",
                WebkitAppRegion: "no-drag"
              } as React.CSSProperties}
              animate={{
                width: isTopMenuExpanded ? "auto" : "36px",
              }}
              initial={false}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              onMouseEnter={() => { clearTopMenuTimers(); setShowControls(true); }}
              onMouseLeave={() => scheduleTopMenuClose(320)}
            >
              <AnimatePresence initial={false}>
                {isTopMenuExpanded && (
                  <motion.div
                    initial={{ opacity: 0, width: 0 }}
                    animate={{ opacity: 1, width: "auto" }}
                    exit={{ opacity: 0, width: 0 }}
                    transition={{ duration: 0.2 }}
                    className="flex items-center overflow-hidden whitespace-nowrap pl-2"
                    style={{ overflow: "visible" }}
                  >
                    {/* ── Media Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "media" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("media")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "media" ? null : "media"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Media
                      {activeMenu === "media" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setLoaderTab("local"); setLoaderOnlyPlaylist(false); setIsLoaderOpen(true); }}>
                            <span className="topmenu-item-label">Open File</span>
                            <span className="topmenu-item-shortcut">Ctrl+O</span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setLoaderTab("online"); setLoaderOnlyPlaylist(false); setIsLoaderOpen(true); }}>
                            <span className="topmenu-item-label">Open URL</span>
                            <span className="topmenu-item-shortcut">Ctrl+U</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsMediaDetailsOpen(true); probeCurrentMedia(); }}>
                            <span className="topmenu-item-label">Media Info</span>
                            <span className="topmenu-item-shortcut">Ctrl+I</span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsEncoderOpen(true); }}>
                            <span className="topmenu-item-label">Media Encoder</span>
                            <span className="topmenu-item-shortcut">Ctrl+E</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Playback Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "playback" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("playback")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "playback" ? null : "playback"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Playback
                      {activeMenu === "playback" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handlePlayPause(); }}>
                            <span className="topmenu-item-label">{isPlaying ? "Pause" : "Play"}</span>
                            <span className="topmenu-item-shortcut">Space</span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handleStop(); }}>
                            <span className="topmenu-item-label">Stop</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div
                            className="topmenu-submenu-wrapper topmenu-item"
                            onMouseEnter={() => openTopSubmenu("speed")}
                            onMouseLeave={() => scheduleTopSubmenuClose(320)}
                          >
                            <span className="topmenu-item-label">Speed</span>
                            <span className="topmenu-item-shortcut">{playbackSpeed}x</span>
                            <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                            {activeSubmenu === "speed" && (
                              <div className="topmenu-submenu" onMouseEnter={() => clearTopMenuTimers()} onMouseLeave={() => scheduleTopSubmenuClose(300)}>
                                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(s => (
                                  <div key={s} className="topmenu-item" onClick={() => { closeTopMenuNow(); changeSpeed(s); }}>
                                    <div className="topmenu-item-check">
                                      {playbackSpeed === s && (
                                        <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                      )}
                                    </div>
                                    <span className="topmenu-item-label">{s}x</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10); }}>
                            <span className="topmenu-item-label">Jump Backward 10s</span>
                            <span className="topmenu-item-shortcut"><ArrowLeft className="w-3 h-3 inline-block" /></span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (videoRef.current) videoRef.current.currentTime = Math.min(duration, videoRef.current.currentTime + 10); }}>
                            <span className="topmenu-item-label">Jump Forward 10s</span>
                            <span className="topmenu-item-shortcut"><ArrowRight className="w-3 h-3 inline-block" /></span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Audio Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "audio" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("audio")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "audio" ? null : "audio"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Audio
                      {activeMenu === "audio" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          {availableAudioTracks.length > 0 && (
                            <>
                              <div
                                className="topmenu-submenu-wrapper topmenu-item"
                                onMouseEnter={() => openTopSubmenu("audiotrack")}
                                onMouseLeave={() => scheduleTopSubmenuClose(320)}
                              >
                                <span className="topmenu-item-label">Audio Track</span>
                                <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                                {activeSubmenu === "audiotrack" && (
                                  <div
                                    className="topmenu-submenu custom-scrollbar"
                                    style={{ maxHeight: 300, overflowY: "auto", minWidth: 200, maxWidth: 340 }}
                                    onMouseEnter={() => clearTopMenuTimers()}
                                    onMouseLeave={() => scheduleTopSubmenuClose(300)}
                                  >
                                    {availableAudioTracks.map(t => (
                                      <div
                                        key={t.id}
                                        className="topmenu-item"
                                        onClick={() => {
                                          closeTopMenuNow();
                                          handleAudioTrackChange(t.index, t.title || t.label);
                                        }}
                                      >
                                        <div className="topmenu-item-check">
                                          {(selectedAudioTrackId === t.id || selectedAudioTrackId === String(t.index)) && (
                                            <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                          )}
                                        </div>
                                        <span className="topmenu-item-label flex items-center gap-1.5">
                                          {t.badge && <span className="format-badge">{t.badge}</span>}
                                          <span className="max-w-[260px] truncate">{stripTrackBadgePrefix(t.title || t.label, t.badge)}</span>
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="topmenu-divider" />
                            </>
                          )}
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); applyVolume(Math.min(1, volume + 0.1)); }}>
                            <span className="topmenu-item-label">Volume Up</span>
                            <span className="topmenu-item-shortcut"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline-block opacity-70"><path d="m5 12 7-7 7 7" /><path d="M12 19V5" /></svg></span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); applyVolume(Math.max(0, volume - 0.1)); }}>
                            <span className="topmenu-item-label">Volume Down</span>
                            <span className="topmenu-item-shortcut"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline-block opacity-70"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg></span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleMute(); }}>
                            <div className="topmenu-item-check">
                              {isMuted && (
                                <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                              )}
                            </div>
                            <span className="topmenu-item-label">Mute</span>
                            <span className="topmenu-item-shortcut">M</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('audio'); setIsPrefsOpen(true); }}>
                            <span className="topmenu-item-label">Audio Settings…</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Subtitle Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "subtitle" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("subtitle")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "subtitle" ? null : "subtitle"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Subtitle
                      {activeMenu === "subtitle" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          <div className="topmenu-item" onClick={() => {
                            closeTopMenuNow();
                            selectSubtitle(null).catch(console.error);
                          }}>
                            <div className="topmenu-item-check">
                              {(caption === "Off" || selectedSubtitleId === "off") && (
                                <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                              )}
                            </div>
                            <span className="topmenu-item-label">Off</span>
                          </div>

                          <div className="topmenu-divider" />

                          {availableTextTracks.length > 0 && (
                            <>
                              <div
                                className="topmenu-submenu-wrapper topmenu-item"
                                onMouseEnter={() => openTopSubmenu("subtitletrack")}
                                onMouseLeave={() => scheduleTopSubmenuClose(320)}
                              >
                                <span className="topmenu-item-label">Subtitle Tracks</span>
                                <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                                {activeSubmenu === "subtitletrack" && (
                                  <div
                                    className="topmenu-submenu custom-scrollbar"
                                    style={{ maxHeight: 300, overflowY: "auto", minWidth: 200, maxWidth: 340 }}
                                    onMouseEnter={() => clearTopMenuTimers()}
                                    onMouseLeave={() => scheduleTopSubmenuClose(300)}
                                  >
                                    {availableTextTracks.map((t) => (
                                      <div
                                        key={t.id}
                                        className="topmenu-item"
                                        onClick={() => {
                                          closeTopMenuNow();
                                          selectSubtitle(t).catch(console.error);
                                        }}
                                      >
                                        <div className="topmenu-item-check">
                                          {(selectedSubtitleId === t.id) && (
                                            <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                          )}
                                        </div>
                                        <span className="topmenu-item-label flex items-center gap-1.5">
                                          <span className="format-badge">{t.badge || "SUB"}</span>
                                          <span className="max-w-[260px] truncate">{t.label}</span>
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="topmenu-divider" />
                            </>
                          )}

                          <div className="topmenu-item" onClick={() => { void openSubtitleFileDialog(); setTimeout(() => closeTopMenuNow(), 100); }}>
                            <span className="topmenu-item-label">Load Subtitle File…</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('subtitles'); setIsPrefsOpen(true); }}>
                            <span className="topmenu-item-label">Subtitle Settings…</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Video Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "video" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("video")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "video" ? null : "video"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Video
                      {activeMenu === "video" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleFullscreen(); }}>
                            <div className="topmenu-item-check">
                              {isFullscreen && (
                                <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                              )}
                            </div>
                            <span className="topmenu-item-label">Fullscreen</span>
                            <span className="topmenu-item-shortcut">F</span>
                          </div>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); togglePip(); }}>
                            <span className="topmenu-item-label">Picture-in-Picture</span>
                            <span className="topmenu-item-shortcut">I</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handleScreenshot(); }}>
                            <span className="topmenu-item-label">Screenshot</span>
                            <span className="topmenu-item-shortcut">Ctrl+S</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('video'); setIsPrefsOpen(true); }}>
                            <span className="topmenu-item-label">Video Settings…</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Tools Menu ── */}
                    <div
                      className={`topmenu-label ${activeMenu === "tools" ? "active" : ""}`}
                      onMouseEnter={() => openTopMenu("tools")}
                      onClick={(e) => {
                        if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                        e.stopPropagation();
                        clearTopMenuTimers();
                        setActiveMenu((prev) => (prev === "tools" ? null : "tools"));
                        setActiveSubmenu(null);
                      }}
                    >
                      Tools
                      {activeMenu === "tools" && (
                        <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsDownloadOpen(prev => !prev); }}>
                            <span className="topmenu-item-label">Downloads</span>
                            <span className="topmenu-item-shortcut">Ctrl+D</span>
                          </div>
                          <div
                            className="topmenu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (settingsCloseTimeoutRef.current) {
                                clearTimeout(settingsCloseTimeoutRef.current);
                                settingsCloseTimeoutRef.current = null;
                              }
                              closeTopMenuNow();
                              setShowControls(true);
                              setIsSettingsOpen((prev) => !prev);
                            }}
                          >
                            <span className="topmenu-item-label">Quick Settings</span>
                            <span className="topmenu-item-shortcut">Ctrl+Shift+S</span>
                          </div>
                          <div
                            className="topmenu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              closeTopMenuNow();
                              setIsPrefsOpen(true);
                            }}
                          >
                            <span className="topmenu-item-label">Settings Panel</span>
                            <span className="topmenu-item-shortcut">Ctrl+,</span>
                          </div>
                          <div className="topmenu-divider" />
                          <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleAlwaysOnTop(); }}>
                            <div className="topmenu-item-check">
                              {isAlwaysOnTop && (
                                <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                              )}
                            </div>
                            <span className="topmenu-item-label">Always on Top</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── Scraping Menu (PW build only) ── */}
                    {typeof __AETHER_PW__ !== 'undefined' && __AETHER_PW__ && (
                      <div
                        className={`topmenu-label ${activeMenu === "scraping" ? "active" : ""}`}
                        onMouseEnter={() => openTopMenu("scraping")}
                        onClick={(e) => {
                          if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                          e.stopPropagation();
                          clearTopMenuTimers();
                          setActiveMenu((prev) => (prev === "scraping" ? null : "scraping"));
                          setActiveSubmenu(null);
                        }}
                      >
                        Scraping
                        {activeMenu === "scraping" && (
                          <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                            {/* Browser Mode */}
                            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingHeadless(); }}>
                              <div className="topmenu-item-check">
                                {scrapingHeadless && (
                                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                )}
                              </div>
                              <span className="topmenu-item-label">Headless Mode</span>
                            </div>
                            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (scrapingHeadless) toggleScrapingHeadless(); }}>
                              <div className="topmenu-item-check">
                                {!scrapingHeadless && (
                                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                )}
                              </div>
                              <span className="topmenu-item-label">Headful Mode</span>
                            </div>
                            <div className="topmenu-divider" />
                            {/* Stealth & AdBlock */}
                            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingStealth(); }}>
                              <div className="topmenu-item-check">
                                {scrapingStealth && (
                                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                )}
                              </div>
                              <span className="topmenu-item-label">Stealth Plugin</span>
                            </div>
                            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingAdblock(); }}>
                              <div className="topmenu-item-check">
                                {scrapingAdblock && (
                                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                )}
                              </div>
                              <span className="topmenu-item-label">Ad Blocker</span>
                            </div>
                            <div className="topmenu-divider" />
                            {/* Timeout Submenu */}
                            <div
                              className="topmenu-submenu-wrapper topmenu-item"
                              onMouseEnter={() => openTopSubmenu("scraping-timeout")}
                              onMouseLeave={() => scheduleTopSubmenuClose(320)}
                            >
                              <span className="topmenu-item-label">Timeout</span>
                              <span className="topmenu-item-shortcut">{scrapingTimeout}s</span>
                              <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                              {activeSubmenu === "scraping-timeout" && (
                                <div className="topmenu-submenu" onMouseEnter={() => clearTopMenuTimers()} onMouseLeave={() => scheduleTopSubmenuClose(300)}>
                                  {[30, 45, 60, 90, 120].map(t => (
                                    <div key={t} className="topmenu-item" onClick={() => { setScrapingTimeout(t); closeTopMenuNow(); }}>
                                      <div className="topmenu-item-check">
                                        {scrapingTimeout === t && (
                                          <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                                        )}
                                      </div>
                                      <span className="topmenu-item-label">{t}s</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="mx-1 h-4 w-[1px] bg-white/20"></div>
                  </motion.div>
                )}
              </AnimatePresence>

              <button
                onClick={() => { setIsTopMenuExpanded(!isTopMenuExpanded); closeTopMenuNow(); }}
                className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10"
                title={isTopMenuExpanded ? "Collapse Menu" : "Expand Menu"}
              >
                <motion.div
                  animate={{ rotate: isTopMenuExpanded ? -90 : 90 }}
                  transition={{ type: "spring", stiffness: 300, damping: 30 }}
                >
                  <ChevronUp className="h-5 w-5" />
                </motion.div>
              </button>
            </motion.div>
          )}




          <input type="file" ref={fileInputRef} accept="video/*,.m3u8,.m3u" onChange={handleFileLoad} className="hidden" />
          <input
            type="file"
            ref={subtitleInputRef}
            accept=".srt,.vtt,.ass,.ssa"
            onChange={handleCustomSubtitleLoad}
            className="hidden"
          />

          {!assMode && (
            <div
              className={`subtitle-overlay md:w-3/4 ${finalSubtitleText ? "opacity-100" : "opacity-0"}`}
              style={{
                bottom: showControls || !isPlaying || isSettingsOpen ? "112px" : "62px",
                transform: `translateX(-50%) ${finalSubtitleText ? "translateY(0)" : "translateY(10px)"} translateZ(0)`,
                backdropFilter: "blur(0px)",
                isolation: "isolate",
              }}
            >
              {finalSubtitleText && (
                <p
                  className="cinematic-subtitle"
                  style={{
                    fontSize: `${subtitleFontSize}px`,
                    fontFamily: `"${subtitleFontFamily}", sans-serif`,
                    fontWeight: subtitleFontWeight,
                    color: subtitleColor,
                  }}
                >
                  {renderSafeSubtitleNodes(finalSubtitleText)}
                </p>
              )}
            </div>
          )}

          {tlsCertPrompt && (
            <div className="fixed bottom-24 left-1/2 z-[120] flex max-w-lg -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-400/35 bg-zinc-950/95 px-4 py-3 text-xs text-white shadow-2xl backdrop-blur-md">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-amber-200">Untrusted HTTPS Certificate</p>
                <p className="truncate text-white/70">
                  {tlsCertPrompt.host} ({tlsCertPrompt.error})
                </p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const electron = getElectronApi();
                  if (electron?.ipcRenderer?.invoke) {
                    await electron.ipcRenderer.invoke("tls:allow-host", {
                      host: tlsCertPrompt.host,
                      url: tlsCertPrompt.url,
                      fingerprint: tlsCertPrompt.fingerprint ?? null,
                    });
                  }
                  const retryUrl = tlsCertPrompt.url;
                  setTlsCertPrompt(null);
                  if (retryUrl) void handleLoadUrl(retryUrl);
                }}
                className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 font-medium text-amber-200 transition hover:bg-amber-500/35"
              >
                Trust for Session
              </button>
              <button
                type="button"
                onClick={() => setTlsCertPrompt(null)}
                className="shrink-0 rounded-lg bg-white/10 px-2 py-1 text-white/70 transition hover:bg-white/20"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className={`status-overlay ${statusOverlay.active ? "active" : ""} ${["play", "pause", "volume-1", "volume-2", "volume-x"].includes(statusOverlay.icon) ? "circle-bg" : ""}`}>{renderStatusIcon()}</div>

          <div className={`ripple ${rippleLeft ? "active" : ""}`} id="seek-ripple-left">
            <ChevronLeft className="h-16 w-16" />
          </div>
          <div className={`ripple ${rippleRight ? "active" : ""}`} id="seek-ripple-right">
            <ChevronRight className="h-16 w-16" />
          </div>

          <div
            className="z-1 absolute inset-y-0 left-0 w-1/4"
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (videoRef.current) {
                videoRef.current.currentTime -= 10;
                triggerRipple("left");
              }
            }}
          ></div>
          <div
            className="z-1 absolute inset-y-0 right-0 w-1/4"
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (videoRef.current) {
                videoRef.current.currentTime += 10;
                triggerRipple("right");
              }
            }}
          ></div>

          <div
            className={`settings-menu bg-[rgba(20,20,20,0.58)] rounded-[12px] border border-white/10 ${isSettingsOpen ? "active" : ""} z-[120]`}
            ref={settingsMenuRef}
            style={{
              "--settings-menu-height":
                activeSubmenu === "audio" && availableAudioTracks.length > 4
                  ? `${Math.min(312, 48 + availableAudioTracks.length * 42)}px`
                  : "175px"
            } as React.CSSProperties}
          >
            <div
              className="settings-view-container"
              style={{ transform: activeSubmenu ? "translateX(-50%)" : "translateX(0%)" }}
            >
              <div className="settings-pane">
                <div className="settings-scroll-area flex-1 py-1" style={{ overflowY: "hidden" }}>
                  <div className="settings-item" onClick={() => setActiveSubmenu("quality")}>
                    <AdjustIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                    <span>Quality</span>
                    <span className="mr-2 ml-auto text-xs opacity-60">{quality}</span>
                    <ChevronRight className="h-4 w-4" />
                  </div>
                  <div className="settings-item" onClick={() => setActiveSubmenu("speed")}>
                    <SpeedIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                    <span>Playback speed</span>
                    <span className="mr-2 ml-auto text-xs opacity-60">{playbackSpeed}x</span>
                    <ChevronRight className="h-4 w-4" />
                  </div>
                  <div className="settings-item" onClick={() => setActiveSubmenu("captions")}>
                    <NormalClosedCaptionIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                    <span>Captions</span>
                    <span className="mr-2 ml-auto max-w-[80px] truncate text-right text-xs opacity-60">{caption === "Off" ? "Off" : selectedSubtitleLabel}</span>
                    <ChevronRight className="h-4 w-4" />
                  </div>
                  <div className="settings-item" onClick={() => setActiveSubmenu("audio")}>
                    <AudioLinesIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                    <span>Audio Track</span>
                    <span className="mr-2 ml-auto max-w-[80px] truncate text-right text-xs opacity-60">{audioTrack}</span>
                    <ChevronRight className="h-4 w-4" />
                  </div>
                </div>
              </div>

              <div className="settings-pane">
                {activeSubmenu && (
                  <>
                    <div className="submenu-header">
                      <div
                        className="back-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveSubmenu(null);
                        }}
                      >
                        <ArrowLeft className="h-5 w-5" />
                      </div>
                      <span className="text-sm font-medium">
                        {activeSubmenu === "quality" && "Quality"}
                        {activeSubmenu === "speed" && "Playback speed"}
                        {activeSubmenu === "captions" && "Captions"}
                        {activeSubmenu === "audio" && "Audio Track"}
                      </span>
                    </div>
                    <div className="submenu-options settings-scroll-area flex min-h-0 flex-1 flex-col py-1">
                      {activeSubmenu === "speed" && (
                        <div className="flex flex-col px-4 pb-1 h-full justify-between">
                          <div className="flex justify-center items-center mb-1 mt-1">
                            <span className="text-xl font-semibold text-white/80 tracking-wide">{playbackSpeed.toFixed(2)}x</span>
                          </div>

                          <div className="flex items-center gap-4 mb-3">
                            <button
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[rgba(255,255,255,0.1)] transition-colors hover:bg-[rgba(255,255,255,0.2)] active:scale-95"
                              onClick={(e) => { e.stopPropagation(); changeSpeed(Math.max(0.1, playbackSpeed - 0.25)); }}
                            >
                              <Minus className="h-3.5 w-3.5 text-white/80" />
                            </button>

                            <div className="relative flex-1 flex items-center h-full">
                              <input
                                type="range"
                                min="0.1"
                                max="5"
                                step="0.05"
                                value={playbackSpeed}
                                onChange={(e) => { e.stopPropagation(); changeSpeed(parseFloat(e.target.value)); }}
                                className="speed-slider"
                              />
                            </div>

                            <button
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[rgba(255,255,255,0.1)] transition-colors hover:bg-[rgba(255,255,255,0.2)] active:scale-95"
                              onClick={(e) => { e.stopPropagation(); changeSpeed(Math.min(5, playbackSpeed + 0.25)); }}
                            >
                              <Plus className="h-3.5 w-3.5 text-white/80" />
                            </button>
                          </div>

                          <div className="flex justify-between items-end gap-2">
                            {[1.0, 1.25, 1.5, 2.0, 3.0].map((speed) => (
                              <div key={speed} className="relative flex flex-col items-center flex-1">
                                <button
                                  onClick={(e) => { e.stopPropagation(); changeSpeed(speed); }}
                                  className={`flex h-8 w-full items-center justify-center rounded-full text-sm font-medium transition-all active:scale-95 ${playbackSpeed === speed ? 'bg-white/90 text-black' : 'bg-[rgba(255,255,255,0.1)] text-white/80 hover:bg-[rgba(255,255,255,0.2)]'}`}
                                >
                                  {speed === 1.25 ? '1.25' : speed.toFixed(1)}
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeSubmenu === "quality" &&
                        qualityOptions.map((opt) => {
                          let baseLabel = opt.label;
                          let bitrateStr = null;

                          if (baseLabel.includes(' · ')) {
                            const parts = baseLabel.split(' · ');
                            baseLabel = parts[0];
                            bitrateStr = parts[1].replace('M', ' Mbps');
                          } else if (baseLabel.includes(' (')) {
                            const match = baseLabel.match(/(.+?)\s*\((.+?)\)/);
                            if (match) {
                              baseLabel = match[1];
                              bitrateStr = match[2];
                            }
                          }

                          const isAutoSelected = selectedQualityValueRef.current === '-1' || selectedQualityValueRef.current === 'Auto';
                          const isSelected = selectedQualityValueRef.current === opt.value ||
                            (selectedQualityValueRef.current === 'Default' && quality === opt.label) ||
                            (!isAutoSelected && (quality === opt.label || quality === baseLabel));

                          return (
                            <div
                              key={opt.value}
                              className={`settings-item ${isSelected ? "selected" : ""}`}
                              style={{ fontWeight: isSelected ? "500" : "400" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleQualityChange(opt.value, opt.label);
                                setTimeout(() => setActiveSubmenu(null), 200);
                              }}
                            >
                              <div className="flex flex-1 min-w-0 items-center gap-1.5 flex-wrap">
                                {streamVideoCodec && streamVideoCodec !== 'Unknown' ? (
                                  <span className="format-badge flex-shrink-0">
                                    {streamVideoCodec.toUpperCase()}
                                  </span>
                                ) : opt.format && opt.format !== 'UND' ? (
                                  <span className="format-badge flex-shrink-0">
                                    {opt.format}
                                  </span>
                                ) : null}
                                {hdrType && (
                                  <span className="format-badge flex-shrink-0" style={{ background: hdrType === 'Dolby Vision' ? 'linear-gradient(135deg, #1a1a2e, #16213e)' : undefined, color: hdrType === 'Dolby Vision' ? '#d4af37' : hdrType === 'HDR10' ? '#00bfff' : hdrType === 'HLG' ? '#7fdbca' : undefined, borderColor: hdrType === 'Dolby Vision' ? '#d4af37' : hdrType === 'HDR10' ? '#00bfff' : hdrType === 'HLG' ? '#7fdbca' : undefined }}>
                                    {hdrType}
                                  </span>
                                )}
                                <span className="truncate">{baseLabel}</span>
                                {bitrateStr && (
                                  <span className="text-white/40 flex-shrink-0">
                                    {bitrateStr}
                                  </span>
                                )}
                              </div>
                              {isSelected && (
                                <Check className="ml-auto h-4 w-4 flex-shrink-0 text-white" style={{ strokeWidth: "3px" }} />
                              )}
                            </div>
                          );
                        })}
                      {activeSubmenu === "captions" && (
                        <>
                          <div
                            className={`settings-item ${caption === "Off" || selectedSubtitleId === "off" ? "selected" : ""}`}
                            style={{ fontWeight: caption === "Off" || selectedSubtitleId === "off" ? "500" : "400" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCaption("Off");
                              setSelectedSubtitleLabel("Off");
                              setSelectedSubtitleId("off");
                              setSubtitles([]);
                              setEmbeddedSubtitleText("");
                              disableAssMode();
                              disableEmbeddedTracks();
                              if (isDemuxedLocalFile) {
                                const electron = getElectronApi();
                                if (electron?.ipcRenderer?.invoke) {
                                  void electron.ipcRenderer.invoke("demux:setTracks", {
                                    subtitleIndex: null,
                                  }).then((trackResult: any) => {
                                    if (trackResult && !trackResult.error) {
                                      applyDemuxTrackState(trackResult);
                                    }
                                  }).catch(() => { });
                                }
                              }
                              setTimeout(() => setActiveSubmenu(null), 200);
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span>Off</span>
                            </div>
                            <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                          </div>

                          <div
                            className="settings-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openSubtitleFileDialog();
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span>Captions</span>
                            </div>
                            <Plus
                              className="ml-auto h-4 w-4"
                              style={{ strokeWidth: "2px", marginLeft: "auto" }}
                            />
                          </div>

                          {availableTextTracks.map((track) => (
                            <div
                              key={track.id}
                              className={`settings-item ${caption !== "Off" && selectedSubtitleId === track.id ? "selected" : ""}`}
                              style={{ fontWeight: caption !== "Off" && selectedSubtitleId === track.id ? "500" : "400" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                selectSubtitle(track).catch(console.error);
                                setTimeout(() => setActiveSubmenu(null), 200);
                              }}
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                {track.badge && (
                                  <span className="format-badge">{track.badge}</span>
                                )}
                                <span className="max-w-[240px] truncate">
                                  {track.label}
                                </span>
                              </div>
                              <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                            </div>
                          ))}
                        </>
                      )}
                      {activeSubmenu === "audio" &&
                        (availableAudioTracks.length > 0 ? (
                          availableAudioTracks.map((track) => {
                            const displayLabel = stripTrackBadgePrefix(track.title || track.label || "", track.badge);
                            return (
                              <div
                                key={track.id + track.index}
                                className={`settings-item ${selectedAudioTrackId === String(track.id || track.index) || selectedAudioTrackId === String(track.index) ? "selected" : ""}`}
                                style={{ fontWeight: selectedAudioTrackId === String(track.id || track.index) || selectedAudioTrackId === String(track.index) ? "500" : "400" }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAudioTrackChange(track.index, track.label);
                                  setTimeout(() => setActiveSubmenu(null), 200);
                                }}
                              >
                                <div className="flex min-w-0 items-center gap-1.5">
                                  {track.badges && track.badges.length > 0 ? (
                                    track.badges.map((b: string, i: number) => (
                                      <span key={i} className="format-badge">{b}</span>
                                    ))
                                  ) : track.badge ? (
                                    <span className="format-badge">{track.badge}</span>
                                  ) : streamAudioCodec && streamAudioCodec !== 'Unknown' ? (
                                    <span className="format-badge">{streamAudioCodec.toUpperCase()}</span>
                                  ) : null}
                                  <span className="max-w-[240px] truncate">{displayLabel}</span>
                                </div>
                                <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                              </div>
                            );
                          })
                        ) : (
                          <div
                            className={`settings-item ${selectedAudioTrackId === "default" ? "selected" : ""}`}
                            style={{ fontWeight: "400" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setAudioTrack("Default");
                              setSelectedAudioTrackId("default");
                              setTimeout(() => setActiveSubmenu(null), 200);
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              {streamAudioCodec && streamAudioCodec !== 'Unknown' && (
                                <span className="format-badge">{streamAudioCodec.toUpperCase()}</span>
                              )}
                              <span className="max-w-[170px] truncate">Default</span>
                            </div>
                            <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                          </div>
                        ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          <div
            className="video-controls z-[130]"
            style={{ opacity: showControls || !isPlaying || isSettingsOpen || activeMenu ? 1 : 0 }}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div
              className="progress-area"
              ref={progressAreaRef}
              onClick={handleProgressClick}
              onMouseMove={handleProgressMouseMove}
              onMouseEnter={() => {
                if (duration > 0) setIsHoveringProgress(true);
              }}
              onMouseLeave={() => setIsHoveringProgress(false)}
            >
              <div className="progress-track" style={{ background: isYoutubeLive ? "white" : undefined }}>
                <div className="progress-bar" style={{
                  left: isYoutubeLive ? 0 : undefined,
                  right: isYoutubeLive ? 0 : undefined,
                  width: isYoutubeLive ? "auto" : `${!isYoutubeLive && duration && Number.isFinite(duration) ? (currentTime / duration) * 100 : 0}%`,
                  borderRadius: "4px"
                }}></div>

                {/* ── Chapter tick markers (thin) ── */}
                {!isYoutubeLive && chapters.length > 1 && duration > 0 && chapters.map((ch, i) => {
                  if (i === 0) return null; // no tick needed at time 0
                  const pct = (ch.startTime / duration) * 100;
                  if (pct <= 0 || pct >= 100) return null;
                  return <div key={`ch-${ch.id ?? i}`} className="chapter-tick" style={{ left: `${pct}%` }} />;
                })}

                {/* ── Part tick markers (tall, drawn after so they sit on top) ── */}
                {!isYoutubeLive && parts.length > 0 && duration > 0 && parts.map((p) => {
                  const pct = (p.startTime / duration) * 100;
                  if (pct <= 0 || pct >= 100) return null;
                  return <div key={p.id} className="part-tick" style={{ left: `${pct}%` }} />;
                })}
              </div>

              <div
                className="pointer-events-none absolute bottom-full z-50 mb-2 flex flex-col items-center transition-all duration-300 ease-out"
                style={{
                  left: `${hoverX}px`,
                  transform: `translateX(-50%) translateY(${isHoveringProgress ? "0px" : "10px"}) scale(${isHoveringProgress ? 1 : 0.95})`,
                  opacity: isHoveringProgress ? 1 : 0,
                }}
              >
                {!isOnlineVideo && (
                  <div
                    className="relative overflow-hidden rounded-lg bg-[#111] shadow-lg shadow-black/60"
                    style={{ width: "140px", aspectRatio: "16/9" }}
                  >
                    {canUseDedicatedPreview ? (
                      <>
                        <video
                          ref={previewVideoRef}
                          src={previewVideoSrc || undefined}
                          className={`h-full w-full object-cover ${previewVideoEnabled ? "opacity-100" : "opacity-0"}`}
                          preload="auto"
                          muted
                          playsInline
                        />

                        {!previewVideoEnabled && (
                          <div className="absolute inset-0 flex items-center justify-center bg-[#111] text-[11px] text-white/45">
                            No preview
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-[#111] text-[11px] text-white/45">
                        No preview
                      </div>
                    )}
                    <div className="pointer-events-none absolute inset-0 rounded-lg border border-white/10"></div>
                  </div>
                )}
                <div
                  className="time-tooltip-text mt-2 flex flex-col items-center justify-center px-3.5 py-1 text-white"
                  style={{
                    borderRadius: "18px",
                    background: "rgba(0, 0, 0, 0.3)",
                    textShadow: "rgb(0, 0, 0) 0px 0px 2px",
                  }}
                >
                  {(() => {
                    const hoveredPart = parts.length
                      ? [...parts].reverse().find((p) => hoverTime >= p.startTime)
                      : null;
                    const hoveredChapter = chapters.find((ch) => hoverTime >= ch.startTime && hoverTime < ch.endTime);
                    if (!hoveredChapter && !hoveredPart) return null;
                    return (
                      <span className="chapter-tooltip-title">
                        {hoveredPart ? `${hoveredPart.title}` : ""}
                        {hoveredPart && hoveredChapter ? " · " : ""}
                        {hoveredChapter ? hoveredChapter.title : ""}
                      </span>
                    );
                  })()}
                  {formatTime(hoverTime)}
                </div>
              </div>
            </div>

            <div className="control-bar-content justify-between">
              <div className="flex items-center gap-2">
                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(handlePlayPause)} className="play-btn-pill">
                    {isPlaying ? <RoundedPause className="h-6 w-6" /> : <RoundedPlay className="h-6 w-6" />}
                  </button>
                  <div className="tooltip">
                    <span>{isPlaying ? "Pause" : "Play"}</span>
                    <span className="tooltip-keyboard-shortcut">K</span>
                  </div>
                </div>

                <div
                  className="volume-container"
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <div className="tooltip-container relative">
                    <button
                      className="volume-mute-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeSettingsPanel(toggleMute);
                      }}
                    >
                      <VolumeIcon className="h-6 w-6" />
                    </button>
                    <div className="tooltip">
                      <span>{isMuted ? "Unmute" : "Mute"}</span>
                      <span className="tooltip-keyboard-shortcut">M</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    className="volume-slider"
                    min="0"
                    max="1"
                    step="0.05"
                    value={isMuted ? 0 : volume}
                    onChange={handleVolumeChange}
                    onClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                  />
                </div>

                <div className="time-display-pill text-sm font-normal tabular-nums tracking-wide">
                  {isYoutubeLive ? (
                    <div className="flex items-center overflow-hidden">
                      <span className="format-badge" style={{ color: "rgba(255, 255, 255, 0.7)", width: "auto", minWidth: "auto", padding: "0 4px" }}>Live</span>
                    </div>
                  ) : (
                    <>
                      <span>{formatTime(currentTime)}</span>&nbsp;/&nbsp;<span className="text-white/60">{formatTime(duration)}</span>
                    </>
                  )}
                </div>

                {(() => {
                  const isScrapingOnline = isOnlineLoading && !!onlineLoadingText && onlineLoadingText !== "Loading local file...";
                  return (
                    <div
                      className={`media-title-bar media-title-bar-pill pl-3 text-sm font-normal ${videoTitle === "Awaiting Media Source" && !isOnlineLoading ? "is-clickable cursor-pointer" : ""}`}
                      onClick={() => {
                        if (videoTitle === "Awaiting Media Source" && !isOnlineLoading) {
                          void openLocalFileDialog();
                        }
                      }}
                      title={videoTitle === "Awaiting Media Source" ? "Open file (Ctrl+O)" : undefined}
                      style={{
                        paddingRight: isScrapingOnline ? '8px' : '16px',
                        width: (isScrapingOnline && onlineLoadingText) || titleOverflows ? (isScrapingOnline ? '300px' : '260px') : 'fit-content',
                        maxWidth: isScrapingOnline ? '300px' : '260px',
                        overflow: 'visible',
                        transition: isScrapingOnline
                          ? 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0s, max-width 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0s, padding-right 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0s'
                          : 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0.3s, max-width 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0.3s, padding-right 0.3s cubic-bezier(0.4, 0, 0.2, 1) 0.3s',
                      }}
                    >
                      <ShimmerTitle
                        text={(isOnlineLoading && onlineLoadingText) ? onlineLoadingText : videoTitle}
                        isShimmering={isScrapingOnline}
                        isLive={isYoutubeLive}
                        onOverflowChange={setTitleOverflows}
                        onInfoClick={() => { closeSettingsPanel(() => { setIsMediaDetailsOpen(true); probeCurrentMedia(); }); }}
                        onOpenFileDialog={() => { void openLocalFileDialog(); }}
                      />
                      <div
                        className={`flex shrink-0 items-center justify-center ${isScrapingOnline ? 'pointer-events-auto' : 'pointer-events-none'}`}
                        style={{
                          width: isScrapingOnline ? '36px' : '0px',
                          opacity: isScrapingOnline ? 1 : 0,
                          transform: isScrapingOnline ? 'scale(1) translateX(0)' : 'scale(0.8) translateX(-10px)',
                          transition: 'all 0.4s cubic-bezier(0.4, 0, 0.2, 1)'
                        }}
                      >
                        <div className="tooltip-container relative flex shrink-0">
                          <button
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-transparent text-white/80 transition-colors hover:!bg-transparent hover:text-white"
                            onClick={(e) => {
                              e.stopPropagation();
                              getElectronApi()?.ipcRenderer?.send("abort-capture");
                              resetRetryState();
                              setIsOnlineLoading(false);
                              setOnlineLoadingText("");
                              setVideoTitle("Awaiting Media Source");
                            }}
                          >
                            <CircleStop className="h-5 w-5 transition-colors" />
                          </button>
                          <div className="tooltip" style={{ whiteSpace: 'nowrap' }}>
                            <span>Cancel scraping</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div className="right-controls-pill">
                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(() => {
                    setLoaderTab("local");
                    setLoaderOnlyPlaylist(false);
                    setIsLoaderOpen(true);
                  })}>
                    <Plus className="h-6 w-6" />
                  </button>
                  <div className="tooltip">
                    <span>Open media</span>
                    <span className="tooltip-keyboard-shortcut">Ctrl+O</span>
                  </div>
                </div>

                <div
                  className={`overflow-visible transition-all duration-500 ease-[cubic-bezier(0.23,1,0.32,1)] flex items-center justify-center ${(availableTextTracks.length > 0 || subtitles.length > 0 || assMode || !!embeddedSubtitleText || selectedSubtitleId !== "off")
                    ? "w-12 opacity-100 scale-100"
                    : "w-0 opacity-0 scale-50 pointer-events-none"
                    }`}
                >
                  <div className="tooltip-container relative w-12 h-10 flex items-center justify-center">
                    <button onClick={toggleCaptions}>
                      {selectedSubtitleId === "off" ? (
                        <CaptionsOff className="h-6 w-6 text-white/70" />
                      ) : (
                        <CaptionsEnabledIcon className="h-6 w-6 text-white" />
                      )}
                    </button>
                    <div className="tooltip">
                      <span>{selectedSubtitleId === "off" ? "Subtitles (Off)" : (caption !== "Off" ? `Subtitles (${caption})` : "Subtitles (On)")}</span>
                      <span className="tooltip-keyboard-shortcut">C</span>
                    </div>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(() => {
                    setLoaderTab("playlist");
                    setLoaderOnlyPlaylist(true);
                    setIsLoaderOpen(true);
                  })}>
                    <ListVideo className="h-6 w-6" />
                  </button>
                  <div className="tooltip">
                    <span>Playlists</span>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(() => {
                    setIsDownloadOpen(true);
                    if (!dlSavePath) {
                      const saved = localStorage.getItem("dl_save_path") || localStorage.getItem("pref_downloadSavePath");
                      if (saved) {
                        setDlSavePath(saved);
                      } else {
                        const electron = getElectronApi();
                        if (electron?.ipcRenderer?.invoke) {
                          electron.ipcRenderer.invoke("get-downloads-path").then((p: string) => {
                            if (p) {
                              setDlSavePath(p);
                              try {
                                localStorage.setItem("dl_save_path", p);
                                localStorage.setItem("pref_downloadSavePath", p);
                              } catch { }
                            }
                          }).catch(() => { });
                        }
                      }
                    }
                  })}>
                    <ArrowDownToLine className="h-6 w-6" />
                  </button>
                  <div className="tooltip">
                    <span>Download</span>
                    <span className="tooltip-keyboard-shortcut">Ctrl+D</span>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(() => { void togglePip(); })}>
                    <CustomPictureInPicture className="h-6 w-6" />
                  </button>
                  <div className="tooltip">
                    <span>Miniplayer</span>
                    <span className="tooltip-keyboard-shortcut">I</span>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button
                    id="settings-btn"
                    ref={settingsBtnRef}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (settingsCloseTimeoutRef.current) {
                        clearTimeout(settingsCloseTimeoutRef.current);
                        settingsCloseTimeoutRef.current = null;
                      }
                      setIsSettingsOpen((prev) => {
                        if (prev) {
                          setActiveSubmenu(null);
                        }
                        return !prev;
                      });
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setIsSettingsOpen(false);
                      setIsPrefsOpen(true);
                    }}
                  >
                    <Settings className="h-6 w-6" />
                  </button>
                  <div className="tooltip">
                    <span>Quick Settings</span>
                    <span className="tooltip-keyboard-shortcut">Ctrl+Shift+S</span>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button
                    onClick={() => closeSettingsPanel(() => { toggleVRMode(); })}
                    className={vrModeActive ? 'vr-toggle-active' : ''}
                  >
                    {vrModeActive ? (
                      <RectangleGoggles className="h-6 w-6 text-white" fill="white" strokeWidth={2.5} />
                    ) : (
                      <RectangleGoggles className="h-6 w-6" strokeWidth={2.5} style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                    )}
                  </button>
                  <div className="tooltip">
                    <span>{vrModeActive ? 'Exit VR View' : 'VR / 360° View'}</span>
                  </div>
                </div>

                <div className="tooltip-container relative">
                  <button onClick={() => closeSettingsPanel(() => { void toggleFullscreen(); })}>
                    <FullScreenIcon className="h-6 w-6" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
                  </button>
                  <div className="tooltip">
                    <span>{isFullscreen ? "Exit full screen" : "Full screen"}</span>
                    <span className="tooltip-keyboard-shortcut">F</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Media Encoder Overlay ── */}
      <MediaEncoder isOpen={isEncoderOpen} onClose={() => setIsEncoderOpen(false)} />

      {/* ── Custom Input Context Menu ── */}
      {
        inputCtxMenu && (() => {
          const el = inputCtxMenu.target;
          const hasSelection = el.selectionStart !== el.selectionEnd;
          const hasValue = !!el.value;
          return (
            <div
              ref={inputCtxMenuRef}
              className="input-context-menu"
              style={{ left: inputCtxMenu.x, top: inputCtxMenu.y }}
            >
              <div
                className={`input-context-menu-item ${!hasSelection ? "disabled" : ""}`}
                onClick={() => void execCtxAction("cut")}
              >
                <span>Cut</span>
                <span className="shortcut">Ctrl+X</span>
              </div>
              <div
                className={`input-context-menu-item ${!hasSelection ? "disabled" : ""}`}
                onClick={() => void execCtxAction("copy")}
              >
                <span>Copy</span>
                <span className="shortcut">Ctrl+C</span>
              </div>
              <div
                className="input-context-menu-item"
                onClick={() => void execCtxAction("paste")}
              >
                <span>Paste</span>
                <span className="shortcut">Ctrl+V</span>
              </div>
              <div className="input-context-menu-divider" />
              <div
                className={`input-context-menu-item ${!hasValue ? "disabled" : ""}`}
                onClick={() => void execCtxAction("selectAll")}
              >
                <span>Select All</span>
                <span className="shortcut">Ctrl+A</span>
              </div>
              <div
                className={`input-context-menu-item ${!hasValue ? "disabled" : ""}`}
                onClick={() => void execCtxAction("clear")}
              >
                <span>Clear</span>
              </div>
            </div>
          );
        })()
      }

      {/* ── Preferences Panel ── */}
      <SettingsPanel isOpen={isPrefsOpen} onClose={() => setIsPrefsOpen(false)} initialCategory={prefsCategory} />

    </>
  );
}