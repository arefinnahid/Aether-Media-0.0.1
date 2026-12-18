/**
 * stream-probe.cjs — StreamProbe Module
 *
 * Extracts media probing logic into a reusable module with:
 *   - Parallel ffprobe execution with race timeout
 *   - MSE codec compatibility checking
 *   - Clean API for probe-current-media IPC handler
 *
 * Usage:
 *   const { probeStream, checkMseCompatibility } = require('./stream-probe.cjs');
 *   const result = await probeStream(url, { headers, timeout, ffprobePath });
 */

'use strict';

const { spawn } = require('child_process');

// ── MSE Codec Compatibility Tables ──
// Based on Chromium's MSE implementation capabilities.
// These codecs can be played via MediaSource Extensions (Shaka Player).
const MSE_VIDEO_CODECS = new Set([
  'h264', 'avc1', 'avc3',           // H.264/AVC
  'hevc', 'hev1', 'hvc1',           // H.265/HEVC (CastLabs Electron w/ Widevine)
  'vp8',                              // VP8
  'vp9', 'vp09',                     // VP9
  'av1', 'av01',                     // AV1
]);

const MSE_AUDIO_CODECS = new Set([
  'aac', 'mp4a',                     // AAC
  'opus',                             // Opus
  'vorbis',                           // Vorbis
  'flac',                             // FLAC
  'mp3', 'mp3float',                 // MP3
]);

// Codecs that CANNOT be played via MSE and require remuxing
const REMUX_REQUIRED_VIDEO = new Set([
  'mpeg2video', 'mpeg1video',        // MPEG-1/2
  'mpeg4', 'msmpeg4v3', 'msmpeg4v2', // MPEG-4 Part 2
  'wmv1', 'wmv2', 'wmv3',           // Windows Media Video
  'rv10', 'rv20', 'rv30', 'rv40',   // RealVideo
  'theora',                           // Theora
  'dvvideo',                          // DV
  'mjpeg',                            // MJPEG
  'rawvideo',                         // Raw
  'prores',                           // ProRes
  'dnxhd',                            // DNxHD/DNxHR
]);

const REMUX_REQUIRED_AUDIO = new Set([
  'ac3', 'ac-3',
  'eac3', 'ec-3',
  'mp2', 'mp2float',
  'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_f64le', // PCM variants
  'pcm_s16be', 'pcm_s24be', 'pcm_s32be',
  'pcm_mulaw', 'pcm_alaw',
  'wma', 'wmav1', 'wmav2', 'wmapro', // Windows Media Audio
  'dts', 'dca',                       // DTS
  'truehd',                           // Dolby TrueHD
  'cook',                             // RealAudio Cook
  'ra_144', 'ra_288',                // RealAudio
  'adpcm_ima_wav', 'adpcm_ms',      // ADPCM
]);

/**
 * Check if a codec is MSE-compatible.
 * @param {string} codec - The codec name from ffprobe (e.g. 'h264', 'aac')
 * @param {'video'|'audio'} type - Stream type
 * @returns {'mse'|'remux'|'unknown'} - Compatibility verdict
 */
function codecVerdict(codec, type) {
  if (!codec) return 'unknown';
  const lower = codec.toLowerCase();

  if (type === 'video') {
    if (MSE_VIDEO_CODECS.has(lower)) return 'mse';
    if (REMUX_REQUIRED_VIDEO.has(lower)) return 'remux';
  } else {
    if (MSE_AUDIO_CODECS.has(lower)) return 'mse';
    if (REMUX_REQUIRED_AUDIO.has(lower)) return 'remux';
  }
  return 'unknown';
}

/**
 * Determine overall MSE compatibility for a stream.
 * @param {object} probeResult - Result from extractStreamInfo()
 * @returns {{ compatible: boolean, verdict: string, videoVerdict: string, audioVerdict: string, reason: string|null }}
 */
