import type { MutableRefObject } from "react";
import shaka from "shaka-player";
import { getElectronApi } from "../electron-bridge";
import type { SubtitleTrack } from "../subtitle-utils";
import {
  PLAYREADY_KEY_SYSTEM,
  WIDEVINE_KEY_SYSTEM,
  classifyShakaDrmError,
  mergeDrmConfigs,
  parseClearKeyInput,
  type DrmDiagnosticsSnapshot,
  type DrmSessionConfig,
} from "./drm-config";
import {
  applyDrmModeToProxyUrl,
  buildLicenseProxyUrl,
  buildShakaConfig,
  buildShakaQualityLevels,
  detectSegmentContentType,
  discoverShakaAudioTracks,
  discoverShakaTextTracks,
  estimateInitialBandwidthBps,
  findMatchingShakaAudioTrack,
  formatAutoQualityLabel,
  isAutoQualityLabel,
  isAutoQualitySelection,
  loadPersistedBandwidthEstimate,
  normalizeClearKeyLicenseResponse,
  pickHighestShakaVariant,
  pickLowerShakaVariant,
  pickShakaVariantForQuality,
  savePersistedBandwidthEstimate,
  shakaVariantHasAudio,
  updateEwmaBandwidthEstimate,
  type ShakaStreamFormat,
} from "./shaka-helpers";
import { clampBandwidthCapMbps, parseBufferTargetSeconds } from "../preferences/settings-utils";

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
  streamDrmConfigRef?: MutableRefObject<DrmSessionConfig | null>;
  isDrmRecoveringRef?: MutableRefObject<boolean>;
  drmRecoveryAttemptRef?: MutableRefObject<number>;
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
  onMissingAudioFallback?: (info: { targetUrl: string; selectedVariant: any }) => boolean;
  onVariantChanged?: () => void;
  onDrmDiagnosticsUpdate?: (snapshot: DrmDiagnosticsSnapshot | null) => void;
  onDrmFatalError?: (userMessage: string) => void;
}

export interface ShakaNetworkingFilterOptions {
  streamUrl: string;
  getReferer: () => string;
  getDrmConfig?: () => DrmSessionConfig | null;
  onLicenseRequestSent?: () => void;
  onLicenseResponseReceived?: (latencyMs: number | null) => void;
  onSegmentBandwidthSample?: (sample: { bytes: number; timeMs: number; bps: number }) => void;
}

/**
 * Registers Shaka request Referer/Origin headers, DRM license header/proxy routing,
 * ClearKey response JWK normalization, and segment TS/fMP4 content-type sniffing.
 */
