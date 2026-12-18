import type { VRProjection } from '../vr-engine/vr-projections';

export type SettingsMode = 'simple' | 'advanced';
export const SETTINGS_MODE_STORAGE_KEY = 'pref_settingsMode';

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

export const PREF_DEFAULTS: AetherPreferences = {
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

export type PrefKey = keyof AetherPreferences;

const LS_PREFIX = 'pref_';

export const LEGACY_DOWNLOAD_KEYS: Partial<Record<PrefKey, string>> = {
  downloadSavePath: 'dl_save_path',
  downloadOutputFormat: 'dl_output_format',
  downloadProxy: 'dl_proxy',
  downloadThreads: 'dl_threads',
  downloadAdaptiveThreads: 'dl_adaptive_threads',
  downloadMaxRetries: 'dl_max_retries',
  downloadMemoryBudget: 'dl_memory_budget',
  downloadWriteBuffer: 'dl_write_buffer',
  downloadSpeedSmoothing: 'dl_speed_smoothing',
  downloadDiskSpaceCheck: 'dl_disk_space_check',
  downloadMultiAudioPolicy: 'dl_multi_audio_policy',
  recRemuxEnabled: 'rec_remux_enabled',
  recOutputFormat: 'rec_output_format',
  recBitratePreset: 'rec_bitrate_preset',
};

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function clampFinite(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function parseTooltipDelayMs(raw: unknown): number {
  return Math.round(clampFinite(raw, PREF_DEFAULTS.tooltipDelay, 0, 2000));
}

export function parseBufferTargetSeconds(raw: unknown): number {
  return Math.round(clampFinite(raw, PREF_DEFAULTS.bufferTarget, 5, 120));
}

export function clampSeekStepSeconds(raw: unknown): number {
  return Math.round(clampFinite(raw, PREF_DEFAULTS.seekStep, 1, 30));
}

export function clampBandwidthCapMbps(raw: unknown): number {
  return Math.round(clampFinite(raw, PREF_DEFAULTS.bandwidthCap, 0, 100));
}

export function clampSubtitleSyncOffsetMs(raw: unknown): number {
  return Math.round(clampFinite(raw, PREF_DEFAULTS.subtitleSyncOffset, -2000, 2000));
}

export function normalizeSubtitleRenderQuality(raw: unknown): number {
  const n = Number(raw);
  if (n === 0.5 || n === 0.75 || n === 1) return n;
  if (!Number.isFinite(n) || n <= 0) return PREF_DEFAULTS.subtitleRenderQuality;
  if (n < 0.625) return 0.5;
  if (n < 0.875) return 0.75;
  return 1.0;
}

export function normalizePrefValue<K extends PrefKey>(key: K, raw: unknown): AetherPreferences[K] {
  const def = PREF_DEFAULTS[key];
  if (raw === null || raw === undefined) return def;

  switch (key) {
    case 'bufferTarget':
      return parseBufferTargetSeconds(raw) as AetherPreferences[K];
    case 'bandwidthCap':
      return clampBandwidthCapMbps(raw) as AetherPreferences[K];
    case 'seekStep':
      return clampSeekStepSeconds(raw) as AetherPreferences[K];
    case 'tooltipDelay':
      return parseTooltipDelayMs(raw) as AetherPreferences[K];
    case 'defaultSpeed':
      return clampFinite(raw, PREF_DEFAULTS.defaultSpeed, 0.25, 5) as AetherPreferences[K];
    case 'subtitleFontSize':
      return Math.round(clampFinite(raw, PREF_DEFAULTS.subtitleFontSize, 14, 52)) as AetherPreferences[K];
    case 'subtitleFontWeight': {
      const weights = [400, 500, 600, 700, 900];
      const n = Number(raw);
      return (weights.includes(n) ? n : PREF_DEFAULTS.subtitleFontWeight) as AetherPreferences[K];
    }
    case 'subtitleRenderQuality':
      return normalizeSubtitleRenderQuality(raw) as AetherPreferences[K];
    case 'subtitleSyncOffset':
      return clampSubtitleSyncOffsetMs(raw) as AetherPreferences[K];
    case 'maxConcurrentDownloads':
      return Math.round(clampFinite(raw, PREF_DEFAULTS.maxConcurrentDownloads, 1, 8)) as AetherPreferences[K];
    case 'downloadOutputFormat':
      return (raw === 'mp4' || raw === 'mkv' || raw === 'original' ? raw : 'mp4') as AetherPreferences[K];
    case 'downloadSpeedSmoothing':
      return (raw === 'smooth' || raw === 'balanced' || raw === 'responsive' ? raw : 'balanced') as AetherPreferences[K];
    case 'downloadMultiAudioPolicy':
      return (raw === 'pause_ask' || raw === 'skip_failed_dubs' ? raw : 'pause_ask') as AetherPreferences[K];
    case 'recOutputFormat':
      return (raw === 'mp4' || raw === 'mkv' || raw === 'webm' ? raw : 'mp4') as AetherPreferences[K];
    case 'recBitratePreset':
      return (raw === 'high' || raw === 'medium' || raw === 'low' ? raw : 'high') as AetherPreferences[K];
    default: {
      if (typeof def === 'boolean') {
        if (typeof raw === 'boolean') return raw as AetherPreferences[K];
        return (String(raw) === 'true') as AetherPreferences[K];
      }
      if (typeof def === 'number') {
        const n = Number(raw);
        return (Number.isFinite(n) ? n : def) as AetherPreferences[K];
      }
      return String(raw) as AetherPreferences[K];
    }
  }
}

export function loadPref<K extends PrefKey>(key: K, storage: StorageLike | null = getDefaultStorage()): AetherPreferences[K] {
  if (!storage) return PREF_DEFAULTS[key];
  try {
    let raw = storage.getItem(LS_PREFIX + key);
    const legacyKey = LEGACY_DOWNLOAD_KEYS[key];
    if (key === 'downloadSavePath' || key === 'downloadProxy') {
      if ((!raw || raw === '') && legacyKey) {
        raw = storage.getItem(legacyKey);
      }
    } else if (key === 'downloadOutputFormat' && raw === null) {
      raw = legacyKey ? storage.getItem(legacyKey) : null;
      if (raw === null) {
        const legacyRec = storage.getItem('rec_output_format');
        if (legacyRec === 'mp4' || legacyRec === 'mkv') raw = legacyRec;
      }
    } else if (legacyKey && raw === null) {
      raw = storage.getItem(legacyKey);
    }

    if (raw === null) return PREF_DEFAULTS[key];
    return normalizePrefValue(key, raw);
  } catch {
    return PREF_DEFAULTS[key];
  }
}

export function savePref<K extends PrefKey>(
  key: K,
  value: AetherPreferences[K],
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    const normalized = normalizePrefValue(key, value);
    storage.setItem(LS_PREFIX + key, String(normalized));
    const legacyKey = LEGACY_DOWNLOAD_KEYS[key];
    if (legacyKey) {
      storage.setItem(legacyKey, String(normalized));
    }
  } catch {
    /* quota exceeded — ignore */
  }
}

export function loadAllPrefs(storage: StorageLike | null = getDefaultStorage()): AetherPreferences {
  const prefs = { ...PREF_DEFAULTS };
  for (const key of Object.keys(PREF_DEFAULTS) as PrefKey[]) {
    (prefs as Record<string, unknown>)[key] = loadPref(key, storage);
  }
  return prefs;
}

export function loadSettingsMode(storage: StorageLike | null = getDefaultStorage()): SettingsMode {
  if (!storage) return 'simple';
  try {
    return storage.getItem(SETTINGS_MODE_STORAGE_KEY) === 'advanced' ? 'advanced' : 'simple';
  } catch {
    return 'simple';
  }
}

export function saveSettingsMode(mode: SettingsMode, storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_MODE_STORAGE_KEY, mode === 'advanced' ? 'advanced' : 'simple');
  } catch {
    /* quota exceeded — ignore */
  }
}

