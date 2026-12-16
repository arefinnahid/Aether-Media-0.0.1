const https = require('https');

function createYoutubeSessionManager({
  DESKTOP_USER_AGENT,
  ytDlpManager,
  extractYoutubeVideoId,
  probePlayableRangeUrl,
  extractYoutubeInfo,
  extractFormatRanges,
  buildYoutubeSession,
  isMissingPotFormat,
  isLikelyDirectMediaUrl,
  maybeProxifyPayload,
  getMediaServerOrigin,
  getActiveFetchId,
}) {
  let youtubeSession = {
    sessionId: null,
    videoId: null,
    title: '',
    bestAudioUrl: null,
    qualities: [],
    qualityMap: {},
    pageUrl: null,   // original YouTube watch URL — needed for POT resolution
  };

  const downloadSessionSnapshots = new Map();
  const youtubeSessionSnapshots = new Map();
  const MAX_CACHED_SESSION_SNAPSHOTS = 20;

  // In-flight POT resolution promises keyed by `${videoId}:${audioTrackId}`, so rapid
  // double-clicks share work without cross-contaminating different videos.
  const potResolutionInFlight = new Map();

  const createYoutubeSessionSnapshot = (sessionObj, pageUrl = null) => {
    if (!sessionObj) return null;
    const effectivePageUrl = pageUrl || sessionObj.pageUrl || null;
    const videoId = sessionObj.videoId || extractYoutubeVideoId(effectivePageUrl) || null;
    let clonedRawData = null;
    if (sessionObj.rawData) {
      try {
        clonedRawData = JSON.parse(JSON.stringify(sessionObj.rawData));
      } catch {
        clonedRawData = sessionObj.rawData;
      }
    }
    const clonedQualities = Array.isArray(sessionObj.qualities)
      ? sessionObj.qualities.map((q) => ({ ...q }))
      : [];
    const clonedAudioTracks = Array.isArray(sessionObj.audioTracks)
      ? sessionObj.audioTracks.map((t) => ({
          ...t,
          altFormatIds: Array.isArray(t.altFormatIds) ? [...t.altFormatIds] : undefined,
        }))
      : [];
    return {
      sessionId: sessionObj.sessionId || `yt-${Date.now().toString(36)}`,
      videoId,
      pageUrl: effectivePageUrl,
      title: sessionObj.title || '',
      duration: Number(sessionObj.duration || 0),
      qualities: clonedQualities,
      audioTracks: clonedAudioTracks,
      rawData: clonedRawData,
    };
  };

  const cacheYoutubeSessionSnapshot = (snapshot) => {
    if (!snapshot) return;
    const keys = [
      snapshot.sessionId ? `sid:${snapshot.sessionId}` : null,
      snapshot.videoId ? `vid:${snapshot.videoId}` : null,
      snapshot.pageUrl ? `url:${snapshot.pageUrl}` : null,
    ].filter(Boolean);

    for (const key of keys) {
      youtubeSessionSnapshots.delete(key);
      youtubeSessionSnapshots.set(key, snapshot);
    }

    while (youtubeSessionSnapshots.size > MAX_CACHED_SESSION_SNAPSHOTS * 3) {
      const oldestKey = youtubeSessionSnapshots.keys().next().value;
      if (!oldestKey) break;
      youtubeSessionSnapshots.delete(oldestKey);
    }
  };

  const setActiveYoutubeSession = (builtSession, pageUrl) => {
    youtubeSession = builtSession;
    youtubeSession.pageUrl = pageUrl;
    if (!youtubeSession.videoId) {
      youtubeSession.videoId = extractYoutubeVideoId(pageUrl);
    }
    const snapshot = createYoutubeSessionSnapshot(youtubeSession, pageUrl);
    if (snapshot) {
      cacheYoutubeSessionSnapshot(snapshot);
    }
    return snapshot;
  };

  const resolveSessionSnapshotForDownload = (downloadId, pageUrl, rawUrl) => {
    if (downloadId && downloadSessionSnapshots.has(downloadId)) {
      return downloadSessionSnapshots.get(downloadId);
    }

    const targetVideoId = extractYoutubeVideoId(pageUrl) || extractYoutubeVideoId(rawUrl);

    if (youtubeSession?.rawData) {
      const activeVid = youtubeSession.videoId || extractYoutubeVideoId(youtubeSession.pageUrl);
      const matchesActiveById = Boolean(targetVideoId && activeVid && targetVideoId === activeVid);
      const matchesActiveByUrl = Boolean(pageUrl && youtubeSession.pageUrl && pageUrl === youtubeSession.pageUrl);
      if (matchesActiveById || matchesActiveByUrl) {
        const snap = createYoutubeSessionSnapshot(youtubeSession, pageUrl || youtubeSession.pageUrl);
        if (snap && downloadId) {
          downloadSessionSnapshots.set(downloadId, snap);
        }
        return snap;
      }
    }

    if (targetVideoId && youtubeSessionSnapshots.has(`vid:${targetVideoId}`)) {
      const snap = youtubeSessionSnapshots.get(`vid:${targetVideoId}`);
      if (downloadId) downloadSessionSnapshots.set(downloadId, snap);
      return snap;
    }
    if (pageUrl && youtubeSessionSnapshots.has(`url:${pageUrl}`)) {
      const snap = youtubeSessionSnapshots.get(`url:${pageUrl}`);
      if (downloadId) downloadSessionSnapshots.set(downloadId, snap);
      return snap;
    }

    return null;
  };

  const applyYoutubeAudioTrackSelection = (audioTrack, fallbackProxyHeaders = null) => {
    if (!youtubeSession || !audioTrack || !audioTrack.url) return;
    youtubeSession.selectedAudioTrackId = audioTrack.id;
    youtubeSession.qualities.forEach((q) => {
      if (!q.isManifestBacked) q.audioUrl = audioTrack.url;
    });
    const inferredExt = audioTrack.ext || (String(audioTrack.acodec || '').toLowerCase().includes('opus') ? 'webm' : 'm4a');
    youtubeSession.audioFormat = {
      ...(youtubeSession.audioFormat || {}),
      url: audioTrack.url,
      format_id: audioTrack.formatId || youtubeSession.audioFormat?.format_id || 'audio',
      ext: inferredExt,
      acodec: audioTrack.acodec || (inferredExt === 'webm' ? 'opus' : 'mp4a.40.2'),
      tbr: audioTrack.tbr || youtubeSession.audioFormat?.tbr || 128,
      proxyHeaders: audioTrack.proxyHeaders || fallbackProxyHeaders || null,
      initRange: null,
      indexRange: null,
    };
  };

  const buildYoutubeSwitchPayload = async (quality, currentTime) => {
    const mediaServerOrigin = getMediaServerOrigin();
    const activeFetchId = getActiveFetchId();

    if (youtubeSession.useDash) {
      const isMuxedVideo = Boolean(quality.audioCodec && quality.audioCodec !== 'none');
      let audioFormat = isMuxedVideo ? null : youtubeSession.audioFormat;

      if (!quality.initRange || !quality.indexRange) {
        try {
          console.log('[YOUTUBE-DIRECT] Resolving video ranges on the fly for:', quality.formatId);
          const isWebm = quality.ext === 'webm' || (quality.codec || '').toLowerCase().includes('vp9') || (quality.codec || '').toLowerCase().includes('av01');
          const ranges = await extractFormatRanges(quality.url, isWebm, quality.proxyHeaders);
          if (ranges) {
            quality.initRange = ranges.initRange;
            quality.indexRange = ranges.indexRange;
          }
        } catch (rangeErr) {
          console.warn('[YOUTUBE-DIRECT] Failed to resolve quality ranges on the fly:', rangeErr.message);
        }
      }

      if (audioFormat && (!audioFormat.initRange || !audioFormat.indexRange)) {
        try {
          console.log('[YOUTUBE-DIRECT] Resolving audio ranges on the fly for:', audioFormat.format_id || youtubeSession.selectedAudioTrackId);
          const isAudioWebm = audioFormat.ext === 'webm' || String(audioFormat.acodec || '').toLowerCase().includes('opus');
          const aRanges = await extractFormatRanges(audioFormat.url, isAudioWebm, audioFormat.proxyHeaders || quality.proxyHeaders);
          if (aRanges) {
            audioFormat.initRange = aRanges.initRange;
            audioFormat.indexRange = aRanges.indexRange;
          }
        } catch (audioRangeErr) {
          console.warn('[YOUTUBE-DIRECT] Failed to resolve audio ranges on the fly:', audioRangeErr.message);
        }
      }

      const videoReady = Boolean(quality.initRange && quality.indexRange);
      const audioReady = !audioFormat || Boolean(audioFormat.initRange && audioFormat.indexRange);
      if (videoReady && audioReady) {
        const dashAudioParam = encodeURIComponent(youtubeSession.selectedAudioTrackId || 'default');
        const dashUrl = `${mediaServerOrigin}/youtube-dash.mpd?session=${activeFetchId}&quality=${quality.formatId}&audio=${dashAudioParam}`;
        return maybeProxifyPayload({
          url: dashUrl,
          audioUrl: null,
          currentTime,
          selectedQuality: quality.formatId,
          selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
          transport: 'dash-manifest',
          proxyHeaders: null,
          title: youtubeSession.title,
          isLive: youtubeSession.isLive,
          audioTracks: youtubeSession.audioTracks || [],
          qualities: youtubeSession.qualities.map((entry) => ({
            label: entry.label,
            value: entry.formatId,
            audioUrl: null,
            format: (entry.ext || '').toUpperCase(),
            proxyHeaders: null,
            fileSize: entry.fileSize || entry.filesize || null,
            bitrate: entry.bitrate || null
          }))
        });
      }
      console.warn('[YOUTUBE-DIRECT] DASH ranges not resolvable, falling back to progressive');
    }

    return maybeProxifyPayload({
      url: quality.url,
      audioUrl: quality.audioUrl || (youtubeSession.audioFormat?.url || null),
      currentTime,
      selectedQuality: quality.formatId,
      selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
      transport: quality.transport || 'direct',
      proxyHeaders: quality.proxyHeaders || null,
      title: youtubeSession.title,
      isLive: youtubeSession.isLive,
      audioTracks: youtubeSession.audioTracks || [],
      qualities: youtubeSession.qualities.map((entry) => ({
        label: entry.label,
        value: entry.formatId,
        audioUrl: entry.audioUrl,
        format: (entry.ext || '').toUpperCase(),
        proxyHeaders: entry.proxyHeaders || null,
        fileSize: entry.fileSize || entry.filesize || null,
        bitrate: entry.bitrate || null
      }))
    });
  };

  /* ─── Lazy POT resolver via YouTube InnerTube API ────────────────────
   * When a dubbed audio track has isMissingPot=true its yt-dlp URL was
   * obtained from the iOS client and will return HTTP 403 without a PO
   * token.
   *
   * Root cause of the original Playwright approach failing:
   *   ytInitialPlayerResponse.streamingData.adaptiveFormats in the HTML
   *   contains NO url fields — YouTube serves undecrypted format data in
   *   the page HTML and the JS player calls /youtubei/v1/player to get
   *   real signed URLs at runtime.
   *
   * Fix: call the InnerTube /youtubei/v1/player API directly from Node.js
   * using the WEB client context. This returns all adaptive formats with
   * real signed URLs — no browser, no Playwright, ~400 ms.
   * ─────────────────────────────────────────────────────────────────── */
  async function resolveMissingPotAudioUrl(trackRequest, sessionOverride = null) {
    const reqObj = (trackRequest && typeof trackRequest === 'object')
      ? trackRequest
      : { audioTrackId: String(trackRequest || '') };
    const audioTrackId = String(reqObj.audioTrackId || '');
    const pageUrl = reqObj.pageUrl || sessionOverride?.pageUrl || youtubeSession?.pageUrl;
    if (!pageUrl) throw new Error('[POT] No YouTube pageUrl stored on session');

    const videoId = reqObj.videoId || sessionOverride?.videoId || extractYoutubeVideoId(pageUrl);
    if (!videoId) throw new Error('[POT] Cannot parse video ID from: ' + pageUrl);

    const inflightKey = `${videoId}:${audioTrackId}`;
    // Deduplicate only within the SAME (videoId, audioTrackId) pair.
    if (potResolutionInFlight.has(inflightKey)) {
      return potResolutionInFlight.get(inflightKey);
    }

    const promise = (async () => {
      console.log('[POT] Calling InnerTube API for dubbed URL, videoId:', videoId, 'track:', audioTrackId);

      // Extract requested language and role from track metadata or ID
      // (ID may be `yt-audio-bn`, `yt-audio-pt-br:dubbed`, or `yt-audio-en.3`)
      const matchedTrackMeta = Array.isArray(sessionOverride?.audioTracks)
        ? sessionOverride.audioTracks.find((t) => String(t?.id || '') === audioTrackId)
        : (Array.isArray(youtubeSession?.audioTracks)
            ? youtubeSession.audioTracks.find((t) => String(t?.id || '') === audioTrackId)
            : null);
      const rawSuffix = audioTrackId.replace(/^yt-audio-/, '').toLowerCase();
      const langCode = String(reqObj.language || matchedTrackMeta?.language || rawSuffix.split(':')[0].split('.')[0]).toLowerCase();
      const targetRole = String(reqObj.role || matchedTrackMeta?.role || (rawSuffix.includes(':') ? rawSuffix.split(':')[1] : '')).toLowerCase();
      const targetRawTrackId = (reqObj.rawTrackId || matchedTrackMeta?.rawTrackId)
        ? String(reqObj.rawTrackId || matchedTrackMeta?.rawTrackId).toLowerCase()
        : null;

      const decodeXtagsFields = (xtags) => {
        if (!xtags) return null;
        try {
          const decoded = Buffer.from(String(xtags), 'base64').toString('utf8');
          const langPair = decoded.match(/(?:^|[\x00-\x1f:])lang[:=]?([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?)/i);
          const acontPair = decoded.match(/(?:^|[\x00-\x1f:])acont[:=]?([a-zA-Z0-9_-]+)/i);
          return {
            lang: langPair ? langPair[1].toLowerCase() : null,
            acont: acontPair ? acontPair[1].toLowerCase() : null,
          };
        } catch {
          return null;
        }
      };

      const isDrcFormat = (f) => {
        const fid = String(f?.itag || f?.format_id || '').toLowerCase();
        const note = String(f?.format_note || '').toLowerCase();
        return Boolean(f?.isDrc || f?.is_drc || /-drc\b/i.test(fid) || /\bdrc\b/i.test(note));
      };

      const isDubbedFormat = (f) => {
        const at = f.audioTrack || {};
        const x = decodeXtagsFields(f.xtags);
        if (x?.acont && (x.acont.includes('dub') || x.acont.includes('desc'))) return true;
        return !at.audioIsDefault && Boolean(at.id) && at.id !== 'en.0' && at.id !== 'und.0';
      };

      const matchByLang = (f) => {
        const at = f.audioTrack || {};
        const atId = String(at.id || f.audio_track_id || '').toLowerCase();
        if (targetRawTrackId && atId && atId === targetRawTrackId) return true;
        if (atId && langCode && (atId === langCode || atId.startsWith(langCode + '.'))) return true;
        const fLang = String(f.language || '').toLowerCase();
        if (fLang && langCode && (fLang === langCode || fLang.split('-')[0] === langCode.split('-')[0])) return true;
        const x = decodeXtagsFields(f.xtags);
        if (x?.lang && langCode && (x.lang === langCode || x.lang.split('-')[0] === langCode.split('-')[0])) return true;
        return false;
      };

      const matchRole = (f) => {
        if (!targetRole || targetRole === 'standard') return true;
        const note = String(f?.format_note || f?.audioTrack?.displayName || '').toLowerCase();
        const x = decodeXtagsFields(f.xtags);
        const acont = x?.acont || '';
        if (targetRole === 'descriptive') return note.includes('descriptive') || acont.includes('desc');
        if (targetRole === 'dubbed' || targetRole === 'auto-dubbed') return isDubbedFormat(f);
        if (targetRole === 'original') return Boolean(f.audioTrack?.audioIsDefault || f.is_default || f.is_original_audio || acont.includes('orig'));
        return true;
      };

      const pickPreferredFormat = (formats) => {
        const langMatches = formats.filter(matchByLang);
        if (langMatches.length === 0) return null;

        const roleMatches = langMatches.filter(matchRole);
        const rolePool = roleMatches.length > 0 ? roleMatches : langMatches;

        const nonDrc = rolePool.filter((f) => !isDrcFormat(f));
        const pool = nonDrc.length > 0 ? nonDrc : rolePool;

        const dubbedPool = pool.filter(isDubbedFormat);
        const finalPool = (targetRole === 'dubbed' || targetRole === 'auto-dubbed') && dubbedPool.length > 0
          ? dubbedPool
          : pool;

        const sorted = [...finalPool].sort((a, b) => {
          const aM4a = String(a?.mimeType || a?.ext || '').includes('mp4') || a?.ext === 'm4a' ? 1 : 0;
          const bM4a = String(b?.mimeType || b?.ext || '').includes('mp4') || b?.ext === 'm4a' ? 1 : 0;
          if (aM4a !== bM4a) return bM4a - aM4a;
          const aKbps = Math.round(Number(a?.bitrate || 0) / 1000) || Number(a?.abr || 0);
          const bKbps = Math.round(Number(b?.bitrate || 0) / 1000) || Number(b?.abr || 0);
          return bKbps - aKbps;
        });

        return sorted.find((f) => {
          const kbps = Math.round(Number(f?.bitrate || 0) / 1000) || Number(f?.abr || 0);
          return kbps >= 96 && kbps <= 160;
        }) || sorted[0] || null;
      };

      // ── Step 1: InnerTube /youtubei/v1/player request ───────────────────
      const requestBody = JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240726.00.00',
            hl: 'en',
            gl: 'US',
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
            timeZone: 'America/New_York',
            utcOffsetMinutes: -300,
          }
        },
        playbackContext: {
          contentPlaybackContext: {
            signatureTimestamp: 20082,
            autoCaptionSettings: { language: 'en', translationLanguage: null },
          }
        },
        racyCheckOk: true,
        contentCheckOk: true,
      });

      const apiUrl = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
      const requestHeaders = {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': '1',
        'X-YouTube-Client-Version': '2.20240726.00.00',
        'Origin': 'https://www.youtube.com',
        'Referer': pageUrl,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
      };

      let match = null;
      let innerTubeStale = false;

      try {
        const responseJson = await new Promise((resolve, reject) => {
          const req = https.request(apiUrl, {
            method: 'POST',
            headers: { ...requestHeaders, 'Content-Length': Buffer.byteLength(requestBody) },
          }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
              try { resolve(JSON.parse(data)); }
              catch (e) { reject(new Error('[POT] InnerTube response not JSON: ' + data.slice(0, 200))); }
            });
          });
          req.on('error', reject);
          req.setTimeout(15_000, () => { req.destroy(); reject(new Error('[POT] InnerTube request timed out')); });
          req.write(requestBody);
          req.end();
        });

        const adaptiveFormats = responseJson?.streamingData?.adaptiveFormats;
        if (Array.isArray(adaptiveFormats) && adaptiveFormats.length > 0) {
          const audioOnly = adaptiveFormats.filter(f => f.mimeType && f.mimeType.startsWith('audio/'));
          const audioWithUrls = audioOnly.filter(f => Boolean(f.url));
          if (audioWithUrls.length > 0) {
            match = pickPreferredFormat(audioWithUrls);
          } else if (audioOnly.some(f => f.signatureCipher || f.cipher)) {
            innerTubeStale = true;
            console.warn('[POT] InnerTube returned signatureCipher audio formats — hardcoded clientVersion/sts likely stale, trying yt-dlp fallback');
          } else {
            innerTubeStale = true;
          }
        } else {
          innerTubeStale = true;
        }
      } catch (innerErr) {
        innerTubeStale = true;
        console.warn('[POT] InnerTube request failed, falling back to yt-dlp:', innerErr.message);
      }

      // ── Step 2: Staleness fallback via yt-dlp + ELECTRON_RUN_AS_NODE ────
      if (!match && innerTubeStale) {
        try {
          const ytRes = await ytDlpManager.runYtDlpJson(pageUrl, {
            dumpSingleJson: true,
            ignoreConfig: true,
            noPlaylist: true,
            noCheckCertificates: true,
            jsRuntimes: ytDlpManager.resolveJsRuntimeArg(),
            socketTimeout: 15,
          }, {
            timeoutMs: 20000,
          });
          const ytFormats = Array.isArray(ytRes?.formats) ? ytRes.formats : [];
          const ytAudio = ytFormats.filter(
            (f) => f && f.url && f.vcodec === 'none' && f.acodec && f.acodec !== 'none' && !isMissingPotFormat(f)
          );
          match = pickPreferredFormat(ytAudio);
        } catch (fallbackErr) {
          console.warn('[POT] yt-dlp fallback failed:', fallbackErr.message);
        }
      }

      if (!match || !match.url) {
        throw new Error(`[POT] No verified audio track found for video ${videoId}, lang: ${langCode}`);
      }

      // ── Step 3: Mandatory Range probe before trusting resolved URL ──────
      const probe = await probePlayableRangeUrl(match.url, {
        'User-Agent': DESKTOP_USER_AGENT,
        'Referer': 'https://www.youtube.com/',
      }, 6000);
      if (!probe.ok) {
        throw new Error(`[POT] Resolved URL failed Range probe (status=${probe.status}, ct=${probe.contentType}) for ${videoId}:${audioTrackId}`);
      }

      const resolvedFormatId = String(match.itag || match.format_id || '');
      const resolvedExt = String(match.ext || (String(match.mimeType || '').includes('webm') ? 'webm' : 'm4a'));
      const resolvedCodec = String(match.acodec || match.mimeType || (resolvedExt === 'webm' ? 'opus' : 'mp4a.40.2'));

      console.log('[POT] Verified resolved URL for', inflightKey, '— format:', resolvedFormatId, 'status:', probe.status);
      return {
        url: match.url,
        formatId: resolvedFormatId,
        ext: resolvedExt,
        acodec: resolvedCodec,
      };
    })();

    // Store so rapid double-clicks on the SAME video+track share the same promise.
    potResolutionInFlight.set(inflightKey, promise);
    promise.catch(() => { });
    promise.finally(() => potResolutionInFlight.delete(inflightKey));
    return promise;
  }

  function registerYoutubeIpcHandlers(ipcMain) {
    ipcMain.on('get-youtube-stream', async (event, url) => {
      try {
        console.log('Fetching best stream for:', url);
        const output = await extractYoutubeInfo(url);
        console.log('YT-DLP Response received for:', output.title);

        setActiveYoutubeSession(buildYoutubeSession(output), url); // store snapshot & pageUrl for POT resolution
        const selected = youtubeSession.selected;
        const startupSelected = youtubeSession.startupSelected || selected;
        console.log(
          'YouTube qualities prepared:',
          youtubeSession.qualities.map((entry) => `${entry.label}${entry.hasAudio ? '' : ' (video-only)'}`).join(', ') || 'none'
        );
        console.log('YouTube preferred selected:', selected?.label || 'none');
        console.log('YouTube startup selected:', startupSelected?.label || 'none');

        if (startupSelected?.url) {
          const payload = maybeProxifyPayload({
            url: startupSelected.url,
            audioUrl: startupSelected.audioUrl,
            selectedAudioTrackId: youtubeSession.selectedAudioTrackId || null,
            audioTracks: youtubeSession.audioTracks || [],
            title: youtubeSession.title,
            isLive: youtubeSession.isLive,
            selectedQuality: startupSelected.formatId, // CHANGED from url to formatId
            preferredQuality: selected?.formatId || startupSelected.formatId, // CHANGED from url to formatId
            transport: startupSelected.transport || 'direct',
            proxyHeaders: startupSelected.proxyHeaders || null,
            qualities: youtubeSession.qualities.map((entry) => ({
              label: entry.label,
              value: entry.formatId,
              audioUrl: entry.audioUrl,
              format: (entry.ext || '').toUpperCase(),
              proxyHeaders: entry.proxyHeaders || null,
              fileSize: entry.fileSize || entry.filesize || null,
              bitrate: entry.bitrate || null
            }))
          });

          event.reply('youtube-stream-ready', payload);
          return;
        }

        if (output?.url && isLikelyDirectMediaUrl(output.url)) {
          event.reply('youtube-stream-ready', {
            url: output.url,
            audioUrl: null,
            title: output.title || 'YouTube Video',
            selectedQuality: 'Default',
            qualities: [{ label: 'Default', value: 'Default' }]
          });
          return;
        }

        event.reply('stream-error', {
          message: 'No stream URL found for this YouTube video.'
        });
      } catch (error) {
        console.error('YT-DLP Error:', error);
        event.reply('stream-error', {
          message: 'Unable to load this URL'
        });
      }
    });

    ipcMain.on('set-youtube-quality', async (event, payload) => {
      try {
        const qualityId = String(payload?.qualityId || '');
        const currentTime = Number(payload?.currentTime || 0);
        const quality = youtubeSession.qualityMap[qualityId] || youtubeSession.selected || youtubeSession.qualities?.[0];

        if (!quality?.url) {
          console.warn('Unknown quality id:', qualityId, 'Available keys:', Object.keys(youtubeSession?.qualityMap || {}));
          return;
        }

        // Re-affirm requested audio track across quality changes when provided
        const requestedTrackId = payload?.audioTrackId ? String(payload.audioTrackId) : '';
        if (requestedTrackId && requestedTrackId !== youtubeSession.selectedAudioTrackId && Array.isArray(youtubeSession.audioTracks)) {
          const matchedTrack = youtubeSession.audioTracks.find((t) => t.id === requestedTrackId);
          if (matchedTrack && matchedTrack.url && !matchedTrack.isMissingPot) {
            applyYoutubeAudioTrackSelection(matchedTrack, quality.proxyHeaders);
          }
        }

        youtubeSession.selected = quality;
        const responsePayload = await buildYoutubeSwitchPayload(quality, currentTime);
        event.reply('youtube-quality-switched', responsePayload);
      } catch (error) {
        console.error('Quality switch failed:', error);
      }
    });

    ipcMain.on('set-youtube-audio-track', async (event, payload) => {
      const audioTrackId = String(payload?.audioTrackId || '');
      const qualityId = String(payload?.qualityId || '');
      const currentTime = Number(payload?.currentTime || 0);

      try {
        const sessionSnapshotAtCall = youtubeSession;
        const expectedSessionId = sessionSnapshotAtCall?.sessionId || null;
        const expectedPageUrl = sessionSnapshotAtCall?.pageUrl || null;
        const expectedVideoId = sessionSnapshotAtCall?.videoId || extractYoutubeVideoId(expectedPageUrl);

        let quality = sessionSnapshotAtCall?.qualityMap?.[qualityId] || sessionSnapshotAtCall?.selected || sessionSnapshotAtCall?.qualities?.[0];
        if (!quality) {
          console.warn('[YT-AUDIO] Unknown quality id:', qualityId);
          return;
        }

        const audioTrack = (sessionSnapshotAtCall?.audioTracks || []).find((t) => t.id === audioTrackId);
        if (!audioTrack) {
          console.warn('[YT-AUDIO] Unknown audio track id:', audioTrackId);
          return;
        }

        if (!quality?.url) {
          console.warn('[YT-AUDIO] Quality has no URL:', qualityId);
          return;
        }

        // ── MISSING POT: resolve live signed URL via InnerTube + Range probe ──
        if (audioTrack.isMissingPot) {
          console.log('[YT-AUDIO] MISSING POT track — resolving for:', audioTrack.label);

          event.reply('youtube-audio-resolving', { audioTrackId, trackLabel: audioTrack.label });

          try {
            const resolved = await resolveMissingPotAudioUrl({
              audioTrackId,
              pageUrl: expectedPageUrl,
              videoId: expectedVideoId,
              language: audioTrack.language,
              role: audioTrack.role,
              rawTrackId: audioTrack.rawTrackId,
            });
            const resolvedUrl = typeof resolved === 'string' ? resolved : resolved.url;

            // Patch the resolved URL into the owning session's audioTrack & rawData.formats
            audioTrack.url = resolvedUrl;
            audioTrack.isMissingPot = false;
            if (typeof resolved === 'object') {
              if (resolved.formatId) audioTrack.formatId = resolved.formatId;
              if (resolved.ext) audioTrack.ext = resolved.ext;
              if (resolved.acodec) audioTrack.acodec = resolved.acodec;
            }
            if (Array.isArray(audioTrack.qualities)) {
              audioTrack.qualities.forEach(q => { q.value = resolvedUrl; });
            }

            if (Array.isArray(sessionSnapshotAtCall?.rawData?.formats)) {
              const trackLang = String(audioTrack.language || '').toLowerCase();
              for (const fmt of sessionSnapshotAtCall.rawData.formats) {
                if (!fmt || fmt.vcodec !== 'none' || !fmt.acodec || fmt.acodec === 'none') continue;
                const fmtLang = String(fmt.language || '').toLowerCase();
                const fmtTrackId = String(fmt.audio_track_id || '').toLowerCase();
                const idMatch = resolved?.formatId && String(fmt.format_id) === String(resolved.formatId);
                const trackMatch = audioTrack.rawTrackId && fmtTrackId === String(audioTrack.rawTrackId).toLowerCase();
                const langMatch = trackLang && fmtLang === trackLang && isMissingPotFormat(fmt);
                if (idMatch || trackMatch || langMatch) {
                  fmt.url = resolvedUrl;
                  if (typeof fmt.format_note === 'string') {
                    fmt.format_note = fmt.format_note.replace(/,?\s*missing pot/gi, '');
                  }
                }
              }
            }

            console.log('[YT-AUDIO] POT resolved & validated for:', audioTrack.label);
          } catch (err) {
            console.error('[YT-AUDIO] POT resolution failed:', err.message);
            if (youtubeSession?.sessionId === expectedSessionId) {
              event.reply('youtube-audio-unavailable', {
                reason: 'pot_resolution_failed',
                trackLabel: audioTrack.label,
                currentTime,
              });
            }
            return;
          }
        }

        // Guard against mid-flight video switch: abort silently if active video changed
        if (youtubeSession?.sessionId !== expectedSessionId) {
          console.warn('[YT-AUDIO] Video changed while resolving track — discarding stale audio switch:', audioTrackId);
          return;
        }

        // Update active audio across qualities and DASH audioFormat (for subsequent quality switches)
        applyYoutubeAudioTrackSelection(audioTrack, quality.proxyHeaders);
        const updatedSnapshot = createYoutubeSessionSnapshot(youtubeSession, youtubeSession.pageUrl);
        if (updatedSnapshot) cacheYoutubeSessionSnapshot(updatedSnapshot);

        const responsePayload = await buildYoutubeSwitchPayload(quality, currentTime);
        event.reply('youtube-quality-switched', responsePayload);
      } catch (error) {
        console.error('[YT-AUDIO] Audio track switch failed:', error);
        event.reply('youtube-audio-unavailable', {
          reason: 'unexpected_error',
          trackLabel: audioTrackId,
          currentTime,
        });
      }
    });
  }

  return {
    getYoutubeSession: () => youtubeSession,
    downloadSessionSnapshots,
    createYoutubeSessionSnapshot,
    cacheYoutubeSessionSnapshot,
    setActiveYoutubeSession,
    resolveSessionSnapshotForDownload,
    applyYoutubeAudioTrackSelection,
    buildYoutubeSwitchPayload,
    resolveMissingPotAudioUrl,
    registerYoutubeIpcHandlers,
  };
}

module.exports = {
  createYoutubeSessionManager,
};
