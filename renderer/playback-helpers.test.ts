import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveRuntimeAssetUrl,
  shouldUseBlobWorker,
  normalizeAssContent,
  determineAssUpdateAction,
  buildJassubFontConfig,
  createAudioSwitchState,
  beginAudioSwitch,
  applyAudioSwitchReply,
  shouldHoldFreezeForAudioSwitch,
  evaluateAudioSwitchReadiness,
  finishAudioSwitch,
  resolveLocalQualitySwitch,
  shouldAttemptProtectedRefresh,
  isHlsMuxStreamUrl,
  withHlsMuxStartTime,
  getHlsMuxStartOffset,
  getHlsMuxIdentityKey,
  shouldLoadNativeVideoSrc,
  shouldTriggerNearEndWatchdog,
  shouldMarkStreamAsLive,
} from './playback-helpers.ts';

test('resolveRuntimeAssetUrl prefers loopback proxy origin over file:// URL', () => {
  assert.equal(
    resolveRuntimeAssetUrl('/ass/jassub-worker.js', 'http://127.0.0.1:18652', 'file:///D:/App/dist/index.html'),
    'http://127.0.0.1:18652/ass/jassub-worker.js',
  );
  assert.equal(
    resolveRuntimeAssetUrl('fonts/NotoSansJP-Regular.ttf', 'http://127.0.0.1:18652/', 'file:///D:/App/dist/index.html'),
    'http://127.0.0.1:18652/fonts/NotoSansJP-Regular.ttf',
  );
  assert.equal(
    resolveRuntimeAssetUrl('ass/jassub-worker.js', null, 'http://localhost:3000/'),
    'http://localhost:3000/ass/jassub-worker.js',
  );
});

test('shouldUseBlobWorker requires Blob wrapper for file:// and cross-origin workers', () => {
  assert.equal(shouldUseBlobWorker('http://127.0.0.1:18652/ass/jassub-worker.js', 'file://'), true);
  assert.equal(shouldUseBlobWorker('http://127.0.0.1:18652/ass/jassub-worker.js', 'null'), true);
  assert.equal(shouldUseBlobWorker('http://127.0.0.1:18652/ass/jassub-worker.js', 'http://localhost:3000'), true);
  assert.equal(shouldUseBlobWorker('http://localhost:3000/ass/jassub-worker.js', 'http://localhost:3000'), false);
});

test('normalizeAssContent strips BOM and NUL characters', () => {
  assert.equal(normalizeAssContent('\uFEFF[Script Info]\0\nTitle: Test'), '[Script Info]\nTitle: Test');
});

test('determineAssUpdateAction deduplicates matching ASS content', () => {
  assert.equal(determineAssUpdateAction(null, '[Script Info]', false), 'init');
  assert.equal(determineAssUpdateAction('[Script Info]', '[Script Info]', true), 'noop');
  assert.equal(determineAssUpdateAction('[Script Info]\nA', '[Script Info]\nB', true), 'setTrack');
});

test('buildJassubFontConfig prioritizes MKV extracted fonts and deduplicates URLs', () => {
  const cfg = buildJassubFontConfig({
    extractedFontUrls: [
      'http://127.0.0.1:18652/ass-font?path=%2Ftmp%2FTimes_New_Roman_12.ttf&token=abc',
    ],
    detectedAssFonts: ['Times New Roman', 'CustomFansubFont', 'UnknownFont'],
    resolvedAvailableFonts: {
      'times new roman': 'http://127.0.0.1:18652/fonts/NotoSerif-Regular.ttf',
      'customfansubfont': 'http://127.0.0.1:18652/fonts/NotoSans-Bold.ttf',
    },
    defaultFontUrl: 'http://127.0.0.1:18652/ass/default.woff2',
    extraFontUrls: ['http://127.0.0.1:18652/fonts/NotoSansJP-Regular.ttf'],
  });

  // Extracted MKV font overrides generic fallback
  assert.equal(
    cfg.availableFonts['times new roman'],
    'http://127.0.0.1:18652/ass-font?path=%2Ftmp%2FTimes_New_Roman_12.ttf&token=abc',
  );
  assert.equal(cfg.availableFonts['liberation sans'], 'http://127.0.0.1:18652/ass/default.woff2');
  assert.deepEqual(cfg.unmappedFonts, ['UnknownFont']);
  assert.equal(cfg.mappedCount, 2);
  // Deduplicated URLs
  assert.equal(new Set(cfg.fonts).size, cfg.fonts.length);
  assert.ok(cfg.fonts.includes('http://127.0.0.1:18652/ass/default.woff2'));
});

