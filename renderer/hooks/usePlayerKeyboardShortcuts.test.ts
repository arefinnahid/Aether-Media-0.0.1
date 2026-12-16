import test from "node:test";
import assert from "node:assert/strict";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

function makeBaseParams(overrides: Record<string, any> = {}) {
  const calls: Array<[string, ...any[]]> = [];
  let subtitleDelay = 0;
  let loaderOpen = false;
  let downloadOpen = false;
  let encoderOpen = false;
  let mediaDetailsOpen = false;
  let settingsOpen = false;
  let prefsOpen = false;

  const video = {
    currentTime: 50,
    duration: 200,
    paused: false,
    ended: false,
    playbackRate: 1,
  };
  const audio = { currentTime: 0 };

  const params: any = {
    videoRef: { current: video },
    audioRef: { current: audio },
    audioSrcRef: { current: null },
    shakaRef: { current: null },
    isRemoteRemuxRef: { current: false },
    remoteRemuxSeekOffsetRef: { current: 10 },
    remoteRemuxDurationRef: { current: 200 },
    isAudioBufferingSeekRef: { current: false },
    bufferStallPlaybackRateRef: { current: null },
    playNextEntryRef: { current: () => calls.push(["nextEntry"]) },
    playPrevEntryRef: { current: () => calls.push(["prevEntry"]) },
    videoSrc: "https://example.com/video.mp4",
    isMuted: false,
    volume: 0.5,
    playbackSpeed: 1,
    duration: 200,
    isSettingsOpen: false,
    isEncoderOpen: false,
    isDownloadOpen: false,
    isLoaderOpen: false,
    isMediaDetailsOpen: false,
    isFullscreen: false,
    isPrefsOpen: false,
    selectedSubtitleId: "off",
    availableAudioTracks: [
      { id: "0", label: "English", index: 0 },
      { id: "1", label: "Japanese", index: 1 },
    ],
    selectedAudioTrackId: "0",
    audioTrack: "English",
    chapters: [],
    parts: [],
    setLoaderTab: (v: any) => calls.push(["setLoaderTab", v]),
    setLoaderOnlyPlaylist: (v: any) => calls.push(["setLoaderOnlyPlaylist", v]),
    setIsLoaderOpen: (u: any) => {
      loaderOpen = typeof u === "function" ? u(loaderOpen) : u;
      calls.push(["setIsLoaderOpen", loaderOpen]);
    },
    setIsDownloadOpen: (u: any) => {
      downloadOpen = typeof u === "function" ? u(downloadOpen) : u;
      calls.push(["setIsDownloadOpen", downloadOpen]);
    },
    setIsEncoderOpen: (u: any) => {
      encoderOpen = typeof u === "function" ? u(encoderOpen) : u;
      calls.push(["setIsEncoderOpen", encoderOpen]);
    },
    setIsMediaDetailsOpen: (u: any) => {
      mediaDetailsOpen = typeof u === "function" ? u(mediaDetailsOpen) : u;
      calls.push(["setIsMediaDetailsOpen", mediaDetailsOpen]);
    },
    setIsSettingsOpen: (u: any) => {
      settingsOpen = typeof u === "function" ? u(settingsOpen) : u;
      calls.push(["setIsSettingsOpen", settingsOpen]);
    },
    setIsPrefsOpen: (u: any) => {
      prefsOpen = typeof u === "function" ? u(prefsOpen) : u;
      calls.push(["setIsPrefsOpen", prefsOpen]);
    },
    setSubtitleDelay: (u: any) => {
      subtitleDelay = typeof u === "function" ? u(subtitleDelay) : u;
      calls.push(["setSubtitleDelay", subtitleDelay]);
    },
    setIsOnlineLoading: (v: any) => calls.push(["setIsOnlineLoading", v]),
    toggleFullscreen: () => calls.push(["toggleFullscreen"]),
    toggleMute: () => calls.push(["toggleMute"]),
    toggleCaptions: () => calls.push(["toggleCaptions"]),
    handleAudioTrackChange: (index: number, label: string) => calls.push(["audioTrack", index, label]),
    changeSpeed: (s: number) => calls.push(["changeSpeed", s]),
    applyVolume: (v: number) => calls.push(["applyVolume", v]),
    handlePlayPause: () => calls.push(["handlePlayPause"]),
    togglePip: () => calls.push(["togglePip"]),
    performRemoteRemuxSeek: (t: number) => calls.push(["remuxSeek", t]),
    triggerRipple: (side: string) => calls.push(["ripple", side]),
    showStatus: (icon: string, text?: string) => calls.push(["status", icon, text]),
    goToNextChapter: () => calls.push(["nextChapter"]),
    goToPrevChapter: () => calls.push(["prevChapter"]),
    goToNextPart: () => calls.push(["nextPart"]),
    goToPrevPart: () => calls.push(["prevPart"]),
    openLocalFileDialog: () => calls.push(["openLocalFileDialog"]),
    ...overrides,
  };

  return { params, calls, video, audio };
}