function checkMseCompatibility(probeResult) {
  if (!probeResult) {
    // Under low-bandwidth or high-latency network conditions, parallel ffprobe calls might exceed
    // the timeout threshold. Gracefully default to Tier 1 Shaka attempt rather than assuming a
    // Tier 2 remux failure, avoiding unnecessary CPU overhead for streams that are MSE-compatible.
    return {
      compatible: true,
      verdict: 'mse',
      videoVerdict: 'unknown',
      audioVerdict: 'unknown',
      reason: 'No probe data (timeout or high latency); gracefully defaulting to Tier 1 Shaka attempt'
    };
  }

  const vVerdict = codecVerdict(probeResult.videoCodec, 'video');
  const aVerdict = codecVerdict(probeResult.audioCodec, 'audio');

  // Container check — MSE supports fMP4, WebM, and MPEG-TS (via transmuxing in Shaka)
  const format = (probeResult.format || '').toLowerCase();
  const mseContainers = ['mp4', 'mov', 'webm', 'mpegts', 'hls', 'dash', 'fmp4', 'matroska'];
  const containerOk = !format || mseContainers.some(c => format.includes(c));

  // If either stream requires remuxing, the whole thing needs remuxing
  if (vVerdict === 'remux' || aVerdict === 'remux') {
    const reasons = [];
    if (vVerdict === 'remux') reasons.push(`video codec '${probeResult.videoCodec}' not MSE-compatible`);
    if (aVerdict === 'remux') reasons.push(`audio codec '${probeResult.audioCodec}' not MSE-compatible`);
    return {
      compatible: false,
      verdict: 'remux',
      videoVerdict: vVerdict,
      audioVerdict: aVerdict,
      reason: reasons.join('; ')
    };
  }

  // Container incompatible
  if (!containerOk) {
    return {
      compatible: false,
      verdict: 'remux',
      videoVerdict: vVerdict,
      audioVerdict: aVerdict,
      reason: `container '${format}' not MSE-compatible`
    };
  }

  // All clear
  if (vVerdict === 'mse' || aVerdict === 'mse') {
    return {
      compatible: true,
      verdict: 'mse',
      videoVerdict: vVerdict,
      audioVerdict: aVerdict,
      reason: null
    };
  }

  // Unknown codecs — assume compatible (Shaka will error if not)
  return {
    compatible: true,
    verdict: 'mse',
    videoVerdict: vVerdict,
    audioVerdict: aVerdict,
    reason: 'Codecs not recognized; gracefully defaulting to Tier 1 Shaka attempt'
  };
}

/**
 * Run ffprobe against a URL/path and return parsed JSON result.
 * @param {string} url - URL or file path to probe
 * @param {object} options
 * @param {string} options.ffprobePath - Absolute path to ffprobe binary
 * @param {object} [options.headers={}] - HTTP headers for remote URLs
 * @param {number} [options.timeout=12000] - Timeout in ms
 * @param {number} [options.analyzeDuration=10000000] - ffprobe analyze duration in microseconds
 * @param {number} [options.probeSize=10000000] - ffprobe probe size in bytes
 * @returns {Promise<object|null>} - Parsed ffprobe JSON output or null
 */
