const fs = require('fs');
const path = require('path');
const os = require('os');
const { createLocalVideoHelpers } = require('../local-media-demuxer.cjs');

function createLocalPlaybackIpc({
  app,
  dialog,
  pathAccessGuard,
  demuxerIntegration,
  toLocalMediaUrl,
  parseSingleEntryMediaPlaylist,
  isLocalMediaPath,
  getFfmpegPath,
  getTargetWindow,
  getMediaServerOrigin,
}) {
  const demuxTempDir = path.join(os.tmpdir(), 'aether-player-demux');

  const cleanupDemuxTempFiles = () => {
    try {
      if (fs.existsSync(demuxTempDir)) {
        fs.rmSync(demuxTempDir, { recursive: true, force: true });
      }
    } catch (error) {
      console.warn('Failed to clean demux temp files:', error?.message || error);
    }
  };

  function parseSubtitleTimecode(value) {
    const parts = String(value || '').replace(/\r\n/g, '\n').trim().split(':');
    if (parts.length === 3) {
      return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
    }
    if (parts.length === 2) {
      return Number(parts[0]) * 60 + Number(parts[1]);
    }
    return Number(parts[0] || 0);
  }

  function parseSubtitleTextToCues(text) {
    const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return [];

    const blocks = normalized.split(/\n\s*\n/);
    const cues = [];

    for (const block of blocks) {
      const lines = block.split('\n');
      if (lines.length > 0 && /^\d+$/.test(lines[0].trim())) {
        lines.shift();
      }

      const timingLine = lines.find((line) => line.includes('-->'));
      if (!timingLine) continue;

      const [startRaw, endRaw] = timingLine.split('-->');
      if (!startRaw || !endRaw) continue;

      const timingIndex = lines.indexOf(timingLine);
      const cueText = lines.slice(timingIndex + 1).join('\n').trim();
      if (!cueText) continue;

      cues.push({
        start: parseSubtitleTimecode(startRaw),
        end: parseSubtitleTimecode(endRaw),
        text: cueText
      });
    }

    return cues;
  }

  function mapDemuxTracksForRenderer(tracks) {
    const audioTracks = Array.isArray(tracks?.audio)
      ? tracks.audio.map((track) => ({
        ...track,
        index: Number(track.index),
        id: String(track.index),
        title: track.title || null,
        language: track.language || null,
        codec: track.codec || null,
        disposition: track.disposition || {},
        label: track.title || track.language || `Audio Track ${track.trackNumber || track.index}`
      }))
      : [];

    const subtitleTracks = Array.isArray(tracks?.subtitles)
      ? tracks.subtitles.map((track) => ({
        ...track,
        index: Number(track.index),
        id: String(track.index),
        title: track.title || null,
        language: track.language || null,
        codec: track.codec || null,
        disposition: track.disposition || {},
        label: track.title || track.language || `Subtitle ${track.trackNumber || track.index}`
      }))
      : [];

    return { audioTracks, subtitleTracks };
  }

  function registerLocalPlaybackIpcHandlers(ipcMain) {
    // Component 5: Handle unsupported format transcoding requests from the renderer.
    // When the <video> element reports error code 4 (MEDIA_ERR_SRC_NOT_SUPPORTED),
    // the renderer sends this event. We analyze, remux/transcode, and reply with a
    // playable URL.
    ipcMain.on('request-media-transcode', async (event, filePath) => {
      try {
        const resolvedPath = path.resolve(String(filePath || ''));
        if (!pathAccessGuard.isFileAuthorized(resolvedPath)) {
          event.reply('transcode-error', { message: 'Access denied for requested media path' });
          return;
        }

        // .m3u files are text playlists, not media streams — transcoding them makes no sense.
        if (/\.m3u$/i.test(resolvedPath)) {
          console.log('[TRANSCODE] Skipped: file is an .m3u playlist, not a media stream:', resolvedPath);
          event.reply('transcode-error', { message: 'Cannot transcode an .m3u playlist file. Load the playlist via the Playlist panel instead.' });
          return;
        }

        if (!fs.existsSync(resolvedPath)) {
          event.reply('transcode-error', { message: `File not found: ${resolvedPath}` });
          return;
        }

        console.log('[TRANSCODE] Analyzing file for transcoding:', resolvedPath);
        const analysis = await demuxerIntegration.analyze(resolvedPath);

        if (analysis?.error) {
          event.reply('transcode-error', { message: analysis.error });
          return;
        }

        console.log('[TRANSCODE] Starting remux/transcode for:', resolvedPath);
        const result = await demuxerIntegration.remuxForPlayback({ filePath: resolvedPath, time: 0 });

        if (result?.url && !result.error) {
          console.log('[TRANSCODE] Success:', result.url, 'mode:', result.mode);
          event.reply('media-transcoded', {
            url: result.url,
            filePath: resolvedPath,
            mode: result.mode || 'copy'
          });
        } else {
          event.reply('transcode-error', { message: result?.error || 'Transcoding produced no output' });
        }
      } catch (error) {
        console.error('[TRANSCODE] Failed:', error?.message || error);
        event.reply('transcode-error', { message: error?.message || 'Transcoding failed' });
      }
    });

    demuxerIntegration.setPathAccessGuard?.(pathAccessGuard);
    demuxerIntegration.setLocalUrlResolver?.(toLocalMediaUrl);

    const localVideoHelpers = createLocalVideoHelpers({
      path,
      fs,
      dialog,
      app,
      getFfmpegPath,
      demuxerIntegration,
      pathAccessGuard
    });

    localVideoHelpers.registerLocalVideoHandlers({
      ipcMain,
      getWin: getTargetWindow,
      toLocalMediaUrl,
      parseSingleEntryMediaPlaylist,
      isLocalMediaPath,
      mapDemuxTracksForRenderer,
      parseSubtitleTextToCues,
      getMediaProxyOrigin: () => getMediaServerOrigin() || '',
      pathAccessGuard
    });
  }

  return {
    cleanupDemuxTempFiles,
    registerLocalPlaybackIpcHandlers,
  };
}

module.exports = {
  createLocalPlaybackIpc,
};