function keyEvent(key: string, extra: Record<string, any> = {}) {
  let prevented = false;
  return {
    key,
    code: extra.code ?? "",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => { prevented = true; },
    get prevented() { return prevented; },
    ...extra,
  } as any;
}

test("createPlayerKeyDownHandler handles Ctrl/Cmd modifier shortcuts and Escape priority order", async () => {
  const { createPlayerKeyDownHandler } = await importTsxModule("renderer/hooks/usePlayerKeyboardShortcuts.ts");

  const { params, calls } = makeBaseParams();
  const handler = createPlayerKeyDownHandler(params);

  const eO = keyEvent("o", { ctrlKey: true });
  handler(eO);
  assert.equal(eO.prevented, true);
  assert.deepEqual(calls.slice(0, 3), [
    ["setLoaderTab", "local"],
    ["setLoaderOnlyPlaylist", false],
    ["setIsLoaderOpen", true],
  ]);

  handler(keyEvent("d", { ctrlKey: true }));
  handler(keyEvent("e", { metaKey: true }));
  handler(keyEvent("i", { ctrlKey: true }));
  handler(keyEvent("s", { ctrlKey: true, shiftKey: true }));
  handler(keyEvent(",", { ctrlKey: true }));
  assert.ok(calls.some(([k, v]) => k === "setIsDownloadOpen" && v === true));
  assert.ok(calls.some(([k, v]) => k === "setIsEncoderOpen" && v === true));
  assert.ok(calls.some(([k, v]) => k === "setIsMediaDetailsOpen" && v === true));
  assert.ok(calls.some(([k, v]) => k === "setIsSettingsOpen" && v === true));
  assert.ok(calls.some(([k, v]) => k === "setIsPrefsOpen" && v === true));

  // Escape closes panels in strict priority order, ending with fullscreen
  const escCalls: string[] = [];
  createPlayerKeyDownHandler(
    makeBaseParams({
      isPrefsOpen: true,
      isSettingsOpen: true,
      setIsPrefsOpen: (v: boolean) => escCalls.push(`prefs:${v}`),
      setIsSettingsOpen: (v: boolean) => escCalls.push(`settings:${v}`),
    }).params,
  )(keyEvent("Escape"));
  assert.deepEqual(escCalls, ["prefs:false"]);

  const fsEscCalls: string[] = [];
  createPlayerKeyDownHandler(
    makeBaseParams({
      isFullscreen: true,
      toggleFullscreen: () => fsEscCalls.push("fs"),
    }).params,
  )(keyEvent("Escape"));
  assert.deepEqual(fsEscCalls, ["fs"]);
});

