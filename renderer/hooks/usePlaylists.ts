import { useState, useRef, useEffect, useCallback } from "react";
import type { MutableRefObject } from "react";
import type { Playlist, PlaylistEntry } from "../types/media";
import type { DrmSessionConfig } from "../playback/drm-config";
import { getElectronApi } from "../electron-bridge";
import { parseM3U as parseM3UContent } from "../utils/m3u-parser";
import { isM3uPlaylistText, fetchRemotePlaylistText } from "../playlist-manager";

export interface UsePlaylistsParams {
  activePlaylistIdRef: MutableRefObject<string | null>;
  plPlayingEntryIdRef: MutableRefObject<string | null>;
  playlistsRef: MutableRefObject<Playlist[]>;
  playNextEntryRef: MutableRefObject<() => void>;
  playPrevEntryRef: MutableRefObject<() => void>;
  multiFileQueueRef: MutableRefObject<{ name: string; filePath?: string; file?: File | null }[]>;
  multiFileQueueIndexRef: MutableRefObject<number>;
  localFolderQueueRef: MutableRefObject<{ name: string; filePath: string }[]>;
  folderFiles: { name: string; id: string; url?: string; filePath?: string }[];
  folderFilesRef: MutableRefObject<{ name: string; id: string; url?: string; filePath?: string }[]>;
  selectedFolder: string;
  selectedFolderRef: MutableRefObject<string | null>;
  setSelectedFolder: (folder: string) => void;
  currentFolderId: string | null;
  videoTitle: string;
  currentLocalFilePathRef: MutableRefObject<string>;
  activeOnlineUrlRef: MutableRefObject<string | null>;
  videoSrcRef: MutableRefObject<string>;
  stableVideoTitleRef: MutableRefObject<string>;
  pendingDrmKeysForNextStreamRef: MutableRefObject<Record<string, string> | null>;
  pendingDrmConfigForNextStreamRef?: MutableRefObject<DrmSessionConfig | null>;
  setVideoTitle: (title: string) => void;
  setIsLoaderOpen: (open: boolean) => void;
  setLoaderTab: (tab: "local" | "online" | "playlist") => void;
  loadLocalFileSource: (input: { fileName: string; filePath?: string; file?: File | null }) => Promise<void>;
  handleLoadUrl: (url: string, customReferer?: string, httpHeaders?: Record<string, string>, isFromPlaylist?: boolean) => Promise<void>;
  playAlbumFile: (url: string, title: string) => void;
  playFolderFile: (folderId: string, fileName: string) => Promise<void>;
  playAlbumFileWithCdn: (fileId: string, fileName: string) => Promise<void>;
}