test('AudioSwitchState state machine enforces freeze hold, seek alignment, and stale sequence safety', () => {
  const seq = 7;
  let state = beginAudioSwitch(seq, 54.4, true);
  assert.equal(shouldHoldFreezeForAudioSwitch(state), true);

  // Stale IPC reply for an earlier sequence must be ignored
  const staleDecision = applyAudioSwitchReply(state, 6, { audioUrl: 'http://127.0.0.1:1/old.m4a', currentTime: 54.4, instant: true }, 54.4);
  assert.equal(staleDecision.action, 'ignore');

  // Matching instant split-audio reply avoids redundant video seek when already within 0.25s
  const instantReply = applyAudioSwitchReply(state, seq, {
    streamUrl: 'http://127.0.0.1:1/video.mp4',
    audioUrl: 'http://127.0.0.1:1/local-audio?track=2',
    currentTime: 54.4,
    instant: true,
  }, 54.42);
  assert.equal(instantReply.action, 'load-separate-audio');
  if (instantReply.action === 'load-separate-audio') {
    assert.equal(instantReply.needsVideoSeek, false);
    state = instantReply.state;
  }

  // Video firing canplay while audio loads must NOT drop freeze frame
  assert.equal(shouldHoldFreezeForAudioSwitch(state), true);

  // Audio readyState 0 -> wait
  assert.deepEqual(evaluateAudioSwitchReadiness(state, { readyState: 0, seeking: false, currentTime: 0 }), { decision: 'wait' });

  // Audio metadata loaded at 0s -> must seek to targetTime (54.4)
  assert.deepEqual(evaluateAudioSwitchReadiness(state, { readyState: 1, seeking: false, currentTime: 0 }), {
    decision: 'seek-audio',
    targetTime: 54.4,
  });

  // Audio arrived near targetTime but still seeking / readyState < 3 -> wait
  assert.deepEqual(evaluateAudioSwitchReadiness(state, { readyState: 4, seeking: true, currentTime: 54.38 }), { decision: 'wait' });
  assert.deepEqual(evaluateAudioSwitchReadiness(state, { readyState: 2, seeking: false, currentTime: 54.38 }), { decision: 'wait' });

  // Audio aligned & buffered (readyState >= 3, not seeking) -> ready to unfreeze & auto-resume
  assert.deepEqual(evaluateAudioSwitchReadiness(state, { readyState: 3, seeking: false, currentTime: 54.39 }), {
    decision: 'ready',
    targetTime: 54.4,
    resumeAfter: true,
  });

  state = finishAudioSwitch(seq);
  assert.equal(shouldHoldFreezeForAudioSwitch(state), false);
});

test('AudioSwitchState handles restore-primary reply cleanly', () => {
  const state = beginAudioSwitch(2, 120.5, false);
  const decision = applyAudioSwitchReply(state, 2, {
    streamUrl: 'http://127.0.0.1:1/video.mkv',
    audioUrl: null,
    currentTime: 120.5,
    instant: true,
  }, 120.5);

  assert.equal(decision.action, 'restore-primary');
  if (decision.action === 'restore-primary') {
    assert.equal(decision.needsVideoSeek, false);
    assert.equal(decision.resumeAfter, false);
  }
  assert.equal(createAudioSwitchState(2).phase, 'idle');
});

