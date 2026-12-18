'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const {
  createPathAccessGuard,
  isInsideDir,
  TEXT_READ_EXTENSIONS,
  MEDIA_EXTENSIONS,
  FONT_EXTENSIONS,
} = require('./path-access-guard.cjs');

const {
  createPreloadApi,
  ALLOWED_INVOKE_CHANNELS,
  ALLOWED_SEND_CHANNELS,
  ALLOWED_LISTEN_CHANNELS,
} = require('./preload.cjs');

const {
  registerEncoderIPC,
} = require('./aether-media-encoder.cjs');

const {
  resolveStaticBundledAsset,
} = require('./media-proxy-helpers.cjs');

const {
  createPickerPathStore,
  inferPickerKey,
} = require('./picker-paths.cjs');

const {
  stripUnsafeResponseHeaders,
} = require('./proxy/manifest-rewriter.cjs');

test('PathAccessGuard: token generation and constant-time verification', () => {
  const guard = createPathAccessGuard();
  const token = guard.getMediaAccessToken();
  assert.ok(token && typeof token === 'string' && token.length >= 32);
  assert.equal(guard.verifyMediaAccessToken(token), true);
  assert.equal(guard.verifyMediaAccessToken('invalid-token'), false);
  assert.equal(guard.verifyMediaAccessToken(''), false);
  assert.equal(guard.verifyMediaAccessToken(null), false);
});

test('PathAccessGuard: directory containment & traversal guards', () => {
  const tmpBase = path.join(os.tmpdir(), 'aether-guard-test-' + Date.now());
  const insideDir = path.join(tmpBase, 'safe');
  const insideFile = path.join(insideDir, 'media.mp4');
  const outsideFile = path.join(tmpBase, 'outside.txt');

  assert.equal(isInsideDir(insideFile, insideDir), true);
  assert.equal(isInsideDir(outsideFile, insideDir), false);
  assert.equal(isInsideDir(path.join(insideDir, '..', 'outside.txt'), insideDir), false);
  assert.equal(isInsideDir('/etc/passwd', insideDir), false);
  assert.equal(isInsideDir(null, insideDir), false);
});

test('PathAccessGuard: file and directory authorization workflow', () => {
  const guard = createPathAccessGuard();
  const testDir = path.join(os.tmpdir(), 'aether-test-dir-' + Date.now());
  const testFile = path.join(testDir, 'sample.mkv');
  const subFile = path.join(testDir, 'subtitles.srt');
  const unauthorizedFile = path.join(os.tmpdir(), 'other-' + Date.now(), 'secret.mp4');

  // Initially unauthorized
  assert.equal(guard.isFileAuthorized(testFile), false);
  assert.equal(guard.isFileAuthorized(unauthorizedFile), false);

  // Authorize single file
  const authorized = guard.authorizeFile(testFile);
  assert.equal(authorized, path.resolve(testFile));
  assert.equal(guard.isFileAuthorized(testFile), true);
  assert.equal(guard.isFileAuthorized(subFile), false);

  // Authorize directory
  guard.authorizeDirectory(testDir);
  assert.equal(guard.isDirectoryAuthorized(testDir), true);
  assert.equal(guard.isFileAuthorized(subFile), true);
  assert.equal(guard.isFileAuthorized(unauthorizedFile), false);

  // Text extension checking
  const m3uFile = path.join(testDir, 'channels.m3u');
  const m3u8File = path.join(testDir, 'channels.m3u8');
  assert.equal(guard.isFileAuthorized(subFile, { allowedExts: TEXT_READ_EXTENSIONS }), true);
  assert.equal(guard.isFileAuthorized(m3uFile, { allowedExts: TEXT_READ_EXTENSIONS }), true);
  assert.equal(guard.isFileAuthorized(m3u8File, { allowedExts: TEXT_READ_EXTENSIONS }), true);
  assert.equal(guard.isFileAuthorized(testFile, { allowedExts: TEXT_READ_EXTENSIONS }), false);
});

test('PathAccessGuard: output directory separation', () => {
  const guard = createPathAccessGuard();
  const readDir = path.join(os.tmpdir(), 'read-only-' + Date.now());
  const writeDir = path.join(os.tmpdir(), 'write-out-' + Date.now());

  guard.authorizeDirectory(readDir, { outputDir: false });
  guard.authorizeDirectory(writeDir, { outputDir: true });

  assert.equal(guard.isDirectoryAuthorized(readDir), true);
  assert.equal(guard.isOutputDirectoryAuthorized(readDir), false);

  assert.equal(guard.isDirectoryAuthorized(writeDir), true);
  assert.equal(guard.isOutputDirectoryAuthorized(writeDir), true);
});

