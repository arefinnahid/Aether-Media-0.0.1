/**
 * AdBlock Resources & AdGuard Filter Normalizer
 *
 * Bridges AdGuard filter syntax (`#%#//scriptlet(...)`, `#$#...`),
 * AdGuard web-accessible redirect shims (`google-ima3.js`, `noopvast`,
 * `noopvmap`, `prebid.js`, `prevent-bab`, `noopmp4`, etc.), and
 * `@ghostery/adblocker`'s `FiltersEngine` + `Resources` system.
 */

const fs = require('fs');
const path = require('path');

// Minimal built-in AdGuard fallbacks (used if resources.json isn't loaded yet)
const BUILTIN_SHIMS = {
  'noopvast-3.0': {
    filename: 'noopvast03.xml',
    contentType: 'application/xml',
    body: '<VAST version="3.0"></VAST>',
    isBase64: false,
  },
  'noopvast-2.0': {
    filename: 'noopvast02.xml',
    contentType: 'application/xml',
    body: '<VAST version="2.0"></VAST>',
    isBase64: false,
  },
  'noopvmap-1.0': {
    filename: 'noopvmap01.xml',
    contentType: 'application/xml',
    body: '<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"></vmap:VMAP>',
    isBase64: false,
  },
  'noopframe': {
    filename: 'noopframe.html',
    contentType: 'text/html',
    body: '<!DOCTYPE html><html><head><title></title></head><body></body></html>',
    isBase64: false,
  },
  'noopjson': {
    filename: 'noopjson.json',
    contentType: 'application/json',
    body: '{}',
    isBase64: false,
  },
  'noopjs': {
    filename: 'noopjs.js',
    contentType: 'application/javascript',
    body: '(function() {})()',
    isBase64: false,
  },
  'noopcss': {
    filename: 'noopcss.css',
    contentType: 'text/css',
    body: '',
    isBase64: false,
  },
  '1x1.gif': {
    filename: '1x1-transparent.gif',
    contentType: 'image/gif',
    body: 'R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
    isBase64: true,
  },
};

/**
 * Parse comma-separated quoted JS arguments from an AdGuard
 * `//scriptlet('name', 'arg1', ...)` invocation safely.
 */
function parseJsStringArgs(argListStr) {
  const args = [];
  let i = 0;
  const n = argListStr.length;

  while (i < n) {
    while (i < n && /[\s,]/.test(argListStr[i])) i++;
    if (i >= n) break;

    const quote = argListStr[i];
    if (quote !== "'" && quote !== '"' && quote !== '`') {
      // Unquoted token fallback
      const start = i;
      while (i < n && argListStr[i] !== ',') i++;
      const token = argListStr.slice(start, i).trim();
      if (token) args.push(token);
      continue;
    }

    i++; // consume opening quote
    let val = '';
    let closed = false;
    while (i < n) {
      const ch = argListStr[i];
      if (ch === '\\' && i + 1 < n) {
        const next = argListStr[i + 1];
        // Preserve regex escapes inside pattern literals while unescaping string quote escapes
        if (next === quote || next === '\\') {
          val += next;
          i += 2;
          continue;
        }
        val += ch + next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        closed = true;
        break;
      }
      val += ch;
      i++;
    }
    if (!closed) return null;
    args.push(val);
  }

  return args;
}

/**
 * Escape commas inside uBO `+js(...)` argument values without double-escaping.
 */
function escapeUboScriptletArg(arg) {
  let out = '';
  for (let i = 0; i < arg.length; i++) {
    if (arg[i] === ',' && (i === 0 || arg[i - 1] !== '\\')) {
      out += '\\,';
    } else {
      out += arg[i];
    }
  }
  return out;
}

/**
 * Convert an AdGuard `#%#//scriptlet(...)` or `#@%#//scriptlet(...)` rule into
 * Ghostery/uBO `##+js(...)` / `#@#+js(...)` syntax.
 * Returns null if line is not a valid scriptlet rule (e.g. raw JS `#%#` rule).
 */