test("createPlayerKeyDownHandler handles playback, volume, seek, tracks, speed, and queue shortcuts", async () => {
  const { createPlayerKeyDownHandler } = await importTsxModule("renderer/hooks/usePlayerKeyboardShortcuts.ts");
  const origStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = { getItem: () => "5" };

  try {
    const { params, calls, video } = makeBaseParams();
    const handler = createPlayerKeyDownHandler(params);

    handler(keyEvent("g"));
    handler(keyEvent("h"));
    handler(keyEvent("f"));
    handler(keyEvent("m"));
    handler(keyEvent("v"));
    handler(keyEvent("a"));
    handler(keyEvent("Backspace"));
    handler(keyEvent("ArrowUp"));
    handler(keyEvent("ArrowDown"));
    handler(keyEvent(" "));
    handler(keyEvent("i"));
    handler(keyEvent("ArrowRight", { shiftKey: true }));
    assert.equal(video.currentTime, 80);
    handler(keyEvent("ArrowLeft", { shiftKey: true }));
    assert.equal(video.currentTime, 50);
    handler(keyEvent("l"));
    assert.equal(video.currentTime, 55);
    handler(keyEvent("j"));
    assert.equal(video.currentTime, 50);
    handler(keyEvent("5", { code: "Digit5" }));
    assert.equal(video.currentTime, 100);
    handler(keyEvent("PageUp"));
    handler(keyEvent("PageDown"));
    handler(keyEvent(">", { shiftKey: true }));
    handler(keyEvent("<", { shiftKey: true }));
    handler(keyEvent("n"));
    handler(keyEvent("p"));

    // Frame step only when paused
    video.paused = true;
    handler(keyEvent("."));
    assert.ok(video.currentTime > 100);

    assert.ok(calls.some(([k, v]) => k === "setSubtitleDelay" && v === -0.25));
    assert.ok(calls.some(([k]) => k === "toggleFullscreen"));
    assert.ok(calls.some(([k]) => k === "toggleMute"));
    assert.ok(calls.some(([k]) => k === "toggleCaptions"));
    assert.ok(calls.some(([k, idx, lbl]) => k === "audioTrack" && idx === 1 && lbl === "Japanese"));
    assert.ok(calls.some(([k, v]) => k === "changeSpeed" && v === 1));
    assert.ok(calls.some(([k, v]) => k === "applyVolume" && Math.abs(v - 0.55) < 1e-6));
    assert.ok(calls.some(([k, v]) => k === "applyVolume" && Math.abs(v - 0.45) < 1e-6));
    assert.ok(calls.some(([k]) => k === "handlePlayPause"));
    assert.ok(calls.some(([k]) => k === "togglePip"));
    assert.ok(calls.some(([k]) => k === "prevChapter"));
    assert.ok(calls.some(([k]) => k === "nextChapter"));
    assert.ok(calls.some(([k, v]) => k === "changeSpeed" && v === 1.25));
    assert.ok(calls.some(([k, v]) => k === "changeSpeed" && v === 0.75));
    assert.ok(calls.some(([k]) => k === "nextEntry"));
    assert.ok(calls.some(([k]) => k === "prevEntry"));
  } finally {
    (globalThis as any).localStorage = origStorage;
  }
});

test("createPlayerKeyDownHandler ignores shortcuts while typing in editable inputs", async () => {
  const { createPlayerKeyDownHandler } = await importTsxModule("renderer/hooks/usePlayerKeyboardShortcuts.ts");
  const origDoc = (globalThis as any).document;

  (globalThis as any).document = {
    activeElement: {
      tagName: "INPUT",
      type: "text",
      isContentEditable: false,
      getBoundingClientRect: () => ({ width: 100, height: 30 }),
      closest: () => null,
    },
  };

  try {
    const { params, calls } = makeBaseParams();
    createPlayerKeyDownHandler(params)(keyEvent("f"));
    assert.equal(calls.length, 0);
  } finally {
    (globalThis as any).document = origDoc;
  }
});
