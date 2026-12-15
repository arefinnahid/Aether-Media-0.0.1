export interface ElectronIpcRendererBridge {
  invoke: <T = any>(channel: string, ...args: unknown[]) => Promise<T>;
  send: (channel: string, ...args: unknown[]) => void;
  on: (channel: string, listener: (event: any, ...args: any[]) => void) => () => void;
  once?: (channel: string, listener: (event: any, ...args: any[]) => void) => () => void;
  removeListener: (channel: string, listener: (event: any, ...args: any[]) => void) => void;
  off?: (channel: string, listener: (event: any, ...args: any[]) => void) => void;
  removeAllListeners?: (channel?: string) => void;
}

export interface LocalAuthorizationResult {
  authorized: boolean;
  filePath: string;
  url: string;
}

export interface ElectronBridgeApi {
  ipcRenderer: ElectronIpcRendererBridge;
  getPathForFile?: (file: File) => string;
  resolveSystemFonts?: (candidates: string[]) => Promise<Record<string, string>>;
  authorizeLocalPath?: (filePath: string) => Promise<LocalAuthorizationResult>;
}

interface ElectronBridgeWindow extends Window {
  electron?: ElectronBridgeApi;
}

export function getElectronApi(): ElectronBridgeApi | null {
  try {
    if (typeof window === "undefined") return null;
    const api = (window as ElectronBridgeWindow).electron;
    if (!api || !api.ipcRenderer || typeof api.ipcRenderer.invoke !== "function") {
      return null;
    }
    return api;
  } catch {
    return null;
  }
}

export function resolveLocalFilePath(file: File | null | undefined): string {
  if (!file) return "";
  try {
    const electron = getElectronApi();
    if (electron && typeof electron.getPathForFile === "function") {
      return String(electron.getPathForFile(file) || "");
    }
  } catch {
    // Ignore errors when running in browser preview without Electron preload
  }
  return "";
}

export async function authorizeUserLocalPath(filePath: string): Promise<LocalAuthorizationResult> {
  const normalized = String(filePath || "").trim();
  if (!normalized) {
    return { authorized: false, filePath: "", url: "" };
  }
  const electron = getElectronApi();
  if (!electron) {
    return { authorized: false, filePath: normalized, url: "" };
  }
  try {
    const res = typeof electron.authorizeLocalPath === "function"
      ? await electron.authorizeLocalPath(normalized)
      : ((await electron.ipcRenderer.invoke("authorize-local-path", { filePath: normalized })) as LocalAuthorizationResult | undefined);
    if (res && typeof res === "object") {
      return {
        authorized: Boolean(res.authorized),
        filePath: String(res.filePath || normalized),
        url: String(res.url || ""),
      };
    }
  } catch {
    // Authorization failed
  }
  return { authorized: false, filePath: normalized, url: "" };
}

export async function resolveSystemFontUrls(candidates: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(candidates.map((c) => String(c || "").trim()).filter(Boolean)));
  if (unique.length === 0) return {};
  const electron = getElectronApi();
  if (!electron) return {};
  try {
    const result = typeof electron.resolveSystemFonts === "function"
      ? await electron.resolveSystemFonts(unique)
      : ((await electron.ipcRenderer.invoke("fonts:resolve-system-fonts", unique)) as Record<string, string> | undefined);
    if (result && typeof result === "object") {
      return result;
    }
  } catch {
    // Fall back cleanly to bundled fonts in web preview or on error
  }
  return {};
}
