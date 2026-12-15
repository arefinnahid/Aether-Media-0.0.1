import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeDownloadStem,
  resolveDownloadExtension,
  createDefaultDownloadInfo,
  getDisplayEta,
} from './download-utils.ts';

test('sanitizeDownloadStem strips unsafe chars, reserved names, and enforces UTF-8 byte limit', () => {
  assert.equal(sanitizeDownloadStem('  My: Video / Part?  '), 'My_ Video _ Part_');
  assert.equal(sanitizeDownloadStem('CON'), 'CON_');
  assert.equal(sanitizeDownloadStem('...', 'fallback'), 'fallback');
  const longUnicode = 'あ'.repeat(50);
  const clamped = sanitizeDownloadStem(longUnicode, 'video', 30);
  assert.ok(new TextEncoder().encode(clamped).length <= 30);
});

test('resolveDownloadExtension handles audio-only, multi-track, live, and proxied URLs', () => {
  assert.equal(resolveDownloadExtension({ isAudioOnly: true, audioCodec: 'vorbis' }), 'ogg');
  assert.equal(resolveDownloadExtension({ isMultiTrack: true, outputFormat: 'mp4' }), 'mkv');
  assert.equal(resolveDownloadExtension({ isLive: true, recRemuxEnabled: false }), 'webm');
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