test('Preload Context Bridge: channel allowlisting and event stripping', async () => {
  const mockCalls = {
    invoked: [],
    sent: [],
    listeners: new Map(),
  };

  const mockIpc = {
    invoke: async (channel, ...args) => {
      mockCalls.invoked.push({ channel, args });
      return { ok: true, channel };
    },
    send: (channel, ...args) => {
      mockCalls.sent.push({ channel, args });
    },
    on: (channel, handler) => {
      mockCalls.listeners.set(channel, handler);
    },
    once: (channel, handler) => {
      mockCalls.listeners.set(channel, handler);
    },
    removeListener: (channel, handler) => {
      if (mockCalls.listeners.get(channel) === handler) {
        mockCalls.listeners.delete(channel);
      }
    },
    removeAllListeners: (channel) => {
      if (channel) mockCalls.listeners.delete(channel);
      else mockCalls.listeners.clear();
    },
  };

  const mockWebUtils = {
    getPathForFile: (file) => file && file.mockPath ? file.mockPath : '',
  };

  const preloadApi = createPreloadApi({
    ipcRenderer: mockIpc,
    webUtils: mockWebUtils,
  });

  // Verify frozen
  assert.ok(Object.isFrozen(preloadApi));
  assert.ok(Object.isFrozen(preloadApi.ipcRenderer));

  // Allowed invoke passes
  const res = await preloadApi.ipcRenderer.invoke('dialog:openFile', { properties: ['openFile'] });
  assert.deepEqual(res, { ok: true, channel: 'dialog:openFile' });

  // Disallowed invoke throws
  await assert.rejects(
    async () => {
      await preloadApi.ipcRenderer.invoke('unauthorized-channel-123');
    },
    /Unauthorized IPC invoke channel/
  );

  // Allowed send passes
  preloadApi.ipcRenderer.send('window-minimize');
  assert.equal(mockCalls.sent.length, 1);
  assert.equal(mockCalls.sent[0].channel, 'window-minimize');

  // Disallowed send blocked
  preloadApi.ipcRenderer.send('dangerous-internal-channel');
  assert.equal(mockCalls.sent.length, 1); // Not incremented

  // Listener event stripping
  let receivedEvent = 'not-called';
  let receivedData = null;
  const unlisten = preloadApi.ipcRenderer.on('media-stream-ready', (event, data) => {
    receivedEvent = event;
    receivedData = data;
  });

  const registeredHandler = mockCalls.listeners.get('media-stream-ready');
  assert.ok(typeof registeredHandler === 'function');

  // Electron passes internal event as 1st arg
  registeredHandler({ senderId: 99, internalToken: 'secret' }, { streamUrl: 'http://test' });
  assert.equal(receivedEvent, undefined); // Stripped!
  assert.deepEqual(receivedData, { streamUrl: 'http://test' });

  // Unlisten removes listener
  unlisten();
  assert.equal(mockCalls.listeners.has('media-stream-ready'), false);

  // removeAllListeners removes listeners
  let dummyCalled = false;
  preloadApi.ipcRenderer.on('media-proxy-ready', () => { dummyCalled = true; });
  assert.ok(mockCalls.listeners.has('media-proxy-ready'));
  preloadApi.ipcRenderer.removeAllListeners('media-proxy-ready');

  // once listener
  let onceData = null;
  preloadApi.ipcRenderer.once('custom-pip-state', (_e, state) => { onceData = state; });
  const onceHandler = mockCalls.listeners.get('custom-pip-state');
  assert.ok(typeof onceHandler === 'function');
  onceHandler({}, true);
  assert.equal(onceData, true);

  // Verify newly added channels are permitted
  for (const ch of ['custom-pip-state', 'media-proxy-ready', 'media-transcoded', 'transcode-error', 'stream-quality-refreshed', 'stream-quality-refresh-error']) {
    assert.ok(ALLOWED_LISTEN_CHANNELS.has(ch), `Expected ${ch} in ALLOWED_LISTEN_CHANNELS`);
  }
  assert.ok(ALLOWED_SEND_CHANNELS.has('refresh-stream-quality'));

  // getPathForFile delegates
  assert.equal(preloadApi.getPathForFile({ mockPath: '/videos/test.mp4' }), '/videos/test.mp4');
});

