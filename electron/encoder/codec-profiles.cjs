'use strict';

/**
 * Codec capability profiles, hardware encoder mappings, and container
 * compatibility helpers for Aether Media Encoder.
 */

const HARDWARE_CODEC_META = {
  h264_nvenc: { family: 'h264', vendor: 'nvenc', label: 'H.264 (NVIDIA NVENC)', mode: 'nvenc', pixFmt: 'yuv420p' },
  hevc_nvenc: { family: 'hevc', vendor: 'nvenc', label: 'H.265 (NVIDIA NVENC)', mode: 'nvenc', pixFmt: 'yuv420p' },
  av1_nvenc:  { family: 'av1',  vendor: 'nvenc', label: 'AV1 (NVIDIA NVENC)',   mode: 'nvenc', pixFmt: 'yuv420p' },
  h264_qsv:   { family: 'h264', vendor: 'qsv',   label: 'H.264 (Intel QSV)',    mode: 'qsv',   pixFmt: 'nv12' },
  hevc_qsv:   { family: 'hevc', vendor: 'qsv',   label: 'H.265 (Intel QSV)',    mode: 'qsv',   pixFmt: 'nv12' },
  av1_qsv:    { family: 'av1',  vendor: 'qsv',   label: 'AV1 (Intel QSV)',      mode: 'qsv',   pixFmt: 'nv12' },
  h264_amf:   { family: 'h264', vendor: 'amf',   label: 'H.264 (AMD AMF)',      mode: 'amf',   pixFmt: 'yuv420p' },
  hevc_amf:   { family: 'hevc', vendor: 'amf',   label: 'H.265 (AMD AMF)',      mode: 'amf',   pixFmt: 'yuv420p' },
  av1_amf:    { family: 'av1',  vendor: 'amf',   label: 'AV1 (AMD AMF)',        mode: 'amf',   pixFmt: 'yuv420p' },
};

const SOFTWARE_VIDEO_PROFILES = {
  libx264: {
    supportsCrf: true,
    supportsPreset: true,
    supportsProfile: true,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'],
    defaultPixFmt: 'yuv420p',
  },
  libx265: {
    supportsCrf: true,
    supportsPreset: true,
    supportsProfile: true,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'],
    defaultPixFmt: 'yuv420p',
  },
  'libvpx-vp9': {
    supportsCrf: true,
    supportsPreset: false,
    supportsProfile: false,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'],
    defaultPixFmt: 'yuv420p',
  },
  'libaom-av1': {
    supportsCrf: true,
    supportsPreset: false,
    supportsProfile: false,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'],
    defaultPixFmt: 'yuv420p',
  },
  prores_ks: {
    supportsCrf: false,
    supportsPreset: false,
    supportsProfile: true,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv422p10le', 'yuva444p10le'],
    defaultPixFmt: 'yuv422p10le',
    defaultProfile: '3',
  },
  dnxhd: {
    supportsCrf: false,
    supportsPreset: false,
    supportsProfile: true,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv422p', 'yuv422p10le'],
    defaultPixFmt: 'yuv422p',
    defaultProfile: 'dnxhr_hq',
  },
  ffv1: {
    supportsCrf: false,
    supportsPreset: false,
    supportsProfile: false,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p', 'yuv422p', 'yuv444p', 'yuv420p10le'],
    defaultPixFmt: 'yuv420p',
  },
  libxvid: {
    supportsCrf: false,
    supportsPreset: false,
    supportsProfile: false,
    supportsQscale: true,
    requiresEvenDimensions: true,
    allowedPixFmts: ['yuv420p'],
    defaultPixFmt: 'yuv420p',
    defaultQscale: 4,
  },
  gif: {
    supportsCrf: false,
    supportsPreset: false,
    supportsProfile: false,
    requiresEvenDimensions: false,
    allowedPixFmts: [],
    defaultPixFmt: null,
  },
};

const AUDIO_CODEC_PROFILES = {
  aac:        { lossless: false, maxChannels: 6, allowedSampleRates: null },
  libmp3lame: { lossless: false, maxChannels: 2, allowedSampleRates: [22050, 44100, 48000] },
  libopus:    { lossless: false, maxChannels: 6, allowedSampleRates: [8000, 12000, 16000, 24000, 48000] },
  ac3:        { lossless: false, maxChannels: 6, allowedSampleRates: [32000, 44100, 48000] },
  eac3:       { lossless: false, maxChannels: 6, allowedSampleRates: [32000, 44100, 48000] },
  flac:       { lossless: true,  maxChannels: 8, allowedSampleRates: null },
  alac:       { lossless: true,  maxChannels: 8, allowedSampleRates: null },
  pcm_s16le:  { lossless: true,  maxChannels: 8, allowedSampleRates: null },
};

