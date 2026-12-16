import React from "react";
import type { RefObject } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Plus,
  Search,
  Loader2,
  FilePlus2,
  ListVideo,
  Star,
  StarFilled,
  GripVertical,
  Edit3,
  RefreshCw,
  ArrowLeft,
  RotateCcw,
  FileDown,
} from "../icons";
import { CustomSelect } from "../custom-select";
import type { Playlist, PlaylistEntry } from "../types/media";
import {
  PlCardMarquee,
  PlaylistGroupTabs,
  VerticalFadeScrollArea,
  PlaylistEntryLogo,
} from "./PlayerPrimitives";

export interface PlaylistViewProps {
  playlists: Playlist[];
  activePlaylistId: string | null;
  setActivePlaylistId: (id: string | null) => void;
  plSearchQuery: string;
  setPlSearchQuery: (q: string) => void;
  plGroupFilter: string;
  setPlGroupFilter: (g: string) => void;
  plSortMode: 'original' | 'az' | 'za' | 'duration';
  setPlSortMode: (m: 'original' | 'az' | 'za' | 'duration') => void;
  plShowFavoritesOnly: boolean;
  setPlShowFavoritesOnly: (v: boolean) => void;
  plPlayingEntryId: string | null;
  plEditingEntryId: string | null;
  setPlEditingEntryId: (id: string | null) => void;
  plListRenamingId: string | null;
  setPlListRenamingId: (id: string | null) => void;
  plDragOverId: string | null;
  setPlDragOverId: (id: string | null) => void;
  plImportMode: boolean;
  setPlImportMode: (v: boolean) => void;
  plImportUrl: string;
  setPlImportUrl: (url: string) => void;
  plRefreshing: boolean;
  plScrollRef: RefObject<HTMLDivElement | null>;
  plSentinelRef: RefObject<HTMLDivElement | null>;
  plVisibleCount: number;
  importPlaylistFromFile: () => Promise<void>;
  importPlaylistFromUrl: (url: string) => Promise<void>;
  refreshPlaylist: (playlistId: string) => Promise<void>;
  deletePlaylist: (playlistId: string) => void;
  togglePlaylistAutoRefresh: (playlistId: string) => void;
  toggleFavorite: (playlistId: string, entryId: string) => void;
  renamePlaylistEntry: (playlistId: string, entryId: string, newName: string) => void;
  renamePlaylist: (playlistId: string, newName: string) => void;
  deletePlaylistEntry: (playlistId: string, entryId: string) => void;
  reorderPlaylistEntries: (playlistId: string, fromId: string, toId: string) => void;
  exportPlaylist: (playlist: Playlist) => void;
  playPlaylistEntry: (entry: PlaylistEntry) => void;
  onCloseLoader: () => void;
}

