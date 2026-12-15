'use strict';

/**
 * aether-media-encoder.cjs
 * ────────────────────────
 * Clean IPC orchestrator for the Media Encoder feature.
 *
 * Submodules:
 * - `./encoder/codec-profiles.cjs`  Codec rules, sanitization, container compatibility
 * - `./encoder/ffmpeg-builder.cjs`  FFmpeg CLI construction, progress parser, job validator
 * - `./encoder/capabilities.cjs`    Concurrent hardware encoder probing
 */

const { dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { getFfmpegPath, getFfprobePath } = require('../core/ffmpegPaths');
const {
  sanitizeDownloadFileName,
  killProcessTreeAsync,
  killProcessTreeSync,
} = require('./download-safety-helpers.cjs');
const {
  getEffectiveDurationSeconds,
  parseProgressLine,
  validateJobAgainstProbe,
  buildFfmpegArgs,
} = require('./encoder/ffmpeg-builder.cjs');
const { detectEncoderCapabilities } = require('./encoder/capabilities.cjs');
const { getPickerDefaultPath, recordPickerSelection } = require('./picker-paths.cjs');

const MAX_CONCURRENT_JOBS = 1;
const activeProcesses = new Map(); // jobId -> ChildProcess
const pendingQueue = [];           // Array<{ event, job }>
const probeCache = new Map();      // resolved filePath -> ffprobe JSON

function killAllEncoderProcesses() {
  pendingQueue.length = 0;
  for (const [jobId, proc] of activeProcesses.entries()) {
    try {
      proc.isCancelled = true;
      killProcessTreeSync(proc);
    } catch { }
    activeProcesses.delete(jobId);
  }
}

/**
 * Resolve an unused output file path by appending `(1)`, `(2)`... if the target
 * already exists on disk (and never matches `inputPath`).
 */
function resolveUniqueOutputPath(rawOutputPath, inputPath) {
  const dir = path.dirname(rawOutputPath);
  const ext = path.extname(rawOutputPath);
  const base = path.basename(rawOutputPath, ext);
  const safeFile = sanitizeDownloadFileName(`${base}${ext}`, {
    fallbackBase: 'converted_output',
    fallbackExt: ext,
    maxUtf8Bytes: 180,
  });
  const safeExt = path.extname(safeFile);
  const safeStem = path.basename(safeFile, safeExt);
  const resolvedInput = path.resolve(inputPath || '');

  let candidate = path.join(dir, safeFile);
  let counter = 1;
  while (
    counter < 1000 &&
    (path.resolve(candidate) === resolvedInput || fs.existsSync(candidate))
  ) {
    candidate = path.join(dir, `${safeStem} (${counter})${safeExt}`);
    counter++;
  }
  return candidate;
}

const registeredEncoderIpc = new WeakSet();

function registerEncoderIPC(ipcMain, getWin, options = {}) {
  if (!ipcMain || registeredEncoderIpc.has(ipcMain)) return;
  registeredEncoderIpc.add(ipcMain);
  const pathAccessGuard = options && options.pathAccessGuard ? options.pathAccessGuard : null;

  const pumpQueue = () => {
    while (activeProcesses.size < MAX_CONCURRENT_JOBS && pendingQueue.length > 0) {
      const next = pendingQueue.shift();
      if (next && !next.event.sender.isDestroyed()) {
        runJob(next.event, next.job);
      }
    }
  };

  const runJob = (event, job) => {
    // Re-resolve collision-safe path right when job begins executing
    try {
      job.outputPath = resolveUniqueOutputPath(job.outputPath, job.inputPath);
    } catch { /* keep sanitized path */ }

    const cachedProbe = probeCache.get(path.resolve(job.inputPath)) || null;
    const validationError = validateJobAgainstProbe(job, cachedProbe);
    if (validationError) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-error', { jobId: job.id, error: validationError });
      }
      pumpQueue();
      return;
    }

    const outDir = path.dirname(path.resolve(job.outputPath));
    if (pathAccessGuard && typeof pathAccessGuard.isOutputDirectoryAuthorized === 'function' && !pathAccessGuard.isOutputDirectoryAuthorized(outDir)) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-error', {
          jobId: job.id,
          error: 'Output directory is not authorized for write operations',
        });
      }
      pumpQueue();
      return;
    }

    try {
      if (!fs.existsSync(outDir)) {
        fs.mkdirSync(outDir, { recursive: true });
      }
    } catch (mkdirErr) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-error', {
          jobId: job.id,
          error: `Cannot create output directory: ${mkdirErr.message}`,
        });
      }
      pumpQueue();
      return;
    }

    const ffmpegPath = getFfmpegPath();
    const ffmpegArgs = buildFfmpegArgs(job);
    const effectiveDuration = getEffectiveDurationSeconds(job);

    console.log(`[ENCODER] Starting job ${job.id}: ffmpeg ${ffmpegArgs.join(' ')}`);

    let proc;
    try {
      proc = spawn(ffmpegPath, ffmpegArgs, {
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (spawnErr) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-error', {
          jobId: job.id,
          error: `Failed to spawn ffmpeg: ${spawnErr.message}`,
        });
      }
      pumpQueue();
      return;
    }

    activeProcesses.set(job.id, proc);

    let lastProgressSend = 0;
    let progressBuffer = '';
    let fullStderr = '';

    proc.stderr.on('data', (chunk) => {
      if (event.sender.isDestroyed()) {
        proc.isCancelled = true;
        try { proc.kill('SIGTERM'); } catch { }
        return;
      }

      const text = chunk.toString();
      progressBuffer += text;
      fullStderr += text;
      if (fullStderr.length > 8192) {
        fullStderr = fullStderr.slice(-8192);
      }

      const now = Date.now();
      if (now - lastProgressSend < 400) return;
      lastProgressSend = now;

      const lines = progressBuffer.split(/[\r\n]+/);
      progressBuffer = lines.pop() || '';

      for (let i = lines.length - 1; i >= 0; i--) {
        const progress = parseProgressLine(lines[i], effectiveDuration);
        if (progress) {
          event.sender.send('converter:progress', { jobId: job.id, progress });
          break;
        }
      }
    });

    proc.on('close', (code) => {
      activeProcesses.delete(job.id);
      if (event.sender.isDestroyed()) {
        pumpQueue();
        return;
      }

      if (code === 0) {
        let outputSize = 0;
        try {
          outputSize = fs.statSync(job.outputPath).size;
        } catch { }

        if (pathAccessGuard && typeof pathAccessGuard.authorizePath === 'function') {
          pathAccessGuard.authorizePath(job.outputPath, { isMediaFile: true });
        }

        event.sender.send('converter:job-complete', {
          jobId: job.id,
          outputPath: job.outputPath,
          outputSize,
        });
        console.log(`[ENCODER] Job ${job.id} completed (${outputSize} bytes)`);
      } else {
        // Remove partial/empty broken file left behind by failed or cancelled encode
        try {
          if (fs.existsSync(job.outputPath)) fs.unlinkSync(job.outputPath);
        } catch { }

        if (proc.isCancelled) {
          console.log(`[ENCODER] Job ${job.id} exited due to cancellation`);
        } else {
          const allLines = fullStderr.trim().split(/\r?\n/).filter((l) => l.trim());
          const errorLines = allLines.filter((l) =>
            /error|invalid|not found|no such|unrecognized|unsupported|incompatible|unknown|failed|abort|only /i.test(l)
          );
          const summary = errorLines.length > 0
            ? errorLines.slice(-3).join(' | ')
            : allLines.slice(-3).join(' | ');

          event.sender.send('converter:job-error', {
            jobId: job.id,
            error: `FFmpeg exited with code ${code}. ${summary}`,
          });
          console.error(`[ENCODER] Job ${job.id} failed with code ${code}:\n${allLines.slice(-10).join('\n')}`);
        }
      }

      pumpQueue();
    });

    proc.on('error', (err) => {
      activeProcesses.delete(job.id);
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-error', {
          jobId: job.id,
          error: `FFmpeg process error: ${err.message}`,
        });
      }
      pumpQueue();
    });
  };

  ipcMain.handle('converter:get-capabilities', async () => {
    return detectEncoderCapabilities(getFfmpegPath());
  });

  ipcMain.handle('converter:probe', async (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') {
      throw new Error('converter:probe requires a valid file path');
    }
    if (pathAccessGuard && typeof pathAccessGuard.isFileAuthorized === 'function' && !pathAccessGuard.isFileAuthorized(filePath)) {
      throw new Error(`Access to the specified media file is not authorized: ${filePath}`);
    }
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const ffprobePath = getFfprobePath();
    return new Promise((resolve, reject) => {
      const args = [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        '-show_chapters',
        filePath,
      ];

      let stdout = '';
      let stderr = '';
      const proc = spawn(ffprobePath, args, { windowsHide: true });

      const timeout = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new Error('ffprobe timed out after 30 seconds'));
      }, 30000);

      proc.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
      proc.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          return reject(new Error(`ffprobe exited with code ${code}: ${stderr.slice(0, 500)}`));
        }
        try {
          const parsed = JSON.parse(stdout);
          probeCache.set(path.resolve(filePath), parsed);
          resolve(parsed);
        } catch (parseErr) {
          reject(new Error(`Failed to parse ffprobe output: ${parseErr.message}`));
        }
      });

      proc.on('error', (err) => {
        clearTimeout(timeout);
        reject(new Error(`Failed to spawn ffprobe: ${err.message}`));
      });
    });
  });

  ipcMain.on('converter:start', (event, job) => {
    if (!job || !job.id || !job.inputPath || !job.outputPath) {
      event.sender.send('converter:job-error', {
        jobId: job?.id || 'unknown',
        error: 'Invalid job configuration: missing id, inputPath, or outputPath',
      });
      return;
    }

    if (pathAccessGuard && typeof pathAccessGuard.isFileAuthorized === 'function' && !pathAccessGuard.isFileAuthorized(job.inputPath)) {
      event.sender.send('converter:job-error', {
        jobId: job.id,
        error: 'Access to input media file is not authorized',
      });
      return;
    }

    const targetOutputDir = path.dirname(path.resolve(job.outputPath));
    if (pathAccessGuard && typeof pathAccessGuard.isOutputDirectoryAuthorized === 'function' && !pathAccessGuard.isOutputDirectoryAuthorized(targetOutputDir)) {
      event.sender.send('converter:job-error', {
        jobId: job.id,
        error: 'Output directory is not authorized for write operations',
      });
      return;
    }

    if (path.resolve(job.inputPath) === path.resolve(job.outputPath)) {
      event.sender.send('converter:job-error', {
        jobId: job.id,
        error: 'Output path cannot be the same as the input file',
      });
      return;
    }

    if (activeProcesses.size >= MAX_CONCURRENT_JOBS) {
      pendingQueue.push({ event, job });
      if (!event.sender.isDestroyed()) {
        event.sender.send('converter:job-queued', { jobId: job.id });
      }
      return;
    }

    runJob(event, job);
  });

  ipcMain.on('converter:cancel', (_event, jobId) => {
    const qIdx = pendingQueue.findIndex((item) => item.job.id === jobId);
    if (qIdx !== -1) {
      pendingQueue.splice(qIdx, 1);
      return;
    }

    const proc = activeProcesses.get(jobId);
    if (!proc) return;

    console.log(`[ENCODER] Cancelling job ${jobId}`);
    proc.isCancelled = true;
    try { proc.kill('SIGTERM'); } catch { }

    setTimeout(() => {
      if (activeProcesses.has(jobId)) {
        killProcessTreeAsync(proc).catch(() => { });
        activeProcesses.delete(jobId);
      }
    }, 3000);
  });

  ipcMain.handle('converter:pick-output-folder', async () => {
    const win = getWin();
    const defaultDir = getPickerDefaultPath('converterOutput', { fallbackToLast: false });
    const dialogOpts = {
      title: 'Select Output Folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    if (defaultDir) {
      dialogOpts.defaultPath = defaultDir;
    }
    const result = await dialog.showOpenDialog(win, dialogOpts);
    if (result.canceled || result.filePaths.length === 0) return null;
    const selected = result.filePaths[0];
    if (pathAccessGuard && typeof pathAccessGuard.authorizeDirectory === 'function') {
      pathAccessGuard.authorizeDirectory(selected, { outputDir: true });
    }
    recordPickerSelection('converterOutput', selected, { isDirectory: true });
    return selected;
  });

  ipcMain.handle('converter:get-default-output', async () => {
    const { app } = require('electron');
    const converterOut = path.join(app.getPath('videos'), 'Aether Converted');
    try {
      if (!fs.existsSync(converterOut)) {
        fs.mkdirSync(converterOut, { recursive: true });
      }
    } catch { }
    if (pathAccessGuard && typeof pathAccessGuard.authorizeDirectory === 'function') {
      pathAccessGuard.authorizeDirectory(converterOut, { outputDir: true });
    }
    return converterOut;
  });

  ipcMain.handle('converter:preview-cmd', async (_event, job) => {
    if (!job) return '';
    const ffmpegPath = getFfmpegPath();
    const args = buildFfmpegArgs(job);
    return `"${ffmpegPath}" ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`;
  });
}

module.exports = {
  registerEncoderIPC,
  buildFfmpegArgs,
  parseProgressLine,
  validateJobAgainstProbe,
  killAllEncoderProcesses,
};
