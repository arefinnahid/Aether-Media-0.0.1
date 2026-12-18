/**
 * encoder-options.ts
 * ──────────────────
 * Pure, dependency-free configuration matrices, codec capability rules,
 * container reconciliation, pre-flight validation, and job construction helpers
 * for Aether Media Encoder.
 */

export interface EncoderVideoSpec {
  codec: string;
  preset?: string;
  crf?: number;
  bitrate?: string;
  pixFmt?: string;
  height?: number;
  width?: number;
  fps?: number;
  qscale?: number;
  profile?: string;
}

export interface EncoderAudioSpec {
  codec: string;
  bitrate?: string;
  sampleRate?: number;
  channels?: number;
}

export interface ConversionPreset {
  id: string;
  name: string;
  category: 'general' | 'audio' | 'remux' | 'device' | 'web' | 'pro';
  container: string;
  video: EncoderVideoSpec | null;
  audio: EncoderAudioSpec | null;
  subtitle: 'copy' | 'burn' | 'discard';
}

export interface ConversionJob {
  id: string;
  inputPath: string;
  outputPath: string;
  container: string;
  duration: number;
  video: EncoderVideoSpec | null;
  audio: EncoderAudioSpec | null;
  subtitle?: {
    mode: 'copy' | 'burn' | 'discard';
    track?: number;
    externalPath?: string;
    language?: string;
    title?: string;
  };
  trim?: { start: number; end: number };
  extraArgs?: string[];
}

export interface SelectOptionItem<T extends string | number = string> {
  label: string;
  value: T;
  disabled?: boolean;
}

