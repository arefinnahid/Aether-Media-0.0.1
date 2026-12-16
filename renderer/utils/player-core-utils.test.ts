import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRemuxUrl,
  extractChapterParts,
  stripTrackBadgePrefix,
  isEditableElement,
  normalizeYoutubeAudioTracks,
  mapShakaCodecName,
  parseUrlLoaderInput,
} from "./player-core-utils.ts";

test("buildRemuxUrl serializes query parameters and optional headers", () => {
  assert.equal(
    buildRemuxUrl({ url: "https://example.com/v.mkv" }),
    "http://127.0.0.1:18652/proxy-remux?url=https%3A%2F%2Fexample.com%2Fv.mkv&vindex=0&aindex=0&ss=0",
  );
  assert.equal(
    buildRemuxUrl({
      url: "https://example.com/v.mkv",
      vindex: 1,
      aindex: 2,
      ss: 45,
      headers: "{\"Referer\":\"https://example.com\"}",
    }),
    "http://127.0.0.1:18652/proxy-remux?url=https%3A%2F%2Fexample.com%2Fv.mkv&vindex=1&aindex=2&ss=45&headers=%7B%22Referer%22%3A%22https%3A%2F%2Fexample.com%22%7D",
  );
});

test("extractChapterParts requires at least 2 matching part boundaries", () => {
  assert.deepEqual(
    extractChapterParts([{ id: 1, title: "Part 1", startTime: 0, endTime: 100 }]),
    [],
  );
  assert.deepEqual(
    extractChapterParts([
      { id: 1, title: "Intro", startTime: 0, endTime: 30 },
      { id: 2, title: "Part I: Awakening", startTime: 30, endTime: 120 },
    ]),
    [],
  );
  const parts = extractChapterParts([
    { id: 1, title: "Intro", startTime: 0, endTime: 30 },
    { id: 2, title: "Part I: Awakening", startTime: 30, endTime: 120 },
    { id: 3, title: "Middle Scene", startTime: 120, endTime: 240 },
    { id: 4, title: "Act 2", startTime: 240, endTime: 360 },
  ]);
  assert.deepEqual(parts, [
    { id: "part-0", title: "Part I: Awakening", startTime: 30 },
    { id: "part-1", title: "Act 2", startTime: 240 },
  ]);
});

test("stripTrackBadgePrefix removes matching or bracketed prefixes", () => {
  assert.equal(stripTrackBadgePrefix("[DUB] English", "DUB"), "English");
  assert.equal(stripTrackBadgePrefix("[AAC] Japanese", null), "Japanese");
  assert.equal(stripTrackBadgePrefix("Original", "SUB"), "Original");
});

test("isEditableElement detects active visible editable inputs only", () => {
  assert.equal(isEditableElement(null), false);
  assert.equal(isEditableElement({ isContentEditable: true }), true);
  assert.equal(isEditableElement({ tagName: "TEXTAREA" }), true);
  assert.equal(isEditableElement({ tagName: "INPUT", type: "range", offsetParent: {} }), false);
  assert.equal(isEditableElement({ tagName: "INPUT", type: "text", readOnly: true, offsetParent: {} }), false);
  assert.equal(isEditableElement({ tagName: "INPUT", type: "text", offsetParent: null }), false);
  assert.equal(isEditableElement({ tagName: "INPUT", type: "url", offsetParent: {} }), true);
});

test("normalizeYoutubeAudioTracks normalizes track fields and qualities", () => {
  assert.deepEqual(normalizeYoutubeAudioTracks(null), []);
  const tracks = normalizeYoutubeAudioTracks([
    {
      id: "en-dub",
      kind: "dub",
      label: "English (Dub)",
      isOriginal: false,
      qualities: [{ label: "128k", url: "https://cdn/audio.m4a" }],
    },
    {
      label: "Japanese",
      isOriginal: true,
    },
  ]);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].badge, "DUB");
  assert.equal(tracks[0].qualities[0].value, "https://cdn/audio.m4a");
  assert.equal(tracks[0].qualities[0].audioTrackId, "en-dub");
  assert.equal(tracks[1].id, "yt-audio-1");
  assert.equal(tracks[1].badge, "SUB");
  assert.equal(tracks[1].isOriginal, true);
});

test("mapShakaCodecName maps Shaka codec strings cleanly", () => {
  assert.equal(mapShakaCodecName("avc1.640028", "video"), "h264");
  assert.equal(mapShakaCodecName("hvc1.1.6.L93.B0", "video"), "hevc");
  assert.equal(mapShakaCodecName("vp09.00.10.08", "video"), "vp9");
  assert.equal(mapShakaCodecName("av01.0.04M.08", "video"), "av1");
  assert.equal(mapShakaCodecName("mp4a.40.2", "audio"), "aac");
  assert.equal(mapShakaCodecName("ac-3", "audio"), "ac3");
  assert.equal(mapShakaCodecName("ec-3", "audio"), "eac3");
});

test("parseUrlLoaderInput parses pipe headers, UA presets, and DRM keys without mutating priority", () => {
  const parsed = parseUrlLoaderInput({
    urlInput: "https://cdn.example.com/master.m3u8|referer=https://site.test&cookie=a=1&drmlicense=kid1:key1,kid2:key2",
    cookieInput: "fallback=2",
    originInput: "https://origin.test",
    userAgentPreset: "firefox",
    drmScheme: "clearkey",
    clearKeyInput: "kid3:key3",
  });
  assert.equal(parsed.trimmedUrl, "https://cdn.example.com/master.m3u8");
  assert.equal(parsed.headers["referer"], "https://site.test");
  assert.equal(parsed.headers["cookie"], "a=1");
  assert.equal(parsed.headers["origin"], "https://origin.test");
  assert.ok(parsed.headers["user-agent"]?.includes("Firefox/128.0"));
  assert.deepEqual(parsed.drmKeys, {
    kid1: "key1",
    kid2: "key2",
    kid3: "key3",
  });

  const widevine = parseUrlLoaderInput({
    urlInput: "https://cdn.example.com/manifest.mpd",
    drmScheme: "widevine",
    drmLicenseUrl: "https://license.example.com/wv",
  });
  assert.equal(widevine.headers["x-drm-scheme"], undefined);
  assert.equal(widevine.headers["x-drm-license-url"], undefined);
  assert.equal(widevine.drmConfig?.scheme, "widevine");
  assert.equal(widevine.drmConfig?.servers?.["com.widevine.alpha"], "https://license.example.com/wv");

  const playready = parseUrlLoaderInput({
    urlInput: "https://cdn.example.com/manifest.mpd|drmscheme=playready&drmlicense=https://pr.example.com/rights",
  });
  assert.equal(playready.drmConfig?.scheme, "playready");
  assert.equal(playready.drmConfig?.servers?.["com.microsoft.playready"], "https://pr.example.com/rights");

  const jwk = parseUrlLoaderInput({
    urlInput: "https://cdn.example.com/clearkey.mpd",
    drmScheme: "clearkey",
    clearKeyInput: '{"keys":[{"kty":"oct","kid":"00112233445566778899aabbccddeeff","k":"ffeeddccbbaa99887766554433221100"}]}',
  });
  assert.deepEqual(jwk.drmKeys, {
    "00112233445566778899aabbccddeeff": "ffeeddccbbaa99887766554433221100",
  });
  assert.equal(jwk.drmConfig?.scheme, "clearkey");
});