// ── VR Preference Helpers ───────────────────────────────────────────────────

export const VR_DEFAULTS = {
  projection: 'equirectangular' as VRProjection,
  eye: 'mono' as 'mono' | 'left' | 'right',
  fov: 90,
  sensitivity: 1.0,
  invertY: false,
};

const VALID_VR_PROJECTIONS = new Set<VRProjection>([
  'equirectangular',
  'equirectangular_180',
  'sbs',
  'tb',
  'eac',
  'cubemap',
]);

export function normalizeVrProjection(raw: unknown): VRProjection {
  return VALID_VR_PROJECTIONS.has(raw as VRProjection) ? (raw as VRProjection) : VR_DEFAULTS.projection;
}

export function normalizeVrEye(raw: unknown): 'mono' | 'left' | 'right' {
  return raw === 'left' || raw === 'right' || raw === 'mono' ? raw : VR_DEFAULTS.eye;
}

export function clampVrFov(raw: unknown): number {
  return Math.round(clampFinite(raw, VR_DEFAULTS.fov, 30, 120));
}

export function clampVrSensitivity(raw: unknown): number {
  const clamped = clampFinite(raw, VR_DEFAULTS.sensitivity, 0.1, 3.0);
  return Math.round(clamped * 10) / 10;
}

// ── UTF-8 Safe Resume Position Keys ─────────────────────────────────────────

