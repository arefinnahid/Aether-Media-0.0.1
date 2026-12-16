// ═══════════════════════════════════════════════════════════════════════════════
// electron/local-media-demuxer.cjs — Production Local Media Demuxer & Fast-Playback Engine
// ═══════════════════════════════════════════════════════════════════════════════

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { spawn, exec } = require('child_process');

const { probeFile, killProcessTree } = require('../core/parser');
const TrackManager = require('../core/trackManager');
const { getFfmpegPath } = require('../core/ffmpegPaths');
const { globalLocalRouteCache } = require('./local-route-cache.cjs');
const { getPickerDefaultPath, recordPickerSelection } = require('./picker-paths.cjs');

// ─── Codec Whitelists & Playback Capability Tables ────────────────────────────
const extractedFontsCache = new Map();

function broadcastToRenderers(channel, data) {
  try {
    const { BrowserWindow } = require('electron');
    if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
      const windows = BrowserWindow.getAllWindows();
      for (const win of windows) {
        if (win && !win.isDestroyed() && win.webContents) {
          win.webContents.send(channel, data);
        }
      }
    }
  } catch {}
}

const NATIVE_CONTAINERS = new Set(['mp4', 'mov', 'webm', 'm4v', 'mkv', 'mk3d', 'mka']);

const NATIVE_VIDEO_CODECS = new Set([
  'h264', 'avc', 'avc1', 'avc3',
  'hevc', 'h265', 'hev1', 'hvc1',
  'vp9', 'vp09',
  'vp8', 'vp08',
  'av1', 'av01'
]);

const NATIVE_AUDIO_CODECS = new Set([
  'aac', 'mp4a',
  'opus',
  'flac',
  'mp3', 'mp3float',
  'pcm_s16le',
  'vorbis'
]);

const HIGH_RES_UNSUPPORTED_AUDIO_CODECS = new Set([
  'ac3', 'ac-3',
  'eac3', 'ec-3',
  'mp2', 'mp2float',
  'dts', 'dca', 'dts-hd', 'dtshd', 'dtsx', 'dtse',
  'truehd',
  'cook',
  'wmav1', 'wmav2', 'wmavoice', 'wmapro', 'wmalossless', 'wma',
  'adpcm_ms', 'adpcm_ima_wav',
  'pcm_dvd', 'pcm_bluray',
  'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_u8', 'pcm_s24be', 'pcm_s16be',
  'alac',
  'speex',
  'amr', 'amr-nb', 'amr-wb'
]);

// ─── Path & Storage Helpers ───────────────────────────────────────────────────

function getBaseTempDir() {
  try {
    const electron = require('electron');
    const app = electron.app || (electron.remote && electron.remote.app);
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('temp'), 'aether-demux');
    }
  } catch {
    // Non-electron context
  }
  return path.join(os.tmpdir(), 'aether-demux');
}

function getFileHash(filePath) {
  const resolved = path.resolve(String(filePath || ''));
  let statsPart = '0:0';
  try {
    if (fs.existsSync(resolved)) {
      const s = fs.statSync(resolved);
      statsPart = `${s.size}:${Math.round(s.mtimeMs)}`;
    }
  } catch { }
  return crypto.createHash('sha256').update(`${resolved}:${statsPart}`).digest('hex').slice(0, 16);
}

function isLocalFilesystemPath(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return false;
  if (value.startsWith('file://')) return true;
  if (/^[a-zA-Z]:[\\\/]/.test(value)) return true;
  if (value.startsWith('/')) return true;
  return false;
}