function parseAdguardScriptletRule(line) {
  let sep = '#%#//scriptlet(';
  let isException = false;
  let sepIdx = line.indexOf(sep);
  if (sepIdx === -1) {
    sep = '#@%#//scriptlet(';
    sepIdx = line.indexOf(sep);
    isException = true;
  }
  if (sepIdx === -1) return null;

  const trimmed = line.trim();
  if (!trimmed.endsWith(')')) return null;

  const domains = trimmed.slice(0, sepIdx);
  const inner = trimmed.slice(sepIdx + sep.length, -1);
  const parsedArgs = parseJsStringArgs(inner);
  if (!parsedArgs || parsedArgs.length === 0) return null;

  const [rawName, ...restArgs] = parsedArgs;
  const scriptletName = rawName.trim();
  if (!scriptletName) return null;

  // Map common AdGuard scriptlet names that have slightly different uBO aliases
  const ALIAS_REMAP = {
    'prevent-eval-if': 'noeval-if',
    'abort-current-inline-script': 'acis',
    'abort-on-property-read': 'aopr',
    'abort-on-property-write': 'aopw',
    'abort-on-stack-trace': 'aost',
    'prevent-addEventListener': 'aeld',
    'prevent-setTimeout': 'nostif',
    'prevent-setInterval': 'nosiif',
    'prevent-fetch': 'no-fetch-if',
    'prevent-xhr': 'no-xhr-if',
    'prevent-window-open': 'nowoif',
    'remove-node-text': 'rmnt',
  };
  const targetName = ALIAS_REMAP[scriptletName] || scriptletName;
  const serializedArgs = [targetName, ...restArgs.map(escapeUboScriptletArg)].join(', ');
  return `${domains}${isException ? '#@#+js(' : '##+js('}${serializedArgs})`;
}

/**
 * Convert an AdGuard `#$#selector { style }` / `#@$#selector { style }` CSS injection rule
 * into Ghostery/uBO `##selector:style(style)` / `#@#selector:style(style)` syntax.
 * Returns null if it's extended CSS (`#$?#`) or cannot be represented cleanly.
 */
function convertAdguardCssRule(line) {
  let sep = '#$#';
  let isException = false;
  let idx = line.indexOf(sep);
  if (idx === -1) {
    sep = '#@$#';
    idx = line.indexOf(sep);
    isException = true;
  }
  if (idx === -1) return null;

  const domains = line.slice(0, idx);
  const body = line.slice(idx + sep.length).trim();
  // Skip AdGuard CSS scriptlets/keyframes or rules without a clean `{ ... }` declaration block
  if (!body || body.startsWith('@')) return null;

  const openBrace = body.indexOf('{');
  const closeBrace = body.lastIndexOf('}');
  if (openBrace <= 0 || closeBrace <= openBrace || closeBrace !== body.length - 1) {
    return null;
  }

  const selector = body.slice(0, openBrace).trim();
  const declarations = body.slice(openBrace + 1, closeBrace).trim();
  if (!selector || !declarations) return null;
  // Avoid broken nested braces or CSS rules that use pseudo `:style` improperly
  if (declarations.includes('{') || declarations.includes('}')) return null;

  return `${domains}${isException ? '#@#' : '##'}${selector}:style(${declarations})`;
}

/**
 * Normalize raw EasyList/AdGuard/uBO filter text before passing it to Ghostery.
 * - Converts `#%#//scriptlet(...)` -> `##+js(...)`
 * - Converts `#$#sel { decl }` -> `##sel:style(decl)`
 * - Strips unsupported AdGuard raw-JS (`#%#...`) and `#@%#`, `#$?#` lines that
 *   Ghostery would otherwise misparse as broken `#...` CSS selectors
 */
function normalizeFilterListText(rawText) {
  if (!rawText) return '';
  const lines = String(rawText).split(/\r?\n/);
  const out = new Array(lines.length);
  let writeIdx = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line[0] === '!') {
      out[writeIdx++] = line;
      continue;
    }

    if (line.includes('#%#') || line.includes('#@%#')) {
      const converted = parseAdguardScriptletRule(line);
      if (converted) out[writeIdx++] = converted;
      continue;
    }

    if (line.includes('#$?#') || line.includes('#@$?#')) {
      // Ghostery doesn't support `#?$#` / `#$?#` — skip rather than creating invalid CSS `#?...`
      continue;
    }

    if (line.includes('#$#') || line.includes('#@$#')) {
      const converted = convertAdguardCssRule(line);
      if (converted) out[writeIdx++] = converted;
      continue;
    }

    out[writeIdx++] = line;
  }

  out.length = writeIdx;
  return out.join('\n');
}

/**
 * Resolve all directories where bundled AdGuard redirect shims or resources.json live.
 */
