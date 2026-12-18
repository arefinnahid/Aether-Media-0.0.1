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
    timeout = Number.isFinite(v) && v > 0 ? v : 60;
  } catch {
    timeout = 60;
  }

  return { headless, stealth, adblock, timeout };
}

export function saveScrapingOptionsToStorage(opts: ScrapingOptions): void {
  try {
    if (typeof localStorage === "undefined" || typeof localStorage.setItem !== "function") return;
    localStorage.setItem('pref_scrapingHeadless', String(opts.headless));
    localStorage.setItem('pref_scrapingStealth', String(opts.stealth));
    localStorage.setItem('pref_scrapingAdblock', String(opts.adblock));
    localStorage.setItem('pref_scrapingTimeout', String(opts.timeout > 0 ? opts.timeout : 60));
  } catch { /* quota exceeded — ignore */ }
}

export function sendScrapingOptionsToElectron(opts: ScrapingOptions): void {
  try {
    getElectronApi()?.ipcRenderer?.send?.('set-scraping-options', opts);
  } catch { /* not in electron */ }
}

export function publishScrapingOptionsUpdate(opts: ScrapingOptions): void {
  saveScrapingOptionsToStorage(opts);
  sendScrapingOptionsToElectron(opts);
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
      window.dispatchEvent(new CustomEvent('scraping-options-changed', { detail: opts }));
    }
  } catch { }
}

export function useScrapingOptions() {
  const [scrapingHeadless, setScrapingHeadless] = useState(() => loadScrapingOptionsFromStorage().headless);
  const [scrapingStealth, setScrapingStealth] = useState(() => loadScrapingOptionsFromStorage().stealth);
  const [scrapingAdblock, setScrapingAdblock] = useState(() => loadScrapingOptionsFromStorage().adblock);
  const [scrapingTimeout, setScrapingTimeoutState] = useState(() => loadScrapingOptionsFromStorage().timeout);

  const sendScrapingOptions = useCallback((opts: ScrapingOptions) => {
    sendScrapingOptionsToElectron(opts);
  }, []);

  const toggleScrapingHeadless = useCallback(() => {
    setScrapingHeadless(prev => {
      const next = !prev;
      const nextOpts: ScrapingOptions = {
        headless: next,
        stealth: scrapingStealth,
        adblock: scrapingAdblock,
        timeout: scrapingTimeout,
      };
      publishScrapingOptionsUpdate(nextOpts);
      return next;
    });
  }, [scrapingStealth, scrapingAdblock, scrapingTimeout]);

  const toggleScrapingStealth = useCallback(() => {
    setScrapingStealth(prev => {
      const next = !prev;
      const nextOpts: ScrapingOptions = {
        headless: scrapingHeadless,
        stealth: next,
        adblock: scrapingAdblock,
        timeout: scrapingTimeout,
      };
      publishScrapingOptionsUpdate(nextOpts);
      return next;
    });
  }, [scrapingHeadless, scrapingAdblock, scrapingTimeout]);

  const toggleScrapingAdblock = useCallback(() => {
    setScrapingAdblock(prev => {
      const next = !prev;
      const nextOpts: ScrapingOptions = {
        headless: scrapingHeadless,
        stealth: scrapingStealth,
        adblock: next,
        timeout: scrapingTimeout,
      };
      publishScrapingOptionsUpdate(nextOpts);
      return next;
    });
  }, [scrapingHeadless, scrapingStealth, scrapingTimeout]);

  const setScrapingTimeout = useCallback((val: number) => {
    const cleanVal = Number.isFinite(val) && val > 0 ? val : 60;
    setScrapingTimeoutState(cleanVal);
    const nextOpts: ScrapingOptions = {
      headless: scrapingHeadless,
      stealth: scrapingStealth,
      adblock: scrapingAdblock,
      timeout: cleanVal,
    };
    publishScrapingOptionsUpdate(nextOpts);
  }, [scrapingHeadless, scrapingStealth, scrapingAdblock]);

  // Listen for scraping option changes from SettingsPanel or other views
  useEffect(() => {
    const handleChanged = (e: Event) => {
      const detail = (e as CustomEvent<Partial<ScrapingOptions>>)?.detail;
      if (!detail) return;
      if (typeof detail.headless === "boolean") setScrapingHeadless(detail.headless);
      if (typeof detail.stealth === "boolean") setScrapingStealth(detail.stealth);
      if (typeof detail.adblock === "boolean") setScrapingAdblock(detail.adblock);
      if (typeof detail.timeout === "number" && detail.timeout > 0) setScrapingTimeoutState(detail.timeout);
    };
    window.addEventListener('scraping-options-changed', handleChanged);
    return () => window.removeEventListener('scraping-options-changed', handleChanged);
  }, []);

  // Hydrate initial scraping options from main process if localStorage is unset, otherwise push to main
  useEffect(() => {
    const electron = getElectronApi();
    if (!electron && !(typeof __AETHER_PW__ !== 'undefined' && __AETHER_PW__)) return;

    let hasStored = false;
    try {
      hasStored =
        localStorage.getItem('pref_scrapingHeadless') !== null ||
        localStorage.getItem('pref_scrapingStealth') !== null ||
        localStorage.getItem('pref_scrapingAdblock') !== null ||
        localStorage.getItem('pref_scrapingTimeout') !== null;
    } catch { }

    if (!hasStored && electron?.ipcRenderer?.invoke) {
      electron.ipcRenderer.invoke('get-scraping-options').then((remote: any) => {
        if (remote && typeof remote === 'object') {
          const hydrated: ScrapingOptions = {
            headless: typeof remote.headless === 'boolean' ? remote.headless : true,
            stealth: typeof remote.stealth === 'boolean' ? remote.stealth : true,
            adblock: typeof remote.adblock === 'boolean' ? remote.adblock : true,
            timeout: Number(remote.timeout) > 0 ? Number(remote.timeout) : 60,
          };
          saveScrapingOptionsToStorage(hydrated);
          setScrapingHeadless(hydrated.headless);
          setScrapingStealth(hydrated.stealth);
          setScrapingAdblock(hydrated.adblock);
          setScrapingTimeoutState(hydrated.timeout);
          return;
        }
        sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
      }).catch(() => {
        sendScrapingOptions({ headless: scrapingHeadless, stealth: scrapingStealth, adblock: scrapingAdblock, timeout: scrapingTimeout });
      });
    } else {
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
