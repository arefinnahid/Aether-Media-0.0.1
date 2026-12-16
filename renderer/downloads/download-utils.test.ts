import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DL_THREAD_OPTIONS,
  DL_CONCURRENT_OPTIONS,
  DL_RETRY_OPTIONS,
  DL_MEMORY_BUDGET_OPTIONS,
  DL_WRITE_BUFFER_OPTIONS,
  snapToNumericOption,
  clampMaxConcurrentDownloads,
  normalizeDlOutputFormat,
  normalizeDlSpeedSmoothing,
  normalizeDlMultiAudioPolicy,
  normalizeRecOutputFormat,
  normalizeRecBitratePreset,
  getDownloadStorageBool,
  buildDownloadEngineOptionsPayload,
  sanitizeDownloadStem,
  resolveDownloadExtension,
  resolveOutputFormatDisplayState,
  buildDownloadVariantId,
  createDefaultDownloadInfo,
  getDisplayEta,
  formatByteSize,
  formatDownloadProgressSize,
  formatQualityCardSize,
} from './download-utils.ts';

test('Download Manager numeric options snap & clamp cleanly across all presets', () => {
  assert.deepEqual([...DL_THREAD_OPTIONS], [1, 2, 4, 8, 16, 24, 32]);
  assert.deepEqual([...DL_CONCURRENT_OPTIONS], [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...DL_RETRY_OPTIONS], [3, 5, 10, 15, 20]);
  assert.deepEqual([...DL_MEMORY_BUDGET_OPTIONS], [32, 64, 128, 256]);
  assert.deepEqual([...DL_WRITE_BUFFER_OPTIONS], [128, 256, 512, 1024]);

  assert.equal(snapToNumericOption(8, DL_THREAD_OPTIONS, 16), 8);
  assert.equal(snapToNumericOption(9, DL_THREAD_OPTIONS, 16), 8);
  assert.equal(snapToNumericOption('not-a-num', DL_THREAD_OPTIONS, 16), 16);
  assert.equal(snapToNumericOption(0, DL_RETRY_OPTIONS, 10), 10);
  assert.equal(snapToNumericOption(15, DL_RETRY_OPTIONS, 10), 15);
  assert.equal(snapToNumericOption(256, DL_MEMORY_BUDGET_OPTIONS, 64), 256);
  assert.equal(snapToNumericOption(1024, DL_WRITE_BUFFER_OPTIONS, 512), 1024);

  assert.equal(clampMaxConcurrentDownloads(1), 1);
  assert.equal(clampMaxConcurrentDownloads(8), 8);
  assert.equal(clampMaxConcurrentDownloads(99), 8);
  assert.equal(clampMaxConcurrentDownloads(-2), 3);
  assert.equal(clampMaxConcurrentDownloads(undefined), 3);
});

test('Download Manager enum & boolean storage normalizers preserve valid values and defaults', () => {
  assert.equal(normalizeDlOutputFormat('mp4'), 'mp4');
  assert.equal(normalizeDlOutputFormat('mkv'), 'mkv');
  assert.equal(normalizeDlOutputFormat('original'), 'original');
  assert.equal(normalizeDlOutputFormat('invalid', 'mkv'), 'mkv');
  assert.equal(normalizeDlOutputFormat(null, null), 'mp4');

  assert.equal(normalizeDlSpeedSmoothing('smooth'), 'smooth');
  assert.equal(normalizeDlSpeedSmoothing('responsive'), 'responsive');
  assert.equal(normalizeDlSpeedSmoothing('other'), 'balanced');

  assert.equal(normalizeDlMultiAudioPolicy('skip_failed_dubs'), 'skip_failed_dubs');
  assert.equal(normalizeDlMultiAudioPolicy('pause_ask'), 'pause_ask');
  assert.equal(normalizeDlMultiAudioPolicy('unknown'), 'pause_ask');

  assert.equal(normalizeRecOutputFormat('mkv'), 'mkv');
  assert.equal(normalizeRecOutputFormat('webm'), 'webm');
  assert.equal(normalizeRecOutputFormat('avi'), 'mp4');

  assert.equal(normalizeRecBitratePreset('medium'), 'medium');
  assert.equal(normalizeRecBitratePreset('low'), 'low');
  assert.equal(normalizeRecBitratePreset('ultra'), 'high');

  assert.equal(getDownloadStorageBool('false', 'true', true), false);
  assert.equal(getDownloadStorageBool(null, 'false', true), false);
  assert.equal(getDownloadStorageBool(null, 'true', false), true);
  assert.equal(getDownloadStorageBool(null, null, true), true);
});

