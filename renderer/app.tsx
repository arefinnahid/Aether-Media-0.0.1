import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence, MotionConfig } from "motion/react";
import type shaka from 'shaka-player';
import {
  Volume2,
  Volume1,
  VolumeX,
  Settings,
  Gauge,
  ChevronRight,
  ChevronLeft,
  ArrowLeft,
  X,
  Minus,
  CaptionsOff,
  Maximize2,
  Plus,
  ArrowDownToLine,
  CircleStop,
  AlertCircle,
  Info,
  ListVideo,
  CaptionsEnabledIcon,
  SquareArrowOutUpRight,
  ArrowRight,
  AudioLinesIcon,
  FullScreenIcon,
  ClosedCaptionStatusIcon,
  SkipBackStatusIcon,
  SkipForwardStatusIcon,
} from "./icons";
import MediaEncoder from "./media-encoder";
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
  computeHasSubtitlesAvailable,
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
  resolveLocalQualitySwitch,
  isHlsMuxStreamUrl,
  withHlsMuxStartTime,
  getHlsMuxStartOffset,
  getHlsMuxIdentityKey,
  shouldTriggerNearEndWatchdog,
  shouldMarkStreamAsLive,
  type ActiveQualityMeta,
  type AudioSwitchState,
} from "./playback-helpers";
import {
  buildShakaQualityLevels,
  formatAutoQualityLabel,
  isAutoQualitySelection,
  pickHighestShakaVariant,
  pickShakaVariantForAudio,
  pickShakaVariantForQuality,
  shakaVariantHasAudio,
} from "./playback/shaka-helpers";
import {
  parseTooltipDelayMs,
  parseBufferTargetSeconds,
  clampBandwidthCapMbps,
  normalizeVrProjection,
  normalizeVrEye,
  clampVrFov,
  clampVrSensitivity,
  encodeResumeStorageKey,
  getResumeLookupKeys,
  buildSubtitleStyleVars,
} from "./preferences/settings-utils";
import {
  getRuntimeMediaProxyOrigin,
  setRuntimeMediaProxyOrigin,
} from "./subtitles/ass-fonts";
import { useDownloads } from "./hooks/useDownloads";
import { useSubtitles } from "./hooks/useSubtitles";
import { usePlaybackEngine } from "./hooks/usePlaybackEngine";
import { usePlaylists } from "./hooks/usePlaylists";
import { useMediaRecording } from "./hooks/useMediaRecording";
import { useInputContextMenu } from "./hooks/useInputContextMenu";
import { useScrapingOptions } from "./hooks/useScrapingOptions";
import { useFrameFreeze } from "./hooks/useFrameFreeze";
import { useTopMenuState } from "./hooks/useTopMenuState";
import { useMediaProbe } from "./hooks/useMediaProbe";
import { usePlayerKeyboardShortcuts } from "./hooks/usePlayerKeyboardShortcuts";
import { InputContextMenu } from "./components/InputContextMenu";
import { TopMenuBar } from "./components/TopMenuBar";
import { QuickSettingsMenu } from "./components/QuickSettingsMenu";
import type { Chapter, ChapterPart, Playlist } from "./types/media";
import {
  formatTime,
  resolveDirectVideoUrl,
  normalizeOnlineUrl,
  sanitizeOnlineUrl,
  isDrivePlaybackLike,
  isHlsLikeUrl,
  isDashLikeUrl,
  isProtectedProxyUrl,
  getDriveRetryUrls,
  toFileProtocolUrl,
  getPreviewMediaSource,
  isLikelyLocalFilesystemPath,
  normalizeYoutubeQualityOptions,
  detectFormat,
  cleanQualityLabel,
  matchQualityOptionByUrl,
} from "./utils/media-url-utils";
import {
  getLanguageDisplayName,
  resolvePreferredAudioLanguage,
  cleanTrackName,
  buildLocalTrackTitle,
  disambiguateTrackTitles,
  deriveLocalSubtitleBadge,
  deriveLocalAudioBadge,
  formatTrackLabel,
} from "./utils/track-utils";
import {
  RoundedPlay,
  RoundedPause,
  CustomPictureInPicture,
  RectangleGoggles,
  ShimmerTitle,
} from "./components/PlayerPrimitives";
import { PlayerAlertModals } from "./components/PlayerAlertModals";
import { MediaLoaderModal } from "./components/MediaLoaderModal";
import { DownloadManagerModal } from "./components/DownloadManagerModal";
import { MediaInformationModal } from "./components/MediaInformationModal";
import { isM3uPlaylistText, fetchRemotePlaylistText } from "./playlist-manager";
import {
  computeResponsiveLayout,
  type OverflowableRightControlId,
} from "./utils/responsive-controls";
import {
  buildRemuxUrl,
  extractChapterParts,
  stripTrackBadgePrefix,
  normalizeYoutubeAudioTracks,
  parseUrlLoaderInput,
} from "./utils/player-core-utils";
import {
  mergeDrmConfigs,
  type DrmDiagnosticsSnapshot,
  type DrmScheme,
  type DrmSessionConfig,
} from "./playback/drm-config";

