import type { PlaylistEntry } from "../types/media";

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
  let idx = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === '#EXTM3U') continue;

    // Parse #EXTVLCOPT directives (e.g. http-user-agent, http-referrer)
    if (line.startsWith('#EXTVLCOPT:')) {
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
    if (line.startsWith('#EXTHTTP:')) {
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

    // Parse KODIPROP DRM keys and headers
    if (line.startsWith('#KODIPROP:')) {
      const propVal = line.substring(10);
      const eqIdx = propVal.indexOf('=');
      if (eqIdx > 0) {
        const key = propVal.substring(0, eqIdx).trim().toLowerCase();
        const val = propVal.substring(eqIdx + 1).trim();
        if (key === 'inputstream.adaptive.license_key') {
          if (val.includes('|')) {
            console.log('[KODIPROP] Skipping non-ClearKey license_key (pipe format):', val.substring(0, 60) + '...');
          } else {
            const keysArray = val.split(',');
            for (const kPair of keysArray) {
              if (kPair.includes(':')) {
                const [kid, k] = kPair.split(':');
                pendingDrmKeys[kid] = k;
              } else {
                pendingDrmKeys['00000000000000000000000000000000'] = kPair;
              }
            }
          }
        } else if (key === 'inputstream.adaptive.manifest_headers' || key === 'inputstream.adaptive.stream_headers') {
          for (const hdr of val.split('&')) {
            const hdrEq = hdr.indexOf('=');
            if (hdrEq > 0) {
              const hk = hdr.substring(0, hdrEq).trim().toLowerCase();
              const hv = decodeURIComponent(hdr.substring(hdrEq + 1).trim());
              if (hk === 'user-agent') pendingHeaders['user-agent'] = hv;
              else if (hk === 'referer' || hk === 'referrer') pendingHeaders['referer'] = hv;
              else if (hk === 'origin') pendingHeaders['origin'] = hv;
              else if (hk === 'cookie') pendingHeaders['cookie'] = hv;
              else pendingHeaders[hk] = hv;
            }
          }
        }
      }
      continue;
    }

    // Skip other comment/directive lines (but NOT #EXTINF)
    if (line.startsWith('#') && !line.startsWith('#EXTINF')) continue;

    if (line.startsWith('#EXTINF:')) {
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

      // Parse duration (first number)
      const durMatch = metaPart.match(/^-?\d+/);
      pendingDuration = durMatch ? parseInt(durMatch[0]) : -1;

      // Parse tvg-logo (supports both quoted and unquoted values)
      const logoMatch = metaPart.match(/tvg-logo=(?:"([^"]*)"|([^\s]+))/i);
      pendingLogo = logoMatch ? (logoMatch[1] || logoMatch[2]) : '';

      // Parse group-title (supports both quoted and unquoted values)
      const groupMatch = metaPart.match(/group-title=(?:"([^"]*)"|([^\s]+))/i);
      pendingGroup = groupMatch ? (groupMatch[1] || groupMatch[2]) : '';
      if (pendingGroup) groupSet.add(pendingGroup);
      continue;
    }

    if (!line.startsWith('#')) {
      // This is a URL/path line — also parse pipe-separated headers (|key=val&key=val)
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
            else if (pk === 'drmscheme' || pk === 'drmlicense') {
              if (pk === 'drmlicense' && pv.includes(':')) {
                for (const p of pv.split(',')) {
                  const [kid, k] = p.split(':');
                  if (kid && k) pendingDrmKeys[kid.trim()] = k.trim();
                }
              }
            }
            else pendingHeaders[pk] = pv;
          }
        }
      }

      const entryName = pendingName || url.split('/').pop()?.split('?')[0] || `Track ${idx + 1}`;
      const entryId = `pl-${idx}-${Math.abs(url.split('').reduce((a, b) => ((a << 5) - a) + b.charCodeAt(0), 0)).toString(36)}`;
      const hasHeaders = Object.keys(pendingHeaders).length > 0;
      const hasDrmKeys = Object.keys(pendingDrmKeys).length > 0;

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
      });
      idx++;
      pendingDuration = -1;
      pendingName = '';
      pendingLogo = '';
      pendingGroup = '';
      pendingHeaders = {};
      pendingDrmKeys = {};
    }
  }

  return { entries, groups: Array.from(groupSet).sort() };
}
