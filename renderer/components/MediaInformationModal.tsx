import React, { useState } from "react";
import {
  Info,
  X,
  Check,
  CopyIcon,
  RotateCcw,
} from "../icons";
import { ModalMarqueeTitle, FrameRateRow } from "./PlayerPrimitives";
import type { DrmDiagnosticsSnapshot } from "../playback/drm-config";

export interface MediaInformationModalProps {
  isOpen: boolean;
  onClose: () => void;
  videoTitle: string;
  isOnlineVideo: boolean;
  streamFormat: string | null;
  isHlsSource: boolean;
  isDashSource: boolean;
  isProbing: boolean;
  isYoutubeLive: boolean;
  streamFileSize: number | null;
  streamBitrate: number | null;
  streamVideoCodec: string | null;
  hdrType: string | null;
  streamAudioCodec: string | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  streamFps: number | null;
  shakaStats: any;
  activeEngine: "shaka" | "native" | null;
  qualityOptions: any[];
  availableAudioTracks: any[];
  availableTextTracks: any[];
  loadedUrlInput: string;
  videoSrc: string;
  probeCurrentMedia: () => Promise<void> | void;
  drmDiagnostics?: DrmDiagnosticsSnapshot | null;
}

export const MediaInformationModal: React.FC<MediaInformationModalProps> = ({
  isOpen,
  onClose,
  videoTitle,
  isOnlineVideo,
  streamFormat,
  isHlsSource,
  isDashSource,
  isProbing,
  isYoutubeLive,
  streamFileSize,
  streamBitrate,
  streamVideoCodec,
  hdrType,
  streamAudioCodec,
  videoRef,
  streamFps,
  shakaStats,
  activeEngine,
  qualityOptions,
  availableAudioTracks,
  availableTextTracks,
  loadedUrlInput,
  videoSrc,
  probeCurrentMedia,
  drmDiagnostics,
}) => {
  const [isSourceUrlCopied, setIsSourceUrlCopied] = useState(false);

  return (
    <div
      className={`fixed inset-0 z-[900] flex items-center justify-center ${
        isOpen ? "pointer-events-auto" : "pointer-events-none"
      }`}
    >
      <div
        className={`absolute inset-0 transition-all duration-300 ease-out ${
          isOpen
            ? "bg-black/40 opacity-100"
            : "bg-transparent opacity-0 pointer-events-none"
        }`}
        onClick={onClose}
      ></div>

      <div
        className={`glass-panel app-modal-window relative z-10 mx-4 flex transform flex-col gap-6 p-6 shadow-xl shadow-black/20 transition-all duration-300 ease-out overflow-hidden ${
          isOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"
        }`}
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-4">
          <h3 className="text-lg font-normal text-white flex items-center gap-2">
            <Info className="h-5 w-5" /> Media Information
          </h3>
          <button
            onClick={onClose}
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
              <span className="text-sm text-white/50">
                {isOnlineVideo ? "Online Stream" : "Local File"}
              </span>
            </div>
            {isOnlineVideo && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Format</span>
                <span className="text-sm text-white/50">
                  {streamFormat && streamFormat !== "WEB" ? (
                    (() => {
                      const parts = streamFormat.split(",");
                      const preferred =
                        parts.find(
                          (f) =>
                            f === "mp4" || f === "matroska" || f === "webm"
                        ) || parts[0];
                      return preferred === "matroska"
                        ? "MKV"
                        : preferred.toUpperCase();
                    })()
                  ) : isHlsSource ? (
                    "HLS (.m3u8)"
                  ) : isDashSource ? (
                    "DASH (.mpd)"
                  ) : isProbing ? (
                    "Probing..."
                  ) : (
                    "-"
                  )}
                </span>
              </div>
            )}
            {!isYoutubeLive &&
              !isHlsSource &&
              !isDashSource &&
              streamFileSize != null &&
              Number(streamFileSize) > 1024 && (
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">File Size</span>
                  <span className="text-sm text-white/50">
                    {streamFileSize >= 1024 * 1024 * 1024
                      ? (streamFileSize / (1024 * 1024 * 1024)).toFixed(2) +
                        " GB"
                      : (streamFileSize / (1024 * 1024)).toFixed(2) + " MB"}
                  </span>
                </div>
              )}
            {streamBitrate != null && Number(streamBitrate) >= 1000 && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Bitrate</span>
                <span className="text-sm text-white/50">
                  {streamBitrate >= 1000 * 1000
                    ? (streamBitrate / (1000 * 1000)).toFixed(2) + " Mbps"
                    : (streamBitrate / 1000).toFixed(0) + " Kbps"}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-sm text-white">Video Codec</span>
              <span className="text-sm text-white/50">
                {streamVideoCodec && streamVideoCodec !== "Unknown"
                  ? streamVideoCodec.toUpperCase()
                  : isProbing
                  ? "Probing..."
                  : "-"}
              </span>
            </div>
            {hdrType && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">HDR</span>
                <span
                  className="text-sm"
                  style={{
                    color:
                      hdrType === "Dolby Vision"
                        ? "#d4af37"
                        : hdrType === "HDR10"
                        ? "#00bfff"
                        : hdrType === "HLG"
                        ? "#7fdbca"
                        : "rgba(255,255,255,0.5)",
                  }}
                >
                  {hdrType}
                </span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-sm text-white">Audio Codec</span>
              <span className="text-sm text-white/50">
                {streamAudioCodec && streamAudioCodec !== "Unknown"
                  ? streamAudioCodec.toUpperCase()
                  : isProbing
                  ? "Probing..."
                  : "-"}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-sm text-white">Resolution</span>
              <span className="text-sm text-white/50">
                {videoRef.current?.videoWidth || 0} x{" "}
                {videoRef.current?.videoHeight || 0}
              </span>
            </div>
            <FrameRateRow videoRef={videoRef} streamFps={streamFps} />

            {isYoutubeLive && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Live Latency</span>
                <span className="text-sm text-white/50">
                  {shakaStats?.liveLatency != null
                    ? `${shakaStats.liveLatency.toFixed(1)} s`
                    : "-"}
                </span>
              </div>
            )}

            {activeEngine === "shaka" && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Buffer Health</span>
                <span className="text-sm text-white/50">
                  {(() => {
                    if (!videoRef.current) return "-";
                    const b = videoRef.current.buffered;
                    const ct = videoRef.current.currentTime;
                    for (let i = 0; i < b.length; i++) {
                      if (b.start(i) <= ct && ct <= b.end(i)) {
                        return `${(b.end(i) - ct).toFixed(1)} s ahead`;
                      }
                    }
                    return "0.0 s";
                  })()}
                </span>
              </div>
            )}

            {qualityOptions.length > 0 && !isYoutubeLive && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Available Qualities</span>
                <span className="text-sm text-white/50">
                  {qualityOptions.length}
                </span>
              </div>
            )}
            {!isYoutubeLive && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Audio Tracks</span>
                <span className="text-sm text-white/50">
                  {availableAudioTracks.length || 1} Tracks
                </span>
              </div>
            )}
            {!isYoutubeLive && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-white">Subtitles</span>
                <span className="text-sm text-white/50">
                  {availableTextTracks.length} Tracks
                </span>
              </div>
            )}
            <div className="flex flex-col gap-1 mt-2">
              <div className="flex items-center gap-2">
                <span className="text-sm text-white">Source URL</span>
                {(() => {
                  const currentSourceUrl =
                    isOnlineVideo && loadedUrlInput
                      ? loadedUrlInput
                      : videoSrc
                      ? decodeURIComponent(videoSrc)
                      : "";
                  if (!currentSourceUrl || currentSourceUrl === "No active source")
                    return null;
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
                {isOnlineVideo && loadedUrlInput
                  ? loadedUrlInput
                  : videoSrc
                  ? decodeURIComponent(videoSrc)
                  : "No active source"}
              </p>
            </div>

            {!isProbing &&
              isOnlineVideo &&
              (!streamVideoCodec || streamVideoCodec === "Unknown") &&
              (!streamFormat ||
                streamFormat === "WEB" ||
                streamFormat === "Unknown") && (
                <div className="mt-2 pt-3 border-t border-white/5 flex items-center justify-between">
                  <span className="text-xs text-white/40">
                    Incomplete stream data?
                  </span>
                  <button
                    onClick={() => {
                      void probeCurrentMedia();
                    }}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-xs text-white/70 hover:text-white transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Probe Stream
                  </button>
                </div>
              )}

            {/* Shaka Player Stats (HLS / DASH only) */}
            {shakaStats && (
              <>
                <div className="border-t border-white/10 my-1 pt-2">
                  <span className="text-xs font-semibold text-white/40 uppercase tracking-wider">
                    Stream Diagnostics
                  </span>
                </div>
                {(shakaStats._videoCodec || shakaStats._audioCodec) && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Stream Codecs</span>
                    <span className="text-sm text-white/50">
                      {shakaStats._videoCodec || "Unknown"} /{" "}
                      {shakaStats._audioCodec
                        ? shakaStats._audioCodec.split(".")[0]
                        : "Unknown"}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Volume</span>
                  <span className="text-sm text-white/50">
                    {Math.round((shakaStats._volume ?? 1) * 100)}%
                  </span>
                </div>
                {shakaStats.streamBandwidth != null &&
                  shakaStats.streamBandwidth > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Stream Bandwidth</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.streamBandwidth >= 1_000_000
                          ? (shakaStats.streamBandwidth / 1_000_000).toFixed(2) +
                            " Mbps"
                          : (shakaStats.streamBandwidth / 1_000).toFixed(0) +
                            " Kbps"}
                      </span>
                    </div>
                  )}
                {shakaStats.loadLatency != null &&
                  shakaStats.loadLatency > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Load Latency</span>
                      <span className="text-sm text-white/50">
                        {(shakaStats.loadLatency * 1000).toFixed(0)} ms
                      </span>
                    </div>
                  )}
                {shakaStats.bufferingTime != null &&
                  shakaStats.bufferingTime > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Buffering Time</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.bufferingTime.toFixed(1)}s
                      </span>
                    </div>
                  )}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Decoded Frames</span>
                  <span className="text-sm text-white/50">
                    {shakaStats.decodedFrames ?? 0}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">Dropped Frames</span>
                  <span className="text-sm text-white/50">
                    {shakaStats.droppedFrames ?? 0}
                    {shakaStats.decodedFrames > 0 && (
                      <span className="text-white/30 ml-1">
                        {(
                          (shakaStats.droppedFrames /
                            shakaStats.decodedFrames) *
                          100
                        ).toFixed(1)}
                        %
                      </span>
                    )}
                  </span>
                </div>
                {shakaStats.stallsDetected != null &&
                  shakaStats.stallsDetected > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Stalls</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.stallsDetected}
                      </span>
                    </div>
                  )}
                {shakaStats.gapsJumped != null &&
                  shakaStats.gapsJumped > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Gaps Jumped</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.gapsJumped}
                      </span>
                    </div>
                  )}
                {shakaStats.liveLatency != null &&
                  shakaStats.liveLatency > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white">Live Latency</span>
                      <span className="text-sm text-white/50">
                        {shakaStats.liveLatency.toFixed(1)}s
                      </span>
                    </div>
                  )}
              </>
            )}

            {drmDiagnostics && (
              <>
                <div className="border-t border-white/10 my-1 pt-2">
                  <span className="text-xs font-semibold text-white/40 uppercase tracking-wider">
                    DRM Diagnostics
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">DRM Scheme</span>
                  <span className="text-sm text-white/50">
                    {drmDiagnostics.scheme.toUpperCase()}
                    {drmDiagnostics.robustness && drmDiagnostics.robustness !== "auto"
                      ? ` (${drmDiagnostics.robustness})`
                      : ""}
                  </span>
                </div>
                {drmDiagnostics.keySystem && (
                  <div className="flex justify-between items-center">
                    <span className="text-sm text-white">Key System</span>
                    <span className="text-sm text-white/50 font-mono text-xs">
                      {drmDiagnostics.keySystem}
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-center gap-4">
                  <span className="text-sm text-white shrink-0">DRM Status</span>
                  <span className="text-sm text-white/50 truncate">
                    {(() => {
                      const statuses = Object.values(drmDiagnostics.keyStatuses || {});
                      if (statuses.length > 0) {
                        const unique = Array.from(new Set(statuses)).join(", ");
                        return drmDiagnostics.lastError ? `${unique} (${drmDiagnostics.lastError})` : unique;
                      }
                      return drmDiagnostics.lastError || (drmDiagnostics.scheme === "clearkey" ? "Static Key Ready" : "Pending");
                    })()}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-sm text-white">License Requests</span>
                  <span className="text-sm text-white/50">
                    {drmDiagnostics.licenseRequests}
                    {drmDiagnostics.lastLicenseLatencyMs != null ? ` (${drmDiagnostics.lastLicenseLatencyMs} ms)` : ""}
                    {drmDiagnostics.usingLicenseProxy ? " · Proxy" : ""}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
