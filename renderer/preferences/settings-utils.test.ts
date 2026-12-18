import test from "node:test";
import assert from "node:assert/strict";
import {
  PREF_DEFAULTS,
  SETTINGS_MODE_STORAGE_KEY,
  buildSubtitleStyleVars,
  clampBandwidthCapMbps,
  clampSeekStepSeconds,
  clampSubtitleSyncOffsetMs,
  clampVrFov,
  clampVrSensitivity,
  encodeResumeStorageKey,
  getResumeLookupKeys,
  getShortcutDefinitions,
  hexToRgba,
  loadAllPrefs,
  loadPref,
  loadSettingsMode,
  normalizePrefValue,
  normalizeSubtitleRenderQuality,
  normalizeVrEye,
  normalizeVrProjection,
  parseBufferTargetSeconds,
  parseTooltipDelayMs,
  savePref,
  saveSettingsMode,
  type StorageLike,
} from "./settings-utils.ts";

function makeMemoryStorage(initial: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

test("numeric preference parsers & clampers handle edge cases including 0 and bounds", () => {
  // tooltipDelay: 0 must NOT be overwritten by default 400
  assert.equal(parseTooltipDelayMs("0"), 0);
  assert.equal(parseTooltipDelayMs(0), 0);
  assert.equal(parseTooltipDelayMs("-50"), 0);
  assert.equal(parseTooltipDelayMs("5000"), 2000);
  assert.equal(parseTooltipDelayMs(null), PREF_DEFAULTS.tooltipDelay);
  assert.equal(parseTooltipDelayMs("not-a-number"), PREF_DEFAULTS.tooltipDelay);

  // bufferTarget: allows 20, 60, and clamps [5, 120], defaults 15
  assert.equal(parseBufferTargetSeconds("20"), 20);
  assert.equal(parseBufferTargetSeconds("60"), 60);
  assert.equal(parseBufferTargetSeconds("2"), 5);
  assert.equal(parseBufferTargetSeconds("999"), 120);
  assert.equal(parseBufferTargetSeconds(undefined), 15);
  assert.equal(parseBufferTargetSeconds(""), 15);

  // seekStep: clamps [1, 30]
  assert.equal(clampSeekStepSeconds("10"), 10);
  assert.equal(clampSeekStepSeconds("0"), 1);
  assert.equal(clampSeekStepSeconds("90"), 30);

  // bandwidthCap: clamps [0, 100]
  assert.equal(clampBandwidthCapMbps("0"), 0);
  assert.equal(clampBandwidthCapMbps("15.4"), 15);
  assert.equal(clampBandwidthCapMbps("250"), 100);

  // subtitleRenderQuality: snaps to 0.5 / 0.75 / 1.0
  assert.equal(normalizeSubtitleRenderQuality("0.5"), 0.5);
  assert.equal(normalizeSubtitleRenderQuality("0.75"), 0.75);
  assert.equal(normalizeSubtitleRenderQuality("1"), 1.0);
  assert.equal(normalizeSubtitleRenderQuality("0.7"), 0.75);
  assert.equal(normalizeSubtitleRenderQuality("0"), 1.0);

  // subtitleSyncOffset: clamps [-2000, 2000]
  assert.equal(clampSubtitleSyncOffsetMs("-250"), -250);
  assert.equal(clampSubtitleSyncOffsetMs("-9999"), -2000);
  assert.equal(clampSubtitleSyncOffsetMs("9999"), 2000);
});

test("loadPref & savePref support normalization, legacy dl_*/rec_* fallback, and dual sync writes", () => {
  const storage = makeMemoryStorage({
    pref_tooltipDelay: "0",
    pref_bufferTarget: "20",
    dl_save_path: "/Downloads/Aether",
    dl_threads: "24",
    dl_adaptive_threads: "false",
    rec_output_format: "mkv",
    dl_multi_audio_policy: "skip_failed_dubs",
  });

  assert.equal(loadPref("tooltipDelay", storage), 0);
  assert.equal(loadPref("bufferTarget", storage), 20);
  assert.equal(loadPref("downloadSavePath", storage), "/Downloads/Aether");
  assert.equal(loadPref("downloadThreads", storage), 24);
  assert.equal(loadPref("downloadAdaptiveThreads", storage), false);
  assert.equal(loadPref("downloadOutputFormat", storage), "mkv");
  assert.equal(loadPref("recOutputFormat", storage), "mkv");
  assert.equal(loadPref("downloadMultiAudioPolicy", storage), "skip_failed_dubs");

  // Writing a download preference synchronizes both pref_* and legacy dl_*/rec_* keys
  savePref("downloadProxy", "http://127.0.0.1:8888", storage);
  assert.equal(storage.getItem("pref_downloadProxy"), "http://127.0.0.1:8888");
  assert.equal(storage.getItem("dl_proxy"), "http://127.0.0.1:8888");

  savePref("recRemuxEnabled", false, storage);
  assert.equal(storage.getItem("pref_recRemuxEnabled"), "false");
  assert.equal(storage.getItem("rec_remux_enabled"), "false");

  // Out-of-range values normalize cleanly when loaded via loadAllPrefs
  storage.setItem("pref_defaultSpeed", "9");
  storage.setItem("pref_subtitleFontWeight", "300");
  const all = loadAllPrefs(storage);
  assert.equal(all.defaultSpeed, 5);
  assert.equal(all.subtitleFontWeight, 400);
  assert.equal(all.bufferTarget, 20);
  assert.equal(all.tooltipDelay, 0);

  // Explicit normalizePrefValue checks
  assert.equal(normalizePrefValue("maxConcurrentDownloads", 20), 8);
  assert.equal(normalizePrefValue("downloadSpeedSmoothing", "invalid"), "balanced");
});

test("settings mode persistence validates simple vs advanced", () => {
  const storage = makeMemoryStorage();
  assert.equal(loadSettingsMode(storage), "simple");
  assert.equal(loadSettingsMode(null), "simple");

  saveSettingsMode("advanced", storage);
  assert.equal(storage.getItem(SETTINGS_MODE_STORAGE_KEY), "advanced");
  assert.equal(loadSettingsMode(storage), "advanced");

  saveSettingsMode("simple", storage);
  assert.equal(loadSettingsMode(storage), "simple");
});

test("VR helpers normalize projections, eyes, FOV, and sensitivity", () => {
  assert.equal(normalizeVrProjection("eac"), "eac");
  assert.equal(normalizeVrProjection("unknown"), "equirectangular");
  assert.equal(normalizeVrEye("left"), "left");
  assert.equal(normalizeVrEye("center"), "mono");
  assert.equal(clampVrFov("10"), 30);
  assert.equal(clampVrFov("180"), 120);
  assert.equal(clampVrFov("95"), 95);
  assert.equal(clampVrSensitivity("0.01"), 0.1);
  assert.equal(clampVrSensitivity("5"), 3.0);
  assert.equal(clampVrSensitivity("1.46"), 1.5);
});

test("encodeResumeStorageKey & getResumeLookupKeys handle ASCII parity and Unicode/emoji safely", () => {
  const asciiId = "https://cdn.example.com/videos/episode_01.mp4";
  const asciiPrimary = encodeResumeStorageKey(asciiId);
  assert.equal(asciiPrimary, `resume_${btoa(asciiId)}`);
  assert.deepEqual(getResumeLookupKeys(asciiId), [asciiPrimary]);

  const unicodeId = "D:\\アニメ\\劇場版 🎬\\エピソード1.mkv";
  assert.doesNotThrow(() => encodeResumeStorageKey(unicodeId));
  const unicodePrimary = encodeResumeStorageKey(unicodeId);
  assert.ok(unicodePrimary.startsWith("resume_"));
  assert.deepEqual(getResumeLookupKeys(unicodeId), [unicodePrimary]);
});

test("buildSubtitleStyleVars computes border colors, soft shadow, 3d, thick, and bg fills consistently", () => {
  assert.equal(hexToRgba("#ff8040", 0.5), "rgba(255, 128, 64, 0.5)");
  assert.equal(hexToRgba("#abc", 0.8), "rgba(170, 187, 204, 0.8)");

  const shadowVars = buildSubtitleStyleVars({
    fontSize: 30,
    fontFamily: "Inter",
    color: "#ffffff",
    fontWeight: 700,
    bgFill: "semi",
    textBorder: "shadow",
    borderColor: "#ff0000",
  });
  assert.equal(shadowVars.fontSizeCss, "30px");
  assert.equal(shadowVars.bgColor, "rgba(0, 0, 0, 0.75)");
  assert.equal(shadowVars.textStroke, "0px transparent");
  assert.ok(shadowVars.textShadow.includes("rgba(255, 0, 0, 0.85)"));

  const noneVars = buildSubtitleStyleVars({
    fontSize: 28,
    fontFamily: "Google Sans",
    color: "#ffffff",
    fontWeight: 400,
    bgFill: "none",
    textBorder: "none",
    borderColor: "#000000",
  });
  assert.equal(noneVars.textShadow, "none");
  assert.equal(noneVars.bgColor, "transparent");

  const thickVars = buildSubtitleStyleVars({
    fontSize: 28,
    fontFamily: "Google Sans",
    color: "#ffff00",
    fontWeight: 600,
    bgFill: "solid",
    textBorder: "thick",
    borderColor: "#112233",
  });
  assert.equal(thickVars.textStroke, "4px #112233");
  assert.equal(thickVars.bgColor, "rgba(0, 0, 0, 0.95)");
});

test("getShortcutDefinitions reflects dynamic seek step values", () => {
  const shortcuts10 = getShortcutDefinitions(10);
  assert.ok(shortcuts10.some((s) => s.label === "Seek Forward 10s" && s.keys === "→ / L"));
  assert.ok(shortcuts10.some((s) => s.label === "Seek Backward 10s" && s.keys === "← / J"));
});
