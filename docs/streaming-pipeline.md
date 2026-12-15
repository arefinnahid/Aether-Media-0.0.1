# Aether Media — Modernized Streaming Pipeline Architecture
### Unified Shaka Player (MSE + Widevine L1) & Real-Time Remux Orchestration

This document details the modernized streaming pipeline implemented in **Aether Media**. Following the deprecation and removal of HLS.js, the player uses a consolidated **Shaka Player** engine powered by **CastLabs Electron** for Widevine L1 DRM, paired with an intelligent **Local Proxy & Manifest Sanitizer**, a persistent **Routing Cache**, parallel **Stream Probing**, and an optimized **Live FFmpeg Remux Pool**.

---

## 1. High-Level Architecture Overview

```
                          ┌───────────────────────────┐
                          │ Input Stream (M3U8 / MPD) │
                          └─────────────┬─────────────┘
                                        │
                                        ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    1. LOCAL PROXY & MANIFEST REWRITER                       │
│  • Fixes glued/malformed #EXT-X-STREAM-INF lines (Prevents Shaka Error 3018)│
│  • Injects default CODECS attributes when omitted by third-party CDNs       │
│  • Rewrites to /proxy/<filename.ext>?url=... preserving path extensions     │
│  • Converts relative #EXT-X-MEDIA subtitle paths to absolute proxied URLs   │
│  • Synchronizes Session Cookies, User-Agent, and Referer headers            │
│  • Normalizes non-standard CDN MIME types (e.g. video/iso.segment → mp4)    │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                 2. ROUTING CACHE & STREAM PROBE (Parallel)                  │
│  • Cache Hit? Route instantly using cached MSE compatibility verdict        │
│  • Cache Miss? Parallel ffprobe races direct vs. proxied streams to extract │
│    real video/audio codecs, container format, and timing stability          │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                   Does stream pass MSE capability check?
                   ┌───────────────────┴───────────────────┐
                   │ YES                                   │ NO
                   ▼                                       ▼
┌──────────────────────────────────────┐┌──────────────────────────────────────┐
│        TIER 1: SHAKA PLAYER          ││         TIER 2: FFMPEG REMUX         │
│     + `@castlabs/electron` MSE       ││      (/proxy-remux Process Pool)     │
│                                      ││                                      │
│ • Codecs: H.264, HEVC, AV1, VP9      ││ • Triggered by: MKV/AVI containers,  │
│ • Audio: AAC, Opus, FLAC, MP3        ││   AC-3, E-AC-3, DTS, TrueHD, MP2, or │
│ • DRM: Widevine L1, ClearKey         ││   corrupted MPEG-TS timing/PIDs      │
│ • Subtitles: WebVTT, TTML, CEA-608   ││ • Video: Lossless Copy (-c:v copy)   │
│ • Adaptive bitrate (ABR) switching   ││ • Audio: Real-time AAC (-c:a aac)    │
└──────────────────┬───────────────────┘└──────────────────┬───────────────────┘
                   │                                       │
                   └───────────────────┬───────────────────┘
                                       │
                                       ▼
                          ┌──────────────────────────┐
                          │  HTML5 <video> Playback  │
                          └──────────────────────────┘
```

---

## 2. Detailed Visual Pipeline

