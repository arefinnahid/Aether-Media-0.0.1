const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const {
  rewriteDashManifest,
  rewriteM3u8ForProxy,
  sniffMediaType,
  isLikelyHlsManifestBuffer,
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

test('media-proxy-server emits onCertificateRejected on Chromium ERR_CERT_* and routes opted-in host via Node agent', async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/live/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:5.0,\nseg0.ts\n');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  let allowed = false;
  const rejectedEvents = [];
  let agentRequested = 0;

  const controller = createMediaProxyServerController({
    app: { getPath: () => process.cwd() },
    session: {
      defaultSession: {
        fetch: async () => {
          throw new Error('net::ERR_CERT_DATE_INVALID');
        },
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
    filterHopByHop: (headers) => ({ ...headers }),
    isDirectBinaryMediaPath: () => false,
    getProxyAgentForUrl: () => {
      agentRequested += 1;
      return undefined;
    },
    getStoredProxyHeaders: () => null,
    storeProxyHeaders: () => 'rid-tls-1',
    getFfmpegPath: () => 'ffmpeg',
    extractFormatRanges: async () => null,
    getYoutubeSession: () => null,
    generateYoutubeDashMpd: () => '',
    isDriveMediaHost: () => false,
    rewriteM3u8ForLocalServer: (t) => t,
    parseSingleEntryMediaPlaylist: () => null,
    parseSingleEntryRemotePlaylist: () => null,
    tlsPolicy: {
      isHostAllowed: () => allowed,
    },
    onCertificateRejected: (info) => {
      rejectedEvents.push(info);
    },
  });

  try {
    const proxyBase = await controller.start();
    const targetManifest = `http://127.0.0.1:${upstreamPort}/live/master.m3u8`;

    // 1. Untrusted Chromium fetch cert error -> 502 and triggers onCertificateRejected
    const blockedRes = await fetch(`${proxyBase}${encodeURIComponent(targetManifest)}`);
    assert.equal(blockedRes.status, 502);
    assert.equal(rejectedEvents.length, 1);
    assert.match(rejectedEvents[0].error, /ERR_CERT_DATE_INVALID/);

    // 2. Once host is opted in, proxy bypasses failing Chromium fetch and serves manifest via Node agent
    allowed = true;
    const allowedRes = await fetch(`${proxyBase}${encodeURIComponent(targetManifest)}`);
    assert.equal(allowedRes.status, 200);
    const playlistText = await allowedRes.text();
    assert.ok(playlistText.includes(encodeURIComponent(`http://127.0.0.1:${upstreamPort}/live/seg0.ts`)));
    assert.ok(agentRequested >= 1);
  } finally {
    controller.stop();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('media-proxy-server passes through binary MPEG-TS segments disguised with .m3u8 URLs without rewriting or double-fetching', async () => {
  // Construct 512 bytes of valid MPEG-TS packets containing non-UTF8 bytes (0xff, 0xfe, 0x00) and LF (0x0a)
  const tsSegment = Buffer.alloc(512, 0xab);
  tsSegment[0] = 0x47;
  tsSegment[1] = 0x40;
  tsSegment[2] = 0x00;
  tsSegment[3] = 0x10;
  tsSegment[4] = 0x0a;
  tsSegment[5] = 0xff;
  tsSegment[6] = 0xfe;
  tsSegment[188] = 0x47;
  tsSegment[189] = 0x01;
  tsSegment[190] = 0x00;
  tsSegment[191] = 0x11;
  tsSegment[376] = 0x47;

  // Also verify sniffMediaType does not misclassify an #EXTM3U playlist containing 'G' (0x47)
  const smallPlaylist = Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\nhttp://example.com/G.ts\n', 'utf8');
  assert.equal(isLikelyHlsManifestBuffer(smallPlaylist), true);
  assert.equal(sniffMediaType(smallPlaylist), null);

  let videoMp2tFetchCount = 0;
  let hostAllowed = false;

  const upstream = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/live/playlist.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n/live/seg1.m3u8?s=7d5d&id=7zzfvy\n');
      return;
    }
    if (u.pathname === '/live/seg1.m3u8') {
      videoMp2tFetchCount += 1;
      const rangeHeader = req.headers.range;
      if (rangeHeader === 'bytes=0-0') {
        res.writeHead(206, {
          'Content-Type': 'video/MP2T',
          'Content-Range': `bytes 0-0/${tsSegment.length}`,
          'Content-Length': '1',
        });
        res.end(tsSegment.subarray(0, 1));
        return;
      }
      if (rangeHeader === 'bytes=0-') {
        res.writeHead(206, {
          'Content-Type': 'video/MP2T',
          'Content-Range': `bytes 0-${tsSegment.length - 1}/${tsSegment.length}`,
          'Content-Length': String(tsSegment.length),
        });
        res.end(tsSegment);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/MP2T',
        'Content-Length': String(tsSegment.length),
      });
      res.end(tsSegment);
      return;
    }
    if (u.pathname === '/live/seg_octet.m3u8') {
      if (req.headers.range === 'bytes=0-0') {
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Range': `bytes 0-0/${tsSegment.length}`,
          'Content-Length': '1',
        });
        res.end(tsSegment.subarray(0, 1));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(tsSegment.length),
      });
      res.end(tsSegment);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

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
    getStoredProxyHeaders: () => null,
    storeProxyHeaders: () => 'rid-seg-test',
    getFfmpegPath: () => 'ffmpeg',
    extractFormatRanges: async () => null,
    getYoutubeSession: () => null,
    generateYoutubeDashMpd: () => '',
    isDriveMediaHost: () => false,
    rewriteM3u8ForLocalServer: (t) => t,
    parseSingleEntryMediaPlaylist: () => null,
    parseSingleEntryRemotePlaylist: () => null,
    tlsPolicy: {
      isHostAllowed: () => hostAllowed,
    },
  });

  try {
    const proxyBase = await controller.start();
    const proxyOrigin = controller.getOrigin();

    // 1. Playlist itself still rewrites properly
    const playlistUrl = `http://127.0.0.1:${upstreamPort}/live/playlist.m3u8`;
    const playlistRes = await fetch(`${proxyBase}${encodeURIComponent(playlistUrl)}`);
    assert.equal(playlistRes.status, 200);
    assert.match(playlistRes.headers.get('content-type') || '', /mpegurl/i);
    const playlistText = await playlistRes.text();
    assert.ok(playlistText.includes('/proxy/seg1.m3u8?url='));

    // 2. GET disguised .m3u8 binary TS segment (Content-Type: video/MP2T) -> exact byte passthrough & single upstream fetch
    const segUrl = `http://127.0.0.1:${upstreamPort}/live/seg1.m3u8?s=7d5d&id=7zzfvy`;
    const proxiedSegUrl = `${proxyOrigin}/proxy/seg1.m3u8?url=${encodeURIComponent(segUrl)}`;
    const segRes = await fetch(proxiedSegUrl);
    assert.equal(segRes.status, 200);
    assert.equal(segRes.headers.get('content-type'), 'video/mp2t');
    const segBuf = Buffer.from(await segRes.arrayBuffer());
    assert.equal(Buffer.compare(segBuf, tsSegment), 0);
    assert.equal(videoMp2tFetchCount, 1);

    // 3. GET with Range: bytes=0- (as ffmpeg does) -> 206 exact bytes with video/mp2t
    const rangeRes = await fetch(proxiedSegUrl, { headers: { Range: 'bytes=0-' } });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-type'), 'video/mp2t');
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(Buffer.compare(rangeBuf, tsSegment), 0);

    // 4. HEAD probe (as Shaka guessMimeType_ does) -> 200 with video/mp2t
    const headRes = await fetch(proxiedSegUrl, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-type'), 'video/mp2t');

    // 5. GET disguised .m3u8 binary TS segment with application/octet-stream -> sniffed video/mp2t & exact bytes
    const octetUrl = `http://127.0.0.1:${upstreamPort}/live/seg_octet.m3u8`;
    const proxiedOctetUrl = `${proxyOrigin}/proxy/seg_octet.m3u8?url=${encodeURIComponent(octetUrl)}`;
    const octetRes = await fetch(proxiedOctetUrl);
    assert.equal(octetRes.status, 200);
    assert.equal(octetRes.headers.get('content-type'), 'video/mp2t');
    const octetBuf = Buffer.from(await octetRes.arrayBuffer());
    assert.equal(Buffer.compare(octetBuf, tsSegment), 0);

    // 6. HEAD probe on octet-stream .m3u8 returns application/octet-stream (not mpegurl) so Shaka probes bytes
    const octetHeadRes = await fetch(proxiedOctetUrl, { method: 'HEAD' });
    assert.equal(octetHeadRes.status, 200);
    assert.equal(octetHeadRes.headers.get('content-type'), 'application/octet-stream');

    // 7. Node upstream fallback path (opted-in TLS host) also preserves exact TS bytes & video/mp2t
    hostAllowed = true;
    const nodeSegRes = await fetch(proxiedSegUrl);
    assert.equal(nodeSegRes.status, 200);
    assert.equal(nodeSegRes.headers.get('content-type'), 'video/mp2t');
    const nodeSegBuf = Buffer.from(await nodeSegRes.arrayBuffer());
    assert.equal(Buffer.compare(nodeSegBuf, tsSegment), 0);
  } finally {
    controller.stop();
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('media-proxy-server routes IPTV streams without Chrome UA or fabricated Referer, follows 302 once, and rewrites 206 HLS manifests', async () => {
  const capturedRequests = [];
  let redirectorHits = 0;

  const upstream = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    capturedRequests.push({
      method: req.method,
      path: u.pathname + u.search,
      ua: req.headers['user-agent'] || '',
      referer: req.headers['referer'] || '',
      origin: req.headers['origin'] || '',
      hasInternalHeader: Boolean(req.headers['x-aether-iptv']),
    });

    if (u.pathname === '/iptv/channel.m3u8') {
      redirectorHits += 1;
      res.writeHead(302, { Location: '/cdn/node1/live.m3u8?tok=ok' });
      res.end();
      return;
    }

    if (u.pathname === '/cdn/node1/live.m3u8') {
      const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nchunk_001.ts\n';
      if (req.headers.range === 'bytes=0-') {
        res.writeHead(206, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Content-Range': `bytes 0-${Buffer.byteLength(playlist) - 1}/${Buffer.byteLength(playlist)}`,
          'Content-Length': String(Buffer.byteLength(playlist)),
        });
        res.end(playlist);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': String(Buffer.byteLength(playlist)),
      });
      res.end(playlist);
      return;
    }

    if (u.pathname === '/cdn/node1/chunk_001.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(Buffer.from([0x47, 0x40, 0x00, 0x10]));
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const headerStore = new Map();
  let ridCounter = 0;

  const controller = createMediaProxyServerController({
    app: { getPath: () => process.cwd() },
    session: {
      defaultSession: {
        // Simulate Electron Chromium fetch cancelling manual redirects
        fetch: async (target, opts) => {
          if (opts?.redirect === 'manual') {
            throw new Error('Redirect was cancelled');
          }
          return globalThis.fetch(target, opts);
        },
      },
    },
    net: null,
    appRootDir: path.resolve(__dirname, '..'),
    DESKTOP_USER_AGENT: 'Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36',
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
      const id = `rid-iptv-${++ridCounter}`;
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
    await controller.start();
    const proxyOrigin = controller.getOrigin();

    const utils = createProxySessionUtils({
      getMediaProxyBaseUrl: () => `${proxyOrigin}/proxy?url=`,
      tlsPolicy: { isHostAllowed: () => false },
      isDriveMediaHost: () => false,
      DESKTOP_USER_AGENT: 'Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36',
    });
    // Sync header store so controller sees rid stored via utils
    const iptvRid = 'rid-iptv-clean';
    headerStore.set(iptvRid, {
      'user-agent': 'VLC/3.0.21 LibVLC/3.0.21',
      'x-aether-iptv': '1',
    });

    const targetUrl = `http://127.0.0.1:${upstreamPort}/iptv/channel.m3u8`;
    const proxiedUrl = `${proxyOrigin}/proxy/channel.m3u8?url=${encodeURIComponent(targetUrl)}&rid=${iptvRid}`;

    // 1. HEAD probe on redirecting IPTV .m3u8 succeeds cleanly (no 502 Redirect-was-cancelled)
    const headRes = await fetch(proxiedUrl, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.match(headRes.headers.get('content-type') || '', /mpegurl/i);

    // 2. GET IPTV .m3u8 hits redirector once for GET and resolves chunk_001.ts against redirected /cdn/node1/
    redirectorHits = 0;
    capturedRequests.length = 0;
    const getRes = await fetch(proxiedUrl);
    assert.equal(getRes.status, 200);
    assert.equal(redirectorHits, 1);
    const body = await getRes.text();
    assert.ok(body.includes(encodeURIComponent(`http://127.0.0.1:${upstreamPort}/cdn/node1/chunk_001.ts`)));
    assert.ok(body.includes(`rid=${iptvRid}`));

    for (const reqInfo of capturedRequests) {
      assert.equal(reqInfo.ua, 'VLC/3.0.21 LibVLC/3.0.21');
      assert.equal(reqInfo.referer, '');
      assert.equal(reqInfo.origin, '');
      assert.equal(reqInfo.hasInternalHeader, false);
    }

    // 3. HTTP 206 Partial Content text manifest (e.g. Range: bytes=0- like ffprobe sends) is still rewritten
    const rangeManifestUrl = `http://127.0.0.1:${upstreamPort}/cdn/node1/live.m3u8`;
    const rangeRes = await fetch(`${proxyOrigin}/proxy/live.m3u8?url=${encodeURIComponent(rangeManifestUrl)}`, {
      headers: { Range: 'bytes=0-' },
    });
    assert.equal(rangeRes.status, 200);
    assert.match(rangeRes.headers.get('content-type') || '', /mpegurl/i);
    const rangeBody = await rangeRes.text();
    assert.ok(rangeBody.includes('/proxy/chunk_001.ts?url='));
    assert.ok(rangeBody.includes(encodeURIComponent(`http://127.0.0.1:${upstreamPort}/cdn/node1/chunk_001.ts`)));
    void utils;
  } finally {
    controller.stop();
    await new Promise((resolve) => upstream.close(resolve));
  }
});
