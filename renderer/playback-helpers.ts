export interface AudioSwitchState {
  active: boolean;
  seq: number;
  phase: 'idle' | 'awaiting-ipc' | 'loading-audio' | 'restoring-primary';
  targetTime: number;
  resumeAfter: boolean;
  pendingAudioUrl: string | null;
}

export interface AudioSwitchReplyPayload {
  streamUrl?: string;
  audioUrl?: string | null;
  currentTime?: number;
  instant?: boolean;
}

export interface AudioSwitchMetrics {
  readyState: number;
  seeking: boolean;
  currentTime: number;
}

export type AudioSwitchReplyDecision =
  | { state: AudioSwitchState; action: 'ignore' }
  | {
      state: AudioSwitchState;
      action: 'load-separate-audio';
      audioUrl: string;
      targetTime: number;
      needsVideoSeek: boolean;
    }
  | {
      state: AudioSwitchState;
      action: 'restore-primary';
      targetTime: number;
      needsVideoSeek: boolean;
      resumeAfter: boolean;
    };

export type AudioSwitchReadinessDecision =
  | { decision: 'ignore' }
  | { decision: 'wait' }
  | { decision: 'seek-audio'; targetTime: number }
  | { decision: 'ready'; targetTime: number; resumeAfter: boolean };

/**
 * Resolve a bundled runtime asset path ('ass/jassub-worker.js', 'fonts/arial.ttf')
 * against the Electron HTTP loopback media server when available, falling back to
 * the renderer page URL.
 */
export function resolveRuntimeAssetUrl(
  assetPath: string,
  proxyOrigin?: string | null,
  locationHref?: string | null,
): string {
  const cleanPath = String(assetPath || '').replace(/^\/+/, '');
  if (!cleanPath) return '';

  const normalizedProxy = String(proxyOrigin || '').trim();
  if (/^https?:\/\//i.test(normalizedProxy)) {
    try {
      const base = normalizedProxy.endsWith('/') ? normalizedProxy : `${normalizedProxy}/`;
      return new URL(cleanPath, base).toString();
    } catch {
      // fall through to locationHref
    }
  }

  const href = String(locationHref || '').trim();
  if (href) {
    try {
      return new URL(cleanPath, href).toString();
    } catch {
      // fall through
    }
  }

  return `./${cleanPath}`;
}

/**
 * Chromium blocks `new Worker('http://127.0.0.1:.../...')` when the document runs on
 * `file://` (Electron production build). Detect cross-origin or `file://` contexts
 * so JASSUB boots the worker via a same-origin `Blob` wrapper while fetching WASM
 * and fonts over loopback HTTP with CORS headers.
 */
export function shouldUseBlobWorker(workerUrl: string, pageOrigin?: string | null): boolean {
  const urlStr = String(workerUrl || '').trim();
  if (!urlStr) return false;
  const origin = String(pageOrigin || '').trim();
  if (!origin || origin === 'null' || origin.startsWith('file:')) {
    return true;
  }
  try {
    return new URL(urlStr).origin !== origin;
  } catch {
    return false;
  }
}

/**
 * Strip UTF-8 BOM and NUL characters from ASS/SSA text so libass never hits EOF/parse errors.
 */
export function normalizeAssContent(rawText: string | null | undefined): string {
  return String(rawText || '').replace(/\uFEFF/g, '').replace(/\0/g, '');
}

/**
 * Decide whether an ASS update should be ignored, swap track in-place, or construct a fresh renderer.
 */
export function determineAssUpdateAction(
  renderedContent: string | null,
  nextContent: string | null,
  hasActiveInstance: boolean,
): 'noop' | 'setTrack' | 'init' {
  if (!nextContent) return 'noop';
  if (!hasActiveInstance) return 'init';
  return renderedContent === nextContent ? 'noop' : 'setTrack';
}

const normalizeFontKey = (value: string) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ');

/**
 * Build JASSUB `availableFonts` and deduplicated `fonts` preload array, prioritizing
 * fonts extracted from the media container while providing reliable bundled fallbacks.
 */