function resolveAdblockAssetDirs() {
  const dirs = [];
  if (process.resourcesPath) {
    dirs.push(path.join(process.resourcesPath, 'resources', 'adblock'));
    dirs.push(path.join(process.resourcesPath, 'adblock'));
  }
  dirs.push(path.join(__dirname, '..', 'resources', 'adblock'));
  dirs.push(path.join(__dirname, '..', 'build-resources', 'adblock'));
  return dirs.filter((d) => fs.existsSync(d));
}

function resolveAdguardRedirectsDir() {
  const candidates = [
    path.join(__dirname, '..', 'AD Guard', 'web-accessible-resources', 'redirects'),
    path.join(__dirname, '..', 'resources', 'adblock', 'redirects'),
    ...(process.resourcesPath
      ? [
          path.join(process.resourcesPath, 'resources', 'adblock', 'redirects'),
          path.join(process.resourcesPath, 'adblock', 'redirects'),
        ]
      : []),
  ];
  return candidates.find((d) => fs.existsSync(d)) || null;
}

/**
 * Load uBO `resources.json` (either from local cache/bundled path or optional fallback string)
 * and enrich it with real AdGuard redirect shims and AdGuard scriptlet aliases.
 */
function buildMergedResourcesJson(baseResourcesText, adguardRedirectsDir = resolveAdguardRedirectsDir()) {
  let distribution = { redirects: [], scriptlets: [] };
  if (baseResourcesText && baseResourcesText.trim()) {
    try {
      const parsed = JSON.parse(baseResourcesText);
      if (parsed && typeof parsed === 'object') {
        distribution = {
          redirects: Array.isArray(parsed.redirects) ? parsed.redirects : [],
          scriptlets: Array.isArray(parsed.scriptlets) ? parsed.scriptlets : [],
        };
      }
    } catch {
      // Start fresh if malformed
    }
  }

  // Track all taken names/aliases cleanly so Ghostery's Resources.updateAliases never throws
  const claimedRedirectNames = new Set();
  const redirectByName = new Map();
  for (const res of distribution.redirects) {
    redirectByName.set(res.name, res);
    claimedRedirectNames.add(res.name);
    for (const a of res.aliases || []) {
      redirectByName.set(a, res);
      claimedRedirectNames.add(a);
    }
  }

  const upsertRedirect = (spec) => {
    // Check if an existing resource owns primary name or any alias (e.g. upgrading uBO google-ima.js with AdGuard's richer google-ima3.js)
    const existing = redirectByName.get(spec.name)
      || (spec.aliases || []).map((a) => redirectByName.get(a)).find(Boolean);

    if (existing) {
      existing.body = spec.body;
      existing.contentType = spec.contentType;
      for (const candidateAlias of [spec.name, ...(spec.aliases || [])]) {
        if (candidateAlias !== existing.name && !claimedRedirectNames.has(candidateAlias)) {
          existing.aliases = existing.aliases || [];
          existing.aliases.push(candidateAlias);
          claimedRedirectNames.add(candidateAlias);
          redirectByName.set(candidateAlias, existing);
        }
      }
      return;
    }

    const dedupAliases = [];
    claimedRedirectNames.add(spec.name);
    for (const a of spec.aliases || []) {
      if (!claimedRedirectNames.has(a)) {
        dedupAliases.push(a);
        claimedRedirectNames.add(a);
      }
    }
    const created = {
      name: spec.name,
      aliases: dedupAliases,
      body: spec.body,
      contentType: spec.contentType,
    };
    distribution.redirects.push(created);
    redirectByName.set(created.name, created);
    for (const a of created.aliases) redirectByName.set(a, created);
  };

  if (adguardRedirectsDir && fs.existsSync(adguardRedirectsDir)) {
    const readText = (fname) => {
      const p = path.join(adguardRedirectsDir, fname);
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    };
    const readBase64 = (fname) => {
      const p = path.join(adguardRedirectsDir, fname);
      return fs.existsSync(p) ? fs.readFileSync(p).toString('base64') : null;
    };

    const adguardMappings = [
      { file: 'google-ima3.js', name: 'google-ima3.js', aliases: ['google-ima3', 'google-ima.js'], contentType: 'application/javascript' },
      { file: 'google-ima3-dai.js', name: 'google-ima3-dai.js', aliases: ['google-ima3-dai'], contentType: 'application/javascript' },
      { file: 'googlesyndication-adsbygoogle.js', name: 'googlesyndication-adsbygoogle.js', aliases: ['googlesyndication-adsbygoogle', 'googlesyndication_adsbygoogle.js'], contentType: 'application/javascript' },
      { file: 'googletagservices-gpt.js', name: 'googletagservices-gpt.js', aliases: ['googletagservices-gpt', 'googletagservices_gpt.js'], contentType: 'application/javascript' },
      { file: 'prebid.js', name: 'prebid.js', aliases: ['prebid'], contentType: 'application/javascript' },
      { file: 'prebid-ads.js', name: 'prebid-ads.js', aliases: ['prebid-ads'], contentType: 'application/javascript' },
      { file: 'freewheel-admanager.js', name: 'freewheel-admanager.js', aliases: ['freewheel-admanager'], contentType: 'application/javascript' },
      { file: 'amazon-apstag.js', name: 'amazon-apstag.js', aliases: ['amazon-apstag', 'amazon_apstag.js'], contentType: 'application/javascript' },
      { file: 'didomi-loader.js', name: 'didomi-loader.js', aliases: ['didomi-loader'], contentType: 'application/javascript' },
      { file: 'google-analytics.js', name: 'google-analytics.js', aliases: ['google-analytics'], contentType: 'application/javascript' },
      { file: 'google-analytics-ga.js', name: 'google-analytics-ga.js', aliases: ['google-analytics-ga'], contentType: 'application/javascript' },
      { file: 'prevent-bab.js', name: 'prevent-bab.js', aliases: ['prevent-bab'], contentType: 'application/javascript' },
      { file: 'prevent-bab2.js', name: 'prevent-bab2.js', aliases: ['prevent-bab2'], contentType: 'application/javascript' },
      { file: 'prevent-fab-3.2.0.js', name: 'prevent-fab-3.2.0.js', aliases: ['prevent-fab-3.2.0'], contentType: 'application/javascript' },
      { file: 'prevent-popads-net.js', name: 'prevent-popads-net.js', aliases: ['prevent-popads-net'], contentType: 'application/javascript' },
      { file: 'set-popads-dummy.js', name: 'set-popads-dummy.js', aliases: ['set-popads-dummy'], contentType: 'application/javascript' },
      { file: 'scorecardresearch-beacon.js', name: 'scorecardresearch-beacon.js', aliases: ['scorecardresearch-beacon'], contentType: 'application/javascript' },
      { file: 'ati-smarttag.js', name: 'ati-smarttag.js', aliases: ['ati-smarttag'], contentType: 'application/javascript' },
      { file: 'gemius.js', name: 'gemius.js', aliases: ['gemius'], contentType: 'application/javascript' },
      { file: 'matomo.js', name: 'matomo.js', aliases: ['matomo'], contentType: 'application/javascript' },
      { file: 'noeval.js', name: 'noeval.js', aliases: ['noeval'], contentType: 'application/javascript' },
      { file: 'noopjs.js', name: 'noopjs.js', aliases: ['noopjs', 'noop.js'], contentType: 'application/javascript' },
      { file: 'noopjson.json', name: 'noopjson.json', aliases: ['noopjson'], contentType: 'application/json' },
      { file: 'noopframe.html', name: 'noopframe.html', aliases: ['noopframe', 'noop.html'], contentType: 'text/html' },
      { file: 'nooptext.js', name: 'nooptext.js', aliases: ['nooptext', 'noop.txt'], contentType: 'text/plain' },
      { file: 'noopcss.css', name: 'noopcss.css', aliases: ['noopcss'], contentType: 'text/css' },
      { file: 'noopvast02.xml', name: 'noop-vast2.xml', aliases: ['noopvast-2.0'], contentType: 'application/xml' },
      { file: 'noopvast03.xml', name: 'noop-vast3.xml', aliases: ['noopvast-3.0'], contentType: 'application/xml' },
      { file: 'noopvast04.xml', name: 'noop-vast4.xml', aliases: ['noopvast-4.0'], contentType: 'application/xml' },
      { file: 'noopvmap01.xml', name: 'noop-vmap1.xml', aliases: ['noopvmap-1.0', 'noop-vmap1.0.xml'], contentType: 'application/xml' },
      { file: 'noopmp4.mp4', name: 'noop-1s.mp4', aliases: ['noopmp4-1s', 'noopmp4.mp4', 'abp-resource:blank-mp4'], contentType: 'video/mp4;base64', binary: true },
      { file: 'noopmp3.mp3', name: 'noop-0.1s.mp3', aliases: ['noopmp3-0.1s', 'noopmp3.mp3'], contentType: 'audio/mpeg;base64', binary: true },
      { file: '1x1-transparent.gif', name: '1x1.gif', aliases: ['1x1-transparent.gif'], contentType: 'image/gif;base64', binary: true },
    ];

    for (const m of adguardMappings) {
      const content = m.binary ? readBase64(m.file) : readText(m.file);
      if (content !== null) {
        upsertRedirect({
          name: m.name,
          aliases: m.aliases,
          body: content,
          contentType: m.contentType,
        });
      }
    }
  } else {
    // Ensure minimal built-in shims always exist even without AD Guard dir
    for (const [alias, shim] of Object.entries(BUILTIN_SHIMS)) {
      upsertRedirect({
        name: shim.filename,
        aliases: [alias],
        body: shim.body,
        contentType: shim.isBase64 ? `${shim.contentType};base64` : shim.contentType,
      });
    }
  }

  // Enrich uBO scriptlet aliases for AdGuard ubo-* / compatibility aliases without duplicating
  const claimedScriptlets = new Set();
  const scriptletByName = new Map();
  for (const s of distribution.scriptlets) {
    scriptletByName.set(s.name, s);
    claimedScriptlets.add(s.name);
    for (const a of s.aliases || []) {
      scriptletByName.set(a, s);
      claimedScriptlets.add(a);
    }
  }

  const aliasAdditions = [
    ['set-constant.js', ['ubo-set.js']],
    ['acis.js', ['ubo-acs.js']],
    ['aopr.js', ['ubo-aopr.js']],
    ['aopw.js', ['ubo-aopw.js']],
    ['aost.js', ['ubo-aost.js']],
    ['rmnt.js', ['ubo-rmnt.js']],
    ['set-local-storage-item.js', ['ubo-set-local-storage-item.js']],
    ['nobab.js', ['prevent-bab.js']],
    ['nobab2.js', ['prevent-bab2.js']],
  ];
  for (const [target, extraAliases] of aliasAdditions) {
    const s = scriptletByName.get(target);
    if (!s) continue;
    s.aliases = s.aliases || [];
    for (const alias of extraAliases) {
      if (!claimedScriptlets.has(alias)) {
        s.aliases.push(alias);
        claimedScriptlets.add(alias);
        scriptletByName.set(alias, s);
      }
    }
  }

  // Add AdGuard's prevent-element-src-loading scriptlet if missing
  if (!claimedScriptlets.has('prevent-element-src-loading.js')) {
    distribution.scriptlets.push({
      name: 'prevent-element-src-loading.js',
      aliases: [],
      dependencies: [],
      body: `function preventElementSrcLoading(tagName = '', match = '') {
  if (!tagName) return;
  const tag = String(tagName).toLowerCase();
  const re = match.startsWith('/') && match.endsWith('/') && match.length > 2
    ? new RegExp(match.slice(1, -1))
    : null;
  const matchesVal = (val) => {
    const s = String(val || '');
    if (!match) return true;
    return re ? re.test(s) : s.includes(match);
  };
  const proto = tag === 'script' ? HTMLScriptElement.prototype
    : tag === 'iframe' ? HTMLIFrameElement.prototype
    : tag === 'img' ? HTMLImageElement.prototype
    : tag === 'link' ? HTMLLinkElement.prototype
    : null;
  if (proto) {
    const prop = tag === 'link' ? 'href' : 'src';
    const desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (desc && desc.set && desc.configurable) {
      Object.defineProperty(proto, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set(value) {
          if (matchesVal(value)) return;
          return desc.set.call(this, value);
        },
      });
    }
  }
}`,
    });
  }

  return JSON.stringify(distribution);
}

