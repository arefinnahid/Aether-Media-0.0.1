import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { CustomSelect, type SelectOption } from './custom-select';
import {
  Search, PlayIcon, Video, Volume1, Download, Globe,
  Monitor, KeyboardIcon, Info, X, Folder,
  ClosedCaptioning, CaseUpper
} from './icons';
import { getElectronApi } from './electron-bridge';

// Compile-time feature flag: true when built with `npm run build:pw`
declare const __AETHER_PW__: boolean;

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface AetherPreferences {
  // Playback
  resumePlayback: boolean;
  autoplayNext: boolean;
  defaultSpeed: number;
  seekStep: number;

  // Video
  hardwareAcceleration: boolean;

  // Audio
  audioOutputDevice: string;
  preferredAudioLang: string;

  // Subtitles
  subtitleFontSize: number;
  subtitleFontFamily: string;
  subtitleColor: string;
  subtitleFontWeight: number;
  subtitleBgFill: string;
  subtitleTextBorder: string;
  subtitleBorderColor: string;
  subtitleRenderQuality: number;
  subtitleSyncOffset: number;

  // Downloads
  downloadSavePath: string;
  downloadOutputFormat: 'mp4' | 'mkv' | 'original';
  maxConcurrentDownloads: number;
  downloadProxy: string;
  downloadThreads: number;
  downloadAdaptiveThreads: boolean;
  downloadMaxRetries: number;
  downloadMemoryBudget: number;
  downloadWriteBuffer: number;
  downloadSpeedSmoothing: 'smooth' | 'balanced' | 'responsive';
  downloadDiskSpaceCheck: boolean;
  downloadMultiAudioPolicy: 'pause_ask' | 'skip_failed_dubs';
  recRemuxEnabled: boolean;
  recOutputFormat: 'mp4' | 'mkv' | 'webm';
  recBitratePreset: 'high' | 'medium' | 'low';

  // Network  // ADVANCED
  bufferTarget: number;
  bandwidthCap: number;

  // Interface
  reducedMotion: boolean;
  tooltipDelay: number;
}

const PREF_DEFAULTS: AetherPreferences = {
  resumePlayback: true,
  autoplayNext: true,
  defaultSpeed: 1,
  seekStep: 5,
  hardwareAcceleration: true,
  subtitleFontSize: 28,
  subtitleFontFamily: 'Google Sans',
  subtitleColor: '#ffffff',
  subtitleFontWeight: 400,
  subtitleBgFill: 'none',
  subtitleTextBorder: 'thick',
  subtitleBorderColor: '#000000',
  subtitleRenderQuality: 1.0,
  preferredAudioLang: 'media',
  subtitleSyncOffset: 0,
  audioOutputDevice: 'default',
  downloadSavePath: '',
  downloadOutputFormat: 'mp4',
  maxConcurrentDownloads: 3,
  downloadProxy: '',
  downloadThreads: 16,
  downloadAdaptiveThreads: true,
  downloadMaxRetries: 10,
  downloadMemoryBudget: 64,
  downloadWriteBuffer: 512,
  downloadSpeedSmoothing: 'balanced',
  downloadDiskSpaceCheck: true,
  downloadMultiAudioPolicy: 'pause_ask',
  recRemuxEnabled: true,
  recOutputFormat: 'mp4',
  recBitratePreset: 'high',
  bufferTarget: 15,        // ADVANCED
  bandwidthCap: 0,         // ADVANCED — 0 = unlimited
  reducedMotion: false,
  tooltipDelay: 400,
};

type PrefKey = keyof AetherPreferences;

// ── Persistence Helpers ──

const LS_PREFIX = 'pref_';

function loadPref<K extends PrefKey>(key: K): AetherPreferences[K] {
  try {
    let raw = localStorage.getItem(LS_PREFIX + key);
    if (key === 'downloadSavePath' && (!raw || raw === '')) {
      raw = localStorage.getItem('dl_save_path');
    } else if (key === 'downloadOutputFormat' && raw === null) {
      raw = localStorage.getItem('dl_output_format');
      if (raw === null) {
        const legacyRec = localStorage.getItem('rec_output_format');
        if (legacyRec === 'mp4' || legacyRec === 'mkv') raw = legacyRec;
      }
    } else if (key === 'downloadProxy' && (raw === null || raw === '')) {
      raw = localStorage.getItem('dl_proxy');
    } else if (key === 'downloadThreads' && raw === null) {
      raw = localStorage.getItem('dl_threads');
    } else if (key === 'downloadAdaptiveThreads' && raw === null) {
      raw = localStorage.getItem('dl_adaptive_threads');
    } else if (key === 'downloadMaxRetries' && raw === null) {
      raw = localStorage.getItem('dl_max_retries');
    } else if (key === 'downloadMemoryBudget' && raw === null) {
      raw = localStorage.getItem('dl_memory_budget');
    } else if (key === 'downloadWriteBuffer' && raw === null) {
      raw = localStorage.getItem('dl_write_buffer');
    } else if (key === 'downloadSpeedSmoothing' && raw === null) {
      raw = localStorage.getItem('dl_speed_smoothing');
    } else if (key === 'downloadDiskSpaceCheck' && raw === null) {
      raw = localStorage.getItem('dl_disk_space_check');
    } else if (key === 'downloadMultiAudioPolicy' && raw === null) {
      raw = localStorage.getItem('dl_multi_audio_policy');
    } else if (key === 'recRemuxEnabled' && raw === null) {
      raw = localStorage.getItem('rec_remux_enabled');
    } else if (key === 'recOutputFormat' && raw === null) {
      raw = localStorage.getItem('rec_output_format');
    } else if (key === 'recBitratePreset' && raw === null) {
      raw = localStorage.getItem('rec_bitrate_preset');
    } else if (key === 'bufferTarget' && (raw === null || raw === '20' || raw === '60')) {
      return 15 as AetherPreferences[K];
    }
    if (raw === null) return PREF_DEFAULTS[key];
    const def = PREF_DEFAULTS[key];
    if (typeof def === 'boolean') return (raw === 'true') as AetherPreferences[K];
    if (typeof def === 'number') {
      const n = Number(raw);
      return (isNaN(n) ? def : n) as AetherPreferences[K];
    }
    return raw as AetherPreferences[K];
  } catch {
    return PREF_DEFAULTS[key];
  }
}

function savePref<K extends PrefKey>(key: K, value: AetherPreferences[K]) {
  try {
    localStorage.setItem(LS_PREFIX + key, String(value));
    if (key === 'downloadSavePath') {
      localStorage.setItem('dl_save_path', String(value));
    } else if (key === 'downloadOutputFormat') {
      localStorage.setItem('dl_output_format', String(value));
    } else if (key === 'downloadProxy') {
      localStorage.setItem('dl_proxy', String(value));
    } else if (key === 'downloadThreads') {
      localStorage.setItem('dl_threads', String(value));
    } else if (key === 'downloadAdaptiveThreads') {
      localStorage.setItem('dl_adaptive_threads', String(value));
    } else if (key === 'downloadMaxRetries') {
      localStorage.setItem('dl_max_retries', String(value));
    } else if (key === 'downloadMemoryBudget') {
      localStorage.setItem('dl_memory_budget', String(value));
    } else if (key === 'downloadWriteBuffer') {
      localStorage.setItem('dl_write_buffer', String(value));
    } else if (key === 'downloadSpeedSmoothing') {
      localStorage.setItem('dl_speed_smoothing', String(value));
    } else if (key === 'downloadDiskSpaceCheck') {
      localStorage.setItem('dl_disk_space_check', String(value));
    } else if (key === 'downloadMultiAudioPolicy') {
      localStorage.setItem('dl_multi_audio_policy', String(value));
    } else if (key === 'recRemuxEnabled') {
      localStorage.setItem('rec_remux_enabled', String(value));
    } else if (key === 'recOutputFormat') {
      localStorage.setItem('rec_output_format', String(value));
    } else if (key === 'recBitratePreset') {
      localStorage.setItem('rec_bitrate_preset', String(value));
    }
  } catch { /* quota exceeded — ignore */ }
}