// Compile-time feature flag: true when built with `npm run build:pw`
declare const __AETHER_PW__: boolean;

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shakaRef = useRef<shaka.Player | null>(null);
  const activeEngineRef = useRef<'shaka' | 'native' | null>(null);
  const ttmlRenderingRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  useMediaRecording({ videoRef });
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
    normalizeVrProjection(localStorage.getItem('pref_vrProjection'))
  );
  const [vrEye, setVrEye] = useState<'mono' | 'left' | 'right'>(() =>
    normalizeVrEye(localStorage.getItem('pref_vrEye'))
  );
  const [vrFov, setVrFov] = useState(() => clampVrFov(localStorage.getItem('pref_vrFov')));
  const [vrSensitivity, setVrSensitivity] = useState(() => clampVrSensitivity(localStorage.getItem('pref_vrSensitivity')));
  const [vrInvertY, setVrInvertY] = useState(() => localStorage.getItem('pref_vrInvertY') === 'true');
  const [vrResetSignal, setVrResetSignal] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(() => localStorage.getItem('pref_reducedMotion') === 'true');

  useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', reducedMotion);
  }, [reducedMotion]);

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
        case 'vrProjection': setVrProjection(normalizeVrProjection(value)); break;
        case 'vrEye': setVrEye(normalizeVrEye(value)); break;
        case 'vrFov': setVrFov(clampVrFov(value)); break;
        case 'vrSensitivity': setVrSensitivity(clampVrSensitivity(value)); break;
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
  const [qualityOptions, setQualityOptions] = useState<{ label: string; value: string; audioUrl?: string | null; format?: string; fileSize?: number | string | null; bitrate?: number | null }[]>([{ label: "Auto", value: "Auto", format: "UND" }]);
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
  const activeQualityMetaRef = useRef<ActiveQualityMeta | null>(null);
  const qualityRefreshAttemptedRef = useRef<Set<string>>(new Set());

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
  // ── Separate-audio HLS mux pipe state (chunked /proxy-hls-mux streams lack byte-range seeking) ──
  const hlsMuxSeekOffsetRef = useRef(0);
  const hlsMuxDurationRef = useRef(0);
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
    resetSubtitlesState,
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
    hlsMuxSeekOffsetRef,
    defaultExtractedSubtitleUrlRef,
    mediaProxyOrigin,
    setMediaProxyOrigin,
    isLikelyLocalFilesystemPath,
  });

  // buildRemuxUrl imported from ./utils/player-core-utils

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
  const {
    isTopMenuExpanded,
    setIsTopMenuExpanded,
    topMenuAutoCollapsedRef,
    activeMenu,
    setActiveMenu,
    expandedOverflowTopSection,
    setExpandedOverflowTopSection,
    isOverflowMenuOpen,
    setIsOverflowMenuOpen,
    overflowMenuRef,
    containerWidth,
    clearTopMenuTimers,
    openTopMenu,
    closeTopMenuNow,
    scheduleTopMenuClose,
    openTopSubmenu,
    scheduleTopSubmenuClose,
  } = useTopMenuState({ setActiveSubmenu, containerRef });
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(false);
  const [isMediaDetailsOpen, setIsMediaDetailsOpen] = useState(false);

  // ── Scraping options (PW build only) ──────────────────────────────────
  const {
    scrapingHeadless,
    scrapingStealth,
    scrapingAdblock,
    scrapingTimeout,
    toggleScrapingHeadless,
    toggleScrapingStealth,
    toggleScrapingAdblock,
    setScrapingTimeout,
  } = useScrapingOptions();
  const [urlInput, setUrlInput] = useState("");
  const [refererInput, setRefererInput] = useState("");
  const [advancedStreamOpen, setAdvancedStreamOpen] = useState(false);
  const [cookieInput, setCookieInput] = useState("");
  const [originInput, setOriginInput] = useState("");
  const [userAgentPreset, setUserAgentPreset] = useState("default");
  const [drmScheme, setDrmScheme] = useState<DrmScheme>("none");
  const [clearKeyInput, setClearKeyInput] = useState("");
  const [drmLicenseUrl, setDrmLicenseUrl] = useState("");
  const [drmDiagnostics, setDrmDiagnostics] = useState<DrmDiagnosticsSnapshot | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isOnlineLoading, setIsOnlineLoading] = useState(false);
  const [isProbingUrl, setIsProbingUrl] = useState(false);
  const [titleOverflows, setTitleOverflows] = useState(false);
  const [onlineLoadingText, setOnlineLoadingText] = useState("Resolving stream...");

  const streamDrmKeysRef = useRef<any>(null);
  const streamDrmConfigRef = useRef<DrmSessionConfig | null>(null);
  const isDrmRecoveringRef = useRef<boolean>(false);
  const loadRequestSeqRef = useRef(0);
  const activeOnlineRequestIdRef = useRef<number | null>(null);
  const pendingDrmByRequestIdRef = useRef<Map<number, { drmKeys: Record<string, string> | null; drmConfig: DrmSessionConfig | null }>>(new Map());
  const {
    streamFormat,
    setStreamFormat,
    streamFileSize,
    setStreamFileSize,
    streamVideoCodec,
    setStreamVideoCodec,
    streamAudioCodec,
    setStreamAudioCodec,
    hdrType,
    setHdrType,
    streamFps,
    setStreamFps,
    streamBitrate,
    isProbing,
    shakaStats,
    probeCurrentMedia,
    syncMetadataFromShaka,
  } = useMediaProbe({
    videoSrc,
    isDemuxedLocalFile,
    currentLocalFilePath,
    isMediaDetailsOpen,
    videoRef,
    shakaRef,
    activeEngineRef,
    isRemoteRemuxRef,
    hasNativeMultiLevelQualityRef,
    preserveQualityOptionsRef,
    preserveAudioTracksRef,
    selectedQualityValueRef,
    currentQualityLabelRef,
    streamDrmKeysRef,
    streamDrmConfigRef,
    setQualityOptions,
    setQuality,
    setAvailableAudioTracks,
    setAudioTrack,
    setSelectedAudioTrackId,
    onDurationDetected: (sec: number) => {
      if (hlsMuxDurationRef.current <= 0 && Number.isFinite(sec) && sec > 0) {
        hlsMuxDurationRef.current = sec;
        if (!isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoRef.current?.currentSrc || videoSrc)) {
          setDuration(sec);
        }
      }
    },
  });

  // ── Buffer Speed Measurement Removed ──

  const { overlayCanvasRef, frozenTimeRef, freezeFrame, unfreezeFrame } = useFrameFreeze(videoRef);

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
  const pendingDrmConfigForNextStreamRef = useRef<DrmSessionConfig | null>(null);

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
  const [restrictedMediaNotify, setRestrictedMediaNotify] = useState<{ title?: string; message: string; url?: string } | null>(null);

  // ── Playlist state & actions (managed by usePlaylists) ──
  const loadLocalFileSourceBridgeRef = useRef<(input: { fileName: string; filePath?: string; file?: File | null }) => Promise<void>>(async () => { });
  const handleLoadUrlBridgeRef = useRef<(url: string, customReferer?: string, httpHeaders?: Record<string, string>, isFromPlaylist?: boolean) => Promise<void>>(async () => { });
  const playAlbumFileBridgeRef = useRef<(url: string, title: string) => void>(() => { });
  const playFolderFileBridgeRef = useRef<(folderId: string, fileName: string) => Promise<void>>(async () => { });
  const playAlbumFileWithCdnBridgeRef = useRef<(fileId: string, fileName: string) => Promise<void>>(async () => { });

  const videoSrcRef = useRef(videoSrc);
  useEffect(() => {
    videoSrcRef.current = videoSrc;
    // Subtitle cues are loaded ONCE with absolute timestamps and persist across seeks.
    // No need to re-extract on videoSrc change.
  }, [videoSrc]);

  const {
    playlists,
    activePlaylistId,
    setActivePlaylistId,
    plSearchQuery,
    setPlSearchQuery,
    plGroupFilter,
    setPlGroupFilter,
    plSortMode,
    setPlSortMode,
    plShowFavoritesOnly,
    setPlShowFavoritesOnly,
    plPlayingEntryId,
    setPlPlayingEntryId,
    plEditingEntryId,
    setPlEditingEntryId,
    plListRenamingId,
    setPlListRenamingId,
    plDragOverId,
    setPlDragOverId,
    plImportMode,
    setPlImportMode,
    plImportUrl,
    setPlImportUrl,
    plRefreshing,
    plScrollRef,
    plSentinelRef,
    plVisibleCount,
    persistPlaylists,
    parseM3U,
    importPlaylistFromFile,
    importPlaylistFromUrl,
    refreshPlaylist,
    deletePlaylist,
    togglePlaylistAutoRefresh,
    toggleFavorite,
    renamePlaylistEntry,
    renamePlaylist,
    deletePlaylistEntry,
    reorderPlaylistEntries,
    exportPlaylist,
    playPlaylistEntry,
  } = usePlaylists({
    activePlaylistIdRef,
    plPlayingEntryIdRef,
    playlistsRef,
    playNextEntryRef,
    playPrevEntryRef,
    multiFileQueueRef,
    multiFileQueueIndexRef,
    localFolderQueueRef,
    folderFiles,
    folderFilesRef,
    selectedFolder,
    selectedFolderRef,
    setSelectedFolder,
    currentFolderId,
    videoTitle,
    currentLocalFilePathRef,
    activeOnlineUrlRef,
    videoSrcRef,
    stableVideoTitleRef,
    pendingDrmKeysForNextStreamRef,
    pendingDrmConfigForNextStreamRef,
    setVideoTitle,
    setIsLoaderOpen,
    setLoaderTab,
    loadLocalFileSource: (input) => loadLocalFileSourceBridgeRef.current(input),
    handleLoadUrl: (url, customReferer, httpHeaders, isFromPlaylist) => handleLoadUrlBridgeRef.current(url, customReferer, httpHeaders, isFromPlaylist),
    playAlbumFile: (url, title) => playAlbumFileBridgeRef.current(url, title),
    playFolderFile: (folderId, fileName) => playFolderFileBridgeRef.current(folderId, fileName),
    playAlbumFileWithCdn: (fileId, fileName) => playAlbumFileWithCdnBridgeRef.current(fileId, fileName),
  });

  const [localPathInput, setLocalPathInput] = useState('');
  const localPathInputRef = useRef<HTMLInputElement>(null);
  const { inputCtxMenu, inputCtxMenuRef, execCtxAction } = useInputContextMenu();

  // ── Sync initial preferences (tooltip delay, audio output device) ──
  useEffect(() => {
    const delay = parseTooltipDelayMs(localStorage.getItem('pref_tooltipDelay'));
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
    streamDrmConfigRef,
    isDrmRecoveringRef,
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
    activeQualityMetaRef,
    qualityRefreshAttemptedRef,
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
    onDrmDiagnosticsUpdate: setDrmDiagnostics,
    onDrmFatalError: (userMessage) => {
      setOnlineLoadingText("");
      setIsOnlineLoading(false);
      if (!plPlayingEntryIdRef.current) {
        setScrapeFailedNotify({
          url: loadedUrlInputRef.current || "",
          reason: userMessage,
        });
      }
    },
    onBeforeHlsMuxLoad: (_muxUrl: string, startSec: number, knownDurationSec?: number) => {
      if (hlsMuxDurationRef.current <= 0 && knownDurationSec && Number.isFinite(knownDurationSec) && knownDurationSec > 0) {
        hlsMuxDurationRef.current = knownDurationSec;
      }
      const safeStart = Number.isFinite(startSec) && startSec > 0 ? startSec : 0;
      hlsMuxSeekOffsetRef.current = safeStart;
      setCurrentTime(safeStart);
      if (hlsMuxDurationRef.current > 0) {
        setDuration(hlsMuxDurationRef.current);
      }
      if (assInstanceRef.current) {
        assInstanceRef.current.timeOffset = -safeStart + subtitleDelayRef.current;
      }
    },
    onVariantChanged: () => {
      syncMetadataFromShaka();
    },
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

    const subtitleSessionAtStart = subtitleSessionRef.current;

    try {
      console.log("[DEMUX-SUB] Calling demux:getSubtitles...", targetTrackIndex);
      const subtitleResult = await electron.ipcRenderer.invoke(
        "demux:getSubtitles",
        targetTrackIndex != null ? { index: targetTrackIndex } : undefined
      );
      if (subtitleSessionAtStart !== subtitleSessionRef.current) {
        console.log("[DEMUX-SUB] Ignoring stale demux:getSubtitles result after media change");
        return;
      }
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
    animeAudioTrackMapRef.current = {};
    preserveAudioTracksRef.current = false;
    userManualAudioSelectionRef.current = false;
    selectedQualityValueRef.current = "Auto";
    currentQualityLabelRef.current = "Auto";
    setAvailableAudioTracks([]);
    setAudioTrack("Default");
    setSelectedAudioTrackId("default");
    resetSubtitlesState();
    currentLocalFilePathRef.current = "";
    setCurrentLocalFilePath("");
    setIsDemuxedLocalFile(false);
    setChapters([]);
    // Reset remote remux state
    isRemoteRemuxRef.current = false;
    remoteRemuxRawUrlRef.current = '';
    remoteRemuxHeadersRef.current = '';
    remoteRemuxSeekOffsetRef.current = 0;
    remoteRemuxVindexRef.current = 0;
    remoteRemuxAindexRef.current = 0;
    remoteRemuxDurationRef.current = 0;
    remoteRemuxStreamsRef.current = [];
    hlsMuxSeekOffsetRef.current = 0;
    hlsMuxDurationRef.current = 0;
  }, [resetSubtitlesState]);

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
    setRestrictedMediaNotify(null);
    streamDrmKeysRef.current = null;
    streamDrmConfigRef.current = null;
    pendingDrmKeysForNextStreamRef.current = null;
    pendingDrmConfigForNextStreamRef.current = null;
    activeOnlineRequestIdRef.current = null;
    isDrmRecoveringRef.current = false;
    setDrmDiagnostics(null);
    currentLocalFilePathRef.current = filePath || "";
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
        if (isM3uPlaylistText(text, file.name)) {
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
        if (isM3uPlaylistText(text, file.name)) {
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
    resetTrackUiState();
    pendingRetrySeekTimeRef.current = null;
    autoPlayPendingRef.current = true;
    setVideoSrc(url);
    setAudioSrc(null);
    setQualityOptions([{ label: "Source", value: url, format: "WEB" }]);
    selectedQualityValueRef.current = url;
    setQuality("Source");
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

  const buildWebProxyUrl = async (
    targetUrl: string,
    customReferer?: string,
    httpHeaders?: Record<string, string>,
    forcedFilename?: string,
    drmMode?: string
  ): Promise<string> => {
    const trimmed = String(targetUrl || "").trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) return trimmed;
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/proxy')) {
        if (drmMode && !parsed.searchParams.has('drm')) {
          parsed.searchParams.set('drm', drmMode);
        }
        return parsed.toString();
      }
    } catch {
      return trimmed;
    }

    const mergedHeaders: Record<string, string> = { ...(httpHeaders || {}) };
    if (customReferer?.trim() && !mergedHeaders['referer'] && !mergedHeaders['Referer']) {
      mergedHeaders['referer'] = customReferer.trim();
    }

    let rid = '';
    if (Object.keys(mergedHeaders).length > 0) {
      try {
        const sessResp = await fetch('/api/proxy/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ headers: mergedHeaders }),
        });
        if (sessResp.ok) {
          const data = await sessResp.json();
          if (typeof data?.rid === 'string') rid = data.rid;
        }
      } catch { }
    }

    let safeFilename = forcedFilename || '';
    if (!safeFilename) {
      try {
        const lastPart = new URL(trimmed).pathname.split('/').pop() || '';
        if (/^[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,8}$/.test(lastPart)) {
          safeFilename = lastPart;
        }
      } catch { }
    }

    const prefix = safeFilename ? `/api/proxy/${safeFilename}` : '/api/proxy';
    const ridPart = rid ? `&rid=${encodeURIComponent(rid)}` : '';
    const drmPart = drmMode ? `&drm=${encodeURIComponent(drmMode)}` : '';
    return `${window.location.origin}${prefix}?url=${encodeURIComponent(trimmed)}${ridPart}${drmPart}`;
  };

  const handleLoadUrl = async (url: string, customReferer?: string, httpHeaders?: Record<string, string>, isFromPlaylist: boolean = false) => {
    if (!url.trim() && !customReferer?.trim()) return;
    const reqId = (loadRequestSeqRef.current = (loadRequestSeqRef.current || 0) + 1);
    activeOnlineRequestIdRef.current = reqId;
    const reqDrmKeys = pendingDrmKeysForNextStreamRef.current || null;
    const reqDrmConfig = pendingDrmConfigForNextStreamRef.current || null;
    pendingDrmKeysForNextStreamRef.current = null;
    pendingDrmConfigForNextStreamRef.current = null;
    if (reqDrmKeys || reqDrmConfig) {
      pendingDrmByRequestIdRef.current.set(reqId, { drmKeys: reqDrmKeys, drmConfig: reqDrmConfig });
      if (pendingDrmByRequestIdRef.current.size > 10) {
        const oldestKey = pendingDrmByRequestIdRef.current.keys().next().value;
        if (oldestKey !== undefined) pendingDrmByRequestIdRef.current.delete(oldestKey);
      }
    }
    streamDrmKeysRef.current = reqDrmKeys;
    streamDrmConfigRef.current = reqDrmConfig;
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
    setRestrictedMediaNotify(null);
    setDrmDiagnostics(null);
    isDrmRecoveringRef.current = false;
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
      selectedQualityValueRef.current = "Auto";
      currentQualityLabelRef.current = "Auto";
      setQuality("Auto");
      setFormat("UND");
      setQualityOptions([{ label: "Auto", value: "Auto" }]);
      hasNativeMultiLevelQualityRef.current = false;
      baseHttpQualityOptionsRef.current = [];
      preserveQualityOptionsRef.current = false; // Allow DASH/HLS quality list to update for new stream
      preserveAudioTracksRef.current = false;
      userManualAudioSelectionRef.current = false;

      const loadingText = "Loading online video...";
      if (!isFromPlaylist) {
        setVideoTitle(loadingText);
        stableVideoTitleRef.current = loadingText;
      }

      setOnlineLoadingText("Resolving stream...");
      setIsOnlineLoading(true);

      if (electron) {
        setActiveOnlineUrl(trimmedUrl);
        electron.ipcRenderer.send("fetch-online-video", {
          url: trimmedUrl,
          referer: customReferer,
          httpHeaders,
          isFromPlaylist,
          requestId: reqId,
          drmKeys: reqDrmKeys,
          drmConfig: reqDrmConfig,
        });
        return;
      }

      // Browser Web Runtime fallback for extensionless playlist streams or direct HTTP streams
      const webDrmMode =
        reqDrmConfig?.scheme === "clearkey" ||
        (reqDrmKeys &&
          Object.keys(reqDrmKeys).length > 0 &&
          !reqDrmConfig?.servers)
          ? "clearkey"
          : undefined;
      if (isFromPlaylist && /^https?:\/\//i.test(trimmedUrl)) {
        try {
          const initialProxyUrl = await buildWebProxyUrl(trimmedUrl, customReferer, httpHeaders, undefined, webDrmMode);
          if (loadRequestSeqRef.current !== reqId) return;

          let finalProxyUrl = initialProxyUrl;
          try {
            const headResp = await fetch(initialProxyUrl, { method: 'HEAD' });
            const ct = String(headResp.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('mpegurl') || ct.includes('m3u')) {
              finalProxyUrl = await buildWebProxyUrl(trimmedUrl, customReferer, httpHeaders, 'stream.m3u8', webDrmMode);
            } else if (ct.includes('dash+xml')) {
              finalProxyUrl = await buildWebProxyUrl(trimmedUrl, customReferer, httpHeaders, 'manifest.mpd', webDrmMode);
            }
          } catch { }

          if (loadRequestSeqRef.current !== reqId) return;
          streamDrmKeysRef.current = reqDrmKeys;
          streamDrmConfigRef.current = reqDrmConfig;
          setFormat(isHlsLikeUrl(finalProxyUrl) ? 'HLS' : isDashLikeUrl(finalProxyUrl) ? 'DASH' : 'UND');
          setVideoSrc(finalProxyUrl);
          setAudioSrc(null);
          setOnlineLoadingText("Connecting to source...");
          setIsOnlineLoading(true);
          setIsPlaying(true);
          if (videoRef.current && !isHlsLikeUrl(finalProxyUrl) && !isDashLikeUrl(finalProxyUrl)) {
            videoRef.current.src = finalProxyUrl;
            videoRef.current.load();
            tryAutoPlay();
          }
          return;
        } catch (err) {
          console.warn('[WEB-PLAY] Failed to prepare playlist stream via proxy:', err);
        }
      }

      setVideoSrc("");
      setAudioSrc(null);
      setIsPlaying(false);
      setIsOnlineLoading(false);
      setOnlineLoadingText("");
      setVideoTitle("Online extraction unavailable in browser mode");
    } else {
      const isDirectManifestSource = isHlsLikeUrl(directSource.url) || isDashLikeUrl(directSource.url);

      if ((isDrivePlaybackLike(trimmedUrl) || isDirectManifestSource) && electron) {
        setIsYoutubeStream(false);
        isYoutubeStreamRef.current = false;
        selectedQualityValueRef.current = "Auto";
        currentQualityLabelRef.current = "Auto";
        setQuality("Auto");
        setFormat("UND");
        setQualityOptions([{ label: "Auto", value: "Auto" }]);
        hasNativeMultiLevelQualityRef.current = false;
        baseHttpQualityOptionsRef.current = [];
        preserveQualityOptionsRef.current = false;
        preserveAudioTracksRef.current = false;
        userManualAudioSelectionRef.current = false;

        const loadingText = isDrivePlaybackLike(trimmedUrl) ? "Loading Drive video..." : "Loading stream manifest...";
        if (!isFromPlaylist) {
          setVideoTitle(loadingText);
          stableVideoTitleRef.current = loadingText;
        }

        setOnlineLoadingText("Resolving stream...");
        setIsOnlineLoading(true);
        electron.ipcRenderer.send("fetch-online-video", {
          url: trimmedUrl,
          referer: customReferer,
          httpHeaders,
          isFromPlaylist,
          requestId: reqId,
          drmKeys: reqDrmKeys,
          drmConfig: reqDrmConfig,
        });
        return;
      }

      setIsYoutubeStream(false);
      isYoutubeStreamRef.current = false;
      selectedQualityValueRef.current = "Auto";
      currentQualityLabelRef.current = "Auto";
      setQuality("Auto");
      setFormat("UND");
      setQualityOptions([{ label: "Auto", value: "Auto" }]);
      hasNativeMultiLevelQualityRef.current = false;
      baseHttpQualityOptionsRef.current = [];
      preserveQualityOptionsRef.current = false;
      preserveAudioTracksRef.current = false;
      userManualAudioSelectionRef.current = false;

      let resolvedPlayUrl = directSource.url;
      const webDirectDrmMode =
        reqDrmConfig?.scheme === "clearkey" ||
        (reqDrmKeys &&
          Object.keys(reqDrmKeys).length > 0 &&
          !reqDrmConfig?.servers)
          ? "clearkey"
          : undefined;
      if (!electron && /^https?:\/\//i.test(resolvedPlayUrl)) {
        const hasCustomHeaders = Boolean(customReferer?.trim() || (httpHeaders && Object.keys(httpHeaders).length > 0));
        if (isDirectManifestSource || hasCustomHeaders || webDirectDrmMode) {
          const forcedName = isHlsLikeUrl(resolvedPlayUrl) && !/\.m3u8(?:$|\?|#)/i.test(resolvedPlayUrl)
            ? 'master.m3u8'
            : isDashLikeUrl(resolvedPlayUrl) && !/\.mpd(?:$|\?|#)/i.test(resolvedPlayUrl)
              ? 'manifest.mpd'
              : undefined;
          resolvedPlayUrl = await buildWebProxyUrl(resolvedPlayUrl, customReferer, httpHeaders, forcedName, webDirectDrmMode);
          if (loadRequestSeqRef.current !== reqId) return;
        }
      }

      streamDrmKeysRef.current = reqDrmKeys;
      streamDrmConfigRef.current = reqDrmConfig;
      setFormat(isHlsLikeUrl(resolvedPlayUrl) ? 'HLS' : isDashLikeUrl(resolvedPlayUrl) ? 'DASH' : detectFormat(resolvedPlayUrl));
      setVideoSrc(resolvedPlayUrl);
      setAudioSrc(null);
      if (!isFromPlaylist) {
        setVideoTitle(directSource.title);
        stableVideoTitleRef.current = directSource.title;
      }
      setOnlineLoadingText("Connecting to source...");
      setIsOnlineLoading(true);
      driveProxyRetryUrlRef.current = null;
      setIsPlaying(true);
      if (videoRef.current && !isHlsLikeUrl(resolvedPlayUrl) && !isDashLikeUrl(resolvedPlayUrl)) {
        videoRef.current.src = resolvedPlayUrl;
        videoRef.current.load();
        tryAutoPlay();
      }
    }
  };

  const submitUrlInput = async () => {
    if (!urlInput.trim()) return;
    const {
      trimmedUrl: trimmed,
      headers: finalHeaders,
      drmKeys: finalDrmKeys,
      drmConfig: finalDrmConfig,
    } = parseUrlLoaderInput({
      urlInput,
      cookieInput,
      originInput,
      userAgentPreset,
      drmScheme,
      clearKeyInput,
      drmLicenseUrl,
    });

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
          if (text && isM3uPlaylistText(text, normalizedPath)) {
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
      const resp = await fetchRemotePlaylistText(trimmed, { range: 'bytes=0-4096', timeoutMs: 2500 });
      const text = resp.ok ? resp.text : '';
      // If it looks like an IPTV playlist and lacks single-stream markers, it's an IPTV playlist
      if (isM3uPlaylistText(text, trimmed)) {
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

    pendingDrmKeysForNextStreamRef.current = Object.keys(finalDrmKeys).length > 0 ? finalDrmKeys : null;
    pendingDrmConfigForNextStreamRef.current = finalDrmConfig || null;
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


  loadLocalFileSourceBridgeRef.current = loadLocalFileSource;
  handleLoadUrlBridgeRef.current = handleLoadUrl;
  playAlbumFileBridgeRef.current = playAlbumFile;
  playFolderFileBridgeRef.current = playFolderFile;
  playAlbumFileWithCdnBridgeRef.current = playAlbumFileWithCdn;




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

  const parts = useMemo<ChapterPart[]>(() => extractChapterParts(chapters), [chapters]);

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
              if (text && isM3uPlaylistText(text, pickedPath)) {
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

  // stripTrackBadgePrefix imported from ./utils/player-core-utils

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

    // ── DASH/HLS audio track switching via Shaka (5.x compatible; selectAudioLanguage was removed) ──
    if (matchedTrack && (matchedTrack as any).isDashAudioTrack && shakaRef.current) {
      if (String(matchedTrack.id) === selectedAudioTrackId) return;
      setAudioTrack(matchedTrack.title || label);
      setSelectedAudioTrackId(String(matchedTrack.id));
      try {
        const player = shakaRef.current as any;
        const lang = (matchedTrack as any).language || 'und';
        const role = ((matchedTrack as any).audioRoles || [])[0] || '';
        const channelsCount = (matchedTrack as any).channelsCount || 0;
        const wasAutoMode = isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current);
        if (typeof player.configure === 'function') {
          const prefAudioList: any[] = [];
          if (lang && lang !== 'und') {
            prefAudioList.push({
              language: lang,
              ...(role ? { role } : {}),
              ...(channelsCount > 0 ? { channelCount: channelsCount } : {}),
            });
          }
          prefAudioList.push({ codec: 'mp4a' }, { codec: 'opus' }, { codec: 'ec-3' }, { codec: 'ac-3' });
          player.configure({
            preferredAudio: prefAudioList,
            abr: { enabled: wasAutoMode },
          });
        }
        const allVariants = typeof player.getVariantTracks === 'function' ? (player.getVariantTracks() || []) : [];
        const targetVariant = pickShakaVariantForAudio(allVariants, {
          audioId: (matchedTrack as any).audioId,
          language: lang,
          role,
          channelsCount,
          label: matchedTrack.title || matchedTrack.label,
        });
        if (targetVariant && typeof player.selectVariantTrack === 'function') {
          player.selectVariantTrack(targetVariant, /* clearBuffer */ true);
        } else if (typeof player.selectAudioTrack === 'function' && typeof player.getAudioTracks === 'function') {
          const audioTracks = player.getAudioTracks() || [];
          const wantAudioId = (matchedTrack as any).audioId;
          const lowerLang = String(lang).toLowerCase();
          const matchedShakaAudio =
            audioTracks.find((at: any) => wantAudioId != null && String(at?.id) === String(wantAudioId)) ||
            audioTracks.find((at: any) => String(at?.language || 'und').toLowerCase() === lowerLang && (!role || (at?.roles || []).includes(role))) ||
            audioTracks.find((at: any) => String(at?.language || 'und').toLowerCase() === lowerLang);
          if (matchedShakaAudio) {
            player.selectAudioTrack(matchedShakaAudio);
          }
        } else if (typeof player.selectAudioLanguage === 'function') {
          if (role) {
            player.selectAudioLanguage(lang, role);
          } else {
            player.selectAudioLanguage(lang);
          }
        }
        console.log('[SHAKA-AUDIO] Switched to audio language:', lang, 'role:', role, 'channels:', channelsCount, 'variantId:', targetVariant?.id ?? null, 'abr:', wasAutoMode, 'track:', matchedTrack.title);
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
            const capMbps = clampBandwidthCapMbps(localStorage.getItem('pref_bandwidthCap'));
            const capBits = capMbps > 0 ? capMbps * 1_000_000 : Infinity;
            shakaRef.current.configure({
              abr: {
                enabled: true,
                switchInterval: 4,
                bandwidthUpgradeTarget: 0.72,
                restrictions: { maxBandwidth: capBits },
              },
            });
            currentQualityLabelRef.current = 'Auto';
            const activeTrack = shakaRef.current.getVariantTracks?.().find((t: any) => t?.active) || null;
            setQuality(formatAutoQualityLabel(activeTrack?.height));
          } else {
            // Manual quality selection
            shakaRef.current.configure({ abr: { enabled: false } });
            const tracks = shakaRef.current.getVariantTracks();
            const targetTrack = tracks.find((t: any) => String(t.id) === String(value));
            if (targetTrack) {
              shakaRef.current.selectVariantTrack(targetTrack, /* clearBuffer */ false);
            }
            currentQualityLabelRef.current = cleanQualityLabel(label);
            setQuality(label);
          }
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

      const currentMuxOffset = getHlsMuxStartOffset(videoSrc);
      const currentPos = video.ended
        ? 0
        : currentMuxOffset + (Number.isFinite(video.currentTime) ? video.currentTime : 0);

      const selectedOption = qualityOptions.find(opt => opt.value === value);
      if (!selectedOption) return;

      const wantedHeight =
        Number((selectedOption as any).height || 0) ||
        (parseInt(String(cleanQualityLabel(label) || ''), 10) || 0);
      const activeShaka = shakaRef.current;
      const shakaTracks = activeShaka ? activeShaka.getVariantTracks() || [] : [];
      const isNativeDashLevel = !!(selectedOption as any).isNativeDashLevel && !!activeShaka;
      const canSwitchViaActiveShaka =
        !isNativeDashLevel &&
        !!activeShaka &&
        shakaTracks.length > 1 &&
        shakaTracks.some(shakaVariantHasAudio) &&
        (
          (selectedOption as any).isMasterAuto ||
          /^Auto\b/i.test(cleanQualityLabel(label)) ||
          (wantedHeight > 0 && shakaTracks.some((t: any) => Number(t?.height || 0) === wantedHeight && shakaVariantHasAudio(t)))
        );

      if (isNativeDashLevel || canSwitchViaActiveShaka) {
        if (activeShaka) {
          const cleaned = cleanQualityLabel(label);
          const isAutoChoice = value === '-1' || !!(selectedOption as any).isMasterAuto || /^Auto\b/i.test(cleaned);
          if (isAutoChoice) {
            console.log('[SHAKA-QUALITY] Setting ABR to auto');
            const capMbps = clampBandwidthCapMbps(localStorage.getItem('pref_bandwidthCap'));
            const capBits = capMbps > 0 ? capMbps * 1_000_000 : Infinity;
            activeShaka.configure({
              abr: {
                enabled: true,
                switchInterval: 4,
                bandwidthUpgradeTarget: 0.72,
                restrictions: { maxBandwidth: capBits },
              },
            });
            selectedQualityValueRef.current = isNativeDashLevel ? '-1' : value;
            currentQualityLabelRef.current = 'Auto';
            const activeTrack = shakaTracks.find((t: any) => t?.active) || null;
            setQuality(formatAutoQualityLabel(activeTrack?.height));
          } else {
            console.log('[SHAKA-QUALITY] Setting manual quality, track id:', value, 'height:', wantedHeight);
            currentQualityLabelRef.current = cleaned;
            activeShaka.configure({ abr: { enabled: false } });
            const activeTrack = shakaTracks.find((t: any) => t?.active) || null;
            const targetTrack = pickShakaVariantForQuality(shakaTracks, {
              targetId: isNativeDashLevel ? value : null,
              targetHeight: wantedHeight,
              activeTrack,
            });
            if (targetTrack) {
              activeShaka.selectVariantTrack(targetTrack, /* clearBuffer */ true);
              selectedQualityValueRef.current = isNativeDashLevel ? String(targetTrack.id) : value;
            }
            setQuality(label);
          }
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

      const cleanedTargetLabel = cleanQualityLabel(label);
      const sameResVariants = qualityVariantsByLabelRef.current[cleanedTargetLabel] || [];
      const switchPlan = resolveLocalQualitySwitch({
        option: effectiveOption,
        currentVideoSrc: videoSrc,
        currentAudioSrc: audioSrc,
        currentTime: currentPos,
        variantsForLabel: sameResVariants,
        fallbackSourcePageUrl: activeOnlineUrlRef.current || loadedUrlInputRef.current || '',
      });

      if (switchPlan.action === 'invalid') {
        console.warn('[QUALITY] Ignoring invalid quality option:', value, label, switchPlan.reason);
        return;
      }

      const currentAnimeAudioTrack = animeAudioTrackMapRef.current[selectedAudioTrackId];
      if (currentAnimeAudioTrack) {
        animeAudioTrackMapRef.current[selectedAudioTrackId] = {
          ...currentAnimeAudioTrack,
          selectedQuality: effectiveOption.value
        };
      }

      if (switchPlan.action === 'noop') {
        setQuality(switchPlan.label || label);
        return;
      }

      const switchIsMux = isHlsMuxStreamUrl(switchPlan.nextValue);
      const nextMuxKey = switchIsMux ? getHlsMuxIdentityKey(switchPlan.nextValue) : null;
      const currentMuxKey = isHlsMuxStreamUrl(videoSrc) ? getHlsMuxIdentityKey(videoSrc) : null;
      if (switchIsMux && nextMuxKey && nextMuxKey === currentMuxKey) {
        setQuality(label);
        return;
      }

      freezeFrame();
      autoPlayPendingRef.current = true;
      setIsPlaying(true);
      // Mux streams are non-seekable pipes that start at 0. Restart ffmpeg at the
      // current time with ?ss= and start the new stream from 0 while preserving display offset/duration.
      pendingRetrySeekTimeRef.current = switchIsMux ? 0 : switchPlan.seekTime;
      currentQualityLabelRef.current = cleanedTargetLabel;
      setQuality(label);
      setOnlineLoadingText(`Switching to ${label}...`);
      setIsOnlineLoading(true);
      activeQualityMetaRef.current = switchPlan.activeMeta;

      // Restrict retries on manual quality switch strictly to alternate codecs for THIS resolution,
      // and never relaunch Playwright/Chromium via fetch-online-video during quality switching.
      const nextRetryUrls = [...switchPlan.filteredRetryUrls];
      if (switchIsMux && nextRetryUrls.length === 0) {
        const masterAutoVal = (baseHttpQualityOptionsRef.current.find((o: any) => o?.isMasterAuto)?.value || '').trim();
        if (masterAutoVal && masterAutoVal !== switchPlan.nextValue && !isHlsMuxStreamUrl(masterAutoVal)) {
          nextRetryUrls.push(masterAutoVal);
        }
      }
      streamRetryUrlsRef.current = nextRetryUrls;
      streamRetryTotalRef.current = nextRetryUrls.length;
      streamRetryAttemptRef.current = 0;
      isRetryingStreamRef.current = false;
      isRemoteRemuxRef.current = false;
      hasEndedTriggeredRef.current = false;

      if (switchIsMux) {
        if (hlsMuxDurationRef.current <= 0 && !isHlsMuxStreamUrl(videoSrc) && Number.isFinite(video.duration) && video.duration > 0) {
          hlsMuxDurationRef.current = video.duration;
        }
        const maxSeek = hlsMuxDurationRef.current > 0 ? Math.max(0, hlsMuxDurationRef.current - 0.5) : Infinity;
        const clampedSeek = Math.max(0, Math.min(switchPlan.seekTime, maxSeek));
        const muxTarget = withHlsMuxStartTime(switchPlan.nextValue, clampedSeek);
        const appliedOffset = getHlsMuxStartOffset(muxTarget);
        hlsMuxSeekOffsetRef.current = appliedOffset;
        setCurrentTime(appliedOffset);
        if (hlsMuxDurationRef.current > 0) {
          setDuration(hlsMuxDurationRef.current);
        }
        if (assInstanceRef.current) {
          assInstanceRef.current.timeOffset = -appliedOffset + subtitleDelayRef.current;
        }
        setVideoSrc(muxTarget);
      } else {
        hlsMuxSeekOffsetRef.current = 0;
        // useEffect([videoSrc]) performs serialized Shaka MSE teardown or native <video> src swap cleanly.
        setVideoSrc(switchPlan.nextValue);
      }
      setAudioSrc(switchPlan.nextAudioUrl);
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
  useEffect(() => { folderFilesRef.current = folderFiles; }, [folderFiles]);
  useEffect(() => { selectedFolderRef.current = selectedFolder; }, [selectedFolder]);

  useEffect(() => {
    const root = document.documentElement.style;
    const subStyle = buildSubtitleStyleVars({
      fontSize: subtitleFontSize,
      fontFamily: subtitleFontFamily,
      color: subtitleColor,
      fontWeight: subtitleFontWeight,
      bgFill: subtitleBgFill,
      textBorder: subtitleTextBorder,
      borderColor: subtitleBorderColor,
    });
    root.setProperty('--sub-font-size', subStyle.fontSizeCss);
    root.setProperty('--sub-font-family', subStyle.fontFamilyCss);
    root.setProperty('--sub-color', subStyle.color);
    root.setProperty('--sub-font-weight', subStyle.fontWeight);
    root.setProperty('--sub-border-color', subStyle.borderColor);
    root.setProperty('--sub-bg-color', subStyle.bgColor);
    root.setProperty('--sub-bg-padding', subStyle.bgPadding);
    root.setProperty('--sub-border-radius', subStyle.borderRadius);
    root.setProperty('--sub-text-stroke', subStyle.textStroke);
    root.setProperty('--sub-text-shadow', subStyle.textShadow);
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
        const ms = Number.isFinite(Number(value)) ? Number(value) : 0;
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
      } else if (key === 'reducedMotion') {
        setReducedMotion(Boolean(value));
      } else if (key === 'tooltipDelay') {
        const delay = parseTooltipDelayMs(value);
        document.documentElement.style.setProperty('--tooltip-delay', `${delay}ms`);
      } else if (key === 'bufferTarget') {
        const target = parseBufferTargetSeconds(value);
        shakaRef.current?.configure({
          streaming: { bufferingGoal: target }
        });
      } else if (key === 'bandwidthCap') {
        const mbps = clampBandwidthCapMbps(value);
        const capBits = mbps > 0 ? mbps * 1_000_000 : Infinity;
        const shakaInst = shakaRef.current;
        if (shakaInst) {
          const isAutoMode = isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current);
          shakaInst.configure({
            abr: { enabled: isAutoMode, restrictions: { maxBandwidth: capBits } }
          });
          const tracks = shakaInst.getVariantTracks?.() || [];
          if (tracks.length > 0 && !isAutoMode) {
            const activeTrack = tracks.find((t: any) => t?.active) || null;
            const activeBw = Number(activeTrack?.bandwidth || activeTrack?.videoBandwidth || 0);
            const rawCapped = pickHighestShakaVariant(tracks, capBits);
            const audioMatchedCapped =
              rawCapped && Number(rawCapped.height || 0) > 0 && shakaVariantHasAudio(activeTrack)
                ? pickShakaVariantForQuality(tracks, { targetHeight: rawCapped.height, activeTrack })
                : null;
            const cappedVariant =
              audioMatchedCapped &&
              (!Number.isFinite(capBits) ||
                Number(audioMatchedCapped.bandwidth || audioMatchedCapped.videoBandwidth || 0) <= capBits)
                ? audioMatchedCapped
                : rawCapped;
            if (cappedVariant && (activeBw > capBits || !Number.isFinite(capBits))) {
              shakaInst.selectVariantTrack(cappedVariant, true);
              const activeFmt = (qualityOptionsRef.current?.[0]?.format || 'DASH') as any;
              const matchingLevel = buildShakaQualityLevels(tracks, activeFmt).find(
                (opt) => opt.levelIndex === cappedVariant.id || (cappedVariant.height > 0 && opt.height === cappedVariant.height)
              );
              if (matchingLevel && hasNativeMultiLevelQualityRef.current) {
                setQuality(matchingLevel.label);
                currentQualityLabelRef.current = matchingLevel.label;
                selectedQualityValueRef.current = matchingLevel.value;
              }
            }
          }
        }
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

    const isActiveHlsMuxPipe = () =>
      !isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoSrcRef.current || video.currentSrc);
    const getPipeOffset = () => {
      if (isRemoteRemuxRef.current) return remoteRemuxSeekOffsetRef.current;
      if (isActiveHlsMuxPipe()) return hlsMuxSeekOffsetRef.current;
      return 0;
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
      const effectiveDur = isRemoteRemuxRef.current && remoteRemuxDurationRef.current > 0
        ? remoteRemuxDurationRef.current
        : (isActiveHlsMuxPipe() && hlsMuxDurationRef.current > 0 ? hlsMuxDurationRef.current : video.duration);
      if (!mediaId || effectiveDur <= 0 || !isFinite(effectiveDur)) return;
      const offset = getPipeOffset();
      const pos = video.currentTime + offset;
      // Don't save if near the start or end (within 5s)
      if (pos < 5 || pos > effectiveDur - 5) {
        try {
          for (const k of getResumeLookupKeys(mediaId)) localStorage.removeItem(k);
        } catch { }
        return;
      }
      try {
        localStorage.setItem(encodeResumeStorageKey(mediaId), JSON.stringify({ pos, dur: effectiveDur, ts: now }));
      } catch { }
    };

    const updateTime = () => {
      if (frozenTimeRef.current === null) {
        // For remote remux and /proxy-hls-mux pipes, add the seek offset so the displayed time is correct
        const offset = getPipeOffset();
        setCurrentTime(video.currentTime + offset);
      }
      syncSeparateAudio();
      clearYoutubeRecoveryTimeout();
      youtubeRecoveryInFlightRef.current = false;
      scheduleYoutubePreferredUpgrade();
      saveResumePosition();

      // ── End-of-stream detection watchdog ──
      if (
        shouldTriggerNearEndWatchdog({
          srcUrl: video.currentSrc || videoSrcRef.current,
          isRemoteRemux: isRemoteRemuxRef.current,
          duration: video.duration,
          currentTime: video.currentTime,
          paused: video.paused,
          hasEndedTriggered: hasEndedTriggeredRef.current,
        })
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
          const offset = getPipeOffset();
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
      const isHlsMux = isActiveHlsMuxPipe();
      // For remote remux and chunked /proxy-hls-mux pipes, use the known total duration
      // since fragmented streams without Content-Length report incrementally growing durations.
      if (isRemoteRemuxRef.current && remoteRemuxDurationRef.current > 0) {
        setDuration(remoteRemuxDurationRef.current);
      } else if (isHlsMux && hlsMuxDurationRef.current > 0) {
        setDuration(hlsMuxDurationRef.current);
      } else if (isHlsMux && Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration + hlsMuxSeekOffsetRef.current);
      } else {
        setDuration(video.duration);
      }
      if (
        shouldMarkStreamAsLive({
          srcUrl: video.currentSrc || videoSrcRef.current,
          isRemoteRemux: isRemoteRemuxRef.current,
          duration: video.duration,
        })
      ) {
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
        try {
          for (const k of getResumeLookupKeys(mediaId)) localStorage.removeItem(k);
        } catch { }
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

      // Generic stall recovery: never flush MSE buffers on live streams or prior to initial playback;
      // for Shaka VOD wait longer so Shaka's native stallEnabled / ABR recovery handles jitter first.
      if (stallRecoveryTimerRef.current) clearTimeout(stallRecoveryTimerRef.current);
      const ctAtWaiting = video.currentTime;
      const shakaWaitDelay = video.readyState === 0 ? 20_000 : (shakaRef.current ? 8_000 : 2_000);
      stallRecoveryTimerRef.current = setTimeout(() => {
        stallRecoveryTimerRef.current = null;
        const v = videoRef.current;
        if (!v || v.paused || v.ended) return;
        // Playhead moved — buffer refilled naturally. Not a real stall.
        if (v.currentTime > ctAtWaiting + 0.5) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }
        if (v.readyState >= 3) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }

        if (isDrmRecoveringRef.current || Date.now() < suppressMediaErrorsUntilRef.current) return;
        if (!shakaRef.current) {
          // Native progressive streams do not need stall recovery. 
          // Forcing a seek or source reload here aborts the active HTTP request and destroys buffering.
          return;
        }
        if (!hasPlaybackStartedForSrcRef.current || shakaRef.current.isLive?.()) {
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
      }, shakaWaitDelay);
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
      const shakaStallDelay = video.readyState === 0 ? 20_000 : (shakaRef.current ? 8_000 : 3_000);
      stallRecoveryTimerRef.current = setTimeout(() => {
        stallRecoveryTimerRef.current = null;
        const v = videoRef.current;
        if (!v || v.paused || v.ended) return;
        if (v.currentTime > ctAtStalled + 0.5) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }
        if (v.readyState >= 3) { if (!youtubeQualitySwitchPendingRef.current) setIsOnlineLoading(false); return; }

        if (isDrmRecoveringRef.current || Date.now() < suppressMediaErrorsUntilRef.current) return;
        if (!shakaRef.current) {
          // Native progressive streams do not need stall recovery.
          // Forcing a seek or source reload here aborts the active HTTP request and destroys buffering.
          return;
        }
        if (!hasPlaybackStartedForSrcRef.current || shakaRef.current.isLive?.()) {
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
      }, shakaStallDelay);
    };
    const onLoadedMetadata = () => {
      updateMediaAudioSink();
      updateQualityText();
      updateTracks();
      if (!shouldHoldFreezeForAudioSwitch(audioSwitchStateRef.current) && !isAudioSwitchingRef.current && !audioSrcRef.current && !/^https?:\/\//i.test(video.currentSrc || videoSrcRef.current)) {
        setIsOnlineLoading(false);
      }
      const isMuxPipe = isHlsMuxStreamUrl(video.currentSrc || videoSrcRef.current);
      if (pendingRetrySeekTimeRef.current !== null) {
        if (!isMuxPipe || pendingRetrySeekTimeRef.current > 0) {
          try {
            console.log("Restoring seek time to:", pendingRetrySeekTimeRef.current);
            const hasFiniteDuration = Number.isFinite(video.duration) && video.duration > 0;
            video.currentTime = hasFiniteDuration
              ? Math.min(pendingRetrySeekTimeRef.current, video.duration)
              : pendingRetrySeekTimeRef.current;
          } catch (e) { }
        }
        pendingRetrySeekTimeRef.current = null;
      } else if (!isMuxPipe) {
        // ── Resume playback: restore saved position ──
        if (localStorage.getItem('pref_resumePlayback') !== 'false') {
          const mediaId = activeOnlineUrlRef.current || currentLocalFilePathRef.current || videoSrcRef.current;
          if (mediaId) {
            try {
              let raw: string | null = null;
              for (const k of getResumeLookupKeys(mediaId)) {
                raw = localStorage.getItem(k);
                if (raw) break;
              }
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
      if (!audioSrcRef.current && !isRetryingStreamRef.current && (video.paused || !isOnline || video.readyState >= 3)) {
        setIsOnlineLoading(false);
        setOnlineLoadingText('');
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
      if (!audioSrcRef.current && !isRetryingStreamRef.current && (video.paused || !isOnline || video.readyState >= 3)) {
        setIsOnlineLoading(false);
        setOnlineLoadingText('');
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
    let handleStreamQualityRefreshed: any;
    let handleStreamQualityRefreshError: any;

    if (electron) {
      handleTracksInfo = (_event: any, data: { audioTracks: any[]; subtitleTracks: any[] }) => {
        if (!currentLocalFilePathRef.current || loadedUrlInputRef.current) return;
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
        if (!currentLocalFilePathRef.current || loadedUrlInputRef.current) return;
        disableAssMode();
        const { cues, imageInfo } = normalizeExtractedSubtitlesPayload(payload);
        setSubtitles(cues);
        setCaption(imageInfo ? `Image Subtitles (${imageInfo.codec.toUpperCase()})` : (cues.length > 0 ? "Custom" : "Off"));
      };

      handleDemuxSubtitlesUpdated = (_event: any, data: { subtitleIndex: number; text: string; format?: string; isAss?: boolean }) => {
        if (!currentLocalFilePathRef.current || loadedUrlInputRef.current) return;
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
        if (
          payload?.requestId != null &&
          activeOnlineRequestIdRef.current !== null &&
          payload.requestId !== activeOnlineRequestIdRef.current
        ) {
          console.log('[ONLINE-IPC] Ignoring superseded media-stream-ready for requestId:', payload.requestId);
          return;
        }

        disableAssMode();
        resetTrackUiState();
        setCaption("Off");
        setSelectedSubtitleLabel("Off");
        setSelectedSubtitleId("off");
        if (shakaRef.current) {
          try { await shakaRef.current.destroy(); } catch { }
          shakaRef.current = null;
        }
        if (videoRef.current) {
          videoRef.current.pause();
          videoRef.current.removeAttribute("src");
          videoRef.current.load();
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

        const reqDrm = payload?.requestId != null
          ? pendingDrmByRequestIdRef.current.get(payload.requestId) || null
          : null;
        if (payload?.requestId != null) {
          pendingDrmByRequestIdRef.current.delete(payload.requestId);
        }

        const nextDrmKeys =
          payload?.drmKeys ||
          reqDrm?.drmKeys ||
          pendingDrmKeysForNextStreamRef.current ||
          null;
        const mergedDrmConfig = mergeDrmConfigs(
          payload?.drmConfig || null,
          reqDrm?.drmConfig || pendingDrmConfigForNextStreamRef.current || null
        );
        streamDrmKeysRef.current = nextDrmKeys;
        streamDrmConfigRef.current = mergedDrmConfig;
        pendingDrmKeysForNextStreamRef.current = null;
        pendingDrmConfigForNextStreamRef.current = null;
        console.log('[IPC-DRM] Resolved drmKeys/config for stream:', {
          hasKeys: Boolean(streamDrmKeysRef.current),
          scheme: streamDrmConfigRef.current?.scheme || 'none',
          requestId: payload?.requestId ?? null,
        });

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

        const incomingDur = Number(payload?.duration || payload?.streamDuration || 0);
        hlsMuxDurationRef.current = (!payload?.isLive && Number.isFinite(incomingDur) && incomingDur > 0) ? incomingDur : 0;
        const streamIsHlsMux = isHlsMuxStreamUrl(streamUrl);
        hlsMuxSeekOffsetRef.current = streamIsHlsMux ? getHlsMuxStartOffset(streamUrl) : 0;
        if (streamIsHlsMux) {
          setCurrentTime(hlsMuxSeekOffsetRef.current);
          if (hlsMuxDurationRef.current > 0) {
            setDuration(hlsMuxDurationRef.current);
          }
        }

        hasEndedTriggeredRef.current = false;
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
                ...q,
                label: cleanQualityLabel(rawLabel),
                rawLabel,
                value: url,
                audioUrl: q.audioUrl || null,
                format: detectFormat(url, rawLabel, q.format || payload.format),
                fileSize: q.fileSize || q.filesize || q.size || null,
                bitrate: q.bitrate || null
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

            qualityRefreshAttemptedRef.current.clear();
            if (chosenOpt) {
              selectedQualityValueRef.current = chosenOpt.value;
              currentQualityLabelRef.current = chosenOpt.label;
              setQuality(chosenOpt.label);
              activeQualityMetaRef.current = {
                sourcePageUrl: String((chosenOpt as any).sourcePageUrl || payload?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || ''),
                label: String((chosenOpt as any).baseLabel || chosenOpt.label || 'Source'),
                height: Number((chosenOpt as any).height || 0),
                originalValue: String((chosenOpt as any).originalValue || (chosenOpt as any).originalUrl || ''),
                originalUrl: String((chosenOpt as any).originalUrl || (chosenOpt as any).originalValue || chosenOpt.value || ''),
                resolvedUrl: String((chosenOpt as any).resolvedUrl || (chosenOpt as any).originalValue || chosenOpt.value || ''),
                proxyRouteId: (chosenOpt as any).proxyRouteId || null,
                isProtected: Boolean((chosenOpt as any).isProtected || (chosenOpt as any).isSigned || (chosenOpt as any).proxyRouteId || /\/proxy\b/i.test(streamUrl)),
                isSigned: Boolean((chosenOpt as any).isSigned || (chosenOpt as any).isProtected),
                value: chosenOpt.value,
              };
            } else {
              selectedQualityValueRef.current = streamUrl || "Auto";
              currentQualityLabelRef.current = "Auto";
              setQuality("Auto");
              if (qOpts.length === 0) setFormat("UND");
              activeQualityMetaRef.current = {
                sourcePageUrl: String(payload?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || ''),
                label: 'Auto',
                height: 0,
                originalValue: String(payload?.originalUrl || ''),
                originalUrl: String(payload?.originalUrl || streamUrl),
                resolvedUrl: String(payload?.resolvedUrl || payload?.originalUrl || streamUrl),
                proxyRouteId: null,
                isProtected: /\/proxy\b/i.test(streamUrl),
                isSigned: false,
                value: streamUrl,
              };
            }

            if (qOpts.length > 1 && chosenOpt?.label !== 'Auto') {
              preserveQualityOptionsRef.current = true;
            } else {
              preserveQualityOptionsRef.current = false;
            }
          } else {
            qualityRefreshAttemptedRef.current.clear();
            baseHttpQualityOptionsRef.current = [];
            setQualityOptions([{ label: "undefined", value: "undefined", format: "UND" }]);
            selectedQualityValueRef.current = "undefined";
            currentQualityLabelRef.current = "undefined";
            setQuality("undefined");
            activeQualityMetaRef.current = {
              sourcePageUrl: String(payload?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || ''),
              label: 'Source',
              height: 0,
              originalValue: String(payload?.originalUrl || ''),
              originalUrl: String(payload?.originalUrl || streamUrl),
              resolvedUrl: String(payload?.resolvedUrl || payload?.originalUrl || streamUrl),
              proxyRouteId: null,
              isProtected: /\/proxy\b/i.test(streamUrl),
              isSigned: false,
              value: streamUrl,
            };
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
              if (!isHlsMuxStreamUrl(streamUrl)) {
                try {
                  console.log("Restoring seek time to:", pendingSeekTime);
                  videoRef.current.currentTime = Math.min(
                    pendingSeekTime,
                    videoRef.current.duration || pendingSeekTime
                  );
                } catch { }
              }
              pendingRetrySeekTimeRef.current = null;
            }
            videoRef.current?.removeEventListener("loadedmetadata", restorePendingSeek);
          };

          videoRef.current.addEventListener("loadedmetadata", restorePendingSeek);
          // If streamUrl differs from the current state value, the videoSrc effect loads it.
          // Loading here too would abort the first request (kills the /proxy-hls-mux ffmpeg pipe).
          const stateWillReloadVideo = streamUrl !== videoSrcRef.current;
          if (!isManifestTransport && !stateWillReloadVideo) {
            videoRef.current.src = streamUrl;
            videoRef.current.load();
            tryAutoPlay();
          }
        }
      };

      handleStreamError = (_event: any, data: { message?: string, isRateLimit?: boolean, isRestricted?: boolean, title?: string, sourcePageUrl?: string }) => {
        resetTrackUiState();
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

        if (data?.isRestricted) {
          setVideoTitle(message);
          setRestrictedMediaNotify({
            title: data?.title || "Restricted Content",
            message: message,
            url: data?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || '',
          });
        } else if (data?.isRateLimit) {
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

      handleStreamQualityRefreshed = (_event: any, data: any) => {
        const refreshedUrl = String(data?.url || data?.newUrl || '').trim();
        if (!refreshedUrl) return;
        isRetryingStreamRef.current = false;
        const seekTime = Number.isFinite(Number(data?.currentTime))
          ? Number(data.currentTime)
          : ((videoRef.current?.currentTime || 0) + (isHlsMuxStreamUrl(videoSrcRef.current) ? hlsMuxSeekOffsetRef.current : 0));
        const refreshedIsMux = isHlsMuxStreamUrl(refreshedUrl);
        pendingRetrySeekTimeRef.current = refreshedIsMux ? 0 : seekTime;

        if (Array.isArray(data?.qualities) && data.qualities.length > 0) {
          const refreshedOpts = data.qualities.map((q: any) => {
            const url = String(q.value || q.url || refreshedUrl);
            const rawLabel = String(q.label || 'Source');
            return {
              ...q,
              label: cleanQualityLabel(rawLabel),
              rawLabel,
              value: url,
              format: detectFormat(url, rawLabel, q.format),
            };
          });
          baseHttpQualityOptionsRef.current = refreshedOpts;
          qualityOptionsRef.current = refreshedOpts;
          setQualityOptions(refreshedOpts);
          const matchedOpt = matchQualityOptionByUrl(refreshedUrl, refreshedOpts) || refreshedOpts[0];
          if (matchedOpt) {
            selectedQualityValueRef.current = matchedOpt.value;
            currentQualityLabelRef.current = matchedOpt.label;
            setQuality(matchedOpt.label);
            activeQualityMetaRef.current = {
              sourcePageUrl: String(data?.sourcePageUrl || (matchedOpt as any).sourcePageUrl || activeOnlineUrlRef.current || ''),
              label: String((matchedOpt as any).baseLabel || matchedOpt.label || 'Source'),
              height: Number((matchedOpt as any).height || 0),
              originalValue: String((matchedOpt as any).originalValue || data?.originalUrl || ''),
              originalUrl: String((matchedOpt as any).originalUrl || data?.originalUrl || refreshedUrl),
              resolvedUrl: String((matchedOpt as any).resolvedUrl || data?.originalUrl || refreshedUrl),
              proxyRouteId: (matchedOpt as any).proxyRouteId || null,
              isProtected: true,
              isSigned: true,
              value: matchedOpt.value,
            };
          }
        } else {
          selectedQualityValueRef.current = refreshedUrl;
          if (activeQualityMetaRef.current) {
            activeQualityMetaRef.current = {
              ...activeQualityMetaRef.current,
              value: refreshedUrl,
              originalUrl: String(data?.originalUrl || activeQualityMetaRef.current.originalUrl),
            };
          }
        }

        autoPlayPendingRef.current = true;
        setIsPlaying(true);
        setOnlineLoadingText('Loading refreshed stream...');
        setIsOnlineLoading(true);
        if (refreshedIsMux) {
          const maxSeek = hlsMuxDurationRef.current > 0 ? Math.max(0, hlsMuxDurationRef.current - 0.5) : Infinity;
          const clampedSeek = Math.max(0, Math.min(seekTime, maxSeek));
          const targetUrl = withHlsMuxStartTime(refreshedUrl, clampedSeek);
          const appliedOffset = getHlsMuxStartOffset(targetUrl);
          hlsMuxSeekOffsetRef.current = appliedOffset;
          setCurrentTime(appliedOffset);
          if (hlsMuxDurationRef.current > 0) {
            setDuration(hlsMuxDurationRef.current);
          }
          if (assInstanceRef.current) {
            assInstanceRef.current.timeOffset = -appliedOffset + subtitleDelayRef.current;
          }
          setVideoSrc(targetUrl);
        } else {
          hlsMuxSeekOffsetRef.current = 0;
          setVideoSrc(refreshedUrl);
        }
      };

      handleStreamQualityRefreshError = (_event: any, data: { message?: string; sourcePageUrl?: string }) => {
        isRetryingStreamRef.current = false;
        unfreezeFrame(true);
        setIsOnlineLoading(false);
        setOnlineLoadingText('');
        setIsPlaying(false);
        setVideoTitle('Stream unavailable (HTTP 403)');
        setScrapeFailedNotify({
          url: data?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || '',
          reason: data?.message || 'Quality stream blocked or expired (HTTP 403).',
        });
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
      electron.ipcRenderer.on("stream-quality-refreshed", handleStreamQualityRefreshed);
      electron.ipcRenderer.on("stream-quality-refresh-error", handleStreamQualityRefreshError);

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

        resetTrackUiState();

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

        const normalizedYoutubeAudioTracks = normalizeYoutubeAudioTracks(data?.audioTracks);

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
        electron.ipcRenderer.removeListener("stream-quality-refreshed", handleStreamQualityRefreshed);
        electron.ipcRenderer.removeListener("stream-quality-refresh-error", handleStreamQualityRefreshError);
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

      const normalizedYoutubeAudioTracks = normalizeYoutubeAudioTracks(data?.audioTracks);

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
      resetTrackUiState();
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
      if (data?.isRestricted) {
        setRestrictedMediaNotify({
          title: data?.title || "Restricted Content",
          message: message,
          url: data?.sourcePageUrl || activeOnlineUrlRef.current || loadedUrlInputRef.current || '',
        });
      }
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

  const hasSubtitlesAvailable = computeHasSubtitlesAvailable({
    availableTextTracks,
    subtitles,
    assMode,
    embeddedSubtitleText,
    selectedSubtitleId,
  });
  const isScrapingOnlineNow =
    isOnlineLoading && !!onlineLoadingText && onlineLoadingText !== "Loading local file...";
  const hasScrapingTopTab = typeof __AETHER_PW__ !== "undefined" && __AETHER_PW__;

  const responsiveLayout = useMemo(
    () =>
      computeResponsiveLayout({
        containerWidth,
        hasWindowControls: !isFullscreen && !isCustomPipActive,
        hasSubtitles: hasSubtitlesAvailable,
        hasScrapingTab: hasScrapingTopTab,
        isScrapingOnline: isScrapingOnlineNow,
        isLive: isYoutubeLive,
      }),
    [
      containerWidth,
      isFullscreen,
      isCustomPipActive,
      hasSubtitlesAvailable,
      hasScrapingTopTab,
      isScrapingOnlineNow,
      isYoutubeLive,
    ]
  );

  useEffect(() => {
    if (responsiveLayout.shouldAutoCollapseTopMenu) {
      setIsTopMenuExpanded((prev) => {
        if (!prev) return prev;
        topMenuAutoCollapsedRef.current = true;
        return false;
      });
      closeTopMenuNow();
    } else if (topMenuAutoCollapsedRef.current) {
      topMenuAutoCollapsedRef.current = false;
      setIsTopMenuExpanded(true);
    }
  }, [responsiveLayout.shouldAutoCollapseTopMenu, closeTopMenuNow]);

  useEffect(() => {
    if (responsiveLayout.overflowRightIds.length === 0 && responsiveLayout.showTitleBar) {
      setIsOverflowMenuOpen(false);
    }
  }, [responsiveLayout.overflowRightIds.length, responsiveLayout.showTitleBar]);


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

  const performHlsMuxSeek = useCallback((rawSeekTime: number) => {
    const activeUrl = videoSrcRef.current || videoRef.current?.currentSrc || '';
    if (!isHlsMuxStreamUrl(activeUrl)) return;
    const maxDur = hlsMuxDurationRef.current > 0 ? Math.max(0, hlsMuxDurationRef.current - 0.5) : Infinity;
    const clamped = Math.max(0, Math.min(Number.isFinite(rawSeekTime) ? rawSeekTime : 0, maxDur));
    const nextSrc = withHlsMuxStartTime(activeUrl, clamped);
    const appliedOffset = getHlsMuxStartOffset(nextSrc);

    if (nextSrc === activeUrl && videoRef.current && videoRef.current.currentTime < 1) {
      hlsMuxSeekOffsetRef.current = appliedOffset;
      setCurrentTime(appliedOffset);
      return;
    }

    hlsMuxSeekOffsetRef.current = appliedOffset;
    setCurrentTime(appliedOffset);
    hasEndedTriggeredRef.current = false;
    setIsOnlineLoading(true);
    setOnlineLoadingText("");
    freezeFrame();
    autoPlayPendingRef.current = true;
    pendingRetrySeekTimeRef.current = 0;

    if (nextSrc === activeUrl && videoRef.current) {
      videoRef.current.src = nextSrc;
      videoRef.current.load();
      tryAutoPlay();
    } else {
      setVideoSrc(nextSrc);
    }

    if (assInstanceRef.current) {
      assInstanceRef.current.timeOffset = -appliedOffset + subtitleDelayRef.current;
    }
  }, [freezeFrame, tryAutoPlay]);

  const seekTo = useCallback((time: number) => {
    if (!videoRef.current) return;
    if (isRemoteRemuxRef.current) {
      performRemoteRemuxSeek(time);
    } else if (isHlsMuxStreamUrl(videoSrcRef.current || videoRef.current.currentSrc)) {
      performHlsMuxSeek(time);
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
  }, [performRemoteRemuxSeek, performHlsMuxSeek]);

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

  usePlayerKeyboardShortcuts({
    videoRef,
    audioRef,
    audioSrcRef,
    shakaRef,
    isRemoteRemuxRef,
    remoteRemuxSeekOffsetRef,
    remoteRemuxDurationRef,
    hlsMuxSeekOffsetRef,
    hlsMuxDurationRef,
    isAudioBufferingSeekRef,
    bufferStallPlaybackRateRef,
    playNextEntryRef,
    playPrevEntryRef,
    videoSrc,
    isMuted,
    volume,
    playbackSpeed,
    duration,
    isSettingsOpen,
    isEncoderOpen,
    isDownloadOpen,
    isLoaderOpen,
    isMediaDetailsOpen,
    isFullscreen,
    isPrefsOpen,
    selectedSubtitleId,
    availableAudioTracks,
    selectedAudioTrackId,
    audioTrack,
    chapters,
    parts,
    setLoaderTab,
    setLoaderOnlyPlaylist,
    setIsLoaderOpen,
    setIsDownloadOpen,
    setIsEncoderOpen,
    setIsMediaDetailsOpen,
    setIsSettingsOpen,
    setIsPrefsOpen,
    setSubtitleDelay,
    setIsOnlineLoading,
    toggleFullscreen,
    toggleMute,
    toggleCaptions,
    handleAudioTrackChange,
    changeSpeed,
    applyVolume,
    handlePlayPause,
    togglePip,
    performRemoteRemuxSeek,
    performHlsMuxSeek,
    triggerRipple,
    showStatus,
    goToNextChapter,
    goToPrevChapter,
    goToNextPart,
    goToPrevPart,
    openLocalFileDialog,
  });

  const resetControlsTimer = () => {
    setShowControls(true);
    if (hideControlsTimeout.current) {
      clearTimeout(hideControlsTimeout.current);
      hideControlsTimeout.current = null;
    }
    if (!isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen) return;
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
    if (isPlaying && !isSettingsOpen && !activeMenu && !isOverflowMenuOpen) {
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
  }, [isPlaying, isSettingsOpen, activeMenu, isOverflowMenuOpen]);

  useEffect(() => {
    // Ensure the window is focused on mount so shortcuts work immediately
    window.focus();
  }, []);

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressAreaRef.current || !videoRef.current) return;
    const rect = progressAreaRef.current.getBoundingClientRect();
    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const isMuxPipe = !isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoSrcRef.current || videoRef.current.currentSrc);
    const effectiveDuration = isRemoteRemuxRef.current
      ? remoteRemuxDurationRef.current
      : (isMuxPipe && hlsMuxDurationRef.current > 0 ? hlsMuxDurationRef.current : duration);
    if (!Number.isFinite(effectiveDuration) || effectiveDuration <= 0) return;
    const seekTime = percent * effectiveDuration;

    if (isRemoteRemuxRef.current) {
      performRemoteRemuxSeek(seekTime);
    } else if (isMuxPipe) {
      performHlsMuxSeek(seekTime);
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
    <MotionConfig reducedMotion={reducedMotion ? "always" : "user"}>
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
        .reduced-motion .spinner {
          animation: rotate 3.6s linear infinite !important;
        }
        .reduced-motion .path {
          animation: none !important;
          stroke-dasharray: 90, 150;
          stroke-dashoffset: -35px;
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

        <MediaInformationModal
          isOpen={isMediaDetailsOpen}
          onClose={() => setIsMediaDetailsOpen(false)}
          videoTitle={videoTitle}
          isOnlineVideo={isOnlineVideo}
          streamFormat={streamFormat}
          isHlsSource={isHlsSource}
          isDashSource={isDashSource}
          isProbing={isProbing}
          isYoutubeLive={isYoutubeLive}
          streamFileSize={streamFileSize}
          streamBitrate={streamBitrate}
          streamVideoCodec={streamVideoCodec}
          hdrType={hdrType}
          streamAudioCodec={streamAudioCodec}
          videoRef={videoRef}
          streamFps={streamFps}
          shakaStats={shakaStats}
          activeEngine={activeEngineRef.current}
          qualityOptions={qualityOptions}
          availableAudioTracks={availableAudioTracks}
          availableTextTracks={availableTextTracks}
          loadedUrlInput={loadedUrlInputRef.current}
          videoSrc={videoSrc}
          probeCurrentMedia={probeCurrentMedia}
          drmDiagnostics={drmDiagnostics}
        />

        <MediaLoaderModal
          isOpen={isLoaderOpen}
          onClose={() => setIsLoaderOpen(false)}
          loaderTab={loaderTab}
          setLoaderTab={setLoaderTab}
          loaderOnlyPlaylist={loaderOnlyPlaylist}
          setLoaderOnlyPlaylist={setLoaderOnlyPlaylist}
          activePlaylistId={activePlaylistId}
          setActivePlaylistId={setActivePlaylistId}
          localPathInput={localPathInput}
          setLocalPathInput={setLocalPathInput}
          localPathInputRef={localPathInputRef}
          openLocalFileDialog={openLocalFileDialog}
          loadLocalFileSource={loadLocalFileSource}
          authorizeUserLocalPath={authorizeUserLocalPath}
          playlists={playlists}
          persistPlaylists={persistPlaylists}
          urlInput={urlInput}
          setUrlInput={setUrlInput}
          urlInputRef={urlInputRef}
          refererInput={refererInput}
          setRefererInput={setRefererInput}
          advancedStreamOpen={advancedStreamOpen}
          setAdvancedStreamOpen={setAdvancedStreamOpen}
          cookieInput={cookieInput}
          setCookieInput={setCookieInput}
          originInput={originInput}
          setOriginInput={setOriginInput}
          userAgentPreset={userAgentPreset}
          setUserAgentPreset={setUserAgentPreset}
          drmScheme={drmScheme}
          setDrmScheme={setDrmScheme}
          clearKeyInput={clearKeyInput}
          setClearKeyInput={setClearKeyInput}
          drmLicenseUrl={drmLicenseUrl}
          setDrmLicenseUrl={setDrmLicenseUrl}
          isProbingUrl={isProbingUrl}
          submitUrlInput={submitUrlInput}
          playlistProps={{
            plSearchQuery,
            setPlSearchQuery,
            plGroupFilter,
            setPlGroupFilter,
            plSortMode,
            setPlSortMode,
            plShowFavoritesOnly,
            setPlShowFavoritesOnly,
            plPlayingEntryId,
            plEditingEntryId,
            setPlEditingEntryId,
            plListRenamingId,
            setPlListRenamingId,
            plDragOverId,
            setPlDragOverId,
            plImportMode,
            setPlImportMode,
            plImportUrl,
            setPlImportUrl,
            plRefreshing,
            plScrollRef,
            plSentinelRef,
            plVisibleCount,
            importPlaylistFromFile,
            importPlaylistFromUrl,
            refreshPlaylist,
            deletePlaylist,
            togglePlaylistAutoRefresh,
            toggleFavorite,
            renamePlaylistEntry,
            renamePlaylist,
            deletePlaylistEntry,
            reorderPlaylistEntries,
            exportPlaylist,
            playPlaylistEntry,
          }}
        />


        <DownloadManagerModal
          isOpen={isDownloadOpen}
          onClose={() => setIsDownloadOpen(false)}
          activeOnlineUrl={activeOnlineUrl}
          videoSrc={videoSrc}
          audioSrc={audioSrc}
          videoTitle={videoTitle}
          format={format}
          qualityOptions={qualityOptions}
          isYoutubeStream={isYoutubeStream}
          isYoutubeLive={isYoutubeLive}
          isDemuxedLocalFile={isDemuxedLocalFile}
          streamDrmKeys={streamDrmKeysRef.current}
          availableTextTracks={availableTextTracks}
          eligibleDlAudioTracks={eligibleDlAudioTracks}
          selectedDlAudioTrackIds={selectedDlAudioTrackIds}
          setSelectedDlAudioTrackIds={setSelectedDlAudioTrackIds}
          isDlAudioExpanded={isDlAudioExpanded}
          setIsDlAudioExpanded={setIsDlAudioExpanded}
          dlTab={dlTab}
          setDlTab={setDlTab}
          dlSavePath={dlSavePath}
          setDlSavePath={setDlSavePath}
          dlOutputFormat={dlOutputFormat}
          setDlOutputFormat={setDlOutputFormat}
          dlThreads={dlThreads}
          setDlThreads={setDlThreads}
          dlProxy={dlProxy}
          setDlProxy={setDlProxy}
          dlMaxConcurrent={dlMaxConcurrent}
          setDlMaxConcurrent={setDlMaxConcurrent}
          dlMemoryBudget={dlMemoryBudget}
          setDlMemoryBudget={setDlMemoryBudget}
          dlMaxRetries={dlMaxRetries}
          setDlMaxRetries={setDlMaxRetries}
          dlSpeedSmoothing={dlSpeedSmoothing}
          setDlSpeedSmoothing={setDlSpeedSmoothing}
          dlWriteBuffer={dlWriteBuffer}
          setDlWriteBuffer={setDlWriteBuffer}
          dlAdaptiveThreads={dlAdaptiveThreads}
          setDlAdaptiveThreads={setDlAdaptiveThreads}
          dlDiskSpaceCheck={dlDiskSpaceCheck}
          setDlDiskSpaceCheck={setDlDiskSpaceCheck}
          dlMultiAudioPolicy={dlMultiAudioPolicy}
          setDlMultiAudioPolicy={setDlMultiAudioPolicy}
          audioCodecPref={audioCodecPref}
          setAudioCodecPref={setAudioCodecPref}
          audioBitratePref={audioBitratePref}
          setAudioBitratePref={setAudioBitratePref}
          recRemuxEnabled={recRemuxEnabled}
          setRecRemuxEnabled={setRecRemuxEnabled}
          recOutputFormat={recOutputFormat}
          setRecOutputFormat={setRecOutputFormat}
          recBitratePreset={recBitratePreset}
          setRecBitratePreset={setRecBitratePreset}
          dlProgress={dlProgress}
          setDlProgress={setDlProgress}
          setDeleteConfirm={setDeleteConfirm}
          buildDownloadEngineOptions={buildDownloadEngineOptions}
          handleRetryDownload={handleRetryDownload}
          duration={duration}
          streamFileSize={streamFileSize}
        />

        <PlayerAlertModals
          deleteConfirm={deleteConfirm}
          onCloseDeleteConfirm={() => setDeleteConfirm(null)}
          onConfirmDelete={(target) => {
            getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: target.dlId, filePath: target.filePath });
          }}
          deadStreamNotify={deadStreamNotify}
          onCloseDeadStream={() => setDeadStreamNotify(null)}
          onSkipDeadStreamNext={() => playNextEntryRef.current()}
          scrapeFailedNotify={scrapeFailedNotify}
          onCloseScrapeFailed={() => setScrapeFailedNotify(null)}
          onRetryScrapeFailed={(retryUrl) => {
            void handleLoadUrl(retryUrl);
          }}
          ytdlpRateLimitNotify={ytdlpRateLimitNotify}
          onCloseRateLimit={() => setYtdlpRateLimitNotify(false)}
          restrictedMediaNotify={restrictedMediaNotify}
          onCloseRestrictedMedia={() => setRestrictedMediaNotify(null)}
        />

        <div
          className={`video-container group ${!isPlaying ? "paused" : ""} ${isSettingsOpen ? "settings-open" : ""
            } ${isOverflowMenuOpen ? "overflow-menu-open" : ""} ${!showControls && isPlaying && !isSettingsOpen && !isOverflowMenuOpen ? "fade-out" : ""}`}
          id="video-container"
          onMouseMove={resetControlsTimer}
          onMouseLeave={hideControlsNow}
        >
          <video
            id="main-video"
            ref={videoRef}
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
            <svg className="spinner" viewBox="0 0 50 50" aria-hidden="true">
              <circle className="path" cx="25" cy="25" r="20"></circle>
            </svg>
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
                  opacity: showControls || !isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen ? 1 : 0,
                  pointerEvents: showControls || !isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen ? "auto" : "none",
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
          <TopMenuBar
            isCustomPipActive={isCustomPipActive}
            isTopMenuExpanded={isTopMenuExpanded}
            setIsTopMenuExpanded={setIsTopMenuExpanded}
            topMenuAutoCollapsedRef={topMenuAutoCollapsedRef}
            activeMenu={activeMenu}
            setActiveMenu={setActiveMenu}
            activeSubmenu={activeSubmenu}
            setActiveSubmenu={setActiveSubmenu}
            expandedOverflowTopSection={expandedOverflowTopSection}
            setExpandedOverflowTopSection={setExpandedOverflowTopSection}
            topMenuMaxWidth={responsiveLayout.topMenuMaxWidth}
            visibleTopMenuIds={responsiveLayout.visibleTopMenuIds}
            overflowTopMenuIds={responsiveLayout.overflowTopMenuIds}
            showControls={showControls}
            isPlaying={isPlaying}
            isSettingsOpen={isSettingsOpen}
            isOverflowMenuOpen={isOverflowMenuOpen}
            setShowControls={setShowControls}
            setIsSettingsOpen={setIsSettingsOpen}
            clearTopMenuTimers={clearTopMenuTimers}
            openTopMenu={openTopMenu}
            closeTopMenuNow={closeTopMenuNow}
            scheduleTopMenuClose={scheduleTopMenuClose}
            openTopSubmenu={openTopSubmenu}
            scheduleTopSubmenuClose={scheduleTopSubmenuClose}
            settingsCloseTimeoutRef={settingsCloseTimeoutRef}
            videoRef={videoRef}
            duration={duration}
            playbackSpeed={playbackSpeed}
            isMuted={isMuted}
            volume={volume}
            isFullscreen={isFullscreen}
            isAlwaysOnTop={isAlwaysOnTop}
            caption={caption}
            selectedSubtitleId={selectedSubtitleId}
            availableTextTracks={availableTextTracks}
            availableAudioTracks={availableAudioTracks}
            selectedAudioTrackId={selectedAudioTrackId}
            scrapingHeadless={scrapingHeadless}
            scrapingStealth={scrapingStealth}
            scrapingAdblock={scrapingAdblock}
            scrapingTimeout={scrapingTimeout}
            setLoaderTab={setLoaderTab}
            setLoaderOnlyPlaylist={setLoaderOnlyPlaylist}
            setPlImportMode={setPlImportMode}
            setIsLoaderOpen={setIsLoaderOpen}
            setIsMediaDetailsOpen={setIsMediaDetailsOpen}
            setIsEncoderOpen={setIsEncoderOpen}
            setIsDownloadOpen={setIsDownloadOpen}
            setIsPrefsOpen={setIsPrefsOpen}
            setPrefsCategory={setPrefsCategory}
            probeCurrentMedia={probeCurrentMedia}
            handlePlayPause={handlePlayPause}
            handleStop={handleStop}
            changeSpeed={changeSpeed}
            handleAudioTrackChange={handleAudioTrackChange}
            applyVolume={applyVolume}
            toggleMute={toggleMute}
            selectSubtitle={selectSubtitle}
            openSubtitleFileDialog={openSubtitleFileDialog}
            toggleFullscreen={toggleFullscreen}
            togglePip={togglePip}
            handleScreenshot={handleScreenshot}
            toggleAlwaysOnTop={toggleAlwaysOnTop}
            toggleScrapingHeadless={toggleScrapingHeadless}
            toggleScrapingStealth={toggleScrapingStealth}
            toggleScrapingAdblock={toggleScrapingAdblock}
            setScrapingTimeout={setScrapingTimeout}
          />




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
                  const retryUrl = loadedUrlInputRef.current || activeOnlineUrlRef.current || tlsCertPrompt.url;
                  if (electron?.ipcRenderer?.invoke) {
                    await electron.ipcRenderer.invoke("tls:allow-host", {
                      host: tlsCertPrompt.host,
                      url: tlsCertPrompt.url,
                      fingerprint: tlsCertPrompt.fingerprint ?? null,
                    });
                    if (videoSrcRef.current) {
                      await electron.ipcRenderer.invoke("invalidate-stream-route", videoSrcRef.current).catch(() => { });
                    }
                    if (retryUrl) {
                      await electron.ipcRenderer.invoke("invalidate-stream-route", retryUrl).catch(() => { });
                    }
                  }
                  const fromPlaylist = Boolean(plPlayingEntryIdRef.current);
                  setTlsCertPrompt(null);
                  if (retryUrl) void handleLoadUrl(retryUrl, undefined, undefined, fromPlaylist);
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

          <QuickSettingsMenu
            isSettingsOpen={isSettingsOpen}
            settingsMenuRef={settingsMenuRef}
            activeSubmenu={activeSubmenu}
            setActiveSubmenu={setActiveSubmenu}
            quality={quality}
            qualityOptions={qualityOptions}
            selectedQualityValueRef={selectedQualityValueRef}
            playbackSpeed={playbackSpeed}
            caption={caption}
            selectedSubtitleLabel={selectedSubtitleLabel}
            selectedSubtitleId={selectedSubtitleId}
            availableTextTracks={availableTextTracks}
            audioTrack={audioTrack}
            selectedAudioTrackId={selectedAudioTrackId}
            availableAudioTracks={availableAudioTracks}
            streamVideoCodec={streamVideoCodec}
            streamAudioCodec={streamAudioCodec}
            hdrType={hdrType}
            isDemuxedLocalFile={isDemuxedLocalFile}
            changeSpeed={changeSpeed}
            handleQualityChange={handleQualityChange}
            setCaption={setCaption}
            setSelectedSubtitleLabel={setSelectedSubtitleLabel}
            setSelectedSubtitleId={setSelectedSubtitleId}
            setSubtitles={setSubtitles}
            setEmbeddedSubtitleText={setEmbeddedSubtitleText}
            disableAssMode={disableAssMode}
            disableEmbeddedTracks={disableEmbeddedTracks}
            applyDemuxTrackState={applyDemuxTrackState}
            openSubtitleFileDialog={openSubtitleFileDialog}
            selectSubtitle={selectSubtitle}
            handleAudioTrackChange={handleAudioTrackChange}
            setAudioTrack={setAudioTrack}
            setSelectedAudioTrackId={setSelectedAudioTrackId}
          />

          <div
            className={`video-controls z-[130] ${responsiveLayout.compactControls ? "compact-controls" : ""} ${responsiveLayout.compactVolume ? "compact-volume" : ""}`}
            style={{ opacity: showControls || !isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen ? 1 : 0 }}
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

            <div className="control-bar-content justify-between gap-2">
              <div className={`flex min-w-0 items-center ${responsiveLayout.compactControls ? "gap-1.5" : "gap-2"}`}>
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
                  ) : responsiveLayout.compactTime ? (
                    <span>{formatTime(currentTime)}</span>
                  ) : (
                    <>
                      <span>{formatTime(currentTime)}</span>&nbsp;/&nbsp;<span className="text-white/60">{formatTime(duration)}</span>
                    </>
                  )}
                </div>

                {responsiveLayout.showTitleBar && (() => {
                  const isScrapingOnline = isOnlineLoading && !!onlineLoadingText && onlineLoadingText !== "Loading local file...";
                  const clampedTitleMax = `${responsiveLayout.titleMaxWidth}px`;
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
                        width: (isScrapingOnline && onlineLoadingText) || titleOverflows ? clampedTitleMax : 'fit-content',
                        maxWidth: clampedTitleMax,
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

              {(() => {
                const openDownloadModal = () => {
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
                };

                const rightActions: Record<OverflowableRightControlId, {
                  label: string;
                  shortcut?: string;
                  active?: boolean;
                  onClick: () => void;
                  renderIcon: (compact?: boolean) => React.ReactNode;
                }> = {
                  open: {
                    label: "Open media",
                    shortcut: "Ctrl+O",
                    onClick: () => closeSettingsPanel(() => {
                      setLoaderTab("local");
                      setLoaderOnlyPlaylist(false);
                      setIsLoaderOpen(true);
                    }),
                    renderIcon: (compact) => <Plus className={compact ? "h-4.5 w-4.5" : "h-6 w-6"} />,
                  },
                  subtitles: {
                    label: selectedSubtitleId === "off"
                      ? "Subtitles (Off)"
                      : (caption !== "Off" ? `Subtitles (${caption})` : "Subtitles (On)"),
                    shortcut: "C",
                    active: selectedSubtitleId !== "off",
                    onClick: () => { void toggleCaptions(); },
                    renderIcon: (compact) =>
                      selectedSubtitleId === "off" ? (
                        <CaptionsOff className={`${compact ? "h-4.5 w-4.5" : "h-6 w-6"} text-white/70`} />
                      ) : (
                        <CaptionsEnabledIcon className={`${compact ? "h-4.5 w-4.5" : "h-6 w-6"} text-white`} />
                      ),
                  },
                  playlists: {
                    label: "Playlists",
                    onClick: () => closeSettingsPanel(() => {
                      setLoaderTab("playlist");
                      setLoaderOnlyPlaylist(true);
                      setIsLoaderOpen(true);
                    }),
                    renderIcon: (compact) => <ListVideo className={compact ? "h-4.5 w-4.5" : "h-6 w-6"} />,
                  },
                  download: {
                    label: "Download",
                    shortcut: "Ctrl+D",
                    onClick: () => closeSettingsPanel(openDownloadModal),
                    renderIcon: (compact) => <ArrowDownToLine className={compact ? "h-4.5 w-4.5" : "h-6 w-6"} />,
                  },
                  pip: {
                    label: "Miniplayer",
                    shortcut: "I",
                    onClick: () => closeSettingsPanel(() => { void togglePip(); }),
                    renderIcon: (compact) => <CustomPictureInPicture className={compact ? "h-4.5 w-4.5" : "h-6 w-6"} />,
                  },
                  vr: {
                    label: vrModeActive ? "Exit VR View" : "VR / 360° View",
                    active: vrModeActive,
                    onClick: () => closeSettingsPanel(() => { toggleVRMode(); }),
                    renderIcon: (compact) =>
                      vrModeActive ? (
                        <RectangleGoggles className={`${compact ? "h-4.5 w-4.5" : "h-6 w-6"} text-white`} fill="white" strokeWidth={2.5} />
                      ) : (
                        <RectangleGoggles className={compact ? "h-4.5 w-4.5" : "h-6 w-6"} strokeWidth={2.5} style={{ color: "rgba(255, 255, 255, 0.85)" }} />
                      ),
                  },
                };

                const renderInlineAction = (id: OverflowableRightControlId) => {
                  const action = rightActions[id];
                  if (id === "subtitles") {
                    return (
                      <div
                        key={id}
                        className={`overflow-visible transition-all duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] flex items-center justify-center ${responsiveLayout.compactControls ? "w-10" : "w-12"}`}
                      >
                        <div className="tooltip-container relative h-10 w-full flex items-center justify-center">
                          <button onClick={action.onClick}>
                            {action.renderIcon(false)}
                          </button>
                          <div className="tooltip">
                            <span>{action.label}</span>
                            {action.shortcut && <span className="tooltip-keyboard-shortcut">{action.shortcut}</span>}
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div key={id} className="tooltip-container relative">
                      <button
                        onClick={action.onClick}
                        className={id === "vr" && action.active ? "vr-toggle-active" : undefined}
                      >
                        {action.renderIcon(false)}
                      </button>
                      <div className="tooltip">
                        <span>{action.label}</span>
                        {action.shortcut && <span className="tooltip-keyboard-shortcut">{action.shortcut}</span>}
                      </div>
                    </div>
                  );
                };

                const visibleBeforeSettings = responsiveLayout.visibleRightIds.filter((id) => id !== "vr");
                const showVrInline = responsiveLayout.visibleRightIds.includes("vr");
                const hasOverflowMenu = responsiveLayout.overflowRightIds.length > 0;

                return (
                  <div className="relative flex shrink-0 items-center" ref={overflowMenuRef}>
                    <AnimatePresence>
                      {isOverflowMenuOpen && hasOverflowMenu && (
                        <motion.div
                          initial={{ opacity: 0, y: 8, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 8, scale: 0.96 }}
                          transition={{ duration: 0.16, ease: "easeOut" }}
                          className="right-overflow-dropup"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {!responsiveLayout.showTitleBar && (
                            <button
                              type="button"
                              className="right-overflow-item"
                              onClick={() => {
                                setIsOverflowMenuOpen(false);
                                closeSettingsPanel(() => {
                                  setIsMediaDetailsOpen(true);
                                  probeCurrentMedia();
                                });
                              }}
                            >
                              <span className="flex min-w-0 items-center gap-2.5">
                                <Info className="h-4 w-4 shrink-0 text-white/75" />
                                <span className="truncate">Media Info</span>
                              </span>
                              <span className="text-[10px] text-white/35">Ctrl+I</span>
                            </button>
                          )}
                          {!responsiveLayout.showTitleBar && (
                            <div className="my-1 h-px bg-white/10" />
                          )}
                          {responsiveLayout.overflowRightIds.map((id) => {
                            const action = rightActions[id];
                            return (
                              <button
                                key={id}
                                type="button"
                                className={`right-overflow-item ${action.active ? "is-active" : ""}`}
                                onClick={() => {
                                  setIsOverflowMenuOpen(false);
                                  action.onClick();
                                }}
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <span className="flex h-4.5 w-4.5 shrink-0 items-center justify-center text-white/85">
                                    {action.renderIcon(true)}
                                  </span>
                                  <span className="truncate">{action.label}</span>
                                </span>
                                {action.shortcut && (
                                  <span className="shrink-0 text-[10px] text-white/35">{action.shortcut}</span>
                                )}
                              </button>
                            );
                          })}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <div className="right-controls-pill">
                      {visibleBeforeSettings.map(renderInlineAction)}

                      {hasOverflowMenu && (
                        <div className="tooltip-container relative">
                          <button
                            type="button"
                            className={`overflow-toggle-btn ${isOverflowMenuOpen ? "active" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsSettingsOpen(false);
                              setIsOverflowMenuOpen((prev) => !prev);
                            }}
                            aria-expanded={isOverflowMenuOpen}
                          >
                            <ChevronLeft
                              className="h-5 w-5 text-white/85 transition-transform duration-200"
                              style={{ transform: isOverflowMenuOpen ? "rotate(-90deg)" : "rotate(0deg)" }}
                            />
                          </button>
                          <div className="tooltip">
                            <span>{isOverflowMenuOpen ? "Hide extra controls" : "More controls"}</span>
                          </div>
                        </div>
                      )}

                      <div className="tooltip-container relative">
                        <button
                          id="settings-btn"
                          ref={settingsBtnRef}
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsOverflowMenuOpen(false);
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
                            setIsOverflowMenuOpen(false);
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

                      {showVrInline && renderInlineAction("vr")}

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
                );
              })()}
            </div>
          </div>
        </div>
      </div>

      {/* ── Media Encoder Overlay ── */}
      <MediaEncoder isOpen={isEncoderOpen} onClose={() => setIsEncoderOpen(false)} />

      {/* ── Custom Input Context Menu ── */}
      <InputContextMenu
        menu={inputCtxMenu}
        menuRef={inputCtxMenuRef}
        onAction={execCtxAction}
      />

      {/* ── Preferences Panel ── */}
      <SettingsPanel isOpen={isPrefsOpen} onClose={() => setIsPrefsOpen(false)} initialCategory={prefsCategory} />

    </MotionConfig>
  );
}