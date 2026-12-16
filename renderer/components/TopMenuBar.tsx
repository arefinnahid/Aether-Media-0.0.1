import React from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ArrowLeft,
  ArrowRight,
} from "../icons";
import { stripTrackBadgePrefix } from "../utils/player-core-utils";
import type { TopMenuId } from "../utils/responsive-controls";

export const TOP_MENU_TITLES: Record<TopMenuId, string> = {
  media: "Media",
  playback: "Playback",
  audio: "Audio",
  subtitle: "Subtitle",
  video: "Video",
  tools: "Tools",
  scraping: "Scraping",
};

export interface TopMenuBarProps {
  isCustomPipActive: boolean;
  isTopMenuExpanded: boolean;
  setIsTopMenuExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  topMenuAutoCollapsedRef: React.MutableRefObject<boolean>;
  activeMenu: string | null;
  setActiveMenu: React.Dispatch<React.SetStateAction<string | null>>;
  activeSubmenu: string | null;
  setActiveSubmenu: React.Dispatch<React.SetStateAction<string | null>>;
  expandedOverflowTopSection: TopMenuId | null;
  setExpandedOverflowTopSection: React.Dispatch<React.SetStateAction<TopMenuId | null>>;
  topMenuMaxWidth: number;
  visibleTopMenuIds: TopMenuId[];
  overflowTopMenuIds: TopMenuId[];
  showControls: boolean;
  isPlaying: boolean;
  isSettingsOpen: boolean;
  isOverflowMenuOpen: boolean;
  setShowControls: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  clearTopMenuTimers: () => void;
  openTopMenu: (menuId: string) => void;
  closeTopMenuNow: () => void;
  scheduleTopMenuClose: (delayMs?: number) => void;
  openTopSubmenu: (submenuId: string) => void;
  scheduleTopSubmenuClose: (delayMs?: number) => void;
  settingsCloseTimeoutRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  duration: number;
  playbackSpeed: number;
  isMuted: boolean;
  volume: number;
  isFullscreen: boolean;
  isAlwaysOnTop: boolean;
  caption: string;
  selectedSubtitleId: string;
  availableTextTracks: any[];
  availableAudioTracks: any[];
  selectedAudioTrackId: string;
  scrapingHeadless: boolean;
  scrapingStealth: boolean;
  scrapingAdblock: boolean;
  scrapingTimeout: number;
  setLoaderTab: React.Dispatch<React.SetStateAction<"online" | "local" | "playlist">>;
  setLoaderOnlyPlaylist: React.Dispatch<React.SetStateAction<boolean>>;
  setPlImportMode: React.Dispatch<React.SetStateAction<boolean>>;
  setIsLoaderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsMediaDetailsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsEncoderOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsDownloadOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setIsPrefsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPrefsCategory: React.Dispatch<React.SetStateAction<any>>;
  probeCurrentMedia: () => void | Promise<void>;
  handlePlayPause: () => void;
  handleStop: () => void;
  changeSpeed: (speed: number) => void;
  handleAudioTrackChange: (index: number, label: string) => void | Promise<void>;
  applyVolume: (vol: number) => void;
  toggleMute: () => void;
  selectSubtitle: (track: any) => Promise<void>;
  openSubtitleFileDialog: () => void | Promise<void>;
  toggleFullscreen: () => void | Promise<void>;
  togglePip: () => void | Promise<void>;
  handleScreenshot: () => void;
  toggleAlwaysOnTop: () => void;
  toggleScrapingHeadless: () => void;
  toggleScrapingStealth: () => void;
  toggleScrapingAdblock: () => void;
  setScrapingTimeout: (val: number) => void;
}

