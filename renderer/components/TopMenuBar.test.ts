import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

function makeTopMenuProps(overrides: Record<string, any> = {}) {
  const noop = () => {};
  return {
    isCustomPipActive: false,
    isTopMenuExpanded: true,
    setIsTopMenuExpanded: noop,
    topMenuAutoCollapsedRef: { current: false },
    activeMenu: null,
    setActiveMenu: noop,
    activeSubmenu: null,
    setActiveSubmenu: noop,
    expandedOverflowTopSection: null,
    setExpandedOverflowTopSection: noop,
    topMenuMaxWidth: 720,
    visibleTopMenuIds: ["media", "playback", "audio", "subtitle"],
    overflowTopMenuIds: ["video", "tools"],
    showControls: true,
    isPlaying: false,
    isSettingsOpen: false,
    isOverflowMenuOpen: false,
    setShowControls: noop,
    setIsSettingsOpen: noop,
    clearTopMenuTimers: noop,
    openTopMenu: noop,
    closeTopMenuNow: noop,
    scheduleTopMenuClose: noop,
    openTopSubmenu: noop,
    scheduleTopSubmenuClose: noop,
    settingsCloseTimeoutRef: { current: null },
    videoRef: { current: null },
    duration: 120,
    playbackSpeed: 1,
    isMuted: false,
    volume: 1,
    isFullscreen: false,
    isAlwaysOnTop: false,
    caption: "Off",
    selectedSubtitleId: "off",
    availableTextTracks: [{ id: "sub-0", label: "English", badge: "SRT" }],
    availableAudioTracks: [{ id: "aud-0", label: "English", index: 0, badge: "AAC" }],
    selectedAudioTrackId: "aud-0",
    scrapingHeadless: true,
    scrapingStealth: true,
    scrapingAdblock: true,
    scrapingTimeout: 60,
    setLoaderTab: noop,
    setLoaderOnlyPlaylist: noop,
    setPlImportMode: noop,
    setIsLoaderOpen: noop,
    setIsMediaDetailsOpen: noop,
    setIsEncoderOpen: noop,
    setIsDownloadOpen: noop,
    setIsPrefsOpen: noop,
    setPrefsCategory: noop,
    probeCurrentMedia: noop,
    handlePlayPause: noop,
    handleStop: noop,
    changeSpeed: noop,
    handleAudioTrackChange: noop,
    applyVolume: noop,
    toggleMute: noop,
    selectSubtitle: async () => {},
    openSubtitleFileDialog: noop,
    toggleFullscreen: noop,
    togglePip: noop,
    handleScreenshot: noop,
    toggleAlwaysOnTop: noop,
    toggleScrapingHeadless: noop,
    toggleScrapingStealth: noop,
    toggleScrapingAdblock: noop,
    setScrapingTimeout: noop,
    ...overrides,
  };
}

test("TopMenuBar hides during custom PiP and renders top menus, active dropdown, and overflow accordion", async () => {
  const { TopMenuBar, TOP_MENU_TITLES } = await importTsxModule("renderer/components/TopMenuBar.tsx");

  assert.equal(TOP_MENU_TITLES.media, "Media");
  assert.equal(TOP_MENU_TITLES.scraping, "Scraping");

  const hiddenHtml = renderToStaticMarkup(
    React.createElement(TopMenuBar, makeTopMenuProps({ isCustomPipActive: true })),
  );
  assert.equal(hiddenHtml, "");

  const mediaDropdownHtml = renderToStaticMarkup(
    React.createElement(TopMenuBar, makeTopMenuProps({ activeMenu: "media" })),
  );
  assert.match(mediaDropdownHtml, /class="topmenu-bar /);
  assert.match(mediaDropdownHtml, /Open File/);
  assert.match(mediaDropdownHtml, /Open URL/);
  assert.match(mediaDropdownHtml, /Media Encoder/);
  assert.match(mediaDropdownHtml, /···/);

  const overflowAccordionHtml = renderToStaticMarkup(
    React.createElement(
      TopMenuBar,
      makeTopMenuProps({
        activeMenu: "more",
        expandedOverflowTopSection: "tools",
      }),
    ),
  );
  assert.match(overflowAccordionHtml, /topmenu-overflow-dropdown/);
  assert.match(overflowAccordionHtml, /Quick Settings/);
  assert.match(overflowAccordionHtml, /Always on Top/);

  const scrapingAccordionHtml = renderToStaticMarkup(
    React.createElement(
      TopMenuBar,
      makeTopMenuProps({
        overflowTopMenuIds: ["scraping"],
        activeMenu: "more",
        expandedOverflowTopSection: "scraping",
      }),
    ),
  );
  assert.match(scrapingAccordionHtml, /Headless Mode/);
  assert.match(scrapingAccordionHtml, /Stealth Plugin/);
  assert.match(scrapingAccordionHtml, /120s/);
});
