'use strict';

const fs = require('fs');
const path = require('path');

function loadPlaywrightRuntime({ appIsPackaged, resourcesPath, electronDir }) {
  const playwrightBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH
    ? path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)
    : appIsPackaged
      ? path.join(resourcesPath, 'ms-playwright')
      : path.join(electronDir, '..', 'ms-playwright');

  process.env.PLAYWRIGHT_BROWSERS_PATH = playwrightBrowsersPath;
  console.log('Using Playwright browsers from:', process.env.PLAYWRIGHT_BROWSERS_PATH);

  function getPlaywrightExecutablePath() {
    const isWin = process.platform === 'win32';
    const executableName = isWin
      ? 'chrome.exe'
      : (process.platform === 'darwin' ? 'Chromium.app/Contents/MacOS/Chromium' : 'chrome');

    if (!fs.existsSync(playwrightBrowsersPath)) return null;
    const dirs = fs.readdirSync(playwrightBrowsersPath);
    for (const dir of dirs) {
      if (dir.startsWith('chromium-')) {
        let candidate;
        if (isWin) {
          candidate = path.join(playwrightBrowsersPath, dir, 'chrome-win64', executableName);
          if (!fs.existsSync(candidate)) candidate = path.join(playwrightBrowsersPath, dir, 'chrome-win', executableName);
        } else if (process.platform === 'darwin') {
          candidate = path.join(playwrightBrowsersPath, dir, 'chrome-mac', executableName);
        } else {
          candidate = path.join(playwrightBrowsersPath, dir, 'chrome-linux', executableName);
        }
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return null;
  }

  // Try to load playwright-extra with stealth plugin
  let playwright;
  let stealth;
  try {
    const { chromium } = require('playwright-extra');
    stealth = require('puppeteer-extra-plugin-stealth')();
    chromium.use(stealth);
    playwright = { chromium };
    console.log('Playwright-extra with stealth loaded');
  } catch {
    console.log('Playwright-extra not installed – falling back to basic playwright');
    try {
      playwright = require('playwright');
    } catch {
      console.log('Playwright not installed – skipping browser fallback');
    }
  }

  return {
    playwrightBrowsersPath,
    getPlaywrightExecutablePath,
    playwright,
    stealth,
  };
}

module.exports = {
  loadPlaywrightRuntime,
};
