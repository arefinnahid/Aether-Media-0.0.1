import { useState, useEffect, useCallback, useMemo } from "react";
import { getElectronApi } from "../electron-bridge";
import { createDefaultDownloadInfo, type DownloadInfo } from "../downloads/download-utils";

export interface DownloadEligibleAudioTrack {
  id: string;
  isDrc?: boolean;
  label?: string;
  title?: string | null;
}

export interface UseDownloadsParams<TTrack extends DownloadEligibleAudioTrack> {
  isYoutubeStream: boolean;
  availableAudioTracks: TTrack[];
  activeOnlineUrl: string | null;
}

export function useDownloads<TTrack extends DownloadEligibleAudioTrack>({
  isYoutubeStream,
  availableAudioTracks,
  activeOnlineUrl,
}: UseDownloadsParams<TTrack>) {
  // ── Download feature state ──
  const [isDownloadOpen, setIsDownloadOpen] = useState(false);
  const [dlTab, setDlTab] = useState<"links" | "audio" | "progress" | "settings">("links");
  const [dlSavePath, setDlSavePath] = useState(
    () => localStorage.getItem("dl_save_path") || localStorage.getItem("pref_downloadSavePath") || ""
  );
  const [dlOutputFormat, setDlOutputFormat] = useState<"mp4" | "mkv" | "original">(() => {
    const stored = localStorage.getItem("dl_output_format") || localStorage.getItem("pref_downloadOutputFormat");
    if (stored === "mp4" || stored === "mkv" || stored === "original") return stored;
    const legacyRec = localStorage.getItem("rec_output_format");
    if (legacyRec === "mp4" || legacyRec === "mkv") return legacyRec;
    return "mp4";
  });
  const [dlProgress, setDlProgress] = useState<Record<string, DownloadInfo>>({});
  const [dlThreads, setDlThreads] = useState(() => Number(localStorage.getItem("dl_threads")) || 16);
  const [dlProxy, setDlProxy] = useState(() => localStorage.getItem("dl_proxy") || "");
  const [dlMaxConcurrent, setDlMaxConcurrent] = useState(
    () => Number(localStorage.getItem("pref_maxConcurrentDownloads")) || 3
  );

  // ── Advanced download engine settings ──
  const [dlMemoryBudget, setDlMemoryBudget] = useState(() => Number(localStorage.getItem("dl_memory_budget")) || 64);
  const [dlMaxRetries, setDlMaxRetries] = useState(() => Number(localStorage.getItem("dl_max_retries")) || 10);
  const [dlSpeedSmoothing, setDlSpeedSmoothing] = useState<"smooth" | "balanced" | "responsive">(
    () => (localStorage.getItem("dl_speed_smoothing") as any) || "balanced"
  );
  const [dlWriteBuffer, setDlWriteBuffer] = useState(() => Number(localStorage.getItem("dl_write_buffer")) || 512);
  const [dlAdaptiveThreads, setDlAdaptiveThreads] = useState(
    () => localStorage.getItem("dl_adaptive_threads") !== "false"
  );
  const [dlDiskSpaceCheck, setDlDiskSpaceCheck] = useState(
    () => localStorage.getItem("dl_disk_space_check") !== "false"
  );
  const [dlMultiAudioPolicy, setDlMultiAudioPolicy] = useState<"pause_ask" | "skip_failed_dubs">(
    () => (localStorage.getItem("dl_multi_audio_policy") === "skip_failed_dubs" ? "skip_failed_dubs" : "pause_ask")
  );
  const [selectedDlAudioTrackIds, setSelectedDlAudioTrackIds] = useState<string[]>([]);
  const [isDlAudioExpanded, setIsDlAudioExpanded] = useState<boolean>(false);
  const [audioCodecPref, setAudioCodecPref] = useState(() => localStorage.getItem("dl_audio_codec") || "aac");
  const [audioBitratePref, setAudioBitratePref] = useState(() => localStorage.getItem("dl_audio_bitrate") || "best");

  // ── Live Recording settings ──
  const [recRemuxEnabled, setRecRemuxEnabled] = useState(() => localStorage.getItem("rec_remux_enabled") !== "false");
  const [recOutputFormat, setRecOutputFormat] = useState<"mp4" | "mkv" | "webm">(
    () => (localStorage.getItem("rec_output_format") as any) || "mp4"
  );
  const [recBitratePreset, setRecBitratePreset] = useState<"high" | "medium" | "low">(
    () => (localStorage.getItem("rec_bitrate_preset") as any) || "high"
  );

  const [deleteConfirm, setDeleteConfirm] = useState<{ dlId: string; filePath?: string } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem("dl_proxy", dlProxy);
      localStorage.setItem("pref_downloadProxy", dlProxy);
    } catch { }
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.send) {
      electron.ipcRenderer.send("set-downloader-proxy", dlProxy);
    }
  }, [dlProxy]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_output_format", dlOutputFormat);
      localStorage.setItem("pref_downloadOutputFormat", dlOutputFormat);
    } catch { }
  }, [dlOutputFormat]);

  // ── Persist download settings to localStorage across sessions ──
  useEffect(() => {
    if (dlSavePath) {
      try {
        localStorage.setItem("dl_save_path", dlSavePath);
        localStorage.setItem("pref_downloadSavePath", dlSavePath);
      } catch { }
    }
  }, [dlSavePath]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_threads", String(dlThreads));
    } catch { }
  }, [dlThreads]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_adaptive_threads", String(dlAdaptiveThreads));
    } catch { }
  }, [dlAdaptiveThreads]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_max_retries", String(dlMaxRetries));
    } catch { }
  }, [dlMaxRetries]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_memory_budget", String(dlMemoryBudget));
    } catch { }
  }, [dlMemoryBudget]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_write_buffer", String(dlWriteBuffer));
    } catch { }
  }, [dlWriteBuffer]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_speed_smoothing", dlSpeedSmoothing);
    } catch { }
  }, [dlSpeedSmoothing]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_disk_space_check", String(dlDiskSpaceCheck));
    } catch { }
  }, [dlDiskSpaceCheck]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_multi_audio_policy", dlMultiAudioPolicy);
    } catch { }
  }, [dlMultiAudioPolicy]);

  const buildDownloadEngineOptions = useCallback((overrideOutputFormat?: "mp4" | "mkv" | "original") => ({
    savePath: dlSavePath,
    outputFormat: overrideOutputFormat || dlOutputFormat,
    recRemuxEnabled,
    recOutputFormat,
    proxy: dlProxy,
    threads: dlThreads,
    maxRetries: dlMaxRetries,
    memoryBudget: dlMemoryBudget,
    speedSmoothing: dlSpeedSmoothing,
    writeBuffer: dlWriteBuffer,
    adaptiveThreads: dlAdaptiveThreads,
    diskSpaceCheck: dlDiskSpaceCheck,
  }), [
    dlSavePath,
    dlOutputFormat,
    recRemuxEnabled,
    recOutputFormat,
    dlProxy,
    dlThreads,
    dlMaxRetries,
    dlMemoryBudget,
    dlSpeedSmoothing,
    dlWriteBuffer,
    dlAdaptiveThreads,
    dlDiskSpaceCheck,
  ]);

  const eligibleDlAudioTracks = useMemo(() => {
    if (!isYoutubeStream) return [];
    return availableAudioTracks.filter(
      (t) => !t.isDrc && !/\bdrc\b/i.test(String(t.label || t.title || ""))
    );
  }, [isYoutubeStream, availableAudioTracks]);

  const dlTracksSignature = eligibleDlAudioTracks.map((t) => t.id).join("|");
  useEffect(() => {
    if (eligibleDlAudioTracks.length > 1) {
      setSelectedDlAudioTrackIds(eligibleDlAudioTracks.map((t) => t.id));
    } else {
      setSelectedDlAudioTrackIds([]);
    }
  }, [activeOnlineUrl, dlTracksSignature]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_audio_codec", audioCodecPref);
    } catch { }
  }, [audioCodecPref]);

  useEffect(() => {
    try {
      localStorage.setItem("dl_audio_bitrate", audioBitratePref);
    } catch { }
  }, [audioBitratePref]);

  // ── Initialize download folder & max concurrent downloads on mount ──
  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer) return;

    const maxDl = Number(localStorage.getItem("pref_maxConcurrentDownloads")) || 3;
    electron.ipcRenderer.send?.("set-max-concurrent-downloads", maxDl);

    const initDownloadPath = async () => {
      try {
        const saved = localStorage.getItem("dl_save_path") || localStorage.getItem("pref_downloadSavePath");
        if (saved) {
          setDlSavePath(saved);
        } else {
          const path = await electron.ipcRenderer.invoke("get-downloads-path");
          if (path) {
            setDlSavePath(path);
            try {
              localStorage.setItem("dl_save_path", path);
              localStorage.setItem("pref_downloadSavePath", path);
            } catch { }
          }
        }
      } catch { }
    };
    void initDownloadPath();
  }, []);

  // ── Listen for Settings Panel download/recording preference changes ──
  useEffect(() => {
    const onPrefChanged = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail) return;
      const { key, value } = detail;

      if (key === "downloadSavePath") {
        const pathVal = String(value || "");
        if (pathVal) {
          setDlSavePath(pathVal);
          try {
            localStorage.setItem("dl_save_path", pathVal);
          } catch { }
        }
      } else if (key === "downloadOutputFormat") {
        const fmtVal = value === "mkv" || value === "original" ? value : "mp4";
        setDlOutputFormat(fmtVal);
      } else if (key === "maxConcurrentDownloads") {
        const limit = Math.max(1, Math.min(10, Number(value) || 3));
        setDlMaxConcurrent(limit);
        const electron = getElectronApi();
        if (electron?.ipcRenderer?.send) {
          electron.ipcRenderer.send("set-max-concurrent-downloads", limit);
        }
      } else if (key === "downloadProxy") {
        setDlProxy(String(value || ""));
      } else if (key === "downloadThreads") {
        setDlThreads(Number(value) || 16);
      } else if (key === "downloadAdaptiveThreads") {
        setDlAdaptiveThreads(Boolean(value));
      } else if (key === "downloadMaxRetries") {
        setDlMaxRetries(Number(value) || 10);
      } else if (key === "downloadMemoryBudget") {
        setDlMemoryBudget(Number(value) || 64);
      } else if (key === "downloadWriteBuffer") {
        setDlWriteBuffer(Number(value) || 512);
      } else if (key === "downloadSpeedSmoothing") {
        setDlSpeedSmoothing(value as any);
      } else if (key === "downloadDiskSpaceCheck") {
        setDlDiskSpaceCheck(Boolean(value));
      } else if (key === "recRemuxEnabled") {
        setRecRemuxEnabled(Boolean(value));
      } else if (key === "recOutputFormat") {
        setRecOutputFormat(value as any);
      } else if (key === "recBitratePreset") {
        setRecBitratePreset(value as any);
      }
    };
    window.addEventListener("pref_changed", onPrefChanged);
    return () => window.removeEventListener("pref_changed", onPrefChanged);
  }, []);

  const handleRetryDownload = useCallback((downloadId: string) => {
    const electron = getElectronApi();
    const info = dlProgress[downloadId];
    if (!electron?.ipcRenderer || !info) return;

    if (!info.url && !info.pageUrl) {
      console.error("[RETRY] Cannot retry: Missing URL metadata", info);
      return;
    }

    setDlProgress((prev) => ({
      ...prev,
      [downloadId]: {
        ...createDefaultDownloadInfo(prev[downloadId]),
        percent: 0,
        speed: "",
        downloaded: "0 B",
        total: "?",
        status: "downloading",
        isMerging: false,
        partialFailure: false,
        failedTracks: undefined,
        errorMessage: undefined,
        startTime: Date.now(),
      },
    }));

    electron.ipcRenderer.send("start-download", {
      downloadId,
      url: info.url,
      audioUrl: info.audioUrl,
      pageUrl: info.pageUrl,
      qualityLabel: info.qualityLabel,
      format: info.format,
      fileName: info.fileName,
      isLive: info.isLive,
      selectedAudioTrackIds: info.selectedAudioTrackIds,
      failurePolicy: info.failurePolicy || dlMultiAudioPolicy,
      ...buildDownloadEngineOptions(info.outputFormat),
    });
  }, [dlProgress, dlMultiAudioPolicy, buildDownloadEngineOptions]);

  // ── Download IPC listeners ──
  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer) return;

    const handleDlProgress = (_event: any, data: any) => {
      const id = String(data?.downloadId || "");
      if (!id) return;
      setDlProgress((prev) => {
        const existing = prev[id];

        // Ignore progress events for downloads that are no longer active
        if (!existing) {
          const isQueued = data?.status === "queued";
          return {
            ...prev,
            [id]: {
              percent: isQueued ? 0 : Math.min(100, Math.max(0, Math.round(Number(data?.percent || 0)))),
              speed: isQueued ? "" : String(data?.speed || ""),
              downloaded: isQueued ? "0 B" : String(data?.downloaded || "0 B"),
              total: isQueued ? "Queued" : (data?.isLive ? "LIVE" : String(data?.total || "?")),
              status: isQueued ? ("queued" as const) : ("downloading" as const),
              fileName: String(data?.fileName || "download.mp4"),
              label: String(data?.label || ""),
              format: "MP4",
              url: "",
              audioUrl: null,
              pageUrl: null,
              qualityLabel: "",
              startTime: Date.now(),
              eta: isQueued ? "" : String(data?.eta || "").trim(),
            },
          };
        }
        if (existing.status === "paused" || existing.status === "error" || existing.status === "complete") {
          return prev;
        }

        const isQueued = data?.status === "queued";
        const newStatus = isQueued ? ("queued" as const) : ("downloading" as const);
        const newPercent = Math.min(100, Math.max(0, Math.round(Number(data?.percent || 0))));
        // Preserve LIVE state: once a download is marked as live, keep it live
        const isLiveDownload = data?.isLive || data?.total === "LIVE" || existing?.total === "LIVE";
        return {
          ...prev,
          [id]: {
            ...createDefaultDownloadInfo(existing),
            startTime: existing?.startTime || Date.now(),
            percent: isQueued ? 0 : (existing ? Math.max(existing.percent, newPercent) : newPercent),
            speed: isQueued ? "" : String(data?.speed || ""),
            downloaded: isQueued ? "0 B" : String(data?.downloaded || "0 B"),
            total: isQueued ? "Queued" : (isLiveDownload ? "LIVE" : String(data?.total || "?")),
            status: newStatus,
            isMerging: isQueued ? false : (existing?.isMerging || !!data.isMerging),
            fileName: existing?.fileName || String(data?.fileName || ""),
            label: existing?.label || "",
            eta: isQueued ? "" : (String(data?.eta || "").trim() || (existing as any)?.eta || ""),
          },
        };
      });
    };

    const handleDlComplete = (_event: any, data: any) => {
      const id = String(data?.downloadId || "");
      if (!id) return;
      setDlProgress((prev) => ({
        ...prev,
        [id]: {
          ...createDefaultDownloadInfo(prev[id]),
          percent: 100,
          status: "complete" as const,
          isMerging: false,
          partialFailure: false,
          failedTracks: undefined,
          format: data?.format ? String(data.format) : (prev[id]?.format || ""),
          completedTracks: Array.isArray(data?.completedTracks) ? data.completedTracks : prev[id]?.completedTracks,
          skippedTracks: Array.isArray(data?.skippedTracks) ? data.skippedTracks : [],
          fileName: String(data?.fileName || prev[id]?.fileName || ""),
          label: prev[id]?.label || "",
          filePath: data?.filePath || prev[id]?.filePath || "",
          // Show final file size if available (especially important for live recordings)
          downloaded: data?.size || prev[id]?.downloaded || "",
          total: data?.size || prev[id]?.total || "",
        },
      }));
    };

    const handleDlError = (_event: any, data: any) => {
      const id = String(data?.downloadId || "");
      if (!id) return;
      setDlProgress((prev) => ({
        ...prev,
        [id]: {
          ...createDefaultDownloadInfo(prev[id]),
          status: "error" as const,
          isMerging: false,
          errorMessage: String(data?.message || "Error"),
          fileName: String(data?.fileName || prev[id]?.fileName || ""),
          label: prev[id]?.label || "",
        },
      }));
    };

    const handleDlPaused = (_event: any, data: any) => {
      const id = String(data?.downloadId || "");
      if (!id) return;
      setDlProgress((prev) => ({
        ...prev,
        [id]: {
          ...createDefaultDownloadInfo(prev[id]),
          status: "paused" as const,
          isMerging: false,
          partialFailure: !!data?.partialFailure,
          failedTracks: Array.isArray(data?.failedTracks) ? data.failedTracks : undefined,
          completedTracks: Array.isArray(data?.completedTracks) ? data.completedTracks : prev[id]?.completedTracks,
          filePath: data?.filePath || prev[id]?.filePath,
          fileName: String(data?.fileName || prev[id]?.fileName || ""),
        },
      }));
    };

    const handleDlCancelled = (_event: any, data: any) => {
      const id = String(data?.downloadId || "");
      if (!id) return;
      setDlProgress((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    };

    electron.ipcRenderer.on("download-progress", handleDlProgress);
    electron.ipcRenderer.on("download-complete", handleDlComplete);
    electron.ipcRenderer.on("download-error", handleDlError);
    electron.ipcRenderer.on("download-paused", handleDlPaused);
    electron.ipcRenderer.on("download-cancelled", handleDlCancelled);

    return () => {
      electron.ipcRenderer.removeListener("download-progress", handleDlProgress);
      electron.ipcRenderer.removeListener("download-complete", handleDlComplete);
      electron.ipcRenderer.removeListener("download-error", handleDlError);
      electron.ipcRenderer.removeListener("download-paused", handleDlPaused);
      electron.ipcRenderer.removeListener("download-cancelled", handleDlCancelled);
    };
  }, []);

  return {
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
  };
}
