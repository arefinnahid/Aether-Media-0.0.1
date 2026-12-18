import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABR_BW_STORAGE_KEY,
  DEFAULT_ABR_COLD_START_BPS,
  applyDrmModeToProxyUrl,
  buildLicenseProxyUrl,
  buildShakaConfig,
  detectSegmentContentType,
  buildShakaQualityLevels,
  discoverShakaAudioTracks,
  discoverShakaTextTracks,
  estimateInitialBandwidthBps,
  findMatchingShakaAudioTrack,
  formatAutoQualityLabel,
  isAutoQualityLabel,
  isAutoQualitySelection,
  normalizeClearKeyLicenseResponse,
  pickHighestShakaVariant,
  pickLowerShakaVariant,
  pickShakaVariantForAudio,
  pickShakaVariantForQuality,
  savePersistedBandwidthEstimate,
  shakaVariantHasAudio,
  updateEwmaBandwidthEstimate,
} from './shaka-helpers.ts';
import {
  detectFormat,
  isDashLikeUrl,
  isHlsLikeUrl,
  matchQualityOptionByUrl,
} from '../utils/media-url-utils.ts';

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

test('buildShakaConfig includes ec-3 and ac-3 in preferredAudio and picks highest audio-bearing variant', () => {
  const cfg = buildShakaConfig({ bufferTarget: 20, bandwidthCapMbps: 0 });
  const audioCodecs = cfg.preferredAudio.map((a: any) => a.codec);
  assert.ok(audioCodecs.includes('mp4a'));
  assert.ok(audioCodecs.includes('opus'));
  assert.ok(audioCodecs.includes('ec-3'));
  assert.ok(audioCodecs.includes('ac-3'));

  assert.equal(shakaVariantHasAudio({ id: 1, height: 1080, videoCodec: 'avc1.4d401f', audioCodec: null, audioId: null }), false);
  assert.equal(shakaVariantHasAudio({ id: 2, height: 1080, videoCodec: 'avc1.4d401f', audioCodec: 'mp4a.40.2' }), true);
  assert.equal(shakaVariantHasAudio({ id: 3, height: 720, audioId: 9 }), true);

  // Picks highest variant (1080p over 360p) when audio is present
  const picked = pickHighestShakaVariant([
    { id: 1, height: 360, bandwidth: 600_000, audioCodec: 'mp4a.40.2', active: true },
    { id: 2, height: 720, bandwidth: 2_000_000, audioCodec: 'mp4a.40.2' },
    { id: 3, height: 1080, bandwidth: 4_000_000, audioCodec: 'ec-3' },
  ]);
  assert.equal(picked?.id, 3);

  // Prefers a lower variant WITH audio over a higher video-only variant
  const pickedWithAudio = pickHighestShakaVariant([
    { id: 10, height: 1080, bandwidth: 4_000_000, videoCodec: 'avc1.4d401f', audioCodec: null },
    { id: 11, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.4d401f', audioCodec: 'mp4a.40.2' },
  ]);
  assert.equal(pickedWithAudio?.id, 11);

  // discoverShakaAudioTracks ignores audio-less variants
  const discovered = discoverShakaAudioTracks(
    [{ id: 10, height: 1080, videoCodec: 'avc1.4d401f', audioCodec: '', audioId: null }],
    'hls-audio',
    (n) => n || ''
  );
  assert.equal(discovered.length, 0);
});

test('/proxy-hls-mux URLs are treated as progressive MP4/MKV rather than HLS/DASH manifests', () => {
  const muxMp4 = 'http://127.0.0.1:18652/proxy-hls-mux?video=https%3A%2F%2Fcdn.test%2Fhls%2F1080%2Findex.m3u8&audio=https%3A%2F%2Fcdn.test%2Fhls%2Faud%2Findex.m3u8&format=mp4&rid=r1&arid=r2';
  const muxUnencoded = 'http://127.0.0.1:18652/proxy-hls-mux?video=https://cdn.test/hls/1080/index.m3u8&audio=https://cdn.test/aud/index.m3u8&format=mp4';
  const muxMkv = 'http://127.0.0.1:18652/proxy-hls-mux?video=https%3A%2F%2Fcdn.test%2F1080.m3u8&audio=https%3A%2F%2Fcdn.test%2Faud.m3u8&format=matroska';

  assert.equal(isHlsLikeUrl(muxMp4), false);
  assert.equal(isHlsLikeUrl(muxUnencoded), false);
  assert.equal(isDashLikeUrl(muxMp4), false);
  assert.equal(detectFormat(muxMp4), 'MP4');
  assert.equal(detectFormat(muxMkv), 'MKV');

  const matched = matchQualityOptionByUrl(muxMp4, [
    { label: '1080p', value: muxMp4 },
    { label: 'Auto', value: 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.test%2Fmaster.m3u8' },
  ]);
  assert.equal(matched?.label, '1080p');
});

test('buildShakaConfig disables HLS sequenceMode and pickShakaVariantForQuality preserves active audio rendition', () => {
  const cfg = buildShakaConfig({ bufferTarget: 15, bandwidthCapMbps: 0 });
  assert.equal(cfg.manifest.hls.sequenceMode, false);

  const tracks = [
    { id: 1, height: 1080, bandwidth: 4_000_000, videoCodec: 'avc1.640028', audioId: 10, language: 'en', channelsCount: 2, audioCodec: 'mp4a.40.2' },
    { id: 2, height: 1080, bandwidth: 4_000_000, videoCodec: 'avc1.640028', audioId: 11, language: 'ja', channelsCount: 2, audioCodec: 'mp4a.40.2', active: true },
    { id: 3, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: 10, language: 'en', channelsCount: 2, audioCodec: 'mp4a.40.2' },
    { id: 4, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: 11, language: 'ja', channelsCount: 2, audioCodec: 'mp4a.40.2' },
    { id: 5, height: 720, bandwidth: 2_000_000, videoCodec: 'av01.0.05M.08', audioId: 11, language: 'ja', channelsCount: 2, audioCodec: 'mp4a.40.2' },
  ];

  // Even when the deduplicated 720p menu item carries id=3 (en), switching from active ja 1080p selects id=4 (ja, non-AV1).
  const switched = pickShakaVariantForQuality(tracks, { targetId: '3', targetHeight: 720 });
  assert.equal(switched?.id, 4);
  assert.equal(switched?.language, 'ja');

  // When switching by height only (non-native HTTP menu option while Shaka plays master), still keeps active ja rendition.
  const byHeight = pickShakaVariantForQuality(tracks, { targetHeight: 720 });
  assert.equal(byHeight?.id, 4);
});

test('pickShakaVariantForAudio preserves active video height and findMatchingShakaAudioTrack matches active rendition', () => {
  const tracks = [
    { id: 1, height: 1080, bandwidth: 4_000_000, videoCodec: 'avc1.640028', audioId: 10, language: 'ja', channelsCount: 2, audioCodec: 'mp4a.40.2', label: 'Japanese' },
    { id: 2, height: 1080, bandwidth: 4_000_000, videoCodec: 'avc1.640028', audioId: 20, language: 'en', channelsCount: 2, audioCodec: 'mp4a.40.2', label: 'English' },
    { id: 3, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: 10, language: 'ja', channelsCount: 2, audioCodec: 'mp4a.40.2', label: 'Japanese', active: true },
    { id: 4, height: 720, bandwidth: 2_000_000, videoCodec: 'av01.0.05M.08', audioId: 20, language: 'en', channelsCount: 2, audioCodec: 'mp4a.40.2', label: 'English' },
    { id: 5, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: 20, language: 'en', channelsCount: 2, audioCodec: 'mp4a.40.2', label: 'English' },
    { id: 6, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: 30, language: 'en', channelsCount: 6, audioCodec: 'mp4a.40.2', audioRoles: ['commentary'], label: 'English Commentary' },
    { id: 7, height: 720, bandwidth: 2_000_000, videoCodec: 'avc1.64001f', audioId: null, audioCodec: null, language: 'es' },
  ];

  // Switching ja -> en at active 720p picks 720p H.264 (id=5), not 1080p (id=2) and not AV1 (id=4).
  const switchedEn = pickShakaVariantForAudio(tracks, { audioId: 20, language: 'en', channelsCount: 2, label: 'English' });
  assert.equal(switchedEn?.id, 5);

  // Role/channel-aware selection picks commentary variant without changing 720p height.
  const switchedComm = pickShakaVariantForAudio(tracks, { language: 'en', role: 'commentary', channelsCount: 6 });
  assert.equal(switchedComm?.id, 6);

  // Audio-less variant or unknown language returns null.
  assert.equal(pickShakaVariantForAudio(tracks, { language: 'es' }), null);
  assert.equal(pickShakaVariantForAudio(tracks, { language: 'fr' }), null);

  const discovered = discoverShakaAudioTracks(tracks, 'hls-audio', (n) => n || '');
  assert.equal(findMatchingShakaAudioTrack(discovered, tracks[2])?.language, 'ja');
  assert.equal(findMatchingShakaAudioTrack(discovered, { audioId: 30, language: 'en' })?.audioId, 30);
  assert.equal(findMatchingShakaAudioTrack(discovered, { language: 'en', channelsCount: 2, audioRoles: [] })?.audioId, 20);
  assert.equal(findMatchingShakaAudioTrack(discovered, { language: 'de' }), null);
});

test('pickHighestShakaVariant enforces maxBandwidthBits cap and falls back to lowest variant when all exceed cap', () => {
  const variants = [
    { id: 1, height: 360, bandwidth: 800_000, audioCodec: 'mp4a.40.2' },
    { id: 2, height: 720, bandwidth: 2_500_000, audioCodec: 'mp4a.40.2' },
    { id: 3, height: 1080, bandwidth: 6_000_000, audioCodec: 'mp4a.40.2' },
  ];

  // Uncapped picks 1080p
  assert.equal(pickHighestShakaVariant(variants, Infinity)?.id, 3);
  // 3 Mbps cap picks 720p (2.5 Mbps <= 3 Mbps)
  assert.equal(pickHighestShakaVariant(variants, 3_000_000)?.id, 2);
  // Very tight 500 Kbps cap (< all tracks) falls back gracefully to lowest-bandwidth 360p track
  assert.equal(pickHighestShakaVariant(variants, 500_000)?.id, 1);
});

test('estimateInitialBandwidthBps adapts to persisted EWMA, staleness decay, constrained connections, and bandwidth caps', () => {
  const createMemStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
  };

  // Cold start without storage or network hints uses safe 2 Mbps baseline (not 20 Mbps)
  const cold = estimateInitialBandwidthBps({ storage: null, connection: null, bandwidthCapMbps: 0 });
  assert.equal(cold, DEFAULT_ABR_COLD_START_BPS);

  const storage = createMemStorage();
  const now = 1_700_000_000_000;
  savePersistedBandwidthEstimate(20_000_000, { storage, now });

  // Fresh high-throughput history keeps strong startup estimate (85% safety margin)
  const immediateFast = estimateInitialBandwidthBps({ storage, connection: null, now });
  assert.equal(immediateFast, 17_000_000);
  const freshFast = estimateInitialBandwidthBps({ storage, connection: null, now: now + 30_000 });
  assert.ok(freshFast >= 16_900_000 && freshFast <= 17_000_000);

  // Moving onto constrained 3G / saveData network overrides fast cached Wi-Fi history
  const on3g = estimateInitialBandwidthBps({
    storage,
    connection: { effectiveType: '3g', downlink: 1.4 },
    now: now + 30_000,
  });
  assert.ok(on3g <= 1_050_000, `Expected <= 1.05 Mbps on 3G hint, got ${on3g}`);

  const withSaveData = estimateInitialBandwidthBps({
    storage,
    connection: { downlink: 10, saveData: true },
    now: now + 30_000,
  });
  assert.ok(withSaveData <= 1_200_000);

  // Stale (8h old) estimate decays cleanly back to cold-start baseline
  const stale = estimateInitialBandwidthBps({
    storage,
    connection: null,
    now: now + 8 * 60 * 60 * 1000,
  });
  assert.equal(stale, DEFAULT_ABR_COLD_START_BPS);

  // Explicit user bandwidthCapMbps caps initial estimate
  const capped = estimateInitialBandwidthBps({
    storage,
    connection: null,
    now: now + 30_000,
    bandwidthCapMbps: 4,
  });
  assert.equal(capped, 4_000_000);
  assert.ok(storage.getItem(ABR_BW_STORAGE_KEY));
});

test('updateEwmaBandwidthEstimate filters cache hits and reacts faster to drops than spikes', () => {
  // Small (<32KB) or instant (<40ms) responses are ignored
  assert.equal(updateEwmaBandwidthEstimate(4_000_000, 90_000_000, { bytes: 4096, durationMs: 200 }), 4_000_000);
  assert.equal(updateEwmaBandwidthEstimate(4_000_000, 90_000_000, { bytes: 500_000, durationMs: 10 }), 4_000_000);

  // Bandwidth drop applies faster alpha (0.35): 4M -> 1M => 2.95M
  const dropped = updateEwmaBandwidthEstimate(4_000_000, 1_000_000, { bytes: 256_000, durationMs: 2000 });
  assert.equal(dropped, 2_950_000);

  // Bandwidth spike applies conservative alpha (0.20): 4M -> 14M => 6.0M
  const spiked = updateEwmaBandwidthEstimate(4_000_000, 14_000_000, { bytes: 1_500_000, durationMs: 850 });
  assert.equal(spiked, 6_000_000);
});

test('buildShakaConfig enables stable ABR hysteresis, Auto helpers, and smooth variant step-down', () => {
  const cfg = buildShakaConfig({
    bufferTarget: 15,
    bandwidthCapMbps: 0,
    initialBandwidthEstimate: 1_500_000,
  });
  assert.equal(cfg.abr.enabled, true);
  assert.equal(cfg.abr.defaultBandwidthEstimate, 1_500_000);
  assert.equal(cfg.abr.useNetworkInformation, true);
  assert.equal(cfg.abr.clearBufferSwitch, false);
  assert.equal(cfg.abr.droppedFrames, true);
  assert.ok(cfg.abr.bandwidthUpgradeTarget <= 0.75);
  assert.ok(cfg.abr.bandwidthDowngradeTarget >= 0.9);
  assert.equal(cfg.manifest.retryParameters.maxAttempts, 4);
  assert.equal(cfg.manifest.retryParameters.timeout, 25000);

  assert.equal(formatAutoQualityLabel(720), 'Auto (720p)');
  assert.equal(formatAutoQualityLabel(0), 'Auto');
  assert.equal(isAutoQualityLabel('Auto (1080p)'), true);
  assert.equal(isAutoQualityLabel('1080p'), false);
  assert.equal(isAutoQualitySelection('-1', 'Auto (720p)'), true);
  assert.equal(isAutoQualitySelection('Auto', 'Auto'), true);
  assert.equal(isAutoQualitySelection('7', '1080p'), false);

  const variants = [
    { id: 1, height: 360, bandwidth: 650_000, audioCodec: 'mp4a.40.2', language: 'en' },
    { id: 2, height: 720, bandwidth: 2_200_000, audioCodec: 'mp4a.40.2', language: 'en' },
    { id: 3, height: 720, bandwidth: 2_200_000, audioCodec: 'mp4a.40.2', language: 'es' },
    { id: 4, height: 1080, bandwidth: 5_000_000, audioCodec: 'mp4a.40.2', language: 'en', active: true },
  ];
  const steppedDown = pickLowerShakaVariant(variants, variants[3]);
  assert.equal(steppedDown?.id, 2);
  assert.equal(pickLowerShakaVariant(variants, variants[0]), null);
});