export function registerShakaNetworkingFilters(
  shakaPlayer: shaka.Player,
  getRefererOrOpts: (() => string) | ShakaNetworkingFilterOptions
): void {
  const opts: ShakaNetworkingFilterOptions =
    typeof getRefererOrOpts === "function"
      ? { streamUrl: "", getReferer: getRefererOrOpts }
      : getRefererOrOpts;

  const networkingEngine = shakaPlayer.getNetworkingEngine();
  if (!networkingEngine) return;

  const isElectronRuntime = Boolean(getElectronApi());
  const licenseTimers = new WeakMap<any, number>();

  networkingEngine.registerRequestFilter((type: any, request: any) => {
    const firstUri = String(request?.uris?.[0] || "");

    if (type === shaka.net.NetworkingEngine.RequestType.LICENSE) {
      licenseTimers.set(request, Date.now());
      opts.onLicenseRequestSent?.();

      const drmConfig = opts.getDrmConfig?.() || null;
      if (drmConfig?.licenseHeaders) {
        for (const [hk, hv] of Object.entries(drmConfig.licenseHeaders)) {
          if (hk && hv != null) {
            request.headers[hk] = hv;
          }
        }
      }

      if (drmConfig?.useLicenseProxy && firstUri) {
        const proxied = buildLicenseProxyUrl(firstUri, opts.streamUrl, isElectronRuntime);
        if (proxied && proxied !== firstUri) {
          request.uris = [proxied];
          request.headers["X-Aether-License"] = "1";
        }
      }
      return;
    }

    const isElectronLocalProxy = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/proxy(?:\/|\?|$)/i.test(firstUri);
    if (!isElectronLocalProxy) return;

    // Requests carrying ?rid=... already receive authoritative stored headers from the local proxy.
    // Likewise, direct stream/playlist URLs (.m3u8/.mpd/.ts/.mp4) must not fabricate a Referer/Origin
    // pointing at themselves, which causes IPTV workers/CDNs to reject or redirect to promo slates.
    const referer = opts.getReferer() || "";
    if (referer && /^https?:\/\//i.test(referer)) {
      try {
        const proxyParsed = new URL(firstUri);
        if (proxyParsed.searchParams.has("rid")) return;
        const refererParsed = new URL(referer);
        if (/\.(?:m3u8?|mpd|ts|m4s|mp4|mkv|webm|flv|mov|aac)(?:$|\?|#)/i.test(refererParsed.pathname)) {
          return;
        }
        request.headers["Referer"] = refererParsed.origin + "/";
        request.headers["Origin"] = refererParsed.origin;
      } catch { }
    }
  });

  networkingEngine.registerResponseFilter((type: any, response: any) => {
    if (type === shaka.net.NetworkingEngine.RequestType.LICENSE) {
      const startedAt = licenseTimers.get(response.originalRequest);
      const latencyMs =
        typeof response.timeMs === "number" && response.timeMs > 0
          ? Math.round(response.timeMs)
          : startedAt
            ? Math.max(0, Date.now() - startedAt)
            : null;

      if (response.data) {
        const normalizedJwk = normalizeClearKeyLicenseResponse(response.data);
        if (normalizedJwk) {
          response.data = normalizedJwk.buffer.slice(
            normalizedJwk.byteOffset,
            normalizedJwk.byteOffset + normalizedJwk.byteLength
          );
          response.headers["content-type"] = "application/json";
        }
      }

      opts.onLicenseResponseReceived?.(latencyMs);
      return;
    }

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
        opts.onSegmentBandwidthSample?.({ bytes: size, timeMs: time, bps });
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
    if (params.isDrmRecoveringRef) params.isDrmRecoveringRef.current = false;
    params.onFatalError();
    return;
  }

  console.warn(`[SHAKA] ${reasonLabel} — invalidating route cache & falling back to live remux via /proxy-remux`);
  try {
    electron.ipcRenderer?.invoke("invalidate-stream-route", targetUrl);
  } catch (e) {
    console.warn("[SHAKA] Failed to invalidate stream route cache:", e);
  }
  let destroyPromise: Promise<void> | null = null;
  try {
    destroyPromise = shakaPlayer
      .destroy()
      .catch(() => { })
      .finally(() => {
        if (params.shakaDestroyPromiseRef.current === destroyPromise) {
          params.shakaDestroyPromiseRef.current = null;
        }
      });
    params.shakaDestroyPromiseRef.current = destroyPromise;
  } catch { }
  params.shakaRef.current = null;
  params.activeEngineRef.current = "native";
  params.isRemoteRemuxRef.current = true;
  const remuxSrc = params.buildRemuxUrl({
    url: targetUrl,
    vindex: 0,
    aindex: 0,
    ss: 0,
  });
  const attachRemux = async () => {
    if (destroyPromise) {
      try { await destroyPromise; } catch { }
    }
    if (params.isCancelled() || params.activeEngineRef.current !== "native") return;
    params.video.src = remuxSrc;
    params.video.load();
    params.setIsOnlineLoading(false);
    params.tryAutoPlay();
  };
  void attachRemux();
}

/**
 * Initializes and attaches Shaka Player for either DASH or HLS streams using shared configuration,
 * DRM session/recovery lifecycle, segment sniffing, track discovery, and live-remux fallback logic.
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
    onDrmDiagnosticsUpdate,
    onDrmFatalError,
  } = params;

  const isHls = format === "HLS";

  if (isHls) {
    if (shakaDestroyPromiseRef.current) {
      await shakaDestroyPromiseRef.current;
    }
    if (isCancelled()) return;
  }

  activeEngineRef.current = "shaka";
  params.isRemoteRemuxRef.current = false;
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

  const normalizedClearKeys =
    streamDrmKeysRef.current && Object.keys(streamDrmKeysRef.current).length > 0
      ? parseClearKeyInput(streamDrmKeysRef.current)
      : undefined;

  const effectiveDrmConfig: DrmSessionConfig | null = mergeDrmConfigs(
    normalizedClearKeys && Object.keys(normalizedClearKeys).length > 0
      ? { scheme: "clearkey", clearKeys: normalizedClearKeys }
      : null,
    streamDrmConfigRef?.current || null
  );

  if (streamDrmConfigRef && effectiveDrmConfig) {
    streamDrmConfigRef.current = effectiveDrmConfig;
  }

  const effectiveTargetUrl = applyDrmModeToProxyUrl(targetUrl, effectiveDrmConfig);

  const shakaPlayer = new shaka.Player();

  const rawBufferTarget = parseBufferTargetSeconds(localStorage.getItem("pref_bufferTarget"));
  const prefBandwidthCapMbps = clampBandwidthCapMbps(localStorage.getItem("pref_bandwidthCap"));
  const initialBandwidthEstimate = estimateInitialBandwidthBps({
    bandwidthCapMbps: prefBandwidthCapMbps,
  });
  const shakaConfig = buildShakaConfig({
    bufferTarget: rawBufferTarget,
    bandwidthCapMbps: prefBandwidthCapMbps,
    drmKeys: streamDrmKeysRef.current,
    drmConfig: effectiveDrmConfig,
    initialBandwidthEstimate,
  });

  if (shakaConfig.drm) {
    console.log("[SHAKA-DRM] Configured DRM:", {
      scheme: effectiveDrmConfig?.scheme || "clearkey",
      clearKeys: shakaConfig.drm.clearKeys ? Object.keys(shakaConfig.drm.clearKeys) : [],
      servers: shakaConfig.drm.servers ? Object.keys(shakaConfig.drm.servers) : [],
      robustness: effectiveDrmConfig?.robustnessTier || "auto",
      usingLicenseProxy: !!effectiveDrmConfig?.useLicenseProxy,
    });
  }

  let licenseRequests = 0;
  let licenseRenewals = 0;
  let lastLicenseLatencyMs: number | null = null;
  let lastDrmError: string | null = null;
  let recoveryInFlight = false;
  let ewmaBps: number | null = loadPersistedBandwidthEstimate()?.bps ?? initialBandwidthEstimate;
  let lastSavedBwAt = 0;
  let hasPlaybackStartedForAbr = false;
  const recentRebufferAt: number[] = [];
  let stallCooldownTimer: ReturnType<typeof setTimeout> | null = null;

  const clearStallCooldownTimer = () => {
    if (stallCooldownTimer) {
      clearTimeout(stallCooldownTimer);
      stallCooldownTimer = null;
    }
  };

  const emitDiagnostics = (extra?: Partial<DrmDiagnosticsSnapshot>) => {
    if (!onDrmDiagnosticsUpdate) return;
    let drmInfo: any = null;
    let rawKeyStatuses: Record<string, string> = {};
    try {
      drmInfo = (shakaPlayer as any).drmInfo?.() || null;
      const ks = (shakaPlayer as any).getKeyStatuses?.();
      if (ks && typeof ks === "object") {
        rawKeyStatuses = { ...ks };
      }
    } catch { }

    const activeScheme = effectiveDrmConfig?.scheme || (streamDrmKeysRef.current ? "clearkey" : "none");
    const hasDrmContext =
      activeScheme !== "none" ||
      Boolean(drmInfo?.keySystem) ||
      Object.keys(rawKeyStatuses).length > 0 ||
      licenseRequests > 0;

    if (!hasDrmContext && !extra) {
      onDrmDiagnosticsUpdate(null);
      return;
    }

    onDrmDiagnosticsUpdate({
      scheme: activeScheme,
      keySystem: drmInfo?.keySystem || null,
      robustness:
        drmInfo?.videoRobustness ||
        effectiveDrmConfig?.robustnessTier ||
        null,
      keyStatuses: rawKeyStatuses,
      licenseRequests,
      licenseRenewals,
      lastLicenseLatencyMs,
      recoveryAttempts: drmRecoveryAttemptRef?.current || 0,
      usingLicenseProxy: Boolean(effectiveDrmConfig?.useLicenseProxy),
      lastError: lastDrmError,
      ...(extra || {}),
    });
  };

  shakaPlayer.configure(shakaConfig);
  registerShakaNetworkingFilters(shakaPlayer, {
    streamUrl: effectiveTargetUrl,
    getReferer: () => loadedUrlInputRef.current || "",
    getDrmConfig: () => streamDrmConfigRef?.current || effectiveDrmConfig,
    onLicenseRequestSent: () => {
      licenseRequests += 1;
      if (licenseRequests > 1) licenseRenewals += 1;
      if (isDrmRecoveringRef) isDrmRecoveringRef.current = true;
      emitDiagnostics();
    },
    onLicenseResponseReceived: (latencyMs) => {
      if (latencyMs !== null) lastLicenseLatencyMs = latencyMs;
      if (isDrmRecoveringRef && !recoveryInFlight) {
        isDrmRecoveringRef.current = false;
      }
      emitDiagnostics();
    },
    onSegmentBandwidthSample: ({ bytes, timeMs, bps }) => {
      const nextEwma = updateEwmaBandwidthEstimate(ewmaBps, bps, {
        bytes,
        durationMs: timeMs,
      });
      if (nextEwma !== null) {
        ewmaBps = nextEwma;
        const now = Date.now();
        if (now - lastSavedBwAt >= 2000) {
          lastSavedBwAt = now;
          savePersistedBandwidthEstimate(nextEwma, { now });
        }
      }
    },
  });

  shakaPlayer.addEventListener("drmsessionupdate", () => {
    emitDiagnostics();
  });

  shakaPlayer.addEventListener("unloading", () => {
    clearStallCooldownTimer();
  });

  const handleDrmRecovery = async (detail: any): Promise<boolean> => {
    if (!detail) return false;
    const currentConfig = streamDrmConfigRef?.current || effectiveDrmConfig;
    const attempts = drmRecoveryAttemptRef?.current || 0;

    const recovery = classifyShakaDrmError(detail, {
      scheme: currentConfig?.scheme,
      hasWidevineServer: Boolean(currentConfig?.servers?.[WIDEVINE_KEY_SYSTEM]),
      hasPlayReadyServer: Boolean(currentConfig?.servers?.[PLAYREADY_KEY_SYSTEM]),
      hasClearKeys: Boolean(
        (currentConfig?.clearKeys && Object.keys(currentConfig.clearKeys).length > 0) ||
        (streamDrmKeysRef.current && Object.keys(streamDrmKeysRef.current).length > 0)
      ),
      currentRobustnessTier: currentConfig?.robustnessTier || "auto",
      usingLicenseProxy: Boolean(currentConfig?.useLicenseProxy),
      recoveryAttemptCount: attempts,
    });

    if (recovery.action === "ignore") return false;
    if (recoveryInFlight) return true;

    lastDrmError = recovery.userMessage || recovery.reason;

    if (recovery.action === "fatal-drm") {
      if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
      emitDiagnostics({ lastError: recovery.userMessage || recovery.reason });
      console.error("[SHAKA-DRM] Fatal DRM error:", recovery.reason);
      if (recovery.userMessage) {
        setVideoTitle(recovery.userMessage);
        onDrmFatalError?.(recovery.userMessage);
      }
      onFatalError();
      return true;
    }

    recoveryInFlight = true;
    if (drmRecoveryAttemptRef) {
      drmRecoveryAttemptRef.current = attempts + 1;
    }
    if (isDrmRecoveringRef) {
      isDrmRecoveringRef.current = true;
    }

    const savedTime = Number.isFinite(video.currentTime) && video.currentTime > 0
      ? video.currentTime
      : pendingRetrySeekTimeRef.current;
    if (savedTime != null && Number.isFinite(savedTime)) {
      pendingRetrySeekTimeRef.current = savedTime;
    }

    console.warn(`[SHAKA-DRM] Recovery action=${recovery.action}:`, recovery.reason);
    setIsOnlineLoading(true);
    setOnlineLoadingText(recovery.userMessage || "Recovering DRM...");
    emitDiagnostics({
      recoveryAttempts: drmRecoveryAttemptRef?.current || attempts + 1,
      lastError: recovery.reason,
    });

    if (recovery.action === "license-refresh") {
      try {
        await shakaPlayer.unload(true);
        if (isCancelled()) return true;
        await shakaPlayer.load(effectiveTargetUrl, savedTime ?? undefined);
        if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
        recoveryInFlight = false;
        lastDrmError = null;
        setIsOnlineLoading(false);
        setOnlineLoadingText("");
        emitDiagnostics({ lastError: null });
        if (!video.paused || autoPlayPendingRef.current) {
          video.play().catch(() => { });
        }
        return true;
      } catch (refreshErr) {
        console.warn("[SHAKA-DRM] License refresh reload failed, escalating:", refreshErr);
      }
    }

    const updatedConfig: DrmSessionConfig = {
      ...(currentConfig || { scheme: "widevine" }),
      ...(recovery.action === "license-proxy-fallback" ? { useLicenseProxy: true } : {}),
      ...(recovery.action === "robustness-fallback" && recovery.nextRobustnessTier
        ? { robustnessTier: recovery.nextRobustnessTier }
        : {}),
    };
    if (streamDrmConfigRef) {
      streamDrmConfigRef.current = updatedConfig;
    }

    try {
      const destroyP = shakaPlayer.destroy().catch(() => { });
      shakaDestroyPromiseRef.current = destroyP;
      await destroyP;
      if (shakaDestroyPromiseRef.current === destroyP) {
        shakaDestroyPromiseRef.current = null;
      }
      if (shakaRef.current === shakaPlayer) {
        shakaRef.current = null;
      }
    } catch { }

    if (isCancelled()) return true;

    await initializeShakaPlayer(params);
    return true;
  };

  shakaPlayer.addEventListener("error", (event: any) => {
    const detail = event.detail;
    console.warn(isHls ? "[SHAKA] HLS Error:" : "[SHAKA] Error:", detail);

    if (detail?.code === 3014) {
      console.log(isHls ? "[SHAKA] Suppressed HLS CEA parsing error 3014 (non-fatal)" : "[SHAKA] Suppressed CEA parsing error 3014 (non-fatal)");
      return;
    }

    if (detail?.severity === shaka.util.Error.Severity.CRITICAL) {
      if (detail?.category === 6 || (detail?.category === 1 && streamDrmConfigRef?.current)) {
        void handleDrmRecovery(detail).then((handled) => {
          if (!handled) {
            if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
            onFatalError();
          }
        });
        return;
      }

      if (isHls && !effectiveDrmConfig && (detail?.code === 4032 || detail?.category === 4)) {
        const handledByMux = params.onMissingAudioFallback?.({ targetUrl, selectedVariant: null });
        if (handledByMux) {
          try {
            const destroyPromise = shakaPlayer
              .destroy()
              .catch(() => { })
              .finally(() => {
                if (shakaDestroyPromiseRef.current === destroyPromise) {
                  shakaDestroyPromiseRef.current = null;
                }
              });
            shakaDestroyPromiseRef.current = destroyPromise;
          } catch { }
          shakaRef.current = null;
          return;
        }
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
      if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
      onFatalError();
    }
  });

  const handleMidPlaybackRebuffer = () => {
    if (
      !hasPlaybackStartedForAbr ||
      recoveryInFlight ||
      isRetryingStreamRef.current ||
      isDrmRecoveringRef?.current ||
      video.paused ||
      video.seeking
    ) {
      return;
    }

    if (ewmaBps) {
      ewmaBps = Math.max(250_000, Math.round(ewmaBps * 0.72));
      savePersistedBandwidthEstimate(ewmaBps);
    }

    if (!isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current)) {
      return;
    }

    const now = Date.now();
    recentRebufferAt.push(now);
    while (recentRebufferAt.length > 0 && now - recentRebufferAt[0] > 30_000) {
      recentRebufferAt.shift();
    }

    if (recentRebufferAt.length < 2) return;
    recentRebufferAt.length = 0;

    try {
      const tracks = shakaPlayer.getVariantTracks?.() || [];
      const activeTrack = tracks.find((t: any) => t?.active) || null;
      const lowerTrack = pickLowerShakaVariant(tracks, activeTrack);
      if (!lowerTrack) return;

      const latestCapMbps = clampBandwidthCapMbps(localStorage.getItem("pref_bandwidthCap"));
      const userCapBits = latestCapMbps > 0 ? latestCapMbps * 1_000_000 : Infinity;
      const lowerBw = Number(lowerTrack?.bandwidth || lowerTrack?.videoBandwidth || 0);
      const tempCapBits =
        lowerBw > 0
          ? Math.min(userCapBits, Math.max(400_000, Math.round(lowerBw * 1.25)))
          : userCapBits;

      shakaPlayer.configure({
        abr: {
          enabled: true,
          switchInterval: 5,
          bandwidthUpgradeTarget: 0.65,
          restrictions: { maxBandwidth: tempCapBits },
        },
      });
      shakaPlayer.selectVariantTrack(lowerTrack, /* clearBuffer */ false);
      setQuality(formatAutoQualityLabel(lowerTrack.height));
      params.onVariantChanged?.();
      console.warn(
        `[SHAKA-ABR] Repeated stalls detected — stepped down to ${lowerTrack.height || 0}p (${Math.round(lowerBw / 1000)}kbps) with 25s cooldown`
      );

      clearStallCooldownTimer();
      stallCooldownTimer = setTimeout(() => {
        stallCooldownTimer = null;
        if (isCancelled() || shakaRef.current !== shakaPlayer) return;
        if (!isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current)) return;
        const restoredCapMbps = clampBandwidthCapMbps(localStorage.getItem("pref_bandwidthCap"));
        const restoredMaxBits = restoredCapMbps > 0 ? restoredCapMbps * 1_000_000 : Infinity;
        try {
          shakaPlayer.configure({
            abr: {
              enabled: true,
              switchInterval: 4,
              bandwidthUpgradeTarget: 0.72,
              restrictions: { maxBandwidth: restoredMaxBits },
            },
          });
        } catch { }
      }, 25_000);
    } catch { }
  };

  shakaPlayer.addEventListener("buffering", (event: any) => {
    if (event.buffering) {
      if (!isRetryingStreamRef.current && !isDrmRecoveringRef?.current) setOnlineLoadingText("");
      setIsOnlineLoading(true);
      handleMidPlaybackRebuffer();
    } else if (!youtubeQualitySwitchPendingRef.current && !isRetryingStreamRef.current && !recoveryInFlight) {
      hasPlaybackStartedForAbr = true;
      setIsOnlineLoading(false);
    }
  });

  shakaPlayer.addEventListener("stalldetected", () => {
    console.warn(isHls ? "[SHAKA-STALL] HLS stall detected — Shaka will auto-skip" : "[SHAKA-STALL] Stall detected — Shaka will auto-skip");
    setIsOnlineLoading(true);
    if (!isRetryingStreamRef.current && !isDrmRecoveringRef?.current) setOnlineLoadingText("");
    handleMidPlaybackRebuffer();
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

    await shakaPlayer.load(effectiveTargetUrl, startTime ?? undefined);
    if (isCancelled()) {
      shakaPlayer.destroy().catch(() => { });
      return;
    }

    (shakaPlayer as any).setTextTrackVisibility?.(false);
    shakaRef.current = shakaPlayer;
    if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
    emitDiagnostics({ lastError: null });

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

    const syncAutoQualityUi = (tracks?: any[]) => {
      try {
        const list = tracks || shakaPlayer.getVariantTracks() || [];
        if (list.length <= 1) return;
        const active = list.find((t: any) => t?.active) || null;
        if (
          hasNativeMultiLevelQualityRef.current &&
          isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current)
        ) {
          setQuality(formatAutoQualityLabel(active?.height));
        }
      } catch { }
    };

    const updateShakaQualities = () => {
      try {
        const tracks = shakaPlayer.getVariantTracks();
        if (!tracks || tracks.length === 0) return;

        const nativeLevelOptions = buildShakaQualityLevels(tracks, format);

        if (
          !preserveQualityOptionsRef.current ||
          (!isYoutubeStreamRef.current && nativeLevelOptions.length > 1 && isAutoQualityLabel(currentQualityLabelRef.current))
        ) {
          if (nativeLevelOptions.length > 1) {
            setQualityOptions([
              { label: "Auto", value: "-1", isNativeDashLevel: true, levelIndex: -1, format },
              ...nativeLevelOptions,
            ] as any);
            hasNativeMultiLevelQualityRef.current = true;
            const activeTrack = tracks.find((t: any) => t?.active) || null;
            const isAuto = isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current);
            const currentExists = nativeLevelOptions.some(
              (opt) => opt.value === selectedQualityValueRef.current
            );
            if (isAuto || !currentExists) {
              selectedQualityValueRef.current = "-1";
              currentQualityLabelRef.current = "Auto";
              setQuality(formatAutoQualityLabel(activeTrack?.height));
            }
          } else if (nativeLevelOptions.length === 1) {
            const singleLabel = nativeLevelOptions[0].label;
            const singleValue = nativeLevelOptions[0].value;
            setQuality(singleLabel);
            currentQualityLabelRef.current = singleLabel;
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

    let initialChosenVariant: any = null;
    try {
      const loadedTracks = shakaPlayer.getVariantTracks() || [];
      if (loadedTracks.length > 0) {
        const capBits = prefBandwidthCapMbps > 0 ? prefBandwidthCapMbps * 1_000_000 : Infinity;
        const activeVariant = loadedTracks.find((t: any) => t.active) || null;
        const hasAudioVariants = loadedTracks.some(shakaVariantHasAudio);
        const matchesExplicitNativeLevel = loadedTracks.some(
          (t: any) => String(t?.id) === String(selectedQualityValueRef.current || "")
        );
        const isAutoMode =
          isAutoQualitySelection(selectedQualityValueRef.current, currentQualityLabelRef.current) ||
          !matchesExplicitNativeLevel;

        let chosenVariant: any = activeVariant || loadedTracks[0] || null;

        if (isAutoMode) {
          shakaPlayer.configure({
            abr: {
              enabled: true,
              restrictions: { maxBandwidth: capBits },
            },
          });

          if (
            loadedTracks.length > 1 &&
            activeVariant &&
            !shakaVariantHasAudio(activeVariant) &&
            hasAudioVariants
          ) {
            const audioReplacement =
              (Number(activeVariant.height || 0) > 0
                ? pickShakaVariantForQuality(loadedTracks, {
                    targetHeight: activeVariant.height,
                    activeTrack: activeVariant,
                  })
                : null) || pickHighestShakaVariant(loadedTracks, capBits);
            if (audioReplacement && shakaVariantHasAudio(audioReplacement)) {
              shakaPlayer.selectVariantTrack(audioReplacement, /* clearBuffer */ false);
              chosenVariant = audioReplacement;
            }
          }

          if (loadedTracks.length > 1 && hasNativeMultiLevelQualityRef.current) {
            selectedQualityValueRef.current = "-1";
            currentQualityLabelRef.current = "Auto";
            setQuality(formatAutoQualityLabel(chosenVariant?.height));
          }
          console.log(
            `[SHAKA-ABR] Auto ABR active (initial=${chosenVariant?.height || 0}p, estimate=${Math.round(initialBandwidthEstimate / 1000)}kbps${Number.isFinite(capBits) ? `, cap=${prefBandwidthCapMbps}Mbps` : ""})`
          );
        } else {
          const explicitTrack = loadedTracks.find(
            (t: any) => String(t?.id) === String(selectedQualityValueRef.current)
          );
          const requestedTarget = explicitTrack
            ? pickShakaVariantForQuality(loadedTracks, {
                targetId: explicitTrack.id,
                targetHeight: explicitTrack.height,
                activeTrack: activeVariant,
              }) || explicitTrack
            : null;
          const targetBw = Number(requestedTarget?.bandwidth || requestedTarget?.videoBandwidth || 0);
          const finalTarget =
            requestedTarget && (!Number.isFinite(capBits) || targetBw <= 0 || targetBw <= capBits)
              ? requestedTarget
              : pickHighestShakaVariant(loadedTracks, capBits) || requestedTarget;

          shakaPlayer.configure({ abr: { enabled: false } });
          if (finalTarget && String(finalTarget.id) !== String(activeVariant?.id)) {
            shakaPlayer.selectVariantTrack(finalTarget, /* clearBuffer */ true);
          }
          chosenVariant = finalTarget || chosenVariant;

          const matchingLevel = buildShakaQualityLevels(loadedTracks, format).find(
            (opt) => opt.levelIndex === chosenVariant?.id || (chosenVariant?.height > 0 && opt.height === chosenVariant.height)
          );
          if (matchingLevel && hasNativeMultiLevelQualityRef.current) {
            setQuality(matchingLevel.label);
            currentQualityLabelRef.current = matchingLevel.label;
            selectedQualityValueRef.current = matchingLevel.value;
          }
        }

        initialChosenVariant = chosenVariant;
        if (
          isHls &&
          !effectiveDrmConfig &&
          chosenVariant &&
          !shakaVariantHasAudio(chosenVariant) &&
          !loadedTracks.some(shakaVariantHasAudio)
        ) {
          console.warn("[SHAKA] Loaded HLS variant has no audio track — aborting silent playback and falling back to mux");
          autoPlayPendingRef.current = false;
          const handled = params.onMissingAudioFallback?.({
            targetUrl,
            selectedVariant: chosenVariant,
          });
          if (handled) {
            try {
              const destroyPromise = shakaPlayer
                .destroy()
                .catch(() => { })
                .finally(() => {
                  if (shakaDestroyPromiseRef.current === destroyPromise) {
                    shakaDestroyPromiseRef.current = null;
                  }
                });
              shakaDestroyPromiseRef.current = destroyPromise;
            } catch { }
            shakaRef.current = null;
            return;
          }
          // Remuxing a single video-only HLS variant cannot synthesize missing audio;
          // destroy Shaka cleanly and delegate to onFatalError so retryNextStream can try the master manifest.
          console.warn("[SHAKA] No mux fallback available for audio-less HLS variant — advancing retry chain");
          try {
            const destroyPromise = shakaPlayer
              .destroy()
              .catch(() => { })
              .finally(() => {
                if (shakaDestroyPromiseRef.current === destroyPromise) {
                  shakaDestroyPromiseRef.current = null;
                }
              });
            shakaDestroyPromiseRef.current = destroyPromise;
          } catch { }
          shakaRef.current = null;
          params.isRemoteRemuxRef.current = false;
          if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
          onFatalError();
          return;
        }
      }
    } catch (e) {
      console.warn("[SHAKA] Failed to inspect/select post-load variant track:", e);
    }

    try {
      const currentTracks = shakaPlayer.getVariantTracks();
      const discoveredAudio = discoverShakaAudioTracks(
        currentTracks,
        isHls ? "hls-audio" : "dash-audio",
        cleanTrackName
      );
      if (!preserveAudioTracksRef.current && discoveredAudio.length > 0) {
        const activeAfterSelect = initialChosenVariant || currentTracks.find((t: any) => t.active) || null;
        const matchedAudio = findMatchingShakaAudioTrack(discoveredAudio, activeAfterSelect) || discoveredAudio[0];
        setAvailableAudioTracks(discoveredAudio);
        setAudioTrack(matchedAudio.title);
        setSelectedAudioTrackId(matchedAudio.id);
        console.log(
          "[SHAKA-AUDIO] Discovered",
          discoveredAudio.length,
          isHls ? "HLS audio tracks:" : "audio tracks:",
          discoveredAudio.map((t) => t.label),
          "active:",
          matchedAudio.label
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
      emitDiagnostics();
      params.onVariantChanged?.();
    });

    shakaPlayer.addEventListener("adaptation", () => {
      syncAutoQualityUi();
      params.onVariantChanged?.();
    });

    shakaPlayer.addEventListener("variantchanged", () => {
      syncAutoQualityUi();
      params.onVariantChanged?.();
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

    if (err?.category === 6 || (err?.category === 1 && streamDrmConfigRef?.current)) {
      const handled = await handleDrmRecovery(err);
      if (handled) return;
    }

    if (isHls && !effectiveDrmConfig && (err?.code === 4032 || err?.category === 4)) {
      const handledByMux = params.onMissingAudioFallback?.({ targetUrl, selectedVariant: null });
      if (handledByMux) {
        try {
          const destroyPromise = shakaPlayer
            .destroy()
            .catch(() => { })
            .finally(() => {
              if (shakaDestroyPromiseRef.current === destroyPromise) {
                shakaDestroyPromiseRef.current = null;
              }
            });
          shakaDestroyPromiseRef.current = destroyPromise;
        } catch { }
        shakaRef.current = null;
        return;
      }
      fallbackHlsCodecToLiveRemux(
        shakaPlayer,
        targetUrl,
        params,
        "Stream codec unsupported by browser MSE (code 4032)"
      );
      return;
    }

    if (isDrmRecoveringRef) isDrmRecoveringRef.current = false;
    onFatalError();
  }
}
