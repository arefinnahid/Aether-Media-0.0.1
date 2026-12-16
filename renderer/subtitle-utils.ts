import React from "react";

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export interface ImageSubtitleInfo {
  isImageBased: true;
  renderMode: string;
  subtitleIndex: number;
  codec: string;
}

export type ExtractedSubtitlesPayload =
  | SubtitleCue[]
  | {
      isImageBased?: boolean;
      renderMode?: string;
      subtitleIndex?: number;
      codec?: string;
      cues?: SubtitleCue[];
    };

const SAFE_COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/;
const ALLOWED_INLINE_TAGS = new Set(["b", "i", "u", "br", "font", "span"]);

function extractSafeColor(attrText: string): string | null {
  if (!attrText) return null;
  // Check color="..." or color='...' or color=...
  const colorAttr = attrText.match(/\bcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
  if (colorAttr) {
    const candidate = (colorAttr[1] ?? colorAttr[2] ?? colorAttr[3] ?? "").trim();
    if (SAFE_COLOR_RE.test(candidate)) return candidate;
  }
  // Check style="...color: ..."
  const styleAttr = attrText.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (styleAttr) {
    const styleBody = styleAttr[1] ?? styleAttr[2] ?? "";
    const colorRule = styleBody.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i);
    if (colorRule && colorRule[1]) {
      const candidate = colorRule[1].trim();
      if (SAFE_COLOR_RE.test(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Strip unsafe HTML tags and ALL event/unsafe attributes from subtitle cues.
 * Only parameterless <b>, <i>, <u>, <br> and safe color attributes on <font>/<span> survive.
 */
export function sanitizeCueHtml(raw: string): string {
  const normalized = String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const noTimingTags = normalized
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\d+:\d+[\d:.]*>/g, "")
    .replace(/<c[^>]*>/gi, "")
    .replace(/<\/c>/gi, "");

  // Drop dangerous container elements and their inner contents if present
  const noBlocks = noTimingTags.replace(/<(script|style|iframe|object|embed|svg)[^>]*>[\s\S]*?<\/\1>/gi, "");

  const sanitizedTags = noBlocks.replace(/<(\/?)([a-zA-Z0-9-]+)([^>]*)>/g, (_match, slash: string, rawTag: string, attrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_INLINE_TAGS.has(tag)) return "";
    if (slash) {
      return tag === "br" ? "" : `</${tag}>`;
    }
    if (tag === "br") return "<br>";
    if (tag === "font" || tag === "span") {
      const safeColor = extractSafeColor(attrs);
      return safeColor ? `<${tag} data-color="${safeColor}">` : `<${tag}>`;
    }
    return `<${tag}>`;
  });

  return sanitizedTags.replace(/\n/g, "<br>");
}

interface ActiveFrame {
  tag: "b" | "i" | "u" | "font" | "span";
  color?: string;
  children: React.ReactNode[];
}

/**
 * Render sanitized subtitle markup as pure React JSX nodes with zero innerHTML injection.
 */
export function renderSafeSubtitleNodes(raw: string): React.ReactNode[] {
  const clean = sanitizeCueHtml(raw);
  const rootChildren: React.ReactNode[] = [];
  const stack: ActiveFrame[] = [];
  const tokenRe = /<(\/?)(b|i|u|br|font|span)(?:\s+data-color="([^"]*)")?>/gi;

  let keyCounter = 0;
  let lastIdx = 0;

  const pushNode = (node: React.ReactNode) => {
    const top = stack[stack.length - 1];
    if (top) {
      top.children.push(node);
    } else {
      rootChildren.push(node);
    }
  };

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(clean)) !== null) {
    if (match.index > lastIdx) {
      pushNode(clean.slice(lastIdx, match.index));
    }
    lastIdx = tokenRe.lastIndex;

    const isClosing = match[1] === "/";
    const rawTag = match[2];
    if (!rawTag) continue;
    const tag = rawTag.toLowerCase() as "b" | "i" | "u" | "br" | "font" | "span";
    const color = match[3] && SAFE_COLOR_RE.test(match[3]) ? match[3] : undefined;

    if (tag === "br") {
      pushNode(React.createElement("br", { key: `sub-br-${keyCounter++}` }));
      continue;
    }

    if (!isClosing) {
      stack.push({ tag, color, children: [] });
    } else {
      // Find matching open tag from top of stack
      let foundIdx = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]?.tag === tag) {
          foundIdx = i;
          break;
        }
      }
      if (foundIdx === -1) continue;
      while (stack.length > foundIdx) {
        const frame = stack.pop();
        if (!frame) break;
        const elementKey = `sub-${frame.tag}-${keyCounter++}`;
        const el =
          frame.tag === "b" || frame.tag === "i" || frame.tag === "u"
            ? React.createElement(frame.tag, { key: elementKey }, ...frame.children)
            : React.createElement(
                "span",
                { key: elementKey, style: frame.color ? { color: frame.color } : undefined },
                ...frame.children
              );
        pushNode(el);
      }
    }
  }

  if (lastIdx < clean.length) {
    pushNode(clean.slice(lastIdx));
  }

  // Close any unclosed formatting frames safely
  while (stack.length > 0) {
    const frame = stack.pop()!;
    const elementKey = `sub-${frame.tag}-${keyCounter++}`;
    const el =
      frame.tag === "b" || frame.tag === "i" || frame.tag === "u"
        ? React.createElement(frame.tag, { key: elementKey }, ...frame.children)
        : React.createElement(
            "span",
            { key: elementKey, style: frame.color ? { color: frame.color } : undefined },
            ...frame.children
          );
    pushNode(el);
  }

  return rootChildren;
}

