const fs = require('fs');
const path = require('path');
const { TEXT_READ_EXTENSIONS } = require('../path-access-guard.cjs');
const { setupCustomPip } = require('../picture-in-picture.cjs');
const { registerEncoderIPC } = require('../aether-media-encoder.cjs');
const {
  getPickerDefaultPath,
  recordPickerSelection,
  inferPickerKey,
} = require('../picker-paths.cjs');

function createAppSystemIpc({
  app,
  BrowserWindow,
  dialog,
  net,
  pathAccessGuard,
  tlsPolicy,
  toLocalMediaUrl,
  DESKTOP_USER_AGENT,
  getMediaServerOrigin,
  cleanupAllBackgroundProcessesSync,
}) {
  function getTargetWindow(event = null) {
    if (event && event.sender) {
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      if (senderWin && !senderWin.isDestroyed()) return senderWin;
    }
    return BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) || null;
  }

  function registerAppSystemIpcHandlers(ipcMain) {
    ipcMain.on('window-minimize', (event) => getTargetWindow(event)?.minimize());
    ipcMain.on('window-maximize', (event) => {
      const win = getTargetWindow(event);
      if (!win) return;
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    });
    ipcMain.on('window-close', (event) => getTargetWindow(event)?.close());

    setupCustomPip(ipcMain, (event) => getTargetWindow(event));
    registerEncoderIPC(ipcMain, () => getTargetWindow(), { pathAccessGuard });

    ipcMain.handle('tls:allow-host', (_event, payload) => {
      const hostOrUrl = typeof payload === 'string' ? payload : payload?.host || payload?.url;
      const fingerprint = typeof payload === 'object' && payload ? payload.fingerprint : null;
      const host = tlsPolicy.allowHost(hostOrUrl, fingerprint);
      return { allowed: true, host };
    });

    ipcMain.handle('tls:revoke-host', (_event, hostOrUrl) => {
      return { revoked: tlsPolicy.revokeHost(hostOrUrl) };
    });

    ipcMain.handle('tls:get-allowed-hosts', () => tlsPolicy.getAllowedHosts());

    ipcMain.handle('authorize-local-path', async (_event, payload) => {
      try {
        const rawFilePath = typeof payload === 'string' ? payload : payload?.filePath;
        const authorizedPath = pathAccessGuard.authorizeFile(rawFilePath, { allowParentDir: true });
        if (!authorizedPath) {
          return { authorized: false, filePath: '', url: '' };
        }
        return {
          authorized: true,
          filePath: authorizedPath,
          url: toLocalMediaUrl(authorizedPath)
        };
      } catch {
        return { authorized: false, filePath: '', url: '' };
      }
    });

    ipcMain.handle('fonts:resolve-system-fonts', async (_event, candidates) => {
      const mediaServerOrigin = getMediaServerOrigin();
      if (!Array.isArray(candidates) || !mediaServerOrigin) return {};
      const token = pathAccessGuard.getMediaAccessToken();
      const resolvedMap = {};
      for (const candidate of candidates.slice(0, 250)) {
        if (typeof candidate !== 'string' || !candidate) continue;
        const match = pathAccessGuard.resolveAuthorizedSystemFont(candidate);
        if (match) {
          resolvedMap[candidate] = `${mediaServerOrigin}/ass-font?file=${encodeURIComponent(match.fileName)}&token=${encodeURIComponent(token)}`;
        }
      }
      return resolvedMap;
    });

    // ── Menu Bar IPC Handlers ──
    ipcMain.handle('toggle-always-on-top', (event) => {
      const win = getTargetWindow(event);
      if (!win) return false;
      const current = win.isAlwaysOnTop();
      win.setAlwaysOnTop(!current);
      return !current;
    });

    ipcMain.handle('save-screenshot', async (event, dataUrl) => {
      try {
        if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
          return null;
        }
        const win = getTargetWindow(event);
        const screenshotDefaultPath = getPickerDefaultPath('screenshot', {
          fallbackToLast: false,
          fallbackDir: app.getPath('pictures'),
          defaultFilename: `screenshot_${Date.now()}.png`,
        }) || path.join(app.getPath('pictures'), `screenshot_${Date.now()}.png`);
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: 'Save Screenshot',
          defaultPath: screenshotDefaultPath,
          filters: [{ name: 'PNG Image', extensions: ['png'] }]
        });
        if (canceled || !filePath) return null;
        recordPickerSelection('screenshot', filePath);
        const base64Data = dataUrl.replace(/^data:image\/png;base64,/, '');
        fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
        return filePath;
      } catch (err) {
        console.error('[save-screenshot] Error:', err);
        return null;
      }
    });

    ipcMain.handle('load-playlists', async () => {
      try {
        const p = path.join(app.getPath('userData'), 'aether_playlists.json');
        if (fs.existsSync(p)) {
          const data = fs.readFileSync(p, 'utf-8');
          return JSON.parse(data);
        }
      } catch (err) {
        console.error('[MAIN] Failed to load playlists:', err);
      }
      return [];
    });

    ipcMain.handle('save-playlists', async (_event, playlistsData) => {
      try {
        if (!Array.isArray(playlistsData)) return false;
        const p = path.join(app.getPath('userData'), 'aether_playlists.json');
        fs.writeFileSync(p, JSON.stringify(playlistsData), 'utf-8');
        return true;
      } catch (err) {
        console.error('[MAIN] Failed to save playlists:', err);
        return false;
      }
    });

    ipcMain.handle('get-downloads-path', async () => {
      try {
        const dlDir = app.getPath('downloads');
        pathAccessGuard.authorizeDirectory(dlDir, { outputDir: true });
        return dlDir;
      } catch {
        return '';
      }
    });

    ipcMain.handle('pick-download-folder', async (event) => {
      try {
        const win = getTargetWindow(event);
        const defaultDir = getPickerDefaultPath('downloadFolder', {
          fallbackToLast: false,
          fallbackDir: app.getPath('downloads'),
        });
        const dialogOpts = {
          title: 'Select Download Folder',
          properties: ['openDirectory', 'createDirectory']
        };
        if (defaultDir) {
          dialogOpts.defaultPath = defaultDir;
        }
        const result = await dialog.showOpenDialog(win, dialogOpts);
        if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
        const selectedDir = result.filePaths[0] || null;
        if (selectedDir) {
          pathAccessGuard.authorizeDirectory(selectedDir, { outputDir: true });
          recordPickerSelection('downloadFolder', selectedDir, { isDirectory: true });
        }
        return selectedDir;
      } catch {
        return null;
      }
    });

    ipcMain.handle('dialog:openFile', async (event, payload) => {
      try {
        const win = getTargetWindow(event);
        const pickerKey = inferPickerKey(payload);
        const savedDefaultPath = typeof payload?.defaultPath === 'string' && payload.defaultPath.trim()
          ? payload.defaultPath.trim()
          : getPickerDefaultPath(pickerKey);
        const opts = {
          title: payload?.title || 'Open File',
          properties: ['openFile'],
          filters: payload?.filters || [{ name: 'All Files', extensions: ['*'] }],
        };
        if (savedDefaultPath) {
          opts.defaultPath = savedDefaultPath;
        }
        const result = await dialog.showOpenDialog(win, opts);
        if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
        const selectedPath = result.filePaths[0];
        const authorizedPath = pathAccessGuard.authorizeFile(selectedPath, { allowParentDir: true }) || selectedPath;
        recordPickerSelection(pickerKey, authorizedPath);
        return { path: authorizedPath, name: path.basename(authorizedPath) };
      } catch {
        return null;
      }
    });

    ipcMain.handle('read-file-text', async (_event, filePath) => {
      try {
        if (!pathAccessGuard.isFileAuthorized(filePath, { allowedExts: TEXT_READ_EXTENSIONS })) {
          return '';
        }
        const resolved = path.resolve(String(filePath || ''));
        if (!fs.existsSync(resolved)) return '';
        return fs.readFileSync(resolved, 'utf8');
      } catch {
        return '';
      }
    });

    ipcMain.handle('fetch-playlist-text', async (_event, rawUrl, options = {}) => {
      try {
        const parsed = new URL(String(rawUrl || '').trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, status: 400, contentType: '', text: '' };
        }

        const timeoutMs = Math.max(1500, Math.min(30000, Number(options?.timeoutMs) || 15000));
        const headers = {
          'User-Agent': DESKTOP_USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*;q=0.8',
        };
        if (options?.range) {
          headers.Range = String(options.range);
        }

        const resp = await net.fetch(parsed.toString(), {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const contentType = resp.headers?.get('content-type') || '';
        if (!resp.ok) {
          return { ok: false, status: resp.status || 0, contentType, text: '' };
        }

        const buf = Buffer.from(await resp.arrayBuffer());
        const maxBytes = 20 * 1024 * 1024;
        const sliced = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
        return {
          ok: true,
          status: resp.status || 200,
          contentType,
          text: sliced.toString('utf8'),
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          error: err?.message || String(err),
        };
      }
    });

    ipcMain.handle('get-folder-media-files', async (_event, filePath) => {
      try {
        if (!filePath || typeof filePath !== 'string') return [];
        if (!pathAccessGuard.isDirectoryAuthorized(filePath)) return [];
        const resolved = path.resolve(filePath);
        if (!fs.existsSync(resolved)) return [];
        const stat = fs.statSync(resolved);
        const dir = stat.isDirectory() ? resolved : path.dirname(resolved);
        if (!fs.existsSync(dir)) return [];

        const videoExts = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.wmv', '.ts', '.m2ts', '.m4v', '.mpg', '.mpeg', '.vob', '.3gp', '.asf']);
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const files = [];
        for (const entry of entries) {
          if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (videoExts.has(ext)) {
              const fullChildPath = path.join(dir, entry.name);
              pathAccessGuard.authorizeFile(fullChildPath);
              files.push({
                name: entry.name,
                path: fullChildPath,
              });
            }
          }
        }
        files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
        return files;
      } catch (err) {
        console.error('[MAIN] get-folder-media-files error:', err);
        return [];
      }
    });

    ipcMain.handle('get-hardware-acceleration', async () => {
      try {
        const hwConfigPath = path.join(app.getPath('userData'), 'aether_hw_accel.json');
        if (fs.existsSync(hwConfigPath)) {
          const data = JSON.parse(fs.readFileSync(hwConfigPath, 'utf8'));
          if (data && typeof data.hardwareAcceleration === 'boolean') {
            return data.hardwareAcceleration;
          }
        }
      } catch { }
      return true;
    });

    ipcMain.handle('set-hardware-acceleration', async (_event, enabled) => {
      try {
        const hwConfigPath = path.join(app.getPath('userData'), 'aether_hw_accel.json');
        fs.writeFileSync(hwConfigPath, JSON.stringify({ hardwareAcceleration: Boolean(enabled) }, null, 2), 'utf8');
        return true;
      } catch (err) {
        console.error('[MAIN] Failed to save hardware acceleration setting:', err);
        return false;
      }
    });

    ipcMain.handle('relaunch-app', () => {
      try {
        cleanupAllBackgroundProcessesSync();
        app.relaunch();
        app.exit(0);
      } catch (e) {
        console.error('[MAIN] Failed to relaunch app:', e);
      }
    });
  }

  return {
    getTargetWindow,
    registerAppSystemIpcHandlers,
  };
}

module.exports = {
  createAppSystemIpc,
};
