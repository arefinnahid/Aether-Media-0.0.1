import React, { useCallback, useEffect, useRef, useState } from "react";
import type shaka from "shaka-player";
import { getElectronApi } from "../electron-bridge";
import { getHlsMuxIdentityKey } from "../playback-helpers";
import { mapShakaCodecName } from "../utils/player-core-utils";
import { isHlsLikeUrl } from "../utils/media-url-utils";

export interface QualityOptionItem {
  label: string;
  value: string;
  audioUrl?: string | null;
  format?: string;
}

export function isM3uPlaylistProbeUrl(urlToProbe: string): boolean {
  return /\.m3u(?!8)(?:[?&#]|$)/i.test(urlToProbe) || /[?&]path=.*\.m3u(?!8)/i.test(urlToProbe);
}

export function isDashManifestProbeUrl(urlToProbe: string): boolean {
  if (!urlToProbe) return false;
  if (/\.mpd(?:[?&#]|$)/i.test(urlToProbe)) return true;
  if (/[?&]drm=/i.test(urlToProbe)) return true;
  try {
    const parsed = new URL(urlToProbe);
    const innerUrl = parsed.searchParams.get("url") || "";
    if (/\.mpd(?:[?&#]|$)/i.test(innerUrl)) return true;
  } catch { }
  return false;
}

export function shouldSkipFfprobeForStream(
  urlToProbe: string,
  options: { hasDrm?: boolean; isDash?: boolean; isHls?: boolean; isShaka?: boolean } = {}
): boolean {
  if (!urlToProbe) return true;
  if (isM3uPlaylistProbeUrl(urlToProbe)) return true;
  if (options.hasDrm || options.isDash || options.isHls || options.isShaka) return true;
  if (isDashManifestProbeUrl(urlToProbe)) return true;
  if (isHlsLikeUrl(urlToProbe)) return true;
  return false;
}

export function extractShakaTrackSummary(
  player: Pick<shaka.Player, "getVariantTracks"> | null | undefined,
  isHls?: boolean,
): {
  format: string | null;
  videoCodec: string | null;
  audioCodec: string | null;
  bitrate: number | null;
  fps: number | null;
  resolution: string | null;
} | null {
  if (!player) return null;
  try {
    const tracks = player.getVariantTracks?.() || [];
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const active = tracks.find((t: any) => t.active) || tracks[0];
    if (!active) return null;
    const videoCodec = active.videoCodec ? mapShakaCodecName(active.videoCodec, "video") : null;
    const audioCodec = active.audioCodec ? mapShakaCodecName(active.audioCodec, "audio") : null;
    const bitrate = Number(active.bandwidth || active.videoBandwidth || 0) || null;
    const fps = Number(active.frameRate || 0) || null;
    const resolution = active.height ? `${active.height}p` : null;
    return {
      format: isHls ? "HLS" : "DASH",
      videoCodec,
      audioCodec,
      bitrate,
      fps,
      resolution,
    };
  } catch {
    return null;
  }
}

export function replaceSourceQualityLabel(
  prev: QualityOptionItem[],
  resolution: string,
): QualityOptionItem[] {
  const hasSourceLabel = prev.some(opt => opt.label === 'Source');
  if (!hasSourceLabel) return prev;
  return prev.map(opt => opt.label === 'Source' ? { ...opt, label: resolution } : opt);
}

export function mergeProbeQualityOptions(
  prev: QualityOptionItem[],
  resolution: string,
  videoSrc: string,
  format?: string | null,
): QualityOptionItem[] {
  const alreadyExists = prev.some(opt => opt.label === resolution);
  if (alreadyExists) return prev;

  const currentSrcOptionIdx = prev.findIndex(opt => opt.value === videoSrc);

  if (currentSrcOptionIdx !== -1) {
    const next = [...prev];
    next[currentSrcOptionIdx] = { ...next[currentSrcOptionIdx], label: resolution };
    return next;
  } else if (prev.length === 1) {
    return [{ ...prev[0], label: resolution }];
  } else {
    return [...prev, { label: resolution, value: videoSrc || resolution, format: format ? format.toUpperCase() : "UND" }];
  }
}

export function buildShakaStatsSnapshot(
  player: Pick<shaka.Player, "getStats" | "getVariantTracks">,
  video: Pick<HTMLVideoElement, "videoWidth" | "videoHeight" | "muted" | "volume"> | null,
) {
  const stats = player.getStats();
  const variants = player.getVariantTracks();
  const activeVariant = variants.find((v: any) => v.active);

  return {
    ...stats,
    _videoCodec: activeVariant?.videoCodec,
    _audioCodec: activeVariant?.audioCodec,
    _nativeWidth: video?.videoWidth || 0,
    _nativeHeight: video?.videoHeight || 0,
    _volume: video?.muted ? 0 : (video?.volume ?? 0),
  };
}

export interface UseMediaProbeParams {
  videoSrc: string;
  isDemuxedLocalFile: boolean;
  currentLocalFilePath: string;
  isMediaDetailsOpen: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  shakaRef: React.MutableRefObject<shaka.Player | null>;
  activeEngineRef: React.RefObject<"shaka" | "native" | null>;
  isRemoteRemuxRef: React.MutableRefObject<boolean>;
  hasNativeMultiLevelQualityRef: React.MutableRefObject<boolean>;
  preserveQualityOptionsRef: React.MutableRefObject<boolean>;
  preserveAudioTracksRef: React.MutableRefObject<boolean>;
  selectedQualityValueRef: React.MutableRefObject<string>;
  currentQualityLabelRef: React.MutableRefObject<string>;
  streamDrmKeysRef?: React.MutableRefObject<Record<string, string> | null>;
  streamDrmConfigRef?: React.MutableRefObject<any>;
  setQualityOptions: React.Dispatch<React.SetStateAction<QualityOptionItem[]>>;
  setQuality: React.Dispatch<React.SetStateAction<string>>;
  setAvailableAudioTracks: React.Dispatch<React.SetStateAction<any[]>>;
  setAudioTrack: React.Dispatch<React.SetStateAction<string>>;
  setSelectedAudioTrackId: React.Dispatch<React.SetStateAction<string>>;
  onDurationDetected?: (durationSec: number) => void;
}

export function useMediaProbe({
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
  onDurationDetected,
}: UseMediaProbeParams) {
  const [streamFormat, setStreamFormat] = useState<string | null>(null);
  const [streamFileSize, setStreamFileSize] = useState<number | null>(null);
  const [streamVideoCodec, setStreamVideoCodec] = useState<string | null>(null);
  const [streamAudioCodec, setStreamAudioCodec] = useState<string | null>(null);
  const [hdrType, setHdrType] = useState<string | null>(null);
  const [streamFps, setStreamFps] = useState<number | null>(null);
  const streamFpsRef = useRef<number | null>(null);
  useEffect(() => { streamFpsRef.current = streamFps; }, [streamFps]);
  const [streamBitrate, setStreamBitrate] = useState<number | null>(null);
  const [isProbing, setIsProbing] = useState(false);
  const isProbingRef = useRef(false);
  const lastProbedMuxKeyRef = useRef<string | null>(null);
  const [shakaStats, setShakaStats] = useState<any>(null);

  const syncMetadataFromShaka = useCallback(() => {
    const isHls = isHlsLikeUrl(videoSrc);
    const summary = extractShakaTrackSummary(shakaRef.current, isHls);
    if (!summary) return false;
    if (summary.format) setStreamFormat(prev => prev || summary.format);
    if (summary.videoCodec) setStreamVideoCodec(summary.videoCodec);
    if (summary.audioCodec) setStreamAudioCodec(summary.audioCodec);
    if (summary.bitrate) setStreamBitrate(summary.bitrate);
    if (summary.fps) setStreamFps(summary.fps);
    return true;
  }, [shakaRef, videoSrc]);

  const probeCurrentMedia = useCallback(async () => {
    const urlToProbe = videoSrc;
    const isHls = isHlsLikeUrl(urlToProbe);
    const isShakaActive = activeEngineRef?.current === "shaka";
    const hasDrm = Boolean(
      (streamDrmKeysRef?.current && Object.keys(streamDrmKeysRef.current).length > 0) ||
      (streamDrmConfigRef?.current && streamDrmConfigRef.current.scheme && streamDrmConfigRef.current.scheme !== "none")
    );
    const skipProbe = shouldSkipFfprobeForStream(urlToProbe, { hasDrm, isHls, isShaka: isShakaActive });

    console.log('[probeCurrentMedia] Started. urlToProbe:', urlToProbe, 'isProbingRef:', isProbingRef.current);
    if (!urlToProbe) {
      console.log('[probeCurrentMedia] Skipped because urlToProbe is empty.');
      return;
    }
    if (skipProbe) {
      console.log('[probeCurrentMedia] Skipped ffprobe for HLS/DASH/DRM/Shaka stream — using Shaka metadata instead.');
      syncMetadataFromShaka();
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
        if (Number.isFinite(Number(result.duration)) && Number(result.duration) > 0) {
          onDurationDetected?.(Number(result.duration));
        }

        if (result.resolution) {
          const hasNativeMultiLevelOptions = hasNativeMultiLevelQualityRef.current;

          if (hasNativeMultiLevelOptions || preserveQualityOptionsRef.current) {
            console.log(`[probeCurrentMedia] Skipping quality override — native/pre-resolved levels present. Current selection: ${selectedQualityValueRef.current}, probed: ${result.resolution}`);

            setQualityOptions(prev => replaceSourceQualityLabel(prev, result.resolution));
            setQuality(prev => prev === 'Source' ? result.resolution : prev);
          } else {
            const isCurrentlyAuto =
              selectedQualityValueRef.current === "Auto" ||
              selectedQualityValueRef.current === "Default" ||
              selectedQualityValueRef.current === "-1";

            if (isCurrentlyAuto) {
              setQualityOptions(prev => replaceSourceQualityLabel(prev, result.resolution));
              setQuality(prev => {
                if (prev === 'Source' || prev === 'Default') return `Auto (${result.resolution})`;
                return prev;
              });
            } else if (
              selectedQualityValueRef.current === "undefined" ||
              selectedQualityValueRef.current !== result.resolution
            ) {
              console.log(`[probeCurrentMedia] Updating quality from ${selectedQualityValueRef.current} to ${result.resolution}`);
              selectedQualityValueRef.current = result.resolution;
              currentQualityLabelRef.current = result.resolution;
              setQuality(result.resolution);

              setQualityOptions(prev => mergeProbeQualityOptions(prev, result.resolution, videoSrc, result.format));
            }
          }
        }

        // ── Renderer-side codec fallback ──
        let needVideoCodec = !result.videoCodec;
        let needAudioCodec = !result.audioCodec;

        if ((needVideoCodec || needAudioCodec) && shakaRef.current) {
          try {
            const tracks = shakaRef.current.getVariantTracks();
            const activeTrack = tracks.find((t: any) => t.active) || tracks[0];
            if (activeTrack && needVideoCodec && activeTrack.videoCodec) {
              setStreamVideoCodec(mapShakaCodecName(activeTrack.videoCodec, 'video'));
            }
            if (activeTrack && needAudioCodec && activeTrack.audioCodec) {
              setStreamAudioCodec(mapShakaCodecName(activeTrack.audioCodec, 'audio'));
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
  }, [
    videoSrc,
    hasNativeMultiLevelQualityRef,
    preserveQualityOptionsRef,
    selectedQualityValueRef,
    currentQualityLabelRef,
    setQualityOptions,
    setQuality,
    shakaRef,
    streamDrmKeysRef,
    streamDrmConfigRef,
    syncMetadataFromShaka,
  ]);

  useEffect(() => {
    if (videoSrc && !isDemuxedLocalFile) {
      if (isRemoteRemuxRef.current) {
        return;
      }

      const muxKey = getHlsMuxIdentityKey(videoSrc);
      if (muxKey && muxKey === lastProbedMuxKeyRef.current) {
        return;
      }
      lastProbedMuxKeyRef.current = muxKey;

      setStreamFormat(null);
      setStreamFileSize(null);
      setStreamVideoCodec(null);
      setStreamAudioCodec(null);
      setHdrType(null);
      setStreamFps(null);
      setStreamBitrate(null);

      if (!preserveQualityOptionsRef.current) {
        setQualityOptions([]);
        setQuality("Auto");
      }
      if (!preserveAudioTracksRef.current) {
        setAvailableAudioTracks([]);
        setAudioTrack("Default");
        setSelectedAudioTrackId("default");
      }

      hasNativeMultiLevelQualityRef.current = false;

      const timer = setTimeout(() => probeCurrentMedia(), 300);
      const videoEl = videoRef.current;
      const onShakaMetaReady = () => {
        if (activeEngineRef.current === 'shaka') {
          syncMetadataFromShaka();
        }
      };
      videoEl?.addEventListener('loadedmetadata', onShakaMetaReady);
      videoEl?.addEventListener('playing', onShakaMetaReady);
      return () => {
        clearTimeout(timer);
        videoEl?.removeEventListener('loadedmetadata', onShakaMetaReady);
        videoEl?.removeEventListener('playing', onShakaMetaReady);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoSrc]);

  // ── Shaka Stats Polling ──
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

        setShakaStats(buildShakaStatsSnapshot(shakaRef.current, videoRef.current));
      } catch { /* player may have been destroyed */ }
    };
    poll();
    const id = setInterval(poll, 1000);
    return () => clearInterval(id);
  }, [isMediaDetailsOpen, isDemuxedLocalFile, videoSrc, currentLocalFilePath, activeEngineRef, shakaRef, videoRef]);

  return {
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
    streamFpsRef,
    streamBitrate,
    setStreamBitrate,
    isProbing,
    isProbingRef,
    shakaStats,
    probeCurrentMedia,
    syncMetadataFromShaka,
  };
}