/**
 * Normalize `extracted-subtitles` IPC payloads into a safe SubtitleCue[] array
 * and optional image-subtitle metadata without ever returning a non-array cue list.
 */
export function normalizeExtractedSubtitlesPayload(payload: ExtractedSubtitlesPayload | unknown): {
  cues: SubtitleCue[];
  imageInfo: ImageSubtitleInfo | null;
} {
  if (Array.isArray(payload)) {
    return {
      cues: payload.map((cue) => ({
        start: Number(cue?.start || 0),
        end: Number(cue?.end || 0),
        text: sanitizeCueHtml(String(cue?.text || "")),
      })),
      imageInfo: null,
    };
  }

  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const rawCues = Array.isArray(obj.cues) ? obj.cues : [];
    const cues: SubtitleCue[] = rawCues.map((cue: any) => ({
      start: Number(cue?.start || 0),
      end: Number(cue?.end || 0),
      text: sanitizeCueHtml(String(cue?.text || "")),
    }));

    if (obj.isImageBased) {
      return {
        cues,
        imageInfo: {
          isImageBased: true,
          renderMode: String(obj.renderMode || "canvas_overlay"),
          subtitleIndex: Number(obj.subtitleIndex ?? 0),
          codec: String(obj.codec || "image_subtitle"),
        },
      };
    }

    return { cues, imageInfo: null };
  }

  return { cues: [], imageInfo: null };
}

export type SubtitleTrackSource =
  | { type: "shaka"; shakaTrackId: number | string }
  | { type: "extracted"; url: string }
  | { type: "demux"; trackIndex: number }
  | { type: "native"; trackIndex: number }
  | { type: "custom"; rawText: string };

export interface SubtitleTrack {
  id: string;
  label: string;
  badge?: string | null;
  format?: string | null;
  title?: string | null;
  disposition?: any;
  source: SubtitleTrackSource;
}

export interface SubtitleAvailabilityInput {
  availableTextTracks: SubtitleTrack[];
  subtitles: SubtitleCue[];
  assMode: boolean;
  embeddedSubtitleText: string;
  selectedSubtitleId: string;
}

export function computeHasSubtitlesAvailable(input: SubtitleAvailabilityInput): boolean {
  return (
    input.availableTextTracks.length > 0 ||
    input.subtitles.length > 0 ||
    input.assMode ||
    Boolean(input.embeddedSubtitleText) ||
    (Boolean(input.selectedSubtitleId) && input.selectedSubtitleId !== "off")
  );
}

export const isAssSubtitleContent = (text: string): boolean =>
  /\[Script Info\]|\[V4\+? Styles\]|^Dialogue:/mi.test(String(text || "").trim());

export const parseSubtitleTime = (timeStr: string): number => {
  const parts = String(timeStr || "").replace(",", ".").split(":");
  let seconds = 0;
  if (parts.length === 3) {
    seconds = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
  } else if (parts.length === 2) {
    seconds = parseInt(parts[0]) * 60 + parseFloat(parts[1]);
  }
  return seconds;
};

export const parseSubtitles = (text: string): SubtitleCue[] => {
  const normalized = String(text || "").replace(/\r\n/g, "\n").replace(/^\uFEFF/, "");
  const trimmed = normalized.trim();
  const cues: SubtitleCue[] = [];

  if (!trimmed) return cues;

  if (/\[Script Info\]|\[V4\+? Styles\]|^Dialogue:/mi.test(trimmed)) {
    const lines = trimmed.split("\n");
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("Dialogue:")) continue;
      const payload = line.slice("Dialogue:".length).trim();
      const parts = payload.split(",");
      if (parts.length < 10) continue;
      const startStr = parts[1]?.trim() || "0:00:00.00";
      const endStr = parts[2]?.trim() || startStr;
      const textPart = parts.slice(9).join(",").trim();
      const cleanedText = textPart
        .replace(/\{\\[^}]*\}/g, "")
        .replace(/\\N/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\h/g, " ")
        .trim();
      if (!cleanedText) continue;
      cues.push({
        start: parseSubtitleTime(startStr),
        end: parseSubtitleTime(endStr),
        text: sanitizeCueHtml(cleanedText),
      });
    }
    return cues;
  }

  const blocks = trimmed.split(/\n\s*\n/);
  blocks.forEach((block) => {
    const lines = block.split("\n");
    if (lines.length > 0 && /^\d+$/.test(lines[0].trim())) {
      lines.shift();
    }
    if (lines.length > 0 && lines[0].includes("-->")) {
      const [startStr, endStr] = lines[0].split("-->");
      cues.push({
        start: parseSubtitleTime(startStr.trim()),
        end: parseSubtitleTime(endStr.trim()),
        text: sanitizeCueHtml(lines.slice(1).join("\n").trim()),
      });
    } else if (lines.length > 1 && lines[1].includes("-->")) {
      const [startStr, endStr] = lines[1].split("-->");
      cues.push({
        start: parseSubtitleTime(startStr.trim()),
        end: parseSubtitleTime(endStr.trim()),
        text: sanitizeCueHtml(lines.slice(2).join("\n").trim()),
      });
    }
  });
  return cues;
};