// Source stream codec compatibility by container for stream copy (`-c copy`)
const CONTAINER_RAW_VIDEO_MAP = {
  mp4:  new Set(['h264', 'hevc', 'h265', 'av1', 'mpeg4']),
  mov:  new Set(['h264', 'hevc', 'h265', 'prores', 'dnxhd', 'mpeg4']),
  mkv:  null, // MKV accepts virtually every video codec
  webm: new Set(['vp8', 'vp9', 'av1']),
  avi:  new Set(['h264', 'mpeg4', 'msmpeg4v3', 'xvid', 'mjpeg']),
  ts:   new Set(['h264', 'hevc', 'h265', 'mpeg2video']),
  mxf:  new Set(['dnxhd', 'prores', 'mpeg2video', 'h264']),
};

const CONTAINER_RAW_AUDIO_MAP = {
  mp4:  new Set(['aac', 'ac3', 'eac3', 'alac', 'mp3', 'opus']),
  mov:  new Set(['aac', 'ac3', 'eac3', 'alac', 'pcm_s16le', 'pcm_s24le', 'mp3']),
  mkv:  null,
  webm: new Set(['opus', 'vorbis']),
  avi:  new Set(['mp3', 'ac3', 'pcm_s16le', 'aac']),
  ts:   new Set(['aac', 'ac3', 'eac3', 'mp3', 'mp2']),
  mxf:  new Set(['pcm_s16le', 'pcm_s24le']),
};

function getVideoProfile(codec) {
  if (!codec) return null;
  if (SOFTWARE_VIDEO_PROFILES[codec]) return SOFTWARE_VIDEO_PROFILES[codec];
  const hw = HARDWARE_CODEC_META[codec];
  if (!hw) return null;
  return {
    isHardware: true,
    hwVendor: hw.vendor,
    supportsCrf: false, // mapped to vendor quality flags (-cq / -global_quality / -qp)
    supportsPreset: hw.vendor === 'nvenc',
    supportsProfile: false,
    requiresEvenDimensions: true,
    allowedPixFmts: codec.endsWith('_qsv') ? ['nv12', 'yuv420p'] : ['yuv420p', 'yuv420p10le'],
    defaultPixFmt: codec.endsWith('_qsv') ? 'nv12' : 'yuv420p',
  };
}

/**
 * Sanitize and normalize a video spec so invalid leaked options from UI state
 * (such as `-crf` on GIF/DNxHR or x264 presets on VP9/AV1) never break FFmpeg.
 */
