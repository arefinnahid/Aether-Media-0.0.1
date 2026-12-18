import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESETS,
  AUDIO_ONLY_CONTAINER_SET,
  SUBTITLE_CAPABLE_CONTAINERS,
  isHardwareCodec,
  supportsVideoPreset,
  supportsVideoQualityMode,
  getAllowedPixFmtsForCodec,
  getDefaultPixFmtForCodec,
  getPixFmtOptionsForCodec,
  reconcileVideoProfileWithPixFmt,
  clampSampleRateForCodec,
  clampChannelsForCodec,
  isPairCompatibleWithContainer,
  pickMostSuitableContainer,
  sanitizeOutputFilename,
  buildOutputPath,
  clampHwQuality,
  canSoftcodeSubtitles,
  canBurnSubtitles,
  validateEncoderState,
  buildConversionJob,
  type EncoderFormState,
} from './encoder-options';

function makeBaseState(overrides: Partial<EncoderFormState> = {}): EncoderFormState {
  return {
    sourceFile: 'D:\\Videos\\sample.mkv',
    duration: 120,
    outputDir: 'D:\\Exports',
    outputFilename: 'sample_converted',
    outputContainer: 'mp4',
    videoCodec: 'libx264',
    videoPreset: 'medium',
    videoCrf: 23,
    videoBitrate: 8,
    videoQualityMode: 'crf',
    videoPixFmt: 'yuv420p',
    videoHeight: null,
    videoWidth: null,
    videoFps: null,
    videoProfile: '',
    videoQscale: null,
    audioCodec: 'aac',
    audioBitrate: '192k',
    audioSampleRate: 48000,
    audioChannels: 2,
    subtitleMode: 'discard',
    subtitleTrack: 0,
    externalSubPath: null,
    subtitleLanguage: 'und',
    subtitleTitle: '',
    trimStart: null,
    trimEnd: null,
    hasEmbeddedSubtitles: true,
    ...overrides,
  };
}