/**
 * Load bundled or cached resources.json text synchronously if present.
 */
function loadBundledResourcesText(userDataCacheDir = null) {
  const candidates = [];
  if (userDataCacheDir) {
    candidates.push(path.join(userDataCacheDir, 'resources.json'));
  }
  for (const dir of resolveAdblockAssetDirs()) {
    candidates.push(path.join(dir, 'resources.json'));
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf8');
      }
    } catch { /* try next */ }
  }
  // Construct minimal AdGuard redirects distribution if no resources.json exists yet
  return buildMergedResourcesJson('');
}

/**
 * Resolve an appropriate AdGuard redirect shim for a blocked URL + resourceType.
 * Prefers Ghostery engine's `resources.getResource(...)` when loaded, with clean
 * built-in XML/JS fallbacks so VAST/VMAP/IMA3 players always receive a compliant
 * AdGuard response rather than network-aborting into an error state.
 */
function resolveShimByName(name, resourcesInstance = null) {
  if (resourcesInstance && typeof resourcesInstance.getResource === 'function') {
    try {
      const res = resourcesInstance.getResource(name);
      if (res && res.body !== undefined) {
        const isBase64 = String(res.contentType || '').endsWith(';base64');
        const contentType = isBase64
          ? res.contentType.slice(0, -7)
          : (res.contentType || 'text/plain');
        return {
          filename: res.filename || name,
          body: res.body,
          contentType: contentType === 'text/plain' && name.includes('vast') ? 'application/xml' : contentType,
          isBase64,
        };
      }
    } catch { /* fall back to builtin */ }
  }
  return BUILTIN_SHIMS[name] || null;
}

