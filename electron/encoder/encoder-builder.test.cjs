'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  sanitizeVideoSpec,
  sanitizeAudioSpec,
  escapeFfmpegFilterPath,
} = require('./codec-profiles.cjs');

const {
  getEffectiveDurationSeconds,
  parseProgressLine,
  resolveSubtitleCopyCodec,
  validateJobAgainstProbe,
  buildFfmpegArgs,
} = require('./ffmpeg-builder.cjs');

describe('codec-profiles sanitization', () => {
  it('reconciles H.264 & HEVC profiles against high-bit-depth and chroma subsampling', () => {
    const h264Ten = sanitizeVideoSpec({
      codec: 'libx264',
      profile: 'high',
      pixFmt: 'yuv420p10le',
      crf: 18,
      preset: 'slow',
    });
    assert.equal(h264Ten.profile, 'high10');
    assert.equal(h264Ten.pixFmt, 'yuv420p10le');

    const h264422 = sanitizeVideoSpec({
      codec: 'libx264',
      profile: 'main',
      pixFmt: 'yuv422p',
    });
    assert.equal(h264422.profile, 'high422');

    const h264444 = sanitizeVideoSpec({
      codec: 'libx264',
      profile: 'high',
      pixFmt: 'yuv444p',
    });
    assert.equal(h264444.profile, 'high444');

    const hevcTen = sanitizeVideoSpec({
      codec: 'libx265',
      profile: 'main',
      pixFmt: 'yuv420p10le',
    });
    assert.equal(hevcTen.profile, 'main10');
  });

  it('clamps hardware encoder CQ >= 1 for NVENC/QSV and maps presets for NVENC', () => {
    const nv = sanitizeVideoSpec({
      codec: 'h264_nvenc',
      crf: 0,
      preset: 'medium',
      pixFmt: 'yuv420p',
    });
    assert.equal(nv.hwQuality, 1);
    assert.equal(nv.preset, 'p5');

    const qsv = sanitizeVideoSpec({
      codec: 'hevc_qsv',
      crf: 0,
      preset: 'slow',
    });
    assert.equal(qsv.hwQuality, 1);
    assert.equal(qsv.preset, undefined);
    assert.equal(qsv.pixFmt, 'nv12');

    const amf = sanitizeVideoSpec({
      codec: 'av1_amf',
      crf: 0,
    });
    assert.equal(amf.hwQuality, 0);
  });

  it('handles ProRes 4444 alpha default, DNxHR HQX 10-bit lock, and Xvid qscale clamp', () => {
    const prores4444 = sanitizeVideoSpec({ codec: 'prores_ks', profile: '4' });
    assert.equal(prores4444.pixFmt, 'yuva444p10le');

    const dnx = sanitizeVideoSpec({ codec: 'dnxhd', profile: 'dnxhr_hqx', pixFmt: 'yuv420p' });
    assert.equal(dnx.pixFmt, 'yuv422p10le');

    const xvid = sanitizeVideoSpec({ codec: 'libxvid', qscale: 99, crf: 20, preset: 'slow' });
    assert.equal(xvid.qscale, 31);
    assert.equal(xvid.crf, undefined);
    assert.equal(xvid.preset, undefined);
  });

  it('clamps audio bitrate/channels/sample rate cleanly', () => {
    const mp3 = sanitizeAudioSpec({ codec: 'libmp3lame', bitrate: '320k', sampleRate: 96000, channels: 6 });
    assert.equal(mp3.sampleRate, 48000);
    assert.equal(mp3.channels, 2);
    assert.equal(mp3.bitrate, '320k');

    const flac = sanitizeAudioSpec({ codec: 'flac', bitrate: '320k', sampleRate: 96000, channels: 8 });
    assert.equal(flac.bitrate, undefined);
    assert.equal(flac.channels, 8);
    assert.equal(flac.sampleRate, 96000);

    const ac3 = sanitizeAudioSpec({ codec: 'ac3', sampleRate: 22050, channels: 6 });
    assert.equal(ac3.sampleRate, 32000);
    assert.equal(ac3.channels, 6);
  });

  it('escapes Windows drive colons and quotes in FFmpeg subtitle filter paths', () => {
    assert.equal(escapeFfmpegFilterPath("D:\\Subs\\it's.srt"), "D\\:/Subs/it\\'s.srt");
  });
});

