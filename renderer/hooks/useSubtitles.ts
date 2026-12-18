import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import type { ChangeEvent, MutableRefObject, RefObject } from "react";
import type shaka from "shaka-player";
import JASSUB from "jassub";
import { getElectronApi } from "../electron-bridge";
import {
  shouldUseBlobWorker,
  normalizeAssContent,
  determineAssUpdateAction,
  buildJassubFontConfig,
  isHlsMuxStreamUrl,
} from "../playback-helpers";
import {
  sanitizeCueHtml,
  isAssSubtitleContent,
  parseSubtitles,
  type SubtitleCue,
  type SubtitleTrack,
} from "../subtitle-utils";
import {
  getRuntimeMediaProxyOrigin,
  setRuntimeMediaProxyOrigin,
  getRuntimeAssetUrl,
  preloadSystemFontUrls,
  buildAvailableFontsMap,
  resolveDetectedFontsToAvailableFonts,
  extractAssFontNames,
} from "../subtitles/ass-fonts";
import { normalizeSubtitleRenderQuality } from "../preferences/settings-utils";

export interface UseSubtitlesParams {
  videoRef: RefObject<HTMLVideoElement | null>;
  shakaRef: MutableRefObject<shaka.Player | null>;
  subtitleInputRef: RefObject<HTMLInputElement | null>;
  videoSrc: string;
  currentTime: number;
  isDemuxedLocalFile: boolean;
  currentLocalFilePath: string;
  currentLocalFilePathRef: MutableRefObject<string>;
  isRemoteRemuxRef: MutableRefObject<boolean>;
  remoteRemuxSeekOffsetRef: MutableRefObject<number>;
  hlsMuxSeekOffsetRef?: MutableRefObject<number>;
  defaultExtractedSubtitleUrlRef: MutableRefObject<string | null>;
  mediaProxyOrigin: string | null;
  setMediaProxyOrigin: (origin: string | null) => void;
  isLikelyLocalFilesystemPath: (rawPath: string) => boolean;
}