export function TopMenuBar({
  isCustomPipActive,
  isTopMenuExpanded,
  setIsTopMenuExpanded,
  topMenuAutoCollapsedRef,
  activeMenu,
  setActiveMenu,
  activeSubmenu,
  setActiveSubmenu,
  expandedOverflowTopSection,
  setExpandedOverflowTopSection,
  topMenuMaxWidth,
  visibleTopMenuIds,
  overflowTopMenuIds,
  showControls,
  isPlaying,
  isSettingsOpen,
  isOverflowMenuOpen,
  setShowControls,
  setIsSettingsOpen,
  clearTopMenuTimers,
  openTopMenu,
  closeTopMenuNow,
  scheduleTopMenuClose,
  openTopSubmenu,
  scheduleTopSubmenuClose,
  settingsCloseTimeoutRef,
  videoRef,
  duration,
  playbackSpeed,
  isMuted,
  volume,
  isFullscreen,
  isAlwaysOnTop,
  caption,
  selectedSubtitleId,
  availableTextTracks,
  availableAudioTracks,
  selectedAudioTrackId,
  scrapingHeadless,
  scrapingStealth,
  scrapingAdblock,
  scrapingTimeout,
  setLoaderTab,
  setLoaderOnlyPlaylist,
  setPlImportMode,
  setIsLoaderOpen,
  setIsMediaDetailsOpen,
  setIsEncoderOpen,
  setIsDownloadOpen,
  setIsPrefsOpen,
  setPrefsCategory,
  probeCurrentMedia,
  handlePlayPause,
  handleStop,
  changeSpeed,
  handleAudioTrackChange,
  applyVolume,
  toggleMute,
  selectSubtitle,
  openSubtitleFileDialog,
  toggleFullscreen,
  togglePip,
  handleScreenshot,
  toggleAlwaysOnTop,
  toggleScrapingHeadless,
  toggleScrapingStealth,
  toggleScrapingAdblock,
  setScrapingTimeout,
}: TopMenuBarProps) {
  if (isCustomPipActive) return null;

  const renderTopMenuDropdownContent = (menuId: TopMenuId, inOverflowAccordion = false) => {
    switch (menuId) {
      case "media":
        return (
          <>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setLoaderTab("local"); setLoaderOnlyPlaylist(false); setIsLoaderOpen(true); }}>
              <span className="topmenu-item-label">Open File</span>
              <span className="topmenu-item-shortcut">Ctrl+O</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setLoaderTab("online"); setLoaderOnlyPlaylist(false); setIsLoaderOpen(true); }}>
              <span className="topmenu-item-label">Open URL</span>
              <span className="topmenu-item-shortcut">Ctrl+U</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setLoaderTab("playlist"); setLoaderOnlyPlaylist(false); setPlImportMode(false); setIsLoaderOpen(true); }}>
              <span className="topmenu-item-label">Playlists</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsMediaDetailsOpen(true); void probeCurrentMedia(); }}>
              <span className="topmenu-item-label">Media Info</span>
              <span className="topmenu-item-shortcut">Ctrl+I</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsEncoderOpen(true); }}>
              <span className="topmenu-item-label">Media Encoder</span>
              <span className="topmenu-item-shortcut">Ctrl+E</span>
            </div>
          </>
        );
      case "playback":
        return (
          <>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handlePlayPause(); }}>
              <span className="topmenu-item-label">{isPlaying ? "Pause" : "Play"}</span>
              <span className="topmenu-item-shortcut">Space</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handleStop(); }}>
              <span className="topmenu-item-label">Stop</span>
            </div>
            <div className="topmenu-divider" />
            {inOverflowAccordion ? (
              <div className="topmenu-overflow-control-row">
                <span className="text-white/75">Speed</span>
                <div className="flex flex-wrap gap-1">
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => { closeTopMenuNow(); changeSpeed(s); }}
                      className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${playbackSpeed === s ? "bg-white/20 text-white font-medium" : "bg-white/5 text-white/65 hover:bg-white/12 hover:text-white"}`}
                    >
                      {s}x
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="topmenu-submenu-wrapper topmenu-item"
                onMouseEnter={() => openTopSubmenu("speed")}
                onMouseLeave={() => scheduleTopSubmenuClose(320)}
              >
                <span className="topmenu-item-label">Speed</span>
                <span className="topmenu-item-shortcut">{playbackSpeed}x</span>
                <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                {activeSubmenu === "speed" && (
                  <div className="topmenu-submenu" onMouseEnter={() => clearTopMenuTimers()} onMouseLeave={() => scheduleTopSubmenuClose(300)}>
                    {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map(s => (
                      <div key={s} className="topmenu-item" onClick={() => { closeTopMenuNow(); changeSpeed(s); }}>
                        <div className="topmenu-item-check">
                          {playbackSpeed === s && (
                            <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                          )}
                        </div>
                        <span className="topmenu-item-label">{s}x</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (videoRef.current) videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 10); }}>
              <span className="topmenu-item-label">Jump Backward 10s</span>
              <span className="topmenu-item-shortcut"><ArrowLeft className="w-3 h-3 inline-block" /></span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (videoRef.current) videoRef.current.currentTime = Math.min(duration, videoRef.current.currentTime + 10); }}>
              <span className="topmenu-item-label">Jump Forward 10s</span>
              <span className="topmenu-item-shortcut"><ArrowRight className="w-3 h-3 inline-block" /></span>
            </div>
          </>
        );
      case "audio":
        return (
          <>
            {availableAudioTracks.length > 0 && inOverflowAccordion && (
              <>
                <div className="topmenu-overflow-sublabel">Audio Track</div>
                <div className="max-h-32 overflow-y-auto custom-scrollbar">
                  {availableAudioTracks.map(t => (
                    <div
                      key={t.id}
                      className="topmenu-item"
                      onClick={() => {
                        closeTopMenuNow();
                        void handleAudioTrackChange(t.index, t.title || t.label);
                      }}
                    >
                      <div className="topmenu-item-check">
                        {(selectedAudioTrackId === t.id || selectedAudioTrackId === String(t.index)) && (
                          <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                        )}
                      </div>
                      <span className="topmenu-item-label flex items-center gap-1.5">
                        {t.badge && <span className="format-badge">{t.badge}</span>}
                        <span className="truncate">{stripTrackBadgePrefix(t.title || t.label, t.badge)}</span>
                      </span>
                    </div>
                  ))}
                </div>
                <div className="topmenu-divider" />
              </>
            )}
            {availableAudioTracks.length > 0 && !inOverflowAccordion && (
              <>
                <div
                  className="topmenu-submenu-wrapper topmenu-item"
                  onMouseEnter={() => openTopSubmenu("audiotrack")}
                  onMouseLeave={() => scheduleTopSubmenuClose(320)}
                >
                  <span className="topmenu-item-label">Audio Track</span>
                  <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                  {activeSubmenu === "audiotrack" && (
                    <div
                      className="topmenu-submenu custom-scrollbar"
                      style={{ maxHeight: 300, overflowY: "auto", minWidth: 200, maxWidth: 340 }}
                      onMouseEnter={() => clearTopMenuTimers()}
                      onMouseLeave={() => scheduleTopSubmenuClose(300)}
                    >
                      {availableAudioTracks.map(t => (
                        <div
                          key={t.id}
                          className="topmenu-item"
                          onClick={() => {
                            closeTopMenuNow();
                            void handleAudioTrackChange(t.index, t.title || t.label);
                          }}
                        >
                          <div className="topmenu-item-check">
                            {(selectedAudioTrackId === t.id || selectedAudioTrackId === String(t.index)) && (
                              <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                            )}
                          </div>
                          <span className="topmenu-item-label flex items-center gap-1.5">
                            {t.badge && <span className="format-badge">{t.badge}</span>}
                            <span className="max-w-[260px] truncate">{stripTrackBadgePrefix(t.title || t.label, t.badge)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="topmenu-divider" />
              </>
            )}
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); applyVolume(Math.min(1, volume + 0.1)); }}>
              <span className="topmenu-item-label">Volume Up</span>
              <span className="topmenu-item-shortcut"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline-block opacity-70"><path d="m5 12 7-7 7 7" /><path d="M12 19V5" /></svg></span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); applyVolume(Math.max(0, volume - 0.1)); }}>
              <span className="topmenu-item-label">Volume Down</span>
              <span className="topmenu-item-shortcut"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="inline-block opacity-70"><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></svg></span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleMute(); }}>
              <div className="topmenu-item-check">
                {isMuted && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Mute</span>
              <span className="topmenu-item-shortcut">M</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('audio'); setIsPrefsOpen(true); }}>
              <span className="topmenu-item-label">Audio Settings…</span>
            </div>
          </>
        );
      case "subtitle":
        return (
          <>
            <div className="topmenu-item" onClick={() => {
              closeTopMenuNow();
              selectSubtitle(null).catch(console.error);
            }}>
              <div className="topmenu-item-check">
                {(caption === "Off" || selectedSubtitleId === "off") && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Off</span>
            </div>
            <div className="topmenu-divider" />
            {availableTextTracks.length > 0 && inOverflowAccordion && (
              <>
                <div className="topmenu-overflow-sublabel">Subtitle Tracks</div>
                <div className="max-h-32 overflow-y-auto custom-scrollbar">
                  {availableTextTracks.map((t) => (
                    <div
                      key={t.id}
                      className="topmenu-item"
                      onClick={() => {
                        closeTopMenuNow();
                        selectSubtitle(t).catch(console.error);
                      }}
                    >
                      <div className="topmenu-item-check">
                        {(selectedSubtitleId === t.id) && (
                          <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                        )}
                      </div>
                      <span className="topmenu-item-label flex items-center gap-1.5">
                        <span className="format-badge">{t.badge || "SUB"}</span>
                        <span className="truncate">{t.label}</span>
                      </span>
                    </div>
                  ))}
                </div>
                <div className="topmenu-divider" />
              </>
            )}
            {availableTextTracks.length > 0 && !inOverflowAccordion && (
              <>
                <div
                  className="topmenu-submenu-wrapper topmenu-item"
                  onMouseEnter={() => openTopSubmenu("subtitletrack")}
                  onMouseLeave={() => scheduleTopSubmenuClose(320)}
                >
                  <span className="topmenu-item-label">Subtitle Tracks</span>
                  <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                  {activeSubmenu === "subtitletrack" && (
                    <div
                      className="topmenu-submenu custom-scrollbar"
                      style={{ maxHeight: 300, overflowY: "auto", minWidth: 200, maxWidth: 340 }}
                      onMouseEnter={() => clearTopMenuTimers()}
                      onMouseLeave={() => scheduleTopSubmenuClose(300)}
                    >
                      {availableTextTracks.map((t) => (
                        <div
                          key={t.id}
                          className="topmenu-item"
                          onClick={() => {
                            closeTopMenuNow();
                            selectSubtitle(t).catch(console.error);
                          }}
                        >
                          <div className="topmenu-item-check">
                            {(selectedSubtitleId === t.id) && (
                              <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                            )}
                          </div>
                          <span className="topmenu-item-label flex items-center gap-1.5">
                            <span className="format-badge">{t.badge || "SUB"}</span>
                            <span className="max-w-[260px] truncate">{t.label}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="topmenu-divider" />
              </>
            )}
            <div className="topmenu-item" onClick={() => { void openSubtitleFileDialog(); setTimeout(() => closeTopMenuNow(), 100); }}>
              <span className="topmenu-item-label">Load Subtitle File…</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('subtitles'); setIsPrefsOpen(true); }}>
              <span className="topmenu-item-label">Subtitle Settings…</span>
            </div>
          </>
        );
      case "video":
        return (
          <>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); void toggleFullscreen(); }}>
              <div className="topmenu-item-check">
                {isFullscreen && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Fullscreen</span>
              <span className="topmenu-item-shortcut">F</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); void togglePip(); }}>
              <span className="topmenu-item-label">Picture-in-Picture</span>
              <span className="topmenu-item-shortcut">I</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); handleScreenshot(); }}>
              <span className="topmenu-item-label">Screenshot</span>
              <span className="topmenu-item-shortcut">Ctrl+S</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setPrefsCategory('video'); setIsPrefsOpen(true); }}>
              <span className="topmenu-item-label">Video Settings…</span>
            </div>
          </>
        );
      case "tools":
        return (
          <>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); setIsDownloadOpen(prev => !prev); }}>
              <span className="topmenu-item-label">Downloads</span>
              <span className="topmenu-item-shortcut">Ctrl+D</span>
            </div>
            <div
              className="topmenu-item"
              onClick={(e) => {
                e.stopPropagation();
                if (settingsCloseTimeoutRef.current) {
                  clearTimeout(settingsCloseTimeoutRef.current);
                  settingsCloseTimeoutRef.current = null;
                }
                closeTopMenuNow();
                setShowControls(true);
                setIsSettingsOpen((prev) => !prev);
              }}
            >
              <span className="topmenu-item-label">Quick Settings</span>
              <span className="topmenu-item-shortcut">Ctrl+Shift+S</span>
            </div>
            <div
              className="topmenu-item"
              onClick={(e) => {
                e.stopPropagation();
                closeTopMenuNow();
                setIsPrefsOpen(true);
              }}
            >
              <span className="topmenu-item-label">Settings Panel</span>
              <span className="topmenu-item-shortcut">Ctrl+,</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleAlwaysOnTop(); }}>
              <div className="topmenu-item-check">
                {isAlwaysOnTop && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Always on Top</span>
            </div>
          </>
        );
      case "scraping":
        return (
          <>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingHeadless(); }}>
              <div className="topmenu-item-check">
                {scrapingHeadless && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Headless Mode</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); if (scrapingHeadless) toggleScrapingHeadless(); }}>
              <div className="topmenu-item-check">
                {!scrapingHeadless && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Headful Mode</span>
            </div>
            <div className="topmenu-divider" />
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingStealth(); }}>
              <div className="topmenu-item-check">
                {scrapingStealth && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Stealth Plugin</span>
            </div>
            <div className="topmenu-item" onClick={() => { closeTopMenuNow(); toggleScrapingAdblock(); }}>
              <div className="topmenu-item-check">
                {scrapingAdblock && (
                  <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                )}
              </div>
              <span className="topmenu-item-label">Ad Blocker</span>
            </div>
            <div className="topmenu-divider" />
            {inOverflowAccordion ? (
              <div className="topmenu-overflow-control-row">
                <span className="text-white/75">Timeout</span>
                <div className="flex flex-wrap gap-1">
                  {[30, 45, 60, 90, 120].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => { setScrapingTimeout(t); closeTopMenuNow(); }}
                      className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${scrapingTimeout === t ? "bg-white/20 text-white font-medium" : "bg-white/5 text-white/65 hover:bg-white/12 hover:text-white"}`}
                    >
                      {t}s
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="topmenu-submenu-wrapper topmenu-item"
                onMouseEnter={() => openTopSubmenu("scraping-timeout")}
                onMouseLeave={() => scheduleTopSubmenuClose(320)}
              >
                <span className="topmenu-item-label">Timeout</span>
                <span className="topmenu-item-shortcut">{scrapingTimeout}s</span>
                <span className="topmenu-submenu-arrow"><ChevronRight className="w-3 h-3 text-white/40" /></span>
                {activeSubmenu === "scraping-timeout" && (
                  <div className="topmenu-submenu" onMouseEnter={() => clearTopMenuTimers()} onMouseLeave={() => scheduleTopSubmenuClose(300)}>
                    {[30, 45, 60, 90, 120].map(t => (
                      <div key={t} className="topmenu-item" onClick={() => { setScrapingTimeout(t); closeTopMenuNow(); }}>
                        <div className="topmenu-item-check">
                          {scrapingTimeout === t && (
                            <svg viewBox="0 0 24 24" fill="none"><polyline points="20 6 9 17 4 12" /></svg>
                          )}
                        </div>
                        <span className="topmenu-item-label">{t}s</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        );
    }
  };

  return (
    <motion.div
      className={`topmenu-bar absolute top-4 left-4 z-[520] flex items-center rounded-full bg-[rgba(20,20,20,0.58)] shadow-xl transition-opacity duration-300 ${isTopMenuExpanded ? "" : "overflow-hidden"}`}
      style={{
        maxWidth: `${topMenuMaxWidth}px`,
        opacity: showControls || !isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen ? 1 : 0,
        pointerEvents: showControls || !isPlaying || isSettingsOpen || activeMenu || isOverflowMenuOpen ? "auto" : "none",
        WebkitAppRegion: "no-drag"
      } as React.CSSProperties}
      animate={{
        width: isTopMenuExpanded ? "auto" : "36px",
      }}
      initial={false}
      transition={{ type: "spring", stiffness: 300, damping: 30 }}
      onMouseEnter={() => { clearTopMenuTimers(); setShowControls(true); }}
      onMouseLeave={() => scheduleTopMenuClose(320)}
    >
      <AnimatePresence initial={false}>
        {isTopMenuExpanded && (
          <motion.div
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: "auto" }}
            exit={{ opacity: 0, width: 0 }}
            transition={{ duration: 0.2 }}
            className="flex items-center overflow-hidden whitespace-nowrap pl-2"
            style={{ overflow: "visible" }}
          >
            {visibleTopMenuIds.map((menuId) => (
              <div
                key={menuId}
                className={`topmenu-label ${activeMenu === menuId ? "active" : ""}`}
                onMouseEnter={() => openTopMenu(menuId)}
                onClick={(e) => {
                  if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                  e.stopPropagation();
                  clearTopMenuTimers();
                  setActiveMenu((prev) => (prev === menuId ? null : menuId));
                  setActiveSubmenu(null);
                }}
              >
                {TOP_MENU_TITLES[menuId]}
                {activeMenu === menuId && (
                  <div className="topmenu-dropdown" onMouseEnter={() => clearTopMenuTimers()}>
                    {renderTopMenuDropdownContent(menuId, false)}
                  </div>
                )}
              </div>
            ))}

            {overflowTopMenuIds.length > 0 && (
              <div
                className={`topmenu-label flex items-center justify-center ${activeMenu === "more" ? "active" : ""}`}
                style={{ position: "static" }}
                onMouseEnter={() => {
                  openTopMenu("more");
                  setExpandedOverflowTopSection((prev) =>
                    prev && overflowTopMenuIds.includes(prev)
                      ? prev
                      : overflowTopMenuIds[0]
                  );
                }}
                onClick={(e) => {
                  if ((e.target as HTMLElement)?.closest(".topmenu-dropdown")) return;
                  e.stopPropagation();
                  clearTopMenuTimers();
                  setActiveMenu((prev) => (prev === "more" ? null : "more"));
                  setExpandedOverflowTopSection((prev) =>
                    prev && overflowTopMenuIds.includes(prev)
                      ? prev
                      : overflowTopMenuIds[0]
                  );
                  setActiveSubmenu(null);
                }}
              >
                <span
                  className="leading-none tracking-widest"
                  title={activeMenu === "more" ? undefined : "More menus"}
                >
                  ···
                </span>
                {activeMenu === "more" && (
                  <div
                    className="topmenu-dropdown topmenu-overflow-dropdown custom-scrollbar"
                    style={{
                      top: "calc(100% + 8px)",
                      left: visibleTopMenuIds.length >= 4 ? "auto" : 0,
                      right: visibleTopMenuIds.length >= 4 ? 36 : "auto",
                    }}
                    onMouseEnter={() => clearTopMenuTimers()}
                  >
                    {overflowTopMenuIds.map((sectionId) => {
                      const isSectionOpen = expandedOverflowTopSection === sectionId;
                      return (
                        <div key={sectionId} className="topmenu-overflow-section">
                          <div
                            className={`topmenu-overflow-section-header ${isSectionOpen ? "expanded" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedOverflowTopSection((prev) => (prev === sectionId ? null : sectionId));
                            }}
                          >
                            <span>{TOP_MENU_TITLES[sectionId]}</span>
                            <ChevronDown
                              className={`w-3.5 h-3.5 text-white/50 transition-transform duration-150 ${isSectionOpen ? "rotate-180" : ""}`}
                            />
                          </div>
                          {isSectionOpen && (
                            <div className="topmenu-overflow-section-body">
                              {renderTopMenuDropdownContent(sectionId, true)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="mx-1 h-4 w-[1px] bg-white/20"></div>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        onClick={() => {
          topMenuAutoCollapsedRef.current = false;
          setIsTopMenuExpanded(!isTopMenuExpanded);
          closeTopMenuNow();
        }}
        className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10"
        title={isTopMenuExpanded ? "Collapse Menu" : "Expand Menu"}
      >
        <motion.div
          animate={{ rotate: isTopMenuExpanded ? -90 : 90 }}
          transition={{ type: "spring", stiffness: 300, damping: 30 }}
        >
          <ChevronUp className="h-5 w-5" />
        </motion.div>
      </button>
    </motion.div>
  );
}
