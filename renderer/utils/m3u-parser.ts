import type { PlaylistEntry } from "../types/media.ts";
import {
  CLEARKEY_KEY_SYSTEM,
  PLAYREADY_KEY_SYSTEM,
  WIDEVINE_KEY_SYSTEM,
  mapDrmSchemeToKeySystem,
  mergeDrmConfigs,
  parseClearKeyInput,
  type DrmScheme,
  type DrmSessionConfig,
} from "../playback/drm-config.ts";

function parseHeaderQuerySegment(rawSegment: string, dest: Record<string, string>): void {
  for (const hdr of rawSegment.split('&')) {
    const hdrEq = hdr.indexOf('=');
    if (hdrEq <= 0) continue;
    const hk = hdr.substring(0, hdrEq).trim().toLowerCase();
    const rawVal = hdr.substring(hdrEq + 1).trim();
    let hv = rawVal;
    try {
      hv = decodeURIComponent(rawVal);
    } catch { }
    if (!hk) continue;
    if (hk === 'referrer') dest['referer'] = hv;
    else dest[hk] = hv;
  }
}

export function parseM3U(text: string, _sourceName: string): { entries: PlaylistEntry[]; groups: string[] } {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const entries: PlaylistEntry[] = [];
  const groupSet = new Set<string>();
  let pendingDuration = -1;
  let pendingName = '';
  let pendingLogo = '';
  let pendingGroup = '';
  let pendingHeaders: Record<string, string> = {};
  let pendingDrmKeys: Record<string, string> = {};
  let pendingDrmScheme: DrmScheme = 'none';
  let pendingDrmServers: Record<string, string> = {};
  let pendingUnboundLicenseServer: string | null = null;
  let pendingLicenseHeaders: Record<string, string> = {};
  let idx = 0;

  const parseKodiLicenseKey = (rawVal: string) => {
    const val = rawVal.trim();
    if (!val) return;

    // Kodi pipe format: license_url|headers|post_data|response_pattern
    if (val.includes('|')) {
      const parts = val.split('|');
      const licenseTarget = (parts[0] || '').trim();
      const headerSpec = (parts[1] || '').trim();

      if (headerSpec) {
        parseHeaderQuerySegment(headerSpec, pendingLicenseHeaders);
      }

      if (/^https?:\/\//i.test(licenseTarget)) {
        const keySystem = mapDrmSchemeToKeySystem(pendingDrmScheme);
        if (keySystem) {
          pendingDrmServers[keySystem] = licenseTarget;
        } else {
          pendingUnboundLicenseServer = licenseTarget;
        }
      } else if (licenseTarget) {
        const parsed = parseClearKeyInput(licenseTarget);
        Object.assign(pendingDrmKeys, parsed);
        if (Object.keys(parsed).length > 0 && pendingDrmScheme === 'none') {
          pendingDrmScheme = 'clearkey';
        }
      }
      return;
    }

    if (/^https?:\/\//i.test(val)) {
      const keySystem = mapDrmSchemeToKeySystem(pendingDrmScheme);
      if (keySystem) {
        pendingDrmServers[keySystem] = val;
      } else {
        pendingUnboundLicenseServer = val;
      }
      return;
    }

    const parsed = parseClearKeyInput(val);
    if (Object.keys(parsed).length > 0) {
      Object.assign(pendingDrmKeys, parsed);
      if (pendingDrmScheme === 'none') pendingDrmScheme = 'clearkey';
    } else if (!val.includes(':') && !val.includes('{')) {
      // Bare single ClearKey value (default zero KID)
      const fallback = parseClearKeyInput(`00000000000000000000000000000000:${val}`);
      if (Object.keys(fallback).length > 0) {
        Object.assign(pendingDrmKeys, fallback);
      } else {
        pendingDrmKeys['00000000000000000000000000000000'] = val;
      }
      if (pendingDrmScheme === 'none') pendingDrmScheme = 'clearkey';
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^#EXTM3U\b/i.test(line)) continue;

    // Parse #EXTVLCOPT directives (e.g. http-user-agent, http-referrer)
    if (/^#EXTVLCOPT:/i.test(line)) {
      const optVal = line.substring(11);
      const eqIdx = optVal.indexOf('=');
      if (eqIdx > 0) {
        const optKey = optVal.substring(0, eqIdx).trim().toLowerCase();
        const optData = optVal.substring(eqIdx + 1).trim();
        if (optKey === 'http-user-agent') pendingHeaders['user-agent'] = optData;
        else if (optKey === 'http-referrer' || optKey === 'http-referer') pendingHeaders['referer'] = optData;
        else if (optKey === 'http-origin') pendingHeaders['origin'] = optData;
      }
      continue;
    }

    // Parse #EXTHTTP JSON headers (e.g. {"cookie":"..."})
    if (/^#EXTHTTP:/i.test(line)) {
      try {
        const jsonStr = line.substring(9).trim();
        const parsed = JSON.parse(jsonStr);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') pendingHeaders[k.toLowerCase()] = v;
          }
        }
      } catch { /* ignore malformed JSON */ }
      continue;
    }

    // Parse KODIPROP DRM scheme, keys, license servers, and headers
    if (/^#KODIPROP:/i.test(line)) {
      const propVal = line.substring(10);
      const eqIdx = propVal.indexOf('=');
      if (eqIdx > 0) {
        const key = propVal.substring(0, eqIdx).trim().toLowerCase();
        const val = propVal.substring(eqIdx + 1).trim();
        if (key === 'inputstream.adaptive.license_type') {
          const lowerType = val.toLowerCase();
          if (lowerType.includes('widevine')) pendingDrmScheme = 'widevine';
          else if (lowerType.includes('playready')) pendingDrmScheme = 'playready';
          else if (lowerType.includes('clearkey')) pendingDrmScheme = 'clearkey';
          if (pendingUnboundLicenseServer) {
            const ks = mapDrmSchemeToKeySystem(pendingDrmScheme) || WIDEVINE_KEY_SYSTEM;
            pendingDrmServers[ks] = pendingUnboundLicenseServer;
            pendingUnboundLicenseServer = null;
          }
        } else if (key === 'inputstream.adaptive.license_key') {
          parseKodiLicenseKey(val);
        } else if (key === 'inputstream.adaptive.license_headers') {
          parseHeaderQuerySegment(val, pendingLicenseHeaders);
        } else if (key === 'inputstream.adaptive.manifest_headers' || key === 'inputstream.adaptive.stream_headers') {
          parseHeaderQuerySegment(val, pendingHeaders);
        }
      }
      continue;
    }

    // Skip other comment/directive lines (but NOT #EXTINF)
    if (line.startsWith('#') && !/^#EXTINF:/i.test(line)) continue;

    if (/^#EXTINF:/i.test(line)) {
      // Parse: #EXTINF:duration tvg-logo="..." group-title="...",Track Name
      const afterTag = line.substring(8);

      let inQuotes = false;
      let commaIdx = -1;
      for (let j = 0; j < afterTag.length; j++) {
        if (afterTag[j] === '"') {
          inQuotes = !inQuotes;
        } else if (afterTag[j] === ',' && !inQuotes) {
          commaIdx = j;
          break;
        }
      }

      const metaPart = commaIdx >= 0 ? afterTag.substring(0, commaIdx) : afterTag;
      pendingName = commaIdx >= 0 ? afterTag.substring(commaIdx + 1).trim() : '';

      const durMatch = metaPart.match(/^-?\d+/);
      pendingDuration = durMatch ? parseInt(durMatch[0]) : -1;

      const logoMatch = metaPart.match(/tvg-logo=(?:"([^"]*)"|([^\s]+))/i);
      pendingLogo = logoMatch ? (logoMatch[1] || logoMatch[2]) : '';

      const groupMatch = metaPart.match(/group-title=(?:"([^"]*)"|([^\s]+))/i);
      pendingGroup = groupMatch ? (groupMatch[1] || groupMatch[2]) : '';
      if (pendingGroup) groupSet.add(pendingGroup);
      continue;
    }

    if (!line.startsWith('#')) {
      // URL/path line — also parse pipe-separated headers & DRM hints (|key=val&key=val)
      let url = line;
      const pipeIdx = url.indexOf('|');
      if (pipeIdx > 0) {
        const pipeParams = url.substring(pipeIdx + 1);
        url = url.substring(0, pipeIdx);
        for (const param of pipeParams.split('&')) {
          const eqIdx = param.indexOf('=');
          if (eqIdx > 0) {
            const pk = param.substring(0, eqIdx).trim().toLowerCase();
            const pv = param.substring(eqIdx + 1).trim();
            if (pk === 'user-agent') pendingHeaders['user-agent'] = pv;
            else if (pk === 'referer' || pk === 'referrer') pendingHeaders['referer'] = pv;
            else if (pk === 'origin') pendingHeaders['origin'] = pv;
            else if (pk === 'cookie') pendingHeaders['cookie'] = pv;
            else if (pk === 'drmscheme') {
              const lowerScheme = pv.toLowerCase();
              if (lowerScheme.includes('widevine')) pendingDrmScheme = 'widevine';
              else if (lowerScheme.includes('playready')) pendingDrmScheme = 'playready';
              else if (lowerScheme.includes('clearkey')) pendingDrmScheme = 'clearkey';
              if (pendingUnboundLicenseServer) {
                const ks = mapDrmSchemeToKeySystem(pendingDrmScheme) || WIDEVINE_KEY_SYSTEM;
                pendingDrmServers[ks] = pendingUnboundLicenseServer;
                pendingUnboundLicenseServer = null;
              }
            } else if (pk === 'drmlicense') {
              parseKodiLicenseKey(pv);
            } else {
              pendingHeaders[pk] = pv;
            }
          }
        }
      }

      if (pendingUnboundLicenseServer) {
        const keySystem = mapDrmSchemeToKeySystem(pendingDrmScheme) || WIDEVINE_KEY_SYSTEM;
        pendingDrmServers[keySystem] = pendingUnboundLicenseServer;
        if (pendingDrmScheme === 'none') {
          pendingDrmScheme =
            keySystem === PLAYREADY_KEY_SYSTEM
              ? 'playready'
              : keySystem === CLEARKEY_KEY_SYSTEM
                ? 'clearkey'
                : 'widevine';
        }
        pendingUnboundLicenseServer = null;
      }

      const entryName = pendingName || url.split('/').pop()?.split('?')[0] || `Track ${idx + 1}`;
      const entryId = `pl-${idx}-${Math.abs(url.split('').reduce((a, b) => ((a << 5) - a) + b.charCodeAt(0), 0)).toString(36)}`;
      const hasHeaders = Object.keys(pendingHeaders).length > 0;
      const hasDrmKeys = Object.keys(pendingDrmKeys).length > 0;

      const drmConfig: DrmSessionConfig | null = mergeDrmConfigs(null, {
        scheme: pendingDrmScheme,
        ...(hasDrmKeys ? { clearKeys: pendingDrmKeys } : {}),
        ...(Object.keys(pendingDrmServers).length > 0 ? { servers: pendingDrmServers } : {}),
        ...(Object.keys(pendingLicenseHeaders).length > 0 ? { licenseHeaders: pendingLicenseHeaders } : {}),
      });

      entries.push({
        id: entryId,
        name: entryName,
        url,
        duration: pendingDuration,
        group: pendingGroup,
        logo: pendingLogo,
        originalIndex: idx,
        isHidden: false,
        isFavorite: false,
        ...(hasHeaders ? { httpHeaders: { ...pendingHeaders } } : {}),
        ...(hasDrmKeys ? { drmKeys: { ...pendingDrmKeys } } : {}),
        ...(drmConfig ? { drmConfig } : {}),
      });
      idx++;
      pendingDuration = -1;
      pendingName = '';
      pendingLogo = '';
      pendingGroup = '';
      pendingHeaders = {};
      pendingDrmKeys = {};
      pendingDrmScheme = 'none';
      pendingDrmServers = {};
      pendingUnboundLicenseServer = null;
      pendingLicenseHeaders = {};
    }
  }

  return { entries, groups: Array.from(groupSet).sort() };
}
