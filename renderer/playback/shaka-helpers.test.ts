import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildShakaConfig,
  detectSegmentContentType,
  buildShakaQualityLevels,
  discoverShakaAudioTracks,
  discoverShakaTextTracks,
} from './shaka-helpers.ts';

test('buildShakaConfig applies buffer default upgrade, bandwidth cap, and ClearKey DRM', () => {
  const cfg = buildShakaConfig({
    bufferTarget: 20,
    bandwidthCapMbps: 12,
    drmKeys: { kid1: 'key1' },
  });
  assert.equal(cfg.streaming.bufferingGoal, 60);
  assert.equal(cfg.abr.restrictions.maxBandwidth, 12_000_000);
  assert.deepEqual(cfg.drm, { clearKeys: { kid1: 'key1' } });
});

test('detectSegmentContentType identifies MPEG-TS sync packets and fMP4 boxes', () => {
  const tsBuf = new Uint8Array(200);
  tsBuf[2] = 0x47;
  tsBuf[2 + 188] = 0x47;
  assert.equal(detectSegmentContentType(tsBuf.buffer, 'application/octet-stream'), 'video/mp2t');
  assert.equal(detectSegmentContentType(tsBuf.buffer, 'video/mp2t'), null);

  const mp4Buf = new Uint8Array(16);
  mp4Buf[4] = 'm'.charCodeAt(0);
  mp4Buf[5] = 'o'.charCodeAt(0);
  mp4Buf[6] = 'o'.charCodeAt(0);
  mp4Buf[7] = 'f'.charCodeAt(0);
  assert.equal(detectSegmentContentType(mp4Buf.buffer), 'video/mp4');
});

test('buildShakaQualityLevels deduplicates variants and disambiguates duplicate heights by bitrate', () => {
  const levels = buildShakaQualityLevels(
    [
      { id: 1, height: 1080, width: 1920, bandwidth: 4_500_000 },
      { id: 2, height: 1080, width: 1920, bandwidth: 2_500_000 },
      { id: 3, height: 1080, width: 1920, bandwidth: 4_500_000 }, // duplicate height+bw
      { id: 4, height: 720, width: 1280, bandwidth: 1_500_000 },
    ],
    'HLS'
  );
  assert.equal(levels.length, 3);
  assert.deepEqual(
    levels.map((l) => l.label),
    ['1080p (4.50Mbps)', '1080p (2.50Mbps)', '720p']
  );
});

test('discoverShakaAudioTracks & discoverShakaTextTracks deduplicate and map badges cleanly', () => {
  const audio = discoverShakaAudioTracks(
    [
      { audioId: 1, language: 'en', channelsCount: 6, audioCodec: 'ec-3', label: '' },
      { audioId: 2, language: 'en', channelsCount: 6, audioCodec: 'ec-3', label: '' }, // dup characteristics
      { audioId: 3, language: 'mul', channelsCount: 2, audioCodec: 'mp4a.40.2', label: '' },
    ],
    'dash-audio',
    (name) => name || ''
  );
  assert.equal(audio.length, 2);
  assert.equal(audio[0].badge, 'Dolby Digital Plus');
  assert.equal(audio[1].label, 'Ambient Sound');
  assert.equal(audio[1].badge, 'AAC');

  const text = discoverShakaTextTracks(
    [{ id: 7, label: 'English', language: 'en', mimeType: 'text/vtt' }],
    (lbl) => lbl
  );
  assert.deepEqual(text, [
    {
      id: 'shaka-7',
      label: 'English',
      badge: 'VTT',
      format: 'VTT',
      source: { type: 'shaka', shakaTrackId: 7 },
    },
  ]);
});
