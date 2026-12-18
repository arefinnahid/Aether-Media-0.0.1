/**
 * media-encoder.tsx
 * ─────────────────
 * Media Encoder panel component for Aether Media.
 * Provides a windowed overlay UI for converting media files via FFmpeg.
 */

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  X,
  Check,
  ChevronRight,
  FilePlus2,
  Loader2,
  AlertCircle,
  CheckCircle2,
  CircleStop,
  OctagonAlertIcon,
  CopyIcon,
} from "./icons";
import { CustomSelect } from "./custom-select";
import { getElectronApi } from "./electron-bridge";
import {
  PRESETS,
  PRESET_CATEGORIES,
  VIDEO_CODECS,
  VIDEO_PRESETS,
  H264_PROFILE_OPTIONS,
  H265_PROFILE_OPTIONS,
  AUDIO_CODECS,
  AUDIO_BITRATES,
  SAMPLE_RATES,
  CHANNEL_OPTIONS,
  CODEC_SAMPLE_RATES,
  CODEC_MAX_CHANNELS,
  LOSSLESS_AUDIO_CODECS,
  CONTAINERS,
  AUDIO_ONLY_CONTAINER_SET,
  CONTAINER_VIDEO_COMPAT,
  CONTAINER_AUDIO_COMPAT,
  VIDEO_CODEC_CONTAINERS,
  HW_VIDEO_CONTAINERS,
  SUBTITLE_MODES,
  SUBTITLE_LANGUAGES,
  isHardwareCodec,
  supportsVideoPreset,
  supportsVideoQualityMode,
  getAllowedPixFmtsForCodec,
  getDefaultPixFmtForCodec,
  getPixFmtOptionsForCodec,
  reconcileVideoProfileWithPixFmt,
  clampSampleRateForCodec,
  clampChannelsForCodec,
  pickMostSuitableContainer,
  sanitizeOutputFilename,
  canSoftcodeSubtitles,
  canBurnSubtitles,
  clampHwQuality,
  validateEncoderState,
  buildConversionJob,
  type ConversionPreset,
  type ConversionJob,
} from "./encoder/encoder-options";


// ── Marquee Pill for Long Text ──
const MarqueePill = ({ text, title, className, textClassName, style }: { text: string, title?: string, className?: string, textClassName?: string, style?: React.CSSProperties }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    const checkOverflow = () => {
      if (containerRef.current && measureRef.current) {
        const containerWidth = containerRef.current.offsetWidth;
        const textWidth = measureRef.current.offsetWidth;
        setIsOverflowing(textWidth > containerWidth);
      }
    };
    checkOverflow();
    const timer = setTimeout(checkOverflow, 50);
    return () => clearTimeout(timer);
  }, [text]);

  const defaultContainerClass = `title-marquee-container flex h-8 items-center rounded-full bg-[rgba(20,20,20,0.40)] max-w-[200px] ${isOverflowing ? 'justify-start px-0' : 'justify-center px-3'}`;
  const appliedContainerClass = className ? `title-marquee-container flex items-center overflow-hidden ${className}` : defaultContainerClass;
  const appliedTextClass = textClassName || "text-xs font-normal text-white/80 whitespace-nowrap";

  return (
    <div
      ref={containerRef}
      title={title}
      className={appliedContainerClass}
      style={{
        ...style,
        ...(isOverflowing && !className ? { paddingLeft: '12px', paddingRight: '12px' } : {})
      }}
    >
      <div className={`title-marquee-wrapper ${isOverflowing ? 'overflowing' : ''}`}>
        <span ref={measureRef} className={appliedTextClass}>
          {text}
        </span>
        {isOverflowing && (
          <span className={appliedTextClass} style={{ paddingLeft: '48px' }}>
            {text}
          </span>
        )}
      </div>
    </div>
  );
};

// ── Types ──

interface ProbeStream {
  index: number;
  codec_type: string;
  codec_name: string;
  codec_long_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  display_aspect_ratio?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  pix_fmt?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  bit_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}

interface ProbeFormat {
  filename: string;
  nb_streams: number;
  format_name: string;
  format_long_name: string;
  duration: string;
  size: string;
  bit_rate: string;
  tags?: Record<string, string>;
}

interface ProbeResult {
  format: ProbeFormat;
  streams: ProbeStream[];
  chapters?: any[];
}

interface JobProgress {
  percent: number;
  frame: number;
  fps: number;
  totalSize: number;
  currentTime: number;
  eta: number;
  speed: number;
  bitrate: number;
}

interface QueueItem {
  id: string;
  inputName: string;
  outputName: string;
  status: 'queued' | 'active' | 'completed' | 'error' | 'cancelled';
  progress: JobProgress | null;
  error?: string;
  outputPath?: string;
  outputSize?: number;
  job: ConversionJob;
}


// ── Helpers ──

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatETA(seconds: number): string {
  if (seconds <= 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function getBaseName(filePath: string): string {
  return filePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || filePath;
}

function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}


// ── Tab Animation Variants ──

const tabContentVariants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -6 },
};

const tabTransition = { duration: 0.2, ease: "easeInOut" as const };


// ── Main Component ──

type EncoderTab = 'general' | 'video' | 'audio' | 'subtitle' | 'export' | 'queue';

interface MediaEncoderProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function MediaEncoder({ isOpen, onClose }: MediaEncoderProps) {

  // ── Tab State ──
  const [activeTab, setActiveTab] = useState<EncoderTab>('general');