test('buildDownloadEngineOptionsPayload forwards all 15 engine settings consistently', () => {
  const payload = buildDownloadEngineOptionsPayload({
    savePath: '/tmp/downloads',
    outputFormat: 'mkv',
    recRemuxEnabled: false,
    recOutputFormat: 'webm',
    recBitratePreset: 'medium',
    proxy: 'http://127.0.0.1:7890',
    threads: 8,
    maxRetries: 15,
    memoryBudget: 128,
    speedSmoothing: 'smooth',
    writeBuffer: 1024,
    adaptiveThreads: false,
    diskSpaceCheck: false,
    failurePolicy: 'skip_failed_dubs',
  });

  assert.deepEqual(payload, {
    savePath: '/tmp/downloads',
    outputFormat: 'mkv',
    recRemuxEnabled: false,
    recOutputFormat: 'webm',
    recBitratePreset: 'medium',
    proxy: 'http://127.0.0.1:7890',
    threads: 8,
    maxRetries: 15,
    memoryBudget: 128,
    speedSmoothing: 'smooth',
    writeBuffer: 1024,
    adaptiveThreads: false,
    diskSpaceCheck: false,
    failurePolicy: 'skip_failed_dubs',
  });

  const overridden = buildDownloadEngineOptionsPayload({
    savePath: '/tmp/downloads',
    outputFormat: 'mkv',
    overrideOutputFormat: 'original',
    recRemuxEnabled: true,
    recOutputFormat: 'mp4',
    recBitratePreset: 'high',
    proxy: '',
    threads: 16,
    maxRetries: 10,
    memoryBudget: 64,
    speedSmoothing: 'balanced',
    writeBuffer: 512,
    adaptiveThreads: true,
    diskSpaceCheck: true,
    failurePolicy: 'pause_ask',
  });
  assert.equal(overridden.outputFormat, 'original');
});

test('sanitizeDownloadStem strips unsafe chars, reserved names, and enforces UTF-8 byte limit', () => {
  assert.equal(sanitizeDownloadStem('  My: Video / Part?  '), 'My_ Video _ Part_');
  assert.equal(sanitizeDownloadStem('CON'), 'CON_');
  assert.equal(sanitizeDownloadStem('...', 'fallback'), 'fallback');
  const longUnicode = 'あ'.repeat(50);
  const clamped = sanitizeDownloadStem(longUnicode, 'video', 30);
  assert.ok(new TextEncoder().encode(clamped).length <= 30);
});

test('resolveDownloadExtension handles outputFormat, live rec settings, multi-track, audio-only, and proxied URLs', () => {
  assert.equal(resolveDownloadExtension({ isAudioOnly: true, audioCodec: 'vorbis' }), 'ogg');
  assert.equal(resolveDownloadExtension({ isAudioOnly: true, audioCodec: 'aac' }), 'aac');
  assert.equal(resolveDownloadExtension({ isMultiTrack: true, outputFormat: 'mp4' }), 'mkv');
  assert.equal(resolveDownloadExtension({ isLive: true, recRemuxEnabled: false, recOutputFormat: 'mp4' }), 'webm');
  assert.equal(resolveDownloadExtension({ isLive: true, recRemuxEnabled: true, recOutputFormat: 'mkv' }), 'mkv');
  assert.equal(resolveDownloadExtension({ isLive: true, recRemuxEnabled: true, recOutputFormat: 'webm' }), 'webm');
  assert.equal(resolveDownloadExtension({ outputFormat: 'mkv', url: 'https://cdn.example.com/video.mp4' }), 'mkv');
  assert.equal(
    resolveDownloadExtension({
      url: 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example.com%2Fmaster.m3u8',
      outputFormat: 'original',
    }),
    'ts'
  );
  assert.equal(
    resolveDownloadExtension({ url: 'https://cdn.example.com/clip.webm?token=1', outputFormat: 'original' }),
    'webm'
  );
});

