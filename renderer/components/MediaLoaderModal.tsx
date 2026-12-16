import React from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Plus,
  ChevronDown,
} from "../icons";
import { CustomSelect } from "../custom-select";
import { VerticalFadeScrollArea, LoaderCircleIcon } from "./PlayerPrimitives";
import { PlaylistView, type PlaylistViewProps } from "./PlaylistView";
import { getElectronApi } from "../electron-bridge";
import { parseM3U } from "../utils/m3u-parser";
import { isM3uPlaylistText } from "../playlist-manager";
import type { Playlist } from "../types/media";
import type { DrmScheme } from "../playback/drm-config";

export interface MediaLoaderModalProps {
  isOpen: boolean;
  onClose: () => void;
  loaderTab: "local" | "online" | "playlist";
  setLoaderTab: (tab: "local" | "online" | "playlist") => void;
  loaderOnlyPlaylist: boolean;
  setLoaderOnlyPlaylist: (val: boolean) => void;
  activePlaylistId: string | null;
  setActivePlaylistId: (id: string | null) => void;

  // Local tab
  localPathInput: string;
  setLocalPathInput: (path: string) => void;
  localPathInputRef: React.RefObject<HTMLInputElement | null>;
  openLocalFileDialog: () => Promise<void> | void;
  loadLocalFileSource: (params: { fileName: string; filePath: string; file: File | null }) => Promise<void>;
  authorizeUserLocalPath: (path: string) => Promise<any>;
  playlists: Playlist[];
  persistPlaylists: (pls: Playlist[]) => void;

  // Online tab
  urlInput: string;
  setUrlInput: (url: string) => void;
  urlInputRef: React.RefObject<HTMLInputElement | null>;
  refererInput: string;
  setRefererInput: (val: string) => void;
  advancedStreamOpen: boolean;
  setAdvancedStreamOpen: React.Dispatch<React.SetStateAction<boolean>>;
  cookieInput: string;
  setCookieInput: (val: string) => void;
  originInput: string;
  setOriginInput: (val: string) => void;
  userAgentPreset: string;
  setUserAgentPreset: (val: string) => void;
  drmScheme: DrmScheme;
  setDrmScheme: (val: DrmScheme) => void;
  clearKeyInput: string;
  setClearKeyInput: (val: string) => void;
  drmLicenseUrl: string;
  setDrmLicenseUrl: (val: string) => void;
  isProbingUrl: boolean;
  submitUrlInput: () => Promise<void> | void;

  // Playlist view props
  playlistProps: Omit<PlaylistViewProps, "onCloseLoader" | "playlists" | "activePlaylistId" | "setActivePlaylistId">;
}

