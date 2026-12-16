'use strict';

/**
 * media-metadata.cjs
 * ──────────────────
 * Normalizes YouTube BCP-47 language codes to ISO 639-2 three-letter MKV codes,
 * formats human-readable audio track titles, and maps content roles to clean
 * FFmpeg MKV stream dispositions (`default`, `original`, `dub`, `visual_impaired`).
 */

const ISO2_TO_ISO3 = {
  af: 'afr',
  am: 'amh',
  ar: 'ara',
  az: 'aze',
  be: 'bel',
  bg: 'bul',
  bn: 'ben',
  bo: 'bod',
  bs: 'bos',
  ca: 'cat',
  cs: 'ces',
  cy: 'cym',
  da: 'dan',
  de: 'deu',
  el: 'ell',
  en: 'eng',
  es: 'spa',
  et: 'est',
  eu: 'eus',
  fa: 'fas',
  fi: 'fin',
  fil: 'fil',
  fr: 'fra',
  ga: 'gle',
  gl: 'glg',
  gu: 'guj',
  he: 'heb',
  hi: 'hin',
  hr: 'hrv',
  hu: 'hun',
  hy: 'hye',
  id: 'ind',
  in: 'ind', // legacy Java/YouTube alias for Indonesian
  is: 'isl',
  it: 'ita',
  iw: 'heb', // legacy alias for Hebrew
  ja: 'jpn',
  jv: 'jav',
  jw: 'jav', // legacy alias for Javanese
  ka: 'kat',
  kk: 'kaz',
  km: 'khm',
  kn: 'kan',
  ko: 'kor',
  ky: 'kir',
  la: 'lat',
  lo: 'lao',
  lt: 'lit',
  lv: 'lav',
  mk: 'mkd',
  ml: 'mal',
  mn: 'mon',
  mr: 'mar',
  ms: 'msa',
  my: 'mya',
  nb: 'nob',
  ne: 'nep',
  nl: 'nld',
  nn: 'nno',
  no: 'nor',
  or: 'ori',
  pa: 'pan',
  pl: 'pol',
  ps: 'pus',
  pt: 'por',
  ro: 'ron',
  ru: 'rus',
  si: 'sin',
  sk: 'slk',
  sl: 'slv',
  so: 'som',
  sq: 'sqi',
  sr: 'srp',
  su: 'sun',
  sv: 'swe',
  sw: 'swa',
  ta: 'tam',
  te: 'tel',
  tg: 'tgk',
  th: 'tha',
  tk: 'tuk',
  tl: 'fil', // Tagalog -> Filipino
  tr: 'tur',
  uk: 'ukr',
  ur: 'urd',
  uz: 'uzb',
  vi: 'vie',
  yi: 'yid',
  zh: 'zho',
  zu: 'zul',
};

const ISO3_CANONICAL = {
  alb: 'sqi',
  arm: 'hye',
  baq: 'eus',
  bur: 'mya',
  chi: 'zho',
  chs: 'zho',
  cht: 'zho',
  cze: 'ces',
  dut: 'nld',
  fre: 'fra',
  geo: 'kat',
  ger: 'deu',
  gre: 'ell',
  ice: 'isl',
  mac: 'mkd',
  may: 'msa',
  per: 'fas',
  pun: 'pan',
  rum: 'ron',
  slo: 'slk',
  tgl: 'fil',
  tib: 'bod',
  wel: 'cym',
};

const DISPLAY_NAMES = {
  afr: 'Afrikaans',
  amh: 'Amharic',
  ara: 'Arabic',
  aze: 'Azerbaijani',
  bel: 'Belarusian',
  ben: 'Bangla',
  bod: 'Tibetan',
  bos: 'Bosnian',
  bul: 'Bulgarian',
  cat: 'Catalan',
  ces: 'Czech',
  cym: 'Welsh',
  dan: 'Danish',
  deu: 'German',
  ell: 'Greek',
  eng: 'English',
  est: 'Estonian',
  eus: 'Basque',
  fas: 'Persian',
  fil: 'Filipino',
  fin: 'Finnish',
  fra: 'French',
  gle: 'Irish',
  glg: 'Galician',
  guj: 'Gujarati',
  heb: 'Hebrew',
  hin: 'Hindi',
  hrv: 'Croatian',
  hun: 'Hungarian',
  hye: 'Armenian',
  ind: 'Indonesian',
  isl: 'Icelandic',
  ita: 'Italian',
  jav: 'Javanese',
  jpn: 'Japanese',
  kan: 'Kannada',
  kat: 'Georgian',
  kaz: 'Kazakh',
  khm: 'Khmer',
  kir: 'Kyrgyz',
  kor: 'Korean',
  lao: 'Lao',
  lat: 'Latin',
  lav: 'Latvian',
  lit: 'Lithuanian',
  mal: 'Malayalam',
  mar: 'Marathi',
  mkd: 'Macedonian',
  mon: 'Mongolian',
  msa: 'Malay',
  mya: 'Burmese',
  nep: 'Nepali',
  nld: 'Dutch',
  nno: 'Norwegian Nynorsk',
  nob: 'Norwegian Bokmal',
  nor: 'Norwegian',
  ori: 'Odia',
  pan: 'Punjabi',
  pol: 'Polish',
  por: 'Portuguese',
  pus: 'Pashto',
  ron: 'Romanian',
  rus: 'Russian',
  sin: 'Sinhala',
  slk: 'Slovak',
  slv: 'Slovenian',
  som: 'Somali',
  spa: 'Spanish',
  sqi: 'Albanian',
  srp: 'Serbian',
  sun: 'Sundanese',
  swa: 'Swahili',
  swe: 'Swedish',
  tam: 'Tamil',
  tel: 'Telugu',
  tgk: 'Tajik',
  tha: 'Thai',
  tuk: 'Turkmen',
  tur: 'Turkish',
  ukr: 'Ukrainian',
  und: 'Original',
  urd: 'Urdu',
  uzb: 'Uzbek',
  vie: 'Vietnamese',
  yid: 'Yiddish',
  zho: 'Chinese',
  zul: 'Zulu',
};

