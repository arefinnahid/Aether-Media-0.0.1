import { resolveSystemFontUrls } from "../electron-bridge.ts";
import { resolveRuntimeAssetUrl } from "../playback-helpers.ts";

let runtimeMediaProxyOrigin: string | null = null;

export const getRuntimeMediaProxyOrigin = (): string | null => runtimeMediaProxyOrigin;

export const setRuntimeMediaProxyOrigin = (origin: string | null | undefined) => {
  const cleaned = String(origin || "").trim();
  runtimeMediaProxyOrigin = /^https?:\/\//i.test(cleaned) ? cleaned : null;
};

export const getRuntimeAssetUrl = (assetPath: string) => {
  return resolveRuntimeAssetUrl(
    assetPath,
    runtimeMediaProxyOrigin,
    typeof window !== "undefined" ? window.location.href : "",
  );
};

export const normalizeAssFontKey = (value: string) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/["']/g, "")
    .replace(/\s+/g, " ");

/**
 * Adds bold / italic / bold-italic variant entries for a base font family,
 * pointing to the supplied font files.
 */
const addVariantEntries = (
  map: Record<string, string>,
  baseName: string,
  files: { regular: string; italic?: string; bold?: string; boldItalic?: string },
) => {
  const base = baseName.toLowerCase();
  map[base] = getRuntimeAssetUrl(`fonts/${files.regular}`);
  if (files.italic) map[`${base} italic`] = getRuntimeAssetUrl(`fonts/${files.italic}`);
  if (files.bold) map[`${base} bold`] = getRuntimeAssetUrl(`fonts/${files.bold}`);
  if (files.boldItalic) map[`${base} bold italic`] = getRuntimeAssetUrl(`fonts/${files.boldItalic}`);
};

const _systemFontUrlCache = new Map<string, string | null>();

const STATIC_SYSTEM_FONT_CANDIDATES = [
  "arial.ttf", "ARIALUNI.TTF", "ARIALN.TTF", "ariblk.ttf",
  "Roboto-Regular.ttf", "Roboto-Medium.ttf", "Roboto-Bold.ttf", "Roboto-Light.ttf", "Roboto-Thin.ttf", "Roboto-Black.ttf",
  "OpenSans-Regular.ttf", "OpenSans-Bold.ttf", "OpenSans-SemiBold.ttf", "OpenSans-Light.ttf", "OpenSans-ExtraBold.ttf",
  "segoeui.ttf", "seguisb.ttf", "segoeuib.ttf", "segoeuil.ttf", "segoeuisl.ttf",
  "tahoma.ttf", "verdana.ttf", "verdanab.ttf", "trebuc.ttf",
  "calibri.ttf", "calibrib.ttf", "calibril.ttf", "candara.ttf", "corbel.ttf", "constan.ttf",
  "cambria.ttc", "cambriab.ttf", "gillsans.ttf", "GIL_____.TTF", "GOTHIC.TTF", "l_10646.ttf",
  "framd.ttf", "frabk.ttf", "optima.ttf", "myriadpro.ttf", "sourcesanspro.ttf", "sourcesans3.ttf",
  "ubuntu.ttf", "nunito.ttf", "nunitosans.ttf", "montserrat.ttf", "poppins.ttf", "inter.ttf", "mukta.ttf",
  "droidsans.ttf", "ptsans.ttf", "ptsansb.ttf", "LiberationSans-Regular.ttf", "DejaVuSans.ttf", "bahnschrift.ttf",
  "sfpro.ttf", "sfprodisplay.ttf", "sfprotext.ttf",
  "times.ttf", "georgia.ttf", "ANTQUAR.TTF", "pala.ttf", "GARA.TTF", "BOD_R.TTF", "BASKVILL.TTF",
  "LiberationSerif-Regular.ttf", "ptserif.ttf",
  "consola.ttf", "cour.ttf", "LiberationMono-Regular.ttf", "DejaVuSansMono.ttf", "sourcecodepro.ttf", "lucon.ttf",
  "impact.ttf", "HATTEN.TTF", "comic.ttf", "comicneue.ttf", "markerfelt.ttf", "PAPYRUS.TTF", "BAUHS93.TTF", "STENCIL.TTF", "Gabriola.ttf",
  "msgothic.ttc", "msmincho.ttc", "meiryo.ttc", "meiryob.ttc", "YuGothR.ttc", "YuGothB.ttc", "yumin.ttc", "hiragino.otf",
  "ipag.ttf", "ipagp.ttf", "ipam.ttf", "ipamp.ttf",
  "simsun.ttc", "simhei.ttf", "msyh.ttc", "msyhbd.ttc", "msyh.ttf", "msjh.ttc", "msjhbd.ttc",
  "Deng.ttf", "Dengb.ttf", "simfang.ttf", "simkai.ttf", "simyou.ttf", "mingliu.ttc",
  "malgun.ttf", "malgunbd.ttf", "gulim.ttc", "batang.ttc", "NanumGothic.ttf", "NanumMyeongjo.ttf",
  "mangal.ttf", "mangalb.ttf", "Nirmala.ttf", "NirmalaB.ttf", "leelawad.ttf", "leelawdb.ttf", "LeelaUI.ttf", "LeelaUIb.ttf",
  "david.ttf", "davidbd.ttf", "sylfaen.ttf", "ebrima.ttf", "ebrimabd.ttf", "gadugi.ttf", "gadugib.ttf",
];

const getDetectedSystemFontCandidates = (detectedFontNames: string[]): string[] => {
  const candidates: string[] = [];
  for (const rawName of detectedFontNames) {
    const cleanRaw = String(rawName || "").trim();
    if (!cleanRaw) continue;
    const noSpaces = cleanRaw.replace(/\s+/g, "");
    const lowerNoSpaces = cleanRaw.toLowerCase().replace(/\s+/g, "");
    candidates.push(
      `${cleanRaw}.ttf`,
      `${cleanRaw}.otf`,
      `${cleanRaw}.ttc`,
      `${noSpaces}.ttf`,
      `${noSpaces}.otf`,
      `${lowerNoSpaces}.ttf`,
    );
  }
  return candidates;
};

export const preloadSystemFontUrls = async (detectedFontNames: string[]): Promise<void> => {
  const allCandidates = [...STATIC_SYSTEM_FONT_CANDIDATES, ...getDetectedSystemFontCandidates(detectedFontNames)];
  const missing = Array.from(new Set(allCandidates.filter((c) => !_systemFontUrlCache.has(c))));
  if (missing.length === 0) return;

  const resolvedMap = await resolveSystemFontUrls(missing);
  for (const candidate of missing) {
    _systemFontUrlCache.set(candidate, resolvedMap[candidate] || null);
  }
};

/**
 * Reads pre-resolved system font URLs (served through main-process `/ass-font` IPC lookup).
 */
const getSystemFontUrl = (candidateFiles: string[]): string | null => {
  for (const candidate of candidateFiles) {
    if (_systemFontUrlCache.has(candidate)) {
      const cached = _systemFontUrlCache.get(candidate);
      if (cached) return cached;
    }
  }
  return null;
};

const resolveFontWithSystemFallback = (
  systemCandidates: string[],
  fallbackBundledFile: string,
  f: (name: string) => string,
): string => {
  const systemUrl = getSystemFontUrl(systemCandidates);
  return systemUrl || f(fallbackBundledFile);
};

/**
 * Comprehensive lowercase-font-name -> font-file-URL map used by libass
 * (via Subtitle Octopus `availableFonts`) for font resolution.
 * Prioritizes system fonts for authentic styling, with guaranteed bundled fallbacks.
 */
export const buildAvailableFontsMap = (): Record<string, string> => {
  const f = (name: string) => getRuntimeAssetUrl(`fonts/${name}`);
  const sys = (candidates: string[], fallback: string) =>
    resolveFontWithSystemFallback(candidates, fallback, f);

  const map: Record<string, string> = {
    // === Arial family ===
    "arial": sys(["arial.ttf"], "arial.ttf"),
    "arialmt": sys(["arial.ttf"], "arial.ttf"),
    "arial mt": sys(["arial.ttf"], "arial.ttf"),
    "arial unicode ms": sys(["ARIALUNI.TTF", "arial.ttf"], "arial.ttf"),
    "arial narrow": sys(["ARIALN.TTF", "arial.ttf"], "arial.ttf"),
    "arial black": sys(["ariblk.ttf"], "NotoSans-Black.ttf"),

    // === Google Sans (bundled for app UI and styles) ===
    "google sans": f("GoogleSans.ttf"),
    "google sans italic": f("NotoSans-Italic.ttf"),
    "googlesans": f("GoogleSans.ttf"),
    "product sans": f("GoogleSans.ttf"),

    // Lato fallback mapped to NotoSans
    "lato": f("NotoSans-Regular.ttf"),
    "lato thin": f("NotoSans-Thin.ttf"),
    "lato hairline": f("NotoSans-Thin.ttf"),
    "lato light": f("NotoSans-Light.ttf"),
    "lato regular": f("NotoSans-Regular.ttf"),
    "lato bold": f("NotoSans-Bold.ttf"),
    "lato black": f("NotoSans-Black.ttf"),
    "lato heavy": f("NotoSans-Black.ttf"),

    // === Noto Sans (full bundled weight spectrum) ===
    "noto sans": f("NotoSans-Regular.ttf"),
    "noto sans regular": f("NotoSans-Regular.ttf"),
    "noto sans thin": f("NotoSans-Thin.ttf"),
    "noto sans extralight": f("NotoSans-ExtraLight.ttf"),
    "noto sans ultralight": f("NotoSans-ExtraLight.ttf"),
    "noto sans light": f("NotoSans-Light.ttf"),
    "noto sans medium": f("NotoSans-Medium.ttf"),
    "noto sans semibold": f("NotoSans-SemiBold.ttf"),
    "noto sans demibold": f("NotoSans-SemiBold.ttf"),
    "noto sans bold": f("NotoSans-Bold.ttf"),
    "noto sans extrabold": f("NotoSans-ExtraBold.ttf"),
    "noto sans ultrabold": f("NotoSans-ExtraBold.ttf"),
    "noto sans black": f("NotoSans-Black.ttf"),
    "noto sans heavy": f("NotoSans-Black.ttf"),

    // === Noto Sans JP (CJK fallback) ===
    "noto sans jp": f("NotoSansJP-Regular.ttf"),
    "noto sans japanese": f("NotoSansJP-Regular.ttf"),
    "noto sans cjk jp": f("NotoSansJP-Regular.ttf"),
    "noto sans cjk": f("NotoSansJP-Regular.ttf"),
    "noto sans cjk sc": f("NotoSansJP-Regular.ttf"),
    "noto sans cjk tc": f("NotoSansJP-Regular.ttf"),
    "noto sans cjk kr": f("NotoSansJP-Regular.ttf"),

    // Poetsen One fallback mapped to NotoSans-Bold
    "poetsen one": f("NotoSans-Bold.ttf"),
    "poetsenone": f("NotoSans-Bold.ttf"),

    // ============================================================
    // COMMON SYSTEM FONTS -> authentic system font with bundled fallback
    // ============================================================

    // --- Popular ASS Sans-serif families ---
    "helvetica": sys(["arial.ttf"], "NotoSans-Regular.ttf"),
    "helvetica neue": sys(["arial.ttf"], "NotoSans-Regular.ttf"),
    "helveticaneue": sys(["arial.ttf"], "NotoSans-Regular.ttf"),
    "roboto": sys(["Roboto-Regular.ttf"], "NotoSans-Regular.ttf"),
    "roboto medium": sys(["Roboto-Medium.ttf"], "NotoSans-Medium.ttf"),
    "roboto bold": sys(["Roboto-Bold.ttf"], "NotoSans-Bold.ttf"),
    "roboto light": sys(["Roboto-Light.ttf"], "NotoSans-Light.ttf"),
    "roboto thin": sys(["Roboto-Thin.ttf"], "NotoSans-Thin.ttf"),
    "roboto black": sys(["Roboto-Black.ttf"], "NotoSans-Black.ttf"),
    "open sans": sys(["OpenSans-Regular.ttf"], "NotoSans-Regular.ttf"),
    "opensans": sys(["OpenSans-Regular.ttf"], "NotoSans-Regular.ttf"),
    "open sans bold": sys(["OpenSans-Bold.ttf"], "NotoSans-Bold.ttf"),
    "open sans semibold": sys(["OpenSans-SemiBold.ttf"], "NotoSans-SemiBold.ttf"),
    "open sans light": sys(["OpenSans-Light.ttf"], "NotoSans-Light.ttf"),
    "open sans extrabold": sys(["OpenSans-ExtraBold.ttf"], "NotoSans-ExtraBold.ttf"),

    // Windows standard UI fonts (100% matched to authentic system files)
    "segoe ui": sys(["segoeui.ttf"], "NotoSans-Regular.ttf"),
    "segoe ui semibold": sys(["seguisb.ttf", "segoeui.ttf"], "NotoSans-SemiBold.ttf"),
    "segoe ui bold": sys(["segoeuib.ttf", "segoeui.ttf"], "NotoSans-Bold.ttf"),
    "segoe ui light": sys(["segoeuil.ttf", "segoeui.ttf"], "NotoSans-Light.ttf"),
    "segoe ui semilight": sys(["segoeuisl.ttf", "segoeui.ttf"], "NotoSans-Light.ttf"),
    "segoeui": sys(["segoeui.ttf"], "NotoSans-Regular.ttf"),
    "tahoma": sys(["tahoma.ttf"], "NotoSans-Regular.ttf"),
    "verdana": sys(["verdana.ttf"], "NotoSans-Regular.ttf"),
    "verdana bold": sys(["verdanab.ttf", "verdana.ttf"], "NotoSans-Bold.ttf"),
    "trebuchet ms": sys(["trebuc.ttf"], "NotoSans-Regular.ttf"),
    "calibri": sys(["calibri.ttf"], "NotoSans-Regular.ttf"),
    "calibri bold": sys(["calibrib.ttf", "calibri.ttf"], "NotoSans-Bold.ttf"),
    "calibri light": sys(["calibril.ttf", "calibri.ttf"], "NotoSans-Light.ttf"),
    "candara": sys(["candara.ttf"], "NotoSans-Regular.ttf"),
    "corbel": sys(["corbel.ttf"], "NotoSans-Regular.ttf"),
    "constantia": sys(["constan.ttf"], "NotoSerif-Regular.ttf"),
    "cambria": sys(["cambria.ttc", "cambriab.ttf"], "NotoSerif-Regular.ttf"),
    "gill sans": sys(["gillsans.ttf"], "NotoSans-Regular.ttf"),
    "gill sans mt": sys(["GIL_____.TTF", "gillsans.ttf"], "NotoSans-Regular.ttf"),
    "century gothic": sys(["GOTHIC.TTF"], "NotoSans-Regular.ttf"),
    "lucida sans": sys(["l_10646.ttf"], "NotoSans-Regular.ttf"),
    "lucida sans unicode": sys(["l_10646.ttf"], "NotoSans-Regular.ttf"),
    "lucida grande": sys(["l_10646.ttf"], "NotoSans-Regular.ttf"),
    "franklin gothic medium": sys(["framd.ttf"], "NotoSans-Medium.ttf"),
    "franklin gothic": sys(["framd.ttf"], "NotoSans-Regular.ttf"),
    "franklin gothic book": sys(["frabk.ttf", "framd.ttf"], "NotoSans-Regular.ttf"),
    "optima": sys(["optima.ttf"], "NotoSans-Regular.ttf"),
    "myriad pro": sys(["myriadpro.ttf"], "NotoSans-Regular.ttf"),
    "source sans pro": sys(["sourcesanspro.ttf"], "NotoSans-Regular.ttf"),
    "source sans 3": sys(["sourcesans3.ttf"], "NotoSans-Regular.ttf"),
    "ubuntu": sys(["ubuntu.ttf"], "NotoSans-Regular.ttf"),
    "nunito": sys(["nunito.ttf"], "NotoSans-Regular.ttf"),
    "nunito sans": sys(["nunitosans.ttf"], "NotoSans-Regular.ttf"),
    "montserrat": sys(["montserrat.ttf"], "NotoSans-Regular.ttf"),
    "poppins": sys(["poppins.ttf"], "NotoSans-Regular.ttf"),
    "inter": sys(["inter.ttf"], "NotoSans-Regular.ttf"),
    "mukta": sys(["mukta.ttf"], "NotoSans-Regular.ttf"),
    "droid sans": sys(["droidsans.ttf"], "NotoSans-Regular.ttf"),
    "pt sans": sys(["ptsans.ttf"], "NotoSans-Regular.ttf"),
    "pt sans bold": sys(["ptsansb.ttf", "ptsans.ttf"], "NotoSans-Bold.ttf"),
    "liberation sans": sys(["LiberationSans-Regular.ttf"], "NotoSans-Regular.ttf"),
    "dejavu sans": sys(["DejaVuSans.ttf"], "NotoSans-Regular.ttf"),
    "bahnschrift": sys(["bahnschrift.ttf"], "NotoSans-Bold.ttf"),
    "san francisco": sys(["sfpro.ttf"], "NotoSans-Regular.ttf"),
    "sf pro": sys(["sfpro.ttf"], "NotoSans-Regular.ttf"),
    "sf pro display": sys(["sfprodisplay.ttf"], "NotoSans-Regular.ttf"),
    "sf pro text": sys(["sfprotext.ttf"], "NotoSans-Regular.ttf"),

    // --- Serif families ---
    "times new roman": sys(["times.ttf"], "NotoSerif-Regular.ttf"),
    "times": sys(["times.ttf"], "NotoSerif-Regular.ttf"),
    "georgia": sys(["georgia.ttf"], "NotoSerif-Regular.ttf"),
    "book antiqua": sys(["ANTQUAR.TTF"], "NotoSerif-Regular.ttf"),
    "palatino": sys(["pala.ttf"], "NotoSerif-Regular.ttf"),
    "palatino linotype": sys(["pala.ttf"], "NotoSerif-Regular.ttf"),
    "garamond": sys(["GARA.TTF"], "NotoSerif-Regular.ttf"),
    "bodoni mt": sys(["BOD_R.TTF"], "NotoSerif-Regular.ttf"),
    "baskerville": sys(["BASKVILL.TTF"], "NotoSerif-Regular.ttf"),
    "liberation serif": sys(["LiberationSerif-Regular.ttf"], "NotoSerif-Regular.ttf"),
    "pt serif": sys(["ptserif.ttf"], "NotoSerif-Regular.ttf"),
    "noto serif": f("NotoSerif-Regular.ttf"),

    // --- Monospace families ---
    "consolas": sys(["consola.ttf"], "NotoSansMono-Regular.ttf"),
    "courier new": sys(["cour.ttf"], "NotoSansMono-Regular.ttf"),
    "courier": sys(["cour.ttf"], "NotoSansMono-Regular.ttf"),
    "monospace": sys(["consola.ttf", "cour.ttf"], "NotoSansMono-Regular.ttf"),
    "liberation mono": sys(["LiberationMono-Regular.ttf"], "NotoSansMono-Regular.ttf"),
    "dejavu sans mono": sys(["DejaVuSansMono.ttf"], "NotoSansMono-Regular.ttf"),
    "source code pro": sys(["sourcecodepro.ttf"], "NotoSansMono-Regular.ttf"),
    "lucida console": sys(["lucon.ttf"], "NotoSansMono-Regular.ttf"),
    "noto sans mono": f("NotoSansMono-Regular.ttf"),

    // --- Display / Impact / Decorative / Fansub ---
    "impact": sys(["impact.ttf"], "NotoSans-Black.ttf"),
    "haettenschweiler": sys(["HATTEN.TTF", "impact.ttf"], "NotoSans-Black.ttf"),
    "comic sans ms": sys(["comic.ttf"], "NotoSans-Regular.ttf"),
    "comic sans": sys(["comic.ttf"], "NotoSans-Regular.ttf"),
    "comic neue": sys(["comicneue.ttf", "comic.ttf"], "NotoSans-Regular.ttf"),
    "marker felt": sys(["markerfelt.ttf"], "NotoSans-Regular.ttf"),
    "papyrus": sys(["PAPYRUS.TTF"], "NotoSans-Regular.ttf"),
    "bauhaus 93": sys(["BAUHS93.TTF"], "NotoSans-Black.ttf"),
    "stencil": sys(["STENCIL.TTF"], "NotoSans-Bold.ttf"),
    "gabriola": sys(["Gabriola.ttf"], "NotoSans-Regular.ttf"),

    // --- CJK / Japanese anime fansub fonts ---
    "ms gothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "msgothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ms pgothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "mspgothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ms ui gothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ms mincho": sys(["msmincho.ttc"], "NotoSansJP-Regular.ttf"),
    "ms pmincho": sys(["msmincho.ttc"], "NotoSansJP-Regular.ttf"),
    "meiryo": sys(["meiryo.ttc", "meiryob.ttc"], "NotoSansJP-Regular.ttf"),
    "meiryo ui": sys(["meiryo.ttc", "meiryob.ttc"], "NotoSansJP-Regular.ttf"),
    "yu gothic": sys(["YuGothR.ttc", "YuGothB.ttc"], "NotoSansJP-Regular.ttf"),
    "yu gothic ui": sys(["YuGothR.ttc", "YuGothB.ttc"], "NotoSansJP-Regular.ttf"),
    "yu mincho": sys(["yumin.ttc"], "NotoSansJP-Regular.ttf"),
    "hiragino sans": sys(["hiragino.otf", "YuGothR.ttc"], "NotoSansJP-Regular.ttf"),
    "hiragino kaku gothic pro": sys(["hiragino.otf", "YuGothR.ttc"], "NotoSansJP-Regular.ttf"),
    "hiragino kaku gothic pron": sys(["hiragino.otf", "YuGothR.ttc"], "NotoSansJP-Regular.ttf"),
    "hiragino mincho pro": sys(["yumin.ttc"], "NotoSansJP-Regular.ttf"),
    "takao gothic": sys(["msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ipa gothic": sys(["ipag.ttf", "msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ipagothic": sys(["ipag.ttf", "msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ipa pgothic": sys(["ipagp.ttf", "msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ipapgothic": sys(["ipagp.ttf", "msgothic.ttc"], "NotoSansJP-Regular.ttf"),
    "ipa mincho": sys(["ipam.ttf", "msmincho.ttc"], "NotoSansJP-Regular.ttf"),
    "ipamincho": sys(["ipam.ttf", "msmincho.ttc"], "NotoSansJP-Regular.ttf"),
    "ipa pmincho": sys(["ipamp.ttf", "msmincho.ttc"], "NotoSansJP-Regular.ttf"),

    // --- CJK Chinese (Simplified & Traditional) ---
    "simsun": sys(["simsun.ttc"], "NotoSansJP-Regular.ttf"),
    "nsimsun": sys(["simsun.ttc"], "NotoSansJP-Regular.ttf"),
    "simhei": sys(["simhei.ttf"], "NotoSansJP-Regular.ttf"),
    "microsoft yahei": sys(["msyh.ttc", "msyhbd.ttc", "msyh.ttf"], "NotoSansJP-Regular.ttf"),
    "microsoft yahei ui": sys(["msyh.ttc", "msyhbd.ttc"], "NotoSansJP-Regular.ttf"),
    "microsoft jhenghei": sys(["msjh.ttc", "msjhbd.ttc"], "NotoSansJP-Regular.ttf"),
    "microsoft jhenghei ui": sys(["msjh.ttc", "msjhbd.ttc"], "NotoSansJP-Regular.ttf"),
    "dengxian": sys(["Deng.ttf", "Dengb.ttf"], "NotoSansJP-Regular.ttf"),
    "fangsong": sys(["simfang.ttf"], "NotoSansJP-Regular.ttf"),
    "kaiti": sys(["simkai.ttf"], "NotoSansJP-Regular.ttf"),
    "youyuan": sys(["simyou.ttf"], "NotoSansJP-Regular.ttf"),
    "mingliu": sys(["mingliu.ttc"], "NotoSansJP-Regular.ttf"),
    "pmingliu": sys(["mingliu.ttc"], "NotoSansJP-Regular.ttf"),
    "source han sans": sys(["msyh.ttc"], "NotoSansJP-Regular.ttf"),
    "source han sans sc": sys(["msyh.ttc"], "NotoSansJP-Regular.ttf"),
    "source han sans tc": sys(["msjh.ttc"], "NotoSansJP-Regular.ttf"),
    "source han sans jp": sys(["YuGothR.ttc"], "NotoSansJP-Regular.ttf"),
    "source han serif": sys(["simsun.ttc", "msmincho.ttc"], "NotoSansJP-Regular.ttf"),

    // --- CJK Korean ---
    "malgun gothic": sys(["malgun.ttf", "malgunbd.ttf"], "NotoSansJP-Regular.ttf"),
    "gulim": sys(["gulim.ttc"], "NotoSansJP-Regular.ttf"),
    "dotum": sys(["gulim.ttc"], "NotoSansJP-Regular.ttf"),
    "batang": sys(["batang.ttc"], "NotoSansJP-Regular.ttf"),
    "gungsuh": sys(["batang.ttc"], "NotoSansJP-Regular.ttf"),
    "nanum gothic": sys(["NanumGothic.ttf", "malgun.ttf"], "NotoSansJP-Regular.ttf"),
    "nanumgothic": sys(["NanumGothic.ttf", "malgun.ttf"], "NotoSansJP-Regular.ttf"),
    "nanum myeongjo": sys(["NanumMyeongjo.ttf", "batang.ttc"], "NotoSansJP-Regular.ttf"),

    // --- Indic, Thai, Arabic, Hebrew, Ethiopian ---
    "mangal": sys(["mangal.ttf", "mangalb.ttf"], "NotoSans-Regular.ttf"),
    "nirmala ui": sys(["Nirmala.ttf", "NirmalaB.ttf"], "NotoSans-Regular.ttf"),
    "leelawadee": sys(["leelawad.ttf", "leelawdb.ttf"], "NotoSans-Regular.ttf"),
    "leelawadee ui": sys(["LeelaUI.ttf", "LeelaUIb.ttf"], "NotoSans-Regular.ttf"),
    "david": sys(["david.ttf", "davidbd.ttf"], "NotoSans-Regular.ttf"),
    "sylfaen": sys(["sylfaen.ttf"], "NotoSans-Regular.ttf"),
    "ebrima": sys(["ebrima.ttf", "ebrimabd.ttf"], "NotoSans-Regular.ttf"),
    "gadugi": sys(["gadugi.ttf", "gadugib.ttf"], "NotoSans-Regular.ttf"),
    "segoe ui arabic": sys(["segoeui.ttf"], "NotoSans-Regular.ttf"),

    // --- Generic CSS names ---
    "sans-serif": f("NotoSans-Regular.ttf"),
    "sans serif": f("NotoSans-Regular.ttf"),
    "serif": f("NotoSerif-Regular.ttf"),
    "cursive": sys(["comic.ttf"], "NotoSans-Regular.ttf"),
    "fantasy": sys(["impact.ttf"], "NotoSans-Bold.ttf"),
    "system-ui": sys(["segoeui.ttf"], "NotoSans-Regular.ttf"),
  };

  // Add bold/italic variant entries for key families
  addVariantEntries(map, "Noto Sans", {
    regular: "NotoSans-Regular.ttf",
    italic: "NotoSans-Italic.ttf",
    bold: "NotoSans-Bold.ttf",
    boldItalic: "NotoSans-BoldItalic.ttf",
  });
  addVariantEntries(map, "Lato", {
    regular: "NotoSans-Regular.ttf",
    italic: "NotoSans-Italic.ttf",
    bold: "NotoSans-Bold.ttf",
    boldItalic: "NotoSans-BoldItalic.ttf",
  });
  // Alias common sans-serif families to Noto Sans variants
  for (const alias of [
    "helvetica", "helvetica neue", "roboto", "open sans", "opensans",
    "segoe ui", "segoeui", "tahoma", "verdana", "trebuchet ms",
    "calibri", "candara", "gill sans", "century gothic",
    "lucida sans", "lucida sans unicode", "lucida grande",
    "franklin gothic", "optima", "myriad pro", "source sans pro",
    "ubuntu", "nunito", "nunito sans", "montserrat", "poppins", "inter",
    "droid sans", "pt sans", "liberation sans", "dejavu sans",
    "san francisco", "sf pro", "sf pro display", "sf pro text",
    "times new roman", "times", "cambria", "georgia",
    "comic sans ms", "comic sans", "comic neue",
  ]) {
    if (!map[`${alias} italic`]) map[`${alias} italic`] = f("NotoSans-Italic.ttf");
    if (!map[`${alias} bold`]) map[`${alias} bold`] = f("NotoSans-Bold.ttf");
    if (!map[`${alias} bold italic`]) map[`${alias} bold italic`] = f("NotoSans-BoldItalic.ttf");
  }

  return map;
};

/**
 * For each detected font name not already in the static map:
 * 1. Checks if the font exists directly on the local system (Windows/macOS/Linux)
 * 2. If not found, attempts to resolve it to the closest bundled font by weight/style keyword analysis.
 */
export const resolveDetectedFontsToAvailableFonts = (
  detectedFontNames: string[],
  staticMap: Record<string, string>,
): Record<string, string> => {
  const result: Record<string, string> = { ...staticMap };

  const weightFallbackMap: Record<string, string> = {
    thin: "NotoSans-Thin.ttf",
    hairline: "NotoSans-Thin.ttf",
    ultralight: "NotoSans-ExtraLight.ttf",
    extralight: "NotoSans-ExtraLight.ttf",
    light: "NotoSans-Light.ttf",
    regular: "NotoSans-Regular.ttf",
    normal: "NotoSans-Regular.ttf",
    medium: "NotoSans-Medium.ttf",
    semibold: "NotoSans-SemiBold.ttf",
    demibold: "NotoSans-SemiBold.ttf",
    bold: "NotoSans-Bold.ttf",
    extrabold: "NotoSans-ExtraBold.ttf",
    ultrabold: "NotoSans-ExtraBold.ttf",
    black: "NotoSans-Black.ttf",
    heavy: "NotoSans-Black.ttf",
  };

  for (const rawName of detectedFontNames) {
    const key = normalizeAssFontKey(rawName);
    if (result[key]) continue; // already mapped

    // 1. Try to resolve directly from local system fonts!
    const cleanRaw = rawName.trim();
    const systemCandidateUrl = getSystemFontUrl([
      `${cleanRaw}.ttf`,
      `${cleanRaw}.otf`,
      `${cleanRaw}.ttc`,
      `${cleanRaw.replace(/\s+/g, "")}.ttf`,
      `${cleanRaw.replace(/\s+/g, "")}.otf`,
      `${cleanRaw.toLowerCase().replace(/\s+/g, "")}.ttf`,
    ]);
    if (systemCandidateUrl) {
      result[key] = systemCandidateUrl;
      continue;
    }

    // 2. Weight / style keyword analysis for bundled fallback
    const hasItalic = /italic|oblique/i.test(key);
    const cleanKey = key.replace(/\s*(italic|oblique)\s*/gi, " ").trim();

    let matched = false;
    for (const [weightKey, fontFile] of Object.entries(weightFallbackMap)) {
      if (cleanKey.endsWith(` ${weightKey}`) || cleanKey === weightKey) {
        const finalFile = hasItalic
          ? fontFile.replace(".ttf", "Italic.ttf")
          : fontFile;
        result[key] = getRuntimeAssetUrl(`fonts/${finalFile}`);
        matched = true;
        break;
      }
    }

    if (!matched) {
      result[key] = hasItalic
        ? getRuntimeAssetUrl("fonts/NotoSans-Italic.ttf")
        : getRuntimeAssetUrl("fonts/NotoSans-Regular.ttf");
    }
  }

  return result;
};

export const extractAssFontNames = (text: string): string[] => {
  const fontNames = new Set<string>();
  const lines = String(text || "").split(/\r?\n/);
  let inStylesSection = false;
  let styleFormatColumns: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // --- Style section parsing ---
    if (/^\[v4\+? styles\]/i.test(line)) {
      inStylesSection = true;
      styleFormatColumns = [];
      continue;
    }
    if (/^\[.*\]$/.test(line) && inStylesSection) {
      inStylesSection = false;
      continue;
    }

    if (inStylesSection) {
      if (/^format\s*:/i.test(line)) {
        styleFormatColumns = line
          .replace(/^format\s*:/i, "")
          .split(",")
          .map((part) => part.trim().toLowerCase());
        continue;
      }

      if (/^style\s*:/i.test(line)) {
        const values = line.replace(/^style\s*:/i, "").split(",");
        const fontNameIndex = styleFormatColumns.indexOf("fontname");
        const fallbackFontName = values[1]?.trim();
        const resolvedFontName = fontNameIndex >= 0 ? values[fontNameIndex]?.trim() : fallbackFontName;
        if (resolvedFontName) {
          fontNames.add(resolvedFontName);
        }
      }
      continue;
    }

    // --- Parse \fn override tags from Dialogue lines ---
    if (/^dialogue\s*:/i.test(line)) {
      const fnMatches = line.matchAll(/\\fn([^\\}]+)/gi);
      for (const match of fnMatches) {
        const fnName = match[1]?.trim();
        if (fnName && fnName.length > 0 && fnName.length < 100) {
          fontNames.add(fnName);
        }
      }
    }
  }

  return Array.from(fontNames);
};
