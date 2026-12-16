export type DrmScheme = "none" | "auto" | "clearkey" | "widevine" | "playready";

export type WidevineRobustnessTier =
  | "auto"
  | "HW_SECURE_ALL"
  | "HW_SECURE_DECODE"
  | "HW_SECURE_CRYPTO"
  | "SW_SECURE_DECODE"
  | "SW_SECURE_CRYPTO";

export interface DrmSessionConfig {
  scheme: DrmScheme;
  clearKeys?: Record<string, string>;
  servers?: Record<string, string>;
  licenseHeaders?: Record<string, string>;
  robustnessTier?: WidevineRobustnessTier;
  persistentState?: "optional" | "required" | "not-allowed";
  distinctiveIdentifier?: "optional" | "required" | "not-allowed";
  useLicenseProxy?: boolean;
}

export interface DrmDiagnosticsSnapshot {
  scheme: string;
  keySystem: string | null;
  robustness: string | null;
  keyStatuses: Record<string, string>;
  licenseRequests: number;
  licenseRenewals: number;
  lastLicenseLatencyMs: number | null;
  recoveryAttempts: number;
  usingLicenseProxy: boolean;
  lastError: string | null;
}

export const WIDEVINE_KEY_SYSTEM = "com.widevine.alpha";
export const PLAYREADY_KEY_SYSTEM = "com.microsoft.playready";
export const CLEARKEY_KEY_SYSTEM = "org.w3.clearkey";

export const WIDEVINE_ROBUSTNESS_LADDER: Exclude<WidevineRobustnessTier, "auto">[] = [
  "HW_SECURE_ALL",
  "HW_SECURE_DECODE",
  "HW_SECURE_CRYPTO",
  "SW_SECURE_DECODE",
  "SW_SECURE_CRYPTO",
];

function decodeBase64UrlToHex(raw: string): string | null {
  const cleaned = String(raw || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  if (!cleaned) return null;
  // Pad base64
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + "=".repeat(padLen);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return null;
  try {
    let binary = "";
    if (typeof atob === "function") {
      binary = atob(padded);
    } else if (typeof Buffer !== "undefined") {
      binary = Buffer.from(padded, "base64").toString("binary");
    } else {
      return null;
    }
    if (binary.length !== 16) return null;
    let hex = "";
    for (let i = 0; i < binary.length; i++) {
      hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
    }
    return hex.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Normalizes a ClearKey KID or Key from hex (32 chars), hyphenated UUID,
 * or 16-byte base64/base64url into 32-char lowercase hex required by Shaka Player.
 */
export function normalizeClearKeyHex(rawValue: string): string | null {
  const trimmed = String(rawValue || "").trim().replace(/^0x/i, "");
  if (!trimmed) return null;

  const noHyphens = trimmed.replace(/-/g, "");
  if (/^[0-9a-fA-F]{32}$/.test(noHyphens)) {
    return noHyphens.toLowerCase();
  }

  return decodeBase64UrlToHex(trimmed);
}

/**
 * Parses ClearKey inputs in multiple formats:
 * - "kid1:key1,kid2:key2" (hex, UUID, or base64url)
 * - "kid1=key1;kid2=key2"
 * - JWK JSON string: {"keys":[{"kty":"oct","kid":"...","k":"..."}]}
 * - Flat JSON object: {"kidHex":"keyHex"}
 */
export function parseClearKeyInput(rawInput: string | Record<string, string> | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!rawInput) return result;

  if (typeof rawInput === "object") {
    for (const [rawKid, rawKey] of Object.entries(rawInput)) {
      const kid = normalizeClearKeyHex(rawKid);
      const key = normalizeClearKeyHex(String(rawKey || ""));
      if (kid && key) result[kid] = key;
    }
    return result;
  }

  const trimmed = String(rawInput).trim();
  if (!trimmed) return result;

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && Array.isArray(parsed.keys)) {
        for (const entry of parsed.keys) {
          if (!entry || typeof entry !== "object") continue;
          const kid = normalizeClearKeyHex(String(entry.kid || ""));
          const key = normalizeClearKeyHex(String(entry.k || entry.key || ""));
          if (kid && key) result[kid] = key;
        }
        return result;
      }
      if (parsed && typeof parsed === "object") {
        for (const [rawKid, rawKey] of Object.entries(parsed)) {
          const kid = normalizeClearKeyHex(rawKid);
          const key = normalizeClearKeyHex(String(rawKey || ""));
          if (kid && key) result[kid] = key;
        }
        return result;
      }
    } catch {
      // Fall through to delimiter parsing
    }
  }

  const pairs = trimmed.split(/[\s,;]+/).filter(Boolean);
  for (const pair of pairs) {
    const sepIdx = pair.includes(":") ? pair.indexOf(":") : pair.indexOf("=");
    if (sepIdx <= 0) continue;
    const rawKid = pair.slice(0, sepIdx).trim();
    const rawKey = pair.slice(sepIdx + 1).trim();
    const kid = normalizeClearKeyHex(rawKid);
    const key = normalizeClearKeyHex(rawKey);
    if (kid && key) {
      result[kid] = key;
    }
  }

  return result;
}

