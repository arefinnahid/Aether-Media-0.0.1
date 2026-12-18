import React from "react";
import {
  ArrowDownToLine,
  X,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  CircleStop,
  CheckCircle2,
  AlertCircle,
  CirclePause,
  CirclePlay,
  RotateCcw,
  Folder,
  Globe,
  AudioLinesIcon,
} from "../icons";
import { CustomSelect } from "../custom-select";
import { VerticalFadeScrollArea } from "./PlayerPrimitives";
import { getElectronApi } from "../electron-bridge";
import { stripTrackBadgePrefix } from "../utils/track-utils";
import {
  sanitizeDownloadStem,
  resolveDownloadExtension,
  resolveOutputFormatDisplayState,
  buildDownloadVariantId,
  createDefaultDownloadInfo,
  getDisplayEta,
  formatByteSize,
  formatDownloadProgressSize,
  formatQualityCardSize,
  type DownloadInfo,
} from "../downloads/download-utils";
import type { SubtitleTrack } from "../subtitle-utils";

export interface DownloadManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeOnlineUrl: string | null;
  videoSrc: string;
  audioSrc: string | null;
  videoTitle: string;
  format: string;
  qualityOptions: any[];
  isYoutubeStream: boolean;
  isYoutubeLive: boolean;
  isDemuxedLocalFile: boolean;
  streamDrmKeys: Record<string, string> | null;
  availableTextTracks: SubtitleTrack[];
  eligibleDlAudioTracks: any[];
  selectedDlAudioTrackIds: string[];
  setSelectedDlAudioTrackIds: React.Dispatch<React.SetStateAction<string[]>>;
  isDlAudioExpanded: boolean;
  setIsDlAudioExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  dlTab: "links" | "audio" | "progress" | "settings";
  setDlTab: (tab: "links" | "audio" | "progress" | "settings") => void;
  dlSavePath: string;
  setDlSavePath: (path: string) => void;
  dlOutputFormat: "mp4" | "mkv" | "original";
  setDlOutputFormat: (fmt: "mp4" | "mkv" | "original") => void;
  dlThreads: number;
  setDlThreads: (threads: number) => void;
  dlProxy: string;
  setDlProxy: (proxy: string) => void;
  dlMaxConcurrent: number;
  setDlMaxConcurrent: (count: number) => void;
  dlMemoryBudget: number;
  setDlMemoryBudget: (mb: number) => void;
  dlMaxRetries: number;
  setDlMaxRetries: (retries: number) => void;
  dlSpeedSmoothing: "smooth" | "balanced" | "responsive";
  setDlSpeedSmoothing: (smoothing: "smooth" | "balanced" | "responsive") => void;
  dlWriteBuffer: number;
  setDlWriteBuffer: (buffer: number) => void;
  dlAdaptiveThreads: boolean;
  setDlAdaptiveThreads: (adaptive: boolean) => void;
  dlDiskSpaceCheck: boolean;
  setDlDiskSpaceCheck: (check: boolean) => void;
  dlMultiAudioPolicy: "pause_ask" | "skip_failed_dubs";
  setDlMultiAudioPolicy: (policy: "pause_ask" | "skip_failed_dubs") => void;
  audioCodecPref: string;
  setAudioCodecPref: (codec: string) => void;
  audioBitratePref: string;
  setAudioBitratePref: (bitrate: string) => void;
  recRemuxEnabled: boolean;
  setRecRemuxEnabled: (enabled: boolean) => void;
  recOutputFormat: "mp4" | "mkv" | "webm";
  setRecOutputFormat: (fmt: "mp4" | "mkv" | "webm") => void;
  recBitratePreset: "high" | "medium" | "low";
  setRecBitratePreset: (preset: "high" | "medium" | "low") => void;
  dlProgress: Record<string, DownloadInfo>;
  setDlProgress: React.Dispatch<React.SetStateAction<Record<string, DownloadInfo>>>;
  setDeleteConfirm: (conf: { dlId: string; filePath?: string } | null) => void;
  buildDownloadEngineOptions: (outputFormatOverride?: "mp4" | "mkv" | "original") => any;
  handleRetryDownload: (dlId: string) => void;
  duration?: number;
  streamFileSize?: number | null;
}