export const PRESETS: ConversionPreset[] = [
  // ─── General / Compatible ───
  {
    id: 'mp4-h264-aac-source',
    name: 'MP4 H.264 + AAC (Source Resolution)',
    category: 'general',
    container: 'mp4',
    video: { codec: 'libx264', preset: 'medium', crf: 23, pixFmt: 'yuv420p' },
    audio: { codec: 'aac', bitrate: '192k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'mp4-h265-aac',
    name: 'MP4 H.265/HEVC + AAC',
    category: 'general',
    container: 'mp4',
    video: { codec: 'libx265', preset: 'medium', crf: 28, pixFmt: 'yuv420p' },
    audio: { codec: 'aac', bitrate: '192k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'mkv-h265-opus',
    name: 'MKV H.265 + Opus',
    category: 'general',
    container: 'mkv',
    video: { codec: 'libx265', preset: 'medium', crf: 24, pixFmt: 'yuv420p' },
    audio: { codec: 'libopus', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'copy',
  },
  {
    id: 'webm-vp9-opus',
    name: 'WebM VP9 + Opus',
    category: 'general',
    container: 'webm',
    video: { codec: 'libvpx-vp9', crf: 31, pixFmt: 'yuv420p' },
    audio: { codec: 'libopus', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'webm-av1-opus',
    name: 'WebM AV1 + Opus',
    category: 'general',
    container: 'webm',
    video: { codec: 'libaom-av1', crf: 30, pixFmt: 'yuv420p' },
    audio: { codec: 'libopus', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'avi-xvid-mp3',
    name: 'AVI Xvid + MP3',
    category: 'general',
    container: 'avi',
    video: { codec: 'libxvid', qscale: 4, pixFmt: 'yuv420p' },
    audio: { codec: 'libmp3lame', bitrate: '192k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },

  // ─── Quick Re-Container (No Re-encode) ───
  {
    id: 'remux-mp4',
    name: 'Remux -> MP4',
    category: 'remux',
    container: 'mp4',
    video: { codec: 'copy' },
    audio: { codec: 'copy' },
    subtitle: 'discard',
  },
  {
    id: 'remux-mkv',
    name: 'Remux -> MKV',
    category: 'remux',
    container: 'mkv',
    video: { codec: 'copy' },
    audio: { codec: 'copy' },
    subtitle: 'copy',
  },
  {
    id: 'remux-webm',
    name: 'Remux -> WebM',
    category: 'remux',
    container: 'webm',
    video: { codec: 'copy' },
    audio: { codec: 'copy' },
    subtitle: 'discard',
  },
  {
    id: 'remux-mov',
    name: 'Remux -> MOV',
    category: 'remux',
    container: 'mov',
    video: { codec: 'copy' },
    audio: { codec: 'copy' },
    subtitle: 'discard',
  },

  // ─── Audio-Only Extraction & Conversion ───
  {
    id: 'extract-mp3',
    name: 'Extract to MP3 (320k)',
    category: 'audio',
    container: 'mp3',
    video: null,
    audio: { codec: 'libmp3lame', bitrate: '320k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'extract-flac',
    name: 'Extract to FLAC',
    category: 'audio',
    container: 'flac',
    video: null,
    audio: { codec: 'flac', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'extract-aac',
    name: 'Extract to AAC (256k)',
    category: 'audio',
    container: 'm4a',
    video: null,
    audio: { codec: 'aac', bitrate: '256k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'extract-opus',
    name: 'Extract to Opus (128k)',
    category: 'audio',
    container: 'ogg',
    video: null,
    audio: { codec: 'libopus', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'extract-wav',
    name: 'Extract to WAV',
    category: 'audio',
    container: 'wav',
    video: null,
    audio: { codec: 'pcm_s16le', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'extract-alac',
    name: 'Extract to ALAC',
    category: 'audio',
    container: 'm4a',
    video: null,
    audio: { codec: 'alac', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },

  // ─── Web / Social ───
  {
    id: 'web-youtube',
    name: 'YouTube Upload',
    category: 'web',
    container: 'mp4',
    video: { codec: 'libx264', preset: 'slow', crf: 18, pixFmt: 'yuv420p', profile: 'high' },
    audio: { codec: 'aac', bitrate: '320k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'web-twitter',
    name: 'Twitter / X',
    category: 'web',
    container: 'mp4',
    video: { codec: 'libx264', preset: 'medium', crf: 23, pixFmt: 'yuv420p', height: 1080 },
    audio: { codec: 'aac', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'web-instagram',
    name: 'Instagram',
    category: 'web',
    container: 'mp4',
    video: { codec: 'libx264', preset: 'medium', crf: 23, pixFmt: 'yuv420p', height: 1080 },
    audio: { codec: 'aac', bitrate: '128k', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'web-gif',
    name: 'GIF (Animated)',
    category: 'web',
    container: 'gif',
    video: { codec: 'gif', fps: 15, height: 480 },
    audio: null,
    subtitle: 'discard',
  },

  // ─── Pro / Archive ───
  {
    id: 'pro-prores',
    name: 'ProRes 422 HQ',
    category: 'pro',
    container: 'mov',
    video: { codec: 'prores_ks', profile: '3', pixFmt: 'yuv422p10le' },
    audio: { codec: 'pcm_s16le', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'pro-dnxhr',
    name: 'DNxHR HQ',
    category: 'pro',
    container: 'mxf',
    video: { codec: 'dnxhd', profile: 'dnxhr_hq', pixFmt: 'yuv422p' },
    audio: { codec: 'pcm_s16le', sampleRate: 48000, channels: 2 },
    subtitle: 'discard',
  },
  {
    id: 'pro-ffv1',
    name: 'FFV1 Lossless',
    category: 'pro',
    container: 'mkv',
    video: { codec: 'ffv1', pixFmt: 'yuv420p' },
    audio: { codec: 'flac', sampleRate: 48000, channels: 2 },
    subtitle: 'copy',
  },
  {
    id: 'pro-lossless-h264',
    name: 'Lossless H.264',
    category: 'pro',
    container: 'mkv',
    video: { codec: 'libx264', preset: 'ultrafast', crf: 0, pixFmt: 'yuv420p' },
    audio: { codec: 'flac', sampleRate: 48000, channels: 2 },
    subtitle: 'copy',
  },
];

export const PRESET_CATEGORIES = [
  { key: 'general', label: 'General' },
  { key: 'remux', label: 'Remux' },
  { key: 'audio', label: 'Audio' },
  { key: 'web', label: 'Web' },
  { key: 'pro', label: 'Pro' },
] as const;

export const VIDEO_CODECS = [
  { value: 'copy', label: 'Copy (No Re-encode)' },
  { value: 'libx264', label: 'H.264 (x264)' },
  { value: 'libx265', label: 'H.265/HEVC (x265)' },
  { value: 'libvpx-vp9', label: 'VP9' },
  { value: 'libaom-av1', label: 'AV1 (AOMedia Video 1)' },
  { value: 'prores_ks', label: 'Apple ProRes' },
  { value: 'dnxhd', label: 'Avid DNxHR' },
  { value: 'ffv1', label: 'FFV1 Lossless' },
  { value: 'gif', label: 'GIF (Animated)' },
  { value: 'libxvid', label: 'Xvid (MPEG-4)' },
  { value: 'none', label: 'No Video' },
];

export const VIDEO_PRESETS = [
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast',
  'medium', 'slow', 'slower', 'veryslow',
];

export const H264_PROFILE_OPTIONS: SelectOptionItem[] = [
  { label: 'Auto (Recommended)', value: '' },
  { label: 'Baseline', value: 'baseline' },
  { label: 'Main', value: 'main' },
  { label: 'High', value: 'high' },
  { label: 'High 10 (10-bit)', value: 'high10' },
  { label: 'High 4:2:2', value: 'high422' },
  { label: 'High 4:4:4', value: 'high444' },
];

export const H265_PROFILE_OPTIONS: SelectOptionItem[] = [
  { label: 'Auto (Recommended)', value: '' },
  { label: 'Main (8-bit)', value: 'main' },
  { label: 'Main 10 (10-bit)', value: 'main10' },
];

export const ALL_PIX_FMT_OPTIONS: SelectOptionItem[] = [
  { label: 'yuv420p (Most Compatible)', value: 'yuv420p' },
  { label: 'yuv422p (4:2:2)', value: 'yuv422p' },
  { label: 'yuv444p (4:4:4)', value: 'yuv444p' },
  { label: 'yuv420p10le (10-bit 4:2:0)', value: 'yuv420p10le' },
  { label: 'yuv422p10le (10-bit 4:2:2)', value: 'yuv422p10le' },
  { label: 'yuva444p10le (10-bit 4:4:4 Alpha)', value: 'yuva444p10le' },
  { label: 'nv12 (NV12 Hardware)', value: 'nv12' },
];

export const AUDIO_CODECS = [
  { value: 'copy', label: 'Copy (No Re-encode)' },
  { value: 'aac', label: 'AAC' },
  { value: 'libmp3lame', label: 'MP3' },
  { value: 'libopus', label: 'Opus' },
  { value: 'flac', label: 'FLAC (Lossless)' },
  { value: 'ac3', label: 'AC-3' },
  { value: 'pcm_s16le', label: 'PCM (Uncompressed)' },
  { value: 'alac', label: 'ALAC (Apple Lossless)' },
  { value: 'none', label: 'No Audio' },
];

export const AUDIO_BITRATES = ['64k', '96k', '128k', '160k', '192k', '256k', '320k'];
export const SAMPLE_RATES = [22050, 32000, 44100, 48000, 96000];
export const CHANNEL_OPTIONS = [
  { value: 1, label: 'Mono' },
  { value: 2, label: 'Stereo' },
  { value: 6, label: '5.1 Surround' },
];

/** Mirrors `electron/encoder/codec-profiles.cjs` AUDIO_CODEC_PROFILES */
export const CODEC_SAMPLE_RATES: Record<string, number[]> = {
  libopus: [8000, 12000, 16000, 24000, 48000],
  libmp3lame: [22050, 44100, 48000],
  ac3: [32000, 44100, 48000],
  eac3: [32000, 44100, 48000],
};

export const CODEC_MAX_CHANNELS: Record<string, number> = {
  aac: 6,
  libmp3lame: 2,
  libopus: 6,
  ac3: 6,
  eac3: 6,
  flac: 8,
  alac: 8,
  pcm_s16le: 8,
};

export const LOSSLESS_AUDIO_CODECS = new Set(['flac', 'pcm_s16le', 'alac']);

export const CONTAINERS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'ts', 'mp3', 'flac', 'm4a', 'ogg', 'wav', 'gif', 'mxf'];
export const AUDIO_ONLY_CONTAINER_SET = new Set(['mp3', 'flac', 'm4a', 'ogg', 'wav']);
export const SUBTITLE_CAPABLE_CONTAINERS = new Set(['mkv', 'mp4', 'mov', 'webm']);

export const CONTAINER_VIDEO_COMPAT: Record<string, string[]> = {
  mp4: ['copy', 'libx264', 'libx265', 'libaom-av1', 'none'],
  mkv: ['copy', 'libx264', 'libx265', 'libvpx-vp9', 'libaom-av1', 'ffv1', 'libxvid', 'prores_ks', 'dnxhd', 'none'],
  webm: ['copy', 'libvpx-vp9', 'libaom-av1', 'none'],
  mov: ['copy', 'libx264', 'libx265', 'prores_ks', 'dnxhd', 'none'],
  avi: ['copy', 'libx264', 'libxvid', 'none'],
  ts: ['copy', 'libx264', 'libx265', 'none'],
  gif: ['gif'],
  mxf: ['copy', 'dnxhd', 'prores_ks', 'none'],
  mp3: ['none'],
  flac: ['none'],
  m4a: ['none'],
  ogg: ['none'],
  wav: ['none'],
};

export const CONTAINER_AUDIO_COMPAT: Record<string, string[]> = {
  mp4: ['copy', 'aac', 'ac3', 'alac', 'libmp3lame', 'libopus', 'none'],
  mkv: ['copy', 'aac', 'libmp3lame', 'libopus', 'flac', 'ac3', 'pcm_s16le', 'alac', 'none'],
  webm: ['copy', 'libopus', 'none'],
  mov: ['copy', 'aac', 'ac3', 'alac', 'pcm_s16le', 'none'],
  avi: ['copy', 'libmp3lame', 'ac3', 'pcm_s16le', 'none'],
  ts: ['copy', 'aac', 'ac3', 'libmp3lame', 'none'],
  gif: ['none'],
  mxf: ['copy', 'pcm_s16le', 'none'],
  mp3: ['libmp3lame'],
  flac: ['flac'],
  m4a: ['aac', 'alac'],
  ogg: ['libopus'],
  wav: ['pcm_s16le'],
};

export const VIDEO_CODEC_CONTAINERS: Record<string, string[]> = {
  libx264: ['mp4', 'mkv', 'avi', 'mov', 'ts'],
  libx265: ['mp4', 'mkv', 'mov', 'ts'],
  'libvpx-vp9': ['webm', 'mkv'],
  'libaom-av1': ['mp4', 'mkv', 'webm'],
  prores_ks: ['mov', 'mkv', 'mxf'],
  dnxhd: ['mov', 'mxf', 'mkv'],
  ffv1: ['mkv'],
  gif: ['gif'],
  libxvid: ['avi', 'mkv'],
};

export const HW_VIDEO_CONTAINERS: Record<string, string[]> = {
  h264_nvenc: ['mp4', 'mkv', 'mov', 'ts'],
  hevc_nvenc: ['mp4', 'mkv', 'mov', 'ts'],
  av1_nvenc: ['mp4', 'mkv', 'webm'],
  h264_qsv: ['mp4', 'mkv', 'mov', 'ts'],
  hevc_qsv: ['mp4', 'mkv', 'mov', 'ts'],
  av1_qsv: ['mp4', 'mkv', 'webm'],
  h264_amf: ['mp4', 'mkv', 'mov', 'ts'],
  hevc_amf: ['mp4', 'mkv', 'mov', 'ts'],
  av1_amf: ['mp4', 'mkv', 'webm'],
};

export const AUDIO_ONLY_CONTAINERS: Record<string, string> = {
  libmp3lame: 'mp3',
  flac: 'flac',
  libopus: 'ogg',
  pcm_s16le: 'wav',
  aac: 'm4a',
  alac: 'm4a',
  ac3: 'mp4',
};

const CONTAINER_PRIORITY = ['mp4', 'mkv', 'webm', 'mov', 'mxf', 'avi', 'ts'];

export const SUBTITLE_MODES = [
  { value: 'copy', label: 'Softcode (Mux)' },
  { value: 'burn', label: 'Burn In (Hardsub)' },
  { value: 'discard', label: 'Discard' },
] as const;

export const SUBTITLE_LANGUAGES: SelectOptionItem[] = [
  { value: 'und', label: 'Undetermined (und)' },
  { value: 'eng', label: 'English (eng)' },
  { value: 'ben', label: 'Bengali (ben)' },
  { value: 'hin', label: 'Hindi (hin)' },
  { value: 'jpn', label: 'Japanese (jpn)' },
  { value: 'kor', label: 'Korean (kor)' },
  { value: 'chi', label: 'Chinese (chi)' },
  { value: 'spa', label: 'Spanish (spa)' },
  { value: 'fre', label: 'French (fre)' },
  { value: 'ger', label: 'German (ger)' },
  { value: 'ara', label: 'Arabic (ara)' },
  { value: 'por', label: 'Portuguese (por)' },
  { value: 'rus', label: 'Russian (rus)' },
  { value: 'ita', label: 'Italian (ita)' },
];

export function isHardwareCodec(codec: string): boolean {
  return /_(?:nvenc|qsv|amf)$/.test(codec);
}

export function supportsVideoPreset(codec: string): boolean {
  return codec === 'libx264' || codec === 'libx265' || codec.endsWith('_nvenc');
}

export function supportsVideoQualityMode(codec: string): boolean {
  return (
    codec === 'libx264' ||
    codec === 'libx265' ||
    codec === 'libvpx-vp9' ||
    codec === 'libaom-av1' ||
    codec === 'libxvid' ||
    isHardwareCodec(codec)
  );
}

export function getAllowedPixFmtsForCodec(codec: string, profile?: string): string[] {
  if (!codec || codec === 'copy' || codec === 'none' || codec === 'gif') return [];
  if (codec === 'prores_ks') return ['yuv422p10le', 'yuva444p10le'];
  if (codec === 'dnxhd') {
    return profile === 'dnxhr_hqx' ? ['yuv422p10le'] : ['yuv422p', 'yuv422p10le'];
  }
  if (codec === 'libxvid') return ['yuv420p'];
  if (codec.endsWith('_qsv')) return ['nv12', 'yuv420p'];
  if (isHardwareCodec(codec)) return ['yuv420p', 'yuv420p10le'];
  return ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'];
}

export function getDefaultPixFmtForCodec(codec: string, profile?: string): string {
  if (!codec || codec === 'copy' || codec === 'none' || codec === 'gif') return '';
  if (codec === 'prores_ks') return profile === '4' ? 'yuva444p10le' : 'yuv422p10le';
  if (codec === 'dnxhd') return profile === 'dnxhr_hqx' ? 'yuv422p10le' : 'yuv422p';
  if (codec.endsWith('_qsv')) return 'nv12';
  return 'yuv420p';
}

export function getPixFmtOptionsForCodec(codec: string, profile?: string): SelectOptionItem[] {
  const allowed = getAllowedPixFmtsForCodec(codec, profile);
  if (allowed.length === 0) return [];
  const byValue = new Map(ALL_PIX_FMT_OPTIONS.map((opt) => [opt.value, opt]));
  return allowed
    .map((val) => byValue.get(val))
    .filter((opt): opt is SelectOptionItem => Boolean(opt));
}

export function reconcileVideoProfileWithPixFmt(
  codec: string,
  profile: string,
  pixFmt: string
): string {
  if (!profile) return '';
  if (codec === 'libx264') {
    if (pixFmt === 'yuv420p10le' && ['baseline', 'main', 'high'].includes(profile)) {
      return 'high10';
    }
    if (pixFmt === 'yuv422p' && ['baseline', 'main', 'high', 'high10'].includes(profile)) {
      return 'high422';
    }
    if (pixFmt === 'yuv444p' && profile !== 'high444') {
      return 'high444';
    }
    if (pixFmt === 'yuv420p' && ['high10', 'high422', 'high444'].includes(profile)) {
      return 'high';
    }
  }
  if (codec === 'libx265') {
    if (pixFmt === 'yuv420p10le' && profile === 'main') return 'main10';
    if (pixFmt !== 'yuv420p10le' && profile === 'main10') return 'main';
  }
  return profile;
}

export function clampSampleRateForCodec(codec: string, sampleRate: number): number {
  const allowed = CODEC_SAMPLE_RATES[codec];
  if (!allowed || allowed.includes(sampleRate)) return sampleRate;
  return allowed.reduce((prev, curr) =>
    Math.abs(curr - sampleRate) < Math.abs(prev - sampleRate) ? curr : prev
  );
}

export function clampChannelsForCodec(codec: string, channels: number): number {
  const maxCh = CODEC_MAX_CHANNELS[codec] ?? 6;
  return Math.min(maxCh, Math.max(1, Math.round(channels || 2)));
}

export function isPairCompatibleWithContainer(
  container: string,
  vCodec: string,
  aCodec: string,
  sourceVideoCodec?: string,
  sourceAudioCodec?: string
): boolean {
  const vidCompat = CONTAINER_VIDEO_COMPAT[container];
  const audCompat = CONTAINER_AUDIO_COMPAT[container];

  if (vCodec === 'copy') {
    if (container === 'gif' || AUDIO_ONLY_CONTAINER_SET.has(container)) return false;
    if (container === 'webm' && sourceVideoCodec && !['vp8', 'vp9', 'av1'].includes(sourceVideoCodec)) return false;
  } else if (vCodec !== 'none') {
    const allowedContainers = HW_VIDEO_CONTAINERS[vCodec] || VIDEO_CODEC_CONTAINERS[vCodec];
    if (allowedContainers && !allowedContainers.includes(container)) return false;
    if (vidCompat && !vidCompat.includes(vCodec) && !HW_VIDEO_CONTAINERS[vCodec]) return false;
  }

  if (aCodec === 'copy') {
    if (container === 'gif') return false;
    if (container === 'webm' && sourceAudioCodec && !['opus', 'vorbis'].includes(sourceAudioCodec)) return false;
    if (['mp3', 'flac', 'ogg', 'wav'].includes(container)) return false;
  } else if (aCodec !== 'none') {
    if (audCompat && !audCompat.includes(aCodec)) return false;
  }

  return true;
}

export function pickMostSuitableContainer(
  vCodec: string,
  aCodec: string,
  currentContainer: string,
  sourceVideoCodec?: string,
  sourceAudioCodec?: string
): string {
  if (vCodec === 'gif') return 'gif';

  if (vCodec === 'none') {
    if (aCodec === 'none') {
      return isPairCompatibleWithContainer(currentContainer, vCodec, aCodec, sourceVideoCodec, sourceAudioCodec)
        ? currentContainer
        : 'mkv';
    }
    if (aCodec === 'copy') {
      if (sourceAudioCodec === 'mp3') return 'mp3';
      if (sourceAudioCodec === 'opus' || sourceAudioCodec === 'vorbis') return 'ogg';
      if (sourceAudioCodec === 'flac') return 'flac';
      if (sourceAudioCodec?.startsWith('pcm_')) return 'wav';
      return 'm4a';
    }
    return AUDIO_ONLY_CONTAINERS[aCodec] || 'm4a';
  }

  if (isPairCompatibleWithContainer(currentContainer, vCodec, aCodec, sourceVideoCodec, sourceAudioCodec)) {
    return currentContainer;
  }

  const preferredOrder = [...CONTAINER_PRIORITY];
  if (vCodec === 'libvpx-vp9' || vCodec === 'libaom-av1' || vCodec.startsWith('av1_')) {
    preferredOrder.unshift('webm');
  } else if (vCodec === 'prores_ks') {
    preferredOrder.unshift('mov');
  } else if (vCodec === 'dnxhd') {
    preferredOrder.unshift('mxf', 'mov');
  } else if (vCodec === 'libxvid') {
    preferredOrder.unshift('avi');
  }

  for (const cand of preferredOrder) {
    if (isPairCompatibleWithContainer(cand, vCodec, aCodec, sourceVideoCodec, sourceAudioCodec)) {
      return cand;
    }
  }

  return 'mkv';
}

export function sanitizeOutputFilename(name: string, maxLen = 80): string {
  let clean = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();
  clean = clean.replace(/[. ]+$/, '');
  if (clean.length > maxLen) {
    clean = clean.slice(0, maxLen).trim().replace(/[. ]+$/, '');
  }
  return clean || 'converted_media';
}

export function buildOutputPath(outputDir: string, safeName: string, container: string): string {
  const outName = `${sanitizeOutputFilename(safeName || 'output', 100)}.${container}`;
  if (!outputDir) return outName;
  const trimmed = outputDir.replace(/[\\/]+$/, '');
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
  return `${trimmed}${sep}${outName}`;
}

export function clampHwQuality(codec: string, rawCrf: number): number {
  const minQ = codec.endsWith('_nvenc') || codec.endsWith('_qsv') ? 1 : 0;
  return Math.min(51, Math.max(minQ, Math.round(Number.isFinite(rawCrf) ? rawCrf : 23)));
}

export interface EncoderFormState {
  sourceFile: string | null;
  duration: number;
  outputDir: string;
  outputFilename: string;
  outputContainer: string;
  videoCodec: string;
  videoPreset: string;
  videoCrf: number;
  videoBitrate: number;
  videoQualityMode: 'crf' | 'bitrate';
  videoPixFmt: string;
  videoHeight: number | null;
  videoWidth: number | null;
  videoFps: number | null;
  videoProfile: string;
  videoQscale: number | null;
  audioCodec: string;
  audioBitrate: string;
  audioSampleRate: number;
  audioChannels: number;
  subtitleMode: 'copy' | 'burn' | 'discard';
  subtitleTrack: number;
  externalSubPath: string | null;
  subtitleLanguage: string;
  subtitleTitle: string;
  trimStart: number | null;
  trimEnd: number | null;
  hasEmbeddedSubtitles?: boolean;
}

export function canSoftcodeSubtitles(container: string, videoCodec: string): boolean {
  return SUBTITLE_CAPABLE_CONTAINERS.has(container) && videoCodec !== 'none' && videoCodec !== 'gif';
}

export function canBurnSubtitles(videoCodec: string): boolean {
  return videoCodec !== 'copy' && videoCodec !== 'none';
}

export function validateEncoderState(state: Pick<
  EncoderFormState,
  'videoCodec' | 'audioCodec' | 'outputContainer' | 'subtitleMode' | 'externalSubPath' | 'hasEmbeddedSubtitles' | 'trimStart' | 'trimEnd'
>): string | null {
  if (state.videoCodec === 'none' && state.audioCodec === 'none') {
    return 'Enable at least a Video or Audio stream before converting.';
  }
  if (state.subtitleMode === 'burn') {
    if (state.videoCodec === 'copy') {
      return 'Subtitle burn-in requires re-encoding video (switch off Copy).';
    }
    if (state.videoCodec === 'none') {
      return 'Subtitle burn-in requires a video stream (switch Video Codec or set Subtitle Handling to Discard).';
    }
    if (!state.externalSubPath?.trim() && state.hasEmbeddedSubtitles === false) {
      return 'No embedded subtitles found to burn in — select an external subtitle file or switch to Discard.';
    }
  }
  if (state.subtitleMode === 'copy' && !canSoftcodeSubtitles(state.outputContainer, state.videoCodec)) {
    return `.${state.outputContainer.toUpperCase()} / ${state.videoCodec === 'none' ? 'Audio-only' : state.videoCodec.toUpperCase()} does not support softcoded subtitles.`;
  }
  if (state.trimStart != null && state.trimEnd != null && state.trimEnd > 0 && state.trimEnd <= state.trimStart) {
    return 'Trim end time must be greater than start time.';
  }
  return null;
}

export function buildConversionJob(state: EncoderFormState, id = `job-${Date.now()}`): ConversionJob | null {
  if (!state.sourceFile) return null;

  const ext = state.outputContainer;
  const outPath = buildOutputPath(state.outputDir, state.outputFilename || 'output', ext);
  const hasTrim = (state.trimStart != null && state.trimStart > 0) || (state.trimEnd != null && state.trimEnd > 0);
  const supportsPreset = supportsVideoPreset(state.videoCodec);
  const supportsQuality = supportsVideoQualityMode(state.videoCodec);
  const cleanHeight = state.videoHeight && state.videoHeight > 0 ? Math.round(state.videoHeight) : undefined;
  const cleanWidth = state.videoWidth && state.videoWidth > 0 ? Math.round(state.videoWidth) : undefined;
  const cleanFps = state.videoFps && state.videoFps > 0 ? state.videoFps : undefined;
  const cleanProfile = reconcileVideoProfileWithPixFmt(state.videoCodec, state.videoProfile, state.videoPixFmt);

  const clampedRate = clampSampleRateForCodec(state.audioCodec, state.audioSampleRate);
  const clampedCh = clampChannelsForCodec(state.audioCodec, state.audioChannels);

  const qscaleVal = state.videoQscale != null
    ? Math.min(31, Math.max(1, Math.round(state.videoQscale)))
    : 4;

  return {
    id,
    inputPath: state.sourceFile,
    outputPath: outPath,
    container: ext,
    duration: Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0,
    video: state.videoCodec === 'none' ? null : {
      codec: state.videoCodec,
      ...(state.videoCodec !== 'copy' && {
        ...(supportsPreset && state.videoPreset ? { preset: state.videoPreset } : {}),
        ...(supportsQuality
          ? (state.videoCodec === 'libxvid'
            ? (state.videoQualityMode === 'bitrate' ? { bitrate: `${state.videoBitrate}M` } : { qscale: qscaleVal })
            : (state.videoQualityMode === 'crf'
              ? { crf: isHardwareCodec(state.videoCodec) ? clampHwQuality(state.videoCodec, state.videoCrf) : state.videoCrf }
              : { bitrate: `${state.videoBitrate}M` }))
          : {}),
        ...(cleanProfile && ['libx264', 'libx265', 'prores_ks', 'dnxhd'].includes(state.videoCodec) ? { profile: cleanProfile } : {}),
        ...(state.videoPixFmt && state.videoCodec !== 'gif' ? { pixFmt: state.videoPixFmt } : {}),
        ...(cleanHeight ? { height: cleanHeight } : {}),
        ...(cleanWidth ? { width: cleanWidth } : {}),
        ...(cleanFps ? { fps: cleanFps } : {}),
      }),
    },
    audio: state.audioCodec === 'none' ? null : {
      codec: state.audioCodec,
      ...(state.audioCodec !== 'copy' && {
        ...(!LOSSLESS_AUDIO_CODECS.has(state.audioCodec) ? { bitrate: state.audioBitrate } : {}),
        sampleRate: clampedRate,
        channels: clampedCh,
      }),
    },
    subtitle: {
      mode: state.subtitleMode,
      track: state.subtitleTrack,
      ...(state.externalSubPath?.trim() ? { externalPath: state.externalSubPath.trim().replace(/^"+|"+$/g, '') } : {}),
      ...(state.subtitleMode === 'copy' && state.subtitleLanguage ? { language: state.subtitleLanguage } : {}),
      ...(state.subtitleMode === 'copy' && state.subtitleTitle.trim() ? { title: state.subtitleTitle.trim() } : {}),
    },
    ...(hasTrim ? { trim: { start: state.trimStart || 0, end: state.trimEnd || 0 } } : {}),
  };
}
