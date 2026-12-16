import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDrmModeToProxyUrl,
  buildLicenseProxyUrl,
  buildShakaConfig,
  detectSegmentContentType,
  buildShakaQualityLevels,
  discoverShakaAudioTracks,
  discoverShakaTextTracks,
  normalizeClearKeyLicenseResponse,
} from './shaka-helpers.ts';

test('buildShakaConfig applies buffer default upgrade, bandwidth cap, and ClearKey DRM', () => {
  const cfg = buildShakaConfig({
    bufferTarget: 20,
    bandwidthCapMbps: 12,
    drmKeys: { kid1: 'key1' },
  });
  assert.equal(cfg.streaming.bufferingGoal, 20);
  assert.equal(cfg.abr.restrictions.maxBandwidth, 12_000_000);
  assert.deepEqual(cfg.drm, {
    clearKeys: { kid1: 'key1' },
    parseInbandPsshEnabled: true,
    ignoreDuplicateInitData: true,
  });
});

test('buildShakaConfig configures Widevine/PlayReady servers, robustness, persistent state, and drift resilience', () => {
  const cfg = buildShakaConfig({
    bufferTarget: 30,
    bandwidthCapMbps: 0,
    drmConfig: {
      scheme: 'widevine',
      servers: {
        'com.widevine.alpha': 'https://lic.example.com/wv',
        'com.microsoft.playready': 'https://lic.example.com/pr',
      },
      robustnessTier: 'HW_SECURE_DECODE',
      persistentState: 'required',
    },
  });

  assert.equal(cfg.streaming.clearDecodingCache, true);
  assert.equal(cfg.streaming.jumpLargeGaps, undefined);
  assert.equal(cfg.streaming.gapPadding, 0.01);
  assert.equal(cfg.streaming.allowMediaSourceRecoveries, true);
  assert.equal(cfg.manifest.dash.autoCorrectDrift, true);
  assert.equal(cfg.manifest.dash.enableFastSwitching, true);
  assert.equal(cfg.drm.parseInbandPsshEnabled, true);
  assert.equal(cfg.drm.ignoreDuplicateInitData, true);
  assert.equal(cfg.drm.defaultVideoRobustnessForWidevine, 'HW_SECURE_DECODE');
  assert.equal(cfg.drm.defaultAudioRobustnessForWidevine, 'HW_SECURE_DECODE');
  assert.equal(cfg.drm.servers['com.widevine.alpha'], 'https://lic.example.com/wv');
  assert.deepEqual(cfg.drm.advanced['com.widevine.alpha'].videoRobustness, ['HW_SECURE_DECODE']);
  assert.deepEqual(cfg.drm.advanced['com.widevine.alpha'].audioRobustness, ['HW_SECURE_DECODE']);
  assert.equal(cfg.drm.advanced['com.widevine.alpha'].sessionType, 'persistent-license');
  assert.equal(cfg.drm.advanced['com.microsoft.playready'].persistentStateRequired, true);
  assert.deepEqual(cfg.drm.preferredKeySystems, [
    'com.widevine.alpha',
    'com.microsoft.playready',
    'org.w3.clearkey',
  ]);
});

test('normalizeClearKeyLicenseResponse converts flat JSON and hex JWKs into base64url W3C JWKs', () => {
  const flat = new TextEncoder().encode(
    JSON.stringify({
      '00112233-4455-6677-8899-aabbccddeeff': 'ffeeddccbbaa99887766554433221100',
    })
  );
  const normalizedFlat = normalizeClearKeyLicenseResponse(flat);
  assert.ok(normalizedFlat);
  const parsedFlat = JSON.parse(new TextDecoder().decode(normalizedFlat));
  assert.equal(parsedFlat.keys.length, 1);
  assert.equal(parsedFlat.keys[0].kty, 'oct');
  assert.equal(parsedFlat.keys[0].kid, 'ABEiM0RVZneImaq7zN3u_w');
  assert.equal(parsedFlat.keys[0].k, '_-7dzLuqmYh3ZlVEMyIRAA');

  const alreadyStd = new TextEncoder().encode(
    JSON.stringify({
      keys: [{ kty: 'oct', kid: 'ABEiM0RVZneImaq7zN3u_w', k: '_-7dzLuqmYh3ZlVEMyIRAA' }],
    })
  );
  assert.equal(normalizeClearKeyLicenseResponse(alreadyStd), null);
});

test('buildLicenseProxyUrl and applyDrmModeToProxyUrl format Electron and Web proxy URLs cleanly', () => {
  const electronLic = buildLicenseProxyUrl(
    'https://license.example.com/wv',
    'http://127.0.0.1:18652/proxy/manifest.mpd?url=https%3A%2F%2Fcdn.test%2Fm.mpd&rid=sess1',
    true
  );
  assert.equal(
    electronLic,
    'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Flicense.example.com%2Fwv&rid=sess1&license=1'
  );

  const webLic = buildLicenseProxyUrl(
    'https://license.example.com/wv',
    'http://localhost:3000/api/proxy/manifest.mpd?url=https%3A%2F%2Fcdn.test%2Fm.mpd&rid=r42',
    false
  );
  assert.equal(
    webLic,
    'http://localhost:3000/api/proxy?url=https%3A%2F%2Flicense.example.com%2Fwv&rid=r42&license=1'
  );

  const clearkeyManifestUrl = applyDrmModeToProxyUrl(
    'http://127.0.0.1:18652/proxy/manifest.mpd?url=https%3A%2F%2Fcdn.test%2Fm.mpd',
    { scheme: 'clearkey', clearKeys: { '00112233445566778899aabbccddeeff': 'ffeeddccbbaa99887766554433221100' } }
  );
  assert.ok(clearkeyManifestUrl.includes('drm=clearkey'));

  const preserveManifestUrl = applyDrmModeToProxyUrl(
    'http://127.0.0.1:18652/proxy/manifest.mpd?url=https%3A%2F%2Fcdn.test%2Fm.mpd&drm=clearkey',
    { scheme: 'widevine', servers: { 'com.widevine.alpha': 'https://lic.test/wv' } }
  );
  assert.ok(preserveManifestUrl.includes('drm=preserve'));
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

