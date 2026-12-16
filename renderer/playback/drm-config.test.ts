import test from "node:test";
import assert from "node:assert/strict";
import {
  WIDEVINE_ROBUSTNESS_LADDER,
  classifyShakaDrmError,
  mapDrmSchemeToKeySystem,
  mergeDrmConfigs,
  normalizeClearKeyHex,
  parseClearKeyInput,
} from "./drm-config.ts";
import { parseM3U } from "../utils/m3u-parser.ts";

test("normalizeClearKeyHex normalizes hex, UUIDs, and base64/base64url keys", () => {
  assert.equal(
    normalizeClearKeyHex("00112233-4455-6677-8899-AABBCCDDEEFF"),
    "00112233445566778899aabbccddeeff",
  );
  assert.equal(
    normalizeClearKeyHex("0xFFEEDDCCBBAA99887766554433221100"),
    "ffeeddccbbaa99887766554433221100",
  );
  assert.equal(
    normalizeClearKeyHex("ABEiM0RVZneImaq7zN3u_w"),
    "00112233445566778899aabbccddeeff",
  );
  assert.equal(
    normalizeClearKeyHex("_-7dzLuqmYh3ZlVEMyIRAA=="),
    "ffeeddccbbaa99887766554433221100",
  );
  assert.equal(normalizeClearKeyHex("too-short"), null);
});

test("parseClearKeyInput parses delimited pairs, JWK JSON, and flat JSON", () => {
  const jwk = parseClearKeyInput(
    '{"keys":[{"kty":"oct","kid":"ABEiM0RVZneImaq7zN3u_w","k":"_-7dzLuqmYh3ZlVEMyIRAA"}]}',
  );
  assert.deepEqual(jwk, {
    "00112233445566778899aabbccddeeff": "ffeeddccbbaa99887766554433221100",
  });

  const delimited = parseClearKeyInput(
    "00112233-4455-6677-8899-aabbccddeeff:ffeeddccbbaa99887766554433221100; 11111111222222223333333344444444=55555555666666667777777788888888",
  );
  assert.deepEqual(delimited, {
    "00112233445566778899aabbccddeeff": "ffeeddccbbaa99887766554433221100",
    "11111111222222223333333344444444": "55555555666666667777777788888888",
  });
});

test("mapDrmSchemeToKeySystem and mergeDrmConfigs resolve schemes and overlay settings cleanly", () => {
  assert.equal(mapDrmSchemeToKeySystem("com.widevine.alpha"), "com.widevine.alpha");
  assert.equal(mapDrmSchemeToKeySystem("playready"), "com.microsoft.playready");
  assert.equal(mapDrmSchemeToKeySystem("clearkey"), "org.w3.clearkey");
  assert.equal(mapDrmSchemeToKeySystem("auto"), null);

  const merged = mergeDrmConfigs(
    {
      scheme: "widevine",
      servers: { "com.widevine.alpha": "https://lic1.test/wv" },
      licenseHeaders: { Authorization: "Bearer a" },
    },
    {
      scheme: "none",
      licenseHeaders: { CustomData: "xyz" },
      useLicenseProxy: true,
    },
  );
  assert.equal(merged?.scheme, "widevine");
  assert.equal(merged?.servers?.["com.widevine.alpha"], "https://lic1.test/wv");
  assert.deepEqual(merged?.licenseHeaders, {
    Authorization: "Bearer a",
    CustomData: "xyz",
  });
  assert.equal(merged?.useLicenseProxy, true);
});

