export type TopMenuId =
  | "media"
  | "playback"
  | "audio"
  | "subtitle"
  | "video"
  | "tools"
  | "scraping";

export type OverflowableRightControlId =
  | "open"
  | "subtitles"
  | "playlists"
  | "download"
  | "pip"
  | "vr";

export interface ResponsiveLayoutInput {
  containerWidth: number;
  hasWindowControls: boolean;
  hasSubtitles: boolean;
  hasScrapingTab: boolean;
  isScrapingOnline: boolean;
  isLive: boolean;
}

export interface ResponsiveLayoutResult {
  topMenuMaxWidth: number;
  shouldAutoCollapseTopMenu: boolean;
  visibleTopMenuIds: TopMenuId[];
  overflowTopMenuIds: TopMenuId[];
  showTitleBar: boolean;
  titleMaxWidth: number;
  compactTime: boolean;
  compactControls: boolean;
  compactVolume: boolean;
  visibleRightIds: OverflowableRightControlId[];
  overflowRightIds: OverflowableRightControlId[];
}

const ALL_TOP_MENUS: { id: TopMenuId; approxWidth: number }[] = [
  { id: "media", approxWidth: 56 },
  { id: "playback", approxWidth: 74 },
  { id: "audio", approxWidth: 56 },
  { id: "subtitle", approxWidth: 68 },
  { id: "video", approxWidth: 56 },
  { id: "tools", approxWidth: 52 },
  { id: "scraping", approxWidth: 72 },
];

// Lowest priority first: items leave the right pill in this order as width tightens.
const RIGHT_OVERFLOW_DROP_ORDER: OverflowableRightControlId[] = [
  "vr",
  "playlists",
  "pip",
  "download",
  "open",
  "subtitles",
];

// Canonical left-to-right display order for right pill and overflow drop-up.
const RIGHT_DISPLAY_ORDER: OverflowableRightControlId[] = [
  "open",
  "subtitles",
  "playlists",
  "download",
  "pip",
  "vr",
];

/**
 * Computes non-overlapping top-menu visibility and YouTube-style adaptive
 * bottom-control overflow layout from the player's current pixel width.
 */
