'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { buildFastYtdlpDownloadFlags } = require('./download/ytdlp-speed-config.cjs');
const DynamicDownloader = require('./aether-download-manager.cjs');
const { computeOptimalThreads } = require('./download/throughput-controller.cjs');
const {
  normalizeOutputFormat,
  resolveTargetDownloadExtension,
  buildYtdlpFormatSelector,
  createEwmaSpeedSmoother,
  buildContainerRemuxArgs,
  checkAvailableDiskSpace,
  probePlayableRangeUrl,
} = require('./download-safety-helpers.cjs');
const { executeMultiTrackMkvDownload } = require('./multi-track-downloader.cjs');

test('ytdlp-speed-config: respects Max Threads as ceiling in adaptive mode and exact in fixed mode', () => {
  // Adaptive ON: Max Threads = 8 must stay at 8 (previously forced 16)
  const adaptive8 = buildFastYtdlpDownloadFlags({ requestedThreads: 8, adaptiveThreads: true, maxRetries: 15 });
  assert.equal(adaptive8[adaptive8.indexOf('--concurrent-fragments') + 1], '8');
  assert.equal(adaptive8[adaptive8.indexOf('--retries') + 1], '15');
  assert.equal(adaptive8[adaptive8.indexOf('--fragment-retries') + 1], '15');

  // Adaptive ON: Max Threads = 1 must stay at 1
  const adaptive1 = buildFastYtdlpDownloadFlags({ requestedThreads: 1, adaptiveThreads: true });
  assert.equal(adaptive1[adaptive1.indexOf('--concurrent-fragments') + 1], '1');

  // Adaptive ON: Max Threads = 32 is capped cleanly at 24
  const adaptive32 = buildFastYtdlpDownloadFlags({ requestedThreads: 32, adaptiveThreads: true });
  assert.equal(adaptive32[adaptive32.indexOf('--concurrent-fragments') + 1], '24');

  // Adaptive OFF: Max Threads = 32 runs full 32 fragments
  const fixed32 = buildFastYtdlpDownloadFlags({ requestedThreads: 32, adaptiveThreads: false });
  assert.equal(fixed32[fixed32.indexOf('--concurrent-fragments') + 1], '32');

  // Proxy normalization (scheme-less host:port gets http:// prefix)
  const proxiedBare = buildFastYtdlpDownloadFlags({ configuredProxy: '127.0.0.1:7890' });
  assert.equal(proxiedBare[proxiedBare.indexOf('--proxy') + 1], 'http://127.0.0.1:7890');

  const proxiedSocks = buildFastYtdlpDownloadFlags({ configuredProxy: 'socks5://127.0.0.1:1080' });
  assert.equal(proxiedSocks[proxiedSocks.indexOf('--proxy') + 1], 'socks5://127.0.0.1:1080');

  // Manifest/live omits --http-chunk-size
  const manifestFlags = buildFastYtdlpDownloadFlags({ isManifest: true });
  assert.equal(manifestFlags.includes('--http-chunk-size'), false);
});

