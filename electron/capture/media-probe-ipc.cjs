const path = require('path');
const { fileURLToPath } = require('url');
const { checkMseCompatibility, probeStreamParallel } = require('../stream-probe.cjs');

function createMediaProbeIpc({
  session,
  net,
  pathAccessGuard,
  DESKTOP_USER_AGENT,
  getFfprobePath,
  getMediaServerOrigin,
  proxyRequestHeaderStore,
  streamRouteCache,
}) {
  /**
   * Smart Universal Media Probe using ffprobe.
   * Verifies if a URL is a direct media stream even without file extensions.
   */
  // Parallel probe racing direct vs proxied with 6-second timeout
  async function probeMediaUrl(url, headers = {}, options = {}) {
    const ffprobePath = getFfprobePath();
    const mediaServerOrigin = getMediaServerOrigin();
    let proxyUrl = null;
    if (!options?.skipProxyFallback && mediaServerOrigin && url.startsWith('http') && !url.includes('127.0.0.1')) {
      proxyUrl = `${mediaServerOrigin}/proxy?url=${encodeURIComponent(url)}`;
    }
    return probeStreamParallel(url, {
      ffprobePath,
      headers,
      proxyUrl,
      timeout: 6000,
      raceTimeout: 6000,
    });
  }

  function registerMediaProbeIpcHandlers(ipcMain) {
    // ── On-demand media probe for the Info modal ──
    ipcMain.handle('probe-current-media', async (_event, url) => {
      if (!url || typeof url !== 'string') return null;

      // ── Route Cache: check before probing ──
      const cachedResult = streamRouteCache.get(url);
      if (cachedResult) {
        console.log('[probe-current-media] Cache HIT for:', url.substring(0, 80));
        return cachedResult;
      }

      try {
        // Unwrap proxy URL to get the real upstream URL
        let realUrl = url;
        let proxyUpstreamUrl = null;
        let isLocal = false;
        let probeHeaders = { 'User-Agent': DESKTOP_USER_AGENT };
        try {
          // Strip URL-encoded surrounding quotes (%22 = ") that can appear when a Windows
          // path was wrapped in quotes before being percent-encoded (e.g. file:///%22C:/...%22)
          const sanitizedUrl = url.replace(/^(file:\/\/\/?|[a-z][a-z0-9+\-.]*:\/\/?)%22(.*?)%22$/i, '$1$2');
          const parsed = new URL(sanitizedUrl !== url ? sanitizedUrl : url);
          if (sanitizedUrl !== url) realUrl = sanitizedUrl;
          if (parsed.pathname.startsWith('/proxy') && parsed.searchParams.has('url')) {
            proxyUpstreamUrl = parsed.searchParams.get('url');
            if (parsed.searchParams.has('rid')) {
              const rid = parsed.searchParams.get('rid');
              const storedItem = proxyRequestHeaderStore.get(rid);
              if (storedItem && storedItem.headers) {
                Object.assign(probeHeaders, storedItem.headers);
                delete probeHeaders['x-aether-iptv'];
                delete probeHeaders['x-aether-force-electron-fetch'];
                console.log('[probe-current-media] Successfully attached proxy headers via rid:', rid);
              } else {
                console.warn('[probe-current-media] No proxy headers found in store for rid:', rid);
              }
            }
            console.log('[probe-current-media] Unwrapped proxy URL:', proxyUpstreamUrl?.substring(0, 80) + '...');
          } else if (parsed.pathname === '/local-media' && parsed.searchParams.has('path')) {
            const candidateLocalPath = parsed.searchParams.get('path');
            if (!candidateLocalPath || !pathAccessGuard.isFileAuthorized(candidateLocalPath)) {
              return null;
            }
            realUrl = path.resolve(candidateLocalPath);
            isLocal = true;
          } else if (parsed.protocol === 'file:') {
            realUrl = fileURLToPath(url);
            if (!pathAccessGuard.isFileAuthorized(realUrl)) {
              return null;
            }
            isLocal = true;
          } else if (parsed.protocol === 'aether-media:') {
            realUrl = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
            if (!pathAccessGuard.isFileAuthorized(realUrl)) {
              return null;
            }
            isLocal = true;
          }
        } catch (err) {
          console.error('[probe-current-media] URL parsing error:', err);
        }

        // Determine the URL to probe with ffprobe
        const ffprobeUrl = proxyUpstreamUrl || realUrl;
        if (!ffprobeUrl) {
          console.error('[probe-current-media] realUrl is empty!');
          return null;
        }

        const isDashOrDrmManifest =
          !isLocal &&
          (/\.mpd(?:[?&#]|$)/i.test(ffprobeUrl) || /[?&]drm=/i.test(url));

        if (isDashOrDrmManifest) {
          console.log('[probe-current-media] Skipping ffprobe for DASH/DRM manifest — extracting lightweight XML metadata:', ffprobeUrl.substring(0, 100));
          let dashVideoCodec = null;
          let dashAudioCodec = null;
          let dashWidth = null;
          let dashHeight = null;
          let dashBitrate = null;
          let dashFps = null;
          try {
            const manifestFetchUrl = proxyUpstreamUrl ? url : ffprobeUrl;
            const fetcher = session?.defaultSession?.fetch
              ? session.defaultSession.fetch.bind(session.defaultSession)
              : net?.fetch ? net.fetch.bind(net) : null;
            if (fetcher) {
              const probeFetchHeaders = { ...probeHeaders };
              if (/^http:\/\/127\.0\.0\.1/i.test(manifestFetchUrl)) {
                delete probeFetchHeaders['referer'];
                delete probeFetchHeaders['Referer'];
              }
              const resp = await fetcher(manifestFetchUrl, {
                method: 'GET',
                headers: probeFetchHeaders,
                signal: AbortSignal.timeout(5000),
              });
              const xmlText = await resp.text();
              if (xmlText && xmlText.includes('<MPD')) {
                const codecMatches = [...xmlText.matchAll(/\bcodecs="([^"]+)"/gi)].map(m => m[1]);
                for (const rawCodec of codecMatches) {
                  for (const part of rawCodec.split(',').map(c => c.trim())) {
                    const lower = part.toLowerCase();
                    if (!dashVideoCodec && (lower.startsWith('avc1') || lower.startsWith('avc3'))) dashVideoCodec = 'h264';
                    else if (!dashVideoCodec && (lower.startsWith('hvc1') || lower.startsWith('hev1'))) dashVideoCodec = 'hevc';
                    else if (!dashVideoCodec && (lower.startsWith('vp09') || lower.startsWith('vp9'))) dashVideoCodec = 'vp9';
                    else if (!dashVideoCodec && lower.startsWith('av01')) dashVideoCodec = 'av1';
                    else if (!dashAudioCodec && lower.startsWith('mp4a')) dashAudioCodec = 'aac';
                    else if (!dashAudioCodec && (lower.startsWith('ec-3') || lower === 'eac3')) dashAudioCodec = 'eac3';
                    else if (!dashAudioCodec && (lower.startsWith('ac-3') || lower === 'ac3')) dashAudioCodec = 'ac3';
                    else if (!dashAudioCodec && lower.startsWith('opus')) dashAudioCodec = 'opus';
                  }
                }
                const bwMatches = [...xmlText.matchAll(/\bbandwidth="(\d+)"/gi)].map(m => parseInt(m[1], 10)).filter(n => n > 0);
                if (bwMatches.length > 0) dashBitrate = Math.max(...bwMatches);
                const heightMatches = [...xmlText.matchAll(/\bheight="(\d+)"/gi)].map(m => parseInt(m[1], 10)).filter(n => n > 0);
                if (heightMatches.length > 0) dashHeight = Math.max(...heightMatches);
                const widthMatches = [...xmlText.matchAll(/\bwidth="(\d+)"/gi)].map(m => parseInt(m[1], 10)).filter(n => n > 0);
                if (widthMatches.length > 0) dashWidth = Math.max(...widthMatches);
                const fpsMatch = xmlText.match(/\bframeRate="(\d+(?:\/\d+)?)"/i);
                if (fpsMatch) {
                  const parts = fpsMatch[1].split('/');
                  if (parts.length === 2 && parseInt(parts[1], 10) > 0) {
                    dashFps = Math.round((parseInt(parts[0], 10) / parseInt(parts[1], 10)) * 100) / 100;
                  } else {
                    dashFps = parseFloat(parts[0]) || null;
                  }
                }
              }
            }
          } catch (dashMetaErr) {
            console.warn('[probe-current-media] DASH XML metadata fetch skipped:', dashMetaErr?.message || dashMetaErr);
          }
          return {
            format: 'dash',
            videoCodec: dashVideoCodec,
            audioCodec: dashAudioCodec,
            fileSize: null,
            fps: dashFps,
            bitrate: dashBitrate,
            width: dashWidth,
            height: dashHeight,
            resolution: dashHeight ? `${dashHeight}p` : null,
            mseCompatibility: checkMseCompatibility({ format: 'dash', videoCodec: dashVideoCodec, audioCodec: dashAudioCodec }),
          };
        }

        const isProxiedHlsManifest =
          !isLocal &&
          Boolean(proxyUpstreamUrl && url !== proxyUpstreamUrl) &&
          /\.m3u8(?:[?&#]|$)/i.test(proxyUpstreamUrl);

        console.log('[probe-current-media] Probing:', ffprobeUrl.substring(0, 100), isLocal ? '(local)' : isProxiedHlsManifest ? '(proxied-hls)' : '(remote)');

        let result = null;
        try {
          if (isProxiedHlsManifest) {
            result = await probeMediaUrl(url, {}, { skipProxyFallback: true });
          } else {
            result = await probeMediaUrl(ffprobeUrl, isLocal ? {} : probeHeaders);
          }
          console.log('[probe-current-media] ffprobe result streams count:', result?.streams?.length || 0);
        } catch (err) {
          console.error('[probe-current-media] probeMediaUrl threw error:', err);
        }

        if (!result || (result.streams?.length === 0)) {
          // ── FIX: Retry via LOCAL PROXY URL when bare upstream URL returns 403 ──
          // ffprobe with the raw upstream URL lacks cookies/referer that CDNs require.
          // The local proxy URL (http://127.0.0.1:{port}/proxy?url=...&rid=...) routes
          // through our proxy server which syncs Electron session cookies and stored
          // headers automatically, bypassing any 403/auth issues.
          if (!isProxiedHlsManifest && proxyUpstreamUrl && url !== proxyUpstreamUrl) {
            console.log('[probe-current-media] ffprobe got 0 streams — retrying via local proxy URL...');
            try {
              result = await probeMediaUrl(url, {}, { skipProxyFallback: true });
              console.log('[probe-current-media] Proxy retry streams count:', result?.streams?.length || 0);
            } catch (retryErr) {
              console.warn('[probe-current-media] Proxy retry failed:', retryErr?.message || retryErr);
            }
          }
        }

        if (!result) {
          console.error('[probe-current-media] probeMediaUrl returned null/empty result.');
        }

        let allStreams = [];
        if (result?.streams && Array.isArray(result.streams)) {
          allStreams = allStreams.concat(result.streams);
        }
        if (result?.programs && Array.isArray(result.programs)) {
          for (const prog of result.programs) {
            if (prog.streams && Array.isArray(prog.streams)) {
              allStreams = allStreams.concat(prog.streams);
            }
          }
        }

        const videoStream = allStreams.find(s => s.codec_type === 'video');
        const audioStream = allStreams.find(s => s.codec_type === 'audio');
        let fileSize = result?.format?.size ? parseInt(result.format.size, 10) : null;

        // Parse FPS from r_frame_rate (format: "30/1" or "24000/1001")
        let fps = null;
        if (videoStream?.r_frame_rate) {
          const parts = videoStream.r_frame_rate.split('/');
          if (parts.length === 2 && parseInt(parts[1], 10) > 0) {
            fps = Math.round((parseInt(parts[0], 10) / parseInt(parts[1], 10)) * 100) / 100;
          } else if (parts.length === 1) {
            fps = parseFloat(parts[0]) || null;
          }
        }

        let bitrate = null;
        // Prefer sum of video+audio stream bitrates for accuracy
        const videoBitrate = videoStream?.bit_rate ? parseInt(videoStream.bit_rate, 10) : 0;
        const audioBitrate = audioStream?.bit_rate ? parseInt(audioStream.bit_rate, 10) : 0;
        if (videoBitrate > 0 && audioBitrate > 0) {
          bitrate = videoBitrate + audioBitrate;
        } else if (videoBitrate > 0) {
          bitrate = videoBitrate;
        } else if (result?.format?.bit_rate) {
          bitrate = parseInt(result.format.bit_rate, 10);
        } else if (audioBitrate > 0) {
          bitrate = audioBitrate;
        }

        let videoCodec = videoStream?.codec_name || null;
        let audioCodec = audioStream?.codec_name || null;
        let width = videoStream?.width || null;
        let height = videoStream?.height || null;
        let resolution = height ? `${height}p` : null;

        // ── HLS Manifest Fallback ──
        // If ffprobe failed or couldn't find bitrate (common for HLS), parse the manifest
        const isHlsUrl = /\.m3u8(?:$|\?|#)/i.test(proxyUpstreamUrl || ffprobeUrl);
        if ((!result || !bitrate) && isHlsUrl) {
          console.log('[probe-current-media] Missing bitrate or result for HLS. Parsing manifest...');
          try {
            const manifestUrl = proxyUpstreamUrl ? url : ffprobeUrl;
            const fetcher = session?.defaultSession?.fetch
              ? session.defaultSession.fetch.bind(session.defaultSession)
              : net?.fetch ? net.fetch.bind(net) : null;
            if (fetcher) {
              // Strip HTTPS referer when fetching through http:// localhost proxy
              // to avoid Chromium's network delegate rejecting HTTPS->HTTP referrers.
              // The proxy already carries the correct upstream headers via the rid parameter.
              const probeFetchHeaders = { ...probeHeaders };
              if (/^http:\/\/127\.0\.0\.1/i.test(manifestUrl)) {
                delete probeFetchHeaders['referer'];
                delete probeFetchHeaders['Referer'];
              }
              const resp = await fetcher(manifestUrl, {
                method: 'GET',
                headers: probeFetchHeaders,
                signal: AbortSignal.timeout(8000)
              });
              const manifestText = await resp.text();
              if (manifestText && manifestText.includes('#EXT')) {
                // Collect ALL bandwidth entries and pick the highest quality variant
                const bandwidthMatches = [...manifestText.matchAll(/BANDWIDTH=(\d+)/gi)];
                const allBandwidths = bandwidthMatches.map(m => parseInt(m[1], 10)).filter(b => b > 0);
                if (allBandwidths.length > 0) {
                  bitrate = Math.max(...allBandwidths);
                }

                // Find the highest-bandwidth variant line to extract resolution and codecs from it
                const variantLines = manifestText.split('\n');
                let bestVariantLine = null;
                let bestBw = 0;
                for (const line of variantLines) {
                  const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
                  if (bwMatch) {
                    const bw = parseInt(bwMatch[1], 10);
                    if (bw >= bestBw) {
                      bestBw = bw;
                      bestVariantLine = line;
                    }
                  }
                }

                if (bestVariantLine) {
                  const resMatch = bestVariantLine.match(/RESOLUTION=(\d+)x(\d+)/i);
                  if (resMatch && !width && !height) {
                    width = parseInt(resMatch[1], 10);
                    height = parseInt(resMatch[2], 10);
                    resolution = `${height}p`;
                  }
                  const codecsMatchBest = bestVariantLine.match(/CODECS="([^"]+)"/i);
                  if (codecsMatchBest && !videoCodec && !audioCodec) {
                    const codecsStr = codecsMatchBest[1];
                    const codecParts = codecsStr.split(',').map(c => c.trim());
                    for (const codec of codecParts) {
                      const lower = codec.toLowerCase();
                      if (lower.startsWith('avc1') || lower.startsWith('avc3')) videoCodec = 'h264';
                      else if (lower.startsWith('hvc1') || lower.startsWith('hev1')) videoCodec = 'hevc';
                      else if (lower.startsWith('vp09') || lower.startsWith('vp9')) videoCodec = 'vp9';
                      else if (lower.startsWith('av01')) videoCodec = 'av1';
                      else if (lower.startsWith('mp4a')) audioCodec = 'aac';
                      else if (lower.startsWith('ac-3') || lower === 'ac3') audioCodec = 'ac3';
                      else if (lower.startsWith('ec-3') || lower === 'eac3') audioCodec = 'eac3';
                      else if (lower.startsWith('opus')) audioCodec = 'opus';
                      else if (lower.startsWith('flac')) audioCodec = 'flac';
                    }
                  }
                }
                // Fall back to first-match codecs if the best variant line didn't have CODECS
                if (!videoCodec && !audioCodec) {
                  const codecsMatch = manifestText.match(/CODECS="([^"]+)"/i);
                  if (codecsMatch) {
                    const codecsStr = codecsMatch[1];
                    const codecParts = codecsStr.split(',').map(c => c.trim());

                    for (const codec of codecParts) {
                      const lower = codec.toLowerCase();
                      if (lower.startsWith('avc1') || lower.startsWith('avc3')) videoCodec = 'h264';
                      else if (lower.startsWith('hvc1') || lower.startsWith('hev1')) videoCodec = 'hevc';
                      else if (lower.startsWith('vp09') || lower.startsWith('vp9')) videoCodec = 'vp9';
                      else if (lower.startsWith('av01')) videoCodec = 'av1';
                      else if (lower.startsWith('mp4a')) audioCodec = 'aac';
                      else if (lower.startsWith('ac-3') || lower === 'ac3') audioCodec = 'ac3';
                      else if (lower.startsWith('ec-3') || lower === 'eac3') audioCodec = 'eac3';
                      else if (lower.startsWith('opus')) audioCodec = 'opus';
                      else if (lower.startsWith('flac')) audioCodec = 'flac';
                      else if (!videoCodec && !audioCodec) {
                        if (/^(video|v)/.test(lower)) videoCodec = codec;
                        else audioCodec = codec;
                      }
                    }
                  }
                }
                console.log('[probe-current-media] HLS manifest parsed - updated codecs and bitrate:', { videoCodec, audioCodec, bitrate });

                // ── Segment Probe Fallback ──
                // If codecs are still missing (no CODECS tag in manifest), probe a .ts segment ONLY for local files.
                // For remote network streams, MSE/Shaka in the renderer extracts codecs without competing for network bandwidth.
                if ((!videoCodec || !audioCodec) && isLocal) {
                  console.log('[probe-current-media] Codecs still missing after manifest parse. Attempting segment probe...');
                  try {
                    let segmentManifestText = manifestText;
                    const realUpstreamUrl = proxyUpstreamUrl || ffprobeUrl;
                    let currentManifestUrl = realUpstreamUrl;

                    // If this is a master playlist (has #EXT-X-STREAM-INF), fetch the first sub-playlist
                    if (manifestText.includes('#EXT-X-STREAM-INF')) {
                      const subPlaylistLines = manifestText.split('\n').filter(l => l.trim() && !l.startsWith('#'));
                      if (subPlaylistLines.length > 0) {
                        let subPlaylistUrl = subPlaylistLines[0].trim();
                        if (!subPlaylistUrl.startsWith('http')) {
                          const baseUrl = realUpstreamUrl.substring(0, realUpstreamUrl.lastIndexOf('/') + 1);
                          subPlaylistUrl = baseUrl + subPlaylistUrl;
                        }
                        console.log('[probe-current-media] Fetching sub-playlist for segment probe:', subPlaylistUrl.substring(0, 100));
                        currentManifestUrl = subPlaylistUrl;
                        const subProxyUrl = proxyUpstreamUrl
                          ? `${new URL(url).origin}/proxy?url=${encodeURIComponent(subPlaylistUrl)}`
                          : subPlaylistUrl;
                        const subProbeFetchHeaders = { ...probeHeaders };
                        if (/^http:\/\/127\.0\.0\.1/i.test(subProxyUrl)) {
                          delete subProbeFetchHeaders['referer'];
                          delete subProbeFetchHeaders['Referer'];
                        }
                        const subResp = await fetcher(subProxyUrl, {
                          method: 'GET',
                          headers: subProbeFetchHeaders,
                          signal: AbortSignal.timeout(8000)
                        });
                        segmentManifestText = await subResp.text();
                      }
                    }

                    // Find a .ts segment URL from the (sub-)playlist
                    let segmentUrl = null;
                    
                    // Priority 1: fMP4 initialization segment (init.mp4)
                    const mapMatch = segmentManifestText.match(/#EXT-X-MAP:URI="([^"]+)"/i);
                    if (mapMatch) {
                      segmentUrl = mapMatch[1];
                    } else {
                      // Priority 2: Fallback to middle segment (any non-comment URI in the playlist)
                      const segmentLines = segmentManifestText.split('\n').filter(l => {
                        const trimmed = l.trim();
                        return trimmed && !trimmed.startsWith('#');
                      });
    
                      if (segmentLines.length > 0) {
                        const pickIdx = Math.min(Math.floor(segmentLines.length / 2), segmentLines.length - 1);
                        segmentUrl = segmentLines[pickIdx].trim();
                      }
                    }

                    if (segmentUrl) {
                      if (!segmentUrl.startsWith('http')) {
                        // Resolve relative to the sub-playlist or manifest URL
                        const resolveBase = currentManifestUrl.substring(0, currentManifestUrl.lastIndexOf('/') + 1);
                        segmentUrl = resolveBase + segmentUrl;
                      }
                      // Probe segment through proxy for auth headers
                      const segProxyUrl = proxyUpstreamUrl
                        ? `${new URL(url).origin}/proxy?url=${encodeURIComponent(segmentUrl)}`
                        : segmentUrl;
                      console.log('[probe-current-media] Probing segment:', segmentUrl.substring(0, 100));
                      const segResult = await probeMediaUrl(segProxyUrl, {});
                      if (segResult?.streams?.length > 0) {
                        const segVideo = segResult.streams.find(s => s.codec_type === 'video');
                        const segAudio = segResult.streams.find(s => s.codec_type === 'audio');
                        if (segVideo?.codec_name && !videoCodec) {
                          videoCodec = segVideo.codec_name;
                          console.log('[probe-current-media] Segment probe found video codec:', videoCodec);
                        }
                        if (segAudio?.codec_name && !audioCodec) {
                          audioCodec = segAudio.codec_name;
                          console.log('[probe-current-media] Segment probe found audio codec:', audioCodec);
                        }
                        if (!fps && segVideo?.r_frame_rate) {
                          const fParts = segVideo.r_frame_rate.split('/');
                          if (fParts.length === 2 && parseInt(fParts[1], 10) > 0) {
                            fps = Math.round((parseInt(fParts[0], 10) / parseInt(fParts[1], 10)) * 100) / 100;
                          }
                        }
                        if (!width && !height && segVideo?.width && segVideo?.height) {
                          width = segVideo.width;
                          height = segVideo.height;
                          resolution = `${height}p`;
                          console.log('[probe-current-media] Segment probe found resolution:', resolution);
                        }
                      }
                    }
                  } catch (segErr) {
                    console.warn('[probe-current-media] Segment probe fallback error:', segErr?.message || segErr);
                  }
                }
              }
            }
          } catch (hlsErr) {
            console.error('[probe-current-media] HLS manifest fallback error:', hlsErr?.message || hlsErr);
          }
        }

        // For local files, use fs.stat; for remote, try HEAD request
        if (!fileSize) {
          if (isLocal) {
            try {
              const fs = require('fs');
              const stat = fs.statSync(realUrl);
              fileSize = stat.size || null;
            } catch { }
          } else if (!isHlsUrl) {
            // Only attempt HEAD for non-HLS URLs — HLS HEAD returns manifest text size, not media size
            try {
              const fetcher = session?.defaultSession?.fetch
                ? session.defaultSession.fetch.bind(session.defaultSession)
                : net?.fetch ? net.fetch.bind(net) : null;
              if (fetcher) {
                const headUrl = proxyUpstreamUrl || realUrl;
                const resp = await fetcher(headUrl, { method: 'HEAD', headers: probeHeaders, signal: AbortSignal.timeout(6000) });
                const cl = resp.headers.get('content-length');
                if (cl && parseInt(cl, 10) > 0) fileSize = parseInt(cl, 10);
              }
            } catch { }
          }
        }

        // ── Computed bitrate from fileSize / duration ──
        // For direct downloads, this is the most accurate overall bitrate.
        // Use it when ffprobe's reported bitrate is missing or suspiciously low.
        const duration = result?.format?.duration ? parseFloat(result.format.duration) : null;
        if (fileSize && duration && duration > 0) {
          const computedBitrate = Math.round((fileSize * 8) / duration); // bits per second
          if (!bitrate || computedBitrate > bitrate * 1.2) {
            // If computed is >20% higher than ffprobe's value, trust the computed one
            console.log(`[probe-current-media] Using computed bitrate: ${(computedBitrate / 1000000).toFixed(2)} Mbps (ffprobe: ${bitrate ? (bitrate / 1000000).toFixed(2) : 'N/A'} Mbps)`);
            bitrate = computedBitrate;
          }
        }

        // ── MSE Compatibility Check ──
        const probeInfo = { format: result?.format?.format_name || (isHlsUrl ? 'hls' : null), videoCodec, audioCodec };
        const mseVerdict = checkMseCompatibility(probeInfo);

        const probeOutput = {
          format: probeInfo.format,
          videoCodec: videoCodec,
          audioCodec: audioCodec,
          fileSize: fileSize || null,
          fps: fps,
          bitrate: bitrate,
          width: width,
          height: height,
          resolution: resolution,
          mseCompatibility: mseVerdict,
        };

        // ── Route Cache: store result ──
        if (probeOutput.videoCodec || probeOutput.audioCodec) {
          streamRouteCache.set(url, probeOutput);
        }

        return probeOutput;
      } catch (err) {
        console.error('[probe-current-media] Error:', err);
        return null;
      }
    });

    // ── Invalidate Stream Route Cache (e.g. on mid-stream MSE failure 4032 / DAI codec switch) ──
    ipcMain.handle('invalidate-stream-route', (_event, url) => {
      if (url && typeof url === 'string') {
        streamRouteCache.remove(url);
        console.log('[stream-route-cache] Invalidated cache entry for:', url.substring(0, 100));
      }
      return true;
    });
  }

  return {
    probeMediaUrl,
    registerMediaProbeIpcHandlers,
  };
}

module.exports = {
  createMediaProbeIpc,
};