/**
 * Determine which AdGuard shim matches a video-ad SDK, VAST/VMAP endpoint,
 * or ad-media request even if the blocking rule lacked an explicit `$redirect`.
 */
function resolveAdguardShimForRequest(url, resourceType, resourcesInstance = null) {
  const lower = String(url || '').toLowerCase();

  if (/imasdk\.googleapis\.com\/js\/sdkloader\/ima3_dai|ima3_dai\.js/i.test(lower)) {
    return resolveShimByName('google-ima3-dai.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/imasdk\.googleapis\.com\/js\/sdkloader\/ima3|\/ima3\.js|s0\.2mdn\.net\/instream\/html5\/ima3/i.test(lower)) {
    return resolveShimByName('google-ima3.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/googlesyndication\.com\/pagead\/js\/adsbygoogle/i.test(lower)) {
    return resolveShimByName('googlesyndication-adsbygoogle.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/googletagservices\.com\/tag\/js\/gpt|securepubads\.g\.doubleclick\.net\/tag\/js\/gpt/i.test(lower)) {
    return resolveShimByName('googletagservices-gpt.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/\/prebid-ads\.js/i.test(lower)) {
    return resolveShimByName('prebid-ads.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/\/prebid(?:\.min)?\.js/i.test(lower)) {
    return resolveShimByName('prebid.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/c\.amazon-adsystem\.com\/aax2\/apstag\.js/i.test(lower)) {
    return resolveShimByName('amazon-apstag.js', resourcesInstance) || resolveShimByName('noopjs', resourcesInstance);
  }
  if (/\/vmap(?:\.xml|[/?&#]|$)/i.test(lower)) {
    return resolveShimByName('noopvmap-1.0', resourcesInstance);
  }
  if (/(?:pubads\.g\.doubleclick\.net\/gampad\/|googleads\.g\.doubleclick\.net\/pagead\/ads|\/vast(?:2|3|4)?(?:\.xml|[/?&#_-]|$)|adserver\/.*vast|output=(?:vast|xml_vast\d*)|correlator=)/i.test(lower)) {
    return resolveShimByName('noopvast-3.0', resourcesInstance);
  }

  if (resourceType === 'media') {
    return resolveShimByName('noopmp4-1s', resourcesInstance);
  }
  if (resourceType === 'sub_frame' || resourceType === 'subdocument' || resourceType === 'document') {
    return resolveShimByName('noopframe', resourcesInstance);
  }
  if (resourceType === 'script') {
    return resolveShimByName('noopjs', resourcesInstance);
  }
  if (resourceType === 'image') {
    return resolveShimByName('1x1.gif', resourcesInstance);
  }
  if (resourceType === 'stylesheet') {
    return resolveShimByName('noopcss', resourcesInstance);
  }
  return null;
}

module.exports = {
  BUILTIN_SHIMS,
  parseAdguardScriptletRule,
  convertAdguardCssRule,
  normalizeFilterListText,
  resolveAdblockAssetDirs,
  resolveAdguardRedirectsDir,
  buildMergedResourcesJson,
  loadBundledResourcesText,
  resolveAdguardShimForRequest,
};