function runFfprobe(url, options = {}) {
  const {
    ffprobePath,
    headers = {},
    timeout = 6000,
    analyzeDuration = 10000000,
    probeSize = 10000000,
  } = options;

  if (!ffprobePath) throw new Error('ffprobePath is required');

  const ua = headers['user-agent'] || headers['User-Agent'] || headers['User-agent'] || '';
  const referer = headers['referer'] || headers['Referer'] || '';
  const cookie = headers['cookie'] || headers['Cookie'] || '';

  return new Promise((resolve) => {
    const isHttp = url.startsWith('http://') || url.startsWith('https://');

    const args = [
      '-v', 'error',
      '-hide_banner',
      '-tls_verify', '0',
      '-extension_picky', '0',
      '-allowed_segment_extensions', 'ALL',
      '-allowed_extensions', 'ALL',
      '-analyzeduration', String(analyzeDuration),
      '-probesize', String(probeSize),
      '-show_entries', 'format=format_name,duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,bit_rate:stream_tags=language,title',
      '-of', 'json',
    ];

    if (isHttp && ua) {
      let headerStr = `User-Agent: ${ua}\r\n`;
      if (referer) headerStr += `Referer: ${referer}\r\n`;
      if (cookie) headerStr += `Cookie: ${cookie}\r\n`;
      args.push('-headers', headerStr);
    }

    args.push(url);

    const proc = spawn(ffprobePath, args);
    let output = '';
    let stderrOut = '';
    proc.stdout.on('data', (data) => { output += data.toString(); });
    proc.stderr.on('data', (data) => { stderrOut += data.toString(); });

    const timeoutHandle = setTimeout(() => {
      console.error('[stream-probe] ffprobe TIMED OUT after', timeout, 'ms. stderr:', stderrOut);
      try { proc.kill('SIGKILL'); } catch { }
      resolve(null);
    }, timeout);

    proc.on('close', (code) => {
      clearTimeout(timeoutHandle);
      if (code !== 0) {
        console.error('[stream-probe] ffprobe exited with code', code, 'stderr:', stderrOut);
        return resolve(null);
      }
      try {
        const data = JSON.parse(output);
        const hasStreams = Array.isArray(data.streams) && data.streams.length > 0;
        const hasPrograms = Array.isArray(data.programs) && data.programs.length > 0
          && Array.isArray(data.programs[0].streams) && data.programs[0].streams.length > 0;
        if (data.format && (hasStreams || hasPrograms)) {
          return resolve(data);
        }
        console.error('[stream-probe] Missing format/streams in output', output.substring(0, 100));
      } catch (err) {
        console.error('[stream-probe] Parse error:', err, 'output:', output.substring(0, 100));
      }
      resolve(null);
    });

    proc.on('error', (err) => {
      console.error('[stream-probe] Spawn error:', err);
      clearTimeout(timeoutHandle);
      resolve(null);
    });
  });
}

/**
 * Probe a stream with parallel strategies and race timeout.
 *
 * Tries up to two probes in parallel:
 *   1. Direct URL probe (with auth headers)
 *   2. Local proxy URL probe (fallback for CDNs that reject direct ffprobe)
 *
 * Returns the first successful result.
 *
 * @param {string} url - The URL to probe (may be a proxy URL or direct)
 * @param {object} options
 * @param {string} options.ffprobePath - Path to ffprobe binary
 * @param {object} [options.headers={}] - HTTP headers
 * @param {string|null} [options.proxyUrl=null] - Local proxy URL for fallback
 * @param {number} [options.timeout=12000] - Per-probe timeout in ms
 * @param {number} [options.raceTimeout=15000] - Overall race timeout in ms
 * @returns {Promise<object|null>} - ffprobe result or null
 */
async function probeStreamParallel(url, options = {}) {
  const {
    ffprobePath,
    headers = {},
    proxyUrl = null,
    timeout = 6000,
    raceTimeout = 6000,
  } = options;

  const probes = [];

  // Primary probe: direct URL with headers
  probes.push(
    runFfprobe(url, { ffprobePath, headers, timeout })
      .then(result => {
        if (result && (result.streams?.length > 0 || result.programs?.length > 0)) {
          return result;
        }
        return null;
      })
  );

  // Secondary probe: via local proxy (if different from primary)
  if (proxyUrl && proxyUrl !== url) {
    probes.push(
      runFfprobe(proxyUrl, { ffprobePath, headers: {}, timeout })
        .then(result => {
          if (result && (result.streams?.length > 0 || result.programs?.length > 0)) {
            return result;
          }
          return null;
        })
    );
  }

  // Race: return first non-null result, or null if all fail
  const racePromise = new Promise((resolve) => {
    let resolved = false;
    let completedCount = 0;

    for (const probe of probes) {
      probe.then(result => {
        completedCount++;
        if (result && !resolved) {
          resolved = true;
          resolve(result);
        } else if (completedCount >= probes.length && !resolved) {
          resolved = true;
          resolve(null);
        }
      }).catch(() => {
        completedCount++;
        if (completedCount >= probes.length && !resolved) {
          resolved = true;
          resolve(null);
        }
      });
    }
  });

  // Overall timeout guard
  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => resolve(null), raceTimeout);
  });

  return Promise.race([racePromise, timeoutPromise]);
}