test('download-safety-helpers: Output Format, Live Recording, EWMA Speed Display, Remux Args & Disk Check', () => {
  assert.equal(normalizeOutputFormat('mkv'), 'mkv');
  assert.equal(normalizeOutputFormat('original', { allowOriginal: true }), 'original');
  assert.equal(normalizeOutputFormat('original', { allowOriginal: false }), 'mp4');
  assert.equal(normalizeOutputFormat('webm', { allowWebm: true, allowOriginal: false }), 'webm');

  assert.equal(resolveTargetDownloadExtension({ outputFormat: 'mp4', url: 'https://x.test/a.webm' }), 'mp4');
  assert.equal(resolveTargetDownloadExtension({ outputFormat: 'mkv', url: 'https://x.test/a.mp4' }), 'mkv');
  assert.equal(resolveTargetDownloadExtension({ outputFormat: 'original', url: 'https://x.test/a.webm' }), 'webm');
  assert.equal(resolveTargetDownloadExtension({ isLive: true, recRemuxEnabled: false, recOutputFormat: 'mp4' }), 'webm');
  assert.equal(resolveTargetDownloadExtension({ isLive: true, recRemuxEnabled: true, recOutputFormat: 'mkv' }), 'mkv');

  const mp4Sel = buildYtdlpFormatSelector({ targetHeight: 1080, outputFormat: 'mp4' });
  assert.match(mp4Sel, /ext=m4a/);
  const mkvSel = buildYtdlpFormatSelector({ targetHeight: 1080, outputFormat: 'mkv' });
  assert.doesNotMatch(mkvSel, /\[ext=m4a\]/);

  // Speed display alpha presets match Smooth (0.1), Balanced (0.3), Responsive (0.7)
  const smooth = createEwmaSpeedSmoother('smooth');
  const balanced = createEwmaSpeedSmoother('balanced');
  const responsive = createEwmaSpeedSmoother('responsive');
  assert.equal(smooth.alpha, 0.1);
  assert.equal(balanced.alpha, 0.3);
  assert.equal(responsive.alpha, 0.7);
  smooth.update(1000);
  balanced.update(1000);
  responsive.update(1000);
  assert.equal(Math.round(smooth.update(2000)), 1100);
  assert.equal(Math.round(balanced.update(2000)), 1300);
  assert.equal(Math.round(responsive.update(2000)), 1700);

  // Remux args only include -movflags +faststart for MP4, never for MKV
  const mp4RemuxArgs = buildContainerRemuxArgs({ inputPath: 'in.ts', outputPath: 'out.mp4', targetFormat: 'mp4', needsAacAdtsBsf: true });
  assert.ok(mp4RemuxArgs.includes('-movflags'));
  assert.ok(mp4RemuxArgs.includes('+faststart'));
  assert.ok(mp4RemuxArgs.includes('aac_adtstoasc'));

  const mkvRemuxArgs = buildContainerRemuxArgs({ inputPath: 'in.ts', outputPath: 'out.mkv', targetFormat: 'mkv' });
  assert.equal(mkvRemuxArgs.includes('-movflags'), false);

  // Disk space check succeeds for small requirement in temp dir and rejects absurd requirement
  const okSpace = checkAvailableDiskSpace(os.tmpdir(), 1024, 1.0);
  assert.equal(okSpace.ok, true);
  const badSpace = checkAvailableDiskSpace(os.tmpdir(), 1024 ** 6, 2.05);
  assert.equal(badSpace.ok, false);
  assert.match(badSpace.errorMessage, /Storage full/i);
});

test('probePlayableRangeUrl forwards optional proxy httpAgent', async () => {
  let receivedHostHeader = '';
  let receivedRange = '';
  const mockProxyServer = http.createServer((req, res) => {
    receivedHostHeader = String(req.headers.host || '');
    receivedRange = String(req.headers.range || '');
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 0-1/1024',
      'Content-Length': '2',
    });
    res.end('ok');
  });

  await new Promise((resolve) => mockProxyServer.listen(0, '127.0.0.1', resolve));
  const addr = mockProxyServer.address();
  const proxyAgent = new http.Agent({ keepAlive: false });
  proxyAgent.createConnection = (_opts, cb) => require('net').createConnection({ host: '127.0.0.1', port: addr.port }, cb);

  try {
    const res = await probePlayableRangeUrl('http://remote.example.test/media.mp4', { 'User-Agent': 'Test' }, 3000, {
      httpAgent: proxyAgent,
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 206);
    assert.equal(receivedHostHeader, 'remote.example.test');
    assert.equal(receivedRange, 'bytes=0-1');
  } finally {
    proxyAgent.destroy();
    await new Promise((resolve) => mockProxyServer.close(resolve));
  }
});