export function buildJassubFontConfig(params: {
  extractedFontUrls: string[];
  detectedAssFonts: string[];
  resolvedAvailableFonts: Record<string, string>;
  defaultFontUrl: string;
  extraFontUrls?: string[];
}): {
  availableFonts: Record<string, string>;
  fonts: string[];
  mappedCount: number;
  unmappedFonts: string[];
} {
  const {
    extractedFontUrls,
    detectedAssFonts,
    resolvedAvailableFonts,
    defaultFontUrl,
    extraFontUrls = [],
  } = params;

  const extractedFontMap: Record<string, string> = {};
  for (const fontUrl of extractedFontUrls) {
    if (!fontUrl) continue;
    let fontPathForName = fontUrl;
    if (/^https?:\/\//i.test(fontUrl)) {
      try {
        const parsed = new URL(fontUrl);
        fontPathForName = parsed.searchParams.get('path') || parsed.pathname || fontUrl;
      } catch {
        // Keep original URL string
      }
    }
    let decoded = fontPathForName;
    try {
      decoded = decodeURIComponent(fontPathForName);
    } catch {
      decoded = fontPathForName;
    }
    const fileName = decoded.split(/[\\/]/).pop() || '';
    const nameWithoutExt = fileName.replace(/\.[^/.]+$/, '');
    if (!nameWithoutExt) continue;

    const rawLower = nameWithoutExt.toLowerCase();
    const cleanNoDups = rawLower.replace(/_\d+$/, '');
    const spaceReplaced = cleanNoDups.replace(/[-_]+/g, ' ');
    const strippedAll = cleanNoDups.replace(/[-_\s]+/g, '');

    extractedFontMap[normalizeFontKey(nameWithoutExt)] = fontUrl;
    extractedFontMap[rawLower] = fontUrl;
    extractedFontMap[cleanNoDups] = fontUrl;
    extractedFontMap[spaceReplaced] = fontUrl;
    extractedFontMap[strippedAll] = fontUrl;

    if (cleanNoDups.startsWith('times')) {
      extractedFontMap['times new roman'] = fontUrl;
      extractedFontMap['timesnewroman'] = fontUrl;
    } else if (cleanNoDups.startsWith('comic')) {
      extractedFontMap['comic sans ms'] = fontUrl;
      extractedFontMap['comicsansms'] = fontUrl;
      extractedFontMap['comic sans'] = fontUrl;
    } else if (cleanNoDups.startsWith('arial')) {
      extractedFontMap['arial'] = fontUrl;
    } else if (cleanNoDups.startsWith('georgia')) {
      extractedFontMap['georgia'] = fontUrl;
    } else if (cleanNoDups.startsWith('tahoma')) {
      extractedFontMap['tahoma'] = fontUrl;
    } else if (cleanNoDups.startsWith('impact')) {
      extractedFontMap['impact'] = fontUrl;
    }
  }

  const availableFonts: Record<string, string> = {
    'liberation sans': defaultFontUrl,
    ...resolvedAvailableFonts,
    ...extractedFontMap,
  };

  const resolveFontUrl = (fontName: string): string | undefined => {
    const key = normalizeFontKey(fontName);
    const stripped = key.replace(/[-_\s]+/g, '');
    const lower = fontName.toLowerCase();
    return (
      availableFonts[key] ||
      availableFonts[stripped] ||
      availableFonts[lower] ||
      resolvedAvailableFonts[key] ||
      resolvedAvailableFonts[stripped]
    );
  };

  const fontsSet = new Set<string>();
  const addFont = (url?: string | null) => {
    if (url && typeof url === 'string' && url.trim()) {
      fontsSet.add(url.trim());
    }
  };

  addFont(defaultFontUrl);
  for (const extraUrl of extraFontUrls) {
    addFont(extraUrl);
  }
  const unmappedFonts: string[] = [];
  for (const fontName of detectedAssFonts) {
    const resolved = resolveFontUrl(fontName);
    if (resolved) {
      addFont(resolved);
    } else {
      unmappedFonts.push(fontName);
    }
  }
  for (const extractedUrl of extractedFontUrls) {
    addFont(extractedUrl);
  }

  return {
    availableFonts,
    fonts: Array.from(fontsSet),
    mappedCount: Math.max(0, detectedAssFonts.length - unmappedFonts.length),
    unmappedFonts,
  };
}

export function createAudioSwitchState(seq = 0): AudioSwitchState {
  return {
    active: false,
    seq,
    phase: 'idle',
    targetTime: 0,
    resumeAfter: false,
    pendingAudioUrl: null,
  };
}

export function beginAudioSwitch(
  seq: number,
  targetTime: number,
  resumeAfter: boolean,
): AudioSwitchState {
  const safeTime = Number.isFinite(targetTime) && targetTime >= 0 ? targetTime : 0;
  return {
    active: true,
    seq,
    phase: 'awaiting-ipc',
    targetTime: safeTime,
    resumeAfter: !!resumeAfter,
    pendingAudioUrl: null,
  };
}

export function applyAudioSwitchReply(
  state: AudioSwitchState,
  expectedSeq: number,
  payload: AudioSwitchReplyPayload,
  currentVideoTime: number,
): AudioSwitchReplyDecision {
  if (!state.active || state.seq !== expectedSeq) {
    return { state, action: 'ignore' };
  }

  const targetTime =
    typeof payload.currentTime === 'number' && Number.isFinite(payload.currentTime)
      ? Math.max(0, payload.currentTime)
      : state.targetTime;

  const needsVideoSeek =
    !payload.instant || Math.abs((Number.isFinite(currentVideoTime) ? currentVideoTime : 0) - targetTime) > 0.25;

  if (payload.audioUrl) {
    const nextState: AudioSwitchState = {
      ...state,
      phase: 'loading-audio',
      targetTime,
      pendingAudioUrl: payload.audioUrl,
    };
    return {
      state: nextState,
      action: 'load-separate-audio',
      audioUrl: payload.audioUrl,
      targetTime,
      needsVideoSeek,
    };
  }

  const nextState: AudioSwitchState = {
    ...state,
    phase: 'restoring-primary',
    targetTime,
    pendingAudioUrl: null,
  };
  return {
    state: nextState,
    action: 'restore-primary',
    targetTime,
    needsVideoSeek,
    resumeAfter: state.resumeAfter,
  };
}

export function shouldHoldFreezeForAudioSwitch(state: AudioSwitchState): boolean {
  return !!state.active;
}

export function evaluateAudioSwitchReadiness(
  state: AudioSwitchState,
  metrics: AudioSwitchMetrics,
): AudioSwitchReadinessDecision {
  if (!state.active || state.phase !== 'loading-audio') {
    return { decision: 'ignore' };
  }

  if (metrics.readyState < 1 || metrics.seeking) {
    return { decision: 'wait' };
  }

  if (state.targetTime > 0.25 && Math.abs(metrics.currentTime - state.targetTime) > 0.75) {
    return { decision: 'seek-audio', targetTime: state.targetTime };
  }

  if (metrics.readyState < 3) {
    return { decision: 'wait' };
  }

  return {
    decision: 'ready',
    targetTime: state.targetTime,
    resumeAfter: state.resumeAfter,
  };
}

export function finishAudioSwitch(currentSeq: number): AudioSwitchState {
  return createAudioSwitchState(currentSeq);
}
