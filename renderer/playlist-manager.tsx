/**
 * playlist-manager.tsx
 * ────────────────────
 * Playlist management component for Aether Media.
 * Provides the Playlist tab UI inside the Loader panel,
 * plus all M3U parsing, import/export, and playback logic.
 */

import React, { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Plus,
  Search,
  Loader2,
  FilePlus2,
  ListVideo,
  Star,
  StarFilled,
  FileDown,
  GripVertical,
  Edit3,
  RefreshCw,
  ArrowLeft,
} from "./icons";
import { CustomSelect } from "./custom-select";
import { getElectronApi, authorizeUserLocalPath } from "./electron-bridge";


// ── Interfaces ──────────────────────────────────────────────────────────────

export interface PlaylistEntry {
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

export interface Playlist {
  id: string;
  name: string;
  source: 'local' | 'remote';
  sourceUrl: string;
  entries: PlaylistEntry[];
  groups: string[];
  lastUpdated: number;
  autoRefresh: boolean;
}


// ── Pure utility: M3U parser (no React dependencies) ────────────────────────

export function isM3uPlaylistText(text: string, hintPathOrUrl = ''): boolean {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').trimStart();
  if (!cleaned) return false;
  if (/#EXT-X-TARGETDURATION|#EXT-X-STREAM-INF/i.test(cleaned)) {
    return false;
  }
  if (/^#EXTM3U\b/i.test(cleaned) || /^#EXTINF:/im.test(cleaned)) {
    return true;
  }
  if (/\.m3u8?(?:$|[?#])/i.test(String(hintPathOrUrl || ''))) {
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.some((l) => !l.startsWith('#') && (/^(?:https?|rtsp|rtmp|udp|rtp|mms):\/\//i.test(l) || /\.(?:m3u8?|mp4|mkv|ts|avi|mov|webm)(?:$|[?#])/i.test(l)));
  }
  return false;
}

export async function fetchRemotePlaylistText(
  url: string,
  options?: { range?: string; timeoutMs?: number }
): Promise<{ ok: boolean; status: number; contentType: string; text: string }> {
  const electron = getElectronApi();
  if (electron?.ipcRenderer?.invoke) {
    try {
      const ipcRes = await electron.ipcRenderer.invoke('fetch-playlist-text', url, options);
      if (ipcRes && typeof ipcRes.text === 'string' && ipcRes.ok) {
        return {
          ok: true,
          status: Number(ipcRes.status || 200),
          contentType: String(ipcRes.contentType || ''),
          text: ipcRes.text,
        };
      }
      if (ipcRes && Number(ipcRes.status) >= 400) {
        return {
          ok: false,
          status: Number(ipcRes.status),
          contentType: String(ipcRes.contentType || ''),
          text: '',
        };
      }
    } catch { /* fallback to fetch */ }
  }

  let resp: Response;
  try {
    resp = await fetch(url, options?.range ? { headers: { Range: options.range } } : undefined);
  } catch {
    resp = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`);
  }
  const contentType = resp.headers.get('content-type') || '';
  if (!resp.ok) {
    return { ok: false, status: resp.status, contentType, text: '' };
  }
  return {
    ok: true,
    status: resp.status,
    contentType,
    text: await resp.text(),
  };
}

export function parseM3U(text: string, _sourceName: string): { entries: PlaylistEntry[]; groups: string[] } {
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
}


// ── PlaylistGroupTabs sub-component ─────────────────────────────────────────

const PlaylistGroupTabs = React.memo(({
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

const VerticalFadeScrollArea = forwardRef<
  HTMLDivElement,
  {
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
  }
>(({ className = '', style, children }, forwardedRef) => {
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


// ── PlCardMarquee sub-component ─────────────────────────────────────────────

const PlCardMarquee = ({ text, className, textClassName, style }: { text: string, className?: string, textClassName?: string, style?: React.CSSProperties }) => {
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
        className={`w-full h-full object-contain p-1 select-none pointer-events-none transition-all duration-400 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          isLoaded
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


// ── Props & Handle interfaces ───────────────────────────────────────────────

export interface PlaylistManagerProps {
  isActive: boolean;
  playlists: Playlist[];
  persistPlaylists: (updated: Playlist[]) => void;
  activePlaylistId: string | null;
  setActivePlaylistId: (id: string | null) => void;
  plPlayingEntryId: string | null;
  setPlPlayingEntryId: (id: string | null) => void;
  setIsLoaderOpen: (v: boolean) => void;
  setLoaderTab: (v: "local" | "online" | "playlist") => void;
  loadLocalFileSource: (opts: { fileName: string; filePath: string; file: File | null }) => Promise<void>;
  handleLoadUrl: (url: string, customReferer?: string, httpHeaders?: Record<string, string>, isFromPlaylist?: boolean) => Promise<void>;
  setVideoTitle: (t: string) => void;
  stableVideoTitleRef: React.MutableRefObject<string>;
  pendingDrmKeysForNextStreamRef: React.MutableRefObject<Record<string, string> | null>;
}

export interface PlaylistManagerHandle {
  playNextEntry: () => void;
  playPrevEntry: () => void;
  setPlImportMode: (v: boolean) => void;
}


// ── PlaylistManager component ───────────────────────────────────────────────

const PlaylistManager = forwardRef<PlaylistManagerHandle, PlaylistManagerProps>(function PlaylistManager(props, ref) {
  const {
    isActive,
    playlists,
    persistPlaylists,
    activePlaylistId,
    setActivePlaylistId,
    plPlayingEntryId,
    setPlPlayingEntryId,
    setIsLoaderOpen,
    setLoaderTab,
    loadLocalFileSource,
    handleLoadUrl,
    setVideoTitle,
    stableVideoTitleRef,
    pendingDrmKeysForNextStreamRef,
  } = props;

  // ── Internal UI state ──
  const [plSearchQuery, setPlSearchQuery] = useState('');
  const [plGroupFilter, setPlGroupFilter] = useState('all');
  const [plSortMode, setPlSortMode] = useState<'original' | 'az' | 'za' | 'duration'>('original');
  const [plShowFavoritesOnly, setPlShowFavoritesOnly] = useState(false);
  const [plEditingEntryId, setPlEditingEntryId] = useState<string | null>(null);
  const [plListRenamingId, setPlListRenamingId] = useState<string | null>(null);
  const [plDragOverId, setPlDragOverId] = useState<string | null>(null);
  const [plImportMode, setPlImportMode] = useState(false);
  const [plImportUrl, setPlImportUrl] = useState('');
  const [plRefreshing, setPlRefreshing] = useState(false);
  const [plVisibleCount, setPlVisibleCount] = useState(50);
  const plScrollRef = useRef<HTMLDivElement>(null);
  const plSentinelRef = useRef<HTMLDivElement>(null);


  // ── Playlist helper functions ──

  const importPlaylistFromFile = useCallback(async () => {
    const importContent = async (fileName: string, filePath: string, content: string) => {
      if (!content) return;
      const isPlaylist = isM3uPlaylistText(content, filePath || fileName);
      if (!isPlaylist) {
        setPlImportMode(false);
        await loadLocalFileSource({ fileName, filePath, file: null });
        setIsLoaderOpen(false);
        return;
      }

      const name = fileName.replace(/\.(m3u8?|m3u)$/i, '') || 'Untitled Playlist';
      const { entries, groups } = parseM3U(content, name);

      const pl: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        source: 'local',
        sourceUrl: filePath || fileName,
        entries,
        groups,
        lastUpdated: Date.now(),
        autoRefresh: false,
      };

      persistPlaylists([...playlists, pl]);
      setActivePlaylistId(pl.id);
      setPlImportMode(false);
    };

    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.m3u,.m3u8';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const content = await file.text();
          if (!isM3uPlaylistText(content, file.name)) {
            setPlImportMode(false);
            await loadLocalFileSource({ fileName: file.name, filePath: '', file });
            setIsLoaderOpen(false);
            return;
          }
          await importContent(file.name, '', content);
        } catch (err) {
          console.error('[PLAYLIST] Browser import failed:', err);
        }
      };
      input.click();
      return;
    }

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

      const fileName = String(filePath).split(/[\\/]/).pop() || 'Local Video';
      await importContent(fileName, filePath, content);
    } catch (err) {
      console.error('[PLAYLIST] Import failed:', err);
    }
  }, [playlists, persistPlaylists, loadLocalFileSource, setIsLoaderOpen, setActivePlaylistId]);

  const importPlaylistFromUrl = useCallback(async (url: string) => {
    if (!url.trim()) return;
    setPlRefreshing(true);
    try {
      const resp = await fetchRemotePlaylistText(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = resp.text;

      // ── Direct video URL fallback ──
      const isM3U = isM3uPlaylistText(text, url);
      if (!isM3U) {
        const directVideoExts = /\.(mp4|mkv|avi|mov|webm|flv|wmv|ts|m2ts|mpg|mpeg|m4v|3gp|ogv)(\?|$)/i;
        const contentType = resp.contentType || '';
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
  }, [playlists, persistPlaylists, handleLoadUrl, setIsLoaderOpen, setLoaderTab, setActivePlaylistId]);

  const refreshPlaylist = useCallback(async (playlistId: string) => {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl) return;
    setPlRefreshing(true);

    try {
      let text = '';
      if (pl.source === 'remote') {
        const resp = await fetchRemotePlaylistText(pl.sourceUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        text = resp.text;
      } else {
        const electron = getElectronApi();
        if (electron?.ipcRenderer?.invoke && pl.sourceUrl) {
          await authorizeUserLocalPath(pl.sourceUrl);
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
  }, [playlists, persistPlaylists]);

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
  }, [playlists, activePlaylistId, persistPlaylists, setActivePlaylistId]);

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

  const exportPlaylist = useCallback((playlist: Playlist) => {
    const lines = ['#EXTM3U'];
    for (const entry of playlist.entries) {
      if (entry.isHidden) continue;
      let extInf = `#EXTINF:${entry.duration}`;
      if (entry.logo) extInf += ` tvg-logo="${entry.logo}"`;
      if (entry.group) extInf += ` group-title="${entry.group}"`;
      extInf += `,${entry.name}`;
      lines.push(extInf);

      if (entry.drmKeys && Object.keys(entry.drmKeys).length > 0) {
        lines.push('#KODIPROP:inputstream.adaptive.license_type=clearkey');
        const licenseKeys = Object.entries(entry.drmKeys).map(([kid, k]) => `${kid}:${k}`).join(',');
        lines.push(`#KODIPROP:inputstream.adaptive.license_key=${licenseKeys}`);
      }

      lines.push(entry.url);
    }
    const blob = new Blob([lines.join('\n')], { type: 'audio/x-mpegurl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${playlist.name}.m3u`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, []);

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
  }, [handleLoadUrl, loadLocalFileSource, setPlPlayingEntryId, setIsLoaderOpen, setVideoTitle, stableVideoTitleRef, pendingDrmKeysForNextStreamRef]);

  const playNextEntry = useCallback(() => {
    if (!activePlaylistId || !plPlayingEntryId) return;
    const pl = playlists.find(p => p.id === activePlaylistId);
    if (!pl) return;
    const visible = pl.entries.filter(e => !e.isHidden);
    const currentIdx = visible.findIndex(e => e.id === plPlayingEntryId);
    if (currentIdx < 0 || currentIdx >= visible.length - 1) return;
    const next = visible[currentIdx + 1];
    if (next) playPlaylistEntry(next);
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry]);

  const playPrevEntry = useCallback(() => {
    if (!activePlaylistId || !plPlayingEntryId) return;
    const pl = playlists.find(p => p.id === activePlaylistId);
    if (!pl) return;
    const visible = pl.entries.filter(e => !e.isHidden);
    const currentIdx = visible.findIndex(e => e.id === plPlayingEntryId);
    if (currentIdx <= 0) return;
    const prev = visible[currentIdx - 1];
    if (prev) playPlaylistEntry(prev);
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry]);

  // ── Lazy loading: IntersectionObserver for sentinel ──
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


  // ── Expose handle to parent ──
  useImperativeHandle(ref, () => ({
    playNextEntry,
    playPrevEntry,
    setPlImportMode,
  }), [playNextEntry, playPrevEntry, setPlImportMode]);


  // ── Render ──
  if (!isActive) return null;

  return (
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
                    <VerticalFadeScrollArea className="pl-scroll-area" style={{ maxHeight: '340px', overflowY: 'auto' }}>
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
                    </VerticalFadeScrollArea>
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
                className="flex flex-col gap-3 h-full overflow-hidden"
              >
                {/* Top bar */}
                <div className="flex items-center justify-between gap-3 px-2">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      onClick={() => setActivePlaylistId(null)}
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer flex-shrink-0"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="flex flex-col min-w-0 justify-center">
                      <span className="text-sm text-white/85 font-medium truncate leading-tight">{pl.name}</span>
                      <span className="text-[11px] text-white/35 leading-tight mt-0.5">{filtered.length} items{plSearchQuery ? ` matching "${plSearchQuery}"` : ''}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {pl.source === 'remote' && (
                      <button
                        onClick={() => void refreshPlaylist(pl.id)}
                        disabled={plRefreshing}
                        className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
                        title="Refresh"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${plRefreshing ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                    <button
                      onClick={() => exportPlaylist(pl)}
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
                      title="Export as .m3u"
                    >
                      <FileDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setIsLoaderOpen(false)}
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer"
                      title="Close"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Search bar */}
                <div className="px-2">
                  <div className="flex items-center gap-2 bg-white/[0.04] rounded-lg h-8 px-3 border border-white/[0.07]">
                    <Search className="w-3.5 h-3.5 text-white/35 flex-shrink-0" />
                    <input
                      type="text"
                      value={plSearchQuery}
                      onChange={e => setPlSearchQuery(e.target.value)}
                      placeholder="Search tracks..."
                      className="bg-transparent text-white/85 placeholder-white/30 text-xs outline-none border-none w-full leading-none"
                    />
                    {plSearchQuery && (
                      <button onClick={() => setPlSearchQuery('')} className="text-white/35 hover:text-white/75 border-none bg-transparent cursor-pointer p-0 flex items-center justify-center">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Filter bar */}
                {(() => {
                  const derivedGroups = pl.groups && pl.groups.length > 0
                    ? pl.groups
                    : Array.from(new Set(pl.entries.filter(e => !e.isHidden && e.group).map(e => e.group))).sort();
                  return (
                    <div className="flex items-center gap-2 px-2">
                      {/* Group filters */}
                      <PlaylistGroupTabs
                        groups={derivedGroups}
                        activeGroup={plGroupFilter}
                        onSelectGroup={setPlGroupFilter}
                      />

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {/* Favorites toggle */}
                        <button
                          className={`w-7 h-7 flex items-center justify-center rounded-full flex-shrink-0 transition-colors border-none cursor-pointer ${plShowFavoritesOnly ? 'bg-white/15 text-yellow-400' : 'bg-white/[0.05] text-white/40 hover:bg-white/10 hover:text-white/75'}`}
                          onClick={() => setPlShowFavoritesOnly(!plShowFavoritesOnly)}
                          title="Show favorites only"
                        >
                          {plShowFavoritesOnly ? <StarFilled className="w-3.5 h-3.5" /> : <Star className="w-3.5 h-3.5" />}
                        </button>

                        {/* Sort dropdown */}
                        <CustomSelect
                          floating
                          value={plSortMode}
                          onChange={(v) => setPlSortMode(v)}
                          triggerClassName="h-7 bg-white/[0.05] text-white/60 text-[11px] font-medium leading-none rounded-full px-3 flex items-center gap-1.5 transition-colors hover:text-white/85 hover:bg-white/10"
                          options={[
                            { label: 'Original', value: 'original' },
                            { label: 'A → Z', value: 'az' },
                            { label: 'Z → A', value: 'za' },
                            { label: 'Duration', value: 'duration' }
                          ]}
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* Entry list */}
                <VerticalFadeScrollArea className="pl-scroll-area flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4 px-2 pb-2 pt-0.5" ref={plScrollRef} style={{ minHeight: 0, alignContent: "start" }}>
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
                </VerticalFadeScrollArea>
              </motion.div>
            );
          })()
        )}
      </AnimatePresence>
    </div>
  );
});

export default PlaylistManager;