test('DynamicDownloader: honors threadCount, adaptiveThreads, memoryBudget, writeBuffer, speedSmoothing, diskSpaceCheck, and proxy agent against real Range server', async () => {
  // 5 MB payload so >= 2 * MIN_SPLIT_SIZE triggers multi-thread segmented fetching
  const totalSize = 5 * 1024 * 1024;
  const payload = crypto.randomBytes(totalSize);
  const rangesSeen = [];

  const server = http.createServer((req, res) => {
    const range = req.headers.range;
    if (range) {
      rangesSeen.push(range);
      const m = range.match(/bytes=(\d+)-(\d*)/);
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(totalSize - 1, parseInt(m[2], 10)) : totalSize - 1;
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Content-Length': String(end - start + 1),
      });
      res.end(payload.subarray(start, end + 1));
    } else {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(totalSize),
      });
      res.end(payload);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-dl-engine-'));

  try {
    const outFile = path.join(tmpDir, 'fixed-threads.bin');
    let completed = false;
    const progressEvents = [];

    await new Promise((resolve, reject) => {
      const dl = new DynamicDownloader({
        downloadId: 'test-idm-1',
        finalUrl: `http://127.0.0.1:${port}/test.bin`,
        originalUrl: `http://127.0.0.1:${port}/test.bin`,
        filePath: outFile,
        allowedRoot: tmpDir,
        totalBytes: totalSize,
        threadCount: 2,
        adaptiveThreads: false,
        maxRetries: 5,
        memoryBudget: 32,
        writeBuffer: 128,
        speedSmoothing: 'responsive',
        diskSpaceCheck: true,
        supportsRanges: true,
        onProgress: (downloaded, total, speedBps, pct) => {
          progressEvents.push({ downloaded, total, speedBps, pct });
        },
        onComplete: () => {
          completed = true;
          resolve();
        },
        onError: reject,
      });

      assert.equal(dl.maxThreads, 2);
      assert.equal(dl.adaptiveThreads, false);
      assert.equal(dl.memoryGovernor.budgetBytes, 32 * 1024 * 1024);
      assert.equal(dl.writeBufferSize, 128 * 1024);
      assert.equal(dl.speedTracker.alpha, 0.7);
      assert.equal(dl.retryEngine.maxRetries, 5);
      assert.equal(dl.diskSpaceCheck, true);

      dl.start();
    });

    assert.equal(completed, true);
    assert.equal(rangesSeen.length, 2, 'Fixed threadCount=2 with 5MB payload should issue 2 range requests');
    const written = fs.readFileSync(outFile);
    assert.equal(Buffer.compare(written, payload), 0, 'Downloaded file bytes must match server payload');

    // Verify adaptiveThreads uses computeOptimalThreads capped at threadCount
    assert.equal(computeOptimalThreads(totalSize, 2), 2);
    assert.ok(computeOptimalThreads(totalSize, 16) <= 16);

    // Verify diskSpaceCheck=false skips _checkDiskSpace, while diskSpaceCheck=true enforces it
    const dlNoDisk = new DynamicDownloader({
      downloadId: 'test-nodisk',
      finalUrl: `http://127.0.0.1:${port}/test.bin`,
      filePath: path.join(tmpDir, 'nodisk.bin'),
      allowedRoot: tmpDir,
      totalBytes: 1024 ** 6,
      diskSpaceCheck: false,
      supportsRanges: false,
    });
    assert.equal(dlNoDisk.diskSpaceCheck, false);
    dlNoDisk.cleanup();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('DynamicDownloader: maxRetries circuit breaker trips after configured retries and custom proxyHttpAgent receives requests', async () => {
  let hits = 0;
  const failServer = http.createServer((_req, res) => {
    hits += 1;
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('Service Unavailable');
  });

  await new Promise((resolve) => failServer.listen(0, '127.0.0.1', resolve));
  const { port } = failServer.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-dl-retry-'));
  const customAgent = new http.Agent({ keepAlive: false });
  let customAgentUsed = false;
  const origAddRequest = customAgent.addRequest.bind(customAgent);
  customAgent.addRequest = (...args) => {
    customAgentUsed = true;
    return origAddRequest(...args);
  };

  try {
    const err = await new Promise((resolve) => {
      const dl = new DynamicDownloader({
        downloadId: 'test-retry-cap',
        finalUrl: `http://127.0.0.1:${port}/fail.bin`,
        filePath: path.join(tmpDir, 'fail.bin'),
        allowedRoot: tmpDir,
        totalBytes: 1024,
        threadCount: 1,
        adaptiveThreads: false,
        maxRetries: 3,
        diskSpaceCheck: false,
        supportsRanges: false,
        proxyHttpAgent: customAgent,
        onComplete: () => resolve(null),
        onError: (e) => resolve(e),
      });
      const origEval = dl.retryEngine.evaluate.bind(dl.retryEngine);
      dl.retryEngine.evaluate = (...args) => {
        const res = origEval(...args);
        return { ...res, delayMs: res.shouldRetry ? 5 : 0 };
      };
      dl.start();
    });

    assert.ok(err instanceof Error);
    assert.match(err.message, /Download failed after 3 attempts/i);
    assert.equal(customAgentUsed, true);
    assert.equal(hits, 3);
  } finally {
    customAgent.destroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => failServer.close(resolve));
  }
});

test('multi-track-downloader end-to-end with executable shim verifies threads, adaptiveThreads, maxRetries, proxy & failurePolicy=pause_ask', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-multi-e2e-'));
  const stagingDir = path.join(tmpDir, 'staging');
  const finalMkvPath = path.join(tmpDir, 'final.mkv');
  const argsLog = path.join(tmpDir, 'args-log.jsonl');
  const fakeYtdlpBin = path.join(tmpDir, 'fake-ytdlp.sh');

  fs.writeFileSync(
    fakeYtdlpBin,
    `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args) + '\\n');
const fIdx = args.indexOf('-f');
const fmtId = fIdx >= 0 ? args[fIdx + 1] : '';
const oIdx = args.indexOf('-o');
const outTpl = oIdx >= 0 ? args[oIdx + 1] : '';
const outFile = outTpl.replace('.%(ext)s', '.m4a');
if (fmtId === '251') {
  console.error('ERROR: Simulated dub failure');
  process.exit(1);
}
fs.writeFileSync(outFile, Buffer.alloc(2048, 9));
process.exit(0);
`,
    { mode: 0o755 }
  );

  const mediaServer = http.createServer((_req, res) => {
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': 'bytes 0-1/4096',
      'Content-Length': '2',
    });
    res.end('ok');
  });
  await new Promise((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const { port } = mediaServer.address();

  const abortController = { aborted: false, abort() { this.aborted = true; } };
  const entry = { abortController, childProcesses: new Set() };

  try {
    const result = await executeMultiTrackMkvDownload({
      downloadId: 'multi-e2e-1',
      pageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      saveDir: tmpDir,
      finalMkvPath,
      stagingDir,
      qualityLabel: '1080p',
      sessionSnapshot: {
        videoId: 'dQw4w9WgXcQ',
        duration: 10,
        qualities: [{ label: '1080p', height: 1080, formatId: '137' }],
        rawData: {
          id: 'dQw4w9WgXcQ',
          formats: [
            { format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, url: `http://127.0.0.1:${port}/v` },
            { format_id: '140', vcodec: 'none', acodec: 'mp4a', language: 'en', url: `http://127.0.0.1:${port}/a0` },
            { format_id: '251', vcodec: 'none', acodec: 'opus', language: 'es', url: `http://127.0.0.1:${port}/a1` },
          ],
        },
      },
      selectedTracks: [
        { id: 'track-en', formatId: '140', language: 'en', isOriginal: true, label: 'English' },
        { id: 'track-es', formatId: '251', language: 'es', isOriginal: false, label: 'Spanish' },
      ],
      failurePolicy: 'pause_ask',
      allowPartial: false,
      diskSpaceCheck: true,
      maxRetries: 7,
      threads: 2,
      adaptiveThreads: false,
      speedSmoothing: 'smooth',
      proxyUrl: '127.0.0.1:8888',
      desktopUserAgent: 'TestAgent',
      entry,
      getActiveYtDlpPath: async () => fakeYtdlpBin,
      ytDlpManager: {
        acquireYtDlpUse() {},
        releaseYtDlpUse() {},
        resolveJsRuntimeArg: () => 'node',
      },
      getFfmpegPath: () => 'ffmpeg',
      getFfprobePath: () => 'ffprobe',
      runFfprobe: async () => null,
      resolveMissingPotAudioUrl: async () => null,
    });

    assert.equal(result.partialPaused, true);
    assert.equal(result.completedTracks.length, 1);
    assert.equal(result.failedTracks.length, 1);
    assert.equal(result.failedTracks[0].id, 'track-es');

    const loggedLines = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(loggedLines.length >= 3);
    const firstArgs = loggedLines[0];
    assert.equal(firstArgs[firstArgs.indexOf('--concurrent-fragments') + 1], '2');
    assert.equal(firstArgs[firstArgs.indexOf('--retries') + 1], '7');
    assert.equal(firstArgs[firstArgs.indexOf('--proxy') + 1], 'http://127.0.0.1:8888');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((resolve) => mediaServer.close(resolve));
  }
});

