import type { MutableRefObject } from "react";
import shaka from "shaka-player";
import { getElectronApi } from "../electron-bridge";
import type { SubtitleTrack } from "../subtitle-utils";
import {
  buildShakaConfig,
  detectSegmentContentType,
  buildShakaQualityLevels,
  discoverShakaAudioTracks,
  discoverShakaTextTracks,
  type ShakaStreamFormat,
} from "./shaka-helpers";

export interface InitializeShakaPlayerParams {
  format: ShakaStreamFormat;
  targetUrl: string;
  video: HTMLVideoElement;
  isCancelled: () => boolean;
  shakaRef: MutableRefObject<shaka.Player | null>;
  activeEngineRef: MutableRefObject<"shaka" | "native" | null>;
  shakaDestroyPromiseRef: MutableRefObject<Promise<void> | null>;
  pendingRetrySeekTimeRef: MutableRefObject<number | null>;
  autoPlayPendingRef: MutableRefObject<boolean>;
  isRetryingStreamRef: MutableRefObject<boolean>;
  streamRetryAttemptRef: MutableRefObject<number>;
  youtubeQualitySwitchPendingRef: MutableRefObject<boolean>;
  streamDrmKeysRef: MutableRefObject<Record<string, string> | null>;
  loadedUrlInputRef: MutableRefObject<string>;
  preserveQualityOptionsRef: MutableRefObject<boolean>;
  isYoutubeStreamRef: MutableRefObject<boolean>;
  currentQualityLabelRef: MutableRefObject<string>;
  selectedQualityValueRef: MutableRefObject<string | null>;
  hasNativeMultiLevelQualityRef: MutableRefObject<boolean>;
  preserveAudioTracksRef: MutableRefObject<boolean>;
  stableVideoTitleRef: MutableRefObject<string>;
  isRemoteRemuxRef: MutableRefObject<boolean>;
  setVideoTitle: (title: string) => void;
  setIsOnlineLoading: (loading: boolean) => void;
  setOnlineLoadingText: (text: string) => void;
  setIsYoutubeLive: (live: boolean) => void;
  setQualityOptions: (opts: any) => void;
  setQuality: (quality: string) => void;
  setAvailableAudioTracks: (tracks: any) => void;
  setAudioTrack: (track: string) => void;
  setSelectedAudioTrackId: (id: string) => void;
  setAvailableTextTracks: (updater: (prev: SubtitleTrack[]) => SubtitleTrack[]) => void;
  cleanTrackName: (name: string | null | undefined, language?: string | null) => string;
  formatTrackLabel: (baseLabel: string, language?: string | null, disposition?: any, trackType?: "audio" | "subtitle") => string;
  buildRemuxUrl: (opts: { url: string; vindex?: number; aindex?: number; ss?: number; headers?: string }) => string;
  tryAutoPlay: () => void;
  unfreezeFrame: (instant?: boolean) => void;
  onFatalError: () => void;
}

/**
 * Registers Shaka request Referer/Origin headers and segment TS/fMP4 content-type sniffing.
 */
export function registerShakaNetworkingFilters(
  shakaPlayer: shaka.Player,
  getReferer: () => string
): void {
  const networkingEngine = shakaPlayer.getNetworkingEngine();
  if (!networkingEngine) return;

  networkingEngine.registerRequestFilter((_type: any, request: any) => {
    const firstUri = String(request?.uris?.[0] || "");
    const isElectronLocalProxy = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/proxy(?:\/|\?|$)/i.test(firstUri);
    if (!isElectronLocalProxy) return;

    const referer = getReferer() || "";
    if (referer && /^https?:\/\//i.test(referer)) {
      try {
        request.headers["Referer"] = new URL(referer).origin + "/";
        request.headers["Origin"] = new URL(referer).origin;
      } catch { }
    }
  });

  networkingEngine.registerResponseFilter((type: any, response: any) => {
    if (type === shaka.net.NetworkingEngine.RequestType.SEGMENT) {
      if (response.data && response.data.byteLength >= 8) {
        const detectedType = detectSegmentContentType(
          response.data,
          response.headers?.["content-type"] || ""
        );
        if (detectedType) {
          response.headers["content-type"] = detectedType;
        }
      }

      const size = response.data?.byteLength ?? 0;
      const time = response.timeMs ?? 0;
      if (time > 0 && size > 0) {
        const bps = (size * 8) / (time / 1000);
        console.log(`[SHAKA-NET] Segment: ${(size / 1024).toFixed(1)} KB in ${time} ms (${(bps / 1_000_000).toFixed(2)} Mbps)`);
      }
    }
  });
}

