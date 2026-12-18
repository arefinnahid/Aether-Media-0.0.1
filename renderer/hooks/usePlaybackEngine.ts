import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject, RefObject } from "react";
import type shaka from "shaka-player";
import { getElectronApi, resolveLocalFilePath } from "../electron-bridge";
import type { SubtitleTrack } from "../subtitle-utils";
import type { DrmDiagnosticsSnapshot, DrmSessionConfig } from "../playback/drm-config";
import { shouldAttemptProtectedRefresh, isHlsMuxStreamUrl, withHlsMuxStartTime, getHlsMuxStartOffset, shouldLoadNativeVideoSrc, type ActiveQualityMeta } from "../playback-helpers";
import { initializeShakaPlayer } from "../playback/shaka-player";

export interface UsePlaybackEngineParams {
  videoRef: RefObject<HTMLVideoElement | null>;
  shakaRef: MutableRefObject<shaka.Player | null>;
  activeEngineRef: MutableRefObject<"shaka" | "native" | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  videoSrc: string;
  isHlsSource: boolean;
  isDashSource: boolean;
  currentLocalFilePath: string;
  qualityOptions: any[];
  qualityOptionsRef: MutableRefObject<any[]>;
  baseHttpQualityOptionsRef: MutableRefObject<any[]>;
  shakaDestroyPromiseRef: MutableRefObject<Promise<void> | null>;
  suppressMediaErrorsUntilRef: MutableRefObject<number>;
  pendingRetrySeekTimeRef: MutableRefObject<number | null>;
  autoPlayPendingRef: MutableRefObject<boolean>;
  youtubeQualitySwitchPendingRef: MutableRefObject<boolean>;
  streamDrmKeysRef: MutableRefObject<Record<string, string> | null>;
  streamDrmConfigRef?: MutableRefObject<DrmSessionConfig | null>;
  isDrmRecoveringRef?: MutableRefObject<boolean>;
  loadedUrlInputRef: MutableRefObject<string>;
  driveExtractorFallbackTriedRef: MutableRefObject<boolean>;
  streamRetryUrlsRef: MutableRefObject<string[]>;
  streamRetryTotalRef: MutableRefObject<number>;
  streamRetryAttemptRef: MutableRefObject<number>;
  isRetryingStreamRef: MutableRefObject<boolean>;
  hasPlaybackStartedForSrcRef: MutableRefObject<boolean>;
  deadStreamTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  liveReloadAttemptsRef: MutableRefObject<number>;
  liveReloadPendingRef: MutableRefObject<boolean>;
  plPlayingEntryIdRef: MutableRefObject<string | null>;
  activePlaylistIdRef: MutableRefObject<string | null>;
  playlistsRef: MutableRefObject<any[]>;
  stableVideoTitleRef: MutableRefObject<string>;
  preserveQualityOptionsRef: MutableRefObject<boolean>;
  isYoutubeStreamRef: MutableRefObject<boolean>;
  currentQualityLabelRef: MutableRefObject<string>;
  selectedQualityValueRef: MutableRefObject<string | null>;
  hasNativeMultiLevelQualityRef: MutableRefObject<boolean>;
  preserveAudioTracksRef: MutableRefObject<boolean>;
  isRemoteRemuxRef: MutableRefObject<boolean>;
  activeQualityMetaRef?: MutableRefObject<ActiveQualityMeta | null>;
  qualityRefreshAttemptedRef?: MutableRefObject<Set<string>>;
  setIsOnlineLoading: (loading: boolean) => void;
  setOnlineLoadingText: (text: string) => void;
  setIsPlaying: (playing: boolean) => void;
  setVideoTitle: (title: string) => void;
  setDeadStreamNotify: (notify: { streamName: string; entryId: string; hasNext: boolean } | null) => void;
  setScrapeFailedNotify: (notify: { url: string; reason: string } | null) => void;
  setQualityOptions: (opts: any) => void;
  setQuality: (quality: string) => void;
  setVideoSrc: (src: string) => void;
  setAudioSrc: (src: string | null) => void;
  setIsYoutubeLive: (live: boolean) => void;
  setAvailableAudioTracks: (tracks: any) => void;
  setAudioTrack: (track: string) => void;
  setSelectedAudioTrackId: (id: string) => void;
  setAvailableTextTracks: (updater: (prev: SubtitleTrack[]) => SubtitleTrack[]) => void;
  isHlsLikeUrl: (url: string) => boolean;
  isDashLikeUrl: (url: string) => boolean;
  isDrivePlaybackLike: (url: string) => boolean;
  matchQualityOptionByUrl: (targetUrl: string, opts: Array<{ label: string; value: string }>) => { label: string; value: string } | null | undefined;
  cleanTrackName: (name: string | null | undefined, language?: string | null) => string;
  formatTrackLabel: (baseLabel: string, language?: string | null, disposition?: any, trackType?: "audio" | "subtitle") => string;
  buildRemuxUrl: (opts: { url: string; vindex?: number; aindex?: number; ss?: number; headers?: string }) => string;
  tryAutoPlay: () => void;
  unfreezeFrame: (instant?: boolean) => void;
  onDrmDiagnosticsUpdate?: (snapshot: DrmDiagnosticsSnapshot | null) => void;
  onDrmFatalError?: (userMessage: string) => void;
  onBeforeHlsMuxLoad?: (muxUrl: string, startSec: number, knownDurationSec?: number) => void;
  onVariantChanged?: () => void;
}