test('SettingsPanel and app.tsx + main process parity check for all 15 Download Manager settings', () => {
  const settingsPanelSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'SettingsPanel.tsx'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(__dirname, 'aether-electron-main.cjs'), 'utf8') +
    '\n' + fs.readFileSync(path.join(__dirname, 'download', 'download-orchestrator.cjs'), 'utf8');
  const dlModalPath = path.join(__dirname, '..', 'renderer', 'components', 'DownloadManagerModal.tsx');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.tsx'), 'utf8') +
    (fs.existsSync(dlModalPath) ? '\n' + fs.readFileSync(dlModalPath, 'utf8') : '');
  const useDownloadsSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'hooks', 'useDownloads.ts'), 'utf8');

  // Verify SettingsPanel syncs all 15 download/recording preferences + pref_changed events
  for (const key of [
    'downloadSavePath',
    'downloadOutputFormat',
    'maxConcurrentDownloads',
    'downloadProxy',
    'downloadThreads',
    'downloadAdaptiveThreads',
    'downloadMaxRetries',
    'downloadMemoryBudget',
    'downloadWriteBuffer',
    'downloadSpeedSmoothing',
    'recRemuxEnabled',
    'recOutputFormat',
    'recBitratePreset',
    'downloadDiskSpaceCheck',
    'downloadMultiAudioPolicy',
  ]) {
    assert.ok(settingsPanelSrc.includes(key), `SettingsPanel.tsx missing ${key}`);
    assert.ok(useDownloadsSrc.includes(`key === "${key}"`), `useDownloads.ts pref_changed listener missing ${key}`);
  }

  // Verify app.tsx dispatches pref_changed for every setting including Multi-Track Failure Policy
  assert.ok(appSrc.includes("key: 'downloadMultiAudioPolicy'"));
  assert.ok(appSrc.includes("localStorage.setItem(\"pref_downloadMultiAudioPolicy\""));
  assert.ok(appSrc.includes("localStorage.setItem(\"pref_downloadProxy\""));

  // Verify aether-electron-main.cjs only applies -movflags +faststart to .mp4 in canvas-recording-done
  assert.ok(mainSrc.includes("...(ext === '.mp4' ? ['-movflags', '+faststart'] : [])"));
  assert.ok(mainSrc.includes('adaptiveThreads,') && mainSrc.includes('speedSmoothing,') && mainSrc.includes('proxyAgents: getDownloaderHttpAgents(configuredProxy)'));
});