const REGIONAL_VARIANTS = {
  'pt-br': { iso3: 'por', displayName: 'Portuguese (Brazil)', bcp47: 'pt-BR' },
  'pt-pt': { iso3: 'por', displayName: 'Portuguese (Portugal)', bcp47: 'pt-PT' },
  'es-419': { iso3: 'spa', displayName: 'Spanish (Latin America)', bcp47: 'es-419' },
  'es-mx': { iso3: 'spa', displayName: 'Spanish (Mexico)', bcp47: 'es-MX' },
  'es-us': { iso3: 'spa', displayName: 'Spanish (US)', bcp47: 'es-US' },
  'es-es': { iso3: 'spa', displayName: 'Spanish (Spain)', bcp47: 'es-ES' },
  'zh-hans': { iso3: 'zho', displayName: 'Chinese (Simplified)', bcp47: 'zh-Hans' },
  'zh-cn': { iso3: 'zho', displayName: 'Chinese (Simplified)', bcp47: 'zh-CN' },
  'zh-sg': { iso3: 'zho', displayName: 'Chinese (Singapore)', bcp47: 'zh-SG' },
  'zh-hant': { iso3: 'zho', displayName: 'Chinese (Traditional)', bcp47: 'zh-Hant' },
  'zh-tw': { iso3: 'zho', displayName: 'Chinese (Taiwan)', bcp47: 'zh-TW' },
  'zh-hk': { iso3: 'zho', displayName: 'Chinese (Hong Kong)', bcp47: 'zh-HK' },
  'fr-ca': { iso3: 'fra', displayName: 'French (Canada)', bcp47: 'fr-CA' },
  'fr-fr': { iso3: 'fra', displayName: 'French (France)', bcp47: 'fr-FR' },
  'en-gb': { iso3: 'eng', displayName: 'English (UK)', bcp47: 'en-GB' },
  'en-in': { iso3: 'eng', displayName: 'English (India)', bcp47: 'en-IN' },
  'en-us': { iso3: 'eng', displayName: 'English (US)', bcp47: 'en-US' },
};

/**
 * Normalize a BCP-47 / YouTube / ISO language tag for Matroska (`language=` ISO 639-2).
 *
 * @param {string|null|undefined} rawLang
 * @returns {{ iso639_2: string, bcp47: string|null, displayName: string }}
 */
function normalizeLanguageForMkv(rawLang) {
  const raw = String(rawLang || '').trim().replace(/_/g, '-');
  if (!raw || raw.toLowerCase() === 'und' || raw.toLowerCase() === 'unknown') {
    return { iso639_2: 'und', bcp47: null, displayName: 'Original' };
  }

  const lower = raw.toLowerCase();
  // Exact regional tag match first (e.g. pt-BR, es-419, zh-Hans)
  if (REGIONAL_VARIANTS[lower]) {
    const v = REGIONAL_VARIANTS[lower];
    return { iso639_2: v.iso3, bcp47: v.bcp47, displayName: v.displayName };
  }

  const parts = lower.split('-').filter(Boolean);
  const primary = parts[0] || '';
  const hasSubtag = parts.length > 1;

  // Handle combined Chinese forms like zh-Hans-CN
  if (primary === 'zh' && parts.includes('hans')) {
    return { iso639_2: 'zho', bcp47: 'zh-Hans', displayName: 'Chinese (Simplified)' };
  }
  if (primary === 'zh' && parts.includes('hant')) {
    return { iso639_2: 'zho', bcp47: 'zh-Hant', displayName: 'Chinese (Traditional)' };
  }

  let iso3 = ISO2_TO_ISO3[primary] || ISO3_CANONICAL[primary] || '';
  if (!iso3 && /^[a-z]{3}$/.test(primary)) {
    iso3 = primary;
  }
  if (!iso3) {
    iso3 = 'und';
  }

  const baseDisplay = DISPLAY_NAMES[iso3] || primary.toUpperCase();
  let displayName = baseDisplay;
  let canonicalBcp47 = null;
  if (hasSubtag) {
    const region = parts.slice(1).map((p) => (p.length === 4 ? p[0].toUpperCase() + p.slice(1) : p.toUpperCase())).join('-');
    canonicalBcp47 = `${primary}-${region}`;
    if (!REGIONAL_VARIANTS[`${primary}-${parts[1]}`]) {
      displayName = `${baseDisplay} (${region})`;
    }
  }

  return { iso639_2: iso3, bcp47: canonicalBcp47, displayName };
}

