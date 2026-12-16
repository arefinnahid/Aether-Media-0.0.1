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