export function usePlaylists(params: UsePlaylistsParams) {
  const {
    activePlaylistIdRef,
    plPlayingEntryIdRef,
    playlistsRef,
    playNextEntryRef,
    playPrevEntryRef,
    multiFileQueueRef,
    multiFileQueueIndexRef,
    localFolderQueueRef,
    folderFiles,
    folderFilesRef,
    selectedFolder,
    selectedFolderRef,
    setSelectedFolder,
    currentFolderId,
    videoTitle,
    currentLocalFilePathRef,
    activeOnlineUrlRef,
    videoSrcRef,
    stableVideoTitleRef,
    pendingDrmKeysForNextStreamRef,
    pendingDrmConfigForNextStreamRef,
    setVideoTitle,
    setIsLoaderOpen,
    setLoaderTab,
    loadLocalFileSource,
    handleLoadUrl,
    playAlbumFile,
    playFolderFile,
    playAlbumFileWithCdn,
  } = params;

  const [playlists, setPlaylists] = useState<Playlist[]>([]);

  useEffect(() => {
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('load-playlists').then((data: any) => {
        if (Array.isArray(data)) setPlaylists(data);
      }).catch((e: any) => {
        console.error('Failed to load playlists via IPC', e);
      });
    } else {
      try {
        const stored = localStorage.getItem('aether_playlists');
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed)) setPlaylists(parsed);
        }
      } catch (e) {
        console.error('Failed to load playlists from localStorage', e);
      }
    }
  }, []);

  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [plSearchQuery, setPlSearchQuery] = useState('');
  const [plGroupFilter, setPlGroupFilter] = useState('all');
  const [plSortMode, setPlSortMode] = useState<'original' | 'az' | 'za' | 'duration'>('original');
  const [plShowFavoritesOnly, setPlShowFavoritesOnly] = useState(false);
  const [plPlayingEntryId, setPlPlayingEntryId] = useState<string | null>(null);
  const [plEditingEntryId, setPlEditingEntryId] = useState<string | null>(null);
  const [plListRenamingId, setPlListRenamingId] = useState<string | null>(null);
  const [plDragOverId, setPlDragOverId] = useState<string | null>(null);
  const [plImportMode, setPlImportMode] = useState(false);
  const [plImportUrl, setPlImportUrl] = useState('');
  const [plRefreshing, setPlRefreshing] = useState(false);
  const plScrollRef = useRef<HTMLDivElement>(null);
  const plSentinelRef = useRef<HTMLDivElement>(null);
  const [plVisibleCount, setPlVisibleCount] = useState(50);

  useEffect(() => { activePlaylistIdRef.current = activePlaylistId; }, [activePlaylistId, activePlaylistIdRef]);
  useEffect(() => { plPlayingEntryIdRef.current = plPlayingEntryId; }, [plPlayingEntryId, plPlayingEntryIdRef]);
  useEffect(() => { playlistsRef.current = playlists; }, [playlists, playlistsRef]);

  const persistPlaylists = useCallback((updated: Playlist[]) => {
    setPlaylists(updated);
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('save-playlists', updated).catch(() => { });
    } else {
      try { localStorage.setItem('aether_playlists', JSON.stringify(updated)); } catch { }
    }
  }, []);

  const parseM3U = useCallback((text: string, sourceName: string): { entries: PlaylistEntry[]; groups: string[] } => {
    return parseM3UContent(text, sourceName);
  }, []);

  const importPlaylistFromFile = useCallback(async () => {
    const importContent = async (fileName: string, filePath: string, content: string) => {
      if (!content) return;

      // ── Direct video playback fallback ──
      if (!isM3uPlaylistText(content, filePath || fileName)) {
        setPlImportMode(false);
        await loadLocalFileSource({ fileName, filePath, file: null });
        setIsLoaderOpen(false);
        return;
      }

      const name = fileName.replace(/\.(m3u8?|m3u)$/i, '') || 'Untitled Playlist';
      const { entries, groups } = parseM3U(content, name);

      const pl: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        source: 'local',
        sourceUrl: filePath || fileName,
        entries,
        groups,
        lastUpdated: Date.now(),
        autoRefresh: false,
      };

      persistPlaylists([...playlists, pl]);
      setActivePlaylistId(pl.id);
      setPlImportMode(false);
    };

    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.m3u,.m3u8';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const content = await file.text();
          if (!isM3uPlaylistText(content, file.name)) {
            setPlImportMode(false);
            await loadLocalFileSource({ fileName: file.name, filePath: '', file });
            setIsLoaderOpen(false);
            return;
          }
          await importContent(file.name, '', content);
        } catch (err) {
          console.error('[PLAYLIST] Browser import failed:', err);
        }
      };
      input.click();
      return;
    }

    try {
      const result = await electron.ipcRenderer.invoke('dialog:openFile', {
        title: 'Open Playlist',
        filters: [
          { name: 'M3U Playlists', extensions: ['m3u', 'm3u8'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (!result) return;

      const filePath = typeof result === 'string' ? result : result?.path || result?.filePaths?.[0];
      if (!filePath) return;

      const content = await electron.ipcRenderer.invoke('read-file-text', filePath);
      if (!content) return;

      const fileName = String(filePath).split(/[\\/]/).pop() || 'Local Video';
      await importContent(fileName, filePath, content);
    } catch (err) {
      console.error('[PLAYLIST] Import failed:', err);
    }
  }, [playlists, parseM3U, persistPlaylists, loadLocalFileSource, setIsLoaderOpen]);

  const importPlaylistFromUrl = useCallback(async (url: string) => {
    if (!url.trim()) return;
    setPlRefreshing(true);
    try {
      const resp = await fetchRemotePlaylistText(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = resp.text;

      // ── Direct video URL fallback ──
      const isM3U = isM3uPlaylistText(text, url);
      if (!isM3U) {
        const directVideoExts = /\.(mp4|mkv|avi|mov|webm|flv|wmv|ts|m2ts|mpg|mpeg|m4v|3gp|ogv)(\?|$)/i;
        const contentType = resp.contentType || '';
        const looksLikeVideo =
          directVideoExts.test(url) ||
          contentType.startsWith('video/') ||
          contentType.includes('octet-stream');

        if (looksLikeVideo) {
          setPlImportMode(false);
          setPlImportUrl('');
          setPlRefreshing(false);
          setLoaderTab('online');
          await handleLoadUrl(url);
          setIsLoaderOpen(false);
          return;
        }

        console.warn('[PLAYLIST] URL does not appear to be an M3U playlist or direct video:', url);
        setPlRefreshing(false);
        return;
      }

      const name = url.split('/').pop()?.split('?')[0]?.replace(/\.(m3u8?|m3u)$/i, '') || 'Remote Playlist';
      const { entries, groups } = parseM3U(text, name);

      const pl: Playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        source: 'remote',
        sourceUrl: url,
        entries,
        groups,
        lastUpdated: Date.now(),
        autoRefresh: true,
      };

      persistPlaylists([...playlists, pl]);
      setActivePlaylistId(pl.id);
      setPlImportMode(false);
      setPlImportUrl('');
    } catch (err) {
      console.error('[PLAYLIST] Remote import failed:', err);
    } finally {
      setPlRefreshing(false);
    }
  }, [playlists, parseM3U, persistPlaylists, handleLoadUrl, setIsLoaderOpen, setLoaderTab]);

  const refreshPlaylist = useCallback(async (playlistId: string) => {
    const pl = playlists.find(p => p.id === playlistId);
    if (!pl) return;
    setPlRefreshing(true);

    try {
      let text = '';
      if (pl.source === 'remote') {
        const resp = await fetchRemotePlaylistText(pl.sourceUrl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        text = resp.text;
      } else {
        const electron = getElectronApi();
        if (electron?.ipcRenderer?.invoke) {
          text = await electron.ipcRenderer.invoke('read-file-text', pl.sourceUrl);
        }
      }

      if (!text) { setPlRefreshing(false); return; }

      const { entries: newEntries, groups } = parseM3U(text, pl.name);

      // Preserve favorites and hidden status from old entries
      const oldMap = new Map(pl.entries.map(e => [e.url, e]));
      for (const entry of newEntries) {
        const old = oldMap.get(entry.url);
        if (old) {
          entry.isFavorite = old.isFavorite;
          entry.isHidden = old.isHidden;
          if (old.name !== entry.name && old.name !== entry.url.split('/').pop()?.split('?')[0]) {
            entry.name = old.name; // Preserve user renames
          }
        }
      }

      const updated = playlists.map(p => p.id === playlistId ? {
        ...p,
        entries: newEntries,
        groups,
        lastUpdated: Date.now(),
      } : p);
      persistPlaylists(updated);
    } catch (err) {
      console.error('[PLAYLIST] Refresh failed:', err);
    } finally {
      setPlRefreshing(false);
    }
  }, [playlists, parseM3U, persistPlaylists]);

  // Auto-refresh remote playlists on startup
  useEffect(() => {
    const toRefresh = playlists.filter(p => p.source === 'remote' && p.autoRefresh);
    if (toRefresh.length === 0) return;
    const timer = setTimeout(() => {
      toRefresh.forEach(p => {
        void refreshPlaylist(p.id);
      });
    }, 3000); // Delay to not block startup
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only on mount

  const deletePlaylist = useCallback((playlistId: string) => {
    persistPlaylists(playlists.filter(p => p.id !== playlistId));
    if (activePlaylistId === playlistId) setActivePlaylistId(null);
  }, [playlists, activePlaylistId, persistPlaylists]);

  const togglePlaylistAutoRefresh = useCallback((playlistId: string) => {
    const updated = playlists.map(p => p.id === playlistId ? { ...p, autoRefresh: !p.autoRefresh } : p);
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const toggleFavorite = useCallback((playlistId: string, entryId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, isFavorite: !e.isFavorite } : e) };
    });
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const renamePlaylistEntry = useCallback((playlistId: string, entryId: string, newName: string) => {
    if (!newName.trim()) return;
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, name: newName.trim() } : e) };
    });
    persistPlaylists(updated);
    setPlEditingEntryId(null);
  }, [playlists, persistPlaylists]);

  const renamePlaylist = useCallback((playlistId: string, newName: string) => {
    if (!newName.trim()) {
      setPlListRenamingId(null);
      return;
    }
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, name: newName.trim() };
    });
    persistPlaylists(updated);
    setPlListRenamingId(null);
  }, [playlists, persistPlaylists]);

  const deletePlaylistEntry = useCallback((playlistId: string, entryId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      return { ...p, entries: p.entries.map(e => e.id === entryId ? { ...e, isHidden: true } : e) };
    });
    persistPlaylists(updated);
  }, [playlists, persistPlaylists]);

  const reorderPlaylistEntries = useCallback((playlistId: string, fromId: string, toId: string) => {
    const updated = playlists.map(p => {
      if (p.id !== playlistId) return p;
      const arr = [...p.entries];
      const fromIdx = arr.findIndex(e => e.id === fromId);
      const toIdx = arr.findIndex(e => e.id === toId);
      if (fromIdx < 0 || toIdx < 0) return p;
      const [moved] = arr.splice(fromIdx, 1);
      arr.splice(toIdx, 0, moved);
      return { ...p, entries: arr };
    });
    persistPlaylists(updated);
    setPlDragOverId(null);
  }, [playlists, persistPlaylists]);

  const exportPlaylist = useCallback((playlist: Playlist) => {
    const lines = ['#EXTM3U'];
    for (const entry of playlist.entries) {
      if (entry.isHidden) continue;
      let extInf = `#EXTINF:${entry.duration}`;
      if (entry.logo) extInf += ` tvg-logo="${entry.logo}"`;
      if (entry.group) extInf += ` group-title="${entry.group}"`;
      extInf += `,${entry.name}`;
      lines.push(extInf);

      if (entry.drmKeys && Object.keys(entry.drmKeys).length > 0) {
        lines.push('#KODIPROP:inputstream.adaptive.license_type=clearkey');
        const licenseKeys = Object.entries(entry.drmKeys).map(([kid, k]) => `${kid}:${k}`).join(',');
        lines.push(`#KODIPROP:inputstream.adaptive.license_key=${licenseKeys}`);
      } else if (entry.drmConfig && entry.drmConfig.scheme !== 'none') {
        lines.push(`#KODIPROP:inputstream.adaptive.license_type=${entry.drmConfig.scheme}`);
        const serverUrl =
          entry.drmConfig.servers?.['com.widevine.alpha'] ||
          entry.drmConfig.servers?.['com.microsoft.playready'] ||
          Object.values(entry.drmConfig.servers || {})[0];
        if (serverUrl) {
          const headerSuffix = entry.drmConfig.licenseHeaders && Object.keys(entry.drmConfig.licenseHeaders).length > 0
            ? `|${Object.entries(entry.drmConfig.licenseHeaders).map(([k, v]) => `${k}=${v}`).join('&')}`
            : '';
          lines.push(`#KODIPROP:inputstream.adaptive.license_key=${serverUrl}${headerSuffix}`);
        }
      }

      lines.push(entry.url);
    }
    const blob = new Blob([lines.join('\n')], { type: 'audio/x-mpegurl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${playlist.name}.m3u`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, []);

  const playPlaylistEntry = useCallback((entry: PlaylistEntry) => {
    setPlPlayingEntryId(entry.id);
    setIsLoaderOpen(false);
    // Strip surrounding quotes that some M3U editors/tools leave around file paths
    const url = entry.url.replace(/^["']+|["']+$/g, "").trim();
    if (/^[a-zA-Z]:[\\/]/.test(url) || url.startsWith('/') || url.startsWith('file://')) {
      void loadLocalFileSource({ fileName: entry.name, filePath: url, file: null });
    } else {
      // Pass IPTV httpHeaders (cookie, user-agent, referer) from M3U metadata
      const referer = entry.httpHeaders?.['referer'] || undefined;
      pendingDrmKeysForNextStreamRef.current = entry.drmKeys || null;
      if (pendingDrmConfigForNextStreamRef) {
        pendingDrmConfigForNextStreamRef.current = entry.drmConfig || null;
      }
      void handleLoadUrl(url, referer, entry.httpHeaders, true);
    }
    setVideoTitle(entry.name);
    stableVideoTitleRef.current = entry.name;
  }, [handleLoadUrl, loadLocalFileSource, pendingDrmKeysForNextStreamRef, pendingDrmConfigForNextStreamRef, setIsLoaderOpen, setVideoTitle, stableVideoTitleRef]);

  const playNextEntry = useCallback(() => {
    console.log('[QUEUE] playNextEntry triggered');

    // ── 1. Check Active M3U Playlist ──
    const plId = activePlaylistIdRef.current || activePlaylistId;
    if (plId) {
      const plList = playlistsRef.current.length ? playlistsRef.current : playlists;
      const pl = plList.find(p => p.id === plId);
      if (pl) {
        const visible = pl.entries.filter(e => !e.isHidden);
        const playingId = plPlayingEntryIdRef.current || plPlayingEntryId;
        let currentIdx = visible.findIndex(e => e.id === playingId);
        if (currentIdx < 0) {
          const curUrl = currentLocalFilePathRef.current || activeOnlineUrlRef.current || videoSrcRef.current;
          currentIdx = visible.findIndex(e => e.url === curUrl || e.name === videoTitle);
        }
        if (currentIdx >= 0 && currentIdx < visible.length - 1) {
          const next = visible[currentIdx + 1];
          if (next) {
            console.log('[QUEUE] Playing next playlist entry:', next.name);
            playPlaylistEntry(next);
            return;
          }
        }
      }
    }

    // ── 2. Check Multi-File Dropped/Picked Queue ──
    if (multiFileQueueRef.current.length > 1) {
      const q = multiFileQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = multiFileQueueIndexRef.current;
      if (curIdx < 0) {
        curIdx = q.findIndex(item => (item.filePath && item.filePath === curPath) || item.name === videoTitle);
      }
      if (curIdx >= 0 && curIdx < q.length - 1) {
        const nextIdx = curIdx + 1;
        const next = q[nextIdx];
        multiFileQueueIndexRef.current = nextIdx;
        setSelectedFolder(next.filePath || next.name);
        selectedFolderRef.current = next.filePath || next.name;
        console.log('[QUEUE] Playing next multi-file queue entry:', next.name);
        void loadLocalFileSource({
          fileName: next.name,
          filePath: next.filePath,
          file: next.file || null,
        });
        return;
      }
    }

    // ── 3. Check Online Album / Folder Files (`folderFiles`) ──
    const ff = folderFilesRef.current.length ? folderFilesRef.current : folderFiles;
    if (ff.length > 1) {
      const curSelected = selectedFolderRef.current || selectedFolder;
      const curLocal = currentLocalFilePathRef.current;
      const curOnline = activeOnlineUrlRef.current;
      const curIdx = ff.findIndex(f => f.id === curSelected || (f.filePath && f.filePath === curLocal) || (f.url && f.url === curOnline) || f.name === videoTitle);
      if (curIdx >= 0 && curIdx < ff.length - 1) {
        const next = ff[curIdx + 1];
        console.log('[QUEUE] Playing next album/folder entry:', next.name);
        setSelectedFolder(next.id);
        selectedFolderRef.current = next.id;
        if (next.url) {
          playAlbumFile(next.url, next.name);
        } else if (currentFolderId) {
          void playFolderFile(currentFolderId, next.name);
        } else if ((next as any).filePath) {
          void loadLocalFileSource({ fileName: next.name, filePath: (next as any).filePath, file: null });
        } else {
          void playAlbumFileWithCdn(next.id, next.name);
        }
        return;
      }
    }

    // ── 4. Check Local Folder Sibling Queue ──
    if (localFolderQueueRef.current.length > 1) {
      const lq = localFolderQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      const curIdx = lq.findIndex(f => f.filePath === curPath || f.name === videoTitle);
      if (curIdx >= 0 && curIdx < lq.length - 1) {
        const next = lq[curIdx + 1];
        console.log('[QUEUE] Playing next local folder sibling entry:', next.name);
        setSelectedFolder(next.filePath);
        selectedFolderRef.current = next.filePath;
        void loadLocalFileSource({ fileName: next.name, filePath: next.filePath, file: null });
        return;
      }
    }

    console.log('[QUEUE] No next entry available to play');
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry, folderFiles, selectedFolder, currentFolderId, videoTitle, loadLocalFileSource, activePlaylistIdRef, playlistsRef, plPlayingEntryIdRef, currentLocalFilePathRef, activeOnlineUrlRef, videoSrcRef, multiFileQueueRef, multiFileQueueIndexRef, setSelectedFolder, selectedFolderRef, folderFilesRef, playAlbumFile, playFolderFile, playAlbumFileWithCdn, localFolderQueueRef]);

  useEffect(() => {
    playNextEntryRef.current = playNextEntry;
  }, [playNextEntry, playNextEntryRef]);

  const playPrevEntry = useCallback(() => {
    console.log('[QUEUE] playPrevEntry triggered');

    // ── 1. Check Active M3U Playlist ──
    const plId = activePlaylistIdRef.current || activePlaylistId;
    if (plId) {
      const plList = playlistsRef.current.length ? playlistsRef.current : playlists;
      const pl = plList.find(p => p.id === plId);
      if (pl) {
        const visible = pl.entries.filter(e => !e.isHidden);
        const playingId = plPlayingEntryIdRef.current || plPlayingEntryId;
        let currentIdx = visible.findIndex(e => e.id === playingId);
        if (currentIdx < 0) {
          const curUrl = currentLocalFilePathRef.current || activeOnlineUrlRef.current || videoSrcRef.current;
          currentIdx = visible.findIndex(e => e.url === curUrl || e.name === videoTitle);
        }
        if (currentIdx > 0) {
          const prev = visible[currentIdx - 1];
          if (prev) {
            console.log('[QUEUE] Playing previous playlist entry:', prev.name);
            playPlaylistEntry(prev);
            return;
          }
        }
      }
    }

    // ── 2. Check Multi-File Dropped/Picked Queue ──
    if (multiFileQueueRef.current.length > 1) {
      const q = multiFileQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      let curIdx = multiFileQueueIndexRef.current;
      if (curIdx < 0) {
        curIdx = q.findIndex(item => (item.filePath && item.filePath === curPath) || item.name === videoTitle);
      }
      if (curIdx > 0) {
        const prevIdx = curIdx - 1;
        const prev = q[prevIdx];
        multiFileQueueIndexRef.current = prevIdx;
        setSelectedFolder(prev.filePath || prev.name);
        selectedFolderRef.current = prev.filePath || prev.name;
        console.log('[QUEUE] Playing previous multi-file queue entry:', prev.name);
        void loadLocalFileSource({
          fileName: prev.name,
          filePath: prev.filePath,
          file: prev.file || null,
        });
        return;
      }
    }

    // ── 3. Check Online Album / Folder Files (`folderFiles`) ──
    const ff = folderFilesRef.current.length ? folderFilesRef.current : folderFiles;
    if (ff.length > 1) {
      const curSelected = selectedFolderRef.current || selectedFolder;
      const curLocal = currentLocalFilePathRef.current;
      const curOnline = activeOnlineUrlRef.current;
      const curIdx = ff.findIndex(f => f.id === curSelected || (f.filePath && f.filePath === curLocal) || (f.url && f.url === curOnline) || f.name === videoTitle);
      if (curIdx > 0) {
        const prev = ff[curIdx - 1];
        console.log('[QUEUE] Playing previous album/folder entry:', prev.name);
        setSelectedFolder(prev.id);
        selectedFolderRef.current = prev.id;
        if (prev.url) {
          playAlbumFile(prev.url, prev.name);
        } else if (currentFolderId) {
          void playFolderFile(currentFolderId, prev.name);
        } else if ((prev as any).filePath) {
          void loadLocalFileSource({ fileName: prev.name, filePath: (prev as any).filePath, file: null });
        } else {
          void playAlbumFileWithCdn(prev.id, prev.name);
        }
        return;
      }
    }

    // ── 4. Check Local Folder Sibling Queue ──
    if (localFolderQueueRef.current.length > 1) {
      const lq = localFolderQueueRef.current;
      const curPath = currentLocalFilePathRef.current;
      const curIdx = lq.findIndex(f => f.filePath === curPath || f.name === videoTitle);
      if (curIdx > 0) {
        const prev = lq[curIdx - 1];
        console.log('[QUEUE] Playing previous local folder sibling entry:', prev.name);
        setSelectedFolder(prev.filePath);
        selectedFolderRef.current = prev.filePath;
        void loadLocalFileSource({ fileName: prev.name, filePath: prev.filePath, file: null });
        return;
      }
    }

    console.log('[QUEUE] No previous entry available to play');
  }, [activePlaylistId, plPlayingEntryId, playlists, playPlaylistEntry, folderFiles, selectedFolder, currentFolderId, videoTitle, loadLocalFileSource, activePlaylistIdRef, playlistsRef, plPlayingEntryIdRef, currentLocalFilePathRef, activeOnlineUrlRef, videoSrcRef, multiFileQueueRef, multiFileQueueIndexRef, setSelectedFolder, selectedFolderRef, folderFilesRef, playAlbumFile, playFolderFile, playAlbumFileWithCdn, localFolderQueueRef]);

  useEffect(() => {
    playPrevEntryRef.current = playPrevEntry;
  }, [playPrevEntry, playPrevEntryRef]);

  // Lazy loading: IntersectionObserver for sentinel
  useEffect(() => {
    let observer: IntersectionObserver | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attach = () => {
      const sentinel = plSentinelRef.current;
      if (!sentinel) {
        // Sentinel may not be in DOM yet (AnimatePresence), retry shortly
        retryTimer = setTimeout(attach, 150);
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setPlVisibleCount(prev => prev + 50);
          }
        },
        { root: plScrollRef.current, threshold: 0.1 }
      );
      observer.observe(sentinel);
    };

    attach();

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      if (observer) observer.disconnect();
    };
  }, [activePlaylistId, plSearchQuery, plGroupFilter, plSortMode, plShowFavoritesOnly, plVisibleCount]);

  // Reset visible count when filters change
  useEffect(() => {
    setPlVisibleCount(50);
  }, [plSearchQuery, plGroupFilter, plSortMode, plShowFavoritesOnly, activePlaylistId]);

  return {
    playlists,
    setPlaylists,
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
    setPlPlayingEntryId,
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
    setPlRefreshing,
    plScrollRef,
    plSentinelRef,
    plVisibleCount,
    setPlVisibleCount,
    persistPlaylists,
    parseM3U,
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
    playNextEntry,
    playPrevEntry,
  };
}