export const MediaLoaderModal: React.FC<MediaLoaderModalProps> = ({
  isOpen,
  onClose,
  loaderTab,
  setLoaderTab,
  loaderOnlyPlaylist,
  setLoaderOnlyPlaylist,
  activePlaylistId,
  setActivePlaylistId,

  localPathInput,
  setLocalPathInput,
  localPathInputRef,
  openLocalFileDialog,
  loadLocalFileSource,
  authorizeUserLocalPath,
  playlists,
  persistPlaylists,

  urlInput,
  setUrlInput,
  urlInputRef,
  refererInput,
  setRefererInput,
  advancedStreamOpen,
  setAdvancedStreamOpen,
  cookieInput,
  setCookieInput,
  originInput,
  setOriginInput,
  userAgentPreset,
  setUserAgentPreset,
  drmScheme,
  setDrmScheme,
  clearKeyInput,
  setClearKeyInput,
  drmLicenseUrl,
  setDrmLicenseUrl,
  isProbingUrl,
  submitUrlInput,

  playlistProps,
}) => {
  const handleLocalPathSubmit = async (rawPath: string) => {
    if (!rawPath.trim()) return;
    const p = rawPath.trim().replace(/^["']|["']$/g, '');
    const ext = p.toLowerCase().slice(p.lastIndexOf('.'));
    onClose();
    setLocalPathInput('');
    if (ext === '.m3u' || ext === '.m3u8') {
      try {
        const electronApi = getElectronApi();
        if (electronApi) {
          await authorizeUserLocalPath(p);
        }
        const text = electronApi?.ipcRenderer?.invoke
          ? await electronApi.ipcRenderer.invoke('read-file-text', p)
          : null;
        if (text && isM3uPlaylistText(text, p)) {
          const name = p.replace(/\\/g, '/').split('/').pop()?.replace(/\.(m3u8?|m3u)$/i, '') || 'Local Playlist';
          const { entries, groups } = parseM3U(text, name);
          const pl: Playlist = {
            id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name,
            source: 'local',
            sourceUrl: p,
            entries,
            groups,
            lastUpdated: Date.now(),
            autoRefresh: false
          };
          persistPlaylists([...playlists, pl]);
          setActivePlaylistId(pl.id);
          setLoaderTab('playlist');
          setLoaderOnlyPlaylist(false);
          return;
        }
      } catch (err) {
        console.error('[PLAYLIST] paste-path M3U parse failed', err);
      }
    }
    const fileName = p.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Local Video';
    await loadLocalFileSource({ fileName, filePath: p, file: null });
  };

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
        className={`glass-panel app-modal-window relative z-10 mx-4 flex transform flex-col p-6 shadow-xl shadow-black/20 transition-all duration-300 ease-out ${
          isOpen ? "scale-100 opacity-100" : "scale-95 opacity-0"
        }`}
      >
        {/* ── Animated Header and Tabs ── */}
        <div
          className={`flex flex-col transition-all duration-500 ease-[cubic-bezier(0.4,0,0.2,1)] overflow-hidden origin-top ${
            loaderTab === "playlist" && activePlaylistId
              ? "max-h-0 opacity-0 transform -translate-y-4 pointer-events-none mb-0 gap-0"
              : `max-h-[150px] opacity-100 transform translate-y-0 ${
                  loaderOnlyPlaylist ? "mb-4 gap-4" : "mb-6 gap-6"
                }`
          }`}
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <h3 className="text-lg font-medium text-white/80">
              {loaderOnlyPlaylist ? "Playlists" : "Open Media"}
            </h3>
            <button
              onClick={onClose}
              className="rounded-full p-1 text-white/40 transition-colors hover:bg-white/5 hover:text-white/80"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {!loaderOnlyPlaylist && (
            <div
              className="dl-tabs"
              ref={(el) => {
                if (!el) return;
                const activeBtn = el.querySelector(".dl-tab.active") as HTMLElement;
                const indicator = el.querySelector(".dl-tab-indicator") as HTMLElement;
                if (activeBtn && indicator) {
                  indicator.style.left = `${activeBtn.offsetLeft}px`;
                  indicator.style.width = `${activeBtn.offsetWidth}px`;
                }
              }}
            >
              <button
                className={`dl-tab ${loaderTab === "local" ? "active" : ""}`}
                onClick={() => setLoaderTab("local")}
              >
                Local Media
              </button>
              <button
                className={`dl-tab ${loaderTab === "online" ? "active" : ""}`}
                onClick={() => setLoaderTab("online")}
              >
                Online Stream
              </button>
              <button
                className={`dl-tab ${loaderTab === "playlist" ? "active" : ""}`}
                onClick={() => {
                  setLoaderTab("playlist");
                  playlistProps.setPlImportMode(false);
                }}
              >
                Playlist
              </button>
              <div className="dl-tab-indicator" />
            </div>
          )}
        </div>

        {/* ── Content area ── */}
        <div
          className={`dl-content ${
            loaderTab === "playlist" && activePlaylistId ? "!pt-0 !px-0" : ""
          }`}
        >
          {loaderTab === "local" && (
            <div className="w-[72%] mx-auto flex flex-col gap-4 pt-4 pb-8">
              <span className="text-sm font-medium text-white/60">Local File</span>
              <button
                onClick={() => {
                  void openLocalFileDialog();
                }}
                className="bg-white/[0.03] border border-white/5 rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-normal text-white/70 transition-all hover:bg-white/10 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                Browse files
              </button>

              {/* ── paste path directly ── */}
              <div className="flex items-center gap-2 text-white/20 text-xs">
                <div className="flex-1 h-px bg-white/10" />
                <span>or paste path</span>
                <div className="flex-1 h-px bg-white/10" />
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  ref={localPathInputRef}
                  value={localPathInput}
                  onChange={(e) => setLocalPathInput(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === "Enter" && localPathInput.trim()) {
                      await handleLocalPathSubmit(localPathInput);
                    }
                  }}
                  placeholder="C:\Videos\movie.mkv  or  /home/user/video.mp4"
                  className="bg-white/[0.03] border border-white/5 rounded-lg flex-1 px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                />
                <button
                  onClick={async () => {
                    await handleLocalPathSubmit(localPathInput);
                  }}
                  className="bg-white/[0.03] border border-white/5 rounded-lg px-5 py-2 text-sm text-white/70 hover:bg-white/10 transition-all cursor-pointer"
                >
                  Load
                </button>
              </div>
            </div>
          )}

          {loaderTab === "online" && (
            <VerticalFadeScrollArea className="dl-scroll-area">
              <div className="w-[72%] mx-auto flex flex-col gap-4 pt-1 pb-8">
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium text-white/60">Online Video URL</span>
                  <input
                    type="text"
                    ref={urlInputRef}
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void submitUrlInput();
                      }
                    }}
                    placeholder="https://example.com/video.mp4"
                    className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                  />
                </div>

                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium text-white/60">Custom Referer (Optional)</span>
                  <input
                    type="text"
                    value={refererInput}
                    onChange={(e) => setRefererInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void submitUrlInput();
                      }
                    }}
                    placeholder="https://example.com"
                    className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                  />
                </div>

                {/* ── Advanced Options Toggle ── */}
                <button
                  onClick={() => setAdvancedStreamOpen((prev) => !prev)}
                  className="flex items-center gap-2 text-xs font-medium text-white/40 hover:text-white/60 transition-colors cursor-pointer self-start"
                >
                  <motion.span
                    animate={{ rotate: advancedStreamOpen ? 180 : 0 }}
                    transition={{ duration: 0.2, ease: "easeOut" }}
                    className="flex items-center"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </motion.span>
                  Advanced Options
                </button>

                <AnimatePresence initial={false}>
                  {advancedStreamOpen && (
                    <motion.div
                      key="advanced-opts"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
                      className="overflow-hidden"
                    >
                      <div className="flex flex-col gap-4 pb-1">
                        {/* Cookie */}
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-white/40">Cookie</span>
                          <input
                            type="text"
                            value={cookieInput}
                            onChange={(e) => setCookieInput(e.target.value)}
                            placeholder="session_id=abc123; token=xyz"
                            className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                          />
                        </div>

                        {/* Origin */}
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-white/40">Origin</span>
                          <input
                            type="text"
                            value={originInput}
                            onChange={(e) => setOriginInput(e.target.value)}
                            placeholder="https://example.com"
                            className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                          />
                        </div>

                        {/* User-Agent */}
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-white/40">User-Agent</span>
                          <CustomSelect
                            value={userAgentPreset}
                            onChange={setUserAgentPreset}
                            options={[
                              { label: "Default", value: "default" },
                              { label: "Chrome", value: "chrome" },
                              { label: "Firefox", value: "firefox" },
                              { label: "Safari", value: "safari" },
                              { label: "Edge", value: "edge" },
                              { label: "Android", value: "android" },
                              { label: "iPhone", value: "iphone" },
                            ]}
                          />
                        </div>

                        {/* DRM Scheme */}
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-medium text-white/40">DRM Scheme</span>
                          <CustomSelect
                            value={drmScheme}
                            onChange={(v) => setDrmScheme(v as DrmScheme)}
                            options={[
                              { label: "None", value: "none" },
                              { label: "Auto", value: "auto" },
                              { label: "ClearKey", value: "clearkey" },
                              { label: "Widevine", value: "widevine" },
                              { label: "PlayReady", value: "playready" },
                            ]}
                          />
                        </div>

                        {/* ClearKey Input */}
                        <AnimatePresence initial={false}>
                          {drmScheme === "clearkey" && (
                            <motion.div
                              key="clearkey-input"
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                              className="overflow-hidden"
                            >
                              <div className="flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-white/40">ClearKey (kid:key or JWK)</span>
                                <input
                                  type="text"
                                  value={clearKeyInput}
                                  onChange={(e) => setClearKeyInput(e.target.value)}
                                  placeholder="kid1:key1,kid2:key2"
                                  className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                                />
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>

                        {/* Widevine / PlayReady License URL */}
                        <AnimatePresence initial={false}>
                          {(drmScheme === "widevine" || drmScheme === "playready") && (
                            <motion.div
                              key="license-url-input"
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                              className="overflow-hidden"
                            >
                              <div className="flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-white/40">
                                  {drmScheme === "playready" ? "PlayReady License URL" : "Widevine License URL"}
                                </span>
                                <input
                                  type="text"
                                  value={drmLicenseUrl}
                                  onChange={(e) => setDrmLicenseUrl(e.target.value)}
                                  placeholder={
                                    drmScheme === "playready"
                                      ? "https://license-server.example.com/pr"
                                      : "https://license-server.example.com/wv"
                                  }
                                  className="bg-white/[0.03] border border-white/5 rounded-lg w-full px-4 py-2 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                                />
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Load Button */}
                <div className="flex justify-end">
                  <button
                    onClick={() => {
                      void submitUrlInput();
                    }}
                    disabled={isProbingUrl}
                    className="bg-white/[0.03] border border-white/5 rounded-lg px-6 py-2.5 text-sm font-normal text-white/70 transition-all hover:bg-white/10 disabled:opacity-50 flex items-center justify-center min-w-[80px] cursor-pointer"
                  >
                    {isProbingUrl ? <LoaderCircleIcon size={16} className="text-white/50" /> : "Load"}
                  </button>
                </div>
              </div>
            </VerticalFadeScrollArea>
          )}

          {/* ── Playlist tab ── */}
          {loaderTab === "playlist" && (
            <PlaylistView
              playlists={playlists}
              activePlaylistId={activePlaylistId}
              setActivePlaylistId={setActivePlaylistId}
              onCloseLoader={onClose}
              {...playlistProps}
            />
          )}
        </div>
      </div>
    </div>
  );
};
