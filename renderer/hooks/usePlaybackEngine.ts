import { useCallback, useEffect, useRef } from "react";
import type { MutableRefObject, RefObject } from "react";
import type shaka from "shaka-player";
import { getElectronApi, resolveLocalFilePath } from "../electron-bridge";
import type { SubtitleTrack } from "../subtitle-utils";
import type { DrmDiagnosticsSnapshot, DrmSessionConfig } from "../playback/drm-config";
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
  } = params;

  const drmRecoveryAttemptRef = useRef<number>(0);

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
        pendingRetrySeekTimeRef.current = video.currentTime;
        console.log("Saving seek time:", pendingRetrySeekTimeRef.current);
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
        setIsOnlineLoading(true);
        setOnlineLoadingText(compactLabel);
        setVideoTitle(compactLabel);
        setVideoSrc(nextRetryUrl);
        setAudioSrc(null);
        autoPlayPendingRef.current = true;
        if (!isHlsLikeUrl(nextRetryUrl) && !isDashLikeUrl(nextRetryUrl)) {
          (async () => {
            try {
              if (shakaDestroyPromiseRef.current) await shakaDestroyPromiseRef.current;
            } catch { }
            if (videoRef.current) {
              videoRef.current.src = nextRetryUrl;
              videoRef.current.load();
              tryAutoPlay();
            }
          })();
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

      if (videoRef.current) {
        pendingRetrySeekTimeRef.current = videoRef.current.currentTime;
        console.log("Saving seek time:", pendingRetrySeekTimeRef.current);
      }

      const error = videoRef.current?.error;
      const currentVideoUrl = videoRef.current?.currentSrc || videoSrc;
      const driveInputLike = isDrivePlaybackLike(loadedUrlInputRef.current);

      if (retryNextStream("retry")) {
        return;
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
        if (attempts < 3) {
          liveReloadAttemptsRef.current = attempts + 1;
          liveReloadPendingRef.current = true;
          console.warn(`[LIVE-RELOAD] Live stream error — reloading fresh manifest (attempt ${attempts + 1}/3)`);
          isRetryingStreamRef.current = true;
          setIsOnlineLoading(true);
          setOnlineLoadingText("Reconnecting...");
          setVideoTitle("Reconnecting...");
          const urlToReload = currentVideoUrl || videoSrc;
          setTimeout(() => {
            liveReloadPendingRef.current = false;
            if (shakaRef.current && urlToReload) {
              shakaRef.current.load(urlToReload).catch((err: any) => {
                console.error("[LIVE-RELOAD] Reload failed:", err);
              });
            }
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
      setIsOnlineLoading(false);
      setOnlineLoadingText("");
      if (wasRetrying) {
        setIsPlaying(false);
        setVideoTitle("Stream unavailable");
        if (!hasPlaybackStartedForSrcRef.current && !plPlayingEntryIdRef.current && loadedUrlInputRef.current) {
          setScrapeFailedNotify({
            url: loadedUrlInputRef.current,
            reason: "No valid or playable media stream could be loaded.",
          });
        }
      }
    },
    [retryNextStream, triggerDeadStreamCheck, tryAutoPlay, videoSrc, isHlsSource, isDashSource, currentLocalFilePath]
  );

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
    hasPlaybackStartedForSrcRef.current = false;
    drmRecoveryAttemptRef.current = 0;
    if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
    clearDeadStreamTimer();

    if (!videoSrc) {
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
        onDrmDiagnosticsUpdate,
        onDrmFatalError,
      });

      return () => {
        cancelled = true;
        destroyActivePlayer();
      };
    }

    // Native progressive stream: wait for any previous Shaka MSE/EME teardown before setting src
    onDrmDiagnosticsUpdate?.(null);
    (async () => {
      if (shakaDestroyPromiseRef.current) {
        try {
          await shakaDestroyPromiseRef.current;
        } catch { }
      }
      if (cancelled || !videoRef.current) return;
      videoRef.current.src = videoSrc;
      videoRef.current.load();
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