test('buildDownloadVariantId produces distinct IDs across container formats, track sets, and audio codec/bitrate', () => {
  const mkvId = buildDownloadVariantId({ baseId: 'https://video.test/1', kind: 'quality', index: 0, label: '1904p', ext: 'mkv' });
  const mp4Id = buildDownloadVariantId({ baseId: 'https://video.test/1', kind: 'quality', index: 0, label: '1904p', ext: 'mp4' });
  const origId = buildDownloadVariantId({ baseId: 'https://video.test/1', kind: 'quality', index: 0, label: '1904p', ext: 'ts' });
  assert.notEqual(mkvId, mp4Id);
  assert.notEqual(mp4Id, origId);
  assert.match(mkvId, /-1904p-mkv$/);
  assert.match(mp4Id, /-1904p-mp4$/);

  const singleTrack = buildDownloadVariantId({ baseId: 'yt-1', kind: 'quality', index: 0, label: '1080p', ext: 'mp4', audioTrackIds: ['en'] });
  const multiTrack = buildDownloadVariantId({ baseId: 'yt-1', kind: 'quality', index: 0, label: '1080p', ext: 'mkv', audioTrackIds: ['en', 'es'] });
  const altTrackOrder = buildDownloadVariantId({ baseId: 'yt-1', kind: 'quality', index: 0, label: '1080p', ext: 'mkv', audioTrackIds: ['es', 'en'] });
  assert.notEqual(singleTrack, multiTrack);
  assert.equal(multiTrack, altTrackOrder);

  const directMkv = buildDownloadVariantId({ baseId: 'direct-1', kind: 'direct', ext: 'mkv' });
  const directMp4 = buildDownloadVariantId({ baseId: 'direct-1', kind: 'direct', ext: 'mp4' });
  assert.notEqual(directMkv, directMp4);

  const audioBest = buildDownloadVariantId({ baseId: 'yt-1', kind: 'audio', audioCodec: 'aac', audioBitrate: 'best' });
  const audio192 = buildDownloadVariantId({ baseId: 'yt-1', kind: 'audio', audioCodec: 'aac', audioBitrate: '192' });
  const audioMp3 = buildDownloadVariantId({ baseId: 'yt-1', kind: 'audio', audioCodec: 'mp3', audioBitrate: '192' });
  assert.notEqual(audioBest, audio192);
  assert.notEqual(audio192, audioMp3);
});

test('getDisplayEta prefers formatted ETA and falls back to size/speed estimation', () => {
  const withEta = createDefaultDownloadInfo({ status: 'downloading', eta: '02:05' });
  assert.equal(getDisplayEta(withEta), 'ETA 2m 5s');

  const estimated = createDefaultDownloadInfo({
    status: 'downloading',
    total: '100 MB',
    downloaded: '40 MB',
    speed: '2 MB/s',
  });
  assert.equal(getDisplayEta(estimated), 'ETA 30s');

  assert.equal(getDisplayEta(createDefaultDownloadInfo({ status: 'paused', eta: '01:00' })), '');
  assert.equal(getDisplayEta(createDefaultDownloadInfo({ status: 'downloading', total: 'LIVE' })), '');
});

test('resolveOutputFormatDisplayState reflects effective MKV override for multi-language selection while preserving single-track pref', () => {
  assert.deepEqual(
    resolveOutputFormatDisplayState({
      outputFormat: 'mp4',
      isMultiTrackAvailable: true,
      selectedAudioTrackCount: 23,
    }),
    {
      isMultiLangActive: true,
      isOverriddenToMkv: true,
      effectiveFormat: 'mkv',
      savedFormat: 'mp4',
      trackCount: 23,
    }
  );

  assert.deepEqual(
    resolveOutputFormatDisplayState({
      outputFormat: 'original',
      isMultiTrackAvailable: true,
      selectedAudioTrackCount: 2,
    }),
    {
      isMultiLangActive: true,
      isOverriddenToMkv: true,
      effectiveFormat: 'mkv',
      savedFormat: 'original',
      trackCount: 2,
    }
  );

  assert.deepEqual(
    resolveOutputFormatDisplayState({
      outputFormat: 'mkv',
      isMultiTrackAvailable: true,
      selectedAudioTrackCount: 5,
    }),
    {
      isMultiLangActive: true,
      isOverriddenToMkv: false,
      effectiveFormat: 'mkv',
      savedFormat: 'mkv',
      trackCount: 5,
    }
  );

  assert.deepEqual(
    resolveOutputFormatDisplayState({
      outputFormat: 'mp4',
      isMultiTrackAvailable: true,
      selectedAudioTrackCount: 1,
    }),
    {
      isMultiLangActive: false,
      isOverriddenToMkv: false,
      effectiveFormat: 'mp4',
      savedFormat: 'mp4',
      trackCount: 1,
    }
  );

  assert.deepEqual(
    resolveOutputFormatDisplayState({
      outputFormat: 'mp4',
      isMultiTrackAvailable: false,
      selectedAudioTrackCount: 4,
    }),
    {
      isMultiLangActive: false,
      isOverriddenToMkv: false,
      effectiveFormat: 'mp4',
      savedFormat: 'mp4',
      trackCount: 4,
    }
  );
});