/**
 * Strip codec badge prefixes such as `[AAC] ` or `[OPUS] ` from a UI track title.
 *
 * @param {string|null|undefined} rawTitle
 * @returns {string}
 */
function stripCodecBadge(rawTitle) {
  return String(rawTitle || '').replace(/^\[[A-Z0-9_-]+\]\s*/i, '').trim();
}

/**
 * Compute MKV title, ISO 639-2 language, optional BCP-47 tag, and FFmpeg disposition
 * for an audio stream in a multi-track Matroska mux.
 *
 * Guarantees at most one stream receives `default`.
 *
 * @param {object} track
 * @param {number} index
 * @param {object} [options]
 * @param {string|null} [options.defaultTrackId=null]
 * @param {number} [options.totalTracks=1]
 * @returns {{ language: string, bcp47: string|null, title: string, disposition: string, isDefault: boolean }}
 */
function buildMkvAudioMetadata(track, index, options = {}) {
  const { defaultTrackId = null, totalTracks = 1 } = options;
  const langMeta = normalizeLanguageForMkv(track?.language);
  const role = String(track?.role || 'standard').toLowerCase();
  const isOriginal = Boolean(track?.isOriginal || role === 'original');
  const isDefault = defaultTrackId
    ? String(track?.id) === String(defaultTrackId)
    : (index === 0 || isOriginal);

  const cleanedSource = stripCodecBadge(track?.title || track?.label || '');
  const baseName =
    langMeta.iso639_2 !== 'und'
      ? langMeta.displayName
      : (cleanedSource || `Track ${index + 1}`);

  let title = baseName;
  if (role === 'descriptive') {
    title = `${baseName.replace(/\s*\(Audio Description\)$/i, '')} (Audio Description)`;
  } else if (role === 'commentary') {
    title = `${baseName.replace(/\s*\(Commentary\)$/i, '')} (Commentary)`;
  } else if (role === 'auto-dubbed') {
    title = `${baseName.replace(/\s*\(Auto-dubbed\)$/i, '')} (Auto-dubbed)`;
  } else if (role === 'dubbed') {
    title = `${baseName.replace(/\s*\(Dub\)$/i, '')} (Dub)`;
  } else if (isOriginal) {
    title = `${baseName.replace(/\s*\(Original\)$/i, '')} (Original)`;
  } else if (totalTracks > 1) {
    // Multi-language tracks on YouTube are alternate dubs even when format_note omits "dubbed"
    title = `${baseName.replace(/\s*\(Dub\)$/i, '')} (Dub)`;
  }

  let disposition = '0';
  if (isDefault) {
    disposition = isOriginal ? 'default+original' : 'default';
  } else if (role === 'descriptive') {
    disposition = 'visual_impaired';
  } else if (role === 'commentary') {
    disposition = 'comment';
  } else if (role === 'dubbed' || role === 'auto-dubbed' || totalTracks > 1) {
    disposition = 'dub';
  }

  return {
    language: langMeta.iso639_2,
    bcp47: langMeta.bcp47,
    title,
    disposition,
    isDefault,
  };
}

/**
 * Build FFmpeg CLI metadata & disposition arguments for output audio stream `streamIdx`.
 *
 * @param {ReturnType<typeof buildMkvAudioMetadata>} meta
 * @param {number} streamIdx
 * @returns {string[]}
 */
function buildFfmpegAudioStreamArgs(meta, streamIdx) {
  const args = [
    `-metadata:s:a:${streamIdx}`, `language=${meta.language || 'und'}`,
    `-metadata:s:a:${streamIdx}`, `title=${meta.title || `Audio ${streamIdx + 1}`}`,
    `-metadata:s:a:${streamIdx}`, 'handler_name=',
  ];
  if (meta.bcp47) {
    args.push(`-metadata:s:a:${streamIdx}`, `bcp47=${meta.bcp47}`);
  }
  args.push(`-disposition:a:${streamIdx}`, meta.disposition || '0');
  return args;
}

module.exports = {
  normalizeLanguageForMkv,
  buildMkvAudioMetadata,
  buildFfmpegAudioStreamArgs,
  stripCodecBadge,
};