function fallbackHlsCodecToLiveRemux(
  shakaPlayer: shaka.Player,
  targetUrl: string,
  params: InitializeShakaPlayerParams,
  reasonLabel: string
): void {
  const electron = getElectronApi();
  if (!electron) {
    console.warn(`[SHAKA] ${reasonLabel} in browser mode — checking native HLS playback support`);
    try {
      shakaPlayer.destroy().catch(() => { });
    } catch { }
    params.shakaRef.current = null;
    if (params.video.canPlayType("application/vnd.apple.mpegurl")) {
      params.activeEngineRef.current = "native";
      params.video.src = targetUrl;
      params.setIsOnlineLoading(false);
      params.tryAutoPlay();
      return;
    }
    params.onFatalError();
    return;
  }

  console.warn(`[SHAKA] ${reasonLabel} — invalidating route cache & falling back to live remux via /proxy-remux`);
  try {
    electron.ipcRenderer?.invoke("invalidate-stream-route", targetUrl);
  } catch (e) {
    console.warn("[SHAKA] Failed to invalidate stream route cache:", e);
  }
  try {
    shakaPlayer.destroy().catch(() => { });
  } catch { }
  params.shakaRef.current = null;
  params.activeEngineRef.current = "native";
  params.isRemoteRemuxRef.current = true;
  params.video.src = params.buildRemuxUrl({
    url: targetUrl,
    vindex: 0,
    aindex: 0,
    ss: 0,
  });
  params.setIsOnlineLoading(false);
  params.tryAutoPlay();
}

/**
 * Initializes and attaches Shaka Player for either DASH or HLS streams using shared configuration,
 * segment sniffing, track discovery, error suppression, and live-remux fallback logic.
 */