export function useSubtitles({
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
}: UseSubtitlesParams) {
  const [subtitles, setSubtitles] = useState<SubtitleCue[]>([]);
  const [subtitleDelay, setSubtitleDelay] = useState(() => {
    // Initialize from persisted subtitle sync offset preference (stored in ms, used in seconds)
    try {
      const raw = Number(localStorage.getItem("pref_subtitleSyncOffset"));
      return Number.isFinite(raw) ? raw / 1000 : 0;
    } catch {
      return 0;
    }
  });
  const subtitleDelayRef = useRef(subtitleDelay);
  subtitleDelayRef.current = subtitleDelay;

  const [subtitleRenderQuality, setSubtitleRenderQuality] = useState<number>(() => {
    try {
      return normalizeSubtitleRenderQuality(localStorage.getItem("pref_subtitleRenderQuality"));
    } catch {
      return 1.0;
    }
  });

  useEffect(() => {
    const onPrefChanged = (e: Event) => {
      const { key, value } = (e as CustomEvent)?.detail || {};
      if (key === "subtitleRenderQuality") {
        setSubtitleRenderQuality(normalizeSubtitleRenderQuality(value));
      }
    };
    window.addEventListener("pref_changed", onPrefChanged);
    return () => window.removeEventListener("pref_changed", onPrefChanged);
  }, []);

  const [embeddedSubtitleText, setEmbeddedSubtitleText] = useState<string>("");
  const nativeTextTrackFallbackRef = useRef(false);

  const [assMode, setAssMode] = useState(false);
  const assInstanceRef = useRef<JASSUB | null>(null);
  const assRenderedContentRef = useRef<string | null>(null);
  const assRenderedQualityRef = useRef<number | null>(null);
  const assWorkerBlobUrlRef = useRef<string | null>(null);
  const assOpChainRef = useRef<Promise<void>>(Promise.resolve());
  const assGenerationRef = useRef(0);
  const [assSubtitleContent, setAssSubtitleContent] = useState<string | null>(null);
  const assModeRef = useRef(false);
  const assSubtitleContentRef = useRef<string | null>(null);
  const previousAssVideoSrcRef = useRef<string | null>(null);

  const [caption, setCaption] = useState("Off");
  const [selectedSubtitleLabel, setSelectedSubtitleLabel] = useState("Off");
  const [selectedSubtitleId, setSelectedSubtitleId] = useState("off");
  const selectedSubtitleIdRef = useRef(selectedSubtitleId);
  useEffect(() => {
    selectedSubtitleIdRef.current = selectedSubtitleId;
  }, [selectedSubtitleId]);
  const [availableTextTracks, setAvailableTextTracks] = useState<SubtitleTrack[]>([]);

  const subtitleCacheRef = useRef<Map<number | string, { rawText: string; cues: SubtitleCue[]; isAss: boolean }>>(
    new Map()
  );
  const subtitleSessionRef = useRef(0);
  const inFlightSubFetchesRef = useRef<Map<string | number, Promise<any>>>(new Map());

  useEffect(() => {
    assModeRef.current = assMode;
  }, [assMode]);

  useEffect(() => {
    assSubtitleContentRef.current = assSubtitleContent;
  }, [assSubtitleContent]);

  const activeCue = useMemo(() => {
    if (caption === "Off" || !Array.isArray(subtitles)) return null;
    // All subtitle cues use absolute file timestamps.
    // currentTime = video.currentTime + seekOffset, which tracks absolute file position.
    const adjustedTime = currentTime - subtitleDelay;
    return subtitles.find((cue) => adjustedTime >= cue.start && adjustedTime <= cue.end) || null;
  }, [currentTime, subtitleDelay, subtitles, caption]);

  useEffect(() => {
    const inst = assInstanceRef.current;
    if (!inst) return;
    const pipeOffset = isRemoteRemuxRef.current
      ? remoteRemuxSeekOffsetRef.current
      : (isHlsMuxStreamUrl(videoSrc) ? (hlsMuxSeekOffsetRef?.current || 0) : 0);
    inst.timeOffset = -pipeOffset + subtitleDelay;
    const video = videoRef.current;
    if (video && video.paused && video.videoWidth > 0 && video.videoHeight > 0) {
      inst
        .manualRender(
          {
            expectedDisplayTime: performance.now(),
            mediaTime: video.currentTime || 0,
            width: video.videoWidth,
            height: video.videoHeight,
          },
          true
        )
        .catch(() => { });
    }
  }, [subtitleDelay, videoSrc, isRemoteRemuxRef, remoteRemuxSeekOffsetRef, hlsMuxSeekOffsetRef, videoRef]);

  const finalSubtitleText = useMemo(() => {
    if (caption !== "Off" && activeCue) return activeCue.text;
    if (
      caption !== "Off" &&
      caption !== "Custom" &&
      caption !== "Demux" &&
      nativeTextTrackFallbackRef.current &&
      embeddedSubtitleText
    ) {
      return sanitizeCueHtml(embeddedSubtitleText);
    }
    return "";
  }, [caption, activeCue, embeddedSubtitleText]);

  const disableEmbeddedTracks = useCallback(() => {
    const vid = videoRef.current as any;
    if (vid && vid.textTracks) {
      for (let i = 0; i < vid.textTracks.length; i++) {
        const track = vid.textTracks[i];
        if (track.kind === "subtitles" || track.kind === "captions") {
          track.mode = "disabled";
        }
      }
    }
  }, [videoRef]);

  const enqueueAssOp = useCallback((task: () => Promise<void>) => {
    const next = assOpChainRef.current.then(task, task);
    assOpChainRef.current = next.catch(() => { });
    return next;
  }, []);

  const disposeAssRendererImmediate = useCallback(async () => {
    assGenerationRef.current += 1;
    const instance = assInstanceRef.current;
    assInstanceRef.current = null;
    assRenderedContentRef.current = null;
    assRenderedQualityRef.current = null;
    if (instance) {
      try {
        await instance.destroy().catch(() => { });
        console.log("[ASS] JASSUB instance destroyed");
      } catch (error) {
        console.warn("[ASS] JASSUB destroy warning:", (error as any)?.message || error);
      }
    }
    if (assWorkerBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(assWorkerBlobUrlRef.current);
      } catch { }
      assWorkerBlobUrlRef.current = null;
    }
  }, []);

  const disposeAssRenderer = useCallback(() => {
    assGenerationRef.current += 1;
    void enqueueAssOp(async () => {
      const instance = assInstanceRef.current;
      assInstanceRef.current = null;
      assRenderedContentRef.current = null;
      if (instance) {
        try {
          await instance.destroy().catch(() => { });
          console.log("[ASS] JASSUB instance destroyed");
        } catch (error) {
          console.warn("[ASS] JASSUB destroy warning:", (error as any)?.message || error);
        }
      }
      if (assWorkerBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(assWorkerBlobUrlRef.current);
        } catch { }
        assWorkerBlobUrlRef.current = null;
      }
    });
  }, [enqueueAssOp]);

  const setAssSourceFromText = useCallback((text: string, sourceLabel: string) => {
    const normalizedText = normalizeAssContent(text);
    console.log(`[ASS] ${sourceLabel}`);
    console.log("[ASS] Mode ON");
    console.log("[ASS] Detected fonts from ASS:", extractAssFontNames(normalizedText));
    assSubtitleContentRef.current = normalizedText;
    assModeRef.current = true;
    setAssSubtitleContent((prev) => (prev === normalizedText ? prev : normalizedText));
    setAssMode((prev) => (prev ? prev : true));
  }, []);

  const disableAssMode = useCallback(() => {
    const hadAssState = !!(assModeRef.current || assSubtitleContentRef.current || assInstanceRef.current);
    if (hadAssState) {
      console.log("[ASS] Mode OFF");
    }
    disposeAssRenderer();
    assSubtitleContentRef.current = null;
    assModeRef.current = false;
    setAssSubtitleContent((prev) => (prev === null ? prev : null));
    setAssMode((prev) => (prev ? false : prev));
  }, [disposeAssRenderer]);

  const createJassubWorkerUrl = useCallback(
    async (httpWorkerUrl: string): Promise<{ workerUrl: string; blobUrlToRevoke: string | null }> => {
      if (!shouldUseBlobWorker(httpWorkerUrl, typeof window !== "undefined" ? window.location.origin : "")) {
        return { workerUrl: httpWorkerUrl, blobUrlToRevoke: null };
      }
      const resp = await fetch(httpWorkerUrl);
      if (!resp.ok) {
        throw new Error(`Failed to load JASSUB worker (${resp.status}) from ${httpWorkerUrl}`);
      }
      const workerCode = await resp.text();
      const blob = new Blob([workerCode], { type: "text/javascript" });
      const blobUrl = URL.createObjectURL(blob);
      return { workerUrl: blobUrl, blobUrlToRevoke: blobUrl };
    },
    []
  );

  const extractAssFonts = useCallback(async () => {
    const electron = getElectronApi();
    const filePath = currentLocalFilePathRef.current || currentLocalFilePath;
    if (!filePath || (!isDemuxedLocalFile && !isLikelyLocalFilesystemPath(filePath)) || !electron?.ipcRenderer?.invoke) {
      return [] as string[];
    }
    try {
      const extractedPaths = await electron.ipcRenderer.invoke("ass:extractFonts", filePath);
      if (Array.isArray(extractedPaths)) {
        const fontUrls = extractedPaths
          .filter((p): p is string => typeof p === "string" && !!p)
          .map((p) => p.trim())
          .filter(Boolean);
        console.log("[ASS] Extracted font URLs:", fontUrls);
        return fontUrls;
      }
    } catch (err) {
      console.warn("[ASS] Font extraction failed or not supported:", err);
    }
    return [] as string[];
  }, [isDemuxedLocalFile, currentLocalFilePath, currentLocalFilePathRef, isLikelyLocalFilesystemPath]);

  const waitForVideoLoaded = useCallback((video: HTMLVideoElement) => {
    return new Promise<void>((resolve) => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        resolve();
        return;
      }
      const cleanup = () => {
        clearTimeout(timer);
        video.removeEventListener("loadedmetadata", onMeta);
        video.removeEventListener("loadeddata", onMeta);
      };
      const onMeta = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          cleanup();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, 4000);
      video.addEventListener("loadedmetadata", onMeta);
      video.addEventListener("loadeddata", onMeta);
    });
  }, []);

  const disableAllNativeTextTracks = useCallback(() => {
    const vid = videoRef.current;
    if (!vid?.textTracks) return;
    for (let i = 0; i < vid.textTracks.length; i++) {
      const t = vid.textTracks[i];
      if (t.kind === "subtitles" || t.kind === "captions") {
        t.mode = "disabled";
      }
    }
  }, [videoRef]);

  const fetchAndCacheSubtitle = useCallback(
    async (track: SubtitleTrack) => {
      if (!track || !track.id) return null;
      const session = subtitleSessionRef.current;

      // Fast check: already in cache
      const existing =
        subtitleCacheRef.current.get(track.id) ||
        (track.source?.type === "demux" && track.source.trackIndex != null
          ? subtitleCacheRef.current.get(`demux-${track.source.trackIndex}`) ||
            subtitleCacheRef.current.get(track.source.trackIndex)
          : null);

      if (existing && (existing.rawText?.trim().length > 0 || (Array.isArray(existing.cues) && existing.cues.length > 0))) {
        return existing;
      }

      if (inFlightSubFetchesRef.current.has(track.id)) {
        return inFlightSubFetchesRef.current.get(track.id);
      }

      const fetchPromise = (async () => {
        try {
          let rawText = "";

          switch (track.source.type) {
            case "demux": {
              const electron = getElectronApi();
              if (!electron) throw new Error("Demux requires Electron");
              const subResult = await electron.ipcRenderer.invoke("demux:getSubtitles", track.source.trackIndex);
              rawText = subResult?.text || "";
              break;
            }

            case "extracted": {
              if (track.source.url) {
                let response = await fetch(track.source.url);
                if (!response.ok && response.status === 504) {
                  await new Promise((r) => setTimeout(r, 2000));
                  response = await fetch(track.source.url);
                }
                if (response.ok) {
                  rawText = await response.text();
                }
              }
              break;
            }

            case "custom": {
              rawText = track.source.rawText || "";
              break;
            }

            case "shaka":
            case "native": {
              return null;
            }
          }

          if (session !== subtitleSessionRef.current) return null;
          if (!rawText || rawText.trim().length === 0) return null;

          const isAss =
            track.format === "ASS" ||
            track.format === "SSA" ||
            (track.source.type === "extracted" && /\.(ass|ssa)(?:$|\?)/i.test(track.source.url)) ||
            isAssSubtitleContent(rawText);

          const cues = isAss ? [] : parseSubtitles(rawText);
          const cacheEntry = { rawText, cues, isAss };

          subtitleCacheRef.current.set(track.id, cacheEntry);
          if (track.source?.type === "demux" && track.source.trackIndex != null) {
            subtitleCacheRef.current.set(`demux-${track.source.trackIndex}`, cacheEntry);
            subtitleCacheRef.current.set(track.source.trackIndex, cacheEntry);
          }

          console.log(
            `[SUBTITLE-CACHE] Pre-cached subtitle track "${track.label}" (${isAss ? "ASS" : `${cues.length} cues`})`
          );

          // If user selected this track while it was fetching in background, display it immediately
          const currentSelectedId = selectedSubtitleIdRef.current;
          const isStillSelected =
            currentSelectedId === track.id ||
            (track.source?.type === "demux" &&
              (currentSelectedId === `demux-${track.source.trackIndex}` ||
                currentSelectedId === String(track.source.trackIndex)));

          if (isStillSelected && session === subtitleSessionRef.current) {
            console.log(`[SUBTITLE] User selected "${track.label}" during fetching — displaying now!`);
            if (isAss) {
              setAssSourceFromText(rawText, `Loaded: ${track.label}`);
            } else {
              setSubtitles(cues);
            }
          }

          return cacheEntry;
        } catch (err: any) {
          console.warn(`[SUBTITLE-FETCH] Failed fetching subtitle "${track.label}":`, err?.message || err);
          return null;
        } finally {
          inFlightSubFetchesRef.current.delete(track.id);
        }
      })();

      inFlightSubFetchesRef.current.set(track.id, fetchPromise);
      return fetchPromise;
    },
    [setAssSourceFromText]
  );

  const selectSubtitle = useCallback(
    async (track: SubtitleTrack | null) => {
      disableAssMode();
      disableEmbeddedTracks();
      disableAllNativeTextTracks();
      setSubtitles([]);
      setEmbeddedSubtitleText("");
      nativeTextTrackFallbackRef.current = false;

      if (!track) {
        selectedSubtitleIdRef.current = "off";
        setCaption("Off");
        setSelectedSubtitleLabel("Off");
        setSelectedSubtitleId("off");
        if (isDemuxedLocalFile) {
          const electron = getElectronApi();
          electron?.ipcRenderer?.invoke?.("demux:setTracks", { subtitleIndex: null }).catch(() => { });
        }
        return;
      }

      selectedSubtitleIdRef.current = track.id;
      setCaption(track.label);
      setSelectedSubtitleLabel(track.label);
      setSelectedSubtitleId(track.id);

      if (track.source?.type === "demux" && isDemuxedLocalFile) {
        const electron = getElectronApi();
        electron?.ipcRenderer?.invoke?.("demux:setTracks", { subtitleIndex: track.source.trackIndex }).catch(() => { });
      }

      // Fast path: already in cache -> instant display (0ms)!
      const cached =
        subtitleCacheRef.current.get(track.id) ||
        (track.source?.type === "demux" && track.source.trackIndex != null
          ? subtitleCacheRef.current.get(`demux-${track.source.trackIndex}`) ||
            subtitleCacheRef.current.get(track.source.trackIndex)
          : null);

      if (cached && (cached.rawText?.trim().length > 0 || (Array.isArray(cached.cues) && cached.cues.length > 0))) {
        if (cached.isAss) {
          setAssSourceFromText(cached.rawText, `Cached: ${track.label}`);
        } else {
          setSubtitles(cached.cues);
        }
        return;
      }

      // Shaka native text track handling
      if (track.source.type === "shaka") {
        const shakaPlayer = shakaRef.current as any;
        if (shakaPlayer && typeof shakaPlayer.getTextTracks === "function") {
          const shakaTrack = shakaPlayer
            .getTextTracks()
            ?.find((t: any) => String(t.id) === String((track.source as any).shakaTrackId));
          if (shakaTrack) {
            if (typeof shakaPlayer.selectTextTrack === "function") {
              shakaPlayer.selectTextTrack(shakaTrack);
            }
            if (typeof shakaPlayer.setTextTrackVisibility === "function") {
              shakaPlayer.setTextTrackVisibility(true);
            }
            nativeTextTrackFallbackRef.current = true;
            const sessionAtStart = subtitleSessionRef.current;
            await new Promise((r) => setTimeout(r, 400));
            if (sessionAtStart !== subtitleSessionRef.current) return;
            const vid = videoRef.current;
            if (vid?.textTracks) {
              for (let i = 0; i < vid.textTracks.length; i++) {
                const nativeTrack = vid.textTracks[i];
                if (nativeTrack.kind === "subtitles" || nativeTrack.kind === "captions") {
                  if (nativeTrack.cues && nativeTrack.cues.length > 0) {
                    const cues: SubtitleCue[] = [];
                    for (let j = 0; j < nativeTrack.cues.length; j++) {
                      const cue = nativeTrack.cues[j] as VTTCue;
                      cues.push({ start: cue.startTime, end: cue.endTime, text: sanitizeCueHtml(cue.text || "") });
                    }
                    if (cues.length > 0) {
                      setSubtitles(cues);
                      subtitleCacheRef.current.set(track.id, { rawText: "", cues, isAss: false });
                      nativeTrack.mode = "hidden";
                      nativeTextTrackFallbackRef.current = false;
                    }
                  }
                  break;
                }
              }
            }
          }
        }
        return;
      }

      if (track.source.type === "native") {
        const vid = videoRef.current;
        if (vid?.textTracks && vid.textTracks[track.source.trackIndex]) {
          vid.textTracks[track.source.trackIndex].mode = "hidden";
          nativeTextTrackFallbackRef.current = true;
        }
        return;
      }

      // Trigger silent background fetch (or attach to existing in-flight pre-fetch) without any screen spinner
      fetchAndCacheSubtitle(track).catch(() => { });
    },
    [
      disableAssMode,
      disableEmbeddedTracks,
      disableAllNativeTextTracks,
      isDemuxedLocalFile,
      setAssSourceFromText,
      fetchAndCacheSubtitle,
      shakaRef,
      videoRef,
    ]
  );

  const addCustomSubtitleTrack = useCallback(
    async (fileName: string, text: string) => {
      const isAssFile = /\.(ass|ssa)$/i.test(fileName) || isAssSubtitleContent(text);

      const newTrack: SubtitleTrack = {
        id: `custom:${fileName}`,
        label: fileName,
        badge: isAssFile ? "ASS" : "SUB",
        format: isAssFile ? "ASS" : "SUB",
        source: { type: "custom", rawText: text },
      };

      setAvailableTextTracks((prev) => {
        const next = prev.filter((t) => t.id !== newTrack.id);
        next.push(newTrack);
        return next;
      });

      await selectSubtitle(newTrack);
    },
    [selectSubtitle]
  );

  const openSubtitleFileDialog = useCallback(async () => {
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      try {
        const result = await electron.ipcRenderer.invoke("dialog:openFile", {
          title: "Select Subtitle File",
          pickerKey: "subtitle",
          filters: [
            { name: "Subtitle Files", extensions: ["srt", "vtt", "ass", "ssa", "sub"] },
            { name: "All Files", extensions: ["*"] },
          ],
        });
        if (!result?.path) return;
        const text = await electron.ipcRenderer.invoke("read-file-text", result.path);
        if (typeof text === "string" && text.length > 0) {
          const fileName = String(result.name || result.path.split(/[\\/]/).pop() || "Subtitle");
          await addCustomSubtitleTrack(fileName, text);
        }
        return;
      } catch (err) {
        console.error("[SUBTITLE-DIALOG] Error opening subtitle file dialog:", err);
      }
    }
    subtitleInputRef.current?.click();
  }, [addCustomSubtitleTrack, subtitleInputRef]);

  const handleCustomSubtitleLoad = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (event) => {
        const text = event.target?.result as string;
        await addCustomSubtitleTrack(file.name, text);
      };
      reader.readAsText(file);
      e.target.value = "";
    },
    [addCustomSubtitleTrack]
  );

  const preloadAllSubtitles = useCallback(
    (tracks: SubtitleTrack[]) => {
      if (!Array.isArray(tracks) || tracks.length === 0) return;
      const session = subtitleSessionRef.current;

      const fetchable = tracks.filter(
        (t) => t && t.id && t.source?.type !== "shaka" && t.source?.type !== "native"
      );
      if (fetchable.length === 0) return;

      (async () => {
        for (const track of fetchable) {
          if (session !== subtitleSessionRef.current) break;
          const cached =
            subtitleCacheRef.current.get(track.id) ||
            (track.source?.type === "demux" && track.source.trackIndex != null
              ? subtitleCacheRef.current.get(`demux-${track.source.trackIndex}`) ||
                subtitleCacheRef.current.get(track.source.trackIndex)
              : null);
          if (
            cached &&
            (cached.rawText?.trim().length > 0 || (Array.isArray(cached.cues) && cached.cues.length > 0))
          ) {
            continue;
          }
          await fetchAndCacheSubtitle(track);
        }
      })().catch(() => { });
    },
    [fetchAndCacheSubtitle]
  );

  useEffect(() => {
    if (availableTextTracks.length > 0) {
      preloadAllSubtitles(availableTextTracks);
    }
  }, [availableTextTracks, preloadAllSubtitles]);

  const pickPreferredExtractedSubtitle = useCallback(
    (items: SubtitleTrack[]) => {
      if (!Array.isArray(items) || items.length === 0) return null;
      const exactDefault = defaultExtractedSubtitleUrlRef.current
        ? items.find((sub) => sub.source.type === "extracted" && sub.source.url === defaultExtractedSubtitleUrlRef.current)
        : null;
      if (exactDefault) return exactDefault;
      const englishByLabel = items.find((sub) => /english|\ben\b/i.test(String(sub.label || "")));
      if (englishByLabel) return englishByLabel;
      const vttFirst = items.find(
        (sub) => sub.source.type === "extracted" && /\.vtt(?:$|\?)/i.test(String(sub.source.url || ""))
      );
      if (vttFirst) return vttFirst;
      return items[0] || null;
    },
    [defaultExtractedSubtitleUrlRef]
  );

  useEffect(() => {
    if (!assMode || !assSubtitleContent) return;
    const video = videoRef.current;
    if (!video) return;

    const myGeneration = ++assGenerationRef.current;
    let cancelled = false;

    const fallbackToCueOverlay = (normalizedText: string, reason: unknown) => {
      console.warn("[ASS] JASSUB unavailable, falling back to cue renderer:", reason);
      assModeRef.current = false;
      assSubtitleContentRef.current = null;
      setAssMode(false);
      const fallbackCues = parseSubtitles(normalizedText);
      if (fallbackCues.length > 0) {
        setSubtitles(fallbackCues);
      }
    };

    void enqueueAssOp(async () => {
      if (cancelled || myGeneration !== assGenerationRef.current) return;

      const normalizedText = normalizeAssContent(assSubtitleContent);
      const qualityChanged =
        assRenderedQualityRef.current !== null &&
        assRenderedQualityRef.current !== subtitleRenderQuality;
      const action = qualityChanged
        ? "recreate"
        : determineAssUpdateAction(
            assRenderedContentRef.current,
            normalizedText,
            !!assInstanceRef.current
          );

      if (action === "noop") return;

      if (action === "setTrack" && assInstanceRef.current) {
        try {
          console.log("[ASS] Updating track on existing JASSUB instance...");
          await assInstanceRef.current.ready;
          if (cancelled || myGeneration !== assGenerationRef.current) return;
          await assInstanceRef.current.renderer.setTrack(normalizedText);
          assRenderedContentRef.current = normalizedText;
          await assInstanceRef.current.resize(true).catch(() => { });
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            await assInstanceRef.current
              .manualRender(
                {
                  expectedDisplayTime: performance.now(),
                  mediaTime: video.currentTime || 0,
                  width: video.videoWidth,
                  height: video.videoHeight,
                },
                true
              )
              .catch(() => { });
          }
          return;
        } catch (err) {
          console.warn("[ASS] JASSUB setTrack failed, recreating instance:", err);
          const staleInst = assInstanceRef.current;
          assInstanceRef.current = null;
          assRenderedContentRef.current = null;
          if (staleInst) {
            await staleInst.destroy().catch(() => { });
          }
        }
      }

      if (assInstanceRef.current) {
        const staleInst = assInstanceRef.current;
        assInstanceRef.current = null;
        assRenderedContentRef.current = null;
        await staleInst.destroy().catch(() => { });
      }
      if (assWorkerBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(assWorkerBlobUrlRef.current);
        } catch { }
        assWorkerBlobUrlRef.current = null;
      }

      if (cancelled || myGeneration !== assGenerationRef.current) return;

      let localWorkerBlobUrl: string | null = null;
      let createdInstance: JASSUB | null = null;

      try {
        // Ensure Electron HTTP loopback proxy origin is known before constructing any asset/font URLs
        const electron = getElectronApi();
        if (!getRuntimeMediaProxyOrigin() && electron?.ipcRenderer?.invoke) {
          try {
            const origin = await electron.ipcRenderer.invoke("get-media-proxy-origin");
            if (origin) {
              setRuntimeMediaProxyOrigin(origin);
              setMediaProxyOrigin(origin);
            }
          } catch { }
        }
        if (cancelled || myGeneration !== assGenerationRef.current) return;

        // 1. Detect fonts used in ASS content & resolve system/bundled/MKV fonts
        const detectedAssFonts = extractAssFontNames(normalizedText);
        await preloadSystemFontUrls(detectedAssFonts);
        if (cancelled || myGeneration !== assGenerationRef.current) return;

        const extractedFonts = await extractAssFonts();
        if (cancelled || myGeneration !== assGenerationRef.current) return;

        const staticFontMap = buildAvailableFontsMap();
        const resolvedAvailableFonts = resolveDetectedFontsToAvailableFonts(detectedAssFonts, staticFontMap);
        const defaultWoffUrl = getRuntimeAssetUrl("ass/default.woff2");

        const { availableFonts, fonts, mappedCount, unmappedFonts } = buildJassubFontConfig({
          extractedFontUrls: extractedFonts,
          detectedAssFonts,
          resolvedAvailableFonts,
          defaultFontUrl: defaultWoffUrl,
          extraFontUrls: [
            getRuntimeAssetUrl("fonts/NotoSansJP-Regular.ttf"),
            getRuntimeAssetUrl("fonts/NotoSans-Regular.ttf"),
            getRuntimeAssetUrl("fonts/NotoSerif-Regular.ttf"),
            getRuntimeAssetUrl("fonts/NotoSansMono-Regular.ttf"),
            getRuntimeAssetUrl("fonts/arial.ttf"),
          ],
        });

        if (unmappedFonts.length > 0) {
          console.warn("[ASS] Unmapped fonts (using bundled CJK/Sans fallback):", unmappedFonts);
        } else {
          console.log(`[ASS] All ${mappedCount} detected fonts mapped cleanly.`);
        }

        // 2. Ensure <video> has positive intrinsic & layout box before JASSUB calls OffscreenCanvas / resize
        await waitForVideoLoaded(video);
        if (cancelled || myGeneration !== assGenerationRef.current) return;

        await new Promise<void>((resolve) => {
          let frames = 0;
          const check = () => {
            if (cancelled || myGeneration !== assGenerationRef.current) {
              resolve();
              return;
            }
            const rect = video.getBoundingClientRect();
            if ((video.videoWidth > 0 && video.videoHeight > 0 && rect.width > 0 && rect.height > 0) || frames >= 60) {
              resolve();
            } else {
              frames += 1;
              requestAnimationFrame(check);
            }
          };
          check();
        });
        if (cancelled || myGeneration !== assGenerationRef.current) return;

        if (video.videoWidth <= 0 || video.videoHeight <= 0 || video.clientWidth <= 0 || video.clientHeight <= 0) {
          throw new Error(
            `Video dimensions not ready (${video.videoWidth}x${video.videoHeight} in ${video.clientWidth}x${video.clientHeight})`
          );
        }

        const httpWorkerUrl = getRuntimeAssetUrl("ass/jassub-worker.js");
        const { workerUrl, blobUrlToRevoke } = await createJassubWorkerUrl(httpWorkerUrl);
        localWorkerBlobUrl = blobUrlToRevoke;
        if (cancelled || myGeneration !== assGenerationRef.current) {
          if (localWorkerBlobUrl) {
            try {
              URL.revokeObjectURL(localWorkerBlobUrl);
            } catch { }
          }
          return;
        }

        const prescaleFactor = subtitleRenderQuality;
        const initialTimeOffset = isRemoteRemuxRef.current
          ? -remoteRemuxSeekOffsetRef.current + subtitleDelayRef.current
          : subtitleDelayRef.current;

        createdInstance = new JASSUB({
          video,
          subContent: normalizedText,
          timeOffset: initialTimeOffset,
          workerUrl,
          wasmUrl: getRuntimeAssetUrl("ass/jassub-wasm-worker.wasm"),
          modernWasmUrl: getRuntimeAssetUrl("ass/jassub-wasm-worker-modern.wasm"),
          wasmWorkerUrl: getRuntimeAssetUrl("ass/jassub-wasm-worker.js"),
          modernWasmWorkerUrl: getRuntimeAssetUrl("ass/jassub-wasm-worker-modern.js"),
          availableFonts,
          fonts,
          defaultFont: "noto sans jp",
          queryFonts: "local",
          prescaleFactor,
          debug: false,
        });

        await createdInstance.ready;
        if (cancelled || myGeneration !== assGenerationRef.current) {
          await createdInstance.destroy().catch(() => { });
          if (localWorkerBlobUrl) {
            try {
              URL.revokeObjectURL(localWorkerBlobUrl);
            } catch { }
          }
          return;
        }

        assInstanceRef.current = createdInstance;
        assRenderedContentRef.current = normalizedText;
        assRenderedQualityRef.current = prescaleFactor;
        assWorkerBlobUrlRef.current = localWorkerBlobUrl;
        createdInstance.timeOffset = initialTimeOffset;
        await createdInstance.resize(true).catch(() => { });
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          await createdInstance
            .manualRender(
              {
                expectedDisplayTime: performance.now(),
                mediaTime: video.currentTime || 0,
                width: video.videoWidth,
                height: video.videoHeight,
              },
              true
            )
            .catch(() => { });
        }
        console.log("[ASS] JASSUB ready (prescale:", prescaleFactor, "fonts:", fonts.length, ")");
      } catch (err) {
        if (createdInstance) {
          await createdInstance.destroy().catch(() => { });
        }
        if (localWorkerBlobUrl) {
          try {
            URL.revokeObjectURL(localWorkerBlobUrl);
          } catch { }
        }
        if (!cancelled && myGeneration === assGenerationRef.current) {
          fallbackToCueOverlay(normalizedText, err);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    assMode,
    assSubtitleContent,
    subtitleRenderQuality,
    mediaProxyOrigin,
    enqueueAssOp,
    createJassubWorkerUrl,
    extractAssFonts,
    waitForVideoLoaded,
    videoRef,
    setMediaProxyOrigin,
    isRemoteRemuxRef,
    remoteRemuxSeekOffsetRef,
  ]);

  useEffect(() => {
    if (!videoSrc) return;
    if (previousAssVideoSrcRef.current && previousAssVideoSrcRef.current !== videoSrc) {
      if (assInstanceRef.current || assRenderedContentRef.current) {
        console.log("[ASS] Video changed -> cleanup");
        disposeAssRenderer();
      }
    }
    previousAssVideoSrcRef.current = videoSrc;
  }, [videoSrc, disposeAssRenderer]);

  useEffect(() => {
    return () => {
      console.log("[ASS] Component cleanup");
      void disposeAssRendererImmediate();
    };
  }, [disposeAssRendererImmediate]);

  const toggleCaptions = useCallback(async () => {
    const allTracks = availableTextTracks;
    if (allTracks.length === 0) return;

    if (selectedSubtitleId === "off") {
      const next = allTracks[0];
      await selectSubtitle(next);
    } else {
      const currentIdx = allTracks.findIndex((t) => t.id === selectedSubtitleId);
      if (currentIdx >= 0 && currentIdx < allTracks.length - 1) {
        const next = allTracks[currentIdx + 1];
        await selectSubtitle(next);
      } else {
        await selectSubtitle(null);
      }
    }
  }, [availableTextTracks, selectedSubtitleId, selectSubtitle]);

  const resetSubtitlesState = useCallback(() => {
    defaultExtractedSubtitleUrlRef.current = null;
    subtitleSessionRef.current += 1;
    inFlightSubFetchesRef.current.clear();
    subtitleCacheRef.current.clear();
    selectedSubtitleIdRef.current = "off";
    nativeTextTrackFallbackRef.current = false;
    previousAssVideoSrcRef.current = null;
    disableAssMode();
    disableEmbeddedTracks();
    setAvailableTextTracks([]);
    setSubtitles([]);
    setEmbeddedSubtitleText("");
    setCaption("Off");
    setSelectedSubtitleLabel("Off");
    setSelectedSubtitleId("off");
  }, [defaultExtractedSubtitleUrlRef, disableAssMode, disableEmbeddedTracks]);

  return {
    subtitles,
    setSubtitles,
    subtitleDelay,
    setSubtitleDelay,
    subtitleDelayRef,
    embeddedSubtitleText,
    setEmbeddedSubtitleText,
    nativeTextTrackFallbackRef,
    assMode,
    setAssMode,
    assInstanceRef,
    assSubtitleContent,
    setAssSubtitleContent,
    assModeRef,
    assSubtitleContentRef,
    subtitleCacheRef,
    subtitleSessionRef,
    inFlightSubFetchesRef,
    caption,
    setCaption,
    selectedSubtitleLabel,
    setSelectedSubtitleLabel,
    selectedSubtitleId,
    setSelectedSubtitleId,
    selectedSubtitleIdRef,
    availableTextTracks,
    setAvailableTextTracks,
    activeCue,
    finalSubtitleText,
    disableEmbeddedTracks,
    disposeAssRendererImmediate,
    disposeAssRenderer,
    setAssSourceFromText,
    disableAssMode,
    resetSubtitlesState,
    fetchAndCacheSubtitle,
    selectSubtitle,
    addCustomSubtitleTrack,
    openSubtitleFileDialog,
    handleCustomSubtitleLoad,
    preloadAllSubtitles,
    pickPreferredExtractedSubtitle,
    toggleCaptions,
  };
}