export function usePlaybackEngine(params: UsePlaybackEngineParams) {
  const {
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
    onDrmDiagnosticsUpdate,
    onDrmFatalError,
    onBeforeHlsMuxLoad,
    onVariantChanged,
  } = params;

  const drmRecoveryAttemptRef = useRef<number>(0);
  const liveReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearLiveReloadTimer = useCallback(() => {
    if (liveReloadTimerRef.current) {
      clearTimeout(liveReloadTimerRef.current);
      liveReloadTimerRef.current = null;
    }
    liveReloadPendingRef.current = false;
  }, [liveReloadPendingRef]);

  const clearDeadStreamTimer = useCallback(() => {
    if (deadStreamTimerRef.current) {
      clearTimeout(deadStreamTimerRef.current);
      deadStreamTimerRef.current = null;
    }
  }, [deadStreamTimerRef]);

  const triggerDeadStreamCheck = useCallback(
    (delayMs = 5000): boolean => {
      if (isDrmRecoveringRef?.current) {
        console.log("[PLAYLIST] Deferring dead-stream check while DRM recovery is active");
        return false;
      }

      const entryId = plPlayingEntryIdRef.current;
      const playlistId = activePlaylistIdRef.current;
      if (!entryId || !playlistId) return false;

      const vid = videoRef.current;
      // Ignore errors/stalls while user intentionally paused an already-started stream,
      // or when future media data is already buffered and actively playing.
      if (vid && vid.paused && hasPlaybackStartedForSrcRef.current) {
        console.log("[PLAYLIST] Ignoring dead-stream check while user paused");
        return false;
      }
      if (vid && !vid.paused && vid.readyState >= 3) {
        console.log("[PLAYLIST] Suppressing dead-stream — video has active buffered playback");
        setIsOnlineLoading(false);
        return false;
      }

      const commitDeadStream = () => {
        if (plPlayingEntryIdRef.current !== entryId) return;
        const v = videoRef.current;
        if (v && !v.paused && v.readyState >= 3) {
          console.log("[PLAYLIST] Stream recovered — cancelling dead-stream popup");
          setIsOnlineLoading(false);
          setOnlineLoadingText("");
          return;
        }
        if (v && v.paused && hasPlaybackStartedForSrcRef.current) {
          setIsOnlineLoading(false);
          setOnlineLoadingText("");
          return;
        }
        const pl = playlistsRef.current.find((p) => p.id === playlistId);
        const visible = pl ? pl.entries.filter((e: any) => !e.isHidden) : [];
        const idx = visible.findIndex((e: any) => e.id === entryId);
        const hasNext = idx >= 0 && idx < visible.length - 1;
        const entry = pl?.entries.find((e: any) => e.id === entryId);
        console.warn("[PLAYLIST] Confirming Dead Stream:", entry?.name || entryId);
        isRetryingStreamRef.current = false;
        setIsOnlineLoading(false);
        setOnlineLoadingText("");
        setIsPlaying(false);
        setVideoTitle("Dead stream");
        setDeadStreamNotify({
          streamName: entry?.name || stableVideoTitleRef.current || "Unknown Stream",
          entryId,
          hasNext,
        });
      };

      if (delayMs <= 0) {
        clearDeadStreamTimer();
        commitDeadStream();
        return true;
      }

      if (deadStreamTimerRef.current) {
        console.log("[PLAYLIST] Dead-stream grace timer already pending");
        return true;
      }

      console.warn(`[PLAYLIST] Playback issue — checking stream health (${delayMs}ms grace)`);
      isRetryingStreamRef.current = false;
      setIsOnlineLoading(true);
      setOnlineLoadingText("Checking stream...");

      deadStreamTimerRef.current = setTimeout(() => {
        deadStreamTimerRef.current = null;
        commitDeadStream();
      }, delayMs);
      return true;
    },
    [clearDeadStreamTimer]
  );

  const retryNextStream = useCallback(
    (kind: "retry" | "backup" = "retry") => {
      const video = videoRef.current;
      if (!video || streamRetryUrlsRef.current.length === 0) return false;

      const currentVideoUrl = video.currentSrc || videoSrc;
      if (currentVideoUrl && currentVideoUrl.includes("/proxy-hls-mux")) {
        failedMuxUrlsRef.current.add(currentVideoUrl);
      }
      while (streamRetryUrlsRef.current.length > 0) {
        const nextRetryUrl = streamRetryUrlsRef.current.shift();
        if (!nextRetryUrl || nextRetryUrl === currentVideoUrl) continue;

        streamRetryAttemptRef.current += 1;
        const total = Math.max(
          streamRetryTotalRef.current,
          streamRetryAttemptRef.current + streamRetryUrlsRef.current.length
        );
        streamRetryTotalRef.current = total;
        const attempt = streamRetryAttemptRef.current;
        const compactLabel = kind === "backup" ? "Trying backup..." : "Retrying...";

        console.log(`[STREAM-RETRY] Attempt ${attempt}/${total}: ${nextRetryUrl}`);
        const existingMuxOffset = getHlsMuxStartOffset(currentVideoUrl);
        const retryAt = existingMuxOffset + (Number.isFinite(video.currentTime) ? video.currentTime : 0);
        const nextIsMux = isHlsMuxStreamUrl(nextRetryUrl);
        const targetSrc = nextIsMux ? withHlsMuxStartTime(nextRetryUrl, retryAt) : nextRetryUrl;
        pendingRetrySeekTimeRef.current = nextIsMux ? 0 : retryAt;
        if (nextIsMux) {
          const knownDur = !isHlsMuxStreamUrl(currentVideoUrl) && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
          onBeforeHlsMuxLoad?.(targetSrc, getHlsMuxStartOffset(targetSrc), knownDur);
        }
        console.log("Saving seek time:", retryAt);
        if (
          !isHlsLikeUrl(nextRetryUrl) &&
          !isDashLikeUrl(nextRetryUrl) &&
          qualityOptionsRef.current.some((o: any) => o?.isNativeDashLevel)
        ) {
          const restoredHttp = baseHttpQualityOptionsRef.current;
          qualityOptionsRef.current = restoredHttp;
          setQualityOptions(restoredHttp);
        }
        const retryOpt = matchQualityOptionByUrl(nextRetryUrl, qualityOptionsRef.current);
        if (retryOpt) {
          selectedQualityValueRef.current = retryOpt.value;
          currentQualityLabelRef.current = retryOpt.label;
          setQuality(retryOpt.label);
        } else {
          selectedQualityValueRef.current = nextRetryUrl;
          currentQualityLabelRef.current = "Auto";
          setQuality("Auto");
        }
        isRetryingStreamRef.current = true;
        isRemoteRemuxRef.current = false;
        setIsOnlineLoading(true);
        setOnlineLoadingText(compactLabel);
        setVideoTitle(compactLabel);
        setVideoSrc(targetSrc);
        setAudioSrc(null);
        autoPlayPendingRef.current = true;
        if (!isHlsLikeUrl(nextRetryUrl) && !isDashLikeUrl(nextRetryUrl)) {
          // If targetSrc changes the state value, the videoSrc effect loads it. Loading here
          // too would abort the first request and kill the /proxy-hls-mux ffmpeg pipe.
          if (targetSrc === videoSrc) {
            (async () => {
              try {
                if (shakaDestroyPromiseRef.current) await shakaDestroyPromiseRef.current;
              } catch { }
              if (videoRef.current) {
                videoRef.current.src = targetSrc;
                videoRef.current.load();
                tryAutoPlay();
              }
            })();
          } else {
            tryAutoPlay();
          }
          return true;
        }
        tryAutoPlay();
        return true;
      }

      return false;
    },
    [tryAutoPlay, videoSrc]
  );

  const handleVideoError = useCallback(
    (e?: any) => {
      const isFromNativeVideo = e && e.type === "error";
      if (
        isFromNativeVideo &&
        (shakaRef.current ||
          shakaDestroyPromiseRef.current ||
          isDrmRecoveringRef?.current ||
          Date.now() < suppressMediaErrorsUntilRef.current ||
          isHlsLikeUrl(videoSrc) ||
          isDashLikeUrl(videoSrc))
      ) {
        console.warn("[PLAYER] Ignoring native video error event during Shaka/DRM/MSE lifecycle.");
        return;
      }

      const isUsingShaka = Boolean(shakaRef.current || activeEngineRef.current === "shaka" || isHlsSource || isDashSource);
      const rawElementSrc = videoRef.current?.currentSrc || videoSrc;
      const resolvedVideoUrl =
        isUsingShaka && videoSrc && /^blob:/i.test(String(rawElementSrc || ""))
          ? videoSrc
          : rawElementSrc || videoSrc;

      if (videoRef.current) {
        const curSrc = isUsingShaka ? videoSrc : (videoRef.current.currentSrc || videoSrc);
        pendingRetrySeekTimeRef.current =
          getHlsMuxStartOffset(curSrc) + (Number.isFinite(videoRef.current.currentTime) ? videoRef.current.currentTime : 0);
        console.log("Saving seek time:", pendingRetrySeekTimeRef.current);
      }

      const error = videoRef.current?.error;
      const currentVideoUrl = resolvedVideoUrl;
      const driveInputLike = isDrivePlaybackLike(loadedUrlInputRef.current);

      if (retryNextStream("retry")) {
        return;
      }

      if (
        !driveInputLike &&
        activeQualityMetaRef?.current &&
        qualityRefreshAttemptedRef?.current &&
        shouldAttemptProtectedRefresh({
          failedUrl: currentVideoUrl,
          meta: activeQualityMetaRef.current,
          attemptedUrls: qualityRefreshAttemptedRef.current,
        })
      ) {
        const electron = getElectronApi();
        if (electron) {
          qualityRefreshAttemptedRef.current.add(currentVideoUrl);
          const meta = activeQualityMetaRef.current;
          if (videoRef.current) {
            const curSrc = videoRef.current.currentSrc || videoSrc;
            pendingRetrySeekTimeRef.current =
              getHlsMuxStartOffset(curSrc) + (Number.isFinite(videoRef.current.currentTime) ? videoRef.current.currentTime : 0);
          }
          isRetryingStreamRef.current = true;
          setIsOnlineLoading(true);
          setOnlineLoadingText("Refreshing stream link...");
          electron.ipcRenderer.send("refresh-stream-quality", {
            sourcePageUrl: meta.sourcePageUrl,
            targetLabel: meta.label,
            targetHeight: meta.height,
            failedUrl: currentVideoUrl,
            currentTime: pendingRetrySeekTimeRef.current || 0,
          });
          return;
        }
      }

      if (driveInputLike && !driveExtractorFallbackTriedRef.current) {
        const electron = getElectronApi();
        if (electron) {
          if (videoRef.current) {
            pendingRetrySeekTimeRef.current = videoRef.current.currentTime;
          }
          driveExtractorFallbackTriedRef.current = true;
          isRetryingStreamRef.current = true;
          setIsOnlineLoading(true);
          setOnlineLoadingText("Trying backup...");
          setVideoTitle("Trying backup...");
          electron.ipcRenderer.send("fetch-online-video", loadedUrlInputRef.current);
          return;
        }
      }

      if (error && error.code === 4) {
        const electron = getElectronApi();
        const currentFile = fileInputRef.current?.files?.[0] || null;
        const filePath = currentLocalFilePath || resolveLocalFilePath(currentFile);
        if (electron && filePath) {
          if (/\.m3u$/i.test(filePath)) {
            console.warn("[PLAYER] Skipping transcode request: file is an .m3u playlist, not a media stream:", filePath);
          } else {
            console.log("[PLAYER] Native playback failed (error 4). Requesting transcoding for:", filePath);
            setOnlineLoadingText("Transcoding unsupported format...");
            setIsOnlineLoading(true);
            electron.ipcRenderer.send("request-media-transcode", filePath);
          }
        }
      }

      if (shakaRef.current && (isHlsSource || isDashSource) && shakaRef.current.isLive?.()) {
        const video = videoRef.current;
        if (video && !video.paused && video.readyState >= 3) {
          console.log("[LIVE-RELOAD] Non-fatal error while live stream is playing — ignoring, resetting counter");
          liveReloadAttemptsRef.current = 0;
          return;
        }

        if (liveReloadPendingRef.current) {
          console.warn("[LIVE-RELOAD] Reload already pending, ignoring concurrent error event");
          return;
        }

        const attempts = liveReloadAttemptsRef.current ?? 0;
        const urlToReload = videoSrc || currentVideoUrl;
        if (attempts < 3 && urlToReload && !/^blob:/i.test(urlToReload)) {
          liveReloadAttemptsRef.current = attempts + 1;
          liveReloadPendingRef.current = true;
          console.warn(`[LIVE-RELOAD] Live stream error — reloading fresh manifest (attempt ${attempts + 1}/3)`);
          isRetryingStreamRef.current = true;
          setIsOnlineLoading(true);
          setOnlineLoadingText("Reconnecting...");
          setVideoTitle("Reconnecting...");
          clearLiveReloadTimer();
          liveReloadPendingRef.current = true;
          liveReloadTimerRef.current = setTimeout(() => {
            liveReloadTimerRef.current = null;
            liveReloadPendingRef.current = false;
            const activeShaka = shakaRef.current;
            if (!activeShaka || videoSrc !== urlToReload) {
              isRetryingStreamRef.current = false;
              return;
            }
            activeShaka
              .load(urlToReload)
              .then(() => {
                if (shakaRef.current !== activeShaka) return;
                isRetryingStreamRef.current = false;
                liveReloadAttemptsRef.current = 0;
                setIsOnlineLoading(false);
                setOnlineLoadingText("");
                if (stableVideoTitleRef.current) {
                  setVideoTitle(stableVideoTitleRef.current);
                }
                if (videoRef.current && (videoRef.current.paused || autoPlayPendingRef.current)) {
                  videoRef.current.play().catch(() => { });
                }
              })
              .catch((err: any) => {
                console.error("[LIVE-RELOAD] Reload failed:", err);
                isRetryingStreamRef.current = false;
                if (shakaRef.current === activeShaka) {
                  handleVideoErrorRef.current?.();
                }
              });
          }, Math.min(2000 * (attempts + 1), 6000));
          return;
        }
        console.warn("[LIVE-RELOAD] Exhausted live-reload attempts — falling through to dead-stream check");
        if (triggerDeadStreamCheck(0)) {
          return;
        }
      }

      const isFatalUnplayable =
        !hasPlaybackStartedForSrcRef.current &&
        (videoRef.current?.error?.code === 4 ||
          videoRef.current?.networkState === HTMLMediaElement.NETWORK_NO_SOURCE);
      if (triggerDeadStreamCheck(isFatalUnplayable ? 2500 : 5000)) {
        return;
      }

      const wasRetrying = isRetryingStreamRef.current;
      isRetryingStreamRef.current = false;
      unfreezeFrame(true);
      setIsOnlineLoading(false);
      setOnlineLoadingText("");
      if (wasRetrying || ((error || isUsingShaka) && /^https?:\/\//i.test(String(currentVideoUrl || "")))) {
        setIsPlaying(false);
        setVideoTitle("Stream unavailable");
        if (!plPlayingEntryIdRef.current && (loadedUrlInputRef.current || activeQualityMetaRef?.current?.sourcePageUrl)) {
          setScrapeFailedNotify({
            url: activeQualityMetaRef?.current?.sourcePageUrl || loadedUrlInputRef.current || currentVideoUrl,
            reason: wasRetrying
              ? "Stream link blocked or expired (HTTP 403/404)."
              : "No valid or playable media stream could be loaded.",
          });
        }
      }
    },
    [retryNextStream, triggerDeadStreamCheck, clearLiveReloadTimer, tryAutoPlay, unfreezeFrame, videoSrc, isHlsSource, isDashSource, currentLocalFilePath]
  );

  const failedMuxUrlsRef = useRef<Set<string>>(new Set());
  const handleVideoErrorRef = useRef(handleVideoError);
  useEffect(() => {
    handleVideoErrorRef.current = handleVideoError;
  }, [handleVideoError]);

  const stableHandleVideoError = useCallback((e?: any) => {
    return handleVideoErrorRef.current(e);
  }, []);

  const destroyActivePlayer = useCallback(() => {
    const activeShaka = shakaRef.current;
    shakaRef.current = null;
    activeEngineRef.current = null;
    if (activeShaka) {
      suppressMediaErrorsUntilRef.current = Date.now() + 1000;
      const destroyPromise = activeShaka
        .destroy()
        .catch(() => { })
        .finally(() => {
          if (shakaDestroyPromiseRef.current === destroyPromise) {
            shakaDestroyPromiseRef.current = null;
          }
        });
      shakaDestroyPromiseRef.current = destroyPromise;
    }
  }, []);

  useEffect(() => {
    qualityOptionsRef.current = qualityOptions;
  }, [qualityOptions, qualityOptionsRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let cancelled = false;
    destroyActivePlayer();

    liveReloadAttemptsRef.current = 0;
    clearLiveReloadTimer();
    hasPlaybackStartedForSrcRef.current = false;
    drmRecoveryAttemptRef.current = 0;
    if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
    if (!videoSrc || !videoSrc.includes("/proxy-remux?")) {
      isRemoteRemuxRef.current = false;
    }
    clearDeadStreamTimer();

    if (!videoSrc) {
      failedMuxUrlsRef.current.clear();
      onDrmDiagnosticsUpdate?.(null);
      suppressMediaErrorsUntilRef.current = Date.now() + 800;
      (async () => {
        if (shakaDestroyPromiseRef.current) {
          try { await shakaDestroyPromiseRef.current; } catch { }
        }
        if (cancelled || !videoRef.current) return;
        videoRef.current.removeAttribute("src");
        videoRef.current.load();
      })();
      return () => {
        cancelled = true;
      };
    }

    if (isDashSource || isHlsSource) {
      void initializeShakaPlayer({
        format: isDashSource ? "DASH" : "HLS",
        targetUrl: videoSrc,
        video,
        isCancelled: () => cancelled,
        shakaRef,
        activeEngineRef,
        shakaDestroyPromiseRef,
        pendingRetrySeekTimeRef,
        autoPlayPendingRef,
        isRetryingStreamRef,
        streamRetryAttemptRef,
        youtubeQualitySwitchPendingRef,
        streamDrmKeysRef,
        streamDrmConfigRef,
        isDrmRecoveringRef,
        drmRecoveryAttemptRef,
        loadedUrlInputRef,
        preserveQualityOptionsRef,
        isYoutubeStreamRef,
        currentQualityLabelRef,
        selectedQualityValueRef,
        hasNativeMultiLevelQualityRef,
        preserveAudioTracksRef,
        stableVideoTitleRef,
        isRemoteRemuxRef,
        setVideoTitle,
        setIsOnlineLoading,
        setOnlineLoadingText,
        setIsYoutubeLive,
        setQualityOptions,
        setQuality,
        setAvailableAudioTracks,
        setAudioTrack,
        setSelectedAudioTrackId,
        setAvailableTextTracks,
        cleanTrackName,
        formatTrackLabel,
        buildRemuxUrl,
        tryAutoPlay,
        unfreezeFrame,
        onFatalError: stableHandleVideoError,
        onMissingAudioFallback: ({ targetUrl }) => {
          const allOpts = [...baseHttpQualityOptionsRef.current, ...qualityOptionsRef.current];
          const matchedOpt = allOpts.find((o: any) => o?.value === targetUrl && o?.muxFallbackUrl);
          const candidateOpt =
            matchedOpt ||
            allOpts.find((o: any) => typeof o?.value === "string" && o.value.includes("/proxy-hls-mux?") && o.value !== targetUrl);
          const muxUrl = String(matchedOpt?.muxFallbackUrl || candidateOpt?.value || "").trim();
          if (!muxUrl || !muxUrl.includes("/proxy-hls-mux") || muxUrl === targetUrl || failedMuxUrlsRef.current.has(muxUrl)) {
            return false;
          }
          const muxLabelOpt = allOpts.find((o: any) => o?.value === muxUrl) || candidateOpt;
          if (baseHttpQualityOptionsRef.current.length > 0) {
            qualityOptionsRef.current = baseHttpQualityOptionsRef.current;
            setQualityOptions(baseHttpQualityOptionsRef.current);
          }
          if (muxLabelOpt?.label) {
            setQuality(muxLabelOpt.label);
            currentQualityLabelRef.current = muxLabelOpt.label;
          }
          const resumeAt = Number.isFinite(video.currentTime) && video.currentTime > 0 ? video.currentTime : 0;
          const targetMuxUrl = withHlsMuxStartTime(muxUrl, resumeAt);
          const knownDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
          onBeforeHlsMuxLoad?.(targetMuxUrl, getHlsMuxStartOffset(targetMuxUrl), knownDur);
          selectedQualityValueRef.current = muxUrl;
          pendingRetrySeekTimeRef.current = 0;
          setAudioSrc(null);
          autoPlayPendingRef.current = true;
          setVideoSrc(targetMuxUrl);
          return true;
        },
        onVariantChanged,
        onDrmDiagnosticsUpdate,
        onDrmFatalError,
      });

      return () => {
        cancelled = true;
        clearLiveReloadTimer();
        destroyActivePlayer();
      };
    }

    // Native progressive stream: wait for any previous Shaka MSE/EME teardown before setting src
    onDrmDiagnosticsUpdate?.(null);
    (async () => {
      const waitedForShaka = Boolean(shakaDestroyPromiseRef.current);
      if (shakaDestroyPromiseRef.current) {
        try {
          await shakaDestroyPromiseRef.current;
        } catch { }
      }
      if (cancelled || !videoRef.current) return;
      const el = videoRef.current;
      if (
        shouldLoadNativeVideoSrc({
          currentSrcAttr: el.getAttribute("src"),
          nextSrc: videoSrc,
          networkState: el.networkState,
          waitedForShaka,
        })
      ) {
        el.src = videoSrc;
        el.load();
      }
      if (autoPlayPendingRef.current) {
        tryAutoPlay();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [videoSrc, isHlsSource, isDashSource, tryAutoPlay, stableHandleVideoError, destroyActivePlayer]);

  return {
    clearDeadStreamTimer,
    triggerDeadStreamCheck,
    retryNextStream,
    handleVideoError,
    stableHandleVideoError,
    destroyActivePlayer,
  };
}
