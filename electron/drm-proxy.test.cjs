const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const {
  rewriteDashManifest,
  rewriteM3u8ForProxy,
} = require('./proxy/manifest-rewriter.cjs');
const {
  createMediaProxyServerController,
} = require('./proxy/media-proxy-server.cjs');
const {
  createProxySessionUtils,
} = require('./proxy/proxy-session-utils.cjs');

test('rewriteDashManifest preserves Widevine/PlayReady by default, fixes multi-AdaptationSet hoisting, and decodes &amp;', () => {
  const mpd = `<?xml version="1.0" encoding="utf-8"?>
<MPD type="static">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="Widevine"/>
      <ContentProtection schemeIdUri="urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95" value="PlayReady"/>
      <Representation id="v1">
        <SegmentTemplate initialization="init.mp4?token=1&amp;sig=abc" media="seg-$Number$.m4s?token=1&amp;sig=abc"/>
      </Representation>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="WidevineAudio"/>
      <Representation id="a1">
        <SegmentTemplate initialization="audio-init.mp4" media="audio-$Number$.m4s"/>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

  const preserved = rewriteDashManifest(
    mpd,
    'https://cdn.example.com/dash/manifest.mpd',
    'http://127.0.0.1:18652/proxy?url=',
    'rid42',
    { drmMode: 'preserve' },
  );

  // Preserves both Widevine and PlayReady ContentProtection
  assert.ok(preserved.includes('urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed'));
  assert.ok(preserved.includes('urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95'));
  assert.ok(preserved.includes('WidevineAudio'));

  // Does NOT overwrite first AdaptationSet's ContentProtection with second AdaptationSet's ContentProtection
  const cpMatches = preserved.match(/<ContentProtection\b/g) || [];
  assert.equal(cpMatches.length, 3);
  const firstAsEnd = preserved.indexOf('</AdaptationSet>');
  const firstAsSlice = preserved.slice(0, firstAsEnd);
  assert.ok(firstAsSlice.includes('value="Widevine"'));
  assert.ok(firstAsSlice.includes('value="PlayReady"'));
  assert.ok(!firstAsSlice.includes('WidevineAudio'));

  // Decodes &amp; before URL resolution -> &sig=abc preserved (not &amp;sig=abc double-encoded)
  assert.ok(preserved.includes(encodeURIComponent('https://cdn.example.com/dash/init.mp4?token=1&sig=abc')));
  assert.ok(!preserved.includes(encodeURIComponent('token=1&amp;sig=abc')));

  // ClearKey mode strips Widevine/PlayReady while keeping AdaptationSet structure valid
  const clearKeyOnly = rewriteDashManifest(
    mpd,
    'https://cdn.example.com/dash/manifest.mpd',
    'http://127.0.0.1:18652/proxy?url=',
    'rid42',
    { drmMode: 'clearkey' },
  );
  assert.ok(!clearKeyOnly.includes('edef8ba9-79d6-4ace-a3c8-27dcd51d21ed'));
  assert.ok(!clearKeyOnly.includes('9a04f079-9840-4286-ab92-e65be0885f95'));
});

test('rewriteM3u8ForProxy preserves skd://, data:, urn: key URIs while proxifying HTTP keys and segments', () => {
  const m3u8 = `#EXTM3U
#EXT-X-VERSION:5
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://fairplay-key-id",KEYFORMAT="com.apple.streamingkeydelivery"
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.com/aes.key"
#EXT-X-SESSION-KEY:METHOD=AES-128,URI="data:text/plain;base64,AAAA"
#EXTINF:6.0,
seg1.ts
`;

  const out = rewriteM3u8ForProxy(
    m3u8,
    'https://cdn.example.com/hls/master.m3u8',
    'http://127.0.0.1:18652/proxy?url=',
    'rid99',
  );

  assert.ok(out.includes('URI="skd://fairplay-key-id"'));
  assert.ok(out.includes('URI="data:text/plain;base64,AAAA"'));
  assert.ok(out.includes(encodeURIComponent('https://keys.example.com/aes.key')));
  assert.ok(out.includes(encodeURIComponent('https://cdn.example.com/hls/seg1.ts')));
});

test('pickSafeProxyHeaders and proxy-session-utils propagate DRM license headers and drmMode cleanly', () => {
  const sessionUtils = createProxySessionUtils({
    getMediaProxyBaseUrl: () => 'http://127.0.0.1:18652/proxy?url=',
    tlsPolicy: { isHostAllowed: () => false },
    isDriveMediaHost: () => false,
    DESKTOP_USER_AGENT: 'Mozilla/5.0',
  });

  const safe = sessionUtils.pickSafeProxyHeaders({
    Authorization: 'Bearer abc',
    CustomData: 'sig123',
    'NV-Authorizations': 'nvtok',
    'Content-Type': 'application/octet-stream',
    Cookie: 'ignored=secret',
    'Sec-Fetch-Mode': 'cors',
  });
  assert.deepEqual(safe, {
    authorization: 'Bearer abc',
    customdata: 'sig123',
    'nv-authorizations': 'nvtok',
    'content-type': 'application/octet-stream',
    cookie: 'ignored=secret',
  });

  const payload = sessionUtils.maybeProxifyPayload({
    url: 'https://cdn.example.com/live/manifest.mpd',
    drmKeys: { '00112233445566778899aabbccddeeff': 'ffeeddccbbaa99887766554433221100' },
  });
  assert.ok(payload.url.includes('drm=clearkey'));

  // Already-proxified local URL receives &drm=clearkey via maybeProxifyUrl
  const alreadyProxiedWithClearKey = sessionUtils.maybeProxifyUrl(
    'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example.com%2Flive.mpd&rid=abc',
    null,
    { drmMode: 'clearkey' },
  );
  assert.ok(alreadyProxiedWithClearKey.includes('drm=clearkey'));

  // Widevine server config preserves DRM instead of stripping Widevine PSSH
  const widevinePayload = sessionUtils.maybeProxifyPayload({
    url: 'https://cdn.example.com/live/wv.mpd',
    drmConfig: {
      scheme: 'widevine',
      servers: { 'com.widevine.alpha': 'https://lic.example.com/wv' },
    },
  });
  assert.ok(!widevinePayload.url.includes('drm=clearkey'));

  // sendMediaReady propagates requestId
  let emittedPayload = null;
  sessionUtils.sendMediaReady(
    { reply: (_ch, data) => { emittedPayload = data; } },
    {
      url: 'http://127.0.0.1:18652/proxy?url=https%3A%2F%2Fcdn.example.com%2Flive.mpd',
      requestId: 77,
    },
  );
  assert.equal(emittedPayload?.requestId, 77);
});

test('media-proxy-server forwards binary POST license challenges, custom headers, error JSON, and DASH drmMode end-to-end', async () => {
  let receivedChallengeBytes = null;
  let receivedHeaders = null;

  const sampleMpd = `<?xml version="1.0"?>
<MPD type="static"><Period><AdaptationSet mimeType="video/mp4">
  <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" value="Widevine"/>
  <Representation id="1"><SegmentTemplate initialization="init.mp4" media="seg-$Number$.m4s"/></Representation>
</AdaptationSet></Period></MPD>`;

  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/wv-license') {
        receivedChallengeBytes = Buffer.concat(chunks);
        receivedHeaders = { ...req.headers };
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.from([0x08, 0x01, 0x12, 0x10, 0xaa, 0xbb]));
        return;
      }
      if (req.url === '/wv-license-error') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'LICENSE_EXPIRED', code: 403 }));
        return;
      }
      if (req.url === '/manifest.mpd') {
        res.writeHead(200, { 'Content-Type': 'application/dash+xml' });
        res.end(sampleMpd);
        return;
      }
      res.writeHead(404);
      res.end('missing');
    });
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const headerStore = new Map();
  let ridCounter = 0;

  const controller = createMediaProxyServerController({
    app: { getPath: () => process.cwd() },
    session: {
      defaultSession: {
        fetch: (target, opts) => globalThis.fetch(target, opts),
      },
    },
    net: null,
    appRootDir: path.resolve(__dirname, '..'),
    DESKTOP_USER_AGENT: 'AetherTestAgent/1.0',
    pathAccessGuard: {
      verifyMediaAccessToken: () => false,
      resolveAuthorizedLocalFile: () => null,
      resolveAuthorizedSystemFont: () => null,
    },
    listenOnSafeLocalPort: (server, host) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, host, () => resolve(server.address().port));
      }),
    filterHopByHop: (headers) => {
      const out = { ...headers };
      delete out.connection;
      delete out['content-length'];
      delete out['transfer-encoding'];
      return out;
    },
    isDirectBinaryMediaPath: () => false,
    getProxyAgentForUrl: () => undefined,
    getStoredProxyHeaders: (rid) => headerStore.get(rid) || null,
    storeProxyHeaders: (h) => {
      const id = `rid-${++ridCounter}`;
      headerStore.set(id, h);
      return id;
    },
    getFfmpegPath: () => 'ffmpeg',
    extractFormatRanges: async () => null,
    getYoutubeSession: () => null,
    generateYoutubeDashMpd: () => '',
    isDriveMediaHost: () => false,
    rewriteM3u8ForLocalServer: (t) => t,
    parseSingleEntryMediaPlaylist: () => null,
    parseSingleEntryRemotePlaylist: () => null,
  });

  try {
    const proxyBase = await controller.start();
    const proxyOrigin = controller.getOrigin();

    // 1. OPTIONS preflight supports POST and license headers
    const preflightRes = await fetch(`${proxyOrigin}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/wv-license`)}&license=1`, {
      method: 'OPTIONS',
    });
    assert.equal(preflightRes.status, 204);
    assert.ok(preflightRes.headers.get('access-control-allow-methods')?.includes('POST'));

    // 2. POST binary challenge preserves binary payload + custom Widevine/PlayReady headers + returns raw license bytes
    const challenge = Uint8Array.from([0x08, 0x04, 0x10, 0x01, 0xde, 0xad, 0xbe, 0xef]);
    const licRes = await fetch(`${proxyOrigin}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/wv-license`)}&license=1`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: 'Bearer test-jwt',
        CustomData: 'signed-payload',
        SOAPAction: '"http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense"',
        'X-AxDRM-Message': 'eyJ2ZXJzaW9uIjoyfQ==',
      },
      body: challenge,
    });
    assert.equal(licRes.status, 200);
    const licBody = new Uint8Array(await licRes.arrayBuffer());
    assert.deepEqual(Array.from(licBody), [0x08, 0x01, 0x12, 0x10, 0xaa, 0xbb]);
    assert.deepEqual(Array.from(receivedChallengeBytes), Array.from(challenge));
    assert.equal(receivedHeaders['authorization'], 'Bearer test-jwt');
    assert.equal(receivedHeaders['customdata'], 'signed-payload');
    assert.equal(receivedHeaders['soapaction'], '"http://schemas.microsoft.com/DRM/2007/03/protocols/AcquireLicense"');
    assert.equal(receivedHeaders['x-axdrm-message'], 'eyJ2ZXJzaW9uIjoyfQ==');

    // 3. Non-200 license server JSON error passes through faithfully without 403/HTML rewrite
    const errRes = await fetch(`${proxyOrigin}/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/wv-license-error`)}&license=1`, {
      method: 'POST',
      body: Uint8Array.from([0x01, 0x02]),
    });
    assert.equal(errRes.status, 403);
    const errJson = await errRes.json();
    assert.equal(errJson.error, 'LICENSE_EXPIRED');

    // 4. DASH manifest honors drm=preserve vs drm=clearkey
    const mpdPreserve = await fetch(`${proxyBase}${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/manifest.mpd`)}&drm=preserve`);
    assert.equal(mpdPreserve.status, 200);
    const mpdPreserveText = await mpdPreserve.text();
    assert.ok(mpdPreserveText.includes('urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed'));

    const mpdClearKey = await fetch(`${proxyBase}${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/manifest.mpd`)}&drm=clearkey`);
    assert.equal(mpdClearKey.status, 200);
    const mpdClearKeyText = await mpdClearKey.text();
    assert.ok(!mpdClearKeyText.includes('edef8ba9-79d6-4ace-a3c8-27dcd51d21ed'));
  } finally {
    controller.stop();
    await new Promise((resolve) => upstream.close(resolve));
  }
});
