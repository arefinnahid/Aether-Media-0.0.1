import { useCallback, useEffect, useState } from "react";
import { getElectronApi } from "../electron-bridge";

declare const __AETHER_PW__: boolean | undefined;

export interface ScrapingOptions {
  headless: boolean;
  stealth: boolean;
  adblock: boolean;
  timeout: number;
}

export function loadScrapingOptionsFromStorage(): ScrapingOptions {
  let headless = true;
  let stealth = true;
  let adblock = true;
  let timeout = 60;

  try { headless = localStorage.getItem('pref_scrapingHeadless') !== 'false'; } catch { headless = true; }
  try { stealth = localStorage.getItem('pref_scrapingStealth') !== 'false'; } catch { stealth = true; }
  try { adblock = localStorage.getItem('pref_scrapingAdblock') !== 'false'; } catch { adblock = true; }
  try {
    const v = Number(localStorage.getItem('pref_scrapingTimeout'));
    timeout = v > 0 ? v : 60;
  } catch {
    timeout = 60;
  }

  return { headless, stealth, adblock, timeout };
}

export function sendScrapingOptionsToElectron(opts: ScrapingOptions): void {
  try {
    getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', opts);
  } catch { /* not in electron */ }
}

export function useScrapingOptions() {
  const [scrapingHeadless, setScrapingHeadless] = useState(() => {
    try { return localStorage.getItem('pref_scrapingHeadless') !== 'false'; } catch { return true; }
  });
  const [scrapingStealth, setScrapingStealth] = useState(() => {
    try { return localStorage.getItem('pref_scrapingStealth') !== 'false'; } catch { return true; }
  });
  const [scrapingAdblock, setScrapingAdblock] = useState(() => {
    try { return localStorage.getItem('pref_scrapingAdblock') !== 'false'; } catch { return true; }
  });
  const [scrapingTimeout, setScrapingTimeoutState] = useState(() => {
    try { const v = Number(localStorage.getItem('pref_scrapingTimeout')); return v > 0 ? v : 60; } catch { return 60; }
  });

  const sendScrapingOptions = useCallback((opts: ScrapingOptions) => {
    sendScrapingOptionsToElectron(opts);
  }, []);

  const toggleScrapingHeadless = useCallback(() => {
    setScrapingHeadless(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingHeadless', String(next));
      sendScrapingOptions({ headless: next, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingStealth, scrapingAdblock, scrapingTimeout, sendScrapingOptions]);

  const toggleScrapingStealth = useCallback(() => {
    setScrapingStealth(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingStealth', String(next));
      sendScrapingOptions({ headless: scrapingHeadless, stealth: next, adblock: scrapingAdblock, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingHeadless, scrapingAdblock, scrapingTimeout, sendScrapingOptions]);

  const toggleScrapingAdblock = useCallback(() => {
    setScrapingAdblock(prev => {
      const next = !prev;
      localStorage.setItem('pref_scrapingAdblock', String(next));
      sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: next, timeout: scrapingTimeout });
      return next;
    });
  }, [scrapingHeadless, scrapingStealth, scrapingTimeout, sendScrapingOptions]);

  const setScrapingTimeout = useCallback((val: number) => {
    setScrapingTimeoutState(val);
    localStorage.setItem('pref_scrapingTimeout', String(val));
    sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: val });
  }, [scrapingHeadless, scrapingStealth, scrapingAdblock, sendScrapingOptions]);

  // Send initial scraping options to main process on mount
  useEffect(() => {
    if (getElectronApi() || (typeof __AETHER_PW__ !== 'undefined' && __AETHER_PW__)) {
      sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    scrapingHeadless,
    scrapingStealth,
    scrapingAdblock,
    scrapingTimeout,
    sendScrapingOptions,
    toggleScrapingHeadless,
    toggleScrapingStealth,
    toggleScrapingAdblock,
    setScrapingTimeout,
  };
}