function encodeUtf8Base64(input: string): string {
  if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(input);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }
  return Buffer.from(input, 'utf8').toString('base64');
}

export function encodeResumeStorageKey(mediaId: string): string {
  return `resume_${encodeUtf8Base64(mediaId)}`;
}

export function getResumeLookupKeys(mediaId: string): string[] {
  const primary = encodeResumeStorageKey(mediaId);
  const keys = [primary];
  try {
    if (typeof btoa === 'function') {
      const legacy = `resume_${btoa(mediaId)}`;
      if (legacy !== primary) keys.push(legacy);
    }
  } catch {
    // Non-Latin1 strings threw in legacy btoa(mediaId) — no legacy entry possible
  }
  return keys;
}

// ── Shared Subtitle CSS / Preview Styling ───────────────────────────────────

export function hexToRgba(hex: string, alpha: number): string {
  const clean = String(hex || '').trim().replace(/^#/, '');
  let r = 0;
  let g = 0;
  let b = 0;
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (/^[0-9a-f]{6}$/i.test(clean)) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  } else {
    return `rgba(0, 0, 0, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface SubtitleStyleInput {
  fontSize: number;
  fontFamily: string;
  color: string;
  fontWeight: number;
  bgFill: string;
  textBorder: string;
  borderColor: string;
}

export interface SubtitleStyleVars {
  fontSizeCss: string;
  fontFamilyCss: string;
  color: string;
  fontWeight: string;
  borderColor: string;
  bgColor: string;
  bgPadding: string;
  borderRadius: string;
  textStroke: string;
  textShadow: string;
}

export function buildSubtitleStyleVars(opts: SubtitleStyleInput): SubtitleStyleVars {
  const borderColor = opts.borderColor || '#000000';
  let bgColor = 'transparent';
  let bgPadding = '0px';
  let borderRadius = '0px';

  if (opts.bgFill === 'subtle') {
    bgColor = 'rgba(0, 0, 0, 0.45)';
    bgPadding = '4px 14px';
    borderRadius = '6px';
  } else if (opts.bgFill === 'semi') {
    bgColor = 'rgba(0, 0, 0, 0.75)';
    bgPadding = '4px 14px';
    borderRadius = '6px';
  } else if (opts.bgFill === 'solid') {
    bgColor = 'rgba(0, 0, 0, 0.95)';
    bgPadding = '4px 14px';
    borderRadius = '6px';
  }

  let textStroke = '0px transparent';
  let textShadow = `0 0 4px ${hexToRgba(borderColor, 0.85)}, 0 2px 4px ${hexToRgba(borderColor, 0.85)}, 0 4px 10px ${hexToRgba(borderColor, 0.95)}`;

  if (opts.textBorder === 'thin') {
    textStroke = `1.5px ${borderColor}`;
    textShadow = '0 1px 3px rgba(0,0,0,0.7)';
  } else if (opts.textBorder === 'medium') {
    textStroke = `2.5px ${borderColor}`;
    textShadow = '0 2px 5px rgba(0,0,0,0.8)';
  } else if (opts.textBorder === 'thick') {
    textStroke = `4px ${borderColor}`;
    textShadow = '0 3px 8px rgba(0,0,0,0.9)';
  } else if (opts.textBorder === '3d') {
    textStroke = '0px transparent';
    textShadow = `2px 2px 0 ${borderColor}, 3px 3px 0 ${borderColor}, 4px 4px 6px rgba(0,0,0,0.9)`;
  } else if (opts.textBorder === 'none') {
    textStroke = '0px transparent';
    textShadow = 'none';
  }

  return {
    fontSizeCss: `${clampFinite(opts.fontSize, 28, 14, 52)}px`,
    fontFamilyCss: `"${opts.fontFamily || 'Google Sans'}", sans-serif`,
    color: opts.color || '#ffffff',
    fontWeight: String(opts.fontWeight || 400),
    borderColor,
    bgColor,
    bgPadding,
    borderRadius,
    textStroke,
    textShadow,
  };
}

// ── Dynamic Shortcut Labels ─────────────────────────────────────────────────

export function getShortcutDefinitions(seekStep: number): Array<{ label: string; keys: string }> {
  const step = clampSeekStepSeconds(seekStep);
  return [
    { label: 'Play / Pause', keys: 'Space / K' },
    { label: `Seek Forward ${step}s`, keys: '→ / L' },
    { label: `Seek Backward ${step}s`, keys: '← / J' },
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
}
