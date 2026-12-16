import type { DrmSessionConfig } from "../playback/drm-config.ts";

export interface Chapter {
  id: number | string;
  startTime: number;
  endTime: number;
  title: string;
}

export interface ChapterPart {
  id: string;
  startTime: number;
  title: string;
}

export interface PlaylistEntry {
  id: string;
  name: string;
  url: string;
  duration: number;
  group: string;
  logo: string;
  originalIndex: number;
  isHidden: boolean;
  isFavorite: boolean;
  httpHeaders?: Record<string, string>;
  drmKeys?: Record<string, string>;
  drmConfig?: DrmSessionConfig;
}

export interface Playlist {
  id: string;
  name: string;
  source: 'local' | 'remote';
  sourceUrl: string;
  entries: PlaylistEntry[];
  groups: string[];
  lastUpdated: number;
  autoRefresh: boolean;
}
