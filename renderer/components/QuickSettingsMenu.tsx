import React from "react";
import {
  AdjustIcon,
  SpeedIcon,
  NormalClosedCaptionIcon,
  AudioLinesIcon,
  ChevronRight,
  ArrowLeft,
  Minus,
  Plus,
  Check,
} from "../icons";
import { stripTrackBadgePrefix } from "../utils/player-core-utils";
import { getElectronApi } from "../electron-bridge";

export function parseQualityOptionLabel(rawLabel: string): { baseLabel: string; bitrateStr: string | null } {
  let baseLabel = rawLabel;
  let bitrateStr: string | null = null;

  if (baseLabel.includes(' · ')) {
    const parts = baseLabel.split(' · ');
    baseLabel = parts[0];
    bitrateStr = parts[1].replace('M', ' Mbps');
  } else if (baseLabel.includes(' (')) {
    const match = baseLabel.match(/(.+?)\s*\((.+?)\)/);
    if (match) {
      baseLabel = match[1];
      bitrateStr = match[2];
    }
  }

  return { baseLabel, bitrateStr };
}

export interface QuickSettingsMenuProps {
  isSettingsOpen: boolean;
  settingsMenuRef: React.RefObject<HTMLDivElement | null>;
  activeSubmenu: string | null;
  setActiveSubmenu: React.Dispatch<React.SetStateAction<string | null>>;
  quality: string;
  qualityOptions: { label: string; value: string; audioUrl?: string | null; format?: string }[];
  selectedQualityValueRef: React.MutableRefObject<string>;
  playbackSpeed: number;
  caption: string;
  selectedSubtitleLabel: string;
  selectedSubtitleId: string;
  availableTextTracks: any[];
  audioTrack: string;
  selectedAudioTrackId: string;
  availableAudioTracks: any[];
  streamVideoCodec: string | null;
  streamAudioCodec: string | null;
  hdrType: string | null;
  isDemuxedLocalFile: boolean;
  changeSpeed: (speed: number) => void;
  handleQualityChange: (val: string, label: string) => void;
  setCaption: React.Dispatch<React.SetStateAction<string>>;
  setSelectedSubtitleLabel: React.Dispatch<React.SetStateAction<string>>;
  setSelectedSubtitleId: React.Dispatch<React.SetStateAction<string>>;
  setSubtitles: React.Dispatch<React.SetStateAction<any[]>>;
  setEmbeddedSubtitleText: React.Dispatch<React.SetStateAction<string>>;
  disableAssMode: () => void;
  disableEmbeddedTracks: () => void;
  applyDemuxTrackState: (trackResult: any) => void;
  openSubtitleFileDialog: () => void | Promise<void>;
  selectSubtitle: (track: any) => Promise<void>;
  handleAudioTrackChange: (index: number, label: string) => void | Promise<void>;
  setAudioTrack: React.Dispatch<React.SetStateAction<string>>;
  setSelectedAudioTrackId: React.Dispatch<React.SetStateAction<string>>;
}