function sanitizeVideoSpec(rawVideo) {
  if (!rawVideo || rawVideo.codec === 'none') return null;
  if (rawVideo.codec === 'copy') return { codec: 'copy' };

  const codec = String(rawVideo.codec);
  const profile = getVideoProfile(codec);
  const out = { codec };

  const width = Number(rawVideo.width);
  const height = Number(rawVideo.height);
  const fps = Number(rawVideo.fps);
  if (Number.isFinite(width) && width > 0) out.width = Math.round(width);
  if (Number.isFinite(height) && height > 0) out.height = Math.round(height);
  if (Number.isFinite(fps) && fps > 0) out.fps = fps;

  if (!profile) {
    // Unknown custom encoder: preserve user-supplied fields conservatively
    return { ...rawVideo, ...out };
  }

  out.requiresEvenDimensions = !!profile.requiresEvenDimensions;

  if (profile.isHardware) {
    out.isHardware = true;
    out.hwVendor = profile.hwVendor;
    if (rawVideo.bitrate) {
      out.bitrate = String(rawVideo.bitrate);
    } else if (rawVideo.crf != null) {
      const q = Number(rawVideo.crf);
      if (Number.isFinite(q)) {
        const minQ = (profile.hwVendor === 'nvenc' || profile.hwVendor === 'qsv') ? 1 : 0;
        out.hwQuality = Math.min(51, Math.max(minQ, Math.round(q)));
      }
    }
    if (profile.hwVendor === 'nvenc' && rawVideo.preset) {
      const nvPresetMap = {
        ultrafast: 'p1', superfast: 'p2', veryfast: 'p3', faster: 'p4',
        fast: 'p4', medium: 'p5', slow: 'p6', slower: 'p7', veryslow: 'p7',
      };
      out.preset = nvPresetMap[rawVideo.preset] || (/^p[1-7]$/.test(rawVideo.preset) ? rawVideo.preset : 'p5');
    }
  } else {
    if (profile.supportsPreset && rawVideo.preset) {
      out.preset = String(rawVideo.preset);
    }
    if (rawVideo.bitrate) {
      out.bitrate = String(rawVideo.bitrate);
    } else if (profile.supportsCrf && rawVideo.crf != null) {
      out.crf = Number(rawVideo.crf);
    } else if (profile.supportsQscale) {
      const q = rawVideo.qscale != null ? Number(rawVideo.qscale) : profile.defaultQscale;
      out.qscale = Number.isFinite(q) ? Math.min(31, Math.max(1, Math.round(q))) : profile.defaultQscale;
    }
    if (profile.supportsProfile) {
      const chosenProfile = rawVideo.profile || profile.defaultProfile;
      if (chosenProfile) out.profile = String(chosenProfile);
    }
  }

  // Normalize pixel format
  if (profile.allowedPixFmts.length > 0) {
    let chosenPix = rawVideo.pixFmt && profile.allowedPixFmts.includes(rawVideo.pixFmt)
      ? rawVideo.pixFmt
      : profile.defaultPixFmt;
    if (codec === 'dnxhd' && out.profile === 'dnxhr_hqx') {
      chosenPix = 'yuv422p10le';
    } else if (codec === 'prores_ks' && out.profile === '4' && !rawVideo.pixFmt) {
      chosenPix = 'yuva444p10le';
    }
    if (chosenPix) out.pixFmt = chosenPix;
  }

  // Reconcile H.264 / H.265 profiles with pixel format so FFmpeg never rejects 10-bit or 4:2:2/4:4:4
  if (codec === 'libx264' && out.profile && out.pixFmt) {
    if (out.pixFmt === 'yuv420p10le' && ['baseline', 'main', 'high'].includes(out.profile)) {
      out.profile = 'high10';
    } else if (out.pixFmt === 'yuv422p' && ['baseline', 'main', 'high', 'high10'].includes(out.profile)) {
      out.profile = 'high422';
    } else if (out.pixFmt === 'yuv444p' && out.profile !== 'high444') {
      out.profile = 'high444';
    }
  } else if (codec === 'libx265' && out.profile === 'main' && out.pixFmt === 'yuv420p10le') {
    out.profile = 'main10';
  }

  // Codec performance/quality defaults
  if (codec === 'libvpx-vp9') {
    out.codecExtraArgs = ['-row-mt', '1', '-deadline', 'good', '-cpu-used', '2'];
    if (out.crf != null && !out.bitrate) out.codecExtraArgs.push('-b:v', '0');
  } else if (codec === 'libaom-av1') {
    // Without -cpu-used, libaom-av1 defaults to 1 (unreasonably slow: ~0.01 fps on 1080p)
    out.codecExtraArgs = ['-cpu-used', '6', '-row-mt', '1', '-tiles', '2x2'];
    if (out.crf != null && !out.bitrate) out.codecExtraArgs.push('-b:v', '0');
  }

  return out;
}

/**
 * Sanitize audio encoding specification against codec constraints.
 */
function sanitizeAudioSpec(rawAudio) {
  if (!rawAudio || rawAudio.codec === 'none') return null;
  if (rawAudio.codec === 'copy') return { codec: 'copy' };

  const codec = String(rawAudio.codec);
  const spec = AUDIO_CODEC_PROFILES[codec] || { lossless: false, maxChannels: 6, allowedSampleRates: null };
  const out = { codec };

  if (!spec.lossless && rawAudio.bitrate) {
    out.bitrate = String(rawAudio.bitrate);
  }

  const rawRate = Number(rawAudio.sampleRate);
  if (Number.isFinite(rawRate) && rawRate > 0) {
    if (Array.isArray(spec.allowedSampleRates) && !spec.allowedSampleRates.includes(rawRate)) {
      out.sampleRate = spec.allowedSampleRates.reduce((prev, curr) =>
        Math.abs(curr - rawRate) < Math.abs(prev - rawRate) ? curr : prev
      );
    } else {
      out.sampleRate = rawRate;
    }
  }

  const rawCh = Number(rawAudio.channels);
  if (Number.isFinite(rawCh) && rawCh > 0) {
    out.channels = Math.min(spec.maxChannels, Math.max(1, Math.round(rawCh)));
  }

  return out;
}

/**
 * Escape a filesystem path for use inside an FFmpeg `-vf subtitles='...'` filter string
 * (handles Windows drive colons `D:` and backslashes safely).
 */
function escapeFfmpegFilterPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

module.exports = {
  HARDWARE_CODEC_META,
  SOFTWARE_VIDEO_PROFILES,
  AUDIO_CODEC_PROFILES,
  CONTAINER_RAW_VIDEO_MAP,
  CONTAINER_RAW_AUDIO_MAP,
  getVideoProfile,
  sanitizeVideoSpec,
  sanitizeAudioSpec,
  escapeFfmpegFilterPath,
};