describe('encoder-options presets & compatibility', () => {
  it('validates every preset against container compatibility and produces a valid conversion job', () => {
    for (const preset of PRESETS) {
      const vCodec = preset.video ? preset.video.codec : 'none';
      const aCodec = preset.audio ? preset.audio.codec : 'none';
      assert.equal(
        isPairCompatibleWithContainer(preset.container, vCodec, aCodec),
        true,
        `Preset "${preset.id}" should be container-compatible (${preset.container}: ${vCodec} + ${aCodec})`
      );

      if (preset.subtitle === 'copy') {
        assert.equal(SUBTITLE_CAPABLE_CONTAINERS.has(preset.container), true, `Preset "${preset.id}" softcode container`);
        assert.notEqual(vCodec, 'none');
        assert.notEqual(vCodec, 'gif');
      }

      const job = buildConversionJob(
        makeBaseState({
          outputContainer: preset.container,
          videoCodec: vCodec,
          videoPreset: preset.video?.preset || '',
          videoCrf: preset.video?.crf ?? 23,
          videoQualityMode: preset.video?.bitrate ? 'bitrate' : 'crf',
          videoPixFmt: preset.video?.pixFmt || getDefaultPixFmtForCodec(vCodec, preset.video?.profile),
          videoHeight: preset.video?.height ?? null,
          videoWidth: preset.video?.width ?? null,
          videoFps: preset.video?.fps ?? null,
          videoProfile: preset.video?.profile || '',
          videoQscale: preset.video?.qscale ?? null,
          audioCodec: aCodec,
          audioBitrate: preset.audio?.bitrate || '192k',
          audioSampleRate: preset.audio?.sampleRate ?? 48000,
          audioChannels: preset.audio?.channels ?? 2,
          subtitleMode: preset.subtitle,
        }),
        `job-${preset.id}`
      );
      assert.ok(job);
      assert.equal(job.container, preset.container);
    }
  });

  it('filters pixel formats properly per codec and profile', () => {
    assert.deepEqual(getAllowedPixFmtsForCodec('copy'), []);
    assert.deepEqual(getAllowedPixFmtsForCodec('gif'), []);
    assert.deepEqual(getAllowedPixFmtsForCodec('libxvid'), ['yuv420p']);
    assert.deepEqual(getAllowedPixFmtsForCodec('dnxhd', 'dnxhr_hqx'), ['yuv422p10le']);
    assert.equal(getDefaultPixFmtForCodec('prores_ks', '4'), 'yuva444p10le');
    assert.equal(getDefaultPixFmtForCodec('h264_qsv'), 'nv12');

    const proresOpts = getPixFmtOptionsForCodec('prores_ks', '4');
    assert.deepEqual(
      proresOpts.map((o) => o.value),
      ['yuv422p10le', 'yuva444p10le']
    );

    const qsvOpts = getPixFmtOptionsForCodec('h264_qsv');
    assert.deepEqual(
      qsvOpts.map((o) => o.value),
      ['nv12', 'yuv420p']
    );
  });

  it('reconciles H.264 and HEVC profiles when switching between 8-bit, 10-bit, 4:2:2, and 4:4:4', () => {
    assert.equal(reconcileVideoProfileWithPixFmt('libx264', 'high', 'yuv420p10le'), 'high10');
    assert.equal(reconcileVideoProfileWithPixFmt('libx264', 'high', 'yuv422p'), 'high422');
    assert.equal(reconcileVideoProfileWithPixFmt('libx264', 'main', 'yuv444p'), 'high444');
    assert.equal(reconcileVideoProfileWithPixFmt('libx264', 'high10', 'yuv420p'), 'high');
    assert.equal(reconcileVideoProfileWithPixFmt('libx265', 'main', 'yuv420p10le'), 'main10');
    assert.equal(reconcileVideoProfileWithPixFmt('libx265', 'main10', 'yuv420p'), 'main');
    assert.equal(reconcileVideoProfileWithPixFmt('libx264', '', 'yuv420p10le'), '');
  });

  it('clamps audio sample rates and channels to codec hardware/spec limits', () => {
    assert.equal(clampSampleRateForCodec('libmp3lame', 96000), 48000);
    assert.equal(clampSampleRateForCodec('ac3', 22050), 32000);
    assert.equal(clampSampleRateForCodec('libopus', 44100), 48000);
    assert.equal(clampSampleRateForCodec('flac', 96000), 96000);

    assert.equal(clampChannelsForCodec('libmp3lame', 6), 2);
    assert.equal(clampChannelsForCodec('aac', 6), 6);
    assert.equal(clampChannelsForCodec('flac', 8), 8);
    assert.equal(clampChannelsForCodec('aac', 0), 2);
  });

  it('picks appropriate containers across video, audio-only, GIF, and copy combinations', () => {
    assert.equal(pickMostSuitableContainer('gif', 'none', 'mp4'), 'gif');
    assert.equal(pickMostSuitableContainer('none', 'libopus', 'mp4'), 'ogg');
    assert.equal(pickMostSuitableContainer('none', 'flac', 'mp4'), 'flac');
    assert.equal(pickMostSuitableContainer('none', 'copy', 'mp4', 'h264', 'vorbis'), 'ogg');
    assert.equal(pickMostSuitableContainer('none', 'copy', 'mp4', 'h264', 'pcm_s16le'), 'wav');
    assert.equal(pickMostSuitableContainer('none', 'none', 'mkv'), 'mkv');
    assert.equal(pickMostSuitableContainer('none', 'none', 'mp4'), 'mp4');
    assert.equal(pickMostSuitableContainer('libvpx-vp9', 'libopus', 'mp4'), 'webm');
    assert.equal(pickMostSuitableContainer('prores_ks', 'pcm_s16le', 'mp4'), 'mov');
    assert.equal(pickMostSuitableContainer('dnxhd', 'pcm_s16le', 'mp4'), 'mxf');
    assert.equal(pickMostSuitableContainer('libxvid', 'libmp3lame', 'mp4'), 'avi');
    assert.equal(AUDIO_ONLY_CONTAINER_SET.has(pickMostSuitableContainer('none', 'libmp3lame', 'mp4')), true);
  });

  it('exposes accurate capability helpers and hardware quality bounds', () => {
    assert.equal(isHardwareCodec('h264_nvenc'), true);
    assert.equal(isHardwareCodec('libx264'), false);
    assert.equal(supportsVideoPreset('h264_nvenc'), true);
    assert.equal(supportsVideoPreset('libvpx-vp9'), false);
    assert.equal(supportsVideoQualityMode('libxvid'), true);
    assert.equal(supportsVideoQualityMode('prores_ks'), false);

    assert.equal(clampHwQuality('h264_nvenc', 0), 1);
    assert.equal(clampHwQuality('hevc_qsv', -5), 1);
    assert.equal(clampHwQuality('h264_amf', 0), 0);
    assert.equal(clampHwQuality('av1_nvenc', 99), 51);
  });

  it('builds safe filenames and POSIX/Windows output paths', () => {
    assert.equal(sanitizeOutputFilename('My:Video*Test?   '), 'My_Video_Test_');
    assert.equal(buildOutputPath('D:\\Exports\\', 'clip', 'mp4'), 'D:\\Exports\\clip.mp4');
    assert.equal(buildOutputPath('/home/user/exports/', 'clip', 'mkv'), '/home/user/exports/clip.mkv');
  });

  it('validates invalid combinations cleanly in pre-flight checks', () => {
    assert.ok(validateEncoderState(makeBaseState({ videoCodec: 'none', audioCodec: 'none' })));
    assert.ok(validateEncoderState(makeBaseState({ videoCodec: 'copy', subtitleMode: 'burn' })));
    assert.ok(validateEncoderState(makeBaseState({ videoCodec: 'none', subtitleMode: 'burn' })));
    assert.ok(
      validateEncoderState(makeBaseState({ subtitleMode: 'burn', externalSubPath: null, hasEmbeddedSubtitles: false }))
    );
    assert.ok(validateEncoderState(makeBaseState({ outputContainer: 'avi', subtitleMode: 'copy' })));
    assert.ok(validateEncoderState(makeBaseState({ videoCodec: 'none', outputContainer: 'mp4', subtitleMode: 'copy' })));
    assert.ok(validateEncoderState(makeBaseState({ trimStart: 30, trimEnd: 10 })));
    assert.equal(validateEncoderState(makeBaseState()), null);
  });

  it('builds ConversionJob accurately for Xvid qscale/bitrate, NVENC clamp, lossless audio, and trims', () => {
    assert.equal(canSoftcodeSubtitles('mkv', 'libx264'), true);
    assert.equal(canSoftcodeSubtitles('avi', 'libx264'), false);
    assert.equal(canBurnSubtitles('copy'), false);
    assert.equal(canBurnSubtitles('libx264'), true);

    const xvidQ = buildConversionJob(
      makeBaseState({
        outputContainer: 'avi',
        videoCodec: 'libxvid',
        videoQualityMode: 'crf',
        videoQscale: 3,
        audioCodec: 'libmp3lame',
        audioChannels: 6,
        audioSampleRate: 96000,
      }),
      'job-xvid'
    );
    assert.equal(xvidQ?.video?.qscale, 3);
    assert.equal(xvidQ?.video?.crf, undefined);
    assert.equal(xvidQ?.audio?.channels, 2);
    assert.equal(xvidQ?.audio?.sampleRate, 48000);

    const xvidBr = buildConversionJob(
      makeBaseState({
        outputContainer: 'avi',
        videoCodec: 'libxvid',
        videoQualityMode: 'bitrate',
        videoBitrate: 4.5,
      }),
      'job-xvid-br'
    );
    assert.equal(xvidBr?.video?.bitrate, '4.5M');
    assert.equal(xvidBr?.video?.qscale, undefined);

    const nvJob = buildConversionJob(
      makeBaseState({
        videoCodec: 'h264_nvenc',
        videoCrf: 0,
        audioCodec: 'flac',
        outputContainer: 'mkv',
        trimStart: 5,
        trimEnd: 25,
      }),
      'job-nv'
    );
    assert.equal(nvJob?.video?.crf, 1);
    assert.equal(nvJob?.audio?.bitrate, undefined);
    assert.deepEqual(nvJob?.trim, { start: 5, end: 25 });
  });
});