export function QuickSettingsMenu({
  isSettingsOpen,
  settingsMenuRef,
  activeSubmenu,
  setActiveSubmenu,
  quality,
  qualityOptions,
  selectedQualityValueRef,
  playbackSpeed,
  caption,
  selectedSubtitleLabel,
  selectedSubtitleId,
  availableTextTracks,
  audioTrack,
  selectedAudioTrackId,
  availableAudioTracks,
  streamVideoCodec,
  streamAudioCodec,
  hdrType,
  isDemuxedLocalFile,
  changeSpeed,
  handleQualityChange,
  setCaption,
  setSelectedSubtitleLabel,
  setSelectedSubtitleId,
  setSubtitles,
  setEmbeddedSubtitleText,
  disableAssMode,
  disableEmbeddedTracks,
  applyDemuxTrackState,
  openSubtitleFileDialog,
  selectSubtitle,
  handleAudioTrackChange,
  setAudioTrack,
  setSelectedAudioTrackId,
}: QuickSettingsMenuProps) {
  return (
    <div
      className={`settings-menu bg-[rgba(20,20,20,0.58)] rounded-[12px] border border-white/10 ${isSettingsOpen ? "active" : ""} z-[120]`}
      ref={settingsMenuRef}
      style={{
        "--settings-menu-height":
          activeSubmenu === "audio" && availableAudioTracks.length > 4
            ? `${Math.min(312, 48 + availableAudioTracks.length * 42)}px`
            : "175px"
      } as React.CSSProperties}
    >
      <div
        className="settings-view-container"
        style={{ transform: activeSubmenu ? "translateX(-50%)" : "translateX(0%)" }}
      >
        <div className="settings-pane">
          <div className="settings-scroll-area flex-1 py-1" style={{ overflowY: "hidden" }}>
            <div className="settings-item" onClick={() => setActiveSubmenu("quality")}>
              <AdjustIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
              <span>Quality</span>
              <span className="mr-2 ml-auto text-xs opacity-60">{quality}</span>
              <ChevronRight className="h-4 w-4" />
            </div>
            <div className="settings-item" onClick={() => setActiveSubmenu("speed")}>
              <SpeedIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
              <span>Playback speed</span>
              <span className="mr-2 ml-auto text-xs opacity-60">{playbackSpeed}x</span>
              <ChevronRight className="h-4 w-4" />
            </div>
            <div className="settings-item" onClick={() => setActiveSubmenu("captions")}>
              <NormalClosedCaptionIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
              <span>Captions</span>
              <span className="mr-2 ml-auto max-w-[80px] truncate text-right text-xs opacity-60">{caption === "Off" ? "Off" : selectedSubtitleLabel}</span>
              <ChevronRight className="h-4 w-4" />
            </div>
            <div className="settings-item" onClick={() => setActiveSubmenu("audio")}>
              <AudioLinesIcon className="mr-3 h-[18px] w-[18px]" style={{ color: 'rgba(255, 255, 255, 0.85)' }} />
              <span>Audio Track</span>
              <span className="mr-2 ml-auto max-w-[80px] truncate text-right text-xs opacity-60">{audioTrack}</span>
              <ChevronRight className="h-4 w-4" />
            </div>
          </div>
        </div>

        <div className="settings-pane">
          {activeSubmenu && (
            <>
              <div className="submenu-header">
                <div
                  className="back-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveSubmenu(null);
                  }}
                >
                  <ArrowLeft className="h-5 w-5" />
                </div>
                <span className="text-sm font-medium">
                  {activeSubmenu === "quality" && "Quality"}
                  {activeSubmenu === "speed" && "Playback speed"}
                  {activeSubmenu === "captions" && "Captions"}
                  {activeSubmenu === "audio" && "Audio Track"}
                </span>
              </div>
              <div className="submenu-options settings-scroll-area flex min-h-0 flex-1 flex-col py-1">
                {activeSubmenu === "speed" && (
                  <div className="flex flex-col px-4 pb-1 h-full justify-between">
                    <div className="flex justify-center items-center mb-1 mt-1">
                      <span className="text-xl font-semibold text-white/80 tracking-wide">{playbackSpeed.toFixed(2)}x</span>
                    </div>

                    <div className="flex items-center gap-4 mb-3">
                      <button
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[rgba(255,255,255,0.1)] transition-colors hover:bg-[rgba(255,255,255,0.2)] active:scale-95"
                        onClick={(e) => { e.stopPropagation(); changeSpeed(Math.max(0.1, playbackSpeed - 0.25)); }}
                      >
                        <Minus className="h-3.5 w-3.5 text-white/80" />
                      </button>

                      <div className="relative flex-1 flex items-center h-full">
                        <input
                          type="range"
                          min="0.1"
                          max="5"
                          step="0.05"
                          value={playbackSpeed}
                          onChange={(e) => { e.stopPropagation(); changeSpeed(parseFloat(e.target.value)); }}
                          className="speed-slider"
                        />
                      </div>

                      <button
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[rgba(255,255,255,0.1)] transition-colors hover:bg-[rgba(255,255,255,0.2)] active:scale-95"
                        onClick={(e) => { e.stopPropagation(); changeSpeed(Math.min(5, playbackSpeed + 0.25)); }}
                      >
                        <Plus className="h-3.5 w-3.5 text-white/80" />
                      </button>
                    </div>

                    <div className="flex justify-between items-end gap-2">
                      {[1.0, 1.25, 1.5, 2.0, 3.0].map((speed) => (
                        <div key={speed} className="relative flex flex-col items-center flex-1">
                          <button
                            onClick={(e) => { e.stopPropagation(); changeSpeed(speed); }}
                            className={`flex h-8 w-full items-center justify-center rounded-full text-sm font-medium transition-all active:scale-95 ${playbackSpeed === speed ? 'bg-white/90 text-black' : 'bg-[rgba(255,255,255,0.1)] text-white/80 hover:bg-[rgba(255,255,255,0.2)]'}`}
                          >
                            {speed === 1.25 ? '1.25' : speed.toFixed(1)}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {activeSubmenu === "quality" &&
                  qualityOptions.map((opt) => {
                    const { baseLabel, bitrateStr } = parseQualityOptionLabel(opt.label);

                    const isAutoSelected = selectedQualityValueRef.current === '-1' || selectedQualityValueRef.current === 'Auto';
                    const isAutoOption = opt.value === '-1' || opt.value === 'Auto' || /^Auto\b/i.test(opt.label);
                    const isSelected = selectedQualityValueRef.current === opt.value ||
                      (isAutoSelected && isAutoOption) ||
                      (selectedQualityValueRef.current === 'Default' && quality === opt.label) ||
                      (!isAutoSelected && (quality === opt.label || quality === baseLabel));

                    return (
                      <div
                        key={opt.value}
                        className={`settings-item ${isSelected ? "selected" : ""}`}
                        style={{ fontWeight: isSelected ? "500" : "400" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleQualityChange(opt.value, opt.label);
                          setTimeout(() => setActiveSubmenu(null), 200);
                        }}
                      >
                        <div className="flex flex-1 min-w-0 items-center gap-1.5 flex-wrap">
                          {streamVideoCodec && streamVideoCodec !== 'Unknown' ? (
                            <span className="format-badge flex-shrink-0">
                              {streamVideoCodec.toUpperCase()}
                            </span>
                          ) : opt.format && opt.format !== 'UND' ? (
                            <span className="format-badge flex-shrink-0">
                              {opt.format}
                            </span>
                          ) : null}
                          {hdrType && (
                            <span className="format-badge flex-shrink-0" style={{ background: hdrType === 'Dolby Vision' ? 'linear-gradient(135deg, #1a1a2e, #16213e)' : undefined, color: hdrType === 'Dolby Vision' ? '#d4af37' : hdrType === 'HDR10' ? '#00bfff' : hdrType === 'HLG' ? '#7fdbca' : undefined, borderColor: hdrType === 'Dolby Vision' ? '#d4af37' : hdrType === 'HDR10' ? '#00bfff' : hdrType === 'HLG' ? '#7fdbca' : undefined }}>
                              {hdrType}
                            </span>
                          )}
                          <span className="truncate">{baseLabel}</span>
                          {bitrateStr && (
                            <span className="text-white/40 flex-shrink-0">
                              {bitrateStr}
                            </span>
                          )}
                        </div>
                        {isSelected && (
                          <Check className="ml-auto h-4 w-4 flex-shrink-0 text-white" style={{ strokeWidth: "3px" }} />
                        )}
                      </div>
                    );
                  })}
                {activeSubmenu === "captions" && (
                  <>
                    <div
                      className={`settings-item ${caption === "Off" || selectedSubtitleId === "off" ? "selected" : ""}`}
                      style={{ fontWeight: caption === "Off" || selectedSubtitleId === "off" ? "500" : "400" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCaption("Off");
                        setSelectedSubtitleLabel("Off");
                        setSelectedSubtitleId("off");
                        setSubtitles([]);
                        setEmbeddedSubtitleText("");
                        disableAssMode();
                        disableEmbeddedTracks();
                        if (isDemuxedLocalFile) {
                          const electron = getElectronApi();
                          if (electron?.ipcRenderer?.invoke) {
                            void electron.ipcRenderer.invoke("demux:setTracks", {
                              subtitleIndex: null,
                            }).then((trackResult: any) => {
                              if (trackResult && !trackResult.error) {
                                applyDemuxTrackState(trackResult);
                              }
                            }).catch(() => { });
                          }
                        }
                        setTimeout(() => setActiveSubmenu(null), 200);
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span>Off</span>
                      </div>
                      <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                    </div>

                    <div
                      className="settings-item"
                      onClick={(e) => {
                        e.stopPropagation();
                        void openSubtitleFileDialog();
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span>Captions</span>
                      </div>
                      <Plus
                        className="ml-auto h-4 w-4"
                        style={{ strokeWidth: "2px", marginLeft: "auto" }}
                      />
                    </div>

                    {availableTextTracks.map((track) => (
                      <div
                        key={track.id}
                        className={`settings-item ${caption !== "Off" && selectedSubtitleId === track.id ? "selected" : ""}`}
                        style={{ fontWeight: caption !== "Off" && selectedSubtitleId === track.id ? "500" : "400" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          selectSubtitle(track).catch(console.error);
                          setTimeout(() => setActiveSubmenu(null), 200);
                        }}
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          {track.badge && (
                            <span className="format-badge">{track.badge}</span>
                          )}
                          <span className="max-w-[240px] truncate">
                            {track.label}
                          </span>
                        </div>
                        <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                      </div>
                    ))}
                  </>
                )}
                {activeSubmenu === "audio" &&
                  (availableAudioTracks.length > 0 ? (
                    availableAudioTracks.map((track) => {
                      const displayLabel = stripTrackBadgePrefix(track.title || track.label || "", track.badge);
                      return (
                        <div
                          key={track.id + track.index}
                          className={`settings-item ${selectedAudioTrackId === String(track.id || track.index) || selectedAudioTrackId === String(track.index) ? "selected" : ""}`}
                          style={{ fontWeight: selectedAudioTrackId === String(track.id || track.index) || selectedAudioTrackId === String(track.index) ? "500" : "400" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleAudioTrackChange(track.index, track.label);
                            setTimeout(() => setActiveSubmenu(null), 200);
                          }}
                        >
                          <div className="flex min-w-0 items-center gap-1.5">
                            {track.badges && track.badges.length > 0 ? (
                              track.badges.map((b: string, i: number) => (
                                <span key={i} className="format-badge">{b}</span>
                              ))
                            ) : track.badge ? (
                              <span className="format-badge">{track.badge}</span>
                            ) : streamAudioCodec && streamAudioCodec !== 'Unknown' ? (
                              <span className="format-badge">{streamAudioCodec.toUpperCase()}</span>
                            ) : null}
                            <span className="max-w-[240px] truncate">{displayLabel}</span>
                          </div>
                          <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                        </div>
                      );
                    })
                  ) : (
                    <div
                      className={`settings-item ${selectedAudioTrackId === "default" ? "selected" : ""}`}
                      style={{ fontWeight: "400" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setAudioTrack("Default");
                        setSelectedAudioTrackId("default");
                        setTimeout(() => setActiveSubmenu(null), 200);
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {streamAudioCodec && streamAudioCodec !== 'Unknown' && (
                          <span className="format-badge">{streamAudioCodec.toUpperCase()}</span>
                        )}
                        <span className="max-w-[170px] truncate">Default</span>
                      </div>
                      <Check className="check-icon h-4 w-4" style={{ strokeWidth: "2px" }} />
                    </div>
                  ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