test('Media Encoder: IPC path authorization enforcement', async () => {
  const guard = createPathAccessGuard();
  const testInput = path.join(os.tmpdir(), 'encoder-in-' + Date.now() + '.mp4');
  const testOutDir = path.join(os.tmpdir(), 'encoder-out-' + Date.now());
  const testOutFile = path.join(testOutDir, 'converted.mp4');

  // Create temporary dummy files
  fs.mkdirSync(testOutDir, { recursive: true });
  fs.writeFileSync(testInput, 'dummy content');

  const registeredHandlers = new Map();
  const registeredListeners = new Map();

  const mockIpcMain = {
    handle: (channel, fn) => registeredHandlers.set(channel, fn),
    on: (channel, fn) => registeredListeners.set(channel, fn),
  };

  registerEncoderIPC(mockIpcMain, () => null, { pathAccessGuard: guard });

  // 1. Probe unauthorized file should throw
  const probeHandler = registeredHandlers.get('converter:probe');
  assert.ok(typeof probeHandler === 'function');
  await assert.rejects(
    async () => {
      await probeHandler({}, testInput);
    },
    /Access to the specified media file is not authorized/
  );

  // Authorize file and re-probe -> passes authorization check (may fail at ffprobe spawn if mock, but won't reject with unauthorized)
  guard.authorizeFile(testInput);
  try {
    await probeHandler({}, testInput);
  } catch (err) {
    assert.doesNotMatch(err.message, /not authorized/);
  }

  // 2. Start converter with unauthorized output dir
  const startHandler = registeredListeners.get('converter:start');
  assert.ok(typeof startHandler === 'function');

  let sentError = null;
  const mockEvent = {
    sender: {
      isDestroyed: () => false,
      send: (ch, data) => {
        if (ch === 'converter:job-error') sentError = data;
      },
    },
  };

  startHandler(mockEvent, {
    id: 'job-1',
    inputPath: testInput,
    outputPath: testOutFile,
  });

  assert.ok(sentError && sentError.error.includes('Output directory is not authorized'));

  // Authorize output dir
  guard.authorizeDirectory(testOutDir, { outputDir: true });
  sentError = null;

  startHandler(mockEvent, {
    id: 'job-2',
    inputPath: testInput,
    outputPath: testOutFile,
  });

  // Now it proceeds past authorization check (may fail on missing ffmpeg args or probe validation, but NOT output dir authorization)
  if (sentError) {
    assert.doesNotMatch(sentError.error, /Output directory is not authorized/);
  }

  // Cleanup
  try { fs.unlinkSync(testInput); } catch {}
  try { fs.rmdirSync(testOutDir); } catch {}
});