test("classifyShakaDrmError drives deterministic proxy fallback, robustness ladder, refresh, and fatal outcomes", () => {
  // 6007 license HTTP error tries proxy fallback first if direct
  const proxyStep = classifyShakaDrmError(
    { category: 6, code: 6007 },
    { hasWidevineServer: true, usingLicenseProxy: false, recoveryAttemptCount: 0 },
  );
  assert.equal(proxyStep.action, "license-proxy-fallback");

  // Once already using proxy, retries once before fatal
  const refreshStep = classifyShakaDrmError(
    { category: 6, code: 6007 },
    { hasWidevineServer: true, usingLicenseProxy: true, recoveryAttemptCount: 1 },
  );
  assert.equal(refreshStep.action, "license-refresh");

  const fatalLicense = classifyShakaDrmError(
    { category: 6, code: 6007 },
    { hasWidevineServer: true, usingLicenseProxy: true, recoveryAttemptCount: 3 },
  );
  assert.equal(fatalLicense.action, "fatal-drm");

  // Widevine robustness ladder steps down sequentially
  for (let i = 0; i < WIDEVINE_ROBUSTNESS_LADDER.length - 1; i++) {
    const step = classifyShakaDrmError(
      { category: 6, code: 6001 },
      {
        scheme: "widevine",
        hasWidevineServer: true,
        currentRobustnessTier: WIDEVINE_ROBUSTNESS_LADDER[i],
        recoveryAttemptCount: i,
      },
    );
    assert.equal(step.action, "robustness-fallback");
    assert.equal(step.nextRobustnessTier, WIDEVINE_ROBUSTNESS_LADDER[i + 1]);
  }

  // HDCP output restriction (6004 output-restricted or 6018 MIN_HDCP_VERSION_NOT_MATCH) fails fast
  const hdcp = classifyShakaDrmError(
    { category: 6, code: 6004, data: ["output-restricted"] },
    { hasWidevineServer: true, recoveryAttemptCount: 0 },
  );
  assert.equal(hdcp.action, "fatal-drm");

  const hdcp6018 = classifyShakaDrmError(
    { category: 6, code: 6018 },
    { scheme: "widevine", hasWidevineServer: true, recoveryAttemptCount: 0 },
  );
  assert.equal(hdcp6018.action, "fatal-drm");

  // 6012 NO_LICENSE_SERVER_GIVEN must never trigger robustness fallback
  const noLic6012 = classifyShakaDrmError(
    { category: 6, code: 6012 },
    { scheme: "widevine", currentRobustnessTier: "auto", recoveryAttemptCount: 0 },
  );
  assert.equal(noLic6012.action, "fatal-drm");
  assert.ok(noLic6012.userMessage.includes("License URL"));

  // 6008 LICENSE_RESPONSE_REJECTED tries proxy fallback when direct
  const rej6008 = classifyShakaDrmError(
    { category: 6, code: 6008 },
    { scheme: "widevine", hasWidevineServer: true, usingLicenseProxy: false, recoveryAttemptCount: 0 },
  );
  assert.equal(rej6008.action, "license-proxy-fallback");

  // 6010 ENCRYPTED_CONTENT_WITHOUT_DRM_INFO fails fatally; 6014 EXPIRED refreshes license
  assert.equal(
    classifyShakaDrmError({ category: 6, code: 6010 }, { hasWidevineServer: true }).action,
    "fatal-drm",
  );
  assert.equal(
    classifyShakaDrmError({ category: 6, code: 6014 }, { hasWidevineServer: true, recoveryAttemptCount: 0 }).action,
    "license-refresh",
  );
  assert.equal(
    classifyShakaDrmError({ category: 6, code: 6020 }, {}).action,
    "fatal-drm",
  );
});

test("parseM3U parses ClearKey JWK/hex, Widevine Kodi pipe headers, PlayReady entries, and out-of-order lowercase KODIPROP", () => {
  const sampleM3U = `#EXTM3U
#EXTINF:-1 group-title="Sports",Channel One ClearKey
#KODIPROP:inputstream.adaptive.license_type=org.w3.clearkey
#KODIPROP:inputstream.adaptive.license_key={"keys":[{"kty":"oct","kid":"ABEiM0RVZneImaq7zN3u_w","k":"_-7dzLuqmYh3ZlVEMyIRAA"}]}
https://cdn.test/ch1/manifest.mpd

#EXTINF:-1 group-title="Movies",Channel Two Widevine
#KODIPROP:inputstream.adaptive.license_type=com.widevine.alpha
#KODIPROP:inputstream.adaptive.license_key=https://wv.test/license|Authorization=Bearer%20tok123&CustomData=abc
https://cdn.test/ch2/manifest.mpd|Referer=https://portal.test/

#EXTINF:-1 group-title="News",Channel Three PlayReady Pipe
https://cdn.test/ch3/manifest.mpd|drmscheme=playready&drmlicense=https://pr.test/rights

#EXTINF:-1 group-title="Sports",Channel Four Reordered KodiProp
#kodiprop:inputstream.adaptive.license_key=https://pr-reordered.test/rights
#kodiprop:inputstream.adaptive.license_type=com.microsoft.playready
#kodiprop:inputstream.adaptive.license_headers=Authorization=Bearer%20tok4&X-Drm=ok
https://cdn.test/ch4/manifest.mpd
`;

  const parsed = parseM3U(sampleM3U, "TestList");
  assert.equal(parsed.entries.length, 4);

  const [ch1, ch2, ch3, ch4] = parsed.entries;
  assert.deepEqual(ch1.drmKeys, {
    "00112233445566778899aabbccddeeff": "ffeeddccbbaa99887766554433221100",
  });
  assert.equal(ch1.drmConfig?.scheme, "clearkey");

  assert.equal(ch2.drmConfig?.scheme, "widevine");
  assert.equal(ch2.drmConfig?.servers?.["com.widevine.alpha"], "https://wv.test/license");
  assert.equal(ch2.drmConfig?.licenseHeaders?.["authorization"], "Bearer tok123");
  assert.equal(ch2.drmConfig?.licenseHeaders?.["customdata"], "abc");
  assert.equal(ch2.httpHeaders?.["referer"], "https://portal.test/");

  assert.equal(ch3.drmConfig?.scheme, "playready");
  assert.equal(ch3.drmConfig?.servers?.["com.microsoft.playready"], "https://pr.test/rights");

  assert.equal(ch4.drmConfig?.scheme, "playready");
  assert.equal(ch4.drmConfig?.servers?.["com.microsoft.playready"], "https://pr-reordered.test/rights");
  assert.equal(ch4.drmConfig?.servers?.["com.widevine.alpha"], undefined);
  assert.equal(ch4.drmConfig?.licenseHeaders?.["authorization"], "Bearer tok4");
  assert.equal(ch4.drmConfig?.licenseHeaders?.["x-drm"], "ok");
});