```mermaid
flowchart TD
    Start["Stream URL Loaded"]
    ProxyCheck{"Is Authenticated or Remote Stream?"}
    LocalProxy["Local Proxy & Manifest Rewriter<br/>buildManifestProxyUrl & rewriteHlsManifest"]
    SplitGlued["Sanitize Manifest Syntax<br/>- Split concatenated stream tags<br/>- Inject missing CODECS attributes<br/>- Resolve relative subtitle paths"]
    PathPreserve["Preserve Extensions in Proxy Path<br/>/proxy/segment.m4s?url=...<br/>Enables Shaka parse-time MIME detection"]
    CacheCheck{"Routing Cache Hit?<br/>stream-route-cache.cjs"}
    CachedVerdict{"Cached Verdict?"}
    ParallelProbe["Parallel Stream Probe<br/>stream-probe.cjs<br/>Races Direct vs Proxied ffprobe"]
    NormalizeInfo["Extract Stream Metadata<br/>Codecs, Profile, FPS, Resolution"]
    MSECheck{"checkMseCompatibility()<br/>Supported Video: H.264, HEVC, AV1, VP9<br/>Supported Audio: AAC, Opus, FLAC, MP3"}
    CacheStoreMSE["Store Verdict 'mse' in LRU Cache"]
    CacheStoreRemux["Store Verdict 'remux' in LRU Cache"]
    ShakaInit["Initialize Tier 1: Shaka Player<br/>renderer/app.tsx"]
    ShakaConfig["Configure Shaka Pipeline<br/>- Widevine L1 CDM via CastLabs Electron<br/>- ClearKey Direct Injection<br/>- Magic-Byte fMP4 Response Correction<br/>- Sequence Mode PTS Synchronization"]
    ShakaLoad["shakaPlayer.load(videoSrc)"]
    ShakaPlay["Play via Shaka MSE<br/>HTML5 video element"]
    RemuxFallback["Dynamic Fallback to /proxy-remux"]
    RemuxSpawn["Activate Tier 2: FFmpeg Remux<br/>/proxy-remux Endpoint"]
    FFmpegProc["Spawn FFmpeg Remux Process<br/>- -c:v copy Lossless Video<br/>- -c:a aac Real-Time Transcode<br/>- Deferred HTTP 200 on First Byte"]
    RemuxPlay["Play via Remux Stream<br/>HTML5 video element"]

    Start --> ProxyCheck
    ProxyCheck -->|Yes| LocalProxy
    ProxyCheck -->|No| CacheCheck
    LocalProxy --> SplitGlued
    SplitGlued --> PathPreserve
    PathPreserve --> CacheCheck

    CacheCheck -->|Hit| CachedVerdict
    CachedVerdict -->|MSE Compatible| ShakaInit
    CachedVerdict -->|Remux Needed| RemuxSpawn

    CacheCheck -->|Miss| ParallelProbe
    ParallelProbe --> NormalizeInfo
    NormalizeInfo --> MSECheck

    MSECheck -->|Pass| CacheStoreMSE
    CacheStoreMSE --> ShakaInit
    MSECheck -->|Fail| CacheStoreRemux
    CacheStoreRemux --> RemuxSpawn

    ShakaInit --> ShakaConfig
    ShakaConfig --> ShakaLoad
    ShakaLoad --> ShakaPlay
    ShakaLoad -->|Shaka Error 4032| RemuxFallback
    RemuxFallback --> RemuxSpawn

    RemuxSpawn --> FFmpegProc
    FFmpegProc --> RemuxPlay

    style Start fill:#1e293b,stroke:#38bdf8,stroke-width:2px,color:#fff
    style ShakaPlay fill:#065f46,stroke:#10b981,stroke-width:2px,color:#fff
    style RemuxPlay fill:#065f46,stroke:#10b981,stroke-width:2px,color:#fff
    style RemuxFallback fill:#7c2d12,stroke:#f97316,stroke-width:2px,color:#fff
```

---

## 3. Core Modules & Responsibilities