test('resolveLocalQualitySwitch swaps proxied quality in-place, preserves seekTime, and never sends fetch-online-video', () => {
  const plan = resolveLocalQualitySwitch({
    option: {
      label: '720p (MP4)',
      baseLabel: '720p',
      height: 720,
      value: 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.invalid%2F720.mp4&rid=2',
      originalValue: 'https://cdn.invalid/get_file/7/hash/720.mp4/?v-acctoken=tok2',
      sourcePageUrl: 'https://site.invalid/videos/95900/',
      proxyRouteId: '2',
      isProtected: true,
      isSigned: true,
    },
    currentVideoSrc: 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.invalid%2F1080.mp4&rid=1',
    currentAudioSrc: null,
    currentTime: 42.5,
    variantsForLabel: ['http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.invalid%2F720.mp4&rid=2'],
  });

  assert.equal(plan.action, 'swap-local');
  if (plan.action === 'swap-local') {
    assert.equal(plan.seekTime, 42.5);
    assert.equal(plan.nextValue, 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.invalid%2F720.mp4&rid=2');
    assert.deepEqual(plan.filteredRetryUrls, []);
    assert.equal(plan.activeMeta.sourcePageUrl, 'https://site.invalid/videos/95900/');
    assert.equal(plan.activeMeta.height, 720);
    assert.equal(plan.activeMeta.isProtected, true);
  }
});

test('shouldAttemptProtectedRefresh allows at most one refresh per failed protected URL', () => {
  const attempted = new Set<string>();
  const url = 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.invalid%2F720.mp4&rid=2';
  const meta = {
    sourcePageUrl: 'https://site.invalid/videos/95900/',
    label: '720p',
    height: 720,
    originalValue: 'https://cdn.invalid/720.mp4',
    originalUrl: 'https://cdn.invalid/720.mp4',
    resolvedUrl: 'https://cdn.invalid/720.mp4',
    proxyRouteId: '2',
    isProtected: true,
    isSigned: true,
    value: url,
  };

  assert.equal(shouldAttemptProtectedRefresh({ failedUrl: url, meta, attemptedUrls: attempted }), true);
  attempted.add(url);
  assert.equal(shouldAttemptProtectedRefresh({ failedUrl: url, meta, attemptedUrls: attempted }), false);
  assert.equal(shouldAttemptProtectedRefresh({ failedUrl: url, meta: { ...meta, sourcePageUrl: '' }, attemptedUrls: new Set() }), false);
});

test('HLS mux playback helpers prevent double-load aborts, premature near-end stops, and false live flags', () => {
  const muxUrl = 'http://127.0.0.1:18652/proxy-hls-mux?video=https%3A%2F%2Fa.invalid%2Fv.m3u8&audio=https%3A%2F%2Fa.invalid%2Fa.m3u8&format=mp4';
  assert.equal(isHlsMuxStreamUrl(muxUrl), true);
  assert.equal(isHlsMuxStreamUrl('http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fa.invalid%2Fv.mp4'), false);
  assert.match(withHlsMuxStartTime(muxUrl, 42.5), /ss=42\.50/);

  // Already loading exact same URL -> do not call load() again (would kill ffmpeg pipe)
  assert.equal(shouldLoadNativeVideoSrc({ currentSrcAttr: muxUrl, nextSrc: muxUrl, networkState: 2 }), false);
  assert.equal(shouldLoadNativeVideoSrc({ currentSrcAttr: muxUrl, nextSrc: muxUrl, networkState: 1 }), false);
  // Empty network state, different URL, or after Shaka teardown -> must load
  assert.equal(shouldLoadNativeVideoSrc({ currentSrcAttr: muxUrl, nextSrc: muxUrl, networkState: 0 }), true);
  assert.equal(shouldLoadNativeVideoSrc({ currentSrcAttr: null, nextSrc: muxUrl, networkState: 2 }), true);
  assert.equal(shouldLoadNativeVideoSrc({ currentSrcAttr: muxUrl, nextSrc: muxUrl, networkState: 2, waitedForShaka: true }), true);

  // Near-end watchdog must NOT fire prematurely on chunked mux/remux pipes
  assert.equal(shouldTriggerNearEndWatchdog({
    srcUrl: muxUrl, isRemoteRemux: false, duration: 2.0, currentTime: 1.9, paused: false, hasEndedTriggered: false,
  }), false);
  assert.equal(shouldTriggerNearEndWatchdog({
    srcUrl: 'http://127.0.0.1:18652/proxy-remux?url=x', isRemoteRemux: true, duration: 2.0, currentTime: 1.9, paused: false, hasEndedTriggered: false,
  }), false);
  // Still fires for regular finished-duration MP4
  assert.equal(shouldTriggerNearEndWatchdog({
    srcUrl: 'https://cdn.invalid/video.mp4', isRemoteRemux: false, duration: 100, currentTime: 99.8, paused: false, hasEndedTriggered: false,
  }), true);

  // Transient Infinity duration on /proxy-hls-mux must NOT mark stream as live
  assert.equal(shouldMarkStreamAsLive({ srcUrl: muxUrl, isRemoteRemux: false, duration: Infinity }), false);
  assert.equal(shouldMarkStreamAsLive({ srcUrl: 'https://cdn.invalid/live.m3u8', isRemoteRemux: false, duration: Infinity }), true);

  // Start offset parsing and mux identity key ignore transient ss/rid/arid/vrid params
  assert.equal(getHlsMuxStartOffset(muxUrl), 0);
  assert.equal(getHlsMuxStartOffset(`${muxUrl}&ss=27.35`), 27.35);
  assert.equal(getHlsMuxStartOffset(`${muxUrl}&ss=-5`), 0);
  assert.equal(getHlsMuxStartOffset(`${muxUrl}&ss=abc`), 0);
  assert.equal(getHlsMuxStartOffset('https://cdn.invalid/video.mp4?ss=12'), 0);

  const muxBaseKey = getHlsMuxIdentityKey(`${muxUrl}&rid=r1&arid=a1`);
  const muxSeekKey = getHlsMuxIdentityKey(`${muxUrl}&rid=r2&arid=a2&vrid=v9&ss=42.50`);
  const muxOtherQualityKey = getHlsMuxIdentityKey(muxUrl.replace('v.m3u8', '720.m3u8'));
  const muxOtherFormatKey = getHlsMuxIdentityKey(muxUrl.replace('format=mp4', 'format=matroska'));
  assert.ok(muxBaseKey);
  assert.equal(muxSeekKey, muxBaseKey);
  assert.notEqual(muxOtherQualityKey, muxBaseKey);
  assert.notEqual(muxOtherFormatKey, muxBaseKey);
  assert.equal(getHlsMuxIdentityKey('http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fa.invalid%2Fv.m3u8'), null);
});


