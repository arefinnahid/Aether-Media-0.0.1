'use strict';

/**
 * electron/preload.cjs
 * ────────────────────
 * Strict, context-isolated Electron preload script.
 * Exposes a minimal, hardened, frozen window.electron API surface.
 */

const ALLOWED_INVOKE_CHANNELS = new Set([
  'authorize-local-path',
  'fonts:resolve-system-fonts',
  'dialog:openFile',
  'read-file-text',
  'fetch-playlist-text',
  'get-folder-media-files',
  'open-local-media-file',
  'get-local-media-url',
  'get-media-proxy-origin',
  'ass:extractFonts',
  'demux:clearTempOutputs',
  'demux:analyze',
  'demux:getTracks',
  'demux:getChapters',
  'demux:setTracks',
  'demux:remuxForPlayback',
  'demux:getSubtitles',
  'converter:get-capabilities',
  'converter:probe',
  'converter:pick-output-folder',
  'converter:get-default-output',
  'converter:preview-cmd',
  'probe-current-media',
  'invalidate-stream-route',
  'pick-download-folder',
  'get-downloads-path',
  'get-max-concurrent-downloads',
  'load-playlists',
  'save-playlists',
  'get-hardware-acceleration',
  'set-hardware-acceleration',
  'relaunch-app',
  'save-screenshot',
  'toggle-always-on-top',
  'get-scraping-options',
  'tls:allow-host',
  'tls:revoke-host',
  'tls:get-allowed-hosts',
]);

const ALLOWED_SEND_CHANNELS = new Set([
  'window-minimize',
  'window-maximize',
  'window-close',
  'toggle-custom-pip',
  'start-download',
  'pause-download',
  'cancel-download',
  'finalize-partial-download',
  'set-max-concurrent-downloads',
  'set-downloader-proxy',
  'get-youtube-stream',
  'fetch-online-video',
  'abort-capture',
  'set-youtube-quality',
  'set-youtube-audio-track',
  'get-media-tracks',
  'set-audio-track',
  'extract-subtitle-track',
  'request-media-transcode',
  'canvas-recording-chunk',
  'canvas-recording-done',
  'canvas-recording-error',
  'converter:start',
  'converter:cancel',
  'set-scraping-options',
  'refresh-stream-quality',
]);

const ALLOWED_LISTEN_CHANNELS = new Set([
  'capture-progress',
  'tls-certificate-rejected',
  'media-tracks-info',
  'extracted-subtitles',
  'demux:subtitlesUpdated',
  'audio-track-switched',
  'media-stream-ready',
  'stream-error',
  'local-track-error',
  'youtube-stream-ready',
  'youtube-quality-switched',
  'youtube-audio-resolving',
  'youtube-audio-unavailable',
  'download-progress',
  'download-complete',
  'download-error',
  'download-paused',
  'download-cancelled',
  'start-canvas-recording',
  'stop-canvas-recording',
  'converter:job-queued',
  'converter:progress',
  'converter:job-complete',
  'converter:job-error',
  'custom-pip-state',
  'media-proxy-ready',
  'media-transcoded',
  'transcode-error',
  'stream-quality-refreshed',
  'stream-quality-refresh-error',
]);