describe('ffmpeg-builder argument construction & validation', () => {
  it('places -ss before -i normally and defers -ss after -i when burning subtitles during a trim', () => {
    const baseJob = {
      inputPath: '/tmp/video.mkv',
      outputPath: '/tmp/out.mp4',
      container: 'mp4',
      duration: 120,
      video: { codec: 'libx264', crf: 20, preset: 'medium', pixFmt: 'yuv420p' },
      audio: { codec: 'aac', bitrate: '192k', sampleRate: 48000, channels: 2 },
      trim: { start: 15, end: 45 },
      subtitle: { mode: 'discard' },
    };

    const normalArgs = buildFfmpegArgs(baseJob);
    assert.ok(normalArgs.indexOf('-ss') < normalArgs.indexOf('-i'));
    assert.ok(normalArgs.includes('-t'));
    assert.equal(normalArgs[normalArgs.indexOf('-t') + 1], '30');

    const burnArgs = buildFfmpegArgs({
      ...baseJob,
      subtitle: { mode: 'burn', track: 1 },
    });
    assert.ok(burnArgs.indexOf('-i') < burnArgs.indexOf('-ss'));
    assert.ok(burnArgs.some((a) => a.includes("subtitles='/tmp/video.mkv':si=1")));
  });

  it('builds args across VP9, AV1, GIF, audio-only, and softcode subtitle codecs', () => {
    const vp9Args = buildFfmpegArgs({
      inputPath: '/tmp/in.mp4',
      outputPath: '/tmp/out.webm',
      container: 'webm',
      video: { codec: 'libvpx-vp9', crf: 31, pixFmt: 'yuv420p' },
      audio: { codec: 'libopus', bitrate: '128k', sampleRate: 48000, channels: 2 },
      subtitle: { mode: 'copy', track: 0, language: 'eng' },
    });
    assert.ok(vp9Args.includes('-row-mt'));
    assert.equal(vp9Args[vp9Args.indexOf('-c:s') + 1], 'webvtt');

    const av1Args = buildFfmpegArgs({
      inputPath: '/tmp/in.mp4',
      outputPath: '/tmp/out.mkv',
      container: 'mkv',
      video: { codec: 'libaom-av1', crf: 30 },
      audio: { codec: 'copy' },
      subtitle: { mode: 'discard' },
    });
    assert.ok(av1Args.includes('-tiles'));
    assert.ok(av1Args.includes('2x2'));
    assert.ok(av1Args.includes('-sn'));

    const gifArgs = buildFfmpegArgs({
      inputPath: '/tmp/in.mp4',
      outputPath: '/tmp/out.gif',
      container: 'gif',
      video: { codec: 'gif', fps: 12, height: 360 },
      audio: null,
      subtitle: { mode: 'discard' },
    });
    assert.ok(gifArgs.includes('-an'));
    assert.ok(gifArgs.some((a) => a.includes('fps=12,scale=-2:360,split[s0][s1]')));

    assert.equal(resolveSubtitleCopyCodec('mp4'), 'mov_text');
    assert.equal(resolveSubtitleCopyCodec('mov'), 'mov_text');
    assert.equal(resolveSubtitleCopyCodec('webm'), 'webvtt');
    assert.equal(resolveSubtitleCopyCodec('mkv'), 'copy');
  });

  it('rejects invalid job and probe combinations pre-flight', () => {
    const tmpSub = path.join(os.tmpdir(), `aether-test-sub-${Date.now()}.srt`);
    fs.writeFileSync(tmpSub, '1\n00:00:00,000 --> 00:00:01,000\nHello\n');
    try {
      const probeNoSub = {
        streams: [
          { codec_type: 'video', codec_name: 'h264' },
          { codec_type: 'audio', codec_name: 'aac' },
        ],
      };

      assert.ok(
        validateJobAgainstProbe(
          { inputPath: '/a.mp4', outputPath: '/b.mp4', container: 'mp4', video: null, audio: null },
          probeNoSub
        )
      );
      assert.ok(
        validateJobAgainstProbe(
          {
            inputPath: '/a.mp4',
            outputPath: '/b.mp4',
            container: 'mp4',
            video: { codec: 'copy' },
            audio: { codec: 'aac' },
            subtitle: { mode: 'burn', externalPath: tmpSub },
          },
          probeNoSub
        )
      );
      assert.ok(
        validateJobAgainstProbe(
          {
            inputPath: '/a.mp4',
            outputPath: '/b.ts',
            container: 'ts',
            video: { codec: 'libx264' },
            audio: { codec: 'aac' },
            subtitle: { mode: 'copy', externalPath: tmpSub },
          },
          probeNoSub
        )
      );
      assert.ok(
        validateJobAgainstProbe(
          {
            inputPath: '/a.mp4',
            outputPath: '/b.webm',
            container: 'webm',
            video: { codec: 'copy' },
            audio: { codec: 'libopus' },
          },
          probeNoSub
        )
      );
      assert.equal(
        validateJobAgainstProbe(
          {
            inputPath: '/a.mp4',
            outputPath: '/b.mp4',
            container: 'mp4',
            video: { codec: 'libx264' },
            audio: { codec: 'aac' },
            subtitle: { mode: 'burn', externalPath: tmpSub },
          },
          probeNoSub
        ),
        null
      );
    } finally {
      fs.unlinkSync(tmpSub);
    }
  });

  it('computes trimmed durations and parses FFmpeg progress lines across size units', () => {
    assert.equal(getEffectiveDurationSeconds({ duration: 100, trim: { start: 10, end: 50 } }), 40);
    assert.equal(getEffectiveDurationSeconds({ duration: 100, trim: { start: 25, end: 0 } }), 75);

    const pKiB = parseProgressLine('frame= 120 fps=30.0 q=28.0 size= 2048KiB time=00:00:10.00 bitrate=1677.7kbits/s speed=2.0x', 40);
    assert.equal(pKiB.percent, 25);
    assert.equal(pKiB.totalSize, 2048 * 1024);
    assert.equal(pKiB.eta, 15);

    const pMiB = parseProgressLine('frame= 240 fps=60 size= 1.5MiB time=00:00:20.00 speed=1.0x', 40);
    assert.equal(pMiB.percent, 50);
    assert.equal(pMiB.totalSize, Math.round(1.5 * 1024 * 1024));
  });
});