export const DownloadManagerModal: React.FC<DownloadManagerModalProps> = ({
  isOpen,
  onClose,
  activeOnlineUrl,
  videoSrc,
  audioSrc,
  videoTitle,
  format,
  qualityOptions,
  isYoutubeStream,
  isYoutubeLive,
  isDemuxedLocalFile,
  streamDrmKeys,
  availableTextTracks,
  eligibleDlAudioTracks,
  selectedDlAudioTrackIds,
  setSelectedDlAudioTrackIds,
  isDlAudioExpanded,
  setIsDlAudioExpanded,
  dlTab,
  setDlTab,
  dlSavePath,
  setDlSavePath,
  dlOutputFormat,
  setDlOutputFormat,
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
  dlProgress,
  setDlProgress,
  setDeleteConfirm,
  buildDownloadEngineOptions,
  handleRetryDownload,
  duration,
  streamFileSize,
}) => {
  return (
    <div
      className={`fixed inset-0 z-[900] flex items-center justify-center ${isOpen ? "pointer-events-auto" : "pointer-events-none"}`}
    >
      <div
        className={`absolute inset-0 transition-all duration-300 ease-out ${isOpen
          ? "bg-black/40 opacity-100"
          : "bg-transparent opacity-0 pointer-events-none"}`}
        onClick={onClose}
      ></div>

      <div
        className={`glass-panel app-modal-window relative z-10 mx-4 shadow-xl shadow-black/20 transition-all duration-300 ease-out ${isOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"}`}
      >
        {/* ── Header ── */}
        <div className="dl-header">
          <div className="dl-header-title">
            <ArrowDownToLine className="h-4 w-4 text-white/35 flex-shrink-0" />
            <h3>Download Manager</h3>
          </div>
          <button className="dl-header-close" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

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
            <VerticalFadeScrollArea className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-1 pb-2">
              {!videoSrc ? (
                <div className="flex-1 flex items-center justify-center text-xs text-white/30">No video is currently loaded</div>
              ) : isDemuxedLocalFile || videoSrc.startsWith("file://") || videoSrc.startsWith("safe-file://") ? (
                <div className="flex-1 flex items-center justify-center text-xs text-white/30">Local file — nothing to download</div>
              ) : streamDrmKeys && Object.keys(streamDrmKeys).length > 0 ? (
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
                              <span
                                className="dl-audio-meta"
                                title={selectedDlAudioTrackIds.length > 1 ? "Multi-language downloads always use MKV" : undefined}
                              >
                                <span>{selectedDlAudioTrackIds.length}/{eligibleDlAudioTracks.length}</span>
                                <span className="dl-audio-meta-sep">&middot;</span>
                                <span className="dl-audio-meta-container">
                                  {selectedDlAudioTrackIds.length > 1
                                    ? (dlOutputFormat !== "mkv" ? "MKV (Multi-Lang)" : "MKV")
                                    : (dlOutputFormat === "mkv" ? "MKV" : dlOutputFormat === "original" ? "ORIG" : "MP4")}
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
                              <VerticalFadeScrollArea className="dl-audio-tray">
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
                              </VerticalFadeScrollArea>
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
                    const rawOptVal = String(opt.value || "");
                    const isUrl = /^(https?|file|blob):/.test(rawOptVal);
                    const isYoutubePage = Boolean(activeOnlineUrl && (activeOnlineUrl.includes('youtube.com') || activeOnlineUrl.includes('youtu.be')));
                    const targetUrl = (isUrl ? rawOptVal : (isYoutubePage ? activeOnlineUrl : (videoSrc || activeOnlineUrl))) || "";
                    const isMultiTrackJob = isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1 && selectedDlAudioTrackIds.length > 1;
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
                    const selectedAudioIds = (isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1 && selectedDlAudioTrackIds.length > 0)
                      ? [...selectedDlAudioTrackIds]
                      : undefined;
                    const dlId = buildDownloadVariantId({
                      baseId,
                      kind: "quality",
                      index: i,
                      label: String(opt.label || ""),
                      ext,
                      audioTrackIds: selectedAudioIds,
                    });
                    const existing = dlProgress[dlId];
                    const displayFormat = isMultiTrackJob
                      ? "MKV"
                      : (dlOutputFormat === "mp4" || dlOutputFormat === "mkv"
                          ? dlOutputFormat.toUpperCase()
                          : opt.format);
                    const startQualityDownload = (e: React.MouseEvent) => {
                      e.preventDefault(); e.stopPropagation();
                      const electron = getElectronApi();
                      if (!electron?.ipcRenderer) return;
                      const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                      const qualityLabel = String(opt.label || "") === "undefined" ? "" : sanitizeDownloadStem(opt.label, "", 40);
                      const fileName = qualityLabel && qualityLabel !== "undefined" ? `${safeTitle} [${qualityLabel}].${ext}` : `${safeTitle}.${ext}`;
                      const failurePolicy = isMultiTrackJob ? dlMultiAudioPolicy : undefined;
                      const metadata = {
                        url: targetUrl,
                        audioUrl: opt.audioUrl || null,
                        pageUrl: activeOnlineUrl,
                        qualityLabel: opt.label || "",
                        format: isMultiTrackJob ? "MKV" : (String(opt.format || "").toUpperCase() || ext.toUpperCase()),
                        outputFormat: isMultiTrackJob ? ("mkv" as const) : dlOutputFormat,
                        isLive: isYoutubeLive,
                        selectedAudioTrackIds: selectedAudioIds,
                        failurePolicy,
                      };
                      setDlProgress((prev) => ({
                        ...prev,
                        [dlId]: { percent: 0, speed: "", downloaded: "0 B", total: isYoutubeLive ? "LIVE" : "?", status: "downloading", fileName, label: opt.label || "", startTime: Date.now(), ...metadata }
                      }));
                      electron.ipcRenderer.send("start-download", {
                        downloadId: dlId,
                        ...metadata,
                        fileName,
                        ...buildDownloadEngineOptions(isMultiTrackJob ? "mkv" : undefined),
                      });
                    };
                    const cardFileSize = formatQualityCardSize({
                      opt,
                      existing,
                      duration,
                      streamFileSize: qualityOptions.length <= 1 ? streamFileSize : null,
                    });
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
                        <div className="flex items-center gap-2.5">
                          {cardFileSize && (
                            <span className="text-[11px] font-mono text-white/50 tracking-tight flex-shrink-0">{cardFileSize}</span>
                          )}
                          {displayFormat && displayFormat !== "UND" && (
                            <span className="dl-quality-badge">{displayFormat}</span>
                          )}
                          <div className="flex items-center justify-center w-[30px] h-[30px]">
                            {existing && (existing.status === "downloading" || existing.status === "queued") ? (
                              <button
                                className={`dl-btn ${existing.total === 'LIVE' ? '' : 'cancel'}`}
                                title={existing.status === 'queued' ? 'Cancel Queued' : (existing.total === 'LIVE' ? 'Finish Recording' : 'Cancel')}
                                onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: existing?.filePath, ...(existing.status === 'queued' ? { forceCancel: true } : {}) }); }}
                              >
                                <CircleStop className="h-5 w-5" />
                              </button>
                            ) : existing && existing.status === "complete" && !isYoutubeLive ? (
                              <button
                                className="dl-btn dl-re-dl-btn"
                                title="Downloaded — Click to download again"
                                onClick={startQualityDownload}
                              >
                                <CheckCircle2 className="h-4.5 w-4.5 text-green-400/70 dl-check-icon" />
                                <Download className="h-4.5 w-4.5 dl-redl-icon" />
                              </button>
                            ) : (
                              <button
                                className="dl-btn"
                                title="Download"
                                onClick={startQualityDownload}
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
                  const directExt = resolveDownloadExtension({
                    url: videoSrc || "",
                    streamFormat: format || "",
                    outputFormat: dlOutputFormat,
                    isAudioOnly: false,
                    isLive: isYoutubeLive,
                    recRemuxEnabled,
                    recOutputFormat,
                  });
                  const directDlId = buildDownloadVariantId({
                    baseId,
                    kind: "direct",
                    ext: directExt,
                  });
                  const ex = dlProgress[directDlId];
                  const startDirectDownload = (e: React.MouseEvent) => {
                    e.preventDefault(); e.stopPropagation();
                    const electron = getElectronApi();
                    if (!electron?.ipcRenderer || !videoSrc) return;
                    const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                    const fileName = `${safeTitle}.${directExt}`;
                    const metadata = { url: videoSrc, audioUrl: audioSrc || null, pageUrl: activeOnlineUrl, qualityLabel: "Default", outputFormat: dlOutputFormat, isLive: isYoutubeLive };
                    setDlProgress((prev) => ({ ...prev, [directDlId]: { percent: 0, speed: "", downloaded: "0 B", total: isYoutubeLive ? "LIVE" : "?", status: "downloading", fileName, label: "Default", format: directExt.toUpperCase(), startTime: Date.now(), ...metadata } }));
                    electron.ipcRenderer.send("start-download", { downloadId: directDlId, ...metadata, fileName, ...buildDownloadEngineOptions() });
                  };
                  const directCardSize = formatQualityCardSize({
                    existing: ex,
                    duration,
                    streamFileSize,
                  });
                  return (
                    <>
                      <div className="dl-item">
                        <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-white/70 truncate">{videoTitle || "Current video"}</span>

                            {ex?.status === "error" && <span className="text-[10px] text-red-500/90 flex items-center gap-1 flex-shrink-0 ml-1"><AlertCircle className="h-3 w-3" /> Failed</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          {directCardSize && (
                            <span className="text-[11px] font-mono text-white/50 tracking-tight flex-shrink-0">{directCardSize}</span>
                          )}
                          {(() => {
                            const directDisplayFormat = (dlOutputFormat === "mp4" || dlOutputFormat === "mkv") ? dlOutputFormat.toUpperCase() : format;
                            return directDisplayFormat && directDisplayFormat !== "UND" ? <span className="dl-quality-badge">{directDisplayFormat}</span> : null;
                          })()}
                          <div className="flex items-center justify-center w-[30px] h-[30px]">
                            {ex && (ex.status === "downloading" || ex.status === "queued") ? (
                              <button
                                className={`dl-btn ${ex?.total === 'LIVE' ? '' : 'cancel'}`}
                                title={ex.status === 'queued' ? 'Cancel Queued' : (ex?.total === 'LIVE' ? 'Finish Recording' : 'Cancel')}
                                onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: directDlId, filePath: ex?.filePath, ...(ex.status === 'queued' ? { forceCancel: true } : {}) }); }}
                              >
                                <CircleStop className="h-5 w-5" />
                              </button>
                            ) : ex?.status === "complete" && !isYoutubeLive ? (
                              <button
                                className="dl-btn dl-re-dl-btn"
                                title="Downloaded — Click to download again"
                                onClick={startDirectDownload}
                              >
                                <CheckCircle2 className="h-4.5 w-4.5 text-green-400/70 dl-check-icon" />
                                <Download className="h-4.5 w-4.5 dl-redl-icon" />
                              </button>
                            ) : (
                              <button className="dl-btn" title="Download" onClick={startDirectDownload}>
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
            </VerticalFadeScrollArea>
          )}

          {/* ── Audio tab ── */}
          {dlTab === "audio" && (
            <VerticalFadeScrollArea className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-5 px-2 py-4">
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
                        const dlId = buildDownloadVariantId({
                          baseId,
                          kind: "audio",
                          audioCodec: audioCodecPref,
                          audioBitrate: audioBitratePref,
                        });
                        const existing = dlProgress[dlId];

                        const startAudioDownload = (e: React.MouseEvent) => {
                          e.preventDefault(); e.stopPropagation();
                          const electron = getElectronApi();
                          if (!electron?.ipcRenderer) return;
                          const safeTitle = sanitizeDownloadStem(videoTitle, "video", 120);
                          const ext = audioCodecPref === 'aac' ? 'aac' : audioCodecPref === 'ac3' ? 'ac3' : audioCodecPref === 'eac3' ? 'eac3' : audioCodecPref;
                          const bitrateTag = audioBitratePref !== 'best' ? ` ${audioBitratePref}k` : '';
                          const fileName = `${safeTitle} [Audio${bitrateTag}].${ext}`;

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
                        };

                        if (existing && (existing.status === "downloading" || existing.status === "queued")) {
                          const audioDlSize = formatDownloadProgressSize(existing);
                          return (
                            <button
                              className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/15 text-white py-3 text-sm font-medium transition-colors border border-white/5"
                              onClick={(e) => { e.preventDefault(); e.stopPropagation(); getElectronApi()?.ipcRenderer?.send("cancel-download", { downloadId: dlId, filePath: existing?.filePath, ...(existing.status === 'queued' ? { forceCancel: true } : {}) }); }}
                            >
                              <CircleStop className="h-5 w-5" />
                              Cancel Download {audioDlSize ? `(${audioDlSize})` : `(${existing.percent}%)`}
                            </button>
                          );
                        }

                        if (existing && existing.status === "complete") {
                          const audioCompleteSize = formatDownloadProgressSize(existing);
                          return (
                            <button
                              className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/15 text-white py-3 text-sm font-medium transition-colors border border-white/5 cursor-pointer"
                              title="Click to download again"
                              onClick={startAudioDownload}
                            >
                              <CheckCircle2 className="h-5 w-5 text-green-400/80" />
                              Download Complete{audioCompleteSize ? ` (${audioCompleteSize})` : ""} — Download Again
                            </button>
                          );
                        }

                        const audioKbps = audioBitratePref === "best" ? 192 : Number(audioBitratePref) || 128;
                        const approxAudioBytes = duration && duration > 0 ? Math.round((audioKbps * 1000 * duration) / 8) : 0;
                        const approxAudioSize = approxAudioBytes > 0 ? formatByteSize(approxAudioBytes) : "";

                        return (
                          <button
                            className="w-full flex items-center justify-center gap-2 rounded-lg bg-white/10 hover:bg-white/15 text-white py-3 text-sm font-medium transition-colors border border-white/5 shadow-[0_0_15px_rgba(255,255,255,0.05)] hover:shadow-[0_0_20px_rgba(255,255,255,0.1)]"
                            onClick={startAudioDownload}
                          >
                            <Download className="h-5 w-5" />
                            Download Audio {approxAudioSize ? `(~${approxAudioSize})` : ""}
                          </button>
                        );
                      })()}
                    </div>
                  </>
                );
              })()}
            </VerticalFadeScrollArea>
          )}

          {/* ── Progress tab ── */}
          {dlTab === "progress" && (
            <VerticalFadeScrollArea className="dl-scroll-area w-[72%] mx-auto flex flex-col gap-2 pb-6">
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
                                  audioOnly: info.audioOnly,
                                  audioCodec: info.audioCodec,
                                  audioQuality: info.audioQuality,
                                  selectedAudioTrackIds: info.selectedAudioTrackIds,
                                  failurePolicy: dlMultiAudioPolicy || info.failurePolicy,
                                };
                                setDlProgress((prev) => ({ ...prev, [dlId]: { ...createDefaultDownloadInfo(prev[dlId]), status: "downloading" as const, partialFailure: false } }));
                                getElectronApi()?.ipcRenderer?.send("start-download", {
                                  downloadId: dlId,
                                  ...metadata,
                                  fileName: info.fileName,
                                  isResume: true,
                                  ...buildDownloadEngineOptions(info.outputFormat),
                                  failurePolicy: dlMultiAudioPolicy || info.failurePolicy,
                                });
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
                                <X className="h-5 w-5" />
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
                              Queued
                            </span>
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
                              (() => {
                                const sizeStr = formatDownloadProgressSize(info);
                                const parts = [sizeStr, info.format || ""].filter(Boolean);
                                return parts.join(" · ");
                              })()
                            ) : (
                              info.total === 'LIVE' ? (
                                info.downloaded && info.downloaded !== '0 B'
                                  ? `${info.downloaded} · ${info.speed}`
                                  : info.speed
                              ) : (() => {
                                const etaStr = getDisplayEta(info);
                                const sizeStr = formatDownloadProgressSize(info);
                                const parts = [sizeStr, info.speed, `${info.percent}%`];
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
            </VerticalFadeScrollArea>
          )}

          {/* ── Settings tab ── */}
          {dlTab === "settings" && (
            <VerticalFadeScrollArea className="dl-settings-group w-[76%] mx-auto dl-scroll-area pb-2" style={{ maxHeight: '360px' }}>

              {/* ── General Section ── */}
              <div className="dl-settings-section-label">General</div>

              <div className="dl-setting-row">
                <span className="dl-setting-label">Save Location</span>
                <div className="dl-save-path">
                  <Folder className="h-3.5 w-3.5 text-white/25 flex-shrink-0" />
                  <span className="dl-save-path-text"><bdi dir="ltr">{dlSavePath || "Default downloads folder"}</bdi></span>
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

              {(() => {
                const isMultiTrackAvailable = isYoutubeStream && !isYoutubeLive && eligibleDlAudioTracks.length > 1;
                const outputFormatState = resolveOutputFormatDisplayState({
                  outputFormat: dlOutputFormat,
                  isMultiTrackAvailable,
                  selectedAudioTrackCount: selectedDlAudioTrackIds.length,
                });
                const defaultDlAudioTrack = eligibleDlAudioTracks.find((t) => t.isOriginal) || eligibleDlAudioTracks[0] || null;
                return (
                  <div className="dl-setting-row">
                    <div className="dl-setting-header-row">
                      <span className="dl-setting-label">Output Format</span>
                      {outputFormatState.isOverriddenToMkv && (
                        <span className="dl-setting-effective-tag">
                          Active: MKV ({outputFormatState.trackCount} tracks)
                        </span>
                      )}
                    </div>
                    <div className="dl-segment-options">
                      {([["mp4", "MP4", "Universal (remuxes HLS/TS)"], ["mkv", "MKV", "Multi-audio & lossless multi-codec"], ["original", "Original", "Keep raw source stream"]] as const).map(([val, label, defaultDesc]) => {
                        const isSaved = dlOutputFormat === val;
                        const isEffective = outputFormatState.effectiveFormat === val;
                        const isSavedFallback = outputFormatState.isOverriddenToMkv && isSaved;
                        const desc = val === "mkv" && outputFormatState.isMultiLangActive
                          ? `Required for ${outputFormatState.trackCount} audio tracks`
                          : isSavedFallback
                            ? "Saved for single-track"
                            : defaultDesc;
                        return (
                          <button
                            key={val}
                            className={`dl-segment-option ${isEffective ? "active" : ""} ${isSavedFallback ? "saved-pref" : ""}`}
                            onClick={() => {
                              setDlOutputFormat(val);
                              localStorage.setItem("dl_output_format", val);
                              localStorage.setItem("pref_downloadOutputFormat", val);
                              window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadOutputFormat', value: val } }));
                            }}
                          >
                            <span className="dl-segment-option-label-row">
                              <span className="dl-segment-option-label">{label}</span>
                              {outputFormatState.isOverriddenToMkv && val === "mkv" && (
                                <span className="dl-segment-option-tag">Active</span>
                              )}
                              {isSavedFallback && (
                                <span className="dl-segment-option-tag muted">Single</span>
                              )}
                            </span>
                            <span className="dl-segment-option-desc">{desc}</span>
                          </button>
                        );
                      })}
                    </div>
                    {outputFormatState.isOverriddenToMkv && (
                      <div className="dl-format-override-note">
                        <span className="dl-format-override-text">
                          Multi-language ({outputFormatState.trackCount} tracks) always downloads in <strong>MKV</strong>. {dlOutputFormat.toUpperCase()} applies to single-track videos.
                        </span>
                        {defaultDlAudioTrack && (
                          <button
                            type="button"
                            className="dl-format-override-action"
                            onClick={() => setSelectedDlAudioTrackIds([defaultDlAudioTrack.id])}
                          >
                            Use Original ({dlOutputFormat.toUpperCase()})
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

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
                      localStorage.setItem("pref_downloadProxy", v);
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
                      const safeIdx = idx >= 0 ? idx : 4;
                      return (
                        <>
                          <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                            if (safeIdx > 0) {
                              const val = opts[safeIdx - 1];
                              setDlThreads(val);
                              localStorage.setItem("dl_threads", String(val));
                              localStorage.setItem("pref_downloadThreads", String(val));
                              window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadThreads', value: val } }));
                            }
                          }}>
                            <ChevronLeft className="h-3.5 w-3.5" />
                          </button>
                          <div key={dlThreads} className="dl-thread-value animate-thread">{dlThreads}</div>
                          <button className="dl-thread-nav" disabled={safeIdx >= opts.length - 1} onClick={() => {
                            if (safeIdx < opts.length - 1) {
                              const val = opts[safeIdx + 1];
                              setDlThreads(val);
                              localStorage.setItem("dl_threads", String(val));
                              localStorage.setItem("pref_downloadThreads", String(val));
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
                      localStorage.setItem("pref_downloadAdaptiveThreads", String(v));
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
                              localStorage.setItem("pref_downloadMaxRetries", String(val));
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
                              localStorage.setItem("pref_downloadMaxRetries", String(val));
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
                              localStorage.setItem("pref_downloadMemoryBudget", String(val));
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
                              localStorage.setItem("pref_downloadMemoryBudget", String(val));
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
                      const safeIdx = idx >= 0 ? idx : 2;
                      return (
                        <>
                          <button className="dl-thread-nav" disabled={safeIdx <= 0} onClick={() => {
                            if (safeIdx > 0) {
                              const val = opts[safeIdx - 1];
                              setDlWriteBuffer(val);
                              localStorage.setItem("dl_write_buffer", String(val));
                              localStorage.setItem("pref_downloadWriteBuffer", String(val));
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
                              localStorage.setItem("pref_downloadWriteBuffer", String(val));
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
                        localStorage.setItem("pref_downloadSpeedSmoothing", val);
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
                      localStorage.setItem("pref_recRemuxEnabled", String(v));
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
                          localStorage.setItem("pref_recOutputFormat", val);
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
                        localStorage.setItem("pref_recBitratePreset", val);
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
                      localStorage.setItem("pref_downloadDiskSpaceCheck", String(v));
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
                        localStorage.setItem("pref_downloadMultiAudioPolicy", val);
                        window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key: 'downloadMultiAudioPolicy', value: val } }));
                      }}
                    >
                      <span className="dl-segment-option-label">{label}</span>
                      <span className="dl-segment-option-desc">{desc}</span>
                    </button>
                  ))}
                </div>
              </div>

            </VerticalFadeScrollArea>
          )}

        </div>
      </div>
    </div>
  );
};
