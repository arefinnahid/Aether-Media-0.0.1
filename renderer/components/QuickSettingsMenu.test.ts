import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

function makeQuickSettingsProps(overrides: Record<string, any> = {}) {
  const noop = () => {};
  return {
    isSettingsOpen: true,
    settingsMenuRef: { current: null },
    activeSubmenu: null,
    setActiveSubmenu: noop,
    quality: "1080p",
    qualityOptions: [
      { label: "Auto", value: "Auto", format: "UND" },
      { label: "1080p · 4.2M", value: "1", format: "MP4" },
      { label: "720p (2.5 Mbps)", value: "2", format: "MP4" },
    ],
    selectedQualityValueRef: { current: "1" },
    playbackSpeed: 1.25,
    caption: "English",
    selectedSubtitleLabel: "English",
    selectedSubtitleId: "sub-1",
    availableTextTracks: [{ id: "sub-1", label: "English", badge: "VTT" }],
    audioTrack: "Japanese",
    selectedAudioTrackId: "aud-1",
    availableAudioTracks: [
      { id: "aud-1", label: "[AAC] Japanese", title: "[AAC] Japanese", index: 0, badge: "AAC" },
    ],
    streamVideoCodec: "h264",
    streamAudioCodec: "aac",
    hdrType: "HDR10",
    isDemuxedLocalFile: false,
    changeSpeed: noop,
    handleQualityChange: noop,
    setCaption: noop,
    setSelectedSubtitleLabel: noop,
    setSelectedSubtitleId: noop,
    setSubtitles: noop,
    setEmbeddedSubtitleText: noop,
    disableAssMode: noop,
    disableEmbeddedTracks: noop,
    applyDemuxTrackState: noop,
    openSubtitleFileDialog: noop,
    selectSubtitle: async () => {},
    handleAudioTrackChange: noop,
    setAudioTrack: noop,
    setSelectedAudioTrackId: noop,
    ...overrides,
  };
}

test("parseQualityOptionLabel splits middot and parenthesized bitrate suffixes accurately", async () => {
  const { parseQualityOptionLabel } = await importTsxModule("renderer/components/QuickSettingsMenu.tsx");

  assert.deepEqual(parseQualityOptionLabel("1080p · 4.2M"), {
    baseLabel: "1080p",
    bitrateStr: "4.2 Mbps",
  });
  assert.deepEqual(parseQualityOptionLabel("720p (2.5 Mbps)"), {
    baseLabel: "720p",
    bitrateStr: "2.5 Mbps",
  });
  assert.deepEqual(parseQualityOptionLabel("Auto"), {
    baseLabel: "Auto",
    bitrateStr: null,
  });
});

test("QuickSettingsMenu renders main pane and quality, speed, captions, and audio submenus", async () => {
  const { QuickSettingsMenu } = await importTsxModule("renderer/components/QuickSettingsMenu.tsx");

  const mainHtml = renderToStaticMarkup(
    React.createElement(QuickSettingsMenu, makeQuickSettingsProps({ activeSubmenu: null })),
  );
  assert.match(mainHtml, /settings-menu .*active/);
  assert.match(mainHtml, /Playback speed/);
  assert.match(mainHtml, /1\.25x/);
  assert.match(mainHtml, /Quality/);

  const qualityHtml = renderToStaticMarkup(
    React.createElement(QuickSettingsMenu, makeQuickSettingsProps({ activeSubmenu: "quality" })),
  );
  assert.match(qualityHtml, /4\.2 Mbps/);
  assert.match(qualityHtml, /H264/);
  assert.match(qualityHtml, /HDR10/);

  const speedHtml = renderToStaticMarkup(
    React.createElement(QuickSettingsMenu, makeQuickSettingsProps({ activeSubmenu: "speed" })),
  );
  assert.match(speedHtml, /1\.25x/);
  assert.match(speedHtml, /speed-slider/);

  const captionsHtml = renderToStaticMarkup(
    React.createElement(QuickSettingsMenu, makeQuickSettingsProps({ activeSubmenu: "captions" })),
  );
  assert.match(captionsHtml, /VTT/);
  assert.match(captionsHtml, /English/);

  const audioHtml = renderToStaticMarkup(
    React.createElement(QuickSettingsMenu, makeQuickSettingsProps({ activeSubmenu: "audio" })),
  );
  assert.match(audioHtml, /AAC/);
  assert.match(audioHtml, /Japanese/);
  assert.equal(audioHtml.includes("[AAC] Japanese"), false);

  const autoQualityHtml = renderToStaticMarkup(
    React.createElement(
      QuickSettingsMenu,
      makeQuickSettingsProps({
        activeSubmenu: "quality",
        quality: "Auto (720p)",
        selectedQualityValueRef: { current: "-1" },
        qualityOptions: [
          { label: "Auto", value: "-1", format: "DASH" },
          { label: "1080p", value: "1", format: "DASH" },
          { label: "720p", value: "2", format: "DASH" },
        ],
      }),
    ),
  );
  assert.match(autoQualityHtml, /Auto \(720p\)/);
  assert.match(autoQualityHtml, /class="settings-item selected"[^>]*>.*?<span class="truncate">Auto<\/span>/);
});