/**
 * Extract stream information from a raw ffprobe result.
 * @param {object} rawResult - Raw ffprobe JSON output
 * @returns {object|null} Normalized probe data
 */
function extractStreamInfo(rawResult) {
  if (!rawResult) return null;

  let allStreams = [];
  if (rawResult.streams && Array.isArray(rawResult.streams)) {
    allStreams = allStreams.concat(rawResult.streams);
  }
  if (rawResult.programs && Array.isArray(rawResult.programs)) {
    for (const prog of rawResult.programs) {
      if (prog.streams && Array.isArray(prog.streams)) {
        allStreams = allStreams.concat(prog.streams);
      }
    }
  }

  const videoStream = allStreams.find(s => s.codec_type === 'video');
  const audioStream = allStreams.find(s => s.codec_type === 'audio');
  const fileSize = rawResult.format?.size ? parseInt(rawResult.format.size, 10) : null;

  // Parse FPS
  let fps = null;
  if (videoStream?.r_frame_rate) {
    const parts = videoStream.r_frame_rate.split('/');
    if (parts.length === 2 && parseInt(parts[1], 10) > 0) {
      fps = Math.round((parseInt(parts[0], 10) / parseInt(parts[1], 10)) * 100) / 100;
    } else if (parts.length === 1) {
      fps = parseFloat(parts[0]) || null;
    }
  }

  // Parse bitrate
  let bitrate = null;
  const videoBitrate = videoStream?.bit_rate ? parseInt(videoStream.bit_rate, 10) : 0;
  const audioBitrate = audioStream?.bit_rate ? parseInt(audioStream.bit_rate, 10) : 0;
  if (videoBitrate > 0 && audioBitrate > 0) {
    bitrate = videoBitrate + audioBitrate;
  } else if (videoBitrate > 0) {
    bitrate = videoBitrate;
  } else if (rawResult.format?.bit_rate) {
    bitrate = parseInt(rawResult.format.bit_rate, 10);
  } else if (audioBitrate > 0) {
    bitrate = audioBitrate;
  }

  const videoCodec = videoStream?.codec_name || null;
  const audioCodec = audioStream?.codec_name || null;
  const width = videoStream?.width || null;
  const height = videoStream?.height || null;
  const duration = rawResult.format?.duration ? parseFloat(rawResult.format.duration) : null;

  return {
    format: rawResult.format?.format_name || null,
    videoCodec,
    audioCodec,
    width,
    height,
    resolution: height ? `${height}p` : null,
    fps,
    bitrate,
    fileSize,
    duration,
    streams: allStreams,
    rawFormat: rawResult.format || null,
  };
}

/**
 * High-level probe: runs parallel ffprobe, extracts info, checks MSE compatibility.
 * @param {string} url - URL to probe
 * @param {object} options - Same as probeStreamParallel options
 * @returns {Promise<{ info: object|null, mse: object, raw: object|null }>}
 */
async function probeStream(url, options = {}) {
  const rawResult = await probeStreamParallel(url, options);
  const info = extractStreamInfo(rawResult);
  const mse = checkMseCompatibility(info);

  return {
    info,
    mse,
    raw: rawResult,
  };
}

module.exports = {
  probeStream,
  probeStreamParallel,
  runFfprobe,
  extractStreamInfo,
  checkMseCompatibility,
  codecVerdict,
  MSE_VIDEO_CODECS,
  MSE_AUDIO_CODECS,
  REMUX_REQUIRED_VIDEO,
  REMUX_REQUIRED_AUDIO,
};
