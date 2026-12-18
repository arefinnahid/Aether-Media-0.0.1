import React, { useEffect } from "react";
import type shaka from "shaka-player";
import { isEditableElement } from "../utils/player-core-utils";
import { isHlsMuxStreamUrl } from "../playback-helpers";
import { clampSeekStepSeconds } from "../preferences/settings-utils";

export interface UsePlayerKeyboardShortcutsParams {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  audioSrcRef: React.MutableRefObject<string | null>;
  shakaRef: React.MutableRefObject<shaka.Player | null>;
  isRemoteRemuxRef: React.MutableRefObject<boolean>;
  remoteRemuxSeekOffsetRef: React.MutableRefObject<number>;
  remoteRemuxDurationRef: React.MutableRefObject<number>;
  hlsMuxSeekOffsetRef?: React.MutableRefObject<number>;
  hlsMuxDurationRef?: React.MutableRefObject<number>;
  isAudioBufferingSeekRef: React.MutableRefObject<boolean>;
  bufferStallPlaybackRateRef: React.MutableRefObject<number | null>;
  playNextEntryRef: React.MutableRefObject<() => void>;
  playPrevEntryRef: React.MutableRefObject<() => void>;
  videoSrc: string;
  isMuted: boolean;
  volume: number;
  playbackSpeed: number;
  duration: number;
  isSettingsOpen: boolean;
  isEncoderOpen: boolean;
  isDownloadOpen: boolean;
  isLoaderOpen: boolean;
  isMediaDetailsOpen: boolean;
  isFullscreen: boolean;
  isPrefsOpen: boolean;
  selectedSubtitleId: string;
  availableAudioTracks: Array<{ id: string; label: string; index: number }>;
  selectedAudioTrackId: string;
  audioTrack: string;
  chapters: any[];
  parts: any[];
  setLoaderTab: React.Dispatch<React.SetStateAction<"online" | "local" | "playlist">>;
  setLoaderOnlyPlaylist: React.Dispatch<React.SetStateAction<boolean>>;
  setIsLoaderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsDownloadOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsEncoderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsMediaDetailsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsPrefsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSubtitleDelay: React.Dispatch<React.SetStateAction<number>>;
  setIsOnlineLoading: React.Dispatch<React.SetStateAction<boolean>>;
  toggleFullscreen: () => void | Promise<void>;
  toggleMute: () => void;
  toggleCaptions: () => void | Promise<void>;
  handleAudioTrackChange: (index: number, label: string) => void | Promise<void>;
  changeSpeed: (speed: number) => void;
  applyVolume: (vol: number) => void;
  handlePlayPause: () => void;
  togglePip: () => void | Promise<void>;
  performRemoteRemuxSeek: (targetSeconds: number) => void;
  performHlsMuxSeek?: (targetSeconds: number) => void;
  triggerRipple: (side: "left" | "right") => void;
  showStatus: (icon: string, text?: string) => void;
  goToNextChapter: () => void;
  goToPrevChapter: () => void;
  goToNextPart: () => void;
  goToPrevPart: () => void;
  openLocalFileDialog: () => void | Promise<void>;
}

