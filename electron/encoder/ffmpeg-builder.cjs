'use strict';

const fs = require('fs');
const {
  CONTAINER_RAW_VIDEO_MAP,
  CONTAINER_RAW_AUDIO_MAP,
  sanitizeVideoSpec,
  sanitizeAudioSpec,
  escapeFfmpegFilterPath,
} = require('./codec-profiles.cjs');

const SUBTITLE_CAPABLE_CONTAINERS = new Set(['mkv', 'mp4', 'mov', 'webm']);

/**
 * Compute effective output duration in seconds (accounting for trim window)
 * so progress percentage and ETA remain accurate when trimming.
 */
function getEffectiveDurationSeconds(job) {
  const full = Number(job?.duration) || 0;
  const start = Number(job?.trim?.start) || 0;
  const end = Number(job?.trim?.end) || 0;
  if (end > 0 && end > start) {
    return full > 0 ? Math.min(end, full) - start : (end - start);
  }
  if (start > 0 && full > start) {
    return full - start;
  }
  return full;
}

/**
 * Parse a single line of ffmpeg stderr output into structured progress metrics.
 * Supports kB, KiB, MiB, and GiB reported across FFmpeg 4–8, and handles N/A fields cleanly.
 */
function parseProgressLine(line, durationSeconds) {
  if (!line || typeof line !== 'string') return null;

  const timeMatch = line.match(/time=\s*(-?\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!timeMatch) return null;

  const hours = parseInt(timeMatch[1], 10);
  const minutes = parseInt(timeMatch[2], 10);
  const seconds = parseFloat(timeMatch[3]);
  const currentTime = Math.max(0, hours * 3600 + minutes * 60 + seconds);

  const frameMatch = line.match(/frame=\s*(\d+)/);
  const fpsMatch = line.match(/fps=\s*([\d.]+)/);
  const sizeMatch = line.match(/size=\s*([\d.]+)\s*(Gi?B|Mi?B|Ki?B|kB|B)/i);
  const bitrateMatch = line.match(/bitrate=\s*([\d.]+)\s*kbits\/s/i);
  const speedMatch = line.match(/speed=\s*([\d.]+)x/i);

  let totalSize = 0;
  if (sizeMatch) {
    const val = parseFloat(sizeMatch[1]);
    const unit = sizeMatch[2].toLowerCase();
    const mult =
      unit === 'gib' ? 1024 ** 3 :
      unit === 'gb'  ? 1000 ** 3 :
      unit === 'mib' ? 1024 ** 2 :
      unit === 'mb'  ? 1000 ** 2 :
      unit === 'kib' || unit === 'kb' ? 1024 : 1;
    totalSize = Math.round(val * mult);
  }

  const percent = durationSeconds > 0
    ? Math.min(100, Math.max(0, (currentTime / durationSeconds) * 100))
    : 0;

  const speed = speedMatch ? parseFloat(speedMatch[1]) : 0;
  const remaining = (speed > 0 && durationSeconds > 0)
    ? Math.max(0, (durationSeconds - currentTime) / speed)
    : 0;

  return {
    percent: Math.round(percent * 100) / 100,
    frame: frameMatch ? parseInt(frameMatch[1], 10) : 0,
    fps: fpsMatch ? parseFloat(fpsMatch[1]) : 0,
    totalSize,
    currentTime,
    eta: Math.round(remaining),
    speed,
    bitrate: bitrateMatch ? parseFloat(bitrateMatch[1]) : 0,
  };
}

/**
 * Resolve compatible subtitle codec when softcoding subtitles into target container.
 */
function resolveSubtitleCopyCodec(container) {
  if (container === 'mp4' || container === 'mov') return 'mov_text';
  if (container === 'webm') return 'webvtt';
  return 'copy';
}

/**
 * Validate a conversion job against source ffprobe metadata before spawning FFmpeg.
 * Returns a readable error string if invalid, or null if valid.
 */
function validateJobAgainstProbe(job, probeResult) {
  if (!job || !job.inputPath || !job.outputPath) {
    return 'Missing input or output path';
  }
  const container = String(job.container || '').toLowerCase();
  const videoCodec = job.video?.codec || 'none';
  const audioCodec = job.audio?.codec || 'none';
  const subMode = job.subtitle?.mode || 'discard';
  const externalSubPath = job.subtitle?.externalPath ? String(job.subtitle.externalPath).trim() : '';

  if (videoCodec === 'none' && audioCodec === 'none') {
    return 'Cannot convert with both Video and Audio disabled — enable at least one stream.';
  }

  if (externalSubPath && !fs.existsSync(externalSubPath)) {
    return `External subtitle file not found: ${externalSubPath}`;
  }

  if (subMode === 'burn' && (videoCodec === 'copy' || videoCodec === 'none')) {
    return videoCodec === 'none'
      ? 'Subtitle burn-in (hardsub) requires a video stream — enable a video codec or switch Subtitle Handling to Discard.'
      : 'Subtitle burn-in (hardsub) requires re-encoding video — switch Video Codec off "Copy".';
  }

  if (subMode === 'copy' && (videoCodec === 'none' || videoCodec === 'gif' || !SUBTITLE_CAPABLE_CONTAINERS.has(container))) {
    if (videoCodec === 'none' || videoCodec === 'gif') {
      return 'Softcoded subtitles require a video stream (not audio-only or GIF).';
    }
    return `.${container.toUpperCase()} does not support softcoded subtitle tracks — use .MKV, .MP4, .MOV, or .WEBM (or Burn In).`;
  }

  if (subMode === 'burn' && !externalSubPath && probeResult) {
    const subs = (probeResult.streams || []).filter((s) => s.codec_type === 'subtitle');
    if (subs.length === 0) {
      return 'Source file has no embedded subtitle stream to burn in (select an external subtitle file).';
    }
  }

  if (probeResult && Array.isArray(probeResult.streams)) {
    const vidStream = probeResult.streams.find((s) => s.codec_type === 'video');
    const audStream = probeResult.streams.find((s) => s.codec_type === 'audio');

    if (videoCodec === 'gif' && !vidStream) {
      return 'Cannot create GIF: source file has no video stream.';
    }
    if (videoCodec === 'copy' && vidStream) {
      const allowedVid = CONTAINER_RAW_VIDEO_MAP[container];
      const srcVCodec = String(vidStream.codec_name || '').toLowerCase();
      if (allowedVid && !allowedVid.has(srcVCodec)) {
        return `Cannot copy "${srcVCodec.toUpperCase()}" video into .${container.toUpperCase()} without re-encoding.`;
      }
    }
    if (audioCodec === 'copy' && audStream) {
      const allowedAud = CONTAINER_RAW_AUDIO_MAP[container];
      const srcACodec = String(audStream.codec_name || '').toLowerCase();
      if (allowedAud && !allowedAud.has(srcACodec)) {
        return `Cannot copy "${srcACodec.toUpperCase()}" audio into .${container.toUpperCase()} without re-encoding.`;
      }
    }
  }

  if (job.trim) {
    const start = Number(job.trim.start) || 0;
    const end = Number(job.trim.end) || 0;
    if (start < 0 || end < 0) return 'Trim times cannot be negative.';
    if (end > 0 && end <= start) return 'Trim end time must be greater than start time.';
  }

  return null;
}

/**
 * Build an FFmpeg CLI argument array from a conversion job configuration.
 */
function buildFfmpegArgs(job) {
  const args = ['-y', '-hide_banner', '-loglevel', 'info', '-stats'];
  const container = String(job.container || '').toLowerCase();

  const trimStart = Number(job.trim?.start) || 0;
  const trimEnd = Number(job.trim?.end) || 0;

  const video = sanitizeVideoSpec(job.video);
  const audio = sanitizeAudioSpec(job.audio);

  const subMode = job.subtitle?.mode || 'discard';
  const subTrack = Math.max(0, Number(job.subtitle?.track) || 0);
  const externalSubPath = job.subtitle?.externalPath ? String(job.subtitle.externalPath).trim() : '';
  const hasExternalSub = Boolean(externalSubPath);
  const attachSoftSub = subMode === 'copy' && container !== 'gif' && Boolean(video);

  // When burning subtitles while trimming, seek after `-i` so the subtitles filter
  // evaluates timestamps aligned with the original timeline before trimming frames.
  const deferSeekForBurn = subMode === 'burn' && Boolean(video) && video.codec !== 'copy' && trimStart > 0;

  // Input 0: main media file (with pre-input seek when trimming unless burning subs)
  if (trimStart > 0 && !deferSeekForBurn) {
    args.push('-ss', String(trimStart));
  }
  args.push('-i', job.inputPath);

  if (deferSeekForBurn) {
    args.push('-ss', String(trimStart));
  }

  // Input 1: optional external subtitle file for softcode muxing (kept in sync on trim)
  if (attachSoftSub && hasExternalSub) {
    if (trimStart > 0) {
      args.push('-ss', String(trimStart));
    }
    args.push('-i', externalSubPath);
  }

  // Output duration limit for trim window
  if (trimEnd > 0) {
    if (trimStart > 0 && trimEnd > trimStart) {
      args.push('-t', String(trimEnd - trimStart));
    } else if (trimStart <= 0) {
      args.push('-to', String(trimEnd));
    }
  }

  // Stream mapping (avoids accidental mapping of attached pics / incompatible streams)
  if (video) {
    args.push('-map', '0:v:0?');
  } else {
    args.push('-vn');
  }
  if (audio) {
    args.push('-map', '0:a:0?');
  } else {
    args.push('-an');
  }

  if (attachSoftSub) {
    args.push('-map', hasExternalSub ? '1:s:0' : `0:s:${subTrack}?`);
  }

  // Video options & filters
  if (video) {
    if (video.codec === 'copy') {
      args.push('-c:v', 'copy');
    } else {
      const filters = [];

      // Scaling (supports WxH, width-only, height-only, and even-dimension enforcement)
      if (video.width && video.height) {
        if (video.requiresEvenDimensions) {
          const evenW = Math.max(2, Math.floor(video.width / 2) * 2);
          const evenH = Math.max(2, Math.floor(video.height / 2) * 2);
          filters.push(`scale=${evenW}:${evenH}`);
        } else {
          filters.push(`scale=${video.width}:${video.height}`);
        }
      } else if (video.height) {
        const evenH = video.requiresEvenDimensions ? Math.max(2, Math.floor(video.height / 2) * 2) : video.height;
        filters.push(`scale=-2:${evenH}`);
      } else if (video.width) {
        const evenW = video.requiresEvenDimensions ? Math.max(2, Math.floor(video.width / 2) * 2) : video.width;
        filters.push(`scale=${evenW}:-2`);
      } else if (video.requiresEvenDimensions) {
        filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
      }

      // Subtitle burn-in (hardsub) — external file or embedded track
      if (subMode === 'burn') {
        const subSource = hasExternalSub ? externalSubPath : job.inputPath;
        const escapedSub = escapeFfmpegFilterPath(subSource);
        filters.push(hasExternalSub ? `subtitles='${escapedSub}'` : `subtitles='${escapedSub}':si=${subTrack}`);
      }

      if (video.codec === 'gif') {
        const fpsPart = video.fps ? `fps=${video.fps},` : 'fps=15,';
        const scalePart = filters.length > 0 ? `${filters.join(',')},` : '';
        args.push(
          '-vf',
          `${fpsPart}${scalePart}split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer`
        );
      } else {
        args.push('-c:v', video.codec);

        if (video.isHardware) {
          if (video.preset) args.push('-preset', video.preset);
          if (video.bitrate) {
            args.push('-b:v', video.bitrate);
          } else if (video.hwQuality != null) {
            if (video.hwVendor === 'nvenc') {
              args.push('-rc', 'vbr', '-cq', String(video.hwQuality), '-b:v', '0');
            } else if (video.hwVendor === 'qsv') {
              args.push('-global_quality', String(video.hwQuality));
            } else if (video.hwVendor === 'amf') {
              args.push('-rc', 'cqp', '-qp_i', String(video.hwQuality), '-qp_p', String(video.hwQuality));
            }
          }
        } else {
          if (video.crf != null) args.push('-crf', String(video.crf));
          if (video.preset) args.push('-preset', video.preset);
          if (video.bitrate) args.push('-b:v', video.bitrate);
          if (video.qscale != null) args.push('-qscale:v', String(video.qscale));
          if (video.profile) args.push('-profile:v', video.profile);
          if (Array.isArray(video.codecExtraArgs) && video.codecExtraArgs.length > 0) {
            args.push(...video.codecExtraArgs);
          }
        }

        if (video.pixFmt) args.push('-pix_fmt', video.pixFmt);
        if (video.fps) args.push('-r', String(video.fps));
        if (filters.length > 0) args.push('-vf', filters.join(','));
      }
    }
  }

  // Audio options
  if (audio) {
    if (audio.codec === 'copy') {
      args.push('-c:a', 'copy');
    } else {
      args.push('-c:a', audio.codec);
      if (audio.bitrate) args.push('-b:a', audio.bitrate);
      if (audio.sampleRate) args.push('-ar', String(audio.sampleRate));
      if (audio.channels) args.push('-ac', String(audio.channels));
    }
  }

  // Subtitle softcode muxing & track metadata
  if (attachSoftSub) {
    args.push('-c:s', resolveSubtitleCopyCodec(container));
    const subLang = job.subtitle?.language ? String(job.subtitle.language).trim() : '';
    const subTitle = job.subtitle?.title ? String(job.subtitle.title).trim() : '';
    if (subLang) args.push('-metadata:s:s:0', `language=${subLang}`);
    if (subTitle) args.push('-metadata:s:s:0', `title=${subTitle}`);
  } else {
    args.push('-sn');
  }

  // MP4 / MOV / M4A web optimization
  if (container === 'mp4' || container === 'mov' || container === 'm4a') {
    args.push('-movflags', '+faststart');
  }

  if (Array.isArray(job.extraArgs) && job.extraArgs.length > 0) {
    args.push(...job.extraArgs);
  }

  args.push(job.outputPath);
  return args;
}

module.exports = {
  getEffectiveDurationSeconds,
  parseProgressLine,
  resolveSubtitleCopyCodec,
  validateJobAgainstProbe,
  buildFfmpegArgs,
};