export function mapDrmSchemeToKeySystem(scheme: string | null | undefined): string | null {
  const lower = String(scheme || "").trim().toLowerCase();
  if (!lower || lower === "none" || lower === "auto") return null;
  if (lower.includes("widevine")) return WIDEVINE_KEY_SYSTEM;
  if (lower.includes("playready")) return PLAYREADY_KEY_SYSTEM;
  if (lower.includes("clearkey")) return CLEARKEY_KEY_SYSTEM;
  return null;
}

export function mergeDrmConfigs(
  base: DrmSessionConfig | null | undefined,
  overlay: DrmSessionConfig | null | undefined
): DrmSessionConfig | null {
  if (!base && !overlay) return null;

  const clearKeys: Record<string, string> = {
    ...(base?.clearKeys ? parseClearKeyInput(base.clearKeys) : {}),
    ...(overlay?.clearKeys ? parseClearKeyInput(overlay.clearKeys) : {}),
  };
  const servers: Record<string, string> = {
    ...(base?.servers || {}),
    ...(overlay?.servers || {}),
  };
  const licenseHeaders: Record<string, string> = {
    ...(base?.licenseHeaders || {}),
    ...(overlay?.licenseHeaders || {}),
  };

  const scheme: DrmScheme =
    overlay?.scheme && overlay.scheme !== "none"
      ? overlay.scheme
      : base?.scheme && base.scheme !== "none"
        ? base.scheme
        : Object.keys(clearKeys).length > 0
          ? "clearkey"
          : servers[WIDEVINE_KEY_SYSTEM]
            ? "widevine"
            : servers[PLAYREADY_KEY_SYSTEM]
              ? "playready"
              : servers[CLEARKEY_KEY_SYSTEM]
                ? "clearkey"
                : "none";

  if (
    scheme === "none" &&
    Object.keys(clearKeys).length === 0 &&
    Object.keys(servers).length === 0
  ) {
    return null;
  }

  return {
    scheme,
    ...(Object.keys(clearKeys).length > 0 ? { clearKeys } : {}),
    ...(Object.keys(servers).length > 0 ? { servers } : {}),
    ...(Object.keys(licenseHeaders).length > 0 ? { licenseHeaders } : {}),
    robustnessTier: overlay?.robustnessTier || base?.robustnessTier || "auto",
    persistentState: overlay?.persistentState || base?.persistentState || "optional",
    distinctiveIdentifier: overlay?.distinctiveIdentifier || base?.distinctiveIdentifier || "optional",
    useLicenseProxy: overlay?.useLicenseProxy ?? base?.useLicenseProxy ?? false,
  };
}

export interface DrmRecoveryAction {
  action:
    | "ignore"
    | "robustness-fallback"
    | "license-proxy-fallback"
    | "license-refresh"
    | "fatal-drm";
  nextRobustnessTier?: Exclude<WidevineRobustnessTier, "auto">;
  reason: string;
  userMessage: string;
}

/**
 * Classifies Shaka DRM and license-network errors into deterministic,
 * non-destructive recovery actions instead of generic stream failure.
 */