test('BrowserWindow & Navigation Security: main process static configuration verification', () => {
  const mainProcessCode = fs.readFileSync(path.join(__dirname, 'aether-electron-main.cjs'), 'utf8');

  // Verify webPreferences security configuration
  assert.match(mainProcessCode, /preload:\s*path\.join\(__dirname,\s*['"]preload\.cjs['"]\)/);
  assert.match(mainProcessCode, /nodeIntegration:\s*false/);
  assert.match(mainProcessCode, /contextIsolation:\s*true/);
  assert.match(mainProcessCode, /webSecurity:\s*true/);
  assert.match(mainProcessCode, /sandbox:\s*true/);

  // Verify navigation guards and popup blockers
  assert.match(mainProcessCode, /webContents\.on\(['"]will-navigate['"]/);
  assert.match(mainProcessCode, /webContents\.setWindowOpenHandler/);
  assert.match(mainProcessCode, /shell\.openExternal/);

  // Verify media server token and authorization checks on /local-media and /ass-font
  const mediaProxyCode = fs.readFileSync(path.join(__dirname, 'proxy', 'media-proxy-server.cjs'), 'utf8');
  assert.match(mediaProxyCode, /pathAccessGuard\.verifyMediaAccessToken/);
  assert.match(mediaProxyCode, /pathAccessGuard\.isFileAuthorized/);
  assert.match(mediaProxyCode, /pathAccessGuard\.resolveAuthorizedSystemFont/);
});

test('PathAccessGuard: font lookup sanitization and system fonts resolution', () => {
  const guard = createPathAccessGuard();

  // Traversal in font lookup is blocked
  assert.equal(guard.resolveAuthorizedSystemFont('../../etc/passwd'), null);
  assert.equal(guard.resolveAuthorizedSystemFont('../../../windows/win.ini'), null);
  assert.equal(guard.resolveAuthorizedSystemFont(''), null);
  assert.equal(guard.resolveAuthorizedSystemFont(null), null);

  // If common system fonts exist in OS, it resolves them safely
  const candidate = process.platform === 'win32' ? 'arial.ttf' : (process.platform === 'darwin' ? 'Helvetica.ttc' : 'DejaVuSans.ttf');
  const resolved = guard.resolveAuthorizedSystemFont(candidate);
  if (resolved) {
    assert.ok(resolved.filePath);
    assert.ok(resolved.fileName);
    assert.equal(guard.isFileAuthorized(resolved.filePath), true);
  }
});

test('Static Bundled Assets: confinement, extension allowlist, and directory fallback', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-static-assets-'));
  const primaryDir = path.join(tmpRoot, 'primary');
  const fallbackDir = path.join(tmpRoot, 'fallback');
  fs.mkdirSync(primaryDir, { recursive: true });
  fs.mkdirSync(fallbackDir, { recursive: true });

  const workerFile = path.join(primaryDir, 'jassub-worker.js');
  const wasmFile = path.join(fallbackDir, 'jassub-wasm-worker-modern.wasm');
  const disallowedFile = path.join(primaryDir, 'secret.txt');
  fs.writeFileSync(workerFile, 'console.log("ok");');
  fs.writeFileSync(wasmFile, Buffer.from([0x00, 0x61, 0x73, 0x6d]));
  fs.writeFileSync(disallowedFile, 'nope');

  assert.equal(
    resolveStaticBundledAsset({
      reqPathname: '/ass/jassub-worker.js',
      routePrefix: '/ass/',
      candidateDirs: [primaryDir, fallbackDir],
    }),
    workerFile,
  );

  assert.equal(
    resolveStaticBundledAsset({
      reqPathname: '/ass/jassub-wasm-worker-modern.wasm',
      routePrefix: '/ass/',
      candidateDirs: [primaryDir, fallbackDir],
    }),
    wasmFile,
  );

  // Reject path traversal
  assert.equal(
    resolveStaticBundledAsset({
      reqPathname: '/ass/%2e%2e/fallback/jassub-wasm-worker-modern.wasm',
      routePrefix: '/ass/',
      candidateDirs: [primaryDir, fallbackDir],
    }),
    null,
  );

  // Reject non-allowlisted extension
  assert.equal(
    resolveStaticBundledAsset({
      reqPathname: '/ass/secret.txt',
      routePrefix: '/ass/',
      candidateDirs: [primaryDir, fallbackDir],
    }),
    null,
  );

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('PickerPaths: saves last picked folder across store instances and handles missing dirs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-picker-paths-'));
  const mediaDir = path.join(tmpRoot, 'movies');
  const subDir = path.join(tmpRoot, 'movies', 'subs');
  const dlDir = path.join(tmpRoot, 'downloads');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(dlDir, { recursive: true });

  const mediaFile = path.join(mediaDir, 'episode01.mkv');
  const subFile = path.join(subDir, 'episode01.ass');
  fs.writeFileSync(mediaFile, 'video');
  fs.writeFileSync(subFile, '[Script Info]');

  const storeFile = path.join(tmpRoot, 'userData', 'aether_picker_paths.json');
  const storeA = createPickerPathStore({ storePath: storeFile });

  assert.equal(storeA.getDefaultPath('media'), undefined);
  assert.equal(storeA.recordSelection('media', mediaFile), path.resolve(mediaDir));
  assert.equal(storeA.getDefaultPath('media'), path.resolve(mediaDir));
  // Unset picker keys inherit lastDir by default
  assert.equal(storeA.getDefaultPath('subtitle'), path.resolve(mediaDir));
  // Explicit directory pickers with fallbackToLast: false stay isolated
  assert.equal(storeA.getDefaultPath('downloadFolder', { fallbackToLast: false, fallbackDir: dlDir }), path.resolve(dlDir));

  // New store instance reads persisted disk state
  const storeB = createPickerPathStore({ storePath: storeFile });
  assert.equal(storeB.getDefaultPath('media'), path.resolve(mediaDir));
  assert.equal(storeB.recordSelection('subtitle', subFile), path.resolve(subDir));
  assert.equal(storeB.getDefaultPath('subtitle'), path.resolve(subDir));
  assert.equal(storeB.getDefaultPath('media'), path.resolve(mediaDir));

  // Deleted subdirectory gracefully falls back to nearest existing parent
  fs.rmSync(subDir, { recursive: true, force: true });
  assert.equal(storeB.getDefaultPath('subtitle'), path.resolve(mediaDir));

  // inferPickerKey classifies dialogs cleanly
  assert.equal(inferPickerKey({ pickerKey: 'custom' }), 'custom');
  assert.equal(inferPickerKey({ title: 'Select Subtitle File' }), 'subtitle');
  assert.equal(inferPickerKey({ title: 'Open Playlist' }), 'playlist');
  assert.equal(inferPickerKey({ title: 'Select Media File' }), 'media');

  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('Main Process Header Hook: stripUnsafeResponseHeaders is imported and strips unsafe headers case-insensitively', () => {
  const mainProcessCode = fs.readFileSync(path.join(__dirname, 'aether-electron-main.cjs'), 'utf8');
  assert.match(
    mainProcessCode,
    /const\s*\{[\s\S]*?\bstripUnsafeResponseHeaders\b[\s\S]*?\}\s*=\s*require\(['"]\.\/proxy\/manifest-rewriter\.cjs['"]\)/,
    'stripUnsafeResponseHeaders must be imported from ./proxy/manifest-rewriter.cjs in aether-electron-main.cjs'
  );
  assert.match(mainProcessCode, /stripUnsafeResponseHeaders\(responseHeaders\)/);

  const sampleHeaders = {
    'content-type': ['video/mp4'],
    'x-frame-options': ['DENY'],
    'Content-Security-Policy': ["default-src 'none'"],
    'Cross-Origin-Resource-Policy': ['same-origin'],
    'cross-origin-embedder-policy': ['require-corp'],
    'Cross-Origin-Opener-Policy': ['same-origin'],
    'content-disposition': ['attachment; filename="video.mp4"'],
  };
  stripUnsafeResponseHeaders(sampleHeaders);
  assert.deepEqual(sampleHeaders, {
    'content-type': ['video/mp4'],
  });
});

test('TLS Policy: classifies Chromium/Node cert errors, debounces alerts, and supports fallbackWebContents', () => {
  const tlsPolicy = require('./tls-policy.cjs');
  tlsPolicy.clearAllowedHosts();

  assert.equal(tlsPolicy.isChromiumCertificateError('Error: net::ERR_CERT_DATE_INVALID'), true);
  assert.equal(tlsPolicy.isChromiumCertificateError('Error: net::ERR_CERT_AUTHORITY_INVALID'), true);
  assert.equal(tlsPolicy.isChromiumCertificateError('Error: net::ERR_SSL_PROTOCOL_ERROR'), false);

  assert.equal(tlsPolicy.isNodeCertificateError({ code: 'CERT_HAS_EXPIRED' }), true);
  assert.equal(tlsPolicy.isNodeCertificateError({ code: 'EPROTO' }), false);

  const sentEvents = [];
  const mockWc = {
    isDestroyed: () => false,
    send: (ch, payload) => sentEvents.push({ ch, payload }),
  };

  let preventCalled = 0;
  let allowResult = null;
  tlsPolicy.handleElectronCertificateError({
    event: { preventDefault: () => { preventCalled += 1; } },
    webContents: null,
    fallbackWebContents: () => mockWc,
    url: 'https://expired.example.test/live.m3u8',
    error: 'ERR_CERT_DATE_INVALID',
    certificate: { fingerprint: 'sha256/abc=', issuerName: 'Test CA' },
    callback: (allowed) => { allowResult = allowed; },
  });
  assert.equal(allowResult, false);
  assert.equal(preventCalled, 0);
  assert.equal(sentEvents.length, 1);
  assert.equal(sentEvents[0].ch, 'tls-certificate-rejected');
  assert.equal(sentEvents[0].payload.host, 'expired.example.test');
  assert.equal(sentEvents[0].payload.fingerprint, 'sha256/abc=');

  // Rapid repeat for same host within debounce window is suppressed
  tlsPolicy.emitCertificateRejected({
    webContents: mockWc,
    url: 'https://expired.example.test/seg-1.ts',
    error: 'ERR_CERT_DATE_INVALID',
    now: Date.now(),
  });
  assert.equal(sentEvents.length, 1);

  // Once host is allowed with matching fingerprint, certificate-error approves it
  tlsPolicy.allowHost('expired.example.test', 'sha256/abc=');
  tlsPolicy.handleElectronCertificateError({
    event: { preventDefault: () => { preventCalled += 1; } },
    webContents: null,
    fallbackWebContents: () => mockWc,
    url: 'https://expired.example.test/live.m3u8',
    error: 'ERR_CERT_DATE_INVALID',
    certificate: { fingerprint: 'sha256/abc=' },
    callback: (allowed) => { allowResult = allowed; },
  });
  assert.equal(allowResult, true);
  assert.equal(preventCalled, 1);

  tlsPolicy.clearAllowedHosts();
});
