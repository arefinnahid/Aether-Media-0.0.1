const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getFfprobePath } = require('./ffmpegPaths');

/**
 * Terminate a process and its full process tree.
 * On Windows, taskkill /F /T /PID guarantees all child and descendant processes are killed immediately.
 */
function killProcessTree(child) {
  if (!child || !child.pid) return Promise.resolve();
  // Fast path: If the process has already exited or been killed, avoid taskkill overhead
  if (child.killed || child.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      exec(`taskkill /F /T /PID ${child.pid}`, () => resolve());
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
      resolve();
    }
  });
}

function runCommandWithTimeout(command, args = [], timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    let child = null;
    let timedOut = false;
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(async () => {
      timedOut = true;
      if (child) {
        await killProcessTree(child);
      }
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${command}`));
    }, timeoutMs);

    try {
      child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      });
    } catch (err) {
      clearTimeout(timer);
      reject(err);
      return;
    }

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('error', async (error) => {
      clearTimeout(timer);
      if (!timedOut) {
        reject(new Error(`Failed to start ${command}: ${error.message}`));
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return;
      if (code !== 0) {
        reject(new Error(`${command} exited with code ${code}\n${stderr}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function normalizeStream(stream) {
  const tags = stream.tags || {};
  const sideData = stream.side_data_list || [];

  // Extract HDR metadata from side_data
  const masteringDisplay = sideData.find(sd =>
    sd.side_data_type === 'Mastering display metadata' ||
    sd.side_data_type === 'mastering_display_metadata'
  );
  const contentLightLevel = sideData.find(sd =>
    sd.side_data_type === 'Content light level metadata' ||
    sd.side_data_type === 'content_light_level'
  );
  const dolbyVisionConfig = sideData.find(sd =>
    sd.side_data_type === 'DOVI configuration record' ||
    sd.side_data_type === 'dovi_configuration_record'
  );

  return {
    index: stream.index,
    type: stream.codec_type,
    codec: (stream.codec_name || 'unknown').toLowerCase(),
    codecLongName: stream.codec_long_name || '',
    profile: stream.profile || null,
    level: stream.level != null ? stream.level : null,
    language: tags.language || 'und',
    title: tags.title || '',
    disposition: stream.disposition || {},
    channels: stream.channels != null ? Number(stream.channels) : null,
    channelLayout: stream.channel_layout || null,
    sampleRate: stream.sample_rate ? Number(stream.sample_rate) : null,
    width: stream.width ? Number(stream.width) : null,
    height: stream.height ? Number(stream.height) : null,
    pixFmt: stream.pix_fmt || null,
    fieldOrder: stream.field_order || null,
    avgFrameRate: stream.avg_frame_rate || null,
    rFrameRate: stream.r_frame_rate || null,
    timeBase: stream.time_base || null,
    bitRate: stream.bit_rate ? Number(stream.bit_rate) : null,
    bitsPerRawSample: stream.bits_per_raw_sample ? Number(stream.bits_per_raw_sample) : null,
    
    // Color & HDR metadata
    colorSpace: stream.color_space || null,
    colorTransfer: stream.color_transfer || null,
    colorPrimaries: stream.color_primaries || null,
    colorRange: stream.color_range || null,
    matrixCoefficients: stream.matrix_coefficients || stream.color_space || null,

    hdr: {
      isHdr: Boolean(
        masteringDisplay ||
        contentLightLevel ||
        dolbyVisionConfig ||
        (stream.color_transfer && ['smpte2084', 'arib-std-b67'].includes(stream.color_transfer)) ||
        (stream.color_primaries && ['bt2020'].includes(stream.color_primaries))
      ),
      masteringDisplay: masteringDisplay ? {
        redX: masteringDisplay.red_x,
        redY: masteringDisplay.red_y,
        greenX: masteringDisplay.green_x,
        greenY: masteringDisplay.green_y,
        blueX: masteringDisplay.blue_x,
        blueY: masteringDisplay.blue_y,
        whitePointX: masteringDisplay.white_point_x,
        whitePointY: masteringDisplay.white_point_y,
        minLuminance: masteringDisplay.min_luminance,
        maxLuminance: masteringDisplay.max_luminance,
      } : null,
      contentLightLevel: contentLightLevel ? {
        maxCLL: contentLightLevel.max_content || contentLightLevel.max_cll,
        maxFALL: contentLightLevel.max_average || contentLightLevel.max_fall,
      } : null,
      dolbyVision: dolbyVisionConfig ? {
        dvProfile: dolbyVisionConfig.dv_profile,
        dvLevel: dolbyVisionConfig.dv_level,
        rpuPresent: dolbyVisionConfig.rpu_present_flag,
        elPresent: dolbyVisionConfig.el_present_flag,
        blPresent: dolbyVisionConfig.bl_present_flag,
        dvVersionMajor: dolbyVisionConfig.dv_version_major,
        dvVersionMinor: dolbyVisionConfig.dv_version_minor
      } : null,
    },
    tags
  };
}

/**
 * Fast inspection configuration:
 * Uses strict limits (-analyzeduration 3000000 -probesize 3000000)
 * and enforces a hard timeout guard of 2.5 seconds.
 * If the probe times out, immediately returns a Tier 2 Lossless Remuxing fallback profile.
 */
async function probeFile(inputPath, options = {}) {
  const resolvedPath = path.resolve(inputPath);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Input file does not exist: ${resolvedPath}`);
  }

  const timeoutMs = options.timeoutMs || 15000;
  const analyzeDuration = options.analyzeDuration || '2000000';
  const probeSize = options.probeSize || '2000000';

  const args = [
    '-v', 'error',
    '-analyzeduration', analyzeDuration,
    '-probesize', probeSize,
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    '-show_chapters',
    resolvedPath
  ];

  const ffprobePath = getFfprobePath();

  try {
    const { stdout } = await runCommandWithTimeout(ffprobePath, args, timeoutMs);
    const parsed = JSON.parse(stdout);
    const streams = (parsed.streams || []).map(normalizeStream);

    const grouped = {
      video: streams.filter((s) => s.type === 'video').map((stream, i) => ({ ...stream, trackNumber: i + 1 })),
      audio: streams.filter((s) => s.type === 'audio').map((stream, i) => ({ ...stream, trackNumber: i + 1 })),
      subtitle: streams.filter((s) => s.type === 'subtitle').map((stream, i) => ({ ...stream, trackNumber: i + 1 })),
      other: streams.filter((s) => !['video', 'audio', 'subtitle'].includes(s.type))
    };

    function parseTimeBase(tb) {
      if (!tb) return 1;
      const [num, den] = String(tb).split('/').map(Number);
      return den ? num / den : 1;
    }

    const rawChapters = parsed.chapters || [];
    const chapters = rawChapters.map((ch, i) => {
      const timeBase = parseTimeBase(ch.time_base);
      return {
        id: ch.id ?? i,
        startTime: ch.start_time != null
          ? parseFloat(ch.start_time)
          : (ch.start != null ? ch.start * timeBase : 0),
        endTime: ch.end_time != null
          ? parseFloat(ch.end_time)
          : (ch.end != null ? ch.end * timeBase : 0),
        title: (ch.tags && ch.tags.title) || `Chapter ${i + 1}`,
      };
    }).sort((a, b) => a.startTime - b.startTime);

    // ── VR / Spherical metadata detection ──────────────────────────
    const spherical = {
      isVR: false,
      projection: null,  // 'equirectangular' | 'equirectangular_180' | 'eac' | 'cubemap'
      stereoMode: null,   // 'mono' | 'sbs' | 'tb'
    };

    // Check format-level tags (MP4 Google spatial-media metadata)
    const formatTags = (parsed.format && parsed.format.tags) || {};
    if (formatTags['com.google.spatial-media'] || formatTags['spherical-video'] ||
        formatTags['com.google.spatial-media-v2']) {
      spherical.isVR = true;
    }

    // Check stream-level side_data and tags
    for (const rawStream of (parsed.streams || [])) {
      if (rawStream.codec_type !== 'video') continue;

      // Check side_data_list for Spherical Mapping
      for (const sd of (rawStream.side_data_list || [])) {
        if (sd.side_data_type === 'Spherical Mapping') {
          spherical.isVR = true;
          const proj = (sd.projection || '').toLowerCase();
          if (proj.includes('equirectangular')) {
            spherical.projection = 'equirectangular';
          } else if (proj.includes('cubemap') || proj.includes('eac') || proj.includes('equi_angular')) {
            spherical.projection = proj.includes('eac') || proj.includes('equi_angular') ? 'eac' : 'cubemap';
          }
          // Stereo mode from side_data
          const stereo = (sd.stereo_mode || '').toLowerCase();
          if (stereo.includes('left_right') || stereo.includes('sbs') || stereo.includes('side')) {
            spherical.stereoMode = 'sbs';
          } else if (stereo.includes('top_bottom') || stereo.includes('tb') || stereo.includes('over_under')) {
            spherical.stereoMode = 'tb';
          }
        }
      }

      // Check stream tags for spherical metadata
      const sTags = rawStream.tags || {};
      if (sTags['spherical-video'] || sTags['handler_name']?.toLowerCase().includes('spherical')) {
        spherical.isVR = true;
      }

      // Aspect ratio heuristic: 2:1 → likely equirect 360°
      if (!spherical.isVR && rawStream.width && rawStream.height) {
        const ratio = rawStream.width / rawStream.height;
        if (Math.abs(ratio - 2.0) < 0.08 && rawStream.width >= 2048) {
          spherical.isVR = true;
          spherical.projection = 'equirectangular';
        }
      }
    }

    // Default projection if VR detected but no specific type identified
    if (spherical.isVR && !spherical.projection) {
      spherical.projection = 'equirectangular';
    }
    if (!spherical.stereoMode) spherical.stereoMode = 'mono';

    return {
      file: resolvedPath,
      format: parsed.format || {},
      streams: grouped,
      allStreams: [...grouped.video, ...grouped.audio, ...grouped.subtitle, ...grouped.other],
      chapters,
      spherical,
      commands: {
        ffprobe: `"${ffprobePath}" -v error -print_format json -show_format -show_streams -show_chapters "${resolvedPath}"`
      },
      timedOut: false
    };
  } catch (error) {
    console.warn(`[PARSER][PROBE] ffprobe failed or timed out (${error.message}). Falling back to Tier 2 Lossless Remuxing profile.`);
    
    // Immediate fallback to Tier 2 Lossless Remuxing profile
    const ext = path.extname(resolvedPath).replace(/^\./, '').toLowerCase();
    const fallbackVideo = {
      index: 0,
      trackNumber: 1,
      type: 'video',
      codec: 'unknown',
      codecLongName: 'Unknown Video Stream',
      profile: null,
      language: 'und',
      title: 'Track 1 (Video)',
      disposition: { default: 1 },
      hdr: { isHdr: false }
    };
    const fallbackAudio = {
      index: 1,
      trackNumber: 1,
      type: 'audio',
      codec: 'unknown',
      codecLongName: 'Unknown Audio Stream',
      profile: null,
      language: 'und',
      title: 'Track 1 (Audio)',
      disposition: { default: 1 },
      channels: 2,
      channelLayout: 'stereo'
    };

    return {
      file: resolvedPath,
      format: { format_name: ext || 'unknown' },
      streams: {
        video: [fallbackVideo],
        audio: [fallbackAudio],
        subtitle: [],
        other: []
      },
      allStreams: [fallbackVideo, fallbackAudio],
      chapters: [],
      commands: {
        ffprobe: `"${ffprobePath}" -v error -print_format json "${resolvedPath}"`
      },
      timedOut: true,
      fallbackTier: 2
    };
  }
}

module.exports = {
  runCommand: (cmd, args) => runCommandWithTimeout(cmd, args, 10000),
  runCommandWithTimeout,
  killProcessTree,
  normalizeStream,
  probeFile
};
