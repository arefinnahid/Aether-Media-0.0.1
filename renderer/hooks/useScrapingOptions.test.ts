import test from "node:test";
import assert from "node:assert/strict";
import { importTsxModule } from "../test-utils/tsx-test-loader.ts";

test("loadScrapingOptionsFromStorage reads defaults and persisted values safely", async () => {
  const { loadScrapingOptionsFromStorage } = await importTsxModule("renderer/hooks/useScrapingOptions.ts");
  const origStorage = (globalThis as any).localStorage;

  try {
    // Missing localStorage -> safe defaults
    delete (globalThis as any).localStorage;
    assert.deepEqual(loadScrapingOptionsFromStorage(), {
      headless: true,
      stealth: true,
      adblock: true,
      timeout: 60,
    });

    // Custom values stored
    const store = new Map<string, string>([
      ["pref_scrapingHeadless", "false"],
      ["pref_scrapingStealth", "true"],
      ["pref_scrapingAdblock", "false"],
      ["pref_scrapingTimeout", "90"],
    ]);
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
    };
    assert.deepEqual(loadScrapingOptionsFromStorage(), {
      headless: false,
      stealth: true,
      adblock: false,
      timeout: 90,
    });

    // Invalid / non-positive timeout falls back to 60
    store.set("pref_scrapingTimeout", "0");
    assert.equal(loadScrapingOptionsFromStorage().timeout, 60);
    store.set("pref_scrapingTimeout", "abc");
    assert.equal(loadScrapingOptionsFromStorage().timeout, 60);
  } finally {
    (globalThis as any).localStorage = origStorage;
  }
});

test("sendScrapingOptionsToElectron emits set-scraping-options via IPC and ignores missing Electron", async () => {
  const { sendScrapingOptionsToElectron } = await importTsxModule("renderer/hooks/useScrapingOptions.ts");
  const origWindow = (globalThis as any).window;
  const sent: Array<[string, any]> = [];

  try {
    // Without window -> no throw
    delete (globalThis as any).window;
    sendScrapingOptionsToElectron({ headless: true, stealth: true, adblock: true, timeout: 60 });

    // With Electron IPC bridge
    (globalThis as any).window = {
      electron: {
        ipcRenderer: {
          invoke: async () => undefined,
          send: (channel: string, payload: any) => {
            sent.push([channel, payload]);
          },
          on: () => () => {},
          removeListener: () => {},
        },
      },
    };
    const opts = { headless: false, stealth: true, adblock: false, timeout: 45 };
    sendScrapingOptionsToElectron(opts);
    assert.deepEqual(sent, [["set-scraping-options", opts]]);
  } finally {
    (globalThis as any).window = origWindow;
  }
});

test("publishScrapingOptionsUpdate writes storage, dispatches DOM sync event, and sends IPC", async () => {
  const { publishScrapingOptionsUpdate, loadScrapingOptionsFromStorage } = await importTsxModule("renderer/hooks/useScrapingOptions.ts");
  const origWindow = (globalThis as any).window;
  const origStorage = (globalThis as any).localStorage;
  const origCustomEvent = (globalThis as any).CustomEvent;

  const store = new Map<string, string>();
  const sent: Array<[string, any]> = [];
  const dispatched: Array<{ type: string; detail: any }> = [];

  class MockCustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  try {
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    (globalThis as any).CustomEvent = MockCustomEvent;
    (globalThis as any).window = {
      dispatchEvent: (ev: any) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
      electron: {
        ipcRenderer: {
          invoke: async () => undefined,
          send: (channel: string, payload: any) => {
            sent.push([channel, payload]);
          },
          on: () => () => {},
          removeListener: () => {},
        },
      },
    };

    const opts = { headless: false, stealth: false, adblock: true, timeout: 90 };
    publishScrapingOptionsUpdate(opts);

    assert.deepEqual(loadScrapingOptionsFromStorage(), opts);
    assert.deepEqual(sent, [["set-scraping-options", opts]]);
    assert.deepEqual(dispatched, [{ type: "scraping-options-changed", detail: opts }]);
  } finally {
    (globalThis as any).window = origWindow;
    (globalThis as any).localStorage = origStorage;
    (globalThis as any).CustomEvent = origCustomEvent;
  }
});