function loadAllPrefs(): AetherPreferences {
  const prefs = { ...PREF_DEFAULTS };
  for (const key of Object.keys(PREF_DEFAULTS) as PrefKey[]) {
    (prefs as Record<string, unknown>)[key] = loadPref(key);
  }
  return prefs;
}

// ── Sub-components ──

interface ToggleProps {
  checked: boolean;
  onChange: (val: boolean) => void;
  id?: string;
}

const SettingsToggle: React.FC<ToggleProps> = ({ checked, onChange, id }) => (
  <button
    id={id}
    role="switch"
    aria-checked={checked}
    className={`sp-toggle ${checked ? 'on' : ''}`}
    onClick={() => onChange(!checked)}
    type="button"
  >
    <div className="sp-toggle-knob" />
  </button>
);

interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (val: number) => void;
  id?: string;
  formatValue?: (val: number) => string;
}

const SettingsSlider: React.FC<SliderProps> = ({ value, min, max, step = 1, unit = '', onChange, id, formatValue }) => (
  <div className="sp-slider-row">
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="sp-range"
    />
    <span className="sp-slider-val">
      {formatValue ? formatValue(value) : `${value}${unit}`}
    </span>
  </div>
);

// ─────────────────────────────────────────────────────────────────────────────
// Sidebar categories
// ─────────────────────────────────────────────────────────────────────────────

type CategoryId = 'playback' | 'video' | 'audio' | 'subtitles' | 'downloads' | 'network' | 'interface' | 'shortcuts' | 'about' | 'scraping';

interface Category {
  id: CategoryId;
  label: string;
  group: 'Media' | 'System';
  icon: React.FC<React.SVGProps<SVGSVGElement>>;
  keywords: string[];  // for search
}

const CATEGORIES: Category[] = [
  { id: 'playback', label: 'Playback', group: 'Media', icon: PlayIcon, keywords: ['resume', 'autoplay', 'speed', 'seek', 'buffer', 'health', 'hls', 'dash', 'streaming'] },
  { id: 'video', label: 'Video', group: 'Media', icon: Video, keywords: ['hardware', 'acceleration', 'decoding', 'gpu', 'backend', 'display'] },
  { id: 'audio', label: 'Audio', group: 'Media', icon: Volume1, keywords: ['audio', 'device', 'speaker', 'headphone', 'output', 'sound', 'language', 'track'] },
  { id: 'subtitles', label: 'Subtitles', group: 'Media', icon: ClosedCaptioning, keywords: ['subtitle', 'font', 'size', 'color', 'shadow', 'border', 'ass', 'sync', 'offset', 'delay', 'caption', 'style', 'typography'] },
  { id: 'downloads', label: 'Downloads', group: 'System', icon: Download, keywords: ['save', 'location', 'path', 'concurrent', 'folder', 'proxy', 'threads', 'retry', 'buffer', 'memory', 'speed', 'recording', 'remux', 'bitrate', 'disk', 'avc'] },
  { id: 'network', label: 'Streaming & Network', group: 'System', icon: Globe, keywords: ['buffer', 'health', 'target', 'streaming', 'hls', 'dash', 'bandwidth', 'cap', 'limit'] },
  { id: 'interface', label: 'Interface', group: 'System', icon: Monitor, keywords: ['motion', 'tooltip', 'reduce', 'animation'] },
  { id: 'shortcuts', label: 'Shortcuts', group: 'System', icon: KeyboardIcon, keywords: ['keyboard', 'key', 'hotkey', 'shortcut'] },
  { id: 'about', label: 'About', group: 'System', icon: Info, keywords: ['version', 'changelog', 'update', 'license'] },
  ...((typeof __AETHER_PW__ !== 'undefined' && __AETHER_PW__) ? [{
    id: 'scraping' as CategoryId,
    label: 'Scraping',
    group: 'System' as const,
    icon: Globe,
    keywords: ['playwright', 'browser', 'headless', 'headful', 'scrape', 'chrome', 'stealth', 'timeout']
  }] : []),
];

const CATEGORY_TITLES: Record<CategoryId, string> = {
  playback: 'Playback',
  video: 'Video',
  audio: 'Audio',
  subtitles: 'Subtitles',
  downloads: 'Downloads',
  network: 'Streaming & Network',
  interface: 'Interface',
  shortcuts: 'Shortcuts',
  about: 'About',
  scraping: 'Scraping Engine',
};

// ─────────────────────────────────────────────────────────────────────────────
// Keyboard shortcut data for the Shortcuts panel
// ─────────────────────────────────────────────────────────────────────────────