export async function initializeShakaPlayer(params: InitializeShakaPlayerParams): Promise<void> {
  const {
    format,
    targetUrl,
    video,
    isCancelled,
    shakaRef,
    activeEngineRef,
    shakaDestroyPromiseRef,
    pendingRetrySeekTimeRef,
    autoPlayPendingRef,
    isRetryingStreamRef,
    streamRetryAttemptRef,
    youtubeQualitySwitchPendingRef,
    streamDrmKeysRef,
    loadedUrlInputRef,
    preserveQualityOptionsRef,
    isYoutubeStreamRef,
    currentQualityLabelRef,
    selectedQualityValueRef,
    hasNativeMultiLevelQualityRef,
    preserveAudioTracksRef,
    stableVideoTitleRef,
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
    unfreezeFrame,
    onFatalError,
  } = params;

  const isHls = format === "HLS";

  if (isHls) {
    if (shakaDestroyPromiseRef.current) {
      await shakaDestroyPromiseRef.current;
    }
    if (isCancelled()) return;
  }

  activeEngineRef.current = "shaka";
  shaka.polyfill.installAll();

  if (!shaka.Player.isBrowserSupported()) {
    setVideoTitle(`${format} is not supported (Shaka Player)`);
    if (isHls) onFatalError();
    return;
  }

  if (isHls && shakaRef.current) {
    try {
      await shakaRef.current.destroy();
    } catch { }
    shakaRef.current = null;
  }
  if (isCancelled()) return;

  const shakaPlayer = new shaka.Player();

  const rawBufferTarget = Number(localStorage.getItem("pref_bufferTarget"));
  const prefBandwidthCapMbps = Number(localStorage.getItem("pref_bandwidthCap")) || 0;
  const shakaConfig = buildShakaConfig({
    bufferTarget: rawBufferTarget,
    bandwidthCapMbps: prefBandwidthCapMbps,
    drmKeys: streamDrmKeysRef.current,
  });

  if (shakaConfig.drm) {
    console.log("[SHAKA-DRM] Configured ClearKey with keys:", Object.keys(shakaConfig.drm.clearKeys));
  }

  shakaPlayer.configure(shakaConfig);
  registerShakaNetworkingFilters(shakaPlayer, () => loadedUrlInputRef.current || "");

  shakaPlayer.addEventListener("error", (event: any) => {
    const detail = event.detail;
    console.warn(isHls ? "[SHAKA] HLS Error:" : "[SHAKA] Error:", detail);

    if (detail?.code === 3014) {
      console.log(isHls ? "[SHAKA] Suppressed HLS CEA parsing error 3014 (non-fatal)" : "[SHAKA] Suppressed CEA parsing error 3014 (non-fatal)");
      return;
    }

    if (detail?.severity === shaka.util.Error.Severity.CRITICAL) {
      if (isHls && (detail?.code === 4032 || detail?.category === 4)) {
        fallbackHlsCodecToLiveRemux(
          shakaPlayer,
          targetUrl,
          params,
          "Critical content unsupported error (4032) mid-stream"
        );
        return;
      }

      if (!video.paused && video.readyState >= 3) {
        console.log(
          isHls
            ? "[SHAKA] Suppressing critical HLS error — video is actively playing (readyState:"
            : "[SHAKA] Suppressing critical error — video is actively playing (readyState:",
          video.readyState,
          ")"
        );
        return;
      }
      console.error(isHls ? "[SHAKA] Critical HLS error, triggering fallback." : "[SHAKA] Critical error, triggering fallback.");
      onFatalError();
    }
  });

  shakaPlayer.addEventListener("buffering", (event: any) => {
    if (event.buffering) {
      if (!isRetryingStreamRef.current) setOnlineLoadingText("");
      setIsOnlineLoading(true);
    } else if (!youtubeQualitySwitchPendingRef.current && !isRetryingStreamRef.current) {
      setIsOnlineLoading(false);
    }
  });

  shakaPlayer.addEventListener("stalldetected", () => {
    console.warn(isHls ? "[SHAKA-STALL] HLS stall detected — Shaka will auto-skip" : "[SHAKA-STALL] Stall detected — Shaka will auto-skip");
    setIsOnlineLoading(true);
    if (!isRetryingStreamRef.current) setOnlineLoadingText("");
  });

  shakaPlayer.addEventListener("gapjumped", () => {
    console.log(isHls ? "[SHAKA-GAP] HLS gap jumped successfully" : "[SHAKA-GAP] Gap jumped successfully");
  });

  try {
    if (!isHls && shakaDestroyPromiseRef.current) {
      await shakaDestroyPromiseRef.current;
      if (isCancelled()) {
        shakaPlayer.destroy().catch(() => { });
        return;
      }
    }

    await shakaPlayer.attach(video);
    if (isCancelled()) {
      shakaPlayer.destroy().catch(() => { });
      return;
    }

    let startTime: number | null | undefined = isHls ? undefined : null;
    if (pendingRetrySeekTimeRef.current !== null) {
      if (!isHls) {
        startTime = pendingRetrySeekTimeRef.current;
        pendingRetrySeekTimeRef.current = null;
        console.log("[SHAKA] Restoring seek time to:", startTime);
      } else if (Number.isFinite(pendingRetrySeekTimeRef.current) && pendingRetrySeekTimeRef.current > 0) {
        startTime = pendingRetrySeekTimeRef.current;
        pendingRetrySeekTimeRef.current = null;
        console.log("[SHAKA-HLS] Loading from preserved seek time:", startTime);
      } else {
        pendingRetrySeekTimeRef.current = null;
      }
    }

    await shakaPlayer.load(targetUrl, startTime ?? undefined);
    if (isCancelled()) {
      shakaPlayer.destroy().catch(() => { });
      return;
    }

    (shakaPlayer as any).setTextTrackVisibility?.(false);
    shakaRef.current = shakaPlayer;

    if (!isHls && autoPlayPendingRef.current) {
      autoPlayPendingRef.current = false;
      try {
        const playPromise = video.play();
        if (playPromise !== undefined) playPromise.catch(() => { });
      } catch { }
    }

    if (shakaPlayer.isLive()) {
      setIsYoutubeLive(true);
    }
    if (isHls) {
      shakaPlayer.addEventListener("streaming", () => {
        if (shakaPlayer.isLive()) setIsYoutubeLive(true);
      });
    }

    const updateShakaQualities = () => {
      try {
        const tracks = shakaPlayer.getVariantTracks();
        if (!tracks || tracks.length === 0) return;

        const nativeLevelOptions = buildShakaQualityLevels(tracks, format);

        if (
          !preserveQualityOptionsRef.current ||
          (!isYoutubeStreamRef.current && nativeLevelOptions.length > 1 && currentQualityLabelRef.current === "Auto")
        ) {
          if (nativeLevelOptions.length > 1) {
            setQualityOptions([
              { label: "Auto", value: "-1", isNativeDashLevel: true, levelIndex: -1, format },
              ...nativeLevelOptions,
            ] as any);
            hasNativeMultiLevelQualityRef.current = true;
            const currentExists = nativeLevelOptions.some(
              (opt) => opt.value === selectedQualityValueRef.current
            );
            if (
              !currentExists ||
              selectedQualityValueRef.current === null ||
              selectedQualityValueRef.current === "-1" ||
              selectedQualityValueRef.current === "Default"
            ) {
              setQuality("Auto");
              selectedQualityValueRef.current = "-1";
            }
          } else if (nativeLevelOptions.length === 1) {
            const singleLabel = nativeLevelOptions[0].label;
            const singleValue = nativeLevelOptions[0].value;
            setQuality(singleLabel);
            selectedQualityValueRef.current = singleValue;
            hasNativeMultiLevelQualityRef.current = true;
            setQualityOptions([
              {
                label: singleLabel,
                value: singleValue,
                isNativeDashLevel: true,
                levelIndex: nativeLevelOptions[0].levelIndex,
                format,
              } as any,
            ]);
          }
        }
      } catch (e) {
        console.warn(isHls ? "[SHAKA] Failed to extract HLS qualities:" : "[SHAKA] Failed to extract qualities:", e);
      }
    };

    updateShakaQualities();

    try {
      const discoveredAudio = discoverShakaAudioTracks(
        shakaPlayer.getVariantTracks(),
        isHls ? "hls-audio" : "dash-audio",
        cleanTrackName
      );
      if (!preserveAudioTracksRef.current && discoveredAudio.length > 0) {
        setAvailableAudioTracks(discoveredAudio);
        setAudioTrack(discoveredAudio[0].title);
        setSelectedAudioTrackId(discoveredAudio[0].id);
        console.log(
          "[SHAKA-AUDIO] Discovered",
          discoveredAudio.length,
          isHls ? "HLS audio tracks:" : "audio tracks:",
          discoveredAudio.map((t) => t.label)
        );
      }
    } catch (e) {
      console.warn(
        isHls ? "[SHAKA-AUDIO] Failed to discover HLS audio tracks:" : "[SHAKA-AUDIO] Failed to discover audio tracks:",
        e
      );
    }

    try {
      const textTracks = shakaPlayer.getTextTracks();
      console.log(isHls ? "[SHAKA-TEXT] HLS text tracks:" : "[SHAKA-TEXT] Text tracks:", textTracks.length, textTracks);
      if (textTracks.length > 0) {
        const tTracks = discoverShakaTextTracks(textTracks, (lbl, lang) => formatTrackLabel(lbl, lang));
        setAvailableTextTracks((prev) => {
          const next = [...prev];
          tTracks.forEach((t) => {
            if (!next.some((e) => e.id === t.id)) next.push(t);
          });
          return next;
        });
      }
    } catch (e) {
      console.warn(
        isHls ? "[SHAKA-TEXT] Failed to discover HLS text tracks:" : "[SHAKA-TEXT] Failed to discover text tracks:",
        e
      );
    }

    shakaPlayer.addEventListener("trackschanged", () => {
      updateShakaQualities();
    });

    isRetryingStreamRef.current = false;
    streamRetryAttemptRef.current = 0;
    setIsOnlineLoading(false);
    setOnlineLoadingText("");
    if (stableVideoTitleRef.current) {
      setVideoTitle(stableVideoTitleRef.current);
    }

    if (isHls) {
      if (autoPlayPendingRef.current) {
        autoPlayPendingRef.current = false;
        try {
          await video.play();
        } catch { }
      }
      unfreezeFrame();
    } else if (autoPlayPendingRef.current) {
      try {
        await video.play();
      } catch {
        /* user gesture may be needed */
      }
    }
  } catch (err: any) {
    if (isCancelled()) return;
    console.error(isHls ? "[SHAKA] Failed to load HLS stream:" : "[SHAKA] Failed to load stream:", err);
    if (err?.code) {
      console.error("[SHAKA] Error code:", err.code, "category:", err.category);
    }

    if (isHls && (err?.code === 4032 || err?.category === 4)) {
      fallbackHlsCodecToLiveRemux(
        shakaPlayer,
        targetUrl,
        params,
        "Stream codec unsupported by browser MSE (code 4032)"
      );
      return;
    }

    onFatalError();
  }
}