export function computeResponsiveLayout({
  containerWidth,
  hasWindowControls,
  hasSubtitles,
  hasScrapingTab,
  isScrapingOnline,
  isLive,
}: ResponsiveLayoutInput): ResponsiveLayoutResult {
  const safeWidth = Math.max(240, Number.isFinite(containerWidth) ? containerWidth : 1024);

  // Reserve left padding (16px), safety gap (12px), and right window buttons (140px) when visible.
  const reservedRightTop = hasWindowControls ? 168 : 32;
  const topMenuMaxWidth = Math.max(36, Math.floor(safeWidth - reservedRightTop));
  const shouldAutoCollapseTopMenu = topMenuMaxWidth < 176;

  const activeTopMenus = ALL_TOP_MENUS.filter((m) => m.id !== "scraping" || hasScrapingTab);
  // Divider + collapse toggle + left padding inside .topmenu-bar (~52px).
  const chromeWidth = 52;
  const fullTopMenusWidth = activeTopMenus.reduce((sum, item) => sum + item.approxWidth, 0);

  let visibleTopMenuIds: TopMenuId[] = [];
  let overflowTopMenuIds: TopMenuId[] = [];

  if (chromeWidth + fullTopMenusWidth <= topMenuMaxWidth) {
    visibleTopMenuIds = activeTopMenus.map((m) => m.id);
  } else {
    // Reserve ~36px for the "More (...)" overflow trigger inside .topmenu-bar.
    const availableForLabels = Math.max(0, topMenuMaxWidth - chromeWidth - 36);
    let used = 0;
    for (const item of activeTopMenus) {
      if (used + item.approxWidth <= availableForLabels) {
        visibleTopMenuIds.push(item.id);
        used += item.approxWidth;
      } else {
        overflowTopMenuIds.push(item.id);
      }
    }
  }

  // Bottom control bar layout math
  const compactControls = safeWidth <= 500;
  const compactVolume = safeWidth <= 540;
  const compactTime = !isLive && safeWidth <= 380;

  const horizontalPadding = safeWidth <= 768 ? 34 : 48;
  const barBudget = Math.max(180, Math.floor(safeWidth - horizontalPadding));

  const playPillW = compactControls ? 44 : 48;
  const mutePillW = compactControls ? 44 : 48;
  const leftGap = compactControls ? 6 : 8;
  const rightBtnW = compactControls ? 40 : 48;
  const rightPillPad = 8;

  const timePillW = isLive
    ? (compactControls ? 54 : 62)
    : compactTime
      ? (compactControls ? 68 : 74)
      : (compactControls ? 110 : 128);

  const leftBaseWidth = playPillW + leftGap + mutePillW + leftGap + timePillW;
  const leftToRightGap = 10;

  const activeRightSecondary = RIGHT_DISPLAY_ORDER.filter((id) => id !== "subtitles" || hasSubtitles);
  const pinnedRightWidth = rightPillPad + rightBtnW * 2; // settings + fullscreen
  const fullRightWidth = pinnedRightWidth + activeRightSecondary.length * rightBtnW;

  const idealTitleMax = isScrapingOnline ? 300 : 260;
  const minReadableTitle = isScrapingOnline ? 148 : 118;

  const remainingTitleWithAll = barBudget - leftBaseWidth - leftToRightGap - fullRightWidth;

  if (remainingTitleWithAll >= minReadableTitle) {
    return {
      topMenuMaxWidth,
      shouldAutoCollapseTopMenu,
      visibleTopMenuIds,
      overflowTopMenuIds,
      showTitleBar: true,
      titleMaxWidth: Math.min(idealTitleMax, Math.floor(remainingTitleWithAll)),
      compactTime,
      compactControls,
      compactVolume,
      visibleRightIds: activeRightSecondary,
      overflowRightIds: [],
    };
  }

  // When actively scraping/retrying, try overflowing low-priority right icons first so user sees status/stop.
  if (isScrapingOnline) {
    const hiddenSet = new Set<OverflowableRightControlId>();
    for (const dropId of RIGHT_OVERFLOW_DROP_ORDER) {
      if (!activeRightSecondary.includes(dropId)) continue;
      hiddenSet.add(dropId);
      const visCount = activeRightSecondary.length - hiddenSet.size;
      const rightW = pinnedRightWidth + (hiddenSet.size > 0 ? rightBtnW : 0) + visCount * rightBtnW;
      const remTitle = barBudget - leftBaseWidth - leftToRightGap - rightW;
      if (remTitle >= 120) {
        return {
          topMenuMaxWidth,
          shouldAutoCollapseTopMenu,
          visibleTopMenuIds,
          overflowTopMenuIds,
          showTitleBar: true,
          titleMaxWidth: Math.min(idealTitleMax, Math.floor(remTitle)),
          compactTime,
          compactControls,
          compactVolume,
          visibleRightIds: activeRightSecondary.filter((id) => !hiddenSet.has(id)),
          overflowRightIds: activeRightSecondary.filter((id) => hiddenSet.has(id)),
        };
      }
    }
  }

  // Hide the title bar to free space for control buttons.
  const availableForRight = barBudget - leftBaseWidth - leftToRightGap;
  if (availableForRight >= fullRightWidth) {
    return {
      topMenuMaxWidth,
      shouldAutoCollapseTopMenu,
      visibleTopMenuIds,
      overflowTopMenuIds,
      showTitleBar: false,
      titleMaxWidth: 0,
      compactTime,
      compactControls,
      compactVolume,
      visibleRightIds: activeRightSecondary,
      overflowRightIds: [],
    };
  }

  // Move secondary controls into the overflow drop-up until the pill fits within budget.
  const hiddenSet = new Set<OverflowableRightControlId>();
  for (const dropId of RIGHT_OVERFLOW_DROP_ORDER) {
    if (!activeRightSecondary.includes(dropId)) continue;
    hiddenSet.add(dropId);
    const visCount = activeRightSecondary.length - hiddenSet.size;
    // Always reserve rightBtnW for the '<' overflow toggle when hiddenSet.size > 0.
    const neededRightW = pinnedRightWidth + rightBtnW + visCount * rightBtnW;
    if (neededRightW <= availableForRight) {
      break;
    }
  }

  return {
    topMenuMaxWidth,
    shouldAutoCollapseTopMenu,
    visibleTopMenuIds,
    overflowTopMenuIds,
    showTitleBar: false,
    titleMaxWidth: 0,
    compactTime,
    compactControls,
    compactVolume,
    visibleRightIds: activeRightSecondary.filter((id) => !hiddenSet.has(id)),
    overflowRightIds: activeRightSecondary.filter((id) => hiddenSet.has(id)),
  };
}