  // ── Source File ──
  const [sourceFile, setSourceFile] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [isProbing, setIsProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  // ── Preset ──
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [presetCategory, setPresetCategory] = useState<string>('general');

  // ── Video Settings ──
  const [videoCodec, setVideoCodec] = useState('libx264');
  const [videoPreset, setVideoPreset] = useState('medium');
  const [videoCrf, setVideoCrf] = useState(23);
  const [videoBitrate, setVideoBitrate] = useState(8); // Mbps
  const [videoQualityMode, setVideoQualityMode] = useState<'crf' | 'bitrate'>('crf');
  const [videoPixFmt, setVideoPixFmt] = useState('yuv420p');
  const [videoHeight, setVideoHeight] = useState<number | null>(null);
  const [videoWidth, setVideoWidth] = useState<number | null>(null);
  const [videoFps, setVideoFps] = useState<number | null>(null);
  const [videoProfile, setVideoProfile] = useState('');
  const [videoQscale, setVideoQscale] = useState<number | null>(null);
  const [hwEncoders, setHwEncoders] = useState<Array<{ value: string; label: string; family: string; vendor: string }>>([]);

  // ── Audio Settings ──
  const [audioCodec, setAudioCodec] = useState('aac');
  const [audioBitrate, setAudioBitrate] = useState('192k');
  const [audioSampleRate, setAudioSampleRate] = useState(48000);
  const [audioChannels, setAudioChannels] = useState(2);

  // ── Subtitle Settings ──
  const [subtitleMode, setSubtitleMode] = useState<'copy' | 'burn' | 'discard'>('discard');
  const [subtitleTrack, setSubtitleTrack] = useState(0);
  const [externalSubPath, setExternalSubPath] = useState<string | null>(null);
  const [subtitleLanguage, setSubtitleLanguage] = useState('eng');
  const [subtitleTitle, setSubtitleTitle] = useState('');

  // ── Export Settings ──
  const [outputContainer, setOutputContainer] = useState('mp4');
  const [outputDir, setOutputDir] = useState('');
  const [outputFilename, setOutputFilename] = useState('');
  const [trimStart, setTrimStart] = useState<number | null>(null);
  const [trimEnd, setTrimEnd] = useState<number | null>(null);

  // ── Queue ──
  const [queue, setQueue] = useState<QueueItem[]>([]);

  // ── Command Preview ──
  const [cmdPreview, setCmdPreview] = useState('');
  const [isCmdExpanded, setIsCmdExpanded] = useState(false);
  const [cmdCopied, setCmdCopied] = useState(false);
  const cmdContainerRef = useRef<HTMLDivElement>(null);


  // ── Codec / Container Helpers (Independent Selection + Smart Container Sync) ──
  const sourceVideoCodec = useMemo(() => {
    const s = probeResult?.streams?.find(st => st.codec_type === 'video');
    return s?.codec_name?.toLowerCase();
  }, [probeResult]);

  const sourceAudioCodec = useMemo(() => {
    const s = probeResult?.streams?.find(st => st.codec_type === 'audio');
    return s?.codec_name?.toLowerCase();
  }, [probeResult]);

  const sourceDuration = useMemo(() => {
    const d = probeResult?.format?.duration ? parseFloat(probeResult.format.duration) : 0;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }, [probeResult]);

  const availableVideoCodecs = useMemo(() => {
    if (hwEncoders.length === 0) return VIDEO_CODECS;
    const hwItems = hwEncoders.map(h => ({ value: h.value, label: h.label }));
    return [VIDEO_CODECS[0], ...hwItems, ...VIDEO_CODECS.slice(1)];
  }, [hwEncoders]);

  const handleVideoCodecChange = useCallback((nextVideo: string) => {
    setSelectedPresetId(null);
    setVideoCodec(nextVideo);
    const nextProfile = nextVideo === 'dnxhd' ? 'dnxhr_hq' : nextVideo === 'prores_ks' ? '3' : '';
    setVideoProfile(nextProfile);
    setVideoQscale(nextVideo === 'libxvid' ? 4 : null);

    const allowedPix = getAllowedPixFmtsForCodec(nextVideo, nextProfile);
    const nextPixFmt = allowedPix.length === 0
      ? ''
      : (allowedPix.includes(videoPixFmt) ? videoPixFmt : getDefaultPixFmtForCodec(nextVideo, nextProfile));
    setVideoPixFmt(nextPixFmt);

    let nextAudio = audioCodec;
    if (nextVideo === 'gif') {
      nextAudio = 'none';
      setAudioCodec('none');
    } else if (nextAudio === 'none' && (videoCodec === 'none' || nextVideo === 'none')) {
      nextAudio = 'aac';
      setAudioCodec('aac');
    }

    const bestContainer = pickMostSuitableContainer(
      nextVideo,
      nextAudio,
      outputContainer,
      sourceVideoCodec,
      sourceAudioCodec
    );
    setOutputContainer(bestContainer);

    if (subtitleMode === 'copy' && !canSoftcodeSubtitles(bestContainer, nextVideo)) {
      setSubtitleMode('discard');
    } else if (subtitleMode === 'burn' && nextVideo === 'none') {
      setSubtitleMode('discard');
    }
  }, [audioCodec, videoCodec, outputContainer, videoPixFmt, sourceVideoCodec, sourceAudioCodec, subtitleMode]);

  const handleAudioCodecChange = useCallback((nextAudio: string) => {
    setSelectedPresetId(null);
    setAudioCodec(nextAudio);

    if (nextAudio !== 'copy' && nextAudio !== 'none') {
      setAudioSampleRate(prev => clampSampleRateForCodec(nextAudio, prev));
      setAudioChannels(prev => clampChannelsForCodec(nextAudio, prev));
    }

    let nextVideo = videoCodec;
    if (nextVideo === 'gif' && nextAudio !== 'none') {
      nextVideo = 'libx264';
      setVideoCodec('libx264');
      setVideoPixFmt('yuv420p');
    } else if (nextVideo === 'none' && nextAudio === 'none') {
      nextVideo = 'libx264';
      setVideoCodec('libx264');
      setVideoPixFmt('yuv420p');
    }

    const bestContainer = pickMostSuitableContainer(
      nextVideo,
      nextAudio,
      outputContainer,
      sourceVideoCodec,
      sourceAudioCodec
    );
    setOutputContainer(bestContainer);

    if (subtitleMode === 'copy' && !canSoftcodeSubtitles(bestContainer, nextVideo)) {
      setSubtitleMode('discard');
    }
  }, [videoCodec, outputContainer, sourceVideoCodec, sourceAudioCodec, subtitleMode]);

  const handleContainerChange = useCallback((nextContainer: string) => {
    setSelectedPresetId(null);
    setOutputContainer(nextContainer);

    const vidAllowed = CONTAINER_VIDEO_COMPAT[nextContainer];
    const audAllowed = CONTAINER_AUDIO_COMPAT[nextContainer];

    let nextVideo = videoCodec;
    if (nextVideo === 'copy') {
      if (nextContainer === 'gif' || AUDIO_ONLY_CONTAINER_SET.has(nextContainer)) {
        nextVideo = nextContainer === 'gif' ? 'gif' : 'none';
      } else if (nextContainer === 'webm' && sourceVideoCodec && !['vp8', 'vp9', 'av1'].includes(sourceVideoCodec)) {
        nextVideo = 'libvpx-vp9';
      }
    } else if (vidAllowed && nextVideo !== 'none') {
      const allowedForCodec = HW_VIDEO_CONTAINERS[nextVideo] || VIDEO_CODEC_CONTAINERS[nextVideo];
      if ((allowedForCodec && !allowedForCodec.includes(nextContainer)) || (!HW_VIDEO_CONTAINERS[nextVideo] && !vidAllowed.includes(nextVideo))) {
        nextVideo = vidAllowed.find(v => v !== 'copy' && v !== 'none') || vidAllowed[0];
      }
    }
    if (nextVideo !== videoCodec) {
      setVideoCodec(nextVideo);
      const nextProf = nextVideo === 'dnxhd' ? 'dnxhr_hq' : nextVideo === 'prores_ks' ? '3' : '';
      setVideoProfile(nextProf);
      setVideoQscale(nextVideo === 'libxvid' ? 4 : null);
      setVideoPixFmt(getDefaultPixFmtForCodec(nextVideo, nextProf));
    }

    let nextAudio = audioCodec;
    if (nextAudio === 'copy') {
      if (nextContainer === 'gif') {
        nextAudio = 'none';
      } else if (['mp3', 'flac', 'ogg', 'wav'].includes(nextContainer) && audAllowed) {
        nextAudio = audAllowed[0];
      } else if (nextContainer === 'webm' && sourceAudioCodec && !['opus', 'vorbis'].includes(sourceAudioCodec)) {
        nextAudio = 'libopus';
      }
    } else if (audAllowed && !audAllowed.includes(nextAudio)) {
      nextAudio = audAllowed.find(a => a !== 'copy' && a !== 'none') || audAllowed[0];
    }
    if (nextAudio !== audioCodec) {
      setAudioCodec(nextAudio);
      if (nextAudio !== 'copy' && nextAudio !== 'none') {
        setAudioSampleRate(prev => clampSampleRateForCodec(nextAudio, prev));
        setAudioChannels(prev => clampChannelsForCodec(nextAudio, prev));
      }
    }

    if (subtitleMode === 'copy' && !canSoftcodeSubtitles(nextContainer, nextVideo)) {
      setSubtitleMode('discard');
    } else if (subtitleMode === 'burn' && nextVideo === 'none') {
      setSubtitleMode('discard');
    }
  }, [videoCodec, audioCodec, sourceVideoCodec, sourceAudioCodec, subtitleMode]);


  // ── Init: get default output folder & probe usable hardware encoders ──
  useEffect(() => {
    const electron = getElectronApi();
    if (!outputDir) {
      electron?.ipcRenderer?.invoke('converter:get-default-output').then((dir: string) => {
        if (dir) setOutputDir(dir);
      }).catch(() => { /* ignore */ });
    }
    electron?.ipcRenderer?.invoke('converter:get-capabilities').then((caps: any) => {
      if (Array.isArray(caps?.hwEncoders)) {
        setHwEncoders(caps.hwEncoders);
      }
    }).catch(() => { /* ignore */ });
  }, []);

  // ── IPC listeners for progress/complete/error ──
  useEffect(() => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.on) return;

    const onQueued = (_e: any, data: { jobId: string }) => {
      setQueue(prev => prev.map(item =>
        item.id === data.jobId ? { ...item, status: 'queued' } : item
      ));
    };

    const onProgress = (_e: any, data: { jobId: string; progress: JobProgress }) => {
      setQueue(prev => prev.map(item =>
        item.id === data.jobId
          ? { ...item, progress: data.progress, status: 'active' }
          : item
      ));
    };

    const onComplete = (_e: any, data: { jobId: string; outputPath: string; outputSize: number }) => {
      setQueue(prev => prev.map(item =>
        item.id === data.jobId
          ? { ...item, status: 'completed', outputPath: data.outputPath, outputSize: data.outputSize, progress: item.progress ? { ...item.progress, percent: 100 } : null }
          : item
      ));
    };

    const onError = (_e: any, data: { jobId: string; error: string; log?: string }) => {
      setQueue(prev => prev.map(item =>
        item.id === data.jobId
          ? { ...item, status: 'error', error: data.error }
          : item
      ));
    };

    electron.ipcRenderer.on('converter:job-queued', onQueued);
    electron.ipcRenderer.on('converter:progress', onProgress);
    electron.ipcRenderer.on('converter:job-complete', onComplete);
    electron.ipcRenderer.on('converter:job-error', onError);

    return () => {
      electron.ipcRenderer.removeListener?.('converter:job-queued', onQueued);
      electron.ipcRenderer.removeListener?.('converter:progress', onProgress);
      electron.ipcRenderer.removeListener?.('converter:job-complete', onComplete);
      electron.ipcRenderer.removeListener?.('converter:job-error', onError);
    };
  }, []);


  // ── Build command preview whenever settings change ──
  useEffect(() => {
    const job = buildJobFromState();
    if (!job) {
      setCmdPreview('');
      return;
    }
    const electron = getElectronApi();
    electron?.ipcRenderer?.invoke('converter:preview-cmd', job)
      .then((cmd: string) => setCmdPreview(cmd || ''))
      .catch(() => setCmdPreview(''));
  }, [
    sourceFile, videoCodec, videoPreset, videoCrf, videoBitrate, videoQualityMode,
    videoPixFmt, videoHeight, videoWidth, videoFps, videoProfile, videoQscale,
    audioCodec, audioBitrate, audioSampleRate, audioChannels,
    subtitleMode, subtitleTrack, externalSubPath, subtitleLanguage, subtitleTitle,
    outputContainer, outputDir, outputFilename, trimStart, trimEnd,
  ]);


  // ── Apply a preset ──
  const applyPreset = useCallback((preset: ConversionPreset) => {
    setSelectedPresetId(preset.id);
    setOutputContainer(preset.container);

    if (preset.video) {
      setVideoCodec(preset.video.codec);
      setVideoPreset(preset.video.preset || '');
      setVideoProfile(preset.video.profile || '');
      setVideoQscale(preset.video.qscale ?? null);
      if (preset.video.crf != null) {
        setVideoCrf(preset.video.crf);
        setVideoQualityMode('crf');
      } else if (preset.video.bitrate) {
        const br = preset.video.bitrate;
        let mbps = 8;
        if (br.endsWith('M')) mbps = parseFloat(br);
        else if (br.endsWith('k')) mbps = parseFloat(br) / 1000;
        else mbps = parseFloat(br) / 1000000;
        setVideoBitrate(isNaN(mbps) ? 8 : mbps);
        setVideoQualityMode('bitrate');
      } else {
        setVideoQualityMode('crf');
        setVideoCrf(23);
      }
      setVideoPixFmt(preset.video.pixFmt || getDefaultPixFmtForCodec(preset.video.codec, preset.video.profile));
      setVideoHeight(preset.video.height || null);
      setVideoWidth(preset.video.width || null);
      setVideoFps(preset.video.fps || null);
    } else {
      setVideoCodec('none');
      setVideoPreset('');
      setVideoProfile('');
      setVideoQscale(null);
      setVideoPixFmt('');
      setVideoHeight(null);
      setVideoWidth(null);
      setVideoFps(null);
    }

    if (preset.audio) {
      setAudioCodec(preset.audio.codec);
      if (preset.audio.bitrate) setAudioBitrate(preset.audio.bitrate);
      if (preset.audio.sampleRate) setAudioSampleRate(clampSampleRateForCodec(preset.audio.codec, preset.audio.sampleRate));
      if (preset.audio.channels) setAudioChannels(clampChannelsForCodec(preset.audio.codec, preset.audio.channels));
    } else {
      setAudioCodec('none');
    }

    setSubtitleMode(preset.subtitle);
  }, []);


  // ── Browse for source file ──
  const browseSourceFile = useCallback(async () => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;

    try {
      const result = await electron.ipcRenderer.invoke('dialog:openFile', {
        title: 'Select Media File',
        filters: [
          { name: 'Media Files', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'ts', 'wmv', 'mpg', 'mpeg', 'mp3', 'flac', 'wav', 'aac', 'ogg', 'm4a', 'wma'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (result?.path) {
        await loadSourceFile(result.path);
      }
    } catch (err) {
      console.error('[ENCODER] Browse failed:', err);
    }
  }, []);


  // ── Load & probe source file ──
  const loadSourceFile = useCallback(async (filePath: string) => {
    setSourceFile(filePath);
    setProbeResult(null);
    setProbeError(null);
    setIsProbing(true);
    setTrimStart(null);
    setTrimEnd(null);
    setExternalSubPath(null);
    setSubtitleTrack(0);
    setSubtitleTitle('');

    // Auto-generate safe output filename (capped to 80 chars, invalid chars removed)
    const rawBase = stripExtension(getBaseName(filePath));
    const safeBase = sanitizeOutputFilename(rawBase, 80);
    setOutputFilename(`${safeBase}_converted`);

    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) {
      setIsProbing(false);
      setProbeError('Electron API not available');
      return;
    }

    try {
      const result = await electron.ipcRenderer.invoke('converter:probe', filePath);
      setProbeResult(result);
      setProbeError(null);

      // Auto-set video bitrate from source
      const vidStream = result?.streams?.find((s: ProbeStream) => s.codec_type === 'video');
      const srcBitrate = vidStream?.bit_rate ? parseFloat(vidStream.bit_rate) : (result?.format?.bit_rate ? parseFloat(result.format.bit_rate) : 0);
      if (srcBitrate > 0) {
        const mbps = srcBitrate / 1_000_000;
        setVideoBitrate(parseFloat(Math.max(0.1, Math.min(500, mbps)).toFixed(mbps >= 10 ? 0 : mbps >= 1 ? 1 : 2)));
      } else {
        setVideoBitrate(8);
      }

      // Auto-select first matching preset
      if (!selectedPresetId) {
        applyPreset(PRESETS[0]);
      }
    } catch (err: any) {
      setProbeError(err?.message || 'Failed to probe file');
      console.error('[ENCODER] Probe failed:', err);
    } finally {
      setIsProbing(false);
    }
  }, [selectedPresetId, applyPreset]);


  // ── Build a ConversionJob from current state ──
  const buildJobFromState = useCallback((): ConversionJob | null => {
    const duration = probeResult?.format?.duration ? parseFloat(probeResult.format.duration) : 0;
    return buildConversionJob({
      sourceFile,
      duration,
      outputDir,
      outputFilename,
      outputContainer,
      videoCodec,
      videoPreset,
      videoCrf,
      videoBitrate,
      videoQualityMode,
      videoPixFmt,
      videoHeight,
      videoWidth,
      videoFps,
      videoProfile,
      videoQscale,
      audioCodec,
      audioBitrate,
      audioSampleRate,
      audioChannels,
      subtitleMode,
      subtitleTrack,
      externalSubPath,
      subtitleLanguage,
      subtitleTitle,
      trimStart,
      trimEnd,
    });
  }, [
    sourceFile, outputContainer, outputFilename, outputDir, probeResult,
    videoCodec, videoPreset, videoCrf, videoBitrate, videoQualityMode,
    videoPixFmt, videoHeight, videoWidth, videoFps, videoProfile, videoQscale,
    audioCodec, audioBitrate, audioSampleRate, audioChannels,
    subtitleMode, subtitleTrack, externalSubPath, subtitleLanguage, subtitleTitle,
    trimStart, trimEnd,
  ]);


  // ── Extracted stream info from probe & pre-flight validation ──
  const videoStreams = useMemo(() =>
    probeResult?.streams?.filter(s => s.codec_type === 'video') || [], [probeResult]);
  const audioStreams = useMemo(() =>
    probeResult?.streams?.filter(s => s.codec_type === 'audio') || [], [probeResult]);
  const subtitleStreams = useMemo(() =>
    probeResult?.streams?.filter(s => s.codec_type === 'subtitle') || [], [probeResult]);

  const validationError = useMemo(() => {
    if (!sourceFile) return null;
    return validateEncoderState({
      videoCodec,
      audioCodec,
      outputContainer,
      subtitleMode,
      externalSubPath,
      hasEmbeddedSubtitles: subtitleStreams.length > 0,
      trimStart,
      trimEnd,
    });
  }, [
    sourceFile,
    videoCodec,
    audioCodec,
    outputContainer,
    subtitleMode,
    externalSubPath,
    subtitleStreams.length,
    trimStart,
    trimEnd,
  ]);

  const displayContainer = useMemo(() => {
    if (!probeResult || !sourceFile) return '';
    const ext = sourceFile.split('.').pop()?.toLowerCase() || '';
    const formats = probeResult.format.format_name?.split(',') || [];
    if (ext && formats.includes(ext)) return ext.toUpperCase();
    if (formats.includes('mp4')) return 'MP4';
    if (formats.includes('matroska')) return 'MKV';
    return formats[0]?.toUpperCase() || 'UNKNOWN';
  }, [probeResult, sourceFile]);


  // ── Start conversion ──
  const startConversion = useCallback(() => {
    if (validationError) return;
    const job = buildJobFromState();
    if (!job) return;

    const newItem: QueueItem = {
      id: job.id,
      inputName: getBaseName(job.inputPath),
      outputName: getBaseName(job.outputPath),
      status: 'active',
      progress: null,
      job,
    };
    setQueue(prev => [...prev, newItem]);

    const electron = getElectronApi();
    electron?.ipcRenderer?.send('converter:start', job);

    // Switch to queue tab to show progress
    setActiveTab('queue');
  }, [buildJobFromState, validationError]);


  // ── Cancel job ──
  const cancelJob = useCallback((jobId: string) => {
    const electron = getElectronApi();
    electron?.ipcRenderer?.send('converter:cancel', jobId);
    setQueue(prev => prev.map(item =>
      item.id === jobId ? { ...item, status: 'cancelled' } : item
    ));
  }, []);


  // ── Clear completed jobs ──
  const clearCompleted = useCallback(() => {
    setQueue(prev => prev.filter(item => item.status === 'active' || item.status === 'queued'));
  }, []);


  // ── Browse external subtitle file ──
  const browseExternalSubFile = useCallback(async () => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;
    try {
      const result = await electron.ipcRenderer.invoke('dialog:openFile', {
        title: 'Select Subtitle File',
        filters: [
          { name: 'Subtitle Files', extensions: ['srt', 'ass', 'ssa', 'vtt', 'sub'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (result?.path) {
        setExternalSubPath(result.path);
        if (subtitleMode === 'discard') {
          if (canSoftcodeSubtitles(outputContainer, videoCodec)) setSubtitleMode('copy');
          else if (canBurnSubtitles(videoCodec)) setSubtitleMode('burn');
        }
      }
    } catch (err) {
      console.error('[ENCODER] Subtitle browse failed:', err);
    }
  }, [subtitleMode, outputContainer, videoCodec]);

  // ── Browse output folder ──
  const browseOutputFolder = useCallback(async () => {
    const electron = getElectronApi();
    if (!electron?.ipcRenderer?.invoke) return;
    try {
      const dir = await electron.ipcRenderer.invoke('converter:pick-output-folder');
      if (dir) setOutputDir(dir);
    } catch { /* ignore */ }
  }, []);


  // ── Tab buttons ──
  const activeJobCount = queue.filter(q => q.status === 'active' || q.status === 'queued').length;

  const TABS: { key: EncoderTab; label: string; badge?: number }[] = [
    { key: 'general', label: 'General' },
    { key: 'video', label: 'Video' },
    { key: 'audio', label: 'Audio' },
    { key: 'subtitle', label: 'Subtitle' },
    { key: 'export', label: 'Export' },
    { key: 'queue', label: 'Queue', badge: activeJobCount > 0 ? activeJobCount : undefined },
  ];


  // ── Render ──
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[900] flex items-center justify-center pointer-events-auto">
      {/* Backdrop */}
      <div
        className={`absolute inset-0 transition-all duration-300 ease-out ${isOpen ? "bg-black/40 opacity-100" : "bg-transparent opacity-0 pointer-events-none"}`}
        onClick={onClose}
      />

      {/* Panel */}
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.95, opacity: 0 }}
        transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
        className="glass-panel app-modal-window transform relative z-10 mx-4 shadow-xl shadow-black/20"
      >
        {/* Header */}
        <div className="dl-header">
          <div className="dl-header-title">
            <h3>Media Encoder</h3>
          </div>
          <button className="dl-header-close" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="dl-tabs" ref={(el) => {
          if (!el) return;
          const activeBtn = el.querySelector('.dl-tab.active') as HTMLElement;
          const indicator = el.querySelector('.dl-tab-indicator') as HTMLElement;
          if (activeBtn && indicator) {
            indicator.style.left = `${activeBtn.offsetLeft}px`;
            indicator.style.width = `${activeBtn.offsetWidth}px`;
          }
        }}>
          {TABS.map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`dl-tab ${activeTab === tab.key ? 'active' : ''}`}
            >
              <div className="flex items-center justify-center gap-2">
                {tab.label}
                {tab.badge != null && (
                  <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-white/10 text-[10px] text-white/50 font-medium">
                    {tab.badge}
                  </span>
                )}
              </div>
            </button>
          ))}
          <div className="dl-tab-indicator" />
        </div>

        {/* Tab Content */}
        <div className="dl-content">
          <AnimatePresence mode="wait" initial={false}>

            {/* ═══════════ GENERAL TAB ═══════════ */}
            {activeTab === 'general' && (
              <motion.div key="general" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full flex flex-col">

                {/* Empty state — no file loaded */}
                {!sourceFile && !isProbing && (
                  <div className="flex flex-col items-center justify-center flex-1 gap-3 py-12">
                    <FilePlus2 className="w-8 h-8 text-white/10" />
                    <span className="text-xs text-white/25">No media file imported yet</span>
                    <button
                      onClick={browseSourceFile}
                      className="mt-2 px-4 py-2 text-xs text-white/50 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors border-none cursor-pointer"
                    >
                      Import media file
                    </button>
                  </div>
                )}

                {/* Probing state */}
                {isProbing && (
                  <div className="flex flex-col items-center justify-center flex-1 gap-3 py-12">
                    <Loader2 className="w-6 h-6 text-white/30 animate-spin" />
                    <span className="text-xs text-white/40">Analyzing file...</span>
                  </div>
                )}

                {/* Probe error */}
                {probeError && !isProbing && (
                  <div className="flex flex-col items-center justify-center flex-1 gap-3 py-12">
                    <AlertCircle className="w-6 h-6 text-red-400/60" />
                    <span className="text-xs text-red-400/60">{probeError}</span>
                    <button
                      onClick={browseSourceFile}
                      className="mt-2 px-4 py-2 text-xs text-white/50 hover:text-white bg-white/5 hover:bg-white/10 rounded-lg transition-colors border-none cursor-pointer"
                    >
                      Try another file
                    </button>
                  </div>
                )}

                {/* File loaded — show info + presets */}
                {sourceFile && probeResult && !isProbing && (
                  <>
                    {/* Source Info Card */}
                    <div className="w-[72%] mx-auto flex items-center justify-between py-1.5 pl-3 pr-2 mb-6 rounded-full border border-white/[0.05] bg-white/[0.025]">
                      {/* Name - Max 50% width with smooth fade mask */}
                      <div
                        className="flex-1 max-w-[50%] h-full flex items-center relative pr-4"
                        style={{ maskImage: "linear-gradient(to right, black 85%, transparent 100%)", WebkitMaskImage: "linear-gradient(to right, black 85%, transparent 100%)" }}
                      >
                        <MarqueePill
                          text={getBaseName(sourceFile)}
                          title={getBaseName(sourceFile)}
                          className="w-full justify-start"
                          textClassName="text-xs font-medium text-white/80 whitespace-nowrap"
                        />
                      </div>

                      <div className="flex items-center gap-4">
                        {/* Video Codec */}
                        {videoStreams.length > 0 && (
                          <span className="text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                            {videoStreams[0].codec_name?.toUpperCase()}
                          </span>
                        )}

                        {/* Audio Codec */}
                        {audioStreams.length > 0 && (
                          <span className="text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                            {audioStreams[0].codec_name?.toUpperCase()}
                          </span>
                        )}

                        {/* Container */}
                        <span className="text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                          {displayContainer}
                        </span>

                        {/* Change Button */}
                        <button
                          onClick={browseSourceFile}
                          className="flex h-7 items-center justify-center rounded-full bg-[rgba(20,20,20,0.40)] px-3 text-[10px] font-medium text-white/60 hover:text-white hover:bg-white/10 transition-colors border-none cursor-pointer ml-2"
                        >
                          Change
                        </button>
                      </div>
                    </div>

                    {/* Preset categories */}
                    <div className="flex items-center justify-center gap-2 mb-3">
                      {PRESET_CATEGORIES.map(cat => (
                        <button
                          key={cat.key}
                          onClick={() => setPresetCategory(cat.key)}
                          className={`encoder-preset-chip ${presetCategory === cat.key ? 'active' : ''}`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>

                    {/* Scrollable area for presets and command preview */}
                    <div className="flex-1 overflow-y-auto encoder-scroll-area pr-2 pb-2">
                      {/* Preset list */}
                      <div className="mb-6 w-[60%] mx-auto">
                        {PRESETS.filter(p => p.category === presetCategory).map(preset => (
                          <div
                            key={preset.id}
                            onClick={() => applyPreset(preset)}
                            className={`flex items-center justify-between p-2.5 mb-1.5 rounded-[10px] border transition-all cursor-pointer ${selectedPresetId === preset.id
                              ? 'bg-white/[0.06] border-white/10'
                              : 'bg-white/[0.025] border-white/[0.05] hover:bg-white/[0.06] hover:border-white/10'
                              }`}
                          >
                            <div className="flex items-center gap-3 flex-1 pr-4">
                              <span className="w-14 text-center text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                                {preset.video ? (preset.video.codec === 'dnxhd' ? 'dnxhr' : preset.video.codec === 'prores_ks' ? 'prores' : preset.video.codec.replace('lib', '')) : 'NO VIDEO'}
                              </span>
                              <div className="w-[1px] h-3 bg-white/10"></div>
                              <span className="w-14 text-center text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                                {preset.audio ? preset.audio.codec.replace('lib', '') : 'NO AUDIO'}
                              </span>
                              <div className="w-[1px] h-3 bg-white/10"></div>
                              <span className="w-12 text-center text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                                {preset.container}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              {/* Only show label for x264-aac and x265-aac */}
                              {(preset.id === 'mp4-h264-aac-source' || preset.id === 'mp4-h265-aac') && (
                                <span className="text-[10px] font-medium text-white/40 uppercase tracking-[0.5px]">
                                  {preset.id === 'mp4-h264-aac-source' ? 'AVC' : 'HEVC'}
                                </span>
                              )}
                              <div className="w-3.5 h-3.5 flex items-center justify-center flex-shrink-0">
                                {selectedPresetId === preset.id && (
                                  <Check className="w-3.5 h-3.5 text-white/40" />
                                )}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* Command preview */}
                      {cmdPreview && (
                        <div ref={cmdContainerRef} className="w-[60%] mx-auto mt-2 mb-2">
                          <div className="flex items-center justify-between w-full px-3 py-2 text-[10px] text-white/40 uppercase tracking-wider border border-white/5 rounded-[10px] bg-black/20">
                            <button
                              onClick={() => setIsCmdExpanded(!isCmdExpanded)}
                              className="flex items-center gap-1.5 hover:text-white/60 transition-colors cursor-pointer bg-transparent border-none p-0 text-inherit font-inherit uppercase tracking-wider text-[10px]"
                            >
                              <motion.div
                                animate={{ rotate: isCmdExpanded ? -90 : 90 }}
                                transition={{ duration: 0.2 }}
                              >
                                <ChevronRight className="w-3 h-3" />
                              </motion.div>
                              <span>FFmpeg Command</span>
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                navigator.clipboard.writeText(cmdPreview);
                                setCmdCopied(true);
                                setTimeout(() => setCmdCopied(false), 2000);
                              }}
                              className="p-1 rounded-md hover:text-white/60 hover:bg-white/5 transition-colors cursor-pointer bg-transparent border-none text-inherit"
                              title="Copy command"
                            >
                              <AnimatePresence mode="wait" initial={false}>
                                {cmdCopied ? (
                                  <motion.div key="check" initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.5 }} transition={{ duration: 0.15 }}>
                                    <Check className="w-3 h-3 text-white/80" />
                                  </motion.div>
                                ) : (
                                  <motion.div key="copy" initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.5 }} transition={{ duration: 0.15 }}>
                                    <CopyIcon className="w-3 h-3" />
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </button>
                          </div>
                          <AnimatePresence>
                            {isCmdExpanded && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.2 }}
                                className="overflow-hidden"
                                onAnimationComplete={(def: any) => {
                                  if (def?.opacity === 1 && cmdContainerRef.current) {
                                    cmdContainerRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                  }
                                }}
                              >
                                <div className="bg-black/30 border border-white/5 border-t-0 rounded-b-[10px] p-3 pt-3 -mt-1">
                                  <code className="text-[11px] text-white/50 break-all leading-relaxed block">
                                    {cmdPreview}
                                  </code>
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </motion.div>
            )}


            {/* ═══════════ VIDEO TAB ═══════════ */}
            {activeTab === 'video' && (
              <motion.div key="video" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full overflow-y-auto encoder-scroll-area">

                {!sourceFile ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2">
                    <span className="text-xs text-white/25">Import a file in the General tab first</span>
                  </div>
                ) : (
                  <div className="w-[72%] mx-auto flex flex-col gap-4 pb-8">
                    {/* Codec */}
                    <div className="encoder-field">
                      <label className="encoder-label">Video Codec</label>
                      <CustomSelect
                        value={videoCodec}
                        onChange={v => handleVideoCodecChange(v as string)}
                        triggerClassName="encoder-select flex items-center justify-between !bg-none"
                        options={availableVideoCodecs.map(c => ({
                          label: c.label,
                          value: c.value,
                        }))}
                      />
                    </div>

                    {videoCodec !== 'copy' && videoCodec !== 'none' && (
                      <>
                        {/* Preset speed */}
                        {supportsVideoPreset(videoCodec) && (
                          <div className="encoder-field">
                            <label className="encoder-label">Encoding Speed</label>
                            <CustomSelect
                              value={videoPreset}
                              onChange={v => { setVideoPreset(v as string); setSelectedPresetId(null); }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={[
                                { label: 'Default', value: '' },
                                ...VIDEO_PRESETS.map(p => ({ label: p, value: p }))
                              ]}
                            />
                          </div>
                        )}

                        {/* Quality mode (for CRF/Qscale/bitrate-capable codecs) */}
                        {supportsVideoQualityMode(videoCodec) && (
                          <>
                            <div className="encoder-field">
                              <label className="encoder-label">Quality Mode</label>
                              <div className="flex items-center gap-3">
                                <button
                                  onClick={() => setVideoQualityMode('crf')}
                                  className={`encoder-preset-chip ${videoQualityMode === 'crf' ? 'active' : ''}`}
                                >
                                  {videoCodec === 'libxvid' ? 'Qscale' : isHardwareCodec(videoCodec) ? 'CQ' : 'CRF'}
                                </button>
                                <button
                                  onClick={() => setVideoQualityMode('bitrate')}
                                  className={`encoder-preset-chip ${videoQualityMode === 'bitrate' ? 'active' : ''}`}
                                >Bitrate</button>
                              </div>
                            </div>

                            {videoQualityMode === 'crf' ? (
                              videoCodec === 'libxvid' ? (
                                <div className="encoder-field">
                                  <label className="encoder-label">Xvid Qscale: {videoQscale ?? 4}</label>
                                  <input
                                    type="range" min={1} max={31} value={videoQscale ?? 4}
                                    onChange={e => { setVideoQscale(parseInt(e.target.value, 10)); setSelectedPresetId(null); }}
                                    className="speed-slider w-full"
                                  />
                                  <div className="flex justify-between text-[10px] text-white/25 mt-1">
                                    <span>Best Quality (1)</span><span>Smallest File (31)</span>
                                  </div>
                                </div>
                              ) : (
                                (() => {
                                  const isHw = isHardwareCodec(videoCodec);
                                  const minCrf = videoCodec.endsWith('_nvenc') || videoCodec.endsWith('_qsv') ? 1 : 0;
                                  const displayCrf = isHw ? clampHwQuality(videoCodec, videoCrf) : videoCrf;
                                  return (
                                    <div className="encoder-field">
                                      <label className="encoder-label">
                                        {isHw ? 'Constant Quality (CQ)' : 'CRF Value'}: {displayCrf}
                                      </label>
                                      <input
                                        type="range" min={minCrf} max={51} value={displayCrf}
                                        onChange={e => { setVideoCrf(parseInt(e.target.value, 10)); setSelectedPresetId(null); }}
                                        className="speed-slider w-full"
                                      />
                                      <div className="flex justify-between text-[10px] text-white/25 mt-1">
                                        <span>{minCrf === 0 ? 'Lossless' : 'Highest Quality'}</span><span>Low Quality</span>
                                      </div>
                                    </div>
                                  );
                                })()
                              )
                            ) : (
                              <div className="encoder-field">
                                <label className="encoder-label">Bitrate: {videoBitrate >= 1 ? `${videoBitrate.toFixed(1)} Mbps` : `${(videoBitrate * 1000).toFixed(0)} kbps`}</label>
                                <input
                                  type="range" min="0" max="1000" value={Math.round(Math.log(videoBitrate / 0.1) / Math.log(500 / 0.1) * 1000)}
                                  onChange={e => {
                                    const t = parseInt(e.target.value, 10) / 1000;
                                    const mbps = 0.1 * Math.pow(500 / 0.1, t);
                                    setVideoBitrate(parseFloat(mbps.toFixed(mbps >= 10 ? 0 : mbps >= 1 ? 1 : 2)));
                                    setSelectedPresetId(null);
                                  }}
                                  className="speed-slider w-full"
                                />
                                <div className="flex justify-between text-[10px] text-white/25 mt-1">
                                  <span>0.1 Mbps</span><span>500 Mbps</span>
                                </div>
                              </div>
                            )}
                          </>
                        )}

                        {/* Codec profile (H.264 / HEVC / DNxHR / ProRes) */}
                        {videoCodec === 'libx264' && (
                          <div className="encoder-field">
                            <label className="encoder-label">H.264 Profile</label>
                            <CustomSelect
                              value={videoProfile || ''}
                              onChange={v => {
                                const p = String(v);
                                setVideoProfile(p);
                                setSelectedPresetId(null);
                                if (p === 'high10') setVideoPixFmt('yuv420p10le');
                                else if (p === 'high422') setVideoPixFmt('yuv422p');
                                else if (p === 'high444') setVideoPixFmt('yuv444p');
                                else if (p === 'baseline' || p === 'main' || p === 'high') setVideoPixFmt('yuv420p');
                              }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={H264_PROFILE_OPTIONS}
                            />
                          </div>
                        )}
                        {videoCodec === 'libx265' && (
                          <div className="encoder-field">
                            <label className="encoder-label">HEVC Profile</label>
                            <CustomSelect
                              value={videoProfile || ''}
                              onChange={v => {
                                const p = String(v);
                                setVideoProfile(p);
                                setSelectedPresetId(null);
                                if (p === 'main10') setVideoPixFmt('yuv420p10le');
                                else if (p === 'main' && videoPixFmt === 'yuv420p10le') setVideoPixFmt('yuv420p');
                              }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={H265_PROFILE_OPTIONS}
                            />
                          </div>
                        )}
                        {videoCodec === 'dnxhd' && (
                          <div className="encoder-field">
                            <label className="encoder-label">DNxHR Profile</label>
                            <CustomSelect
                              value={videoProfile || 'dnxhr_hq'}
                              onChange={v => {
                                const p = String(v);
                                setVideoProfile(p);
                                setVideoPixFmt(p === 'dnxhr_hqx' ? 'yuv422p10le' : 'yuv422p');
                                setSelectedPresetId(null);
                              }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={[
                                { label: 'DNxHR LB (Low Bandwidth)', value: 'dnxhr_lb' },
                                { label: 'DNxHR SQ (Standard)', value: 'dnxhr_sq' },
                                { label: 'DNxHR HQ (High Quality)', value: 'dnxhr_hq' },
                                { label: 'DNxHR HQX (10-bit)', value: 'dnxhr_hqx' },
                              ]}
                            />
                          </div>
                        )}
                        {videoCodec === 'prores_ks' && (
                          <div className="encoder-field">
                            <label className="encoder-label">ProRes Profile</label>
                            <CustomSelect
                              value={videoProfile || '3'}
                              onChange={v => {
                                const p = String(v);
                                setVideoProfile(p);
                                setVideoPixFmt(p === '4' ? 'yuva444p10le' : 'yuv422p10le');
                                setSelectedPresetId(null);
                              }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={[
                                { label: 'Proxy (0)', value: '0' },
                                { label: 'LT (1)', value: '1' },
                                { label: '422 Standard (2)', value: '2' },
                                { label: '422 HQ (3)', value: '3' },
                                { label: '4444 (4)', value: '4' },
                              ]}
                            />
                          </div>
                        )}

                        {/* Resolution */}
                        <div className="encoder-field">
                          <label className="encoder-label">Resolution</label>
                          <div className="flex items-center gap-2">
                            <input
                              type="number" min={1} placeholder="Width" value={videoWidth || ''}
                              onChange={e => {
                                const n = parseInt(e.target.value, 10);
                                setVideoWidth(!Number.isNaN(n) && n > 0 ? n : null);
                                setSelectedPresetId(null);
                              }}
                              className="encoder-input flex-1"
                            />
                            <span className="text-white/30 text-xs">×</span>
                            <input
                              type="number" min={1} placeholder="Height" value={videoHeight || ''}
                              onChange={e => {
                                const n = parseInt(e.target.value, 10);
                                setVideoHeight(!Number.isNaN(n) && n > 0 ? n : null);
                                setSelectedPresetId(null);
                              }}
                              className="encoder-input flex-1"
                            />
                          </div>
                          <span className="text-[10px] text-white/20 mt-1">Leave empty to keep source resolution</span>
                        </div>

                        {/* Frame rate */}
                        <div className="encoder-field">
                          <label className="encoder-label">Frame Rate</label>
                          <input
                            type="number" min={1} step="any" placeholder="Source" value={videoFps || ''}
                            onChange={e => {
                              const n = parseFloat(e.target.value);
                              setVideoFps(!Number.isNaN(n) && n > 0 ? n : null);
                              setSelectedPresetId(null);
                            }}
                            className="encoder-input"
                          />
                          <span className="text-[10px] text-white/20 mt-1">Leave empty to keep source FPS</span>
                        </div>

                        {/* Pixel format (filtered dynamically per codec & profile) */}
                        {(() => {
                          const pixFmtOptions = getPixFmtOptionsForCodec(videoCodec, videoProfile);
                          if (pixFmtOptions.length === 0) return null;
                          const effectivePixFmt = pixFmtOptions.some(o => o.value === videoPixFmt)
                            ? videoPixFmt
                            : (getDefaultPixFmtForCodec(videoCodec, videoProfile) || pixFmtOptions[0].value);
                          return (
                            <div className="encoder-field">
                              <label className="encoder-label">Pixel Format</label>
                              <CustomSelect
                                value={effectivePixFmt}
                                onChange={v => {
                                  const nextPix = String(v);
                                  setVideoPixFmt(nextPix);
                                  setVideoProfile(prev => reconcileVideoProfileWithPixFmt(videoCodec, prev, nextPix));
                                  setSelectedPresetId(null);
                                }}
                                triggerClassName="encoder-select flex items-center justify-between !bg-none"
                                options={pixFmtOptions}
                              />
                            </div>
                          );
                        })()}
                      </>
                    )}
                  </div>
                )}
              </motion.div>
            )}


            {/* ═══════════ AUDIO TAB ═══════════ */}
            {activeTab === 'audio' && (
              <motion.div key="audio" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full overflow-y-auto encoder-scroll-area">

                {!sourceFile ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2">
                    <span className="text-xs text-white/25">Import a file in the General tab first</span>
                  </div>
                ) : (
                  <div className="w-[72%] mx-auto flex flex-col gap-4 pb-8">
                    {/* Source audio info */}
                    {audioStreams.length > 0 && (
                      <div className="text-[11px] text-white/30 mb-1">
                        Source: {audioStreams.map((s, i) => (
                          <span key={i}>
                            {i > 0 && ', '}
                            {s.codec_name?.toUpperCase()} {s.channels}ch {s.sample_rate}Hz
                            {s.tags?.language ? ` (${s.tags.language})` : ''}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Codec */}
                    <div className="encoder-field">
                      <label className="encoder-label">Audio Codec</label>
                      <CustomSelect
                        value={audioCodec}
                        onChange={v => handleAudioCodecChange(v as string)}
                        triggerClassName="encoder-select flex items-center justify-between !bg-none"
                        options={AUDIO_CODECS.map(c => ({
                          label: c.label,
                          value: c.value,
                        }))}
                      />
                    </div>

                    {audioCodec !== 'copy' && audioCodec !== 'none' && (
                      <>
                        {/* Bitrate (lossy codecs only) */}
                        {!LOSSLESS_AUDIO_CODECS.has(audioCodec) && (
                          <div className="encoder-field">
                            <label className="encoder-label">Bitrate</label>
                            <CustomSelect
                              value={audioBitrate}
                              onChange={v => { setAudioBitrate(v as string); setSelectedPresetId(null); }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={AUDIO_BITRATES.map(b => ({ label: b, value: b }))}
                            />
                          </div>
                        )}

                        {/* Sample rate */}
                        <div className="encoder-field">
                          <label className="encoder-label">Sample Rate</label>
                          <CustomSelect
                            value={audioSampleRate}
                            onChange={v => setAudioSampleRate(v as number)}
                            triggerClassName="encoder-select flex items-center justify-between !bg-none"
                            options={SAMPLE_RATES.map(r => {
                              const allowed = CODEC_SAMPLE_RATES[audioCodec];
                              const disabled = allowed ? !allowed.includes(r) : false;
                              return {
                                label: `${r} Hz${disabled ? ' (unsupported)' : ''}`,
                                value: r,
                                disabled
                              };
                            })}
                          />
                        </div>

                        {/* Channels */}
                        <div className="encoder-field">
                          <label className="encoder-label">Channels</label>
                          <CustomSelect
                            value={audioChannels}
                            onChange={v => setAudioChannels(v as number)}
                            triggerClassName="encoder-select flex items-center justify-between !bg-none"
                            options={CHANNEL_OPTIONS.map(c => {
                              const maxCh = CODEC_MAX_CHANNELS[audioCodec] ?? 6;
                              const disabled = c.value > maxCh;
                              return {
                                label: `${c.label}${disabled ? ' (unsupported)' : ''}`,
                                value: c.value,
                                disabled,
                              };
                            })}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </motion.div>
            )}


            {/* Caption Tab*/}
            {activeTab === 'subtitle' && (
              <motion.div key="subtitle" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full overflow-y-auto encoder-scroll-area">

                {!sourceFile ? (
                  <div className="flex flex-col items-center justify-center py-12 gap-2">
                    <span className="text-xs text-white/25">Import a file in the General tab first</span>
                  </div>
                ) : (
                  <div className="w-[72%] mx-auto flex flex-col gap-4 pb-8">
                    {/* Source subtitle info */}
                    {subtitleStreams.length > 0 ? (
                      <div className="text-[11px] text-white/30 mb-1">
                        Source has {subtitleStreams.length} subtitle track{subtitleStreams.length > 1 ? 's' : ''}:
                        {subtitleStreams.map((s, i) => (
                          <span key={i}> {s.codec_name}{s.tags?.language ? ` (${s.tags.language})` : ''}{s.tags?.title ? ` "${s.tags.title}"` : ''}{i < subtitleStreams.length - 1 ? ',' : ''}</span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[11px] text-white/20">No subtitle tracks found in source file</div>
                    )}

                    {/* Mode */}
                    {(() => {
                      const softSupported = canSoftcodeSubtitles(outputContainer, videoCodec);
                      const burnSupported = canBurnSubtitles(videoCodec);
                      return (
                        <div className="encoder-field">
                          <label className="encoder-label">Subtitle Handling</label>
                          <div className="flex items-center gap-2">
                            {SUBTITLE_MODES.map(mode => {
                              const disabled =
                                (mode.value === 'copy' && !softSupported) ||
                                (mode.value === 'burn' && !burnSupported);
                              const title = mode.value === 'burn' && !burnSupported
                                ? (videoCodec === 'copy' ? 'Burn-in requires re-encoding video' : 'Burn-in requires a video stream')
                                : mode.value === 'copy' && !softSupported
                                  ? `.${outputContainer.toUpperCase()} / ${videoCodec === 'none' ? 'Audio-only' : videoCodec.toUpperCase()} does not support softcoded subtitles`
                                  : undefined;
                              return (
                                <button
                                  key={mode.value}
                                  disabled={disabled}
                                  title={title}
                                  onClick={() => setSubtitleMode(mode.value)}
                                  className={`encoder-preset-chip flex-1 ${subtitleMode === mode.value ? 'active' : ''} disabled:opacity-30 disabled:cursor-not-allowed`}
                                >
                                  {mode.label}
                                </button>
                              );
                            })}
                          </div>
                          {subtitleMode === 'burn' && videoCodec === 'copy' && (
                            <div className="flex items-center justify-between gap-2 mt-1">
                              <span className="text-[10px] text-amber-400/70">Burn-in requires re-encoding video</span>
                              <button
                                onClick={() => handleVideoCodecChange('libx264')}
                                className="text-[10px] text-white/70 hover:text-white bg-white/10 hover:bg-white/15 px-2.5 py-1 rounded-full border-none cursor-pointer"
                              >
                                Switch to H.264
                              </button>
                            </div>
                          )}
                          {((subtitleMode === 'burn' && videoCodec === 'none') || (subtitleMode === 'copy' && !softSupported)) && (
                            <div className="flex items-center justify-between gap-2 mt-1">
                              <span className="text-[10px] text-amber-400/70">
                                {subtitleMode === 'copy'
                                  ? `.${outputContainer.toUpperCase()} does not support softcoded subtitles`
                                  : 'Burn-in requires an enabled video stream'}
                              </span>
                              <button
                                onClick={() => setSubtitleMode('discard')}
                                className="text-[10px] text-white/70 hover:text-white bg-white/10 hover:bg-white/15 px-2.5 py-1 rounded-full border-none cursor-pointer"
                              >
                                Switch to Discard
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* External subtitle file input (always visible) */}
                    <div className="encoder-field">
                      <label className="encoder-label">External Subtitle File</label>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={externalSubPath || ''}
                          onChange={e => {
                            const val = e.target.value;
                            setExternalSubPath(val || null);
                            if (val.trim() && subtitleMode === 'discard') {
                              if (canSoftcodeSubtitles(outputContainer, videoCodec)) setSubtitleMode('copy');
                              else if (canBurnSubtitles(videoCodec)) setSubtitleMode('burn');
                            }
                          }}
                          placeholder="Select or paste .srt, .ass, .ssa, .vtt, .sub path"
                          className="encoder-input flex-1 min-w-0"
                        />
                        {externalSubPath && (
                          <button
                            onClick={() => setExternalSubPath(null)}
                            className="encoder-preset-chip flex-shrink-0"
                            title="Clear external subtitle"
                          >
                            Clear
                          </button>
                        )}
                        <button
                          onClick={browseExternalSubFile}
                          className="encoder-preset-chip flex-shrink-0"
                        >
                          {externalSubPath ? 'Change' : 'Browse'}
                        </button>
                      </div>
                    </div>

                    {subtitleMode !== 'discard' && (
                      <>
                        {/* Embedded track picker */}
                        {subtitleStreams.length > 0 && !externalSubPath && (
                          <div className="encoder-field">
                            <label className="encoder-label">Embedded Subtitle Track</label>
                            <CustomSelect
                              value={subtitleTrack}
                              onChange={v => {
                                const trackIdx = v as number;
                                setSubtitleTrack(trackIdx);
                                const st = subtitleStreams[trackIdx];
                                if (st?.tags?.language) setSubtitleLanguage(st.tags.language);
                                setSubtitleTitle(st?.tags?.title || '');
                              }}
                              triggerClassName="encoder-select flex items-center justify-between !bg-none"
                              options={subtitleStreams.map((s, i) => ({
                                label: `Track ${i + 1}: ${s.codec_name}${s.tags?.language ? ` (${s.tags.language})` : ''}${s.tags?.title ? ` — ${s.tags.title}` : ''}`,
                                value: i
                              }))}
                            />
                          </div>
                        )}

                        {/* Softcode track metadata (Title & Language) */}
                        {subtitleMode === 'copy' && (
                          <div className="grid grid-cols-2 gap-3">
                            <div className="encoder-field">
                              <label className="encoder-label">Track Name</label>
                              <input
                                type="text"
                                value={subtitleTitle}
                                onChange={e => setSubtitleTitle(e.target.value)}
                                placeholder="e.g. English, Signs"
                                className="encoder-input"
                              />
                            </div>
                            <div className="encoder-field">
                              <label className="encoder-label">Language</label>
                              <CustomSelect
                                value={subtitleLanguage}
                                onChange={v => setSubtitleLanguage(String(v))}
                                triggerClassName="encoder-select flex items-center justify-between !bg-none"
                                options={SUBTITLE_LANGUAGES}
                              />
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </motion.div>
            )}


            {/* ═══════════ EXPORT TAB ═══════════ */}
            {activeTab === 'export' && (
              <motion.div key="export" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full overflow-y-auto encoder-scroll-area flex flex-col">

                {/* Output settings */}
                <div className="w-[72%] mx-auto flex flex-col gap-4 pb-6">
                  {/* Container */}
                  <div className="encoder-field">
                    <label className="encoder-label">Output Container</label>
                    <CustomSelect
                      value={outputContainer}
                      onChange={v => handleContainerChange(v as string)}
                      triggerClassName="encoder-select flex items-center justify-between !bg-none"
                      options={CONTAINERS.map(c => ({ label: `.${c}`, value: c }))}
                    />
                  </div>

                  {/* Trim Dual-Handle Slider Scale */}
                  <div className="encoder-field">
                    {(() => {
                      const maxDur = sourceDuration;
                      const startVal = Math.min(trimStart ?? 0, maxDur > 0.2 ? maxDur - 0.1 : 0);
                      const endVal = trimEnd != null && trimEnd > 0 ? Math.min(Math.max(trimEnd, startVal + 0.1), maxDur) : maxDur;
                      const isTrimmed = maxDur > 0 && (startVal > 0.05 || (trimEnd != null && trimEnd > 0 && trimEnd < maxDur - 0.05));
                      const startPct = maxDur > 0 ? (startVal / maxDur) * 100 : 0;
                      const endPct = maxDur > 0 ? (endVal / maxDur) * 100 : 100;
                      const step = maxDur > 120 ? 1 : 0.1;
                      return (
                        <>
                          <div className="flex items-center justify-between">
                            <label className="encoder-label">
                              Trim Range {maxDur > 0 ? `(${formatDuration(startVal)} → ${formatDuration(endVal)} · ${(endVal - startVal).toFixed(1)}s)` : ''}
                            </label>
                            {isTrimmed && (
                              <button
                                onClick={() => { setTrimStart(null); setTrimEnd(null); }}
                                className="text-[10px] text-white/40 hover:text-white/80 bg-transparent border-none cursor-pointer"
                              >
                                Reset
                              </button>
                            )}
                          </div>
                          {maxDur > 0 ? (
                            <div className="relative h-5 flex items-center select-none">
                              <div className="w-full h-1 rounded-full bg-white/15 relative overflow-hidden">
                                <div
                                  className="absolute top-0 bottom-0 bg-white/75 rounded-full"
                                  style={{ left: `${startPct}%`, width: `${Math.max(1, endPct - startPct)}%` }}
                                />
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={maxDur}
                                step={step}
                                value={startVal}
                                onChange={e => {
                                  const next = parseFloat(e.target.value);
                                  const clamped = Math.min(next, Math.max(0, endVal - step));
                                  setTrimStart(clamped <= 0.05 ? null : parseFloat(clamped.toFixed(1)));
                                }}
                                className="trim-dual-slider"
                                aria-label="Trim start"
                              />
                              <input
                                type="range"
                                min={0}
                                max={maxDur}
                                step={step}
                                value={endVal}
                                onChange={e => {
                                  const next = parseFloat(e.target.value);
                                  const clamped = Math.max(next, startVal + step);
                                  setTrimEnd(clamped >= maxDur - 0.05 ? null : parseFloat(clamped.toFixed(1)));
                                }}
                                className="trim-dual-slider"
                                aria-label="Trim end"
                              />
                            </div>
                          ) : (
                            <span className="text-[10px] text-white/25">Import a media file to trim timeline</span>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {/* Output path */}
                  <div className="encoder-field">
                    <label className="encoder-label">Output Folder</label>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-white/40 truncate flex-1">{outputDir || 'Not selected'}</span>
                      <button
                        onClick={browseOutputFolder}
                        className="text-[10px] text-white/40 hover:text-white/70 bg-white/5 hover:bg-white/10 px-3 py-1.5 rounded-full transition-colors border-none cursor-pointer flex-shrink-0"
                      >
                        Browse
                      </button>
                    </div>
                  </div>

                  {/* Filename */}
                  <div className="encoder-field">
                    <label className="encoder-label">Output Filename</label>
                    <div className="flex items-center gap-1">
                      <input
                        type="text" value={outputFilename}
                        onChange={e => setOutputFilename(e.target.value)}
                        className="encoder-input flex-1"
                        placeholder="output"
                      />
                      <span className="text-xs text-white/30">.{outputContainer}</span>
                    </div>
                  </div>

                  {validationError && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-400/25 text-amber-200/90 text-[11px]">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                      <span>{validationError}</span>
                    </div>
                  )}

                  {/* Start button */}
                  <button
                    onClick={startConversion}
                    disabled={!sourceFile || !outputDir || Boolean(validationError)}
                    className="w-full py-2.5 rounded-lg text-sm font-medium transition-all border-none cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed bg-white/10 hover:bg-white/15 text-white/80 hover:text-white"
                  >
                    Start Conversion
                  </button>
                </div>

              </motion.div>
            )}


            {/* ═══════════ QUEUE TAB ═══════════ */}
            {activeTab === 'queue' && (
              <motion.div key="queue" variants={tabContentVariants} initial="initial" animate="animate" exit="exit" transition={tabTransition} className="h-full flex flex-col w-[72%] mx-auto">

                {/* Header */}
                <div className="flex items-center justify-between mb-3">
                  <span className="text-sm text-white/50 font-medium">Conversion Queue</span>
                  {queue.length > 0 && (
                    <button
                      onClick={clearCompleted}
                      className="text-[10px] text-white/30 hover:text-white/60 border-none bg-transparent cursor-pointer transition-colors"
                    >
                      Clear Completed
                    </button>
                  )}
                </div>

                {/* Empty state */}
                {queue.length === 0 && (
                  <div className="flex flex-col items-center justify-center flex-1 gap-3 py-12">
                    <OctagonAlertIcon className="w-8 h-8 text-white/10" />
                    <span className="text-xs text-white/25">No jobs in queue</span>
                    <span className="text-[10px] text-white/15">Start a conversion from the Export tab</span>
                  </div>
                )}

                {/* Queue items */}
                {queue.length > 0 && (
                  <div className="dl-scroll-area pr-2">
                    {queue.map(item => (
                      <div key={item.id} className="dl-item flex-col items-stretch !h-auto !py-3 !px-4 !gap-2 mb-2">
                        <div className="flex items-center justify-between w-full">
                          <span className="text-xs text-white/60 truncate flex-1 mr-2">{item.inputName} &rarr; {item.outputName}</span>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {item.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5 text-green-400/60" />}
                            {item.status === 'error' && <AlertCircle className="w-3.5 h-3.5 text-red-400/60" />}
                            {item.status === 'cancelled' && <CircleStop className="w-3.5 h-3.5 text-white/20" />}
                            {(item.status === 'active' || item.status === 'queued') && (
                              <button
                                onClick={() => cancelJob(item.id)}
                                className="dl-btn cancel"
                                title="Cancel"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Progress bar */}
                        {item.status === 'active' && item.progress && (
                          <div className="w-full flex flex-col gap-1 mt-1">
                            <div className="dl-progress-track">
                              <div
                                className="dl-progress-fill"
                                style={{ width: `${item.progress.percent}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between text-[10px] text-white/25">
                              <span>{item.progress.percent.toFixed(1)}%</span>
                              <span>{item.progress.fps < 10 ? item.progress.fps.toFixed(1) : item.progress.fps.toFixed(0)} fps · {item.progress.speed < 0.1 ? item.progress.speed.toFixed(3) : item.progress.speed.toFixed(1)}x · ETA {formatETA(item.progress.eta)}</span>
                            </div>
                          </div>
                        )}

                        {item.status === 'completed' && item.outputSize != null && (
                          <span className="text-[10px] text-green-400/40 w-full">✓ Completed · {formatBytes(item.outputSize)}</span>
                        )}

                        {item.status === 'error' && item.error && (
                          <span className="text-[10px] text-red-400/40 w-full">{item.error}</span>
                        )}

                        {item.status === 'cancelled' && (
                          <span className="text-[10px] text-white/20 w-full">Cancelled</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </motion.div>
            )}

          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}