export function createPlayerKeyDownHandler(params: UsePlayerKeyboardShortcutsParams) {
  const {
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
    availableAudioTracks,
    selectedAudioTrackId,
    audioTrack,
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
  } = params;

  return (e: KeyboardEvent) => {
    const k = e.key.toLowerCase();

    // ── Modifier shortcuts (Ctrl/Cmd + key) ──
    if (e.ctrlKey || e.metaKey) {
      if (k === "o") {
        e.preventDefault();
        setLoaderTab("local");
        setLoaderOnlyPlaylist(false);
        setIsLoaderOpen(true);
        return;
      }
      if (k === "d") {
        e.preventDefault();
        setIsDownloadOpen(prev => !prev);
        return;
      }
      if (k === "e") {
        e.preventDefault();
        setIsEncoderOpen(prev => !prev);
        return;
      }
      if (k === "i" && !e.shiftKey) {
        e.preventDefault();
        setIsMediaDetailsOpen(prev => !prev);
        return;
      }
      if (e.shiftKey && k === "s") {
        e.preventDefault();
        setIsSettingsOpen(prev => !prev);
        return;
      }
      if (k === ",") {
        e.preventDefault();
        setIsPrefsOpen(prev => !prev);
        return;
      }
      return;
    }

    // ── Escape: close panels in priority order, then exit fullscreen ──
    if (k === "escape") {
      if (isPrefsOpen) { setIsPrefsOpen(false); return; }
      if (isSettingsOpen) { setIsSettingsOpen(false); return; }
      if (isEncoderOpen) { setIsEncoderOpen(false); return; }
      if (isDownloadOpen) { setIsDownloadOpen(false); return; }
      if (isLoaderOpen) { setIsLoaderOpen(false); return; }
      if (isMediaDetailsOpen) { setIsMediaDetailsOpen(false); return; }
      if (isFullscreen) { void toggleFullscreen(); return; }
      return;
    }

    if (e.altKey) return;
    if (isEditableElement((typeof document !== "undefined" ? document.activeElement : null) as HTMLElement | null)) return;

    const isShortcut = [" ", "k", "f", "i", "m", "arrowup", "arrowdown", "arrowleft", "arrowright", "l", "j", "g", "h", "v", "a", "backspace", ".", ",", "n", "p"].includes(k)
      || (!isNaN(Number(k)) && e.code.startsWith("Digit"))
      || (e.shiftKey && (e.key === ">" || e.key === "<" || e.key === "." || e.key === ","));

    if (isShortcut && typeof document !== "undefined" && typeof HTMLElement !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    // ── Subtitle delay ──
    const persistSubtitleDelayMs = (nextSeconds: number) => {
      const ms = Math.round(nextSeconds * 1000);
      try {
        if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
          localStorage.setItem("pref_subtitleSyncOffset", String(ms));
        }
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
          window.dispatchEvent(new CustomEvent("pref_changed", { detail: { key: "subtitleSyncOffset", value: ms } }));
        }
      } catch { }
    };

    if (k === "g") {
      setSubtitleDelay(prev => {
        const next = Math.round((prev - 0.25) * 1000) / 1000;
        showStatus("sub-delay-left", `Sub Delay: ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
        persistSubtitleDelayMs(next);
        return next;
      });
      return;
    }

    if (k === "h") {
      setSubtitleDelay(prev => {
        const next = Math.round((prev + 0.25) * 1000) / 1000;
        showStatus("sub-delay-right", `Sub Delay: ${next > 0 ? '+' : ''}${next.toFixed(2)}s`);
        persistSubtitleDelayMs(next);
        return next;
      });
      return;
    }

    // ── Fullscreen ──
    if (k === "f") {
      void toggleFullscreen();
      return;
    }

    // ── Mute ──
    if (k === "m") {
      toggleMute();
      showStatus(isMuted ? "volume-2" : "volume-x");
      return;
    }

    // ── Cycle subtitle tracks (V) ──
    if (k === "v") {
      void toggleCaptions();
      return;
    }

    // ── Cycle audio tracks (A) ──
    if (k === "a") {
      if (availableAudioTracks.length > 1) {
        const currentIdx = availableAudioTracks.findIndex(t => String(t.id) === selectedAudioTrackId || t.label === audioTrack);
        const nextIdx = (currentIdx + 1) % availableAudioTracks.length;
        const nextTrack = availableAudioTracks[nextIdx];
        void handleAudioTrackChange(nextTrack.index, nextTrack.label);
      }
      return;
    }

    // ── Reset playback speed (Backspace) ──
    if (k === "backspace") {
      e.preventDefault();
      changeSpeed(1);
      showStatus("gauge", "1x");
      return;
    }

    // ── Volume Up/Down ──
    if (k === "arrowup") {
      e.preventDefault();
      const baseVolume = isMuted ? 0 : volume;
      const newVol = Math.min(1, baseVolume + 0.05);
      applyVolume(newVol);
      showStatus(newVol > 0.5 ? "volume-2" : "volume-1", Math.round(newVol * 100) + "%");
      return;
    }

    if (k === "arrowdown") {
      e.preventDefault();
      const baseVolume = isMuted ? 0 : volume;
      const newVol = Math.max(0, baseVolume - 0.05);
      applyVolume(newVol);
      showStatus(
        newVol === 0 ? "volume-x" : newVol > 0.5 ? "volume-2" : "volume-1",
        Math.round(newVol * 100) + "%"
      );
      return;
    }

    const video = videoRef.current;
    if (!video || !videoSrc) return;

    // ── Play/Pause ──
    if (k === " " || k === "k") {
      e.preventDefault();
      handlePlayPause();

      // ── Picture-in-Picture ──
    } else if (k === "i") {
      void togglePip();

      // ── Seek: Shift+Arrow = 30s, plain Arrow/J/L = 5s ──
    } else if (e.shiftKey && k === "arrowright") {
      e.preventDefault();
      if (isRemoteRemuxRef.current) {
        const newTime = Math.min((video.currentTime + remoteRemuxSeekOffsetRef.current) + 30, remoteRemuxDurationRef.current);
        performRemoteRemuxSeek(newTime);
      } else {
        video.currentTime += 30;
      }
      triggerRipple("right");
      showStatus("fast-forward", "+30s");

    } else if (e.shiftKey && k === "arrowleft") {
      e.preventDefault();
      if (isRemoteRemuxRef.current) {
        const newTime = Math.max((video.currentTime + remoteRemuxSeekOffsetRef.current) - 30, 0);
        performRemoteRemuxSeek(newTime);
      } else {
        video.currentTime -= 30;
      }
      triggerRipple("left");
      showStatus("rewind", "-30s");

    } else if (k === "arrowright" || k === "l") {
      const step = clampSeekStepSeconds(localStorage.getItem("pref_seekStep"));
      const isHlsMux = !isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoSrc);
      if (isRemoteRemuxRef.current) {
        const newTime = Math.min((video.currentTime + remoteRemuxSeekOffsetRef.current) + step, remoteRemuxDurationRef.current);
        performRemoteRemuxSeek(newTime);
      } else if (isHlsMux && performHlsMuxSeek) {
        const muxDur = hlsMuxDurationRef?.current || duration || 0;
        const base = (video.currentTime || 0) + (hlsMuxSeekOffsetRef?.current || 0);
        const newTime = muxDur > 0 ? Math.min(base + step, Math.max(0, muxDur - 0.5)) : base + step;
        performHlsMuxSeek(newTime);
      } else {
        video.currentTime += step;
        if (audioRef.current && audioSrcRef.current) {
          isAudioBufferingSeekRef.current = true;
          audioRef.current.currentTime = video.currentTime;
          if (!video.paused && !video.ended && !shakaRef.current) {
            if (bufferStallPlaybackRateRef.current === null) {
              bufferStallPlaybackRateRef.current = video.playbackRate || 1;
              video.playbackRate = 0;
              setIsOnlineLoading(true);
            }
          }
        }
      }
      triggerRipple("right");
    } else if (k === "arrowleft" || k === "j") {
      const step = clampSeekStepSeconds(localStorage.getItem("pref_seekStep"));
      const isHlsMux = !isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoSrc);
      if (isRemoteRemuxRef.current) {
        const newTime = Math.max((video.currentTime + remoteRemuxSeekOffsetRef.current) - step, 0);
        performRemoteRemuxSeek(newTime);
      } else if (isHlsMux && performHlsMuxSeek) {
        const base = (video.currentTime || 0) + (hlsMuxSeekOffsetRef?.current || 0);
        performHlsMuxSeek(Math.max(base - step, 0));
      } else {
        video.currentTime -= step;
        if (audioRef.current && audioSrcRef.current) {
          isAudioBufferingSeekRef.current = true;
          audioRef.current.currentTime = video.currentTime;
          if (!video.paused && !video.ended && !shakaRef.current) {
            if (bufferStallPlaybackRateRef.current === null) {
              bufferStallPlaybackRateRef.current = video.playbackRate || 1;
              video.playbackRate = 0;
              setIsOnlineLoading(true);
            }
          }
        }
      }
      triggerRipple("left");

      // ── Frame stepping (when paused): . = forward, , = back ──
    } else if (!e.shiftKey && (e.key === "." || k === ".")) {
      if (video.paused) {
        e.preventDefault();
        const frameTime = 1 / 30;  // assume 30fps
        video.currentTime = Math.min(video.currentTime + frameTime, video.duration);
        showStatus("skip-forward", "Frame ->");
      }
    } else if (!e.shiftKey && (e.key === "," || k === ",")) {
      if (video.paused) {
        e.preventDefault();
        const frameTime = 1 / 30;
        video.currentTime = Math.max(video.currentTime - frameTime, 0);
        showStatus("skip-back", "Frame");
      }

      // ── Number keys: jump to percentage ──
    } else if (!isNaN(Number(k)) && e.code.startsWith("Digit")) {
      const isHlsMux = !isRemoteRemuxRef.current && isHlsMuxStreamUrl(videoSrc);
      const targetDur = isRemoteRemuxRef.current
        ? remoteRemuxDurationRef.current
        : (isHlsMux && (hlsMuxDurationRef?.current || 0) > 0 ? (hlsMuxDurationRef?.current || 0) : (duration || 0));
      const targetTime = (parseInt(k) / 10) * targetDur;
      if (isRemoteRemuxRef.current) {
        performRemoteRemuxSeek(targetTime);
      } else if (isHlsMux && performHlsMuxSeek && targetDur > 0) {
        performHlsMuxSeek(targetTime);
      } else {
        video.currentTime = targetTime;
      }
      showStatus("play", k + "0%");

    } else if (k === "pageup" || k === "pagedown") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        k === "pageup" ? goToPrevPart() : goToNextPart();
        showStatus(k === "pageup" ? "skip-back" : "skip-forward", k === "pageup" ? "Previous Part" : "Next Part");
      } else {
        k === "pageup" ? goToPrevChapter() : goToNextChapter();
        showStatus(k === "pageup" ? "skip-back" : "skip-forward", k === "pageup" ? "Previous Chapter" : "Next Chapter");
      }

      // ── Speed up/down (Shift + > / <) ──
    } else if (e.shiftKey && (e.key === ">" || e.key === ".")) {
      const newSpeed = Math.min(5, playbackSpeed + 0.25);
      changeSpeed(newSpeed);
      showStatus("gauge", newSpeed + "x");
    } else if (e.shiftKey && (e.key === "<" || e.key === ",")) {
      const newSpeed = Math.max(0.25, playbackSpeed - 0.25);
      changeSpeed(newSpeed);
      showStatus("gauge", newSpeed + "x");

      // ── Next / Previous in queue (N / P) ──
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && k === "n") {
      e.preventDefault();
      playNextEntryRef.current();
      showStatus("skip-forward", "Next");
    } else if (!e.ctrlKey && !e.metaKey && !e.altKey && k === "p") {
      e.preventDefault();
      playPrevEntryRef.current();
      showStatus("skip-back", "Previous");
    }
  };
}

export function usePlayerKeyboardShortcuts(params: UsePlayerKeyboardShortcutsParams) {
  useEffect(() => {
    const handleKeyDown = createPlayerKeyDownHandler(params);
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    params.isMuted,
    params.volume,
    params.playbackSpeed,
    params.duration,
    params.handlePlayPause,
    params.applyVolume,
    params.videoSrc,
    params.isSettingsOpen,
    params.isEncoderOpen,
    params.isDownloadOpen,
    params.isLoaderOpen,
    params.isMediaDetailsOpen,
    params.isFullscreen,
    params.toggleCaptions,
    params.selectedSubtitleId,
    params.availableAudioTracks,
    params.selectedAudioTrackId,
    params.audioTrack,
    params.chapters,
    params.parts,
    params.goToNextChapter,
    params.goToPrevChapter,
    params.goToNextPart,
    params.goToPrevPart,
    params.openLocalFileDialog,
    params.performHlsMuxSeek,
  ]);
}
