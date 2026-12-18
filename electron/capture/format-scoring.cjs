const { isStubOrErrorUrl } = require('../media-scoring-pipeline.cjs');

const STANDARD_HEIGHTS = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144];

function createFormatScoring({
  normalizeManifestQueryUrl,
  pickSafeProxyHeaders,
}) {
  const scoreByQuality = (a, b) => {
    const aHeight = Number(a?.height || 0);
    const bHeight = Number(b?.height || 0);
    if (bHeight !== aHeight) return bHeight - aHeight;

    const aFps = Number(a?.fps || 0);
    const bFps = Number(b?.fps || 0);
    if (bFps !== aFps) return bFps - aFps;

    return Number(b?.tbr || 0) - Number(a?.tbr || 0);
  };

  const getNormalizedHeight = (format) => {
    const note = String(format?.format_note || format?.resolution || '').toLowerCase();
    const noteP = note.match(/(\d{3,4})p/);
    const noteRes = note.match(/(\d{3,4})x(\d{3,4})/);
    const width = Number(format?.width || 0);
    const height = Number(format?.height || 0);

    const rawHeight =
      (noteP ? Number(noteP[1]) : 0) ||
      (noteRes ? Math.min(Number(noteRes[1]), Number(noteRes[2])) : 0) ||
      (width > 0 && height > 0 ? Math.min(width, height) : 0) ||
      height;

    if (rawHeight <= 0) return 0;
    const nearest = STANDARD_HEIGHTS.find((value) => Math.abs(rawHeight - value) <= 140);
    return nearest || rawHeight;
  };

  const makeQualityLabel = (format) => {
    if (!format) return 'undefined';
    const height = getNormalizedHeight(format);
    const fps = Number(format?.fps || 0);
    const fpsText = (fps && fps >= 50) ? ` ${Math.round(fps)}fps` : '';
    if (!height) return `undefined${fpsText}`;
    return `${height}p${fpsText}`;
  };

  const getFormatId = (format) => {
    const explicitId = String(format?.format_id || '').trim();
    if (explicitId) return explicitId;

    const height = getNormalizedHeight(format) || 'auto';
    const fps = Math.round(Number(format?.fps || 0));
    const ext = String(format?.ext || 'unknown');
    const abr = Math.round(Number(format?.abr || 0));
    const tbr = Math.round(Number(format?.tbr || 0));
    return `${height}-${fps}-${ext}-${abr}-${tbr}`;
  };

  const isSupportedVideoCodec = (codec) => {
    const value = String(codec || '').toLowerCase();
    if (!value || value === 'none') return false;
    return (
      value.startsWith('avc1') || value.includes('h264') ||
      value.startsWith('hev1') || value.startsWith('hvc1') ||
      value.includes('h265') || value.includes('hevc')
    );
  };

  const isExtendedVideoCodec = (codec) => {
    const value = String(codec || '').toLowerCase();
    if (!value || value === 'none') return false;
    return (
      value.startsWith('avc1') ||
      value.includes('h264') ||
      value.startsWith('hev1') || value.startsWith('hvc1') ||
      value.includes('h265') || value.includes('hevc') ||
      value.startsWith('vp9') ||
      value.startsWith('vp09') ||
      value.startsWith('vp8') || value.startsWith('vp08') ||
      value.startsWith('av01') ||
      value.includes('theora') ||
      value.includes('mpeg4') || value.includes('mp4v') ||
      value.includes('mpeg2') || value.includes('mpeg1')
    );
  };

  const isSupportedAudioCodec = (codec) => {
    const value = String(codec || '').toLowerCase();
    if (!value || value === 'none') return false;
    return (
      value.startsWith('mp4a') || value.includes('aac') ||
      value.includes('opus') || value.includes('vorbis') ||
      value.includes('flac') || value.includes('mp3') || value.includes('mp4a') ||
      value.includes('pcm')
    );
  };

  const isDirectHttpProtocol = (protocol) => {
    const value = String(protocol || '').toLowerCase();
    if (!value) return false;
    // Exclude manifest protocols – they are handled separately
    if (value.includes('m3u8') || value.includes('dash') || value.includes('ism')) return false;
    return value.includes('http');
  };

  const isHlsProtocol = (protocol) => String(protocol || '').toLowerCase().includes('m3u8');
  const isDashProtocol = (protocol) => String(protocol || '').toLowerCase().includes('mpd');
  const isDirectBinaryMediaPath = (value) => /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m4a|aac|ts|m4s)(?:\/)?(?:$|\?|#)/i.test(String(value || '').toLowerCase());

  const isLikelyAv1Url = (rawUrl) => /(?:^|[\/_\-.,])(?:av1|av01)(?:[\/_\-.,]|$)/i.test(String(rawUrl || ''));
  const isLikelyManifestUrl = (rawUrl) => /\.(m3u8|mpd)(?:\/)?(?:$|\?|#)/i.test(String(rawUrl || '')) || /media=hls/i.test(String(rawUrl || ''));
  const isLikelyDirectMp4Url = (rawUrl) => /\.mp4(?:\/)?(?:$|\?|#)/i.test(String(rawUrl || ''));

  /**
   * Pick the best URL to auto-play from Playwright capture results.
   * Strategy: prefer 1080p > 720p > primary (the URL actually playing).
   * All qualities are still passed to the frontend for user switching.
   */
  const pickPreferredPlayableUrlFromPlaywrightResult = (playwrightResult) => {
    const primaryUrl = String(playwrightResult?.url || '').trim();
    const primaryHeaders = playwrightResult?.proxyHeaders || null;
    const qualities = Array.isArray(playwrightResult?.qualities) ? playwrightResult.qualities : [];

    if (!primaryUrl || isStubOrErrorUrl(primaryUrl)) return null;

    // Parse quality label to get resolution number
    const getRes = (label) => {
      const text = String(label || '').toLowerCase();
      if (!text) return 0;
      if (/2160p|\b4k\b|\buhd\b/.test(text)) return 2160;
      if (/1440p|\b2k\b|\bqhd\b/.test(text)) return 1440;
      if (/1080p|\bfhd\b/.test(text)) return 1080;
      const match = text.match(/(?:^|[^a-z0-9])(\d{3,4})\s*p(?:\b|[^a-z0-9])/);
      const n = match ? parseInt(match[1], 10) : 0;
      return (n >= 144 && n <= 4320 && n !== 264 && n !== 265) ? n : 0;
    };

    // Prefer an adaptive ABR master manifest (.m3u8 / .mpd) when available so Shaka Player
    // can dynamically adapt quality to network conditions instead of locking to 1080p.
    const abrManifestFromQualities = qualities
      .map((q) => {
        const url = String(q?.value || q?.videoUrl || q?.url || '').trim();
        const label = String(q?.label || '').trim();
        return {
          url,
          label,
          res: getRes(label),
          isManifest: isLikelyManifestUrl(url),
          headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[url]) || primaryHeaders,
        };
      })
      .find(
        (q) =>
          q.url &&
          q.isManifest &&
          (q.res === 0 || /^auto\b|^master\b/i.test(q.label))
      );

    if (abrManifestFromQualities) {
      console.log(`[PICK-PREFERRED] Selected ABR manifest (${abrManifestFromQualities.label || 'Auto'}) from ${qualities.length} qualities`);
      return { url: abrManifestFromQualities.url, source: abrManifestFromQualities.label || 'Auto', headers: abrManifestFromQualities.headers };
    }

    const primaryMatchingQuality = qualities.find((q) => String(q?.value || q?.videoUrl || q?.url || '').trim() === primaryUrl);
    if (isLikelyManifestUrl(primaryUrl) && (!primaryMatchingQuality || getRes(primaryMatchingQuality.label) === 0)) {
      console.log(`[PICK-PREFERRED] Keeping primary ABR manifest (${primaryMatchingQuality?.label || 'Auto'}) over static single-resolution variants`);
      return {
        url: primaryUrl,
        source: primaryMatchingQuality?.label || 'Auto',
        headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[primaryUrl]) || primaryHeaders,
      };
    }

    // Find a quality entry by resolution, preferring 1080p > 720p > highest (and non-AV1 over AV1)
    const withRes = qualities
      .map(q => {
        const url = String(q?.value || q?.videoUrl || q?.url || '').trim();
        return {
          url,
          label: String(q?.label || ''),
          res: getRes(q?.label),
          isAv1: isLikelyAv1Url(url) || /\bav1\b/i.test(String(q?.label || '')),
          isManifest: isLikelyManifestUrl(url),
          headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[url]) || primaryHeaders
        };
      })
      .filter(q => q.url && q.res > 0)
      .sort((a, b) => (b.res - a.res) || (Number(a.isAv1) - Number(b.isAv1)) || (Number(b.isManifest) - Number(a.isManifest)));

    if (withRes.length > 0) {
      const p1080 = withRes.find(q => q.res === 1080);
      if (p1080) {
        console.log(`[PICK-PREFERRED] Selected ${p1080.label} (1080p) from ${qualities.length} qualities`);
        return { url: p1080.url, source: p1080.label, headers: p1080.headers };
      }
      const p720 = withRes.find(q => q.res === 720);
      if (p720) {
        console.log(`[PICK-PREFERRED] Selected ${p720.label} (720p) from ${qualities.length} qualities`);
        return { url: p720.url, source: p720.label, headers: p720.headers };
      }
      // Never downgrade a primary ABR master manifest (which may contain 720p/1080p+ variants)
      // to a low-resolution progressive fallback (< 720p, such as 480p.mp4).
      const maxConcreteRes = withRes[0].res;
      if (maxConcreteRes < 720 && isLikelyManifestUrl(primaryUrl)) {
        const matchingPrimaryManifest = qualities.find(q => String(q?.value || q?.videoUrl || q?.url || '').trim() === primaryUrl);
        console.log(`[PICK-PREFERRED] Keeping ABR manifest (${matchingPrimaryManifest?.label || 'primary'}) over sub-720p fallback (${withRes[0].label})`);
        return {
          url: primaryUrl,
          source: matchingPrimaryManifest?.label || 'primary',
          headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[primaryUrl]) || primaryHeaders
        };
      }
      // Fall back to highest resolution
      console.log(`[PICK-PREFERRED] Selected ${withRes[0].label} (${withRes[0].res}p) from ${qualities.length} qualities`);
      return { url: withRes[0].url, source: withRes[0].label, headers: withRes[0].headers };
    }

    // No concrete resolution labels — check if primaryUrl is in qualities (e.g. Auto ABR master)
    const matchingPrimary = qualities.find(q => String(q?.value || q?.videoUrl || q?.url || '').trim() === primaryUrl);
    if (matchingPrimary) {
      const mUrl = String(matchingPrimary.value || matchingPrimary.videoUrl || matchingPrimary.url || '').trim();
      console.log(`[PICK-PREFERRED] Selected ${matchingPrimary.label || 'primary'} from ${qualities.length} qualities`);
      return {
        url: mUrl,
        source: matchingPrimary.label || 'primary',
        headers: (playwrightResult.qualityHeaders && playwrightResult.qualityHeaders[mUrl]) || primaryHeaders
      };
    }

    // No labeled qualities — use the primary URL
    console.log(`[PICK-PREFERRED] Using primary URL (no quality labels found)`);
    return { url: primaryUrl, source: 'primary', headers: primaryHeaders };
  };

  const parsePotentialJsonOutput = (rawValue) => {
    const text = String(rawValue || '').trim();
    if (!text) return null;

    const candidates = [];
    candidates.push(text);

    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length > 0) {
      candidates.push(lines[lines.length - 1]);
    }

    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidates.push(text.slice(firstBrace, lastBrace + 1));
    }

    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        // Try the next candidate.
      }
    }

    return null;
  };

  const pickMediaNode = (output) => {
    if (!output || typeof output !== 'object') return output;
    if (!Array.isArray(output.entries)) return output;

    const firstEntry = output.entries.find((entry) => entry && typeof entry === 'object');
    if (!firstEntry) return output;

    return {
      ...firstEntry,
      title: firstEntry.title || output.title || 'Online Video'
    };
  };

  // MODIFIED: include .mpd as a playable media extension
  const isLikelyDirectMediaUrl = (rawUrl) => {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      const pathname = parsed.pathname.toLowerCase();
      const mimeType = String(parsed.searchParams.get('mime') || '').toLowerCase();
      return (
        /\.(mp4|webm|ogg|mkv|mov|avi|m4v|m3u8|mpd)(?:\/)?$/i.test(pathname) ||
        mimeType.startsWith('video/') ||
        mimeType.includes('mpegurl') ||
        mimeType.includes('dash') ||
        mimeType.includes('mpd')
      );
    } catch {
      return false;
    }
  };

  const YTDLP_SUPPORTED_KEYWORDS = [
    'youtube.com',
    'youtu.be',
    'youtube-nocookie.com',
    'instagram.com',
    'instagr.am',
    'facebook.com',
    'fb.watch',
    'fb.com',
  ];

  const isYtdlpSupportedSiteUrl = (url) => {
    const lowerUrl = String(url || '').toLowerCase();
    // Exclude Google Drive URLs so they continue to go through the dedicated Google Drive extraction logic first
    if (lowerUrl.includes('drive.google.com') || lowerUrl.includes('drive.usercontent.google.com') || lowerUrl.includes('.c.drive.google.com')) {
      return false;
    }
    try {
      const parsed = new URL(lowerUrl);
      return YTDLP_SUPPORTED_KEYWORDS.some(kw => parsed.hostname === kw || parsed.hostname.endsWith('.' + kw));
    } catch (e) {
      return YTDLP_SUPPORTED_KEYWORDS.some(kw => lowerUrl.includes(kw));
    }
  };

  const buildOnlineQualities = (rawOutput) => {
    const output = pickMediaNode(rawOutput);
    const rawFormats = Array.isArray(output?.formats) ? output.formats : [];
    const formats = rawFormats.filter((f) => f?.url && !isStubOrErrorUrl(f.url));
    const qualities = [];
    const seenUrls = new Set();

    const addQuality = (label, url, audioUrl, formatName) => {
      if (!url || seenUrls.has(url)) return;
      seenUrls.add(url);
      qualities.push({
        label,
        value: url,
        videoUrl: url,
        audioUrl: audioUrl || null,
        format: formatName
      });
    };

    const manifests = formats.filter(
      (f) => f.url && (isHlsProtocol(f.protocol) || isDashProtocol(f.protocol))
    );

    const masterManifest = manifests.find(f => !f.height && !f.vcodec || f.format_id?.includes('manifest') || f.url.includes('master'));
    if (masterManifest) {
      const formatName = isHlsProtocol(masterManifest.protocol) ? 'HLS' : 'DASH';
      addQuality('Auto', masterManifest.url, null, formatName);
    }

    const progressive = formats.filter(
      (f) => f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none' && isDirectHttpProtocol(f.protocol)
    );
    progressive.sort((a, b) => (b.height || 0) - (a.height || 0));

    for (const f of progressive) {
      const label = f.height ? `${f.height}p` : (f.format_note || 'Source');
      const formatName = f.ext ? f.ext.toUpperCase() : 'AVC';
      addQuality(label, f.url, null, formatName);
    }

    const videoOnly = formats.filter(
      (f) => f.url && f.vcodec && f.vcodec !== 'none' && (!f.acodec || f.acodec === 'none') && isDirectHttpProtocol(f.protocol)
    );
    const audioOnly = formats.filter(
      (f) => f.url && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none') && isDirectHttpProtocol(f.protocol)
    );

    if (videoOnly.length > 0) {
      videoOnly.sort((a, b) => (b.height || 0) - (a.height || 0));
      audioOnly.sort((a, b) => (b.abr || 0) - (a.abr || 0));
      const bestAudio = audioOnly[0] || null;

      for (const f of videoOnly) {
        const label = f.height ? `${f.height}p` : (f.format_note || 'Video');
        const formatName = f.ext ? f.ext.toUpperCase() : 'AVC';
        addQuality(label, f.url, bestAudio?.url || null, formatName);
      }
    }

    const hlsStreams = formats.filter(
      (f) => f.url && f.vcodec && f.vcodec !== 'none' && isHlsProtocol(f.protocol)
    );
    hlsStreams.sort((a, b) => (b.height || 0) - (a.height || 0));
    for (const f of hlsStreams) {
      const label = f.height ? `${f.height}p` : (f.format_note || 'HLS');
      addQuality(label, f.url, null, 'HLS');
    }

    if (qualities.length === 0 && output?.url && !isStubOrErrorUrl(output.url)) {
      const isManifest = isLikelyManifestUrl(output.url);
      addQuality('Default', output.url, null, isManifest ? 'HLS' : 'WEB');
    }

    return qualities;
  };

  const syncPayloadSelectionWithQualities = (payload, proxiedQualities) => {
    if (!payload || !Array.isArray(proxiedQualities) || proxiedQualities.length === 0) return;
    const matched = proxiedQualities.find((entry) => {
      const v = entry.value || entry.videoUrl;
      return v && v === payload.url;
    });
    const chosen = matched || proxiedQualities[0];
    const chosenUrl = chosen.value || chosen.videoUrl || null;
    if (chosenUrl) {
      payload.url = chosenUrl;
      payload.selectedQuality = chosenUrl;
      if (chosen.audioUrl !== undefined && chosen.audioUrl !== null) {
        payload.audioUrl = chosen.audioUrl;
      }
      if (chosen.format) {
        payload.format = chosen.format;
      }
    }
  };

  // MODIFIED: also accept DASH manifests as playable streams
  const buildOnlineStreamPayload = (rawOutput) => {
    const output = pickMediaNode(rawOutput);
    const rawFormats = Array.isArray(output?.formats) ? output.formats : [];
    const formats = rawFormats.filter((f) => f?.url && !isStubOrErrorUrl(f.url));

    // First, try to find any format that is a manifest (HLS or DASH) – those are playable via the proxy
    const manifestFormat = formats.find(
      (format) =>
        !!format?.url &&
        (isHlsProtocol(format.protocol) || isDashProtocol(format.protocol))
    );
    if (manifestFormat?.url) {
      return {
        url: manifestFormat.url,
        audioUrl: null,
        title: output?.title || 'Online Video',
        format: isHlsProtocol(manifestFormat.protocol) ? 'HLS' : 'DASH',
        proxyHeaders: pickSafeProxyHeaders(manifestFormat.http_headers || output?.http_headers)
      };
    }

    const supportedFormats = formats.filter(
      (format) =>
        isSupportedVideoCodec(format?.vcodec) &&
        (!format?.acodec || format.acodec === 'none' || isSupportedAudioCodec(format.acodec))
    );

    const formatPool = supportedFormats.length > 0 ? supportedFormats : formats;

    const progressiveMp4 =
      formatPool
        .filter(
          (format) =>
            !!format?.url &&
            format.ext === 'mp4' &&
            format.vcodec &&
            format.vcodec !== 'none' &&
            format.acodec &&
            format.acodec !== 'none' &&
            typeof format.protocol === 'string' &&
            isDirectHttpProtocol(format.protocol)
        )
        .sort(scoreByQuality)[0] || null;

    if (progressiveMp4?.url) {
      return {
        url: progressiveMp4.url,
        audioUrl: null,
        title: output?.title || 'Online Video',
        format: 'AVC',
        proxyHeaders: pickSafeProxyHeaders(progressiveMp4.http_headers || output?.http_headers)
      };
    }

    const videoOnlyMp4 =
      formatPool
        .filter(
          (format) =>
            !!format?.url &&
            format.ext === 'mp4' &&
            format.vcodec &&
            format.vcodec !== 'none' &&
            (!format.acodec || format.acodec === 'none') &&
            typeof format.protocol === 'string' &&
            isDirectHttpProtocol(format.protocol)
        )
        .sort(scoreByQuality)[0] || null;

    const audioOnly =
      formats
        .filter(
          (format) =>
            !!format?.url &&
            (!format.vcodec || format.vcodec === 'none') &&
            format.acodec &&
            format.acodec !== 'none' &&
            (format.ext === 'm4a' || format.ext === 'mp4' || format.ext === 'webm') &&
            typeof format.protocol === 'string' &&
            isDirectHttpProtocol(format.protocol)
        )
        .sort((a, b) => Number(b?.abr || 0) - Number(a?.abr || 0))[0] || null;

    if (videoOnlyMp4?.url) {
      return {
        url: videoOnlyMp4.url,
        audioUrl: audioOnly?.url || null,
        title: output?.title || 'Online Video',
        format: 'AVC',
        proxyHeaders: pickSafeProxyHeaders(videoOnlyMp4.http_headers || output?.http_headers),
        audioProxyHeaders: pickSafeProxyHeaders(audioOnly?.http_headers || output?.http_headers)
      };
    }

    const hlsVideo =
      formats
        .filter(
          (format) =>
            !!format?.url &&
            format.vcodec &&
            format.vcodec !== 'none' &&
            typeof format.protocol === 'string' &&
            isHlsProtocol(format.protocol)
        )
        .sort(scoreByQuality)[0] || null;

    if (hlsVideo?.url) {
      return {
        url: hlsVideo.url,
        audioUrl: null,
        title: output?.title || 'Online Video',
        format: 'HLS',
        proxyHeaders: pickSafeProxyHeaders(hlsVideo.http_headers || output?.http_headers)
      };
    }

    if (Array.isArray(output?.requested_formats) && output.requested_formats.length > 0) {
      const videoFormat = output.requested_formats.find(
        (format) => format.vcodec !== 'none' && format.url && isDirectHttpProtocol(format.protocol)
      );
      const audioFormat = output.requested_formats.find(
        (format) => format.acodec !== 'none' && format.url && isDirectHttpProtocol(format.protocol)
      );

      if (videoFormat?.url) {
        return {
          url: videoFormat.url,
          audioUrl: audioFormat && audioFormat !== videoFormat ? audioFormat.url : null,
          title: output?.title || 'Online Video',
          format: videoFormat.vcodec && (videoFormat.vcodec.includes('avc1') || videoFormat.vcodec.includes('h264')) ? 'AVC' : 'WEB',
          proxyHeaders: pickSafeProxyHeaders(videoFormat.http_headers || output?.http_headers),
          audioProxyHeaders: pickSafeProxyHeaders(audioFormat?.http_headers || output?.http_headers)
        };
      }
    }

    const anyVideo = formatPool.find(
      (format) => format.url && format.vcodec && format.vcodec !== 'none' && isDirectHttpProtocol(format.protocol)
    );
    if (anyVideo?.url) {
      return {
        url: anyVideo.url,
        audioUrl: null,
        title: output?.title || 'Online Video',
        format: anyVideo.ext ? anyVideo.ext.toUpperCase() : 'WEB',
        proxyHeaders: pickSafeProxyHeaders(anyVideo.http_headers || output?.http_headers)
      };
    }

    if (output?.url && isLikelyDirectMediaUrl(output.url)) {
      return {
        url: output.url,
        audioUrl: null,
        title: output?.title || 'Online Video',
        format: output.ext ? output.ext.toUpperCase() : (isLikelyManifestUrl(output.url) ? 'HLS' : 'WEB'),
        proxyHeaders: pickSafeProxyHeaders(output?.http_headers)
      };
    }

    return null;
  };

  const resolveDirectMediaUrl = (rawUrl) => {
    try {
      const parsed = new URL(normalizeManifestQueryUrl(String(rawUrl || '').trim()));
      const host = parsed.hostname.toLowerCase();
      const pathname = parsed.pathname.toLowerCase();
      const mimeType = String(parsed.searchParams.get('mime') || '').toLowerCase();
      // NOTE: We intentionally do NOT match by file extension (.mp4, .mkv, etc.)
      // because many websites use media-like extensions for HTML wrapper pages.
      // Extension-based detection is handled by the Smart Probe (header check + ffprobe).
      const isDriveVideoPlayback =
        pathname.includes('videoplayback') ||
        host.endsWith('.c.drive.google.com') ||
        host.includes('googlevideo.com') ||
        (host.includes('drive.google.com') && pathname.includes('videoplayback'));
      const hasVideoMime =
        mimeType.startsWith('video/') || mimeType.includes('mpegurl') || mimeType.includes('x-mpegurl') || mimeType.includes('dash') || mimeType.includes('mpd');

      if (!isDriveVideoPlayback && !hasVideoMime) return null;

      return {
        url: parsed.toString(),
        audioUrl: null,
        title: parsed.pathname.split('/').filter(Boolean).pop() || 'Online Video',
        proxyHeaders: null
      };
    } catch {
      return null;
    }
  };

  const isLikelyThumbnailUrl = (url) => {
    const lower = String(url || '').toLowerCase();
    return (
      lower.includes('thumb') ||
      lower.includes('thumbnail') ||
      lower.includes('sprite') ||
      lower.includes('preview') ||
      lower.includes('seek') ||
      lower.includes('/thumbs/') ||
      lower.endsWith('thumbs.vtt') ||
      lower.includes('tile') ||
      lower.includes('storyboard')
    );
  };

  const extractLanguageFromUrl = (rawUrl) => {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      const haystack = `${parsed.pathname} ${parsed.search}`.toLowerCase();
      const matches = [
        haystack.match(/(?:^|[\/_\-.])(en|eng|english)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(es|spa|spanish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(fr|fra|fre|french)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(de|ger|deu|german)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(it|ita|italian)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(pt|por|pt-br|ptbr|portuguese)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(br|brazilian)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(ja|jpn|jp|japanese)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(ko|kor|kr|korean)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(zh|chi|zho|cn|chs|cht|chinese)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(ru|rus|russian)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(ar|ara|arabic)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(hi|hin|hindi)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(tr|tur|turkish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(pl|pol|polish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(nl|dut|nld|dutch)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(sv|swe|swedish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(da|dan|danish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(fi|fin|finnish)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(no|nor|norwegian)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(cs|cze|ces|czech)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(el|gre|ell|greek)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(he|heb|hebrew)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(th|tha|thai)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(vi|vie|vietnamese)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(id|ind|indonesian)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])(ms|may|msa|malay)(?:$|[\/_\-.])/i),
        haystack.match(/(?:^|[\/_\-.])([a-z]{2})(?:$|[\/_\-.])/i)
      ].find(Boolean);

      if (!matches || !matches[1]) return null;
      const value = String(matches[1]).toLowerCase();
      const map = {
        eng: 'en', english: 'en', spa: 'es', spanish: 'es', fra: 'fr', fre: 'fr', french: 'fr',
        ger: 'de', deu: 'de', german: 'de', ita: 'it', italian: 'it', por: 'pt', portuguese: 'pt',
        brazilian: 'pt-br', ptbr: 'pt-br', jpn: 'ja', japanese: 'ja', kor: 'ko', korean: 'ko',
        chi: 'zh', zho: 'zh', chinese: 'zh', chs: 'zh-cn', cht: 'zh-tw', rus: 'ru', russian: 'ru',
        ara: 'ar', arabic: 'ar', hin: 'hi', hindi: 'hi', tur: 'tr', turkish: 'tr', pol: 'pl', polish: 'pl',
        dut: 'nl', nld: 'nl', dutch: 'nl', swe: 'sv', swedish: 'sv', dan: 'da', danish: 'da',
        fin: 'fi', finnish: 'fi', nor: 'no', norwegian: 'no', cze: 'cs', ces: 'cs', czech: 'cs',
        gre: 'el', ell: 'el', greek: 'el', heb: 'he', hebrew: 'he', tha: 'th', thai: 'th',
        vie: 'vi', vietnamese: 'vi', ind: 'id', indonesian: 'id', may: 'ms', msa: 'ms', malay: 'ms',
        br: 'pt-br', jp: 'ja', kr: 'ko', cn: 'zh-cn'
      };
      return map[value] || value;
    } catch {
      return null;
    }
  };

  const getReadableLanguageName = (language) => {
    const value = String(language || '').trim().toLowerCase();
    const map = {
      en: 'English',
      ja: 'Japanese',
      es: 'Spanish',
      fr: 'French',
      de: 'German',
      it: 'Italian',
      pt: 'Portuguese',
      'pt-br': 'Portuguese (BR)',
      ko: 'Korean',
      zh: 'Chinese',
      'zh-cn': 'Chinese (Simplified)',
      'zh-tw': 'Chinese (Traditional)',
      ru: 'Russian',
      ar: 'Arabic',
      hi: 'Hindi',
      tr: 'Turkish'
    };
    return map[value] || (value ? value.toUpperCase() : 'Unknown');
  };

  const extractLanguageFromLabel = (rawLabel) => {
    const value = String(rawLabel || '').trim().toLowerCase();
    if (!value) return null;

    const patterns = [
      [/\benglish\b|\beng\b|\ben\b/i, 'en'],
      [/\bjapanese\b|\bjpn\b|\bja\b|\bjp\b/i, 'ja'],
      [/\bspanish\b|\bspa\b|\bes\b/i, 'es'],
      [/\bfrench\b|\bfra\b|\bfre\b|\bfr\b/i, 'fr'],
      [/\bgerman\b|\bger\b|\bdeu\b|\bde\b/i, 'de'],
      [/\bitalian\b|\bita\b|\bit\b/i, 'it'],
      [/\bportuguese\b|\bpor\b|\bpt\b/i, 'pt'],
      [/\bportuguese\s*\(br\)|\bbrazilian\b|\bpt-br\b|\bptbr\b/i, 'pt-br'],
      [/\bkorean\b|\bkor\b|\bko\b|\bkr\b/i, 'ko'],
      [/\bchinese\b|\bzho\b|\bchi\b|\bzh\b|\bcn\b/i, 'zh'],
      [/\brussian\b|\brus\b|\bru\b/i, 'ru'],
      [/\barabic\b|\bara\b|\bar\b/i, 'ar'],
      [/\bhindi\b|\bhin\b|\bhi\b/i, 'hi'],
      [/\bturkish\b|\btur\b|\btr\b/i, 'tr']
    ];

    const matched = patterns.find(([pattern]) => pattern.test(value));
    return matched ? matched[1] : null;
  };

  const getSubtitleFormatFromUrl = (rawUrl) => {
    const matched = String(rawUrl || '').match(/\.([a-z0-9]+)(?:$|\?)/i);
    const ext = String(matched?.[1] || '').toLowerCase();
    if (['vtt', 'srt', 'ass', 'ssa'].includes(ext)) return ext.toUpperCase();
    return 'SUB';
  };

  const buildCapturedSubtitleDescriptor = ({
    url,
    language,
    label,
    kind,
    isDefault = false
  }) => {
    const confirmedLanguage =
      extractLanguageFromLabel(label) ||
      (String(language || '').trim() ? String(language || '').trim().toLowerCase() : null) ||
      extractLanguageFromUrl(url) ||
      null;

    return {
      url,
      language: confirmedLanguage,
      label: getReadableLanguageName(confirmedLanguage),
      format: getSubtitleFormatFromUrl(url),
      kind: kind || 'subtitles',
      isDefault: !!isDefault
    };
  };

  return {
    STANDARD_HEIGHTS,
    scoreByQuality,
    getNormalizedHeight,
    makeQualityLabel,
    getFormatId,
    isSupportedVideoCodec,
    isExtendedVideoCodec,
    isSupportedAudioCodec,
    isDirectHttpProtocol,
    isHlsProtocol,
    isDashProtocol,
    isDirectBinaryMediaPath,
    isLikelyAv1Url,
    isLikelyManifestUrl,
    isLikelyDirectMp4Url,
    pickPreferredPlayableUrlFromPlaywrightResult,
    parsePotentialJsonOutput,
    pickMediaNode,
    isLikelyDirectMediaUrl,
    YTDLP_SUPPORTED_KEYWORDS,
    isYtdlpSupportedSiteUrl,
    buildOnlineQualities,
    syncPayloadSelectionWithQualities,
    buildOnlineStreamPayload,
    resolveDirectMediaUrl,
    isLikelyThumbnailUrl,
    extractLanguageFromUrl,
    getReadableLanguageName,
    extractLanguageFromLabel,
    getSubtitleFormatFromUrl,
    buildCapturedSubtitleDescriptor,
  };
}

module.exports = {
  STANDARD_HEIGHTS,
  createFormatScoring,
};