### Stage 1: Local Proxy & Manifest Sanitizer
- **Files**: [`electron/aether-electron-main.cjs`](file:///e:/IDM/Aether%20Media%200.0.1/electron/aether-electron-main.cjs)
- **Key Functions**: `buildManifestProxyUrl`, `rewriteM3u8ForProxy`, `streamFromElectronFetch`, `streamFromUpstream`
- **Responsibilities**:
  1. **Glued line splitting**: Separates concatenated `#EXT-X-STREAM-INF` and child URL lines produced by non-standard CDNs.
  2. **CODECS attribute injection**: Injects `CODECS="avc1.640028,mp4a.40.2"` (or AV1/AAC) when absent, preventing Shaka from guessing MPEG-TS and throwing `Error 3018 (TRANSMUXING_FAILED)` on fragmented MP4 (`.m4s`) streams.
  3. **Path extension preservation**: Rewrites URLs to `/proxy/<filename.ext>?url=...` so Shaka's `NetworkingUtils.getExtension()` inspects the actual extension before the query parameter `?`.
  4. **Relative URL resolution**: Converts relative `#EXT-X-MEDIA` subtitle tracks, `#EXT-X-MAP` init segments, and media segment URLs into absolute proxied URLs.
  5. **MIME type sniffing & normalization**: Intercepts `video/iso.segment` and `application/octet-stream` responses from CDNs and sniffs first-byte magic signatures (`ftyp`, `styp`, `moof`, `moov`, `0x47`) to emit RFC-compliant `video/mp4` or `video/mp2t`.

### Stage 2: Routing Cache & Stream Probe
- **Files**: [`electron/stream-route-cache.cjs`](file:///e:/IDM/Aether%20Media%200.0.1/electron/stream-route-cache.cjs), [`electron/stream-probe.cjs`](file:///e:/IDM/Aether%20Media%200.0.1/electron/stream-probe.cjs)
- **Responsibilities**:
  1. **Key normalization**: Strips transient query tokens while unwrapping `/proxy` URLs to preserve stable cache hits.
  2. **LRU in-memory store**: Fast synchronous lookup with automatic eviction and debounced disk persistence (`userData/cache/stream-route-cache.json`).
  3. **Parallel probe racing**: Low-overhead `ffprobe` racing between direct and proxied endpoints with 6-second timeout guards.
  4. **MSE Compatibility Matrix**: Evaluates extracted video and audio codecs against the native MSE decoders in Chromium/CastLabs Electron.

### Tier 1: Shaka Player MSE (`@castlabs/electron`)
- **Runtime**: CastLabs Electron (`@castlabs/electron-releases@44.1.0+wvcus`)
- **Renderer Component**: [`renderer/app.tsx`](file:///e:/IDM/Aether%20Media%200.0.1/renderer/app.tsx)
- **Capabilities**:
  - Full hardware-accelerated playback for H.264, HEVC, AV1, VP9, AAC, Opus, FLAC, and MP3.
  - Prioritizes web-standard audio streams (`mp4a`, `opus`) in Shaka ABR configuration to prevent selecting un-decodable Dolby bitstreams.
  - Widevine L1 CDM verified via `components.whenReady()`.
  - ClearKey DRM injection via `streamDrmKeysRef`.
  - Native rendering of WebVTT and TTML subtitle tracks.

### Tier 2: FFmpeg Remux Pool (`/proxy-remux`)
- **Files**: [`electron/aether-electron-main.cjs`](file:///e:/IDM/Aether%20Media%200.0.1/electron/aether-electron-main.cjs)
- **Capabilities**:
  - Instant live remuxing for non-web-native containers (`.mkv`, `.avi`, `.wmv`) and audio formats unsupported by desktop Chromium MSE (`AC-3`, `E-AC-3 / DDP`, `DTS`, `TrueHD`, `MPEG-2 Audio / MP2`).
  - Lossless video copying (`-c:v copy`) preserving original resolution and HDR metadata at 0% transcoding overhead.
  - Real-time stereo AAC transcoding (`-c:a aac -b:a 192k -ac 2`) to ensure crystal-clear, non-silent audio on any desktop output.
  - Subtitle track extraction via `/proxy-remux-subtitle`.
  - Deferred HTTP headers: HTTP 200 is only dispatched after FFmpeg outputs its first valid media chunk, ensuring accurate error codes (502/504) on upstream failure.

---

## 4. Key Error Recovery Matrix

| Scenario | Symptom / Signal | Root Cause | Automated Resolution |
| :--- | :--- | :--- | :--- |
| **Missing CODECS in Master Playlist** | Shaka Error `3018 (TRANSMUXING_FAILED)` | Shaka assumes MPEG-TS when `CODECS` is absent, routing fMP4 segments to `MpegTsTransmuxer`. | Manifest rewriter injects compliant `CODECS="avc1...,mp4a..."` / `av01...`. |
| **Extension Lost Behind Query Param** | Shaka Error `3018` or `4000` | `NetworkingUtils.getExtension()` checks before `?` in `/proxy?url=...` and returns empty string. | Rewriter preserves filename in path: `/proxy/<file.m4s>?url=...`. |
| **Non-Standard CDN MIME Type** | Shaka Error `3018` / `3014` | CDN serves segments as `video/iso.segment` or `application/octet-stream`. | Proxy sniffs magic bytes (`ftyp`, `styp`, `moof`) and overrides to `video/mp4`. |
| **Glued Manifest Lines** | Shaka Error `4000 (HLS_INVALID_PLAYLIST_HIERARCHY)` | CDN concatenates `#EXT-X-STREAM-INF` and variant URL onto a single line without newline. | Manifest rewriter runs regex `splitGluedLines` prior to parsing. |
| **Unsupported Container / Audio Codec** | Shaka Error `4032 (CONTENT_UNSUPPORTED_BY_BROWSER)` | Platform MSE cannot decode AC-3, E-AC-3, DTS, Dolby TrueHD, MP2, or raw MKV. | Seamless engine fallback routes stream through `/proxy-remux`. |
| **Mid-Stream Codec Switch / DAI** | Shaka Error `4032` during active playback | Dynamic ad insertion switches from AVC to HEVC mid-stream on unsupported hardware. | Bypasses playback suppression, invalidates LRU route cache entry via IPC, and falls back to Tier 2 remux. |
| **Probe Timeout on Low Bandwidth** | ffprobe race exceeds 6s threshold | High latency or slow CDN response on initial probe. | Gracefully defaults to Tier 1 Shaka (`compatible: true, verdict: 'mse'`) without wasting CPU on remuxing. |

---

## 5. Operational Edge Cases & Monitoring Considerations

### 5.1 Mid-Stream Ad-Insertion & Dynamic Codec Switching (DAI)
- **Scenario**: Live television feeds and IPTV broadcasts frequently inject dynamic ad insertions (DAI) or change encoders mid-broadcast, switching codec profiles (e.g. from H.264/AVC to H.265/HEVC or altering audio configurations).
- **LRU Invalidation Guarantee**: The LRU route cache (`stream-route-cache.cjs`) caches the initial manifest probe verdict. When an incompatible codec is encountered mid-stream:
  1. Shaka Player fires Error `4032` (`CONTENT_UNSUPPORTED_BY_BROWSER`) or Category `4` (`MEDIA`).
  2. The Shaka error listener in [`renderer/app.tsx`](file:///e:/IDM/Aether%20Media%200.0.1/renderer/app.tsx) handles Error 4032 **prior** to the `readyState >= 3` active playback suppression guard, ensuring the mid-stream transition is never swallowed.
  3. The handler invokes IPC `invalidate-stream-route` to immediately evict the stale `'mse'` route decision from the LRU cache.
  4. Shaka is safely destroyed, and the player smoothly transitions to Tier 2 live remux via `/proxy-remux`.

### 5.2 Parallel FFprobe Racing Timeout Tuning
- **Scenario**: Under high-latency or low-bandwidth conditions, running parallel `ffprobe` operations (direct upstream vs. local proxy) might exceed the 6-second timeout threshold.
- **Graceful Tier 1 Defaulting**:
  1. `probeStreamParallel` enforces a tuned 6-second timeout guard.
  2. When the probe times out and returns `null`, `checkMseCompatibility(null)` deliberately emits `{ compatible: true, verdict: 'mse' }`.
  3. The streaming pipeline defaults to Tier 1 Shaka playback directly instead of assuming a premature Tier 2 failure, completely avoiding CPU-intensive FFmpeg remuxing for streams that are natively compatible with MSE.
  4. If and only if Shaka encounters an actual runtime decoding error (Error 4032) during playback will Tier 2 remux be engaged.