export function classifyShakaDrmError(
  detail: any,
  context: {
    scheme?: DrmScheme;
    hasWidevineServer?: boolean;
    hasPlayReadyServer?: boolean;
    hasClearKeys?: boolean;
    currentRobustnessTier?: WidevineRobustnessTier;
    usingLicenseProxy?: boolean;
    recoveryAttemptCount?: number;
  } = {}
): DrmRecoveryAction {
  const code = Number(detail?.code || 0);
  const category = Number(detail?.category || 0);
  const dataText = Array.isArray(detail?.data)
    ? detail.data.map((d: any) => String(d ?? "")).join(" ")
    : String(detail?.message || "");
  const lowerData = dataText.toLowerCase();
  const attempts = context.recoveryAttemptCount || 0;

  // Category 6 = DRM, plus Category 1 network errors on LICENSE requests
  const isNetworkLicenseError =
    category === 1 && (code === 1001 || code === 1002 || code === 1003) &&
    (lowerData.includes("license") || Boolean(context.hasWidevineServer || context.hasPlayReadyServer));

  // 6007 = LICENSE_REQUEST_FAILED, 6008 = LICENSE_RESPONSE_REJECTED, 6017 = SERVER_CERTIFICATE_REQUEST_FAILED
  if (code === 6007 || code === 6008 || code === 6017 || isNetworkLicenseError) {
    if (!context.usingLicenseProxy && (context.hasWidevineServer || context.hasPlayReadyServer) && attempts < 4) {
      return {
        action: "license-proxy-fallback",
        reason: `License request failed (${code}); routing through local CORS/header proxy`,
        userMessage: "Retrying DRM license via local proxy...",
      };
    }
    if (attempts < 2) {
      return {
        action: "license-refresh",
        reason: `Transient license server error (${code})`,
        userMessage: "Refreshing DRM license...",
      };
    }
    return {
      action: "fatal-drm",
      reason: `DRM license server rejected request (${code}): ${dataText}`.trim(),
      userMessage:
        code === 6008
          ? "DRM license response was rejected by the license server."
          : "DRM license request failed or was rejected by the license server.",
    };
  }

  // 6012 = NO_LICENSE_SERVER_GIVEN
  if (code === 6012) {
    if (context.hasClearKeys && !context.hasWidevineServer && !context.hasPlayReadyServer) {
      return {
        action: "fatal-drm",
        reason: `Manifest lacks matching ClearKey signaling or license server (${code}): ${dataText}`.trim(),
        userMessage: "ClearKey could not be matched to this stream's DRM signaling. Verify KID:KEY or License URL.",
      };
    }
    return {
      action: "fatal-drm",
      reason: `No DRM license server or ClearKey configured (${code}): ${dataText}`.trim(),
      userMessage: "This stream is DRM-protected. Provide a License URL or ClearKey in Advanced Options.",
    };
  }

  // 6020 = MISSING_EME_SUPPORT, 6000 = NO_RECOGNIZED_KEY_SYSTEMS
  if (code === 6020 || code === 6000) {
    return {
      action: "fatal-drm",
      reason: `DRM key system unsupported (${code}): ${dataText}`.trim(),
      userMessage: "This device/browser does not support the required DRM key system.",
    };
  }

  // Robustness / EME access / CDM capability / HDCP mismatch
  // 6001 = REQUESTED_KEY_SYSTEM_CONFIG_UNAVAILABLE, 6002 = FAILED_TO_CREATE_CDM, 6018 = MIN_HDCP_VERSION_NOT_MATCH
  if (code === 6001 || code === 6002 || code === 6018) {
    if (code === 6018 || lowerData.includes("output-restricted") || lowerData.includes("hdcp")) {
      return {
        action: "fatal-drm",
        reason: `HDCP / output protection restriction (${code})`,
        userMessage: "Playback blocked by HDCP / output protection requirements.",
      };
    }

    const canFallbackRobustness =
      (context.scheme === "widevine" || context.hasWidevineServer) && attempts < WIDEVINE_ROBUSTNESS_LADDER.length;

    if (canFallbackRobustness) {
      const currentIdx =
        context.currentRobustnessTier && context.currentRobustnessTier !== "auto"
          ? WIDEVINE_ROBUSTNESS_LADDER.indexOf(context.currentRobustnessTier)
          : 0;
      const nextIdx = Math.max(0, currentIdx + 1);
      if (nextIdx < WIDEVINE_ROBUSTNESS_LADDER.length) {
        const nextTier = WIDEVINE_ROBUSTNESS_LADDER[nextIdx];
        return {
          action: "robustness-fallback",
          nextRobustnessTier: nextTier,
          reason: `EME error ${code} at robustness ${context.currentRobustnessTier || "auto"}; stepping down to ${nextTier}`,
          userMessage: `Switching DRM security level (${nextTier})...`,
        };
      }
    }

    if (code === 6001 && !context.hasClearKeys && !context.hasWidevineServer && !context.hasPlayReadyServer) {
      return {
        action: "fatal-drm",
        reason: "Encrypted stream requires a DRM license URL or ClearKey",
        userMessage: "This stream is DRM protected. Provide a Widevine License URL or ClearKey in Advanced Options.",
      };
    }

    return {
      action: "fatal-drm",
      reason: `DRM initialization failed (${code}): ${dataText}`.trim(),
      userMessage: "Unable to initialize DRM playback on this device/browser.",
    };
  }

  // 6010 = ENCRYPTED_CONTENT_WITHOUT_DRM_INFO
  if (code === 6010) {
    return {
      action: "fatal-drm",
      reason: "Encrypted content lacks DRM signaling (PSSH / ContentProtection)",
      userMessage: "Encrypted stream is missing DRM initialization metadata.",
    };
  }

  // 6014 = EXPIRED, 6004 = INVALID_SERVER_CERTIFICATE, 6005 = FAILED_TO_CREATE_SESSION, 6006 = FAILED_TO_GENERATE_LICENSE_REQUEST
  if (code === 6014 || code === 6004 || code === 6005 || code === 6006) {
    if (lowerData.includes("output-restricted") || lowerData.includes("hdcp")) {
      return {
        action: "fatal-drm",
        reason: `HDCP / output protection restriction (${code})`,
        userMessage: "Playback blocked by HDCP / output protection requirements.",
      };
    }
    if (attempts < 3 && (context.hasWidevineServer || context.hasPlayReadyServer)) {
      return {
        action: "license-refresh",
        reason: `DRM key/session expired or rotated (${code})`,
        userMessage: "Renewing DRM license...",
      };
    }
    return {
      action: "fatal-drm",
      reason: `DRM key error (${code}): ${dataText}`.trim(),
      userMessage: context.hasClearKeys
        ? "ClearKey decryption failed — verify KID:KEY values match the stream."
        : "DRM session/key error prevented decryption.",
    };
  }

  if (category === 6) {
    return {
      action: "fatal-drm",
      reason: `DRM error (${code}): ${dataText}`.trim(),
      userMessage: `DRM playback error (code ${code}).`,
    };
  }

  return {
    action: "ignore",
    reason: "Non-DRM error",
    userMessage: "",
  };
}