const SHORTCUTS: Array<{ label: string; keys: string }> = [
  { label: 'Play / Pause', keys: 'Space / K' },
  { label: 'Seek Forward 5s', keys: '→ / L' },
  { label: 'Seek Backward 5s', keys: '← / J' },
  { label: 'Seek Forward 30s', keys: 'Shift + →' },
  { label: 'Seek Backward 30s', keys: 'Shift + ←' },
  { label: 'Volume Up', keys: '↑' },
  { label: 'Volume Down', keys: '↓' },
  { label: 'Mute / Unmute', keys: 'M' },
  { label: 'Fullscreen', keys: 'F' },
  { label: 'Picture-in-Picture', keys: 'I' },
  { label: 'Cycle Subtitles', keys: 'V' },
  { label: 'Cycle Audio Tracks', keys: 'A' },
  { label: 'Reset Speed', keys: 'Backspace' },
  { label: 'Increase Speed', keys: 'Shift + >' },
  { label: 'Decrease Speed', keys: 'Shift + <' },
  { label: 'Frame Forward', keys: '. (paused)' },
  { label: 'Frame Backward', keys: ', (paused)' },
  { label: 'Subtitle Delay −', keys: 'G' },
  { label: 'Subtitle Delay +', keys: 'H' },
  { label: 'Jump to 0–90%', keys: '0–9' },
  { label: 'Toggle Downloads', keys: 'Ctrl + D' },
  { label: 'Settings Panel', keys: 'Ctrl + ,' },
  { label: 'Media Info', keys: 'Ctrl + I' },
  { label: 'Quick Settings', keys: 'Ctrl + Shift + S' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────────────

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  initialCategory?: CategoryId;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main component
// ─────────────────────────────────────────────────────────────────────────────

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ isOpen, onClose, initialCategory }) => {
  // ── State ──
  const [prefs, setPrefs] = useState<AetherPreferences>(loadAllPrefs);
  const [activeCategory, setActiveCategory] = useState<CategoryId>(initialCategory || 'playback');
  const [searchQuery, setSearchQuery] = useState('');
  const [mode, setMode] = useState<'simple' | 'advanced'>('simple');

  useEffect(() => {
    if (isOpen && initialCategory) {
      setActiveCategory(initialCategory);
    }
  }, [isOpen, initialCategory]);

  useEffect(() => {
    const handleOpenSettings = (e: Event) => {
      const ce = e as CustomEvent<{ category?: CategoryId }>;
      if (ce?.detail?.category) {
        setActiveCategory(ce.detail.category);
      }
    };
    window.addEventListener('open-settings', handleOpenSettings);
    return () => window.removeEventListener('open-settings', handleOpenSettings);
  }, []);
  const [hwRestartRequired, setHwRestartRequired] = useState(false);
  const [, setForceRender] = useState(0); // used by scraping panel to re-read localStorage

  // ── Refs ──
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  // ── Sync hardware acceleration state from main process on mount ──
  useEffect(() => {
    const electron = getElectronApi();
    if (electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('get-hardware-acceleration').then((enabled: unknown) => {
        if (typeof enabled === 'boolean') {
          setPrefs(prev => ({ ...prev, hardwareAcceleration: enabled }));
        }
      }).catch(() => { });
    }
  }, []);

  // ── Sync latest prefs whenever opened ──
  useEffect(() => {
    if (isOpen) {
      setPrefs(loadAllPrefs());
    }
  }, [isOpen]);

  // ── Listen to pref_changed events across panels ──
  useEffect(() => {
    const onPrefChanged = (e: Event) => {
      const ce = e as CustomEvent<{ key: PrefKey; value: any }>;
      if (ce?.detail?.key) {
        setPrefs(prev => ({ ...prev, [ce.detail.key]: ce.detail.value }));
      }
    };
    window.addEventListener('pref_changed', onPrefChanged);
    return () => window.removeEventListener('pref_changed', onPrefChanged);
  }, []);

  // ── Pref updater ──
  const updatePref = useCallback(<K extends PrefKey>(key: K, value: AetherPreferences[K]) => {
    setPrefs(prev => ({ ...prev, [key]: value }));
    savePref(key, value);
    window.dispatchEvent(new CustomEvent('pref_changed', { detail: { key, value } }));

    if (key === 'hardwareAcceleration') {
      const electron = getElectronApi();
      if (electron?.ipcRenderer?.invoke) {
        electron.ipcRenderer.invoke('set-hardware-acceleration', value).catch(() => { });
      }
      setHwRestartRequired(true);
    } else if (key === 'maxConcurrentDownloads') {
      const electron = getElectronApi();
      if (electron?.ipcRenderer?.send) {
        electron.ipcRenderer.send('set-max-concurrent-downloads', Number(value) || 3);
      }
    } else if (key === 'downloadProxy') {
      const electron = getElectronApi();
      if (electron?.ipcRenderer?.send) {
        electron.ipcRenderer.send('set-downloader-proxy', String(value || ''));
      }
    }
  }, []);

  // ── Reduced motion sync ──
  useEffect(() => {
    if (prefs.reducedMotion) {
      document.documentElement.classList.add('reduced-motion');
    } else {
      document.documentElement.classList.remove('reduced-motion');
    }
  }, [prefs.reducedMotion]);

  // ── Auto-initialize download folder if empty ──
  useEffect(() => {
    if (!prefs.downloadSavePath) {
      const saved = localStorage.getItem('dl_save_path') || localStorage.getItem('pref_downloadSavePath');
      if (saved) {
        updatePref('downloadSavePath', saved);
        return;
      }
      const electron = getElectronApi();
      if (electron?.ipcRenderer?.invoke) {
        electron.ipcRenderer.invoke('get-downloads-path').then((p: unknown) => {
          if (p && typeof p === 'string') {
            updatePref('downloadSavePath', p);
            localStorage.setItem('dl_save_path', p);
          }
        }).catch(() => { });
      }
    }
  }, [prefs.downloadSavePath, updatePref]);

  // ── Focus trap: capture and restore ──
  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      // Small delay so the panel has rendered before we try to focus
      const t = setTimeout(() => searchInputRef.current?.focus(), 80);
      return () => clearTimeout(t);
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [isOpen]);

  // ── Escape handler ──
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [isOpen, onClose]);

  // ── Click-outside handler ──
  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    // Use setTimeout to skip the current event loop (avoids closing on the same click that opened)
    const t = setTimeout(() => document.addEventListener('mousedown', handleClick), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', handleClick);
    };
  }, [isOpen, onClose]);

  // ── Search filtering ──
  const filteredCategories = useMemo(() => {
    if (!searchQuery.trim()) return CATEGORIES;
    const q = searchQuery.toLowerCase();
    return CATEGORIES.filter(c =>
      c.label.toLowerCase().includes(q) ||
      c.keywords.some(kw => kw.includes(q))
    );
  }, [searchQuery]);

  // Auto-select first visible category when search changes
  useEffect(() => {
    if (filteredCategories.length > 0 && !filteredCategories.find(c => c.id === activeCategory)) {
      setActiveCategory(filteredCategories[0].id);
    }
  }, [filteredCategories, activeCategory]);

  // ── Audio Output Devices ──
  const [audioDevices, setAudioDevices] = useState<Array<{ deviceId: string; label: string }>>([
    { deviceId: 'default', label: 'System default' }
  ]);

  const loadAudioDevices = useCallback(async () => {
    try {
      if (!navigator?.mediaDevices?.enumerateDevices) return;
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const outputs = allDevices.filter(d => d.kind === 'audiooutput');

      const list: Array<{ deviceId: string; label: string }> = [
        { deviceId: 'default', label: 'System default' }
      ];

      const seenLabels = new Set<string>(['system default']);
      outputs.forEach(d => {
        const id = d.deviceId;
        if (!id || id === 'default' || id === 'communications') return;
        const cleanLabel = (d.label || `Audio Output (${id.slice(0, 5)})`).trim();
        if (cleanLabel && !seenLabels.has(cleanLabel.toLowerCase())) {
          seenLabels.add(cleanLabel.toLowerCase());
          list.push({ deviceId: id, label: cleanLabel });
        }
      });
      setAudioDevices(list);

      // Verify current selection is still in the list; if not, fall back to System default
      const savedDevice = localStorage.getItem('pref_audioOutputDevice') || 'default';
      if (savedDevice !== 'default' && savedDevice !== '') {
        const stillExists = list.some(item => item.deviceId === savedDevice);
        if (!stillExists) {
          console.log('[AUDIO-DEVICE] Previously selected device is not available, falling back to System default');
          updatePref('audioOutputDevice', 'default');
        }
      }
    } catch (err) {
      console.warn('[AUDIO-DEVICES] Failed to enumerate audio devices:', err);
    }
  }, [updatePref]);

  useEffect(() => {
    loadAudioDevices();
    if (navigator?.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', loadAudioDevices);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', loadAudioDevices);
      };
    }
  }, [loadAudioDevices]);

  const audioDeviceOptions: SelectOption[] = useMemo(() => {
    return audioDevices.map(d => ({
      label: d.label,
      value: d.deviceId,
    }));
  }, [audioDevices]);

  // ── Select options ──
  const speedOptions: SelectOption[] = useMemo(() => [
    { label: '0.25×', value: 0.25 },
    { label: '0.5×', value: 0.5 },
    { label: '0.75×', value: 0.75 },
    { label: '1.0×', value: 1 },
    { label: '1.25×', value: 1.25 },
    { label: '1.5×', value: 1.5 },
    { label: '2.0×', value: 2 },
    { label: '3.0×', value: 3 },
  ], []);

  const audioLangOptions: SelectOption[] = useMemo(() => [
    { label: 'Media default (track sequence)', value: 'media' },
    { label: 'System default', value: 'system' },
    { label: 'English', value: 'en' },
    { label: 'Japanese', value: 'ja' },
    { label: 'Korean', value: 'ko' },
    { label: 'Spanish', value: 'es' },
    { label: 'French', value: 'fr' },
    { label: 'German', value: 'de' },
    { label: 'Portuguese', value: 'pt' },
    { label: 'Chinese', value: 'zh' },
    { label: 'Arabic', value: 'ar' },
    { label: 'Hindi', value: 'hi' },
    { label: 'Russian', value: 'ru' },
  ], []);

  const subtitleFontOptions: SelectOption[] = useMemo(() => [
    { label: 'Google Sans (Default)', value: 'Google Sans' },
    { label: 'Noto Sans', value: 'Noto Sans' },
    { label: 'Lato', value: 'Lato' },
    { label: 'Poetsen One (Rounded)', value: 'Poetsen One' },
    { label: 'Noto Sans JP (Japanese)', value: 'Noto Sans JP' },
    { label: 'Arial', value: 'Arial Local' },
    { label: 'Trebuchet MS', value: 'Trebuchet MS' },
    { label: 'Georgia (Serif)', value: 'Georgia' },
    { label: 'Impact (Heavy)', value: 'Impact' },
    { label: 'Consolas (Monospace)', value: 'Consolas' },
  ], []);

  const subtitleWeightOptions: SelectOption[] = useMemo(() => [
    { label: 'Regular (400) (Default)', value: 400 },
    { label: 'Medium (500)', value: 500 },
    { label: 'Semi-Bold (600)', value: 600 },
    { label: 'Bold (700)', value: 700 },
    { label: 'Black (900)', value: 900 },
  ], []);

  const subtitleBgOptions: SelectOption[] = useMemo(() => [
    { label: 'None (Transparent)', value: 'none' },
    { label: 'Subtle Tint (45%)', value: 'subtle' },
    { label: 'Semi-Opaque Box (75%)', value: 'semi' },
    { label: 'Solid Black Box (95%)', value: 'solid' },
  ], []);

  const subtitleBorderOptions: SelectOption[] = useMemo(() => [
    { label: 'Thick Outline (4.0px) (Default)', value: 'thick' },
    { label: 'Medium Outline (2.5px)', value: 'medium' },
    { label: 'Thin Outline (1.5px)', value: 'thin' },
    { label: 'Soft Shadow', value: 'shadow' },
    { label: '3D Drop Shadow', value: '3d' },
    { label: 'None (Flat)', value: 'none' },
  ], []);

  const subtitleBorderColorOptions: SelectOption[] = useMemo(() => [
    { label: 'Pure Black', value: '#000000' },
    { label: 'Dark Charcoal', value: '#262626' },
    { label: 'Deep Navy', value: '#0f172a' },
    { label: 'Crimson Night', value: '#450a0a' },
  ], []);

  const dlThreadOptions: SelectOption[] = useMemo(() => [
    { label: '1 thread (single)', value: 1 },
    { label: '2 threads', value: 2 },
    { label: '4 threads', value: 4 },
    { label: '8 threads (balanced)', value: 8 },
    { label: '16 threads (recommended)', value: 16 },
    { label: '24 threads (fast)', value: 24 },
    { label: '32 threads (ultra)', value: 32 },
  ], []);

  const dlRetryOptions: SelectOption[] = useMemo(() => [
    { label: '3 retries', value: 3 },
    { label: '5 retries', value: 5 },
    { label: '10 retries (standard)', value: 10 },
    { label: '15 retries', value: 15 },
    { label: '20 retries (resilient)', value: 20 },
  ], []);

  const dlMemoryOptions: SelectOption[] = useMemo(() => [
    { label: '32 MB (lightweight)', value: 32 },
    { label: '64 MB (standard)', value: 64 },
    { label: '128 MB (high speed)', value: 128 },
    { label: '256 MB (maximum)', value: 256 },
  ], []);

  const dlWriteBufferOptions: SelectOption[] = useMemo(() => [
    { label: '128 KB (responsive)', value: 128 },
    { label: '256 KB (standard)', value: 256 },
    { label: '512 KB (recommended)', value: 512 },
    { label: '1024 KB (1 MB)', value: 1024 },
  ], []);

  const dlSpeedSmoothingOptions: SelectOption[] = useMemo(() => [
    { label: 'Smooth (low jitter)', value: 'smooth' },
    { label: 'Balanced (EWMA α=0.3)', value: 'balanced' },
    { label: 'Responsive (instant)', value: 'responsive' },
  ], []);

  const dlOutputFormatOptions: SelectOption[] = useMemo(() => [
    { label: 'MP4 (universal — single-track / HLS)', value: 'mp4' },
    { label: 'MKV (multi-audio & lossless multi-codec)', value: 'mkv' },
    { label: 'Original (keep raw source stream)', value: 'original' },
  ], []);

  const recFormatOptions: SelectOption[] = useMemo(() => [
    { label: 'MP4 (universal H.264 + AAC)', value: 'mp4' },
    { label: 'MKV (flexible container)', value: 'mkv' },
    { label: 'WebM (original VP8/VP9)', value: 'webm' },
  ], []);

  const recBitrateOptions: SelectOption[] = useMemo(() => [
    { label: 'High (4K: 25 / 2K: 14 / FHD: 7 Mbps)', value: 'high' },
    { label: 'Medium (4K: 16 / 2K: 10 / FHD: 5 Mbps)', value: 'medium' },
    { label: 'Low (4K: 10 / 2K: 6 / FHD: 3 Mbps)', value: 'low' },
  ], []);

  const dlMultiAudioPolicyOptions: SelectOption[] = useMemo(() => [
    { label: 'Ask First (pause to retry or save)', value: 'pause_ask' },
    { label: 'Auto-Skip (mux available tracks)', value: 'skip_failed_dubs' },
  ], []);

  // ── Browse folder ──
  const handleBrowseFolder = useCallback(async () => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;
    try {
      const result = await electron.ipcRenderer.invoke('pick-download-folder');
      if (result && typeof result === 'string') {
        updatePref('downloadSavePath', result);
        localStorage.setItem('dl_save_path', result);
      }
    } catch { /* user cancelled */ }
  }, [updatePref]);

  // ── Render category content ──
  const renderContent = () => {
    switch (activeCategory) {
      case 'playback':
        return (
          <>
            <div className="sp-section">
              <div className="sp-section-title">General</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Resume playback</div>
                  <div className="sp-row-desc">Continue where you left off when reopening a file</div>
                </div>
                <SettingsToggle
                  id="pref-resume-playback"
                  checked={prefs.resumePlayback}
                  onChange={(v) => updatePref('resumePlayback', v)}
                />
              </div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Autoplay next in queue</div>
                </div>
                <SettingsToggle
                  id="pref-autoplay-next"
                  checked={prefs.autoplayNext}
                  onChange={(v) => updatePref('autoplayNext', v)}
                />
              </div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Default playback speed</div>
                </div>
                <div style={{ width: 160 }}>
                  <CustomSelect
                    options={speedOptions}
                    value={prefs.defaultSpeed}
                    onChange={(v: number) => updatePref('defaultSpeed', v)}
                  />
                </div>
              </div>
            </div>
            <div className="sp-section">
              <div className="sp-section-title">Seeking</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Seek step</div>
                  <div className="sp-row-desc">Distance jumped by arrow keys</div>
                </div>
                <SettingsSlider
                  id="pref-seek-step"
                  value={prefs.seekStep}
                  min={1}
                  max={30}
                  unit="s"
                  onChange={(v) => updatePref('seekStep', v)}
                />
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Streaming & Buffer Health</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Default buffer health (HLS & DASH)</div>
                  <div className="sp-row-desc">Seconds of media to buffer ahead (prevents stalls during online playback)</div>
                </div>
                <SettingsSlider
                  id="pref-playback-buffer-target"
                  value={prefs.bufferTarget}
                  min={5}
                  max={120}
                  step={5}
                  unit="s"
                  onChange={(v) => updatePref('bufferTarget', v)}
                />
              </div>
            </div>
          </>
        );

      case 'video':
        return (
          <>
            <div className="sp-section">
              <div className="sp-section-title">Hardware & Decoding</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Hardware acceleration</div>
                  <div className="sp-row-desc">Falls back to software if unsupported</div>
                </div>
                <SettingsToggle
                  id="pref-hw-accel"
                  checked={prefs.hardwareAcceleration}
                  onChange={(v) => updatePref('hardwareAcceleration', v)}
                />
              </div>
              {hwRestartRequired && (
                <div className="sp-advanced-banner" style={{ marginTop: 6, marginBottom: 12, borderColor: 'rgba(234, 179, 8, 0.35)', background: 'rgba(234, 179, 8, 0.08)' }}>
                  <span style={{ color: 'rgba(255, 255, 255, 0.9)' }}>Restart Aether Media to apply hardware acceleration changes.</span>
                  <button
                    type="button"
                    onClick={() => {
                      const electron = getElectronApi();
                      if (electron?.ipcRenderer?.invoke) {
                        electron.ipcRenderer.invoke('relaunch-app');
                      }
                    }}
                    style={{ borderColor: 'rgba(234, 179, 8, 0.45)', color: '#fef08a' }}
                  >
                    Restart Now
                  </button>
                </div>
              )}
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Playback Engine</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Unified engine</div>
                  <div className="sp-row-desc">Adaptive bitrate streaming & local playback</div>
                </div>
                <div style={{ color: 'rgba(255, 255, 255, 0.7)', fontSize: 12.5, padding: '5px 12px', background: 'rgba(255, 255, 255, 0.04)', borderRadius: 7, border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                  Shaka Player Unified Engine
                </div>
              </div>
            </div>

            {/* VR / 360° Settings */}
            <div className="sp-section">
              <div className="sp-section-title">VR / 360° View</div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Projection type</div>
                  <div className="sp-row-desc">How the VR video is mapped onto the sphere</div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={[
                      { label: 'Equirectangular 360°', value: 'equirectangular' },
                      { label: 'Equirectangular 180°', value: 'equirectangular_180' },
                      { label: 'Side-by-Side 3D', value: 'sbs' },
                      { label: 'Top-Bottom 3D', value: 'tb' },
                      { label: 'Equi-Angular Cubemap', value: 'eac' },
                      { label: 'Standard Cubemap', value: 'cubemap' },
                    ]}
                    value={localStorage.getItem('pref_vrProjection') || 'equirectangular'}
                    onChange={(v: string) => {
                      localStorage.setItem('pref_vrProjection', v);
                      window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrProjection', value: v } }));
                      setForceRender(c => c + 1);
                    }}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Stereo eye</div>
                  <div className="sp-row-desc">Select which eye to display for 3D content</div>
                </div>
                <div style={{ width: 140 }}>
                  <CustomSelect
                    options={[
                      { label: 'Mono', value: 'mono' },
                      { label: 'Left Eye', value: 'left' },
                      { label: 'Right Eye', value: 'right' },
                    ]}
                    value={localStorage.getItem('pref_vrEye') || 'mono'}
                    onChange={(v: string) => {
                      localStorage.setItem('pref_vrEye', v);
                      window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrEye', value: v } }));
                      setForceRender(c => c + 1);
                    }}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Field of view</div>
                  <div className="sp-row-desc">Camera FOV in degrees (30° – 120°)</div>
                </div>
                <SettingsSlider
                  id="pref-vr-fov"
                  value={Number(localStorage.getItem('pref_vrFov')) || 90}
                  min={30}
                  max={120}
                  step={1}
                  unit="°"
                  onChange={(v) => {
                    localStorage.setItem('pref_vrFov', String(v));
                    window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrFov', value: v } }));
                    setForceRender(c => c + 1);
                  }}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Mouse sensitivity</div>
                  <div className="sp-row-desc">Pan speed when dragging to look around</div>
                </div>
                <SettingsSlider
                  id="pref-vr-sensitivity"
                  value={Number(localStorage.getItem('pref_vrSensitivity')) || 1.0}
                  min={0.1}
                  max={3.0}
                  step={0.1}
                  formatValue={(v) => `${v.toFixed(1)}×`}
                  onChange={(v) => {
                    localStorage.setItem('pref_vrSensitivity', String(v));
                    window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrSensitivity', value: v } }));
                    setForceRender(c => c + 1);
                  }}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Invert Y-axis</div>
                  <div className="sp-row-desc">Reverse vertical mouse movement</div>
                </div>
                <SettingsToggle
                  id="pref-vr-invert-y"
                  checked={localStorage.getItem('pref_vrInvertY') === 'true'}
                  onChange={(v) => {
                    localStorage.setItem('pref_vrInvertY', String(v));
                    window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrInvertY', value: v } }));
                    setForceRender(c => c + 1);
                  }}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Reset view</div>
                  <div className="sp-row-desc">Return camera to front-center position</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('vr-settings-changed', { detail: { key: 'vrResetView', value: true } }));
                  }}
                  style={{
                    padding: '5px 14px',
                    fontSize: 12.5,
                    color: 'rgba(255, 255, 255, 0.8)',
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: 7,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                  onMouseEnter={(e) => { (e.target as HTMLElement).style.background = 'rgba(255, 255, 255, 0.12)'; }}
                  onMouseLeave={(e) => { (e.target as HTMLElement).style.background = 'rgba(255, 255, 255, 0.06)'; }}
                >
                  Reset
                </button>
              </div>
            </div>
          </>
        );

      case 'audio':
        return (
          <>
            <div className="sp-section">
              <div className="sp-section-title">Output Device</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Audio output device</div>
                  <div className="sp-row-desc">Speakers, headphones, or virtual audio cable</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={audioDeviceOptions}
                    value={prefs.audioOutputDevice}
                    onChange={(v: string) => updatePref('audioOutputDevice', v)}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Tracks & Language</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Preferred audio language</div>
                  <div className="sp-row-desc">Default track selection when media has multiple audio streams</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={audioLangOptions}
                    value={prefs.preferredAudioLang}
                    onChange={(v: string) => updatePref('preferredAudioLang', v)}
                  />
                </div>
              </div>
            </div>
          </>
        );

      case 'subtitles':
        return (
          <>
            <div className="sp-section">
              <div className="sp-section-title">Subtitle Appearance</div>

              {/* Live Subtitle Preview Box */}
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: 106,
                  minHeight: 106,
                  maxHeight: 106,
                  padding: '16px 20px',
                  borderRadius: 12,
                  background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.05) 0%, rgba(255, 255, 255, 0.015) 100%), rgba(18, 18, 18, 0.72)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  backdropFilter: 'blur(20px)',
                  WebkitBackdropFilter: 'blur(20px)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 16,
                  overflow: 'hidden',
                  boxShadow: '0 8px 30px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
                }}
              >
                <div
                  style={{
                    fontFamily: `"${prefs.subtitleFontFamily}", sans-serif`,
                    fontSize: `${Math.round(14 + ((prefs.subtitleFontSize - 14) / (52 - 14)) * 11)}px`,
                    fontWeight: prefs.subtitleFontWeight,
                    color: prefs.subtitleColor,
                    backgroundColor: prefs.subtitleBgFill === 'subtle' ? 'rgba(0, 0, 0, 0.45)' : prefs.subtitleBgFill === 'semi' ? 'rgba(0, 0, 0, 0.75)' : prefs.subtitleBgFill === 'solid' ? 'rgba(0, 0, 0, 0.95)' : 'transparent',
                    padding: prefs.subtitleBgFill !== 'none' ? '4px 14px' : '0px',
                    borderRadius: prefs.subtitleBgFill !== 'none' ? '6px' : '0px',
                    WebkitTextStroke: prefs.subtitleTextBorder === 'thin' ? `1.5px ${prefs.subtitleBorderColor}` : prefs.subtitleTextBorder === 'medium' ? `2.5px ${prefs.subtitleBorderColor}` : prefs.subtitleTextBorder === 'thick' ? `4px ${prefs.subtitleBorderColor}` : '0px transparent',
                    paintOrder: 'stroke fill',
                    textShadow: prefs.subtitleTextBorder === 'thin' ? '0 1px 3px rgba(0,0,0,0.7)' : prefs.subtitleTextBorder === 'medium' ? '0 2px 5px rgba(0,0,0,0.8)' : prefs.subtitleTextBorder === 'thick' ? '0 3px 8px rgba(0,0,0,0.9)' : prefs.subtitleTextBorder === '3d' ? `2px 2px 0 ${prefs.subtitleBorderColor}, 3px 3px 0 ${prefs.subtitleBorderColor}, 4px 4px 6px rgba(0,0,0,0.9)` : prefs.subtitleTextBorder === 'none' ? 'none' : '0 0 4px rgba(0,0,0,0.8), 0 2px 4px rgba(0,0,0,0.8), 0 4px 10px rgba(0,0,0,1)',
                    textAlign: 'center',
                    lineHeight: 1.35,
                    maxWidth: '92%',
                    transition: 'font-size 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), color 0.15s ease, background-color 0.15s ease, text-shadow 0.15s ease',
                    willChange: 'font-size',
                    userSelect: 'none'
                  }}
                >
                  The quick brown fox jumps over the lazy dog.
                </div>
              </div>

              {/* Font Family with CaseUpper Icon */}
              <div className="sp-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <CaseUpper style={{ width: 18, height: 18, color: 'rgba(255, 255, 255, 0.75)', flexShrink: 0 }} />
                  <div>
                    <div className="sp-row-label">Font family</div>
                    <div className="sp-row-desc">Select typeface from included local and system fonts</div>
                  </div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={subtitleFontOptions}
                    value={prefs.subtitleFontFamily}
                    onChange={(v: string) => updatePref('subtitleFontFamily', v)}
                  />
                </div>
              </div>

              {/* Font Size */}
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Font size</div>
                  <div className="sp-row-desc">Subtitle text size across playback</div>
                </div>
                <SettingsSlider
                  id="pref-sub-fontsize"
                  value={prefs.subtitleFontSize}
                  min={14}
                  max={52}
                  unit="px"
                  onChange={(v) => updatePref('subtitleFontSize', v)}
                />
              </div>

              {/* Font Weight */}
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Font weight</div>
                  <div className="sp-row-desc">Glyph thickness & boldness</div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={subtitleWeightOptions}
                    value={prefs.subtitleFontWeight}
                    onChange={(v) => updatePref('subtitleFontWeight', Number(v))}
                  />
                </div>
              </div>

              {/* Text Color */}
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Text color</div>
                  <div className="sp-row-desc">Foreground subtitle color & presets</div>
                </div>
                {(() => {
                  const presets = [
                    { label: 'White', color: '#ffffff' },
                    { label: 'Cinema Yellow', color: '#fef08a' },
                    { label: 'Cyan', color: '#67e8f9' },
                    { label: 'Neon Green', color: '#86efac' },
                    { label: 'Amber', color: '#f59e0b' },
                    { label: 'Silver', color: '#cbd5e1' },
                  ];
                  const isCustom = !presets.some(
                    (p) => p.color.toLowerCase() === (prefs.subtitleColor || '').toLowerCase()
                  );
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {presets.map((preset) => {
                        const isActive = prefs.subtitleColor.toLowerCase() === preset.color.toLowerCase();
                        return (
                          <button
                            key={preset.color}
                            type="button"
                            title={preset.label}
                            onClick={() => updatePref('subtitleColor', preset.color)}
                            style={{
                              width: 22,
                              height: 22,
                              borderRadius: '50%',
                              backgroundColor: preset.color,
                              border: isActive ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.25)',
                              boxShadow: isActive ? '0 0 8px rgba(56, 189, 248, 0.7)' : 'none',
                              cursor: 'pointer',
                              padding: 0,
                              transition: 'transform 0.12s ease, box-shadow 0.12s ease',
                              transform: isActive ? 'scale(1.15)' : 'scale(1)',
                            }}
                          />
                        );
                      })}
                      <label
                        htmlFor="pref-sub-custom-color"
                        title={`Custom color picker (${prefs.subtitleColor})`}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: 'conic-gradient(from 90deg, #ef4444, #f59e0b, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ec4899, #ef4444)',
                          border: isCustom ? '2px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.35)',
                          boxShadow: isCustom ? '0 0 10px rgba(56, 189, 248, 0.7)' : '0 1px 3px rgba(0, 0, 0, 0.4)',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          position: 'relative',
                          flexShrink: 0,
                          transition: 'transform 0.12s ease, box-shadow 0.12s ease',
                          transform: isCustom ? 'scale(1.18)' : 'scale(1)',
                        }}
                      >
                        {isCustom && (
                          <div
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              backgroundColor: prefs.subtitleColor,
                              border: '1px solid rgba(0, 0, 0, 0.5)',
                              boxShadow: '0 0 2px rgba(0, 0, 0, 0.8)',
                            }}
                          />
                        )}
                        <input
                          id="pref-sub-custom-color"
                          type="color"
                          value={prefs.subtitleColor.startsWith('#') ? prefs.subtitleColor : '#ffffff'}
                          onChange={(e) => updatePref('subtitleColor', e.target.value)}
                          style={{
                            position: 'absolute',
                            opacity: 0,
                            width: 0,
                            height: 0,
                            pointerEvents: 'none',
                          }}
                        />
                      </label>
                    </div>
                  );
                })()}
              </div>

              {/* Outline / Border */}
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Border & shadow</div>
                  <div className="sp-row-desc">Edge outline stroke and drop shadow effect</div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={subtitleBorderOptions}
                    value={prefs.subtitleTextBorder}
                    onChange={(v: string) => updatePref('subtitleTextBorder', v as any)}
                  />
                </div>
              </div>

              {/* Border Color */}
              {prefs.subtitleTextBorder !== 'none' && (
                <div className="sp-row">
                  <div>
                    <div className="sp-row-label">Border color</div>
                    <div className="sp-row-desc">Outline stroke & drop shadow tone</div>
                  </div>
                  <div style={{ width: 220 }}>
                    <CustomSelect
                      options={subtitleBorderColorOptions}
                      value={prefs.subtitleBorderColor}
                      onChange={(v: string) => updatePref('subtitleBorderColor', v)}
                    />
                  </div>
                </div>
              )}

              {/* Background Box */}
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Background box fill</div>
                  <div className="sp-row-desc">Backdrop card behind text for readability</div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={subtitleBgOptions}
                    value={prefs.subtitleBgFill}
                    onChange={(v: string) => updatePref('subtitleBgFill', v as any)}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Timing & Synchronization</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Subtitle sync offset</div>
                  <div className="sp-row-desc">Shift subtitle timing earlier (−) or later (+)</div>
                </div>
                <SettingsSlider
                  id="pref-sub-sync"
                  value={prefs.subtitleSyncOffset}
                  min={-2000}
                  max={2000}
                  step={50}
                  unit="ms"
                  onChange={(v) => updatePref('subtitleSyncOffset', v)}
                />
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Rendering Engine</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">ASS render quality</div>
                  <div className="sp-row-desc">Canvas resolution & sharpness for styled ASS/SSA subtitles</div>
                </div>
                <div style={{ width: 220 }}>
                  <CustomSelect
                    options={[
                      { value: '1', label: 'Full (1.0x — sharpest)' },
                      { value: '0.75', label: 'Balanced (0.75x)' },
                      { value: '0.5', label: 'Performance (0.5x)' },
                    ]}
                    value={String(prefs.subtitleRenderQuality || 1.0)}
                    onChange={(v: string) => updatePref('subtitleRenderQuality', parseFloat(v) || 1.0)}
                  />
                </div>
              </div>
            </div>
          </>
        );

      case 'downloads':
        return (
          <>
            <div className="sp-section">
              <div className="sp-section-title">Storage & Network</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Save location</div>
                  <div className="sp-row-desc">Default destination for saved media</div>
                </div>
                <div className="sp-path-picker" onClick={handleBrowseFolder}>
                  <Folder className="sp-path-icon" />
                  <span className="sp-path-text"><bdi dir="ltr">{prefs.downloadSavePath || '~/Downloads'}</bdi></span>
                  <span className="sp-path-browse">Browse</span>
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Output format</div>
                  <div className="sp-row-desc">Target container for single-track downloads (multi-language always uses MKV)</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlOutputFormatOptions}
                    value={prefs.downloadOutputFormat}
                    onChange={(v) => updatePref('downloadOutputFormat', v as any)}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Max concurrent downloads</div>
                  <div className="sp-row-desc">Simultaneous active file transfers</div>
                </div>
                <SettingsSlider
                  id="pref-max-dl"
                  value={prefs.maxConcurrentDownloads}
                  min={1}
                  max={8}
                  onChange={(v) => updatePref('maxConcurrentDownloads', v)}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Proxy server</div>
                  <div className="sp-row-desc">HTTP/SOCKS proxy for downloading (optional)</div>
                </div>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 12px',
                  borderRadius: 8,
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  width: 240,
                }}>
                  <Globe style={{ width: 14, height: 14, color: 'rgba(255, 255, 255, 0.35)', flexShrink: 0 }} />
                  <input
                    type="text"
                    placeholder="e.g. http://127.0.0.1:7890"
                    style={{
                      background: 'transparent',
                      color: '#fff',
                      fontSize: 12,
                      border: 'none',
                      outline: 'none',
                      width: '100%',
                    }}
                    value={prefs.downloadProxy}
                    onChange={(e) => updatePref('downloadProxy', e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Connection Engine</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Max threads</div>
                  <div className="sp-row-desc">Parallel download connections per file</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlThreadOptions}
                    value={prefs.downloadThreads}
                    onChange={(v) => updatePref('downloadThreads', Number(v))}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Adaptive threads</div>
                  <div className="sp-row-desc">Auto-adjust thread count based on file size</div>
                </div>
                <SettingsToggle
                  id="pref-adaptive-threads"
                  checked={prefs.downloadAdaptiveThreads}
                  onChange={(v) => updatePref('downloadAdaptiveThreads', v)}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Max retries per segment</div>
                  <div className="sp-row-desc">Circuit breaker after consecutive failures</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlRetryOptions}
                    value={prefs.downloadMaxRetries}
                    onChange={(v) => updatePref('downloadMaxRetries', Number(v))}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Performance</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Memory budget</div>
                  <div className="sp-row-desc">Global write buffer limit across downloads</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlMemoryOptions}
                    value={prefs.downloadMemoryBudget}
                    onChange={(v) => updatePref('downloadMemoryBudget', Number(v))}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Write buffer size</div>
                  <div className="sp-row-desc">Coalesce chunks before disk flush</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlWriteBufferOptions}
                    value={prefs.downloadWriteBuffer}
                    onChange={(v) => updatePref('downloadWriteBuffer', Number(v))}
                  />
                </div>
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Speed display smoothing</div>
                  <div className="sp-row-desc">Throughput calculation smoothing response</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlSpeedSmoothingOptions}
                    value={prefs.downloadSpeedSmoothing}
                    onChange={(v) => updatePref('downloadSpeedSmoothing', v as any)}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Live Recording</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Auto-remux to AVC</div>
                  <div className="sp-row-desc">Convert WebM recording to H.264/AAC after capture</div>
                </div>
                <SettingsToggle
                  id="pref-rec-remux"
                  checked={prefs.recRemuxEnabled}
                  onChange={(v) => updatePref('recRemuxEnabled', v)}
                />
              </div>

              {prefs.recRemuxEnabled && (
                <div className="sp-row">
                  <div>
                    <div className="sp-row-label">Recording output format</div>
                    <div className="sp-row-desc">Container codec format for remuxed live recordings</div>
                  </div>
                  <div style={{ width: 240 }}>
                    <CustomSelect
                      options={recFormatOptions}
                      value={prefs.recOutputFormat}
                      onChange={(v) => updatePref('recOutputFormat', v as any)}
                    />
                  </div>
                </div>
              )}

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Recording bitrate preset</div>
                  <div className="sp-row-desc">Target bitrate for real-time capture</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={recBitrateOptions}
                    value={prefs.recBitratePreset}
                    onChange={(v) => updatePref('recBitratePreset', v as any)}
                  />
                </div>
              </div>
            </div>

            <div className="sp-section">
              <div className="sp-section-title">Safety</div>
              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Disk space check</div>
                  <div className="sp-row-desc">Verify free disk space before starting download</div>
                </div>
                <SettingsToggle
                  id="pref-disk-space"
                  checked={prefs.downloadDiskSpaceCheck}
                  onChange={(v) => updatePref('downloadDiskSpaceCheck', v)}
                />
              </div>

              <div className="sp-row">
                <div>
                  <div className="sp-row-label">Multi-track failure policy</div>
                  <div className="sp-row-desc">Behavior when an optional audio dub fails during download</div>
                </div>
                <div style={{ width: 240 }}>
                  <CustomSelect
                    options={dlMultiAudioPolicyOptions}
                    value={prefs.downloadMultiAudioPolicy}
                    onChange={(v) => updatePref('downloadMultiAudioPolicy', v as any)}
                  />
                </div>
              </div>
            </div>
          </>
        );

      case 'network':
        return (
          <div className="sp-section">
            <div className="sp-section-title">
              Buffer Health & Streaming Engine
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">
                  Default buffer health (HLS & DASH)
                </div>
                <div className="sp-row-desc">Seconds of media to buffer ahead (prevents stalls on unstable connections)</div>
              </div>
              <SettingsSlider
                id="pref-buffer-target"
                value={prefs.bufferTarget}
                min={5}
                max={120}
                step={5}
                unit="s"
                onChange={(v) => updatePref('bufferTarget', v)}
              />
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">
                  Bandwidth cap
                </div>
                <div className="sp-row-desc">0 = unlimited</div>
              </div>
              <SettingsSlider
                id="pref-bw-cap"
                value={prefs.bandwidthCap}
                min={0}
                max={100}
                step={5}
                formatValue={(v) => v === 0 ? 'Off' : `${v} Mbps`}
                onChange={(v) => updatePref('bandwidthCap', v)}
              />
            </div>
          </div>
        );

      case 'interface':
        return (
          <div className="sp-section">
            <div className="sp-section-title">Appearance</div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Reduced motion</div>
                <div className="sp-row-desc">Minimize UI animations for accessibility</div>
              </div>
              <SettingsToggle
                id="pref-reduced-motion"
                checked={prefs.reducedMotion}
                onChange={(v) => updatePref('reducedMotion', v)}
              />
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Tooltip delay</div>
                <div className="sp-row-desc">How long to hover before tooltips appear</div>
              </div>
              <SettingsSlider
                id="pref-tooltip-delay"
                value={prefs.tooltipDelay}
                min={0}
                max={2000}
                step={100}
                unit="ms"
                onChange={(v) => updatePref('tooltipDelay', v)}
              />
            </div>
          </div>
        );

      case 'shortcuts':
        return (
          <div className="sp-section">
            <div className="sp-section-title">Keyboard Shortcuts</div>
            <div className="sp-shortcuts-table">
              {SHORTCUTS.map((s) => (
                <div key={s.label} className="sp-shortcut-row">
                  <span className="sp-shortcut-label">{s.label}</span>
                  <span className="sp-shortcut-keys">{s.keys}</span>
                </div>
              ))}
            </div>
            <div className="sp-placeholder" style={{ paddingTop: 12 }}>
              Shortcut remapping coming soon
            </div>
          </div>
        );

      case 'about':
        return (
          <div className="sp-section">
            <div className="sp-section-title">Aether Media</div>
            <div className="sp-about-grid">
              <div className="sp-about-row">
                <span className="sp-about-key">Version</span>
                <span className="sp-about-val">0.0.1</span>
              </div>
              <div className="sp-about-row">
                <span className="sp-about-key">Engine</span>
                <span className="sp-about-val">Electron + React</span>
              </div>
              <div className="sp-about-row">
                <span className="sp-about-key">Codecs</span>
                <span className="sp-about-val">Shaka Player + hls.js + FFmpeg</span>
              </div>
            </div>
            <div className="sp-placeholder" style={{ paddingTop: 20 }}>
              Changelog & update check coming soon
            </div>
          </div>
        );

      case 'scraping':
        return (
          <div className="sp-section">
            <div className="sp-section-title">Browser & Automation</div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Browser mode</div>
                <div className="sp-row-desc">Headless runs in the background. Headful shows the browser window (useful for debugging)</div>
              </div>
              <div style={{ width: 180, flexShrink: 0 }}>
                <CustomSelect
                  value={localStorage.getItem('pref_scrapingHeadless') !== 'false' ? 'headless' : 'headful'}
                  options={[
                    { value: 'headless', label: 'Headless' },
                    { value: 'headful', label: 'Headful' },
                  ]}
                  onChange={(val) => {
                    const isHeadless = val === 'headless';
                    localStorage.setItem('pref_scrapingHeadless', String(isHeadless));
                    try {
                      getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', {
                        headless: isHeadless,
                        stealth: localStorage.getItem('pref_scrapingStealth') !== 'false',
                        adblock: localStorage.getItem('pref_scrapingAdblock') !== 'false',
                        timeout: Number(localStorage.getItem('pref_scrapingTimeout')) || 60,
                      });
                    } catch { }
                    setForceRender(n => n + 1);
                  }}
                />
              </div>
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Stealth plugin</div>
                <div className="sp-row-desc">Disguises the browser fingerprint to avoid bot detection</div>
              </div>
              <SettingsToggle
                id="toggle-scraping-stealth"
                checked={localStorage.getItem('pref_scrapingStealth') !== 'false'}
                onChange={(val) => {
                  localStorage.setItem('pref_scrapingStealth', String(val));
                  try {
                    getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', {
                      headless: localStorage.getItem('pref_scrapingHeadless') !== 'false',
                      stealth: val,
                      adblock: localStorage.getItem('pref_scrapingAdblock') !== 'false',
                      timeout: Number(localStorage.getItem('pref_scrapingTimeout')) || 60,
                    });
                  } catch { }
                  setForceRender(n => n + 1);
                }}
              />
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Ad blocker</div>
                <div className="sp-row-desc">Blocks ads, trackers, and popup redirects during media extraction</div>
              </div>
              <SettingsToggle
                id="toggle-scraping-adblock"
                checked={localStorage.getItem('pref_scrapingAdblock') !== 'false'}
                onChange={(val) => {
                  localStorage.setItem('pref_scrapingAdblock', String(val));
                  try {
                    getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', {
                      headless: localStorage.getItem('pref_scrapingHeadless') !== 'false',
                      stealth: localStorage.getItem('pref_scrapingStealth') !== 'false',
                      adblock: val,
                      timeout: Number(localStorage.getItem('pref_scrapingTimeout')) || 60,
                    });
                  } catch { }
                  setForceRender(n => n + 1);
                }}
              />
            </div>
            <div className="sp-row">
              <div>
                <div className="sp-row-label">Scraping timeout</div>
                <div className="sp-row-desc">Maximum time to wait for media capture before giving up</div>
              </div>
              <div style={{ width: 180, flexShrink: 0 }}>
                <CustomSelect
                  value={String(Number(localStorage.getItem('pref_scrapingTimeout')) || 60)}
                  options={[
                    { value: '30', label: '30 seconds' },
                    { value: '45', label: '45 seconds' },
                    { value: '60', label: '60 seconds' },
                    { value: '90', label: '90 seconds' },
                    { value: '120', label: '120 seconds' },
                  ]}
                  onChange={(val) => {
                    localStorage.setItem('pref_scrapingTimeout', val);
                    try {
                      getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', {
                        headless: localStorage.getItem('pref_scrapingHeadless') !== 'false',
                        stealth: localStorage.getItem('pref_scrapingStealth') !== 'false',
                        adblock: localStorage.getItem('pref_scrapingAdblock') !== 'false',
                        timeout: Number(val),
                      });
                    } catch { }
                    setForceRender(n => n + 1);
                  }}
                />
              </div>
            </div>
          </div>
        );

      default:
        return <div className="sp-placeholder">Select a category</div>;
    }
  };

  // ── Grouped sidebar items ──
  const mediaCategories = filteredCategories.filter(c => c.group === 'Media');
  const systemCategories = filteredCategories.filter(c => c.group === 'System');

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div
            className="sp-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          {/* Centered Overlay Container */}
          <div
            className="sp-overlay"
            onClick={(e) => {
              if (e.target === e.currentTarget) onClose();
            }}
          >
            {/* Panel */}
            <motion.div
              ref={panelRef}
              className="sp-panel"
              initial={{ opacity: 0, y: 15, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 15, scale: 0.96 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              role="dialog"
              aria-modal="true"
              aria-label="Preferences"
            >
              {/* ── Sidebar / Rail ── */}
              <div className="sp-rail">
                <div className="sp-rail-search">
                  <Search className="sp-rail-search-icon" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    placeholder="Search settings"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="sp-rail-search-input"
                  />
                </div>

                {mediaCategories.length > 0 && (
                  <>
                    <div className="sp-rail-group-label">Media</div>
                    {mediaCategories.map(cat => (
                      <button
                        key={cat.id}
                        className={`sp-rail-item ${activeCategory === cat.id ? 'active' : ''}`}
                        onClick={() => setActiveCategory(cat.id)}
                        type="button"
                      >
                        <cat.icon className="sp-rail-item-icon" />
                        {cat.label}
                      </button>
                    ))}
                  </>
                )}

                {systemCategories.length > 0 && (
                  <>
                    <div className="sp-rail-group-label">System</div>
                    {systemCategories.map(cat => (
                      <button
                        key={cat.id}
                        className={`sp-rail-item ${activeCategory === cat.id ? 'active' : ''}`}
                        onClick={() => setActiveCategory(cat.id)}
                        type="button"
                      >
                        <cat.icon className="sp-rail-item-icon" />
                        {cat.label}
                      </button>
                    ))}
                  </>
                )}

                {filteredCategories.length === 0 && (
                  <div className="sp-placeholder" style={{ fontSize: 12, padding: '20px 10px' }}>
                    No matching settings
                  </div>
                )}
              </div>

              {/* ── Content ── */}
              <div className="sp-content-wrap">
                <div className="sp-content-header">
                  <h1 className="sp-content-title">{CATEGORY_TITLES[activeCategory]}</h1>
                  <div className="sp-header-right">
                    <div className="sp-mode-toggle">
                      <button
                        className={mode === 'simple' ? 'on' : ''}
                        onClick={() => setMode('simple')}
                        type="button"
                      >
                        Simple
                      </button>
                      <button
                        className={mode === 'advanced' ? 'on' : ''}
                        onClick={() => setMode('advanced')}
                        type="button"
                      >
                        Advanced
                      </button>
                    </div>
                    <button
                      className="sp-close-btn"
                      onClick={onClose}
                      type="button"
                      aria-label="Close preferences"
                    >
                      <X className="sp-close-icon" />
                    </button>
                  </div>
                </div>

                <div className="sp-content">
                  {renderContent()}
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
};