function normalizeLocalPath(filePath) {
  const value = String(filePath || '').trim();
  if (!isLocalFilesystemPath(value)) {
    throw new Error('Demuxer integration only accepts local filesystem paths');
  }

  if (value.startsWith('file://')) {
    return decodeURIComponent(value.replace(/^file:\/\//i, '').replace(/^\/+([a-zA-Z]:)/, '$1'));
  }

  return path.resolve(value);
}

// ─── Three-Tier Decision Engine ───────────────────────────────────────────────

/**
 * Evaluates probed stream metadata against native CastLabs Electron decoders.
 * Returns:
 *   verdict: 'DIRECT_PLAY' | 'LOSSLESS_REMUX' | 'TRANSCODE'
 *   mode: 'direct' | 'copy' | 'split' | 'transcode'
 *   reasons: string[]
 */
function evaluatePlaybackTier(analysis, currentSelection) {
  const result = {
    verdict: 'DIRECT_PLAY',
    mode: 'direct',
    reasons: [],
    videoNeedsTranscode: false,
    audioNeedsTranscode: false,
    videoCodec: null,
    audioCodec: null,
    container: 'unknown',
    canPlayDirect: false,
    colorMetadata: {}
  };

  if (!analysis?.streams) {
    result.verdict = 'LOSSLESS_REMUX';
    result.mode = 'copy';
    result.reasons.push('No stream analysis available; falling back to Tier 2 lossless remux');
    return result;
  }

  const filePath = String(analysis.file || '');
  const ext = path.extname(filePath).replace(/^\./, '').toLowerCase();
  result.container = ext || (analysis.format?.format_name || '').toLowerCase();

  const isNativeContainer = NATIVE_CONTAINERS.has(ext);

  // Video track analysis
  const videoStreams = analysis.streams.video || [];
  const videoIndex = currentSelection?.video;
  let selectedVideoTrack = null;

  if (videoIndex != null) {
    selectedVideoTrack = videoStreams.find((t) => Number(t.index) === Number(videoIndex)) || videoStreams[0];
  } else if (videoStreams.length > 0) {
    selectedVideoTrack = videoStreams[0];
  }

  if (selectedVideoTrack) {
    const vCodec = String(selectedVideoTrack.codec || '').toLowerCase();
    result.videoCodec = vCodec;
    result.colorMetadata = {
      colorSpace: selectedVideoTrack.colorSpace,
      colorTransfer: selectedVideoTrack.colorTransfer,
      colorPrimaries: selectedVideoTrack.colorPrimaries,
      colorRange: selectedVideoTrack.colorRange,
      matrixCoefficients: selectedVideoTrack.matrixCoefficients,
      hdr: selectedVideoTrack.hdr
    };

    const isNativeVideo = NATIVE_VIDEO_CODECS.has(vCodec) ||
      Array.from(NATIVE_VIDEO_CODECS).some((n) => vCodec.startsWith(n));

    if (!isNativeVideo && vCodec && vCodec !== 'unknown') {
      result.videoNeedsTranscode = true;
      result.reasons.push(`Video codec '${vCodec}' requires Tier 3 transcode`);
    }

    // Check for Dolby Vision Profile 7 dual-layer (EL)
    const dvConfig = selectedVideoTrack.hdr?.dolbyVision;
    const isDvProfile7 = dvConfig && (Number(dvConfig.dvProfile) === 7 || dvConfig.elPresent === 1);
    if (isDvProfile7) {
      result.isDvProfile7Fallback = true;
      result.reasons.push('Dolby Vision Profile 7 dual-layer detected: falling back to HDR10 Base Layer (BL) to prevent purple/green tint distortion');
    }
  }

  // Audio track analysis
  const audioStreams = analysis.streams.audio || [];
  const audioIndex = currentSelection?.audio;
  let selectedAudioTrack = null;

  if (audioIndex != null) {
    selectedAudioTrack = audioStreams.find((t) => Number(t.index) === Number(audioIndex)) || audioStreams[0];
  } else if (audioStreams.length > 0) {
    selectedAudioTrack = audioStreams[0];
  }

  const hasMultipleAudioTracks = audioStreams.length > 1;
  const isDefaultAudioSelected = !selectedAudioTrack || audioStreams.length <= 1 ||
    Number(selectedAudioTrack.index) === Number(audioStreams[0].index);

  if (selectedAudioTrack) {
    const aCodec = String(selectedAudioTrack.codec || '').toLowerCase();
    result.audioCodec = aCodec;

    const isNativeAudio = NATIVE_AUDIO_CODECS.has(aCodec) ||
      Array.from(NATIVE_AUDIO_CODECS).some((n) => aCodec.startsWith(n));

    const isHighResUnsupported = HIGH_RES_UNSUPPORTED_AUDIO_CODECS.has(aCodec) ||
      Array.from(HIGH_RES_UNSUPPORTED_AUDIO_CODECS).some((u) => aCodec.startsWith(u));

    if (isHighResUnsupported || (!isNativeAudio && aCodec && aCodec !== 'unknown')) {
      result.audioNeedsTranscode = true;
      result.reasons.push(`Audio codec '${aCodec}' requires audio transcode or split proxy`);
    } else if (!isDefaultAudioSelected) {
      // Multiple audio tracks where secondary is selected requires split proxy or remux
      result.reasons.push(`Selected secondary audio track ${selectedAudioTrack.index}`);
    }
  }

  // ── Determine Tier ──
  // Tier 3: Non-native video codec
  if (result.videoNeedsTranscode) {
    result.verdict = 'TRANSCODE';
    result.mode = 'transcode';
    return result;
  }

  // Tier 1: Direct Play
  // Must be native container (MP4, MOV, WebM, M4V), native video, native audio, single audio, and NOT dual-layer DV Profile 7
  if (
    isNativeContainer &&
    !result.videoNeedsTranscode &&
    !result.audioNeedsTranscode &&
    (!hasMultipleAudioTracks || isDefaultAudioSelected) &&
    !result.isDvProfile7Fallback
  ) {
    result.verdict = 'DIRECT_PLAY';
    result.mode = 'direct';
    result.canPlayDirect = true;
    return result;
  }

  // Tier 2: Instant Lossless Remux / Split Mode
  // Non-web container (MKV, AVI, TS, WMV) with native video OR non-native audio / secondary audio
  result.verdict = 'LOSSLESS_REMUX';
  if (!result.videoNeedsTranscode && result.audioNeedsTranscode && isNativeContainer) {
    result.mode = 'split'; // Virtual WAV Proxy
  } else {
    result.mode = 'copy'; // Lossless remux to fMP4
  }

  return result;
}

// ─── Session-Aware Local Media Demuxer Class ──────────────────────────────────

class LocalMediaDemuxerSession {
  constructor(sessionId = 'default', options = {}) {
    this.sessionId = sessionId;
    this.filePath = '';
    this.fileHash = '';
    this.analysis = null;
    this.trackManager = new TrackManager([]);
    this.sessionTempDir = '';
    this.activeFfmpegProcess = null;
    this.activeTempOutputPath = '';
    this.remuxCache = new Map();
    this.inFlightSubtitles = new Map();
    this.proxyOriginResolver = options.getMediaProxyOrigin || null;
    this.localUrlResolver = options.localUrlResolver || null;
    this.pathAccessGuard = options.pathAccessGuard || null;
  }

  setProxyOriginResolver(resolver) {
    this.proxyOriginResolver = resolver;
  }

  setLocalUrlResolver(resolver) {
    this.localUrlResolver = resolver;
  }

  setPathAccessGuard(guard) {
    this.pathAccessGuard = guard;
  }

  toPlayableLocalUrl(targetPath) {
    const resolved = path.resolve(String(targetPath || ''));
    if (this.pathAccessGuard && typeof this.pathAccessGuard.authorizeFile === 'function') {
      this.pathAccessGuard.authorizeFile(resolved);
    }
    if (typeof this.localUrlResolver === 'function') {
      try {
        const localUrl = this.localUrlResolver(resolved);
        if (localUrl) return localUrl;
      } catch { }
    }
    return pathToFileURL(resolved).href;
  }

  toLocalAudioProxyUrl(proxyOrigin, resolvedFile, duration, audioIndex) {
    const proxyUrl = new URL(`${proxyOrigin}/local-audio.wav`);
    proxyUrl.searchParams.set('file', resolvedFile);
    proxyUrl.searchParams.set('duration', duration.toString());
    if (audioIndex != null) proxyUrl.searchParams.set('aindex', String(audioIndex));
    const token = this.pathAccessGuard?.getMediaAccessToken?.();
    if (token) proxyUrl.searchParams.set('token', token);
    return proxyUrl;
  }

  getProxyOrigin() {
    if (typeof this.proxyOriginResolver === 'function') {
      try {
        const origin = this.proxyOriginResolver();
        if (origin) return String(origin).replace(/\/+$/, '');
      } catch { }
    }
    return '';
  }

  ensureTempDir(filePath) {
    const hash = getFileHash(filePath || this.filePath || this.sessionId);
    const dir = path.join(getBaseTempDir(), hash);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.pathAccessGuard?.authorizeDirectory?.(dir, { outputDir: true });
    this.sessionTempDir = dir;
    return dir;
  }

  async terminateActiveProcesses() {
    if (this.activeFfmpegProcess) {
      const child = this.activeFfmpegProcess;
      this.activeFfmpegProcess = null;
      if (!child.killed && child.exitCode === null) {
        await killProcessTree(child);
      }
    }
  }

  clearTempOutputs({ keepActive = false } = {}) {
    this.terminateActiveProcesses().catch(() => {});

    if (!this.sessionTempDir || !fs.existsSync(this.sessionTempDir)) {
      return { ok: true, tempDir: this.sessionTempDir, activeTempOutputPath: '' };
    }

    const keepPaths = new Set();
    if (keepActive && this.activeTempOutputPath) {
      keepPaths.add(path.resolve(this.activeTempOutputPath));
      for (const p of this.remuxCache.values()) {
        if (p && fs.existsSync(p)) keepPaths.add(path.resolve(p));
      }
    }

    try {
      const entries = fs.readdirSync(this.sessionTempDir);
      for (const entry of entries) {
        const abs = path.join(this.sessionTempDir, entry);
        if (keepActive && (entry.startsWith('sub_') || entry.startsWith('font_') || /\.(ttf|otf|woff|woff2|ass|ssa|srt|vtt)$/i.test(entry))) {
          continue;
        }
        if (keepPaths.has(path.resolve(abs))) continue;
        try {
          const stat = fs.statSync(abs);
          if (stat.isFile()) fs.unlinkSync(abs);
        } catch { }
      }
    } catch { }

    if (!keepActive) {
      this.activeTempOutputPath = '';
      this.remuxCache.clear();
      try {
        globalLocalRouteCache.flush();
      } catch { }
      try {
        fs.rmSync(this.sessionTempDir, { recursive: true, force: true });
      } catch { }
    }

    return { ok: true, tempDir: this.sessionTempDir, activeTempOutputPath: this.activeTempOutputPath };
  }

  async analyze(filePath, options = {}) {
    const resolvedPath = normalizeLocalPath(filePath);

    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Local file does not exist: ${resolvedPath}`);
    }

    // Terminate existing processes on new media load
    if (this.filePath && path.resolve(this.filePath) !== path.resolve(resolvedPath)) {
      await this.terminateActiveProcesses();
      this.clearTempOutputs({ keepActive: false });
    }

    this.filePath = resolvedPath;
    this.fileHash = getFileHash(resolvedPath);
    this.ensureTempDir(resolvedPath);

    // ── Check Persistent Route Cache first (ignore any invalid/timed-out entries) ──
    const cachedDecision = globalLocalRouteCache.get(resolvedPath);
    let analysis = null;

    if (cachedDecision && cachedDecision.analysis && !cachedDecision.analysis.timedOut) {
      analysis = cachedDecision.analysis;
      console.log('[DEMUX][CACHE-HIT] Loaded stream metadata from route cache for:', resolvedPath);
    } else {
      // Inspection with depth limits and 15.0s timeout guard to accommodate Windows AV / UPX unpack
      analysis = await probeFile(resolvedPath, { timeoutMs: 15000, analyzeDuration: '2000000', probeSize: '2000000' });
    }

    this.analysis = analysis;
    this.applyPreferredDefaults(analysis, options?.preferredAudioLang);

    // Compute route decision and persist to cache ONLY if probe succeeded without timeout
    const current = this.trackManager.getCurrentSelection();
    const tierResult = evaluatePlaybackTier(analysis, current);

    if (analysis && !analysis.timedOut) {
      globalLocalRouteCache.set(resolvedPath, {
        analysis,
        tierResult,
        verdict: tierResult.verdict,
        mode: tierResult.mode,
        colorMetadata: tierResult.colorMetadata
      });
    }

    // Silently pre-extract all embedded text subtitle streams in the background
    this.extractAllSubtitlesInBackground();

    return {
      file: resolvedPath,
      tracks: this.getStructuredTracks(),
      chapters: analysis.chapters || [],
      spherical: analysis.spherical || null,
      commands: analysis.commands,
      tierResult
    };
  }

  /**
   * Silently extract all embedded text subtitle tracks in the background
   * so they are pre-cached on disk and in the renderer before user selects them.
   */
  extractAllSubtitlesInBackground() {
    if (!this.analysis || !this.filePath) return;
    const subtitleTracks = this.analysis.streams?.subtitle || [];
    if (subtitleTracks.length === 0) return;

    const currentHash = this.fileHash;
    const currentPath = this.filePath;

    (async () => {
      for (const track of subtitleTracks) {
        if (this.fileHash !== currentHash || this.filePath !== currentPath) break;
        const subIndex = Number(track.index);
        const codec = String(track.codec || '').toLowerCase();
        if (['hdmv_pgs_subtitle', 'pgs', 'dvd_subtitle', 'dvdsub', 'xsub', 'vobsub'].includes(codec)) {
          continue; // Image-based subtitles don't use text extraction
        }

        try {
          await this.getSubtitles(subIndex);
        } catch (err) {
          console.warn(`[DEMUX-SUB] Pre-extraction error for track ${subIndex}:`, err?.message || err);
        }
      }
    })().catch(() => {});
  }

  applyPreferredDefaults(analysis, preferredAudioLang) {
    const tracks = analysis?.allStreams || [];
    this.trackManager.setTracks(tracks);

    const targetAudioLang = preferredAudioLang || 'media';
    const preferredVideo = this._getPreferredTrackIndex(analysis?.streams?.video || []);
    const preferredAudio = this._getPreferredTrackIndex(analysis?.streams?.audio || [], targetAudioLang);

    const subtitleTracks = analysis?.streams?.subtitle || [];
    // Prefer non-forced subtitle track if available, so users get full dialogue subtitles instead of empty forced tracks
    const nonForcedSubs = subtitleTracks.filter((t) => {
      const isForced = Number(t?.disposition?.forced || 0) === 1 || /forced/i.test(String(t?.title || ''));
      return !isForced;
    });
    if (preferredVideo != null) this.trackManager.selectTrack('video', preferredVideo);
    if (preferredAudio != null) this.trackManager.selectTrack('audio', preferredAudio);
    // Subtitles start disabled by default on initial file load
    this.trackManager.disableTrack('subtitle');
  }

  _getPreferredTrackIndex(tracks, preferredLang) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    if (preferredLang && preferredLang !== 'media') {
      let targetLang = preferredLang;
      if (targetLang === 'system') {
        try {
          const electronApp = require('electron').app;
          const locale = (electronApp && electronApp.getLocale && electronApp.getLocale()) || 'en';
          targetLang = locale.split(/[-_]/)[0].toLowerCase();
        } catch {
          targetLang = 'en';
        }
      }
      const cleanPref = String(targetLang).toLowerCase().trim().split(/[-_]/)[0];
      const matched = tracks.find((t) => {
        const l = String(t.language || '').toLowerCase().trim().split(/[-_]/)[0];
        const title = String(t.title || '').toLowerCase().trim();
        if (cleanPref === 'en' && (['eng', 'en', 'english'].includes(l) || title.includes('english') || title.includes('[eng]'))) return true;
        if (cleanPref === 'hi' && (['hin', 'hi', 'hindi'].includes(l) || title.includes('hindi') || title.includes('[hin]'))) return true;
        if ((cleanPref === 'bn' || cleanPref === 'ben') && (['ben', 'bn', 'bangla', 'bengali'].includes(l) || title.includes('bangla') || title.includes('bengali'))) return true;
        if (cleanPref === 'ja' && (['jpn', 'ja', 'japanese'].includes(l) || title.includes('japanese') || title.includes('[jpn]'))) return true;
        if (cleanPref === 'es' && (['spa', 'es', 'spanish'].includes(l) || title.includes('spanish'))) return true;
        if (cleanPref === 'fr' && (['fre', 'fra', 'fr', 'french'].includes(l) || title.includes('french'))) return true;
        if (cleanPref === 'de' && (['ger', 'deu', 'de', 'german'].includes(l) || title.includes('german'))) return true;
        if (cleanPref === 'ko' && (['kor', 'ko', 'korean'].includes(l) || title.includes('korean'))) return true;
        if (cleanPref === 'zh' && (['chi', 'zho', 'zh', 'chinese'].includes(l) || title.includes('chinese'))) return true;
        if (cleanPref === 'pt' && (['por', 'pt', 'portuguese'].includes(l) || title.includes('portuguese'))) return true;
        if (cleanPref === 'ru' && (['rus', 'ru', 'russian'].includes(l) || title.includes('russian'))) return true;
        if (cleanPref === 'ar' && (['ara', 'ar', 'arabic'].includes(l) || title.includes('arabic'))) return true;
        if ((cleanPref === 'fil' || cleanPref === 'tl') && (['fil', 'tgl', 'tl', 'filipino', 'tagalog'].includes(l) || title.includes('filipino') || title.includes('tagalog'))) return true;
        return l === cleanPref;
      });
      if (matched) return Number(matched.index);
    }
    const preferred = tracks.find((track) => Number(track?.disposition?.default || 0) === 1);
    return Number((preferred || tracks[0]).index);
  }

  getStructuredTracks() {
    if (!this.analysis || !this.filePath) {
      throw new Error('No local file has been analyzed yet');
    }
    return {
      video: this.analysis.streams.video || [],
      audio: this.analysis.streams.audio || [],
      subtitles: this.analysis.streams.subtitle || [],
      current: this.trackManager.getCurrentSelection()
    };
  }

  setActiveTracks({ audioIndex, subtitleIndex, videoIndex } = {}) {
    if (!this.analysis) throw new Error('No local file has been analyzed yet');

    if (videoIndex !== undefined) {
      if (videoIndex == null) this.trackManager.disableTrack('video');
      else this.trackManager.selectTrack('video', videoIndex);
    }
    if (audioIndex !== undefined) {
      if (audioIndex == null) this.trackManager.disableTrack('audio');
      else this.trackManager.selectTrack('audio', audioIndex);
    }
    if (subtitleIndex !== undefined) {
      if (subtitleIndex == null) this.trackManager.disableTrack('subtitle');
      else this.trackManager.selectTrack('subtitle', subtitleIndex);
    }

    return this.getStructuredTracks();
  }

  getRemuxCacheKey(filePath, currentSelection, mode) {
    const v = currentSelection?.video == null ? 'none' : Number(currentSelection.video);
    const a = currentSelection?.audio == null ? 'none' : Number(currentSelection.audio);
    return `${filePath}::v=${v}::a=${a}::${mode}`;
  }

  /**
   * Fast playback router & remuxer implementing Tier 1, Tier 2, and Tier 3.
   * Always remuxes the complete timeline from 0 to preserve full duration and accurate seeking.
   */
  async remuxForPlayback({ filePath, time } = {}) {
    const resolvedFile = normalizeLocalPath(filePath || this.filePath);

    if (!this.analysis || this.filePath !== resolvedFile) {
      await this.analyze(resolvedFile);
    }

    const current = this.trackManager.getCurrentSelection();
    const videoIndex = current.video;
    const audioIndex = current.audio;

    if (videoIndex == null) {
      throw new Error('No active video track is selected');
    }

    const requestedResumeTime = Number.isFinite(Number(time)) && Number(time) > 0 ? Number(time) : 0;
    const tierDecision = evaluatePlaybackTier(this.analysis, current);

    console.log('[DEMUX][ROUTING]', {
      verdict: tierDecision.verdict,
      mode: tierDecision.mode,
      videoCodec: tierDecision.videoCodec,
      audioCodec: tierDecision.audioCodec,
      requestedResumeTime,
      isDvProfile7Fallback: tierDecision.isDvProfile7Fallback,
      reasons: tierDecision.reasons
    });

    // ══════════════════════════════════════════════════════════════════════════
    // TIER 1: DIRECT PLAY (HTML5 / MSE)
    // Instant direct serving via file:// URL with zero remuxing or encoding
    // ══════════════════════════════════════════════════════════════════════════
    if (tierDecision.verdict === 'DIRECT_PLAY') {
      return {
        filePath: resolvedFile,
        outputPath: resolvedFile,
        url: this.toPlayableLocalUrl(resolvedFile),
        audioUrl: null,
        current,
        startedAt: requestedResumeTime,
        cached: true,
        command: null,
        mode: 'direct',
        verdict: 'DIRECT_PLAY'
      };
    }

    // ══════════════════════════════════════════════════════════════════════════
    // Check Cache for Existing Remux / Transcode Output
    // ══════════════════════════════════════════════════════════════════════════
    const cacheKey = this.getRemuxCacheKey(resolvedFile, current, tierDecision.mode);
    const cachedOutput = this.remuxCache.get(cacheKey);

    if (cachedOutput && fs.existsSync(cachedOutput)) {
      this.activeTempOutputPath = cachedOutput;
      return {
        filePath: resolvedFile,
        outputPath: cachedOutput,
        url: this.toPlayableLocalUrl(cachedOutput),
        audioUrl: null,
        current,
        startedAt: requestedResumeTime,
        cached: true,
        command: null,
        mode: tierDecision.mode,
        verdict: tierDecision.verdict
      };
    }

    // ══════════════════════════════════════════════════════════════════════════
    // TIER 2 (SPLIT MODE): Virtual WAV Proxy
    // Used when video is native container/codec but audio is unsupported high-res
    // ══════════════════════════════════════════════════════════════════════════
    if (tierDecision.mode === 'split') {
      const duration = Number.parseFloat(this.analysis?.format?.duration || '0');
      const proxyOrigin = this.getProxyOrigin();

      if (duration > 0 && proxyOrigin) {
        const proxyUrl = this.toLocalAudioProxyUrl(proxyOrigin, resolvedFile, duration, audioIndex);

        console.log('[DEMUX][SPLIT] Serving Virtual WAV Audio Proxy:', proxyUrl.href);
        return {
          filePath: resolvedFile,
          outputPath: resolvedFile,
          url: this.toPlayableLocalUrl(resolvedFile),
          audioUrl: proxyUrl.href,
          current,
          startedAt: requestedResumeTime,
          cached: false,
          mode: 'split',
          verdict: 'LOSSLESS_REMUX',
          command: 'Virtual WAV Audio Proxy'
        };
      }
    }

    // ══════════════════════════════════════════════════════════════════════════
    // TIER 2 (LOSSLESS REMUX) or TIER 3 (TRANSCODE FALLBACK)
    // ══════════════════════════════════════════════════════════════════════════
    await this.terminateActiveProcesses();

    const tempDir = this.ensureTempDir(resolvedFile);
    const outputFilename = `remux_${tierDecision.mode}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`;
    const outputPath = path.join(tempDir, outputFilename);

    const isTranscode = tierDecision.verdict === 'TRANSCODE';
    const ffmpegPath = getFfmpegPath();

    const args = [
      '-y',
      '-i', resolvedFile,
      '-map', `0:${videoIndex}`,
      ...(audioIndex != null ? ['-map', `0:${audioIndex}`] : [])
    ];

    // Video processing
    if (isTranscode) {
      args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'fastdecode', '-crf', '18');

      // Forward color space parameters to preserve HDR10/HLG/SDR without clipping
      const colorMeta = tierDecision.colorMetadata || {};
      if (colorMeta.colorPrimaries) args.push('-color_primaries', String(colorMeta.colorPrimaries));
      if (colorMeta.colorTransfer) args.push('-color_trc', String(colorMeta.colorTransfer));
      if (colorMeta.matrixCoefficients) args.push('-colorspace', String(colorMeta.matrixCoefficients));
      if (colorMeta.colorRange) args.push('-color_range', String(colorMeta.colorRange));
    } else {
      // Tier 2 Lossless copy
      args.push('-c:v', 'copy');

      // Dolby Vision Profile 7 dual-layer (EL) fallback:
      // Strip Enhancement Layer / RPU bitstream NAL units to prevent purple/green tint distortion
      if (tierDecision.isDvProfile7Fallback) {
        args.push('-bsf:v', 'hevc_mp4toannexb');
      }
    }

    // Audio processing: 2-channel downmixing (-ac 2) and high-bitrate AAC (320k) to prevent uncompressed PCM buffer growth
    if (tierDecision.audioNeedsTranscode || isTranscode) {
      args.push('-c:a', 'aac', '-b:a', '320k', '-ac', '2');
    } else {
      args.push('-c:a', 'copy');
    }

    // Fragmented MP4 flags for instant playback (< 150ms start)
    args.push(
      '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      outputPath
    );

    console.log(`[DEMUX][${tierDecision.verdict}] Spawning FFmpeg:`, args.join(' '));

    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        detached: process.platform !== 'win32'
      });
      this.activeFfmpegProcess = child;

      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', (err) => {
        this.activeFfmpegProcess = null;
        reject(err);
      });
      child.on('close', (code) => {
        this.activeFfmpegProcess = null;
        if (code !== 0) {
          reject(new Error(`FFmpeg exited with code ${code}\n${stderr}`));
          return;
        }
        resolve();
      });
    });

    this.activeTempOutputPath = outputPath;
    this.remuxCache.set(cacheKey, outputPath);

    return {
      filePath: resolvedFile,
      outputPath,
      url: this.toPlayableLocalUrl(outputPath),
      audioUrl: null,
      current,
      startedAt: requestedResumeTime,
      cached: false,
      mode: tierDecision.mode,
      verdict: tierDecision.verdict,
      command: `ffmpeg -> ${outputPath}`
    };
  }

  /**
   * Direct-to-Disk Subtitle Streaming
   * Streams subtitle output from FFmpeg straight to disk to prevent V8 memory exhaustion.
   */
  async getSubtitles(explicitIndex = null) {
    if (!this.analysis || !this.filePath) {
      throw new Error('No local file has been analyzed yet');
    }

    const current = this.trackManager.getCurrentSelection();
    const subtitleIndex = explicitIndex != null ? Number(explicitIndex) : current.subtitle;

    if (subtitleIndex == null) {
      return { supported: true, subtitleIndex: null, format: null, codec: null, url: '', text: '' };
    }

    const subtitleTrack = (this.analysis.streams.subtitle || []).find(
      (track) => Number(track.index) === Number(subtitleIndex)
    );

    if (!subtitleTrack) {
      return { supported: false, subtitleIndex, reason: 'Selected subtitle track was not found' };
    }

    const codec = String(subtitleTrack.codec || '').toLowerCase();
    if (['hdmv_pgs_subtitle', 'pgs', 'dvd_subtitle', 'dvdsub', 'xsub', 'vobsub'].includes(codec)) {
      return {
        supported: true,
        isImageBased: true,
        renderMode: 'canvas_overlay',
        requiresImageSequence: true,
        subtitleIndex,
        codec,
        format: 'image',
        text: '',
        reason: `${codec.toUpperCase()} is an image-based subtitle stream requiring canvas/WebGL overlay rendering`,
        title: subtitleTrack.title || '',
        language: subtitleTrack.language || 'und'
      };
    }

    let format = 'srt';
    if (codec === 'webvtt' || codec === 'mov_text') format = 'vtt';
    if (codec === 'ass' || codec === 'ssa') format = 'ass';

    let ffFormat = 'srt';
    if (format === 'vtt') ffFormat = 'webvtt';
    else if (format === 'ass') ffFormat = 'ass';

    const tempDir = this.ensureTempDir(this.filePath);
    const subFilename = `sub_${this.fileHash}_${subtitleIndex}.${format}`;
    const subFilePath = path.join(tempDir, subFilename);

    // Fast path 1: if full subtitle track was already extracted and is valid, return instantly
    if (fs.existsSync(subFilePath)) {
      try {
        const stat = fs.statSync(subFilePath);
        if (stat.size > 0) {
          const cachedText = fs.readFileSync(subFilePath, 'utf8');
          if (cachedText && cachedText.trim().length > 0) {
            return {
              supported: true,
              subtitleIndex,
              codec,
              format,
              filePath: subFilePath,
              url: this.toPlayableLocalUrl(subFilePath),
              text: cachedText,
              title: subtitleTrack.title || '',
              language: subtitleTrack.language || 'und',
              isPreview: false
            };
          }
        }
        // If file is 0 bytes or empty, delete it so it can be extracted cleanly
        try { fs.unlinkSync(subFilePath); } catch { }
      } catch { }
    }

    const previewFilename = `sub_${this.fileHash}_${subtitleIndex}_preview.${format}`;
    const previewFilePath = path.join(tempDir, previewFilename);

    const ffmpegPath = getFfmpegPath();
    const isCopyable = (format === 'ass' && (codec === 'ass' || codec === 'ssa')) ||
                       (format === 'srt' && (codec === 'subrip' || codec === 'srt'));
    const copyArgs = isCopyable ? ['-c:s', 'copy'] : [];

    // Helper for full background extraction writing to a safe .tmp file
    const triggerFullExtraction = () => {
      const subTmpPath = `${subFilePath}.tmp_${Date.now()}`;
      const fullPromise = (async () => {
        try {
          try {
            if (!fs.existsSync(tempDir)) {
              fs.mkdirSync(tempDir, { recursive: true });
            }
          } catch {}
          const fullArgs = [
            '-y',
            '-i', this.filePath,
            '-map', `0:${subtitleIndex}`,
            ...copyArgs,
            '-vn', '-an', '-dn',
            '-f', ffFormat,
            subTmpPath
          ];
          await new Promise((resolve, reject) => {
            const child = spawn(ffmpegPath, fullArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
            let stderr = '';
            child.stderr.on('data', (d) => { stderr += d.toString(); });
            child.on('error', reject);
            child.on('close', (code) => {
              if (code !== 0) reject(new Error(stderr || `code ${code}`));
              else resolve();
            });
          });
          if (fs.existsSync(subTmpPath) && fs.statSync(subTmpPath).size > 0) {
            fs.renameSync(subTmpPath, subFilePath);
            const fullText = fs.readFileSync(subFilePath, 'utf8');
            broadcastToRenderers('demux:subtitlesUpdated', {
              subtitleIndex,
              text: fullText,
              format,
              isAss: format === 'ass'
            });
            try { if (fs.existsSync(previewFilePath)) fs.unlinkSync(previewFilePath); } catch { }
          }
        } catch (fullErr) {
          console.error('[DEMUX-SUB] Full subtitle extraction error:', fullErr);
          try { if (fs.existsSync(subTmpPath)) fs.unlinkSync(subTmpPath); } catch { }
        } finally {
          this.inFlightSubtitles?.delete(subFilePath);
        }
      })();
      return fullPromise;
    };

    // Fast path 2: if preview subtitle already exists on disk, return it immediately and start background extraction
    if (fs.existsSync(previewFilePath)) {
      try {
        const pStat = fs.statSync(previewFilePath);
        if (pStat.size > 0) {
          const previewCachedText = fs.readFileSync(previewFilePath, 'utf8');
          if (previewCachedText && previewCachedText.trim().length > 0) {
            if (!this.inFlightSubtitles?.has(subFilePath)) {
              if (!this.inFlightSubtitles) this.inFlightSubtitles = new Map();
              this.inFlightSubtitles.set(subFilePath, triggerFullExtraction());
            }
            return {
              supported: true,
              subtitleIndex,
              codec,
              format,
              filePath: previewFilePath,
              url: this.toPlayableLocalUrl(previewFilePath),
              text: previewCachedText,
              title: subtitleTrack.title || '',
              language: subtitleTrack.language || 'und',
              isPreview: true
            };
          }
        }
      } catch { }
    }

    if (!this.inFlightSubtitles) {
      this.inFlightSubtitles = new Map();
    }
    if (this.inFlightSubtitles.has(subFilePath)) {
      return await this.inFlightSubtitles.get(subFilePath);
    }

    const extractionPromise = (async () => {
      // Fast preview extraction (first 3 minutes) so UI gets subtitles in ~2-4s
      let previewText = '';
      try {
        const previewArgs = [
          '-y',
          '-i', this.filePath,
          '-map', `0:${subtitleIndex}`,
          ...copyArgs,
          '-vn', '-an', '-dn',
          '-t', '180',
          '-f', ffFormat,
          previewFilePath
        ];
        await new Promise((resolve, reject) => {
          const child = spawn(ffmpegPath, previewArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
          let stderr = '';
          child.stderr.on('data', (d) => { stderr += d.toString(); });
          child.on('error', reject);
          child.on('close', (code) => {
            if (code !== 0) reject(new Error(stderr || `code ${code}`));
            else resolve();
          });
        });
        if (fs.existsSync(previewFilePath) && fs.statSync(previewFilePath).size > 0) {
          previewText = fs.readFileSync(previewFilePath, 'utf8');
        }
      } catch (previewErr) {
        console.warn('[DEMUX-SUB] Fast preview extraction skipped:', previewErr?.message);
      }

      // If preview succeeded, return preview immediately and continue full extraction in background
      if (previewText && previewText.trim().length > 0) {
        void triggerFullExtraction();
        return {
          supported: true,
          subtitleIndex,
          codec,
          format,
          filePath: previewFilePath,
          url: this.toPlayableLocalUrl(previewFilePath),
          text: previewText,
          title: subtitleTrack.title || '',
          language: subtitleTrack.language || 'und',
          isPreview: true
        };
      }

      // If preview was not available or failed, await full extraction
      await triggerFullExtraction();
      let textPreview = '';
      try {
        if (fs.existsSync(subFilePath)) {
          textPreview = fs.readFileSync(subFilePath, 'utf8');
        }
      } catch { }

      return {
        supported: true,
        subtitleIndex,
        codec,
        format,
        filePath: subFilePath,
        url: this.toPlayableLocalUrl(subFilePath),
        text: textPreview,
        title: subtitleTrack.title || '',
        language: subtitleTrack.language || 'und',
        isPreview: false
      };
    })();

    this.inFlightSubtitles.set(subFilePath, extractionPromise);
    return await extractionPromise;
  }

  getCurrentFilePath() {
    return this.filePath || '';
  }
}

// ─── Local Media Demuxer Manager (Multi-Session Controller) ───────────────────

class LocalMediaDemuxer {
  constructor() {
    this.sessions = new Map();
    this.localUrlResolver = null;
    this.pathAccessGuard = null;
    this.defaultSession = new LocalMediaDemuxerSession('default');
    this.sessions.set('default', this.defaultSession);
  }

  setLocalUrlResolver(resolver) {
    this.localUrlResolver = resolver;
    for (const session of this.sessions.values()) {
      session.setLocalUrlResolver(resolver);
    }
  }

  setPathAccessGuard(guard) {
    this.pathAccessGuard = guard;
    for (const session of this.sessions.values()) {
      session.setPathAccessGuard(guard);
    }
  }

  getSession(sessionId = 'default') {
    if (!this.sessions.has(sessionId)) {
      const session = new LocalMediaDemuxerSession(sessionId, {
        getMediaProxyOrigin: () => this.defaultSession.getProxyOrigin(),
        localUrlResolver: this.localUrlResolver,
        pathAccessGuard: this.pathAccessGuard
      });
      this.sessions.set(sessionId, session);
    }
    return this.sessions.get(sessionId);
  }

  async closeSession(sessionId) {
    if (this.sessions.has(sessionId)) {
      const session = this.sessions.get(sessionId);
      await session.terminateActiveProcesses();
      session.clearTempOutputs({ keepActive: false });
      this.sessions.delete(sessionId);
    }
  }

  async cleanupAll() {
    for (const session of this.sessions.values()) {
      await session.terminateActiveProcesses();
      session.clearTempOutputs({ keepActive: false });
    }
    globalLocalRouteCache.flush();
  }
}

const demuxerManager = new LocalMediaDemuxer();

// ─── Default Singleton Integration API ────────────────────────────────────────

const demuxerIntegration = {
  getSession: (sessionId = 'default') => demuxerManager.getSession(sessionId),
  analyze: (filePath, options) => demuxerManager.defaultSession.analyze(filePath, options),
  getTracks: () => demuxerManager.defaultSession.getStructuredTracks(),
  getChapters: () => (demuxerManager.defaultSession.analysis?.chapters || []),
  setActiveTracks: (payload) => demuxerManager.defaultSession.setActiveTracks(payload),
  remuxForPlayback: (payload) => demuxerManager.defaultSession.remuxForPlayback(payload),
  getSubtitles: (idx) => demuxerManager.defaultSession.getSubtitles(idx),
  getCurrentFilePath: () => demuxerManager.defaultSession.getCurrentFilePath(),
  clearTempOutputs: (options) => demuxerManager.defaultSession.clearTempOutputs(options),
  analyzePlayability: (analysis, current) => evaluatePlaybackTier(analysis, current),
  setProxyOriginResolver: (fn) => demuxerManager.defaultSession.setProxyOriginResolver(fn),
  setLocalUrlResolver: (fn) => demuxerManager.setLocalUrlResolver(fn),
  setPathAccessGuard: (guard) => demuxerManager.setPathAccessGuard(guard),
  terminateActiveProcesses: () => demuxerManager.defaultSession.terminateActiveProcesses()
};

// ─── Local Video IPC Helpers Registration ─────────────────────────────────────

const registeredDemuxerIpc = new WeakSet();

function createLocalVideoHelpers(deps) {
  const { path: pPath, fs: pFs, dialog, app, getFfmpegPath: _getFfmpegPath, pathAccessGuard: depsGuard } = deps;

  const registerLocalVideoHandlers = ({
    ipcMain,
    win,
    getWin,
    toLocalMediaUrl,
    parseSingleEntryMediaPlaylist,
    isLocalMediaPath,
    mapDemuxTracksForRenderer,
    parseSubtitleTextToCues,
    getMediaProxyOrigin,
    pathAccessGuard: handlerGuard
  }) => {
    if (!ipcMain || registeredDemuxerIpc.has(ipcMain)) return;
    registeredDemuxerIpc.add(ipcMain);

    const activeGuard = handlerGuard || depsGuard || null;
    if (typeof getMediaProxyOrigin === 'function') {
      demuxerManager.defaultSession.setProxyOriginResolver(getMediaProxyOrigin);
    }
    if (typeof toLocalMediaUrl === 'function') {
      demuxerManager.setLocalUrlResolver(toLocalMediaUrl);
    }
    if (activeGuard) {
      demuxerManager.setPathAccessGuard(activeGuard);
    }

    const resolveWindow = (event) => {
      if (typeof getWin === 'function') {
        const w = getWin(event);
        if (w && !w.isDestroyed?.()) return w;
      }
      if (event?.sender) {
        try {
          const { BrowserWindow } = require('electron');
          const senderWin = BrowserWindow?.fromWebContents?.(event.sender);
          if (senderWin && !senderWin.isDestroyed?.()) return senderWin;
        } catch { }
      }
      return win && !win.isDestroyed?.() ? win : null;
    };

    const resolveSession = (event, payload) => {
      const explicitId =
        payload && typeof payload === 'object' && payload.sessionId
          ? String(payload.sessionId)
          : null;
      const senderKey = event?.sender?.id != null ? `wc-${event.sender.id}` : 'default';
      return demuxerManager.getSession(explicitId || senderKey);
    };

    const isAuthorizedLocalInput = (candidatePath) => {
      if (!activeGuard) return true;
      return activeGuard.isFileAuthorized(candidatePath);
    };

    const resolveFontUrls = (files) => {
      return files.map((fp) => {
        if (activeGuard) activeGuard.authorizeFile(fp);
        if (typeof toLocalMediaUrl === 'function') {
          const localUrl = toLocalMediaUrl(fp);
          if (localUrl) return localUrl;
        }
        return fp;
      });
    };

    ipcMain.handle('get-local-media-url', async (_event, filePath) => {
      const absolutePath = pPath.resolve(String(filePath || ''));
      if (!isAuthorizedLocalInput(absolutePath)) return '';
      if (!pFs.existsSync(absolutePath)) return '';

      if (/\.(m3u8|m3u)$/i.test(absolutePath)) {
        try {
          const rawPlaylist = pFs.readFileSync(absolutePath, 'utf8');
          const directEntry = parseSingleEntryMediaPlaylist(rawPlaylist, absolutePath);
          if (directEntry?.url) {
            return directEntry.url;
          }
        } catch { }
      }

      return toLocalMediaUrl(absolutePath);
    });

    ipcMain.handle('get-media-proxy-origin', async () => {
      return typeof getMediaProxyOrigin === 'function' ? getMediaProxyOrigin() : '';
    });

    ipcMain.handle('open-local-media-file', async (event) => {
      const targetWin = resolveWindow(event);
      const defaultPath = getPickerDefaultPath('media');
      const dialogOpts = {
        title: 'Open Video',
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: 'Media Files',
            extensions: ['mkv', 'mp4', 'avi', 'mov', 'wmv', 'flv', 'ts', 'm2ts', 'webm', 'm4v', 'm3u8', 'm3u']
          },
          { name: 'All Files', extensions: ['*'] }
        ]
      };
      if (defaultPath) {
        dialogOpts.defaultPath = defaultPath;
      }
      const result = await dialog.showOpenDialog(targetWin, dialogOpts);

      if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
        return null;
      }

      const authorizedPaths = result.filePaths.map((fp) => {
        if (activeGuard) {
          return activeGuard.authorizeFile(fp, { allowParentDir: true }) || String(fp || '');
        }
        return String(fp || '');
      }).filter(Boolean);

      const selectedPath = authorizedPaths[0] || '';
      if (!selectedPath) return null;
      recordPickerSelection('media', selectedPath);

      const allFiles = authorizedPaths.map((fp) => ({
        path: fp,
        name: pPath.basename(fp)
      }));

      return {
        path: selectedPath,
        name: pPath.basename(selectedPath),
        allFiles
      };
    });

    ipcMain.handle('ass:extractFonts', async (event, videoPath) => {
      try {
        const resolvedVideoPath = String(videoPath || '').trim();
        if (!resolvedVideoPath || !isLocalMediaPath(resolvedVideoPath)) {
          return [];
        }

        const normalizedVideoPath = pPath.resolve(
          resolvedVideoPath.replace(/^file:\/\//i, '').replace(/^\/+([a-zA-Z]:)/, '$1')
        );
        if (!isAuthorizedLocalInput(normalizedVideoPath)) {
          return [];
        }
        if (!pFs.existsSync(normalizedVideoPath)) {
          return [];
        }

        // Fast check: verify if the caller's session analysis recorded any attachment streams
        const session = resolveSession(event, null);
        const analysis = session.analysis || demuxerManager.defaultSession.analysis;
        const hasAttachmentStreams = Boolean(
          analysis &&
          ((analysis.streams?.attachment && analysis.streams.attachment.length > 0) ||
           (analysis.allStreams && analysis.allStreams.some((s) => s.codec_type === 'attachment' || s.type === 'attachment')))
        );
        if (!hasAttachmentStreams) {
          return [];
        }

        // Cache font extraction per video path
        if (extractedFontsCache.has(normalizedVideoPath)) {
          const cachedFiles = extractedFontsCache.get(normalizedVideoPath);
          if (Array.isArray(cachedFiles) && cachedFiles.length > 0 && pFs.existsSync(cachedFiles[0])) {
            console.log('[ASS] Returning cached fonts:', cachedFiles.length);
            return resolveFontUrls(cachedFiles);
          }
        }

        const outputDir = pPath.join(
          app.getPath('temp'),
          `aether-fonts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        );
        pFs.mkdirSync(outputDir, { recursive: true });
        activeGuard?.authorizeDirectory?.(outputDir, { outputDir: true });

        const ffmpegPath = getFfmpegPath();
        const nullDev = process.platform === 'win32' ? 'NUL' : '/dev/null';
        const args = ['-y', '-dump_attachment:t', '', '-i', normalizedVideoPath, '-t', '0', '-c', 'copy', '-f', 'null', nullDev];

        await new Promise((resolve) => {
          const child = spawn(ffmpegPath, args, { cwd: outputDir, stdio: ['ignore', 'ignore', 'pipe'] });
          const timer = setTimeout(() => {
            try { killProcessTree(child); } catch { }
            resolve(null);
          }, 6000);

          child.on('error', () => { clearTimeout(timer); resolve(null); });
          child.on('close', () => {
            clearTimeout(timer);
            resolve(null);
          });
        });

        const files = pFs.existsSync(outputDir)
          ? pFs.readdirSync(outputDir)
              .filter((fileName) => /\.(ttf|otf|ttc|otc)$/i.test(fileName))
              .map((fileName) => pPath.join(outputDir, fileName))
          : [];

        if (files.length > 0) {
          extractedFontsCache.set(normalizedVideoPath, files);
        }
        console.log('[ASS] Extracted fonts count:', files.length);
        return resolveFontUrls(files);
      } catch (error) {
        console.error('[ASS] Font extraction failed:', error);
        return [];
      }
    });

    ipcMain.handle('demux:clearTempOutputs', async (event, payload) => {
      try {
        const session = resolveSession(event, payload);
        return session.clearTempOutputs({ keepActive: !!payload?.keepActive });
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:analyze', async (event, input) => {
      try {
        const filePath = typeof input === 'object' && input ? input.filePath : input;
        const preferredAudioLang = typeof input === 'object' && input ? input.preferredAudioLang : undefined;
        if (!isLocalMediaPath(filePath)) {
          return { error: 'demuxer-only-supports-local-files' };
        }
        if (!isAuthorizedLocalInput(filePath)) {
          return { error: 'access-denied' };
        }
        const session = resolveSession(event, input);
        return await session.analyze(filePath, { preferredAudioLang });
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:getTracks', async (event, payload) => {
      try {
        const session = resolveSession(event, payload);
        return session.getStructuredTracks();
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:getChapters', async (event, payload) => {
      try {
        const session = resolveSession(event, payload);
        return session.analysis?.chapters || [];
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:setTracks', async (event, payload) => {
      try {
        const session = resolveSession(event, payload);
        return session.setActiveTracks(payload || {});
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:remuxForPlayback', async (event, payload) => {
      try {
        const filePath = payload?.filePath;
        if (filePath && !isLocalMediaPath(filePath)) {
          return { error: 'demuxer-only-supports-local-files' };
        }
        if (filePath && !isAuthorizedLocalInput(filePath)) {
          return { error: 'access-denied' };
        }
        const session = resolveSession(event, payload);
        return await session.remuxForPlayback(payload || {});
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.handle('demux:getSubtitles', async (event, payload) => {
      try {
        const idx = typeof payload === 'number' ? payload : (payload?.index ?? null);
        const session = resolveSession(event, payload);
        return await session.getSubtitles(idx);
      } catch (error) {
        return { error: error.message || String(error) };
      }
    });

    ipcMain.on('get-media-tracks', async (event, filePath) => {
      try {
        if (!isLocalMediaPath(filePath) || !isAuthorizedLocalInput(filePath)) {
          event.reply('media-tracks-info', { audioTracks: [], subtitleTracks: [] });
          return;
        }

        const session = resolveSession(event, null);
        const analysis = await session.analyze(filePath);
        const mapped = mapDemuxTracksForRenderer(analysis?.tracks || {});
        event.reply('media-tracks-info', mapped);
      } catch {
        event.reply('media-tracks-info', { audioTracks: [], subtitleTracks: [] });
      }
    });

    ipcMain.on('set-audio-track', async (event, payload) => {
      try {
        const session = resolveSession(event, payload);
        const currentTracks = session.getStructuredTracks();
        const requestedIndex = payload?.index;
        const currentTime = Number(payload?.currentTime || 0);

        const currentFilePath = payload?.filePath || (session.getCurrentFilePath ? session.getCurrentFilePath() : undefined);
        if (currentFilePath && !isAuthorizedLocalInput(currentFilePath)) {
          event.reply('local-track-error', { message: 'Access denied for local track path.' });
          return;
        }

        const nextTracks = session.setActiveTracks({ audioIndex: requestedIndex });
        const duration = Number.parseFloat(payload?.duration || session.analysis?.format?.duration || '0');
        const proxyOrigin = session.getProxyOrigin();

        // Retain the currently active video stream URL so the video element does not reload or truncate
        const activeVideoUrl = (session.activeTempOutputPath && pFs.existsSync(session.activeTempOutputPath))
          ? session.toPlayableLocalUrl(session.activeTempOutputPath)
          : (currentFilePath ? session.toPlayableLocalUrl(pPath.resolve(currentFilePath)) : '');

        // If user switches back to primary audio track (embedded in video file), no proxy needed
        // ONLY IF the primary track is natively supported by Chromium!
        const allAudio = session.analysis?.streams?.audio
          || session.analysis?.tracks?.audio
          || currentTracks?.audio
          || [];
        const primaryAudio = allAudio[0];
        const primaryAudioIndex = primaryAudio?.index;
        const primaryCodec = String(primaryAudio?.codec_name || primaryAudio?.codec || '').toLowerCase();
        const primaryNeedsProxy = !NATIVE_AUDIO_CODECS.has(primaryCodec) || primaryCodec.includes('truehd') || primaryCodec.includes('dts') || primaryCodec.includes('ac3') || primaryCodec.includes('eac3');
        const isPrimarySelected = requestedIndex != null && primaryAudioIndex != null && Number(requestedIndex) === Number(primaryAudioIndex);

        if (isPrimarySelected && !primaryNeedsProxy) {
          console.log('[DEMUX][AUDIO-SWITCH] Switched back to primary native audio track', requestedIndex);
          event.reply('media-tracks-info', mapDemuxTracksForRenderer(nextTracks));
          event.reply('audio-track-switched', {
            streamUrl: activeVideoUrl,
            audioUrl: null,
            currentTime,
            selectedAudio: nextTracks?.current?.audio,
            previousAudio: currentTracks?.current?.audio ?? null,
            instant: true
          });
          return;
        }

        if (duration > 0 && proxyOrigin && currentFilePath) {
          const proxyUrl = session.toLocalAudioProxyUrl(proxyOrigin, pPath.resolve(currentFilePath), duration, requestedIndex);
          proxyUrl.searchParams.set('t', Date.now().toString());

          console.log('[DEMUX][AUDIO-SWITCH] Instant switch to secondary audio track', requestedIndex, 'via', proxyUrl.href);

          event.reply('media-tracks-info', mapDemuxTracksForRenderer(nextTracks));
          event.reply('audio-track-switched', {
            streamUrl: activeVideoUrl,
            audioUrl: proxyUrl.href,
            currentTime,
            selectedAudio: nextTracks?.current?.audio,
            previousAudio: currentTracks?.current?.audio ?? null,
            instant: true
          });
          return;
        }

        // Remux fallback only if proxy/duration is unavailable
        const remuxResult = await session.remuxForPlayback({
          filePath: currentFilePath,
          time: 0
        });

        event.reply('media-tracks-info', mapDemuxTracksForRenderer(nextTracks));
        event.reply('audio-track-switched', {
          streamUrl: remuxResult.url,
          audioUrl: remuxResult.audioUrl || null,
          currentTime,
          selectedAudio: nextTracks?.current?.audio,
          previousAudio: currentTracks?.current?.audio ?? null
        });
      } catch (error) {
        event.reply('local-track-error', {
          message: error?.message || 'Failed to switch audio track.'
        });
      }
    });

    ipcMain.on('extract-subtitle-track', async (event, subtitleIndex) => {
      try {
        const session = resolveSession(event, null);
        session.setActiveTracks({ subtitleIndex });
        const subtitleResult = await session.getSubtitles(subtitleIndex);

        if (!subtitleResult || subtitleResult.error || !subtitleResult.supported) {
          event.reply('extracted-subtitles', []);
          return;
        }

        if (subtitleResult.isImageBased) {
          event.reply('extracted-subtitles', {
            isImageBased: true,
            renderMode: 'canvas_overlay',
            subtitleIndex,
            codec: subtitleResult.codec,
            cues: []
          });
          return;
        }

        const cues = parseSubtitleTextToCues(subtitleResult.text || '');
        event.reply('extracted-subtitles', cues);
      } catch {
        event.reply('extracted-subtitles', []);
      }
    });
  };

  return {
    registerLocalVideoHandlers
  };
}

module.exports = {
  LocalMediaDemuxerSession,
  LocalMediaDemuxer,
  demuxerManager,
  demuxerIntegration,
  createLocalVideoHelpers,
  evaluatePlaybackTier,
  NATIVE_CONTAINERS,
  NATIVE_VIDEO_CODECS,
  NATIVE_AUDIO_CODECS
};
