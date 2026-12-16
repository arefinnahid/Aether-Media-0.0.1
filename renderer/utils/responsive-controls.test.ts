import test from "node:test";
import assert from "node:assert/strict";
import { computeResponsiveLayout } from "./responsive-controls.ts";

test("wide viewport keeps all top menus, title bar, and all right controls visible", () => {
  const layout = computeResponsiveLayout({
    containerWidth: 1200,
    hasWindowControls: true,
    hasSubtitles: true,
    hasScrapingTab: true,
    isScrapingOnline: false,
    isLive: false,
  });

  assert.equal(layout.shouldAutoCollapseTopMenu, false);
  assert.equal(layout.overflowTopMenuIds.length, 0);
  assert.equal(layout.visibleTopMenuIds.length, 7);
  assert.equal(layout.showTitleBar, true);
  assert.equal(layout.titleMaxWidth, 260);
  assert.deepEqual(layout.overflowRightIds, []);
  assert.equal(layout.visibleRightIds.length, 6);
});

test("medium-narrow viewport overflows top menus without overlapping window buttons and hides title bar cleanly", () => {
  const layout = computeResponsiveLayout({
    containerWidth: 580,
    hasWindowControls: true,
    hasSubtitles: true,
    hasScrapingTab: true,
    isScrapingOnline: false,
    isLive: false,
  });

  assert.equal(layout.topMenuMaxWidth, 412);
  assert.ok(layout.overflowTopMenuIds.length > 0);
  assert.ok(layout.visibleTopMenuIds.length > 0);
  assert.equal(layout.showTitleBar, false);
});

test("narrow viewport moves secondary right controls into YouTube-style drop-up while preserving Settings & Fullscreen", () => {
  const layout = computeResponsiveLayout({
    containerWidth: 420,
    hasWindowControls: true,
    hasSubtitles: true,
    hasScrapingTab: true,
    isScrapingOnline: false,
    isLive: false,
  });

  assert.equal(layout.showTitleBar, false);
  assert.equal(layout.compactControls, true);
  assert.ok(layout.overflowRightIds.includes("vr"));
  assert.ok(layout.overflowRightIds.includes("playlists"));
  assert.ok(layout.overflowRightIds.length >= 4);
});

test("ultra-narrow viewport auto-collapses top menu and uses compact time to avoid clipping", () => {
  const layout = computeResponsiveLayout({
    containerWidth: 320,
    hasWindowControls: true,
    hasSubtitles: true,
    hasScrapingTab: false,
    isScrapingOnline: false,
    isLive: false,
  });

  assert.equal(layout.shouldAutoCollapseTopMenu, true);
  assert.equal(layout.compactTime, true);
  assert.equal(layout.compactVolume, true);
  assert.equal(layout.showTitleBar, false);
  assert.equal(layout.visibleRightIds.length, 0);
  assert.equal(layout.overflowRightIds.length, 6);
});

test("omits CC subtitles control from inline and overflow slots when hasSubtitles is false", () => {
  const wide = computeResponsiveLayout({
    containerWidth: 1200,
    hasWindowControls: true,
    hasSubtitles: false,
    hasScrapingTab: true,
    isScrapingOnline: false,
    isLive: false,
  });
  assert.equal(wide.visibleRightIds.includes("subtitles"), false);
  assert.equal(wide.overflowRightIds.includes("subtitles"), false);

  const narrow = computeResponsiveLayout({
    containerWidth: 320,
    hasWindowControls: true,
    hasSubtitles: false,
    hasScrapingTab: false,
    isScrapingOnline: false,
    isLive: false,
  });
  assert.equal(narrow.visibleRightIds.includes("subtitles"), false);
  assert.equal(narrow.overflowRightIds.includes("subtitles"), false);
});
