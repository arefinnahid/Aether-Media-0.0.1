const { BrowserWindow, screen } = require('electron');

const windowPipState = new WeakMap();
const registeredPipIpc = new WeakSet();

function setupCustomPip(ipcMain, winOrGetter) {
  if (!ipcMain || registeredPipIpc.has(ipcMain)) return;
  registeredPipIpc.add(ipcMain);

  ipcMain.on('toggle-custom-pip', (event, isEntering, videoWidth, videoHeight) => {
    const win =
      (event?.sender && typeof BrowserWindow?.fromWebContents === 'function'
        ? BrowserWindow.fromWebContents(event.sender)
        : null) ||
      (typeof winOrGetter === 'function' ? winOrGetter(event) : winOrGetter);
    if (!win || win.isDestroyed?.()) return;

    const state = windowPipState.get(win) || { originalBounds: null, wasMaximized: false };

    if (isEntering) {
      state.wasMaximized = win.isMaximized();
      if (state.wasMaximized) {
        win.unmaximize();
      }
      state.originalBounds = win.getBounds();
      windowPipState.set(win, state);

      // Use the actual video aspect ratio to size the PiP window
      const aspectRatio = (videoWidth && videoHeight) ? videoWidth / videoHeight : 16 / 9;
      const pipWidth = 400;
      const pipHeight = Math.round(pipWidth / aspectRatio);

      // Place in bottom-right of the current display's work area
      const currentDisplay = screen.getDisplayMatching(state.originalBounds);
      const x = currentDisplay.workArea.x + currentDisplay.workArea.width - pipWidth - 20;
      const y = currentDisplay.workArea.y + currentDisplay.workArea.height - pipHeight - 20;

      win.setBounds({ x, y, width: pipWidth, height: pipHeight }, true);
      win.setAlwaysOnTop(true, 'floating');
      win.setVisibleOnAllWorkspaces(true);

      // Lock the aspect ratio so manual resizing keeps it correct
      win.setAspectRatio(aspectRatio);

      if (win.setHasShadow) win.setHasShadow(false);

      win.webContents.send('custom-pip-state', true);
    } else {
      win.setAlwaysOnTop(false);
      win.setVisibleOnAllWorkspaces(false);
      if (win.setHasShadow) win.setHasShadow(true);

      // Unlock aspect ratio
      win.setAspectRatio(0);

      if (state.wasMaximized) {
        // Wait for the maximize to actually complete before telling the renderer
        win.once('maximize', () => {
          // Give one extra frame for the layout to settle
          setTimeout(() => {
            if (!win.isDestroyed?.()) win.webContents.send('custom-pip-state', false);
          }, 150);
        });
        win.maximize();
      } else if (state.originalBounds) {
        win.setBounds(state.originalBounds, true);
        // setBounds with animate=true takes time. Give OS animation time to settle.
        setTimeout(() => {
          if (!win.isDestroyed?.()) win.webContents.send('custom-pip-state', false);
        }, 300);
      } else {
        win.webContents.send('custom-pip-state', false);
      }
    }
  });
}

module.exports = { setupCustomPip };
