export const getLanguageDisplayName = (language?: string | null, label?: string | null) => {
  const cleanLanguage = String(language || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  const primaryLanguage = cleanLanguage.split("-")[0] || "";

  if (["pt-br"].includes(cleanLanguage)) return "Portuguese (Brazil)";
  if (["es-419", "es-mx"].includes(cleanLanguage)) return "Spanish (Latin America)";
  if (["zh-hans", "zh-cn"].includes(cleanLanguage)) return "Chinese (Simplified)";
  if (["zh-hant", "zh-tw", "zh-hk"].includes(cleanLanguage)) return "Chinese (Traditional)";

  if (["eng", "en", "english"].includes(primaryLanguage)) return "English";
  if (["ara", "ar", "arabic"].includes(primaryLanguage)) return "Arabic";
  if (["spa", "es", "spanish"].includes(primaryLanguage)) return "Spanish";
  if (["jpn", "ja", "japanese"].includes(primaryLanguage)) return "Japanese";
  if (["kor", "ko", "korean"].includes(primaryLanguage)) return "Korean";
  if (["chi", "zho", "zh", "chs", "cht", "chinese"].includes(primaryLanguage)) return "Chinese";
  if (["fre", "fra", "fr", "french"].includes(primaryLanguage)) return "French";
  if (["ger", "deu", "de", "german"].includes(primaryLanguage)) return "German";
  if (["hin", "hi", "hindi"].includes(primaryLanguage)) return "Hindi";
  if (["ind", "id", "in", "indonesian"].includes(primaryLanguage)) return "Indonesian";
  if (["tel", "te", "telugu"].includes(primaryLanguage)) return "Telugu";
  if (["tam", "ta", "tamil"].includes(primaryLanguage)) return "Tamil";
  if (["mal", "ml", "malayalam"].includes(primaryLanguage)) return "Malayalam";
  if (["kan", "kn", "kannada"].includes(primaryLanguage)) return "Kannada";
  if (["ben", "bn", "bangla", "bengali"].includes(primaryLanguage)) return "Bangla";
  if (["mar", "mr", "marathi"].includes(primaryLanguage)) return "Marathi";
  if (["guj", "gu", "gujarati"].includes(primaryLanguage)) return "Gujarati";
  if (["pun", "pan", "pa", "panjabi", "punjabi"].includes(primaryLanguage)) return "Punjabi";
  if (["por", "pt", "portuguese"].includes(primaryLanguage)) return "Portuguese";
  if (["rus", "ru", "russian"].includes(primaryLanguage)) return "Russian";
  if (["urd", "ur", "urdu"].includes(primaryLanguage)) return "Urdu";
  if (["ita", "it", "italian"].includes(primaryLanguage)) return "Italian";
  if (["tur", "tr", "turkish"].includes(primaryLanguage)) return "Turkish";
  if (["vie", "vi", "vietnamese"].includes(primaryLanguage)) return "Vietnamese";
  if (["tha", "th", "thai"].includes(primaryLanguage)) return "Thai";
  if (["pol", "pl", "polish"].includes(primaryLanguage)) return "Polish";
  if (["ukr", "uk", "ukrainian"].includes(primaryLanguage)) return "Ukrainian";
  if (["dut", "nld", "nl", "dutch"].includes(primaryLanguage)) return "Dutch";
  if (["gre", "ell", "el", "greek"].includes(primaryLanguage)) return "Greek";
  if (["swe", "sv", "swedish"].includes(primaryLanguage)) return "Swedish";
  if (["rum", "ron", "ro", "romanian"].includes(primaryLanguage)) return "Romanian";
  if (["hun", "hu", "hungarian"].includes(primaryLanguage)) return "Hungarian";
  if (["cze", "ces", "cs", "czech"].includes(primaryLanguage)) return "Czech";
  if (["per", "fas", "fa", "persian", "farsi"].includes(primaryLanguage)) return "Persian";
  if (["fil", "tgl", "tl", "filipino", "tagalog"].includes(primaryLanguage)) return "Filipino";

  const lowerLabel = String(label || "").trim().toLowerCase();
  if (/\beng(?:lish)?\b/.test(lowerLabel)) return "English";
  if (/\bara(?:bic)?\b/.test(lowerLabel)) return "Arabic";
  if (/\bspa(?:nish)?\b/.test(lowerLabel)) return "Spanish";
  if (/\bjpn|japanese\b/.test(lowerLabel)) return "Japanese";
  if (/\bkor|korean\b/.test(lowerLabel)) return "Korean";
  if (/\bchi|chinese\b/.test(lowerLabel)) return "Chinese";
  if (/\bger|german\b/.test(lowerLabel)) return "German";
  if (/\bfra|fre|french\b/.test(lowerLabel)) return "French";
  if (/\bhin|hindi\b/.test(lowerLabel)) return "Hindi";
  if (/\bind|indonesian\b/.test(lowerLabel)) return "Indonesian";
  if (/\btel|telugu\b/.test(lowerLabel)) return "Telugu";
  if (/\btam|tamil\b/.test(lowerLabel)) return "Tamil";
  if (/\bmal|malayalam\b/.test(lowerLabel)) return "Malayalam";
  if (/\bkan|kannada\b/.test(lowerLabel)) return "Kannada";
  if (/\bben|bengali\b/.test(lowerLabel)) return "Bengali";
  if (/\bmar|marathi\b/.test(lowerLabel)) return "Marathi";
  if (/\bguj|gujarati\b/.test(lowerLabel)) return "Gujarati";
  if (/\bpun|punjabi\b/.test(lowerLabel)) return "Punjabi";
  if (/\bpor|portuguese\b/.test(lowerLabel)) return "Portuguese";
  if (/\brus|russian\b/.test(lowerLabel)) return "Russian";
  if (/\burdu\b/.test(lowerLabel)) return "Urdu";
  if (/\bita|italian\b/.test(lowerLabel)) return "Italian";
  if (/\btur|turkish\b/.test(lowerLabel)) return "Turkish";
  if (/\bvie|vietnamese\b/.test(lowerLabel)) return "Vietnamese";
  if (/\btha|thai\b/.test(lowerLabel)) return "Thai";
  if (/\bpol|polish\b/.test(lowerLabel)) return "Polish";
  if (/\bukr|ukrainian\b/.test(lowerLabel)) return "Ukrainian";
  if (/\bdut|dutch\b/.test(lowerLabel)) return "Dutch";
  if (/\bgre|greek\b/.test(lowerLabel)) return "Greek";
  if (/\bswe|swedish\b/.test(lowerLabel)) return "Swedish";
  if (/\brum|romanian\b/.test(lowerLabel)) return "Romanian";
  if (/\bhun|hungarian\b/.test(lowerLabel)) return "Hungarian";
  if (/\bcze|czech\b/.test(lowerLabel)) return "Czech";
  if (/\bper|persian|farsi\b/.test(lowerLabel)) return "Persian";

  return "";
};

export const resolvePreferredAudioLanguage = (prefLang: string | null): string => {
  const code = String(prefLang || 'media').trim().toLowerCase();
  if (code === 'media') return 'media';
  if (code === 'system') {
    try {
      const navLang = navigator.language || (navigator.languages && navigator.languages[0]) || 'en';
      return navLang.split(/[-_]/)[0].toLowerCase();
    } catch {
      return 'en';
    }
  }
  return code;
};

export const cleanTrackName = (name: string | null | undefined, language?: string | null) => {
  if (!name) return "";
  let cleaned = String(name).replace(/[\s\-\[\]\(\)]*[A-Za-z0-9\-]+\.(?:com|org|net|me|co|tv|xyz|io|us|uk|in|biz|info|site|online)\b[\s\-\[\]\(\)]*/ig, '');
  // Strip trailing bracketed/parenthesized language tags: e.g. [eng], (hin), [en], [hi], [und]
  cleaned = cleaned.replace(/\s*[\(\[]\s*(?:[a-z]{2,3}|und)\s*[\)\]]\s*$/i, '');
  // Strip trailing or leading delimiter language tags: e.g. "- eng", "- hin", "– eng", ": hin"
  cleaned = cleaned.replace(/\s*[-–—:]\s*(?:[a-z]{2,3}|und)\s*$/i, '');
  cleaned = cleaned.replace(/^\s*(?:[a-z]{2,3}|und)\s*[-–—:]\s*/i, '');
  if (language) {
    const l = String(language).trim().toLowerCase();
    cleaned = cleaned.replace(new RegExp(`\\s*[-–—:]\\s*${l}\\s*$`, 'i'), '');
    cleaned = cleaned.replace(new RegExp(`\\s*[\\[\\(]\\s*${l}\\s*[\\]\\)]\\s*$`, 'i'), '');
  }
  cleaned = cleaned.replace(/^[\s\-\|:]+|[\s\-\|:]+$/g, '').trim();
  if (cleaned.startsWith('(') && !cleaned.includes(')')) cleaned = cleaned.slice(1).trim();
  if (cleaned.startsWith('[') && !cleaned.includes(']')) cleaned = cleaned.slice(1).trim();
  if (cleaned.endsWith(')') && !cleaned.includes('(')) cleaned = cleaned.slice(0, -1).trim();
  if (cleaned.endsWith(']') && !cleaned.includes('[')) cleaned = cleaned.slice(0, -1).trim();
  if (cleaned.includes('(') && !cleaned.includes(')')) cleaned += ')';
  if (cleaned.includes('[') && !cleaned.includes(']')) cleaned += ']';
  return cleaned;
};

export const buildLocalTrackTitle = (
  baseLabel: string,
  language?: string | null,
  disposition?: any,
  trackType?: 'audio' | 'subtitle'
) => {
  let cleanBase = cleanTrackName(String(baseLabel || "").trim(), language);
  const langName = getLanguageDisplayName(language || cleanBase);
  const lowerBase = cleanBase.toLowerCase();
  const cleanLang = String(language || "").trim().toLowerCase();

  // If cleanBase is just an ISO code or matches language / generic words, clear it so it doesn't duplicate
  if (
    lowerBase === cleanLang ||
    ["eng", "en", "hin", "hi", "und", "jpn", "ja", "spa", "es", "fre", "fra", "fr", "ger", "de", "kor", "ko", "chi", "zho", "zh"].includes(lowerBase) ||
    (langName && lowerBase === langName.toLowerCase()) ||
    lowerBase.startsWith("track ") ||
    lowerBase.startsWith("subtitle ") ||
    lowerBase.startsWith("audio track ") ||
    lowerBase.startsWith("audio ")
  ) {
    cleanBase = "";
  }

  // Determine disposition suffix (Forced, SDH, Commentary, etc.)
  let dispTag = "";
  const isForced = Number(disposition?.forced) === 1 || Boolean(disposition?.forced);
  const isHearingImpaired = Number(disposition?.hearing_impaired) === 1 || Boolean(disposition?.hearing_impaired) || Number(disposition?.captions) === 1;
  const isCommentary = Number(disposition?.comment) === 1 || Number(disposition?.commentary) === 1;
  const isDesc = Number(disposition?.descriptions) === 1 || Number(disposition?.visual_impaired) === 1;

  if (isForced && !/forced/i.test(cleanBase)) {
    dispTag = "Forced";
  } else if (isHearingImpaired && !/sdh|cc|impaired/i.test(cleanBase)) {
    dispTag = "SDH";
  } else if (isCommentary && !/commentary/i.test(cleanBase)) {
    dispTag = "Commentary";
  } else if (isDesc && !/descriptive|description/i.test(cleanBase)) {
    dispTag = "Audio Description";
  }

  // If cleanBase is a standalone tag like "SDH", "CC", "Forced", format it cleanly
  if (/^[\(\[]?(?:sdh|cc|forced|commentary|dubtitle|signs|songs)[\)\]]?$/i.test(cleanBase)) {
    dispTag = cleanBase.replace(/[\(\)\[\]]/g, '').toUpperCase();
    cleanBase = "";
  }

  // Construct base title:
  let finalTitle = "";
  if (cleanBase) {
    if (langName && !cleanBase.toLowerCase().includes(langName.toLowerCase())) {
      finalTitle = `${langName} - ${cleanBase}`;
    } else {
      finalTitle = cleanBase;
    }
  } else {
    finalTitle = langName || String(baseLabel || "").trim() || (trackType === 'subtitle' ? "Subtitle" : "Track");
  }

  // Append disposition tag if present and not already in finalTitle
  if (dispTag && !finalTitle.toLowerCase().includes(dispTag.toLowerCase())) {
    finalTitle = `${finalTitle} (${dispTag})`;
  }

  return finalTitle;
};

export const disambiguateTrackTitles = <T extends { title?: string | null; label?: string }>(tracks: T[]): T[] => {
  const counts = new Map<string, number>();
  for (const t of tracks) {
    const name = t.title || t.label || "";
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const seen = new Map<string, number>();
  return tracks.map((t) => {
    const name = t.title || t.label || "";
    if ((counts.get(name) || 0) > 1) {
      const idx = (seen.get(name) || 0) + 1;
      seen.set(name, idx);
      const uniqueName = `${name} (${idx})`;
      return { ...t, title: uniqueName, label: uniqueName };
    }
    return t;
  });
};

export const deriveLocalSubtitleBadge = (track: any, rawLabel: string) => {
  const candidates = [
    track?.format,
    track?.codec,
    track?.codecName,
    track?.codec_name,
    track?.type,
    track?.mimeType,
    rawLabel,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim());

  for (const value of candidates) {
    const lower = value.toLowerCase();
    if (/\bass\b|\bssa\b/.test(lower)) return "ASS";
    if (/\bsrt\b|subrip/.test(lower)) return "SRT";
    if (/\bvtt\b|webvtt/.test(lower)) return "VTT";
    if (/\bpgs\b/.test(lower)) return "PGS";
    if (/\bsub\b|vobsub/.test(lower)) return "SUB";
    if (/\bttml\b/.test(lower)) return "TTML";
  }

  return "SUB";
};

export const deriveLocalAudioBadge = (track: any, rawLabel: string) => {
  const candidates = [
    track?.format,
    track?.codec,
    track?.codecName,
    track?.codec_name,
    track?.mimeType,
    rawLabel,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim());

  for (const value of candidates) {
    const lower = value.toLowerCase();
    if (/\baac\b/.test(lower)) return "AAC";
    if (/\be-?ac-?3\b|\bddp\b|dolby digital plus/.test(lower)) return "EAC3";
    if (/\bac-?3\b|\bdd\b|dolby digital/.test(lower)) return "AC3";
    if (/\bmp3\b|mpeg layer 3/.test(lower)) return "MP3";
    if (/\bflac\b/.test(lower)) return "FLAC";
    if (/\bopus\b/.test(lower)) return "OPUS";
    if (/\bvorbis\b/.test(lower)) return "VORBIS";
    if (/\bpcm\b|\blpcm\b/.test(lower)) return "PCM";
    if (/\btruehd\b/.test(lower)) return "TRUEHD";
    if (/\bdts[- ]?hd\b/.test(lower)) return "DTS-HD";
    if (/\bdts\b/.test(lower)) return "DTS";
  }

  return "AUD";
};

export const formatTrackLabel = (baseLabel: string, language?: string | null, disposition?: any, trackType?: 'audio' | 'subtitle') => {
  return buildLocalTrackTitle(baseLabel, language, disposition, trackType);
};

export const stripTrackBadgePrefix = (rawTitle?: string | null, badge?: string | null): string => {
  const text = String(rawTitle || "").trim();
  if (badge) {
    const prefix = `[${badge}]`;
    if (text.startsWith(prefix)) return text.slice(prefix.length).trim();
  }
  return text.replace(/^\[[A-Z0-9_-]+\]\s*/i, "").trim() || text;
};