export const PlaylistView: React.FC<PlaylistViewProps> = ({
  playlists,
  activePlaylistId,
  setActivePlaylistId,
  plSearchQuery,
  setPlSearchQuery,
  plGroupFilter,
  setPlGroupFilter,
  plSortMode,
  setPlSortMode,
  plShowFavoritesOnly,
  setPlShowFavoritesOnly,
  plPlayingEntryId,
  plEditingEntryId,
  setPlEditingEntryId,
  plListRenamingId,
  setPlListRenamingId,
  plDragOverId,
  setPlDragOverId,
  plImportMode,
  setPlImportMode,
  plImportUrl,
  setPlImportUrl,
  plRefreshing,
  plScrollRef,
  plSentinelRef,
  plVisibleCount,
  importPlaylistFromFile,
  importPlaylistFromUrl,
  refreshPlaylist,
  deletePlaylist,
  togglePlaylistAutoRefresh,
  toggleFavorite,
  renamePlaylistEntry,
  renamePlaylist,
  deletePlaylistEntry,
  reorderPlaylistEntries,
  exportPlaylist,
  playPlaylistEntry,
  onCloseLoader,
}) => {
  return (
    <div className="flex flex-col gap-0 h-full overflow-hidden">
      <AnimatePresence mode="wait" initial={false}>
        {!activePlaylistId ? (
          /* ── Playlist Manager View ── */
          <motion.div
            key="manager"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="w-[72%] mx-auto flex flex-col gap-4 h-full pt-4 pb-8"
          >
            <AnimatePresence mode="wait" initial={false}>
              {!plImportMode ? (
                <motion.div
                  key="list"
                  initial={{ opacity: 0, scale: 0.97 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                  className="flex flex-col gap-3 h-full"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-white/60">My Playlists</span>
                    <button
                      onClick={() => setPlImportMode(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-white/60 hover:text-white bg-white/5 hover:bg-white/10 rounded-full transition-colors border-none cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> Import
                    </button>
                  </div>

                  {playlists.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 gap-3">
                      <ListVideo className="w-8 h-8 text-white/10" />
                      <span className="text-xs text-white/25">No playlists yet</span>
                      <button
                        onClick={() => setPlImportMode(true)}
                        className="mt-2 px-4 py-2 text-xs text-white/50 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors border-none cursor-pointer"
                      >
                        Import your first playlist
                      </button>
                    </div>
                  ) : (
                    <VerticalFadeScrollArea className="pl-scroll-area" style={{ maxHeight: '340px', overflowY: 'auto' }}>
                      {playlists.map(pl => (
                        <div
                          key={pl.id}
                          className="pl-card"
                          onClick={() => { setActivePlaylistId(pl.id); setPlSearchQuery(''); setPlGroupFilter('all'); setPlSortMode('original'); setPlShowFavoritesOnly(false); }}
                        >
                          <div className="flex items-center gap-3 min-w-0 flex-1">
                            <div className="w-9 h-9 rounded-lg bg-white/5 flex items-center justify-center flex-shrink-0">
                              <ListVideo className="w-4 h-4 text-white/30" />
                            </div>
                            <div className="flex flex-col min-w-0 flex-1">
                              {plListRenamingId === pl.id ? (
                                <input
                                  autoFocus
                                  defaultValue={pl.name}
                                  onClick={e => e.stopPropagation()}
                                  onBlur={e => renamePlaylist(pl.id, e.target.value)}
                                  onKeyDown={e => {
                                    if (e.key === 'Enter') renamePlaylist(pl.id, (e.target as HTMLInputElement).value);
                                    if (e.key === 'Escape') setPlListRenamingId(null);
                                  }}
                                  className="bg-black/40 border border-white/20 rounded px-2 py-0.5 text-sm text-white focus:outline-none focus:border-white/40 w-full"
                                />
                              ) : (
                                <span className="text-sm text-white/90 truncate">{pl.name}</span>
                              )}
                              <div className="flex items-center gap-2 mt-0.5">
                                <span className="text-[10px] text-white/30">{pl.entries.filter(e => !e.isHidden).length} items</span>
                                <span className="text-[10px] text-white/20">&middot;</span>
                                <span className="text-[10px] text-white/30 uppercase">{pl.source}</span>
                                {pl.autoRefresh && <span className="text-[10px] text-white/20">&middot; Auto-refresh</span>}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0" onClick={e => e.stopPropagation()}>
                            <button
                              className="p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                              title="Rename Playlist"
                              onClick={(e) => { e.stopPropagation(); setPlListRenamingId(pl.id); }}
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            {pl.source === 'remote' && (
                              <button
                                className={`p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer ${pl.autoRefresh ? 'text-white/40' : ''}`}
                                title={pl.autoRefresh ? 'Auto-refresh ON' : 'Auto-refresh OFF'}
                                onClick={() => togglePlaylistAutoRefresh(pl.id)}
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${pl.autoRefresh ? 'text-white/50' : ''}`} />
                              </button>
                            )}
                            <button
                              className="p-1.5 rounded-full text-white/20 hover:text-white/60 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                              title="Delete Playlist"
                              onClick={() => deletePlaylist(pl.id)}
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </VerticalFadeScrollArea>
                  )}
                </motion.div>
              ) : (
                /* ── Import Mode ── */
                <motion.div
                  key="import"
                  initial={{ opacity: 0, scale: 0.97 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.97 }}
                  transition={{ duration: 0.15, ease: "easeOut" }}
                  className="flex flex-col gap-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-white/60">Import Playlist</span>
                    <button
                      onClick={() => { setPlImportMode(false); setPlImportUrl(''); }}
                      className="p-1 rounded-full text-white/40 hover:text-white/80 hover:bg-white/5 transition-colors border-none bg-transparent cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    onClick={() => void importPlaylistFromFile()}
                    className="bg-white/[0.03] border border-white/5 rounded-lg flex items-center justify-center gap-2 py-3 text-sm font-normal text-white/70 transition-all hover:bg-white/10 cursor-pointer"
                  >
                    <FilePlus2 className="h-4 w-4" />
                    Browse .m3u / .m3u8 file
                  </button>

                  <div className="flex items-center gap-2 text-white/20 text-xs">
                    <div className="flex-1 h-px bg-white/10" />
                    <span>or paste URL</span>
                    <div className="flex-1 h-px bg-white/10" />
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={plImportUrl}
                      onChange={e => setPlImportUrl(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') void importPlaylistFromUrl(plImportUrl); }}
                      placeholder="https://example.com/playlist.m3u"
                      className="bg-white/[0.03] border border-white/5 rounded-lg flex-1 px-4 py-2.5 text-sm text-white/80 placeholder-white/20 outline-none transition-colors focus:border-white/25"
                    />
                    <button
                      onClick={() => void importPlaylistFromUrl(plImportUrl)}
                      disabled={plRefreshing || !plImportUrl.trim()}
                      className="bg-white/[0.03] border border-white/5 rounded-lg px-5 py-2 text-sm text-white/70 hover:bg-white/10 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-default"
                    >
                      {plRefreshing ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Load'}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        ) : (
          /* ── Playlist Detail View ── */
          (() => {
            const pl = playlists.find(p => p.id === activePlaylistId);
            if (!pl) { setActivePlaylistId(null); return null; }

            // Filter & sort entries
            let filtered = pl.entries.filter(e => !e.isHidden);
            if (plShowFavoritesOnly) filtered = filtered.filter(e => e.isFavorite);
            if (plGroupFilter !== 'all') filtered = filtered.filter(e => e.group === plGroupFilter);
            if (plSearchQuery) {
              const q = plSearchQuery.toLowerCase();
              filtered = filtered.filter(e => e.name.toLowerCase().includes(q) || e.group.toLowerCase().includes(q));
            }
            if (plSortMode === 'az') filtered.sort((a, b) => a.name.localeCompare(b.name));
            else if (plSortMode === 'za') filtered.sort((a, b) => b.name.localeCompare(a.name));
            else if (plSortMode === 'duration') filtered.sort((a, b) => b.duration - a.duration);

            const visibleEntries = filtered.slice(0, plVisibleCount);
            const hasMore = filtered.length > plVisibleCount;

            return (
              <motion.div
                key="active"
                initial={{ opacity: 0, x: 10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 10 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="flex flex-col gap-3 h-full overflow-hidden"
              >
                {/* Top bar */}
                <div className="flex items-center justify-between gap-3 px-2">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      onClick={() => setActivePlaylistId(null)}
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer flex-shrink-0"
                      title="Back to playlists"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="flex flex-col min-w-0 justify-center">
                      <span className="text-sm text-white/85 font-medium truncate leading-tight">{pl.name}</span>
                      <span className="text-[11px] text-white/35 leading-tight mt-0.5">{filtered.length} / {pl.entries.filter(e => !e.isHidden).length} items</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <div className="relative flex items-center bg-white/[0.04] hover:bg-white/[0.06] focus-within:bg-white/[0.07] focus-within:border-white/15 rounded-full h-8 px-3 border border-white/[0.07] w-48 transition-colors">
                      <Search className="w-3.5 h-3.5 text-white/35 mr-2 flex-shrink-0" />
                      <input
                        type="text"
                        value={plSearchQuery}
                        onChange={(e) => setPlSearchQuery(e.target.value)}
                        placeholder="Search playlist..."
                        className="bg-transparent border-none outline-none text-xs text-white/85 placeholder-white/30 w-full leading-none"
                      />
                      {plSearchQuery && (
                        <button
                          onClick={() => setPlSearchQuery('')}
                          className="text-white/35 hover:text-white/75 border-none bg-transparent cursor-pointer p-0 ml-1 flex items-center justify-center"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <button
                      onClick={() => refreshPlaylist(pl.id)}
                      disabled={plRefreshing}
                      title="Refresh playlist"
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer flex-shrink-0 disabled:opacity-40"
                    >
                      <RotateCcw className={`w-3.5 h-3.5 ${plRefreshing ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      onClick={() => exportPlaylist(pl)}
                      title="Export as .m3u"
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer flex-shrink-0"
                    >
                      <FileDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={onCloseLoader}
                      title="Close"
                      className="w-8 h-8 flex items-center justify-center rounded-full text-white/45 hover:text-white/85 hover:bg-white/[0.06] transition-colors border-none bg-transparent cursor-pointer flex-shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Group filter, favorites & sort bar */}
                {(() => {
                  const derivedGroups = pl.groups && pl.groups.length > 0
                    ? pl.groups
                    : Array.from(new Set(pl.entries.filter(e => !e.isHidden && e.group).map(e => e.group))).sort();
                  return (
                    <div className="flex items-center gap-2 px-2">
                      <PlaylistGroupTabs
                        groups={derivedGroups}
                        activeGroup={plGroupFilter}
                        onSelectGroup={setPlGroupFilter}
                      />

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {/* Favorites toggle */}
                        <button
                          className={`w-7 h-7 flex items-center justify-center rounded-full flex-shrink-0 transition-colors border-none cursor-pointer ${plShowFavoritesOnly ? 'bg-white/15 text-yellow-400' : 'bg-white/[0.05] text-white/40 hover:bg-white/10 hover:text-white/75'}`}
                          onClick={() => setPlShowFavoritesOnly(!plShowFavoritesOnly)}
                          title="Show favorites only"
                        >
                          {plShowFavoritesOnly ? <StarFilled className="w-3.5 h-3.5" /> : <Star className="w-3.5 h-3.5" />}
                        </button>

                        {/* Sort dropdown */}
                        <CustomSelect
                          floating
                          value={plSortMode}
                          onChange={(v) => setPlSortMode(v)}
                          triggerClassName="h-7 bg-white/[0.05] text-white/60 text-[11px] font-medium leading-none rounded-full px-3 flex items-center gap-1.5 transition-colors hover:text-white/85 hover:bg-white/10"
                          options={[
                            { label: 'Original', value: 'original' },
                            { label: 'A → Z', value: 'az' },
                            { label: 'Z → A', value: 'za' },
                            { label: 'Duration', value: 'duration' }
                          ]}
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* Entry list */}
                <VerticalFadeScrollArea className="pl-scroll-area flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4 px-2 pb-2 pt-0.5" ref={plScrollRef} style={{ minHeight: 0, alignContent: "start" }}>
                  {visibleEntries.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 gap-2 col-span-full">
                      <Search className="w-6 h-6 text-white/10" />
                      <span className="text-xs text-white/25">{plSearchQuery ? 'No matches found' : 'No entries'}</span>
                    </div>
                  ) : (
                    visibleEntries.map((entry, idx) => (
                      <div
                        key={entry.id}
                        className={`pl-entry group ${plPlayingEntryId === entry.id ? 'playing' : ''} ${plDragOverId === entry.id ? 'drag-over' : ''}`}
                        style={{ animationDelay: `${Math.min(idx, 20) * 15}ms` }}
                        draggable
                        onDragStart={e => { e.dataTransfer.setData('text/plain', entry.id); e.dataTransfer.effectAllowed = 'move'; }}
                        onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setPlDragOverId(entry.id); }}
                        onDragLeave={() => setPlDragOverId(null)}
                        onDrop={e => { e.preventDefault(); const fromId = e.dataTransfer.getData('text/plain'); if (fromId && fromId !== entry.id) reorderPlaylistEntries(pl.id, fromId, entry.id); }}
                        onClick={() => playPlaylistEntry(entry)}
                      >
                        {/* Drag handle */}
                        <div className="pl-drag-handle absolute top-2 left-2 z-10" onMouseDown={e => e.stopPropagation()}>
                          <GripVertical className="w-4 h-4" />
                        </div>

                        {/* Logo */}
                        <div className="pl-logo-square flex-shrink-0 relative w-16 h-16 rounded-xl overflow-hidden flex items-center justify-center mb-3 transition-transform duration-300 group-hover:scale-105">
                          <PlaylistEntryLogo logo={entry.logo} />
                        </div>

                        {/* Info */}
                        <div className="flex flex-col min-w-0 w-full flex-1 gap-1.5 items-center text-center overflow-hidden">
                          {plEditingEntryId === entry.id ? (
                            <input
                              autoFocus
                              defaultValue={entry.name}
                              className="bg-white/10 text-white text-xs rounded px-1.5 py-0.5 outline-none border border-white/20 w-full text-center"
                              onBlur={e => renamePlaylistEntry(pl.id, entry.id, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') renamePlaylistEntry(pl.id, entry.id, (e.target as HTMLInputElement).value); if (e.key === 'Escape') setPlEditingEntryId(null); }}
                              onClick={e => e.stopPropagation()}
                            />
                          ) : (
                            <PlCardMarquee text={entry.name} className="w-full" textClassName="text-xs font-medium text-white/90 leading-tight w-full" />
                          )}
                          <div className="flex items-center gap-1.5 justify-center flex-nowrap w-full overflow-hidden">
                            {entry.group && (
                              <PlCardMarquee
                                text={entry.group}
                                className="max-w-[60px] flex-shrink-0"
                                textClassName="text-[10px] text-white/50 uppercase leading-none"
                                style={{ flex: '0 1 auto' }}
                              />
                            )}
                            {entry.duration > 0 && (
                              <span className="text-[10px] text-white/25 flex-shrink-0">
                                {entry.duration >= 3600
                                  ? `${Math.floor(entry.duration / 3600)}:${String(Math.floor((entry.duration % 3600) / 60)).padStart(2, '0')}:${String(entry.duration % 60).padStart(2, '0')}`
                                  : `${Math.floor(entry.duration / 60)}:${String(entry.duration % 60).padStart(2, '0')}`
                                }
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="absolute top-2 right-2 flex flex-col items-center gap-1 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" onClick={e => e.stopPropagation()}>
                          <button
                            className="p-1.5 rounded-full text-white/20 hover:text-yellow-400 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                            onClick={() => toggleFavorite(pl.id, entry.id)}
                            title="Toggle favorite"
                          >
                            {entry.isFavorite ? <StarFilled className="w-3.5 h-3.5 text-yellow-400" /> : <Star className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            className="p-1.5 rounded-full text-white/20 hover:text-white/80 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                            onClick={() => setPlEditingEntryId(entry.id)}
                            title="Rename"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            className="p-1.5 rounded-full text-white/20 hover:text-red-400 hover:bg-white/10 transition-colors border-none bg-black/20 backdrop-blur-md cursor-pointer"
                            onClick={() => deletePlaylistEntry(pl.id, entry.id)}
                            title="Remove"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                  {/* Lazy loading sentinel */}
                  {hasMore && <div ref={plSentinelRef} className="col-span-full h-12 flex items-center justify-center w-full mt-2"><Loader2 className="w-5 h-5 text-white/20 animate-spin" /></div>}
                </VerticalFadeScrollArea>
              </motion.div>
            );
          })()
        )}
      </AnimatePresence>
    </div>
  );
};