test('formatByteSize cleanly formats bytes into human-readable units', () => {
  assert.equal(formatByteSize(0), '');
  assert.equal(formatByteSize(-5), '');
  assert.equal(formatByteSize(null), '');
  assert.equal(formatByteSize(undefined), '');
  assert.equal(formatByteSize(500), '500 B');
  assert.equal(formatByteSize(1024), '1 KB');
  assert.equal(formatByteSize(1024 * 500), '500 KB');
  assert.equal(formatByteSize(1024 * 1024 * 14.2), '14.2 MB');
  assert.equal(formatByteSize(1024 * 1024 * 1024 * 2.5), '2.5 GB');
});

test('formatDownloadProgressSize returns proper size strings for active and completed downloads', () => {
  // Completed item with total
  assert.equal(
    formatDownloadProgressSize({ status: 'complete', total: '45.2 MB', downloaded: '45.2 MB' }),
    '45.2 MB'
  );
  // Completed item where only downloaded is set
  assert.equal(
    formatDownloadProgressSize({ status: 'complete', total: '?', downloaded: '18.4 MB' }),
    '18.4 MB'
  );
  // Active downloading with both downloaded and total
  assert.equal(
    formatDownloadProgressSize({ status: 'downloading', downloaded: '12.5 MB', total: '45.2 MB' }),
    '12.5 MB / 45.2 MB'
  );
  // Active downloading with unknown total
  assert.equal(
    formatDownloadProgressSize({ status: 'downloading', downloaded: '5.2 MB', total: '?' }),
    '5.2 MB'
  );
  // Active downloading at 0 B
  assert.equal(
    formatDownloadProgressSize({ status: 'downloading', downloaded: '0 B', total: '?' }),
    ''
  );
  // Live recording stream
  assert.equal(
    formatDownloadProgressSize({ status: 'downloading', downloaded: '8.4 MB', total: 'LIVE' }),
    '8.4 MB'
  );
  // Paused download preserves downloaded and total
  assert.equal(
    formatDownloadProgressSize({ status: 'paused', downloaded: '20.0 MB', total: '60.0 MB' }),
    '20.0 MB / 60.0 MB'
  );
});

test('formatQualityCardSize resolves file size from option, existing job, duration, or stream size', () => {
  // From numeric fileSize on option
  assert.equal(
    formatQualityCardSize({ opt: { label: '1080p', fileSize: 1024 * 1024 * 54 } }),
    '54.0 MB'
  );
  // From string size on option
  assert.equal(
    formatQualityCardSize({ opt: { label: '720p', size: '28.4 MB' } }),
    '28.4 MB'
  );
  // From bitrate & duration calculation (e.g. 2500 kbps * 120s / 8 = 37,500,000 bytes ~ 35.8 MB)
  const estimated = formatQualityCardSize({
    opt: { label: '1080p', bitrate: 2500 },
    duration: 120,
  });
  assert.ok(estimated.includes('MB'), `Expected MB size estimate, got ${estimated}`);

  // From completed existing download override
  assert.equal(
    formatQualityCardSize({
      opt: { label: '1080p', fileSize: 1024 * 1024 * 50 },
      existing: { status: 'complete', total: '52.3 MB' } as any,
    }),
    '52.3 MB'
  );
  // From active existing download override
  assert.equal(
    formatQualityCardSize({
      opt: { label: '1080p' },
      existing: { status: 'downloading', downloaded: '10.0 MB', total: '50.0 MB' } as any,
    }),
    '10.0 MB / 50.0 MB'
  );
  // From streamFileSize fallback for single option
  assert.equal(
    formatQualityCardSize({
      opt: { label: 'Default' },
      streamFileSize: 1024 * 1024 * 100,
    }),
    '100.0 MB'
  );
});