function createPreloadApi(deps = {}) {
  const ipc = deps.ipcRenderer;
  const webUtils = deps.webUtils;

  const listenerMap = new Map(); // originalListener -> wrapper

  const ipcBridge = {
    invoke: (channel, ...args) => {
      if (!ALLOWED_INVOKE_CHANNELS.has(channel)) {
        return Promise.reject(new Error(`Unauthorized IPC invoke channel: ${channel}`));
      }
      return ipc.invoke(channel, ...args);
    },

    send: (channel, ...args) => {
      if (!ALLOWED_SEND_CHANNELS.has(channel)) {
        console.warn(`[PRELOAD] Blocked unauthorized IPC send on channel: ${channel}`);
        return;
      }
      ipc.send(channel, ...args);
    },

    on: (channel, listener) => {
      if (!ALLOWED_LISTEN_CHANNELS.has(channel) || typeof listener !== 'function') {
        console.warn(`[PRELOAD] Blocked listener on unauthorized IPC channel: ${channel}`);
        return () => {};
      }

      const wrapper = (_event, ...args) => {
        try {
          listener(undefined, ...args);
        } catch (err) {
          console.error(`[PRELOAD] Error in listener for channel "${channel}":`, err);
        }
      };

      listenerMap.set(listener, wrapper);
      ipc.on(channel, wrapper);

      return () => {
        ipcBridge.removeListener(channel, listener);
      };
    },

    once: (channel, listener) => {
      if (!ALLOWED_LISTEN_CHANNELS.has(channel) || typeof listener !== 'function') {
        console.warn(`[PRELOAD] Blocked once listener on unauthorized IPC channel: ${channel}`);
        return () => {};
      }

      const wrapper = (_event, ...args) => {
        listenerMap.delete(listener);
        if (typeof ipc.removeListener === 'function') {
          try { ipc.removeListener(channel, wrapper); } catch {}
        }
        try {
          listener(undefined, ...args);
        } catch (err) {
          console.error(`[PRELOAD] Error in once listener for channel "${channel}":`, err);
        }
      };

      listenerMap.set(listener, wrapper);
      if (typeof ipc.once === 'function') {
        ipc.once(channel, wrapper);
      } else if (typeof ipc.on === 'function') {
        ipc.on(channel, wrapper);
      }

      return () => {
        ipcBridge.removeListener(channel, listener);
      };
    },

    removeListener: (channel, listener) => {
      const wrapper = listenerMap.get(listener) || listener;
      listenerMap.delete(listener);
      try {
        ipc.removeListener(channel, wrapper);
      } catch {}
    },

    off: (channel, listener) => {
      ipcBridge.removeListener(channel, listener);
    },

    removeAllListeners: (channel) => {
      if (channel) {
        if (!ALLOWED_LISTEN_CHANNELS.has(channel)) return;
        try {
          ipc.removeAllListeners(channel);
        } catch {}
        for (const [listener, wrapper] of listenerMap.entries()) {
          try {
            ipc.removeListener(channel, wrapper);
          } catch {}
        }
      } else {
        for (const allowedChannel of ALLOWED_LISTEN_CHANNELS) {
          try {
            ipc.removeAllListeners(allowedChannel);
          } catch {}
        }
        listenerMap.clear();
      }
    },
  };

  const electronApi = {
    ipcRenderer: Object.freeze(ipcBridge),

    getPathForFile: (file) => {
      if (!file) return '';
      try {
        if (webUtils && typeof webUtils.getPathForFile === 'function') {
          return String(webUtils.getPathForFile(file) || '');
        }
      } catch (err) {
        console.warn('[PRELOAD] getPathForFile failed:', err);
      }
      return '';
    },

    resolveSystemFonts: async (candidates) => {
      if (!Array.isArray(candidates)) return {};
      try {
        return (await ipcBridge.invoke('fonts:resolve-system-fonts', candidates)) || {};
      } catch {
        return {};
      }
    },

    authorizeLocalPath: async (filePath) => {
      if (!filePath || typeof filePath !== 'string') {
        return { authorized: false, filePath: '', url: '' };
      }
      try {
        return (await ipcBridge.invoke('authorize-local-path', { filePath })) || { authorized: false, filePath: '', url: '' };
      } catch {
        return { authorized: false, filePath: '', url: '' };
      }
    },
  };

  return Object.freeze(electronApi);
}

// In Electron runtime, expose to main world
try {
  const { contextBridge, ipcRenderer, webUtils } = require('electron');
  if (contextBridge && ipcRenderer) {
    const api = createPreloadApi({ ipcRenderer, webUtils });
    contextBridge.exposeInMainWorld('electron', api);
  }
} catch {
  // Not in Electron runtime (e.g. testing context or node unit tests)
}

module.exports = {
  createPreloadApi,
  ALLOWED_INVOKE_CHANNELS,
  ALLOWED_SEND_CHANNELS,
  ALLOWED_LISTEN_CHANNELS,
};
