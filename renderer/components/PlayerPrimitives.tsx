import React, { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from "react";
import type { HTMLAttributes } from "react";
import type { Transition, Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import { Plus, Search, Loader2, Info } from "../icons";

export const RoundedPlay = ({ className }: { className?: string }) => (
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

export const RoundedPause = ({ className }: { className?: string }) => (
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

export const CustomPictureInPicture = ({ className }: { className?: string }) => (
  <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
    <path d="M2 10h6V4M2 4l5.2 5.2" />
    <path d="M21 10V7a2 2 0 0 0-2-2h-7" />
    <path d="M3 14v2a2 2 0 0 0 2 2h3" />
    <rect x="12" y="14" width="10" height="7" rx="1" />
  </svg>
);

export const RectangleGoggles = ({ className, strokeWidth = 2.5, fill = "none", style }: { className?: string; strokeWidth?: number; fill?: string; style?: React.CSSProperties }) => (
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

export const LoaderCircleIcon = forwardRef<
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

export const ShimmerTitle = ({ text, isShimmering, isLive, onOverflowChange, onInfoClick, onOpenFileDialog }: { text: string, isShimmering: boolean, isLive?: boolean, onOverflowChange?: (overflowing: boolean) => void, onInfoClick?: () => void, onOpenFileDialog?: () => void }) => {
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
export const FrameRateRow = ({ videoRef, streamFps }: { videoRef: React.RefObject<HTMLVideoElement | null>; streamFps: number | null }) => {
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

export const ModalMarqueeTitle = ({ text }: { text: string }) => {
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

export const RecordingTimer = ({ startTime }: { startTime: number }) => {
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
};

export const PlCardMarquee = ({ text, className, textClassName, style }: { text: string, className?: string, textClassName?: string, style?: React.CSSProperties }) => {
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

export const PlaylistGroupTabs = React.memo(({
  groups,
  activeGroup,
  onSelectGroup,
}: {
  groups: string[];
  activeGroup: string;
  onSelectGroup: (group: string) => void;
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [fadeState, setFadeState] = useState<'none' | 'fade-left' | 'fade-right' | 'fade-both'>('none');

  const updateFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const canLeft = el.scrollLeft > 4;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    const nextState =
      canLeft && canRight
        ? 'fade-both'
        : canRight
          ? 'fade-right'
          : canLeft
            ? 'fade-left'
            : 'none';
    setFadeState((prev) => (prev === nextState ? prev : nextState));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    updateFade();
    if (!el) return;

    const rafId = requestAnimationFrame(updateFade);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateFade);
      ro.observe(el);
    }
    window.addEventListener('resize', updateFade);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', updateFade);
    };
  }, [groups, updateFade]);

  return (
    <div
      ref={scrollRef}
      onScroll={updateFade}
      onWheel={(e) => {
        const el = scrollRef.current;
        if (!el || el.scrollWidth <= el.clientWidth) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          el.scrollLeft += e.deltaY;
        }
      }}
      className={`flex items-center gap-1.5 flex-1 min-w-0 overflow-x-auto pl-group-tabs-scroll ${fadeState !== 'none' ? fadeState : ''}`}
      style={{ scrollbarWidth: 'none' }}
    >
      <button
        type="button"
        className={`h-7 px-3 rounded-full text-[11px] font-medium leading-none flex items-center whitespace-nowrap flex-shrink-0 transition-colors border-none cursor-pointer ${activeGroup === 'all' ? 'bg-white/15 text-white' : 'bg-white/[0.05] text-white/45 hover:bg-white/10 hover:text-white/75'}`}
        onClick={() => onSelectGroup('all')}
      >
        All
      </button>
      {groups.map((g) => (
        <button
          key={g}
          type="button"
          className={`h-7 px-3 rounded-full text-[11px] font-medium leading-none flex items-center whitespace-nowrap flex-shrink-0 transition-colors border-none cursor-pointer ${activeGroup === g ? 'bg-white/15 text-white' : 'bg-white/[0.05] text-white/45 hover:bg-white/10 hover:text-white/75'}`}
          onClick={() => onSelectGroup(g)}
        >
          {g}
        </button>
      ))}
    </div>
  );
});

export const VerticalFadeScrollArea = React.forwardRef<
  HTMLDivElement,
  {
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
  }
>(({ className = "", style, children }, forwardedRef) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [fadeState, setFadeState] = useState<'none' | 'fade-top' | 'fade-bottom' | 'fade-both'>('none');

  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      scrollRef.current = node;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef]
  );

  const updateFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const canTop = el.scrollTop > 2;
    const canBottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    const nextState =
      canTop && canBottom
        ? 'fade-both'
        : canBottom
          ? 'fade-bottom'
          : canTop
            ? 'fade-top'
            : 'none';
    setFadeState((prev) => (prev === nextState ? prev : nextState));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    updateFade();
    if (!el) return;

    const rafId = requestAnimationFrame(updateFade);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateFade);
      ro.observe(el);
    }
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => requestAnimationFrame(updateFade));
      mo.observe(el, { childList: true, subtree: true, characterData: true });
    }
    window.addEventListener('resize', updateFade);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', updateFade);
    };
  }, [updateFade]);

  return (
    <div
      ref={setRefs}
      onScroll={updateFade}
      onTransitionEnd={updateFade}
      style={style}
      className={`${className} ${fadeState !== 'none' ? fadeState : ''}`.trim()}
    >
      {children}
    </div>
  );
});

const loadedLogoCache = new Set<string>();

export const PlaylistEntryLogo = React.memo(({ logo }: { logo?: string; fallbackIcon?: string }) => {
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
