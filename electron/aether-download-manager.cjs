'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { sanitizeFilePath, checkAvailableDiskSpace } = require('./download-safety-helpers.cjs');
const {
  cachedDnsResolve,
  detectCDN,
  sanitizeDownloadHeaders,
  attachSocketTuning,
} = require('./download/network-tuning.cjs');
const { MemoryGovernor, WriteCoalescer } = require('./download/disk-io.cjs');
const {
  SpeedTracker,
  RetryEngine,
  computeOptimalThreads,
  BandwidthAutoTuner,
} = require('./download/throughput-controller.cjs');

/**
 * DynamicDownloader — High-throughput segmented HTTP/HTTPS download engine.
 *
 * Architecture:
 * - `./download/network-tuning.cjs`      DNS caching, CDN profiling, header hygiene, socket tuning
 * - `./download/disk-io.cjs`             Memory budget governor & serialized coalesced disk writer
 * - `./download/throughput-controller.cjs` Rolling speed tracker, circuit breaker, hill-climbing auto-tuner
 */
class DynamicDownloader {
  constructor(options) {
    this.downloadId = options.downloadId;
    this.finalUrl = options.finalUrl instanceof URL
      ? options.finalUrl
      : (typeof options.finalUrl === 'string' && /^https?:\/\//i.test(options.finalUrl)
          ? new URL(options.finalUrl)
          : options.finalUrl);
    this.originalUrl = options.originalUrl || options.finalUrl;
    this.allowedRoot = options.allowedRoot ? path.resolve(options.allowedRoot) : null;
    this.filePath = sanitizeFilePath(options.filePath, this.allowedRoot);
    this.totalBytes = options.totalBytes;
    this.headers = sanitizeDownloadHeaders(options.headers || {}, { preserveOrigin: false });
    this.httpAgent = options.proxyHttpAgent;
    this.httpsAgent = options.proxyHttpsAgent;
    this.maxThreads = Math.max(1, Math.min(32, Number(options.threadCount) || 16));
    this.adaptiveThreads = options.adaptiveThreads !== false;
    this.supportsRanges = options.supportsRanges !== false;
    this.abortController = options.abortController;

    this.onProgress = options.onProgress || (() => { });
    this.onComplete = options.onComplete || (() => { });
    this.onError = options.onError || (() => { });

    this.segments = [];
    this.fd = null;
    this.downloadedBytes = 0;
    this.lastReportedPct = -1;

    this.activeWorkers = 0;
    this.isFinished = false;
    this.isAborted = false;

    this.MIN_SPLIT_SIZE = 2 * 1024 * 1024; // 2 MB minimum split granularity

    this.stateFilePath = this.filePath + '.aether-dl';
    this.lastStateSaveTime = 0;

    const alphaMap = { smooth: 0.1, balanced: 0.3, responsive: 0.7 };
    this.speedTracker = new SpeedTracker(alphaMap[options.speedSmoothing] || 0.3);

    const budgetBytes = (options.memoryBudget || 64) * 1024 * 1024;
    this.memoryGovernor = new MemoryGovernor(budgetBytes);

    const maxRetries = options.maxRetries || 10;
    this.retryEngine = new RetryEngine(maxRetries, 5, 30000);

    // Default to 512 KB coalescing window (bounded by memory budget)
    this.writeBufferSize = (options.writeBuffer || 512) * 1024;
    this.writeCoalescer = null;

    this.diskSpaceCheck = options.diskSpaceCheck !== false;
    this.cdnProfile = options.cdnProfile || null;

    this.segmentSpeeds = new Map();
    this._lockFilePath = this.filePath + '.lock';

    this._urlRefreshInProgress = false;
    this._lastUrlRefresh = 0;
    this._urlRefreshCooldown = 10000;

    this.autoTuner = new BandwidthAutoTuner({ minSplitSize: this.MIN_SPLIT_SIZE });
    this._tunerTimer = null;

    this._prewarmDns();
  }

  /* ─── DNS & URL Refresh ────────────────────────────────────────── */
  async _prewarmDns() {
    try {
      await cachedDnsResolve(this.finalUrl.hostname);
    } catch { /* non-fatal */ }
  }

  async _refreshUrl() {
    if (this._urlRefreshInProgress) return false;
    if (Date.now() - this._lastUrlRefresh < this._urlRefreshCooldown) return false;

    const origStr = this.originalUrl.toString();
    const currStr = this.finalUrl.toString();
    if (origStr === currStr) return false;

    this._urlRefreshInProgress = true;
    this._lastUrlRefresh = Date.now();

    try {
      console.log(`[DL][URL-REFRESH] Re-resolving original URL: ${origStr.substring(0, 80)}`);
      const freshUrl = await this._followRedirects(this.originalUrl);
      if (freshUrl && freshUrl.toString() !== currStr) {
        console.log(`[DL][URL-REFRESH] New CDN URL: ${freshUrl.toString().substring(0, 80)}`);
        this.finalUrl = freshUrl;
        await cachedDnsResolve(freshUrl.hostname).catch(() => { });
        this._urlRefreshInProgress = false;
        return true;
      }
    } catch (e) {
      console.warn(`[DL][URL-REFRESH] Failed: ${e.message}`);
    }
    this._urlRefreshInProgress = false;
    return false;
  }

  _followRedirects(startUrl, maxRedirects = 8) {
    return new Promise((resolve) => {
      const follow = (currentUrl, count) => {
        if (count >= maxRedirects) return resolve(currentUrl);
        const client = currentUrl.protocol === 'http:' ? http : https;
        const agent = currentUrl.protocol === 'http:' ? this.httpAgent : this.httpsAgent;
        const req = client.request(currentUrl, {
          method: 'GET',
          headers: { ...this.headers, range: 'bytes=0-0' },
          agent,
        }, (res) => {
          res.resume();
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            try {
              const nextUrl = new URL(String(res.headers.location).trim(), currentUrl);
              follow(nextUrl, count + 1);
            } catch { resolve(currentUrl); }
          } else {
            resolve(currentUrl);
          }
        });
        req.setTimeout(10000, () => { req.destroy(); resolve(currentUrl); });
        req.on('error', () => resolve(currentUrl));
        req.end();
      };
      follow(startUrl, 0);
    });
  }

  /* ─── State Persistence & Disk Safety ──────────────────────────── */
  saveState() {
    try {
      const state = {
        version: 2,
        totalBytes: this.totalBytes,
        downloadedBytes: this.downloadedBytes,
        segments: this.segments.map((seg) => ({
          id: seg.id,
          start: seg.start,
          end: seg.end,
          current: seg.current,
          status: seg.status === 'completed' ? 'completed' : 'idle',
        })),
      };
      const tmpPath = this.stateFilePath + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(state), 'utf8');
      fs.renameSync(tmpPath, this.stateFilePath);
    } catch (e) {
      console.warn(`[DL][WARN] Failed to save state: ${e.message}`);
    }
  }

  loadState() {
    if (!this.supportsRanges) return false;
    try {
      if (fs.existsSync(this.stateFilePath) && fs.existsSync(this.filePath)) {
        const state = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8'));
        if (state.totalBytes !== this.totalBytes) return false;
        const fileStat = fs.statSync(this.filePath);
        if (this.totalBytes > 0 && fileStat.size !== this.totalBytes) {
          console.warn(`[DL][WARN] State file size mismatch: expected ${this.totalBytes}, got ${fileStat.size}. Starting fresh.`);
          return false;
        }

        this.downloadedBytes = state.downloadedBytes || 0;
        this.segments = state.segments.map((seg) => ({
          ...seg,
          req: null,
          res: null,
          retryCount: 0,
          pendingBytes: 0,
          isPaused: false,
          bytesThisSession: 0,
          startTime: 0,
        }));
        return true;
      }
    } catch (e) {
      console.warn(`[DL][WARN] Failed to load state: ${e.message}`);
    }
    return false;
  }

  _checkDiskSpace() {
    const check = checkAvailableDiskSpace(path.dirname(this.filePath), this.totalBytes, 1.05);
    if (!check.ok && check.errorMessage) {
      throw new Error(check.errorMessage);
    }
  }

  _acquireLock() {
    try {
      if (fs.existsSync(this._lockFilePath)) {
        const lockAge = Date.now() - fs.statSync(this._lockFilePath).mtimeMs;
        if (lockAge < 5 * 60 * 1000) {
          throw new Error(`File is already being downloaded (lock exists): ${this.filePath}`);
        }
        console.warn(`[DL][WARN] Removing stale lock file (${Math.round(lockAge / 1000)}s old)`);
      }
      fs.writeFileSync(this._lockFilePath, JSON.stringify({
        pid: process.pid,
        downloadId: this.downloadId,
        startTime: Date.now(),
      }));
    } catch (e) {
      if (e.message.includes('already being downloaded')) throw e;
    }
  }

  _releaseLock() {
    try { fs.unlinkSync(this._lockFilePath); } catch { }
  }

  /* ─── Main Entry Point ─────────────────────────────────────────── */
  async start() {
    try {
      if (this.diskSpaceCheck) this._checkDiskSpace();
      this._acquireLock();

      const resumed = this.loadState();

      if (resumed) {
        console.log(`[DL][INFO] Resuming download. ${this.downloadedBytes}/${this.totalBytes} bytes already downloaded.`);
        this.fd = fs.openSync(this.filePath, 'r+');
      } else {
        this.fd = fs.openSync(this.filePath, 'w');
        if (this.totalBytes > 0) {
          fs.ftruncateSync(this.fd, this.totalBytes);
        } else {
          this.maxThreads = 1;
        }

        if (this.totalBytes > 0 && this.maxThreads > 1 && this.supportsRanges) {
          const initialThreads = this.adaptiveThreads
            ? computeOptimalThreads(this.totalBytes, this.maxThreads)
            : Math.max(1, Math.min(this.maxThreads, Math.floor(this.totalBytes / this.MIN_SPLIT_SIZE) || 1));
          const chunkSize = Math.ceil(this.totalBytes / initialThreads);

          for (let i = 0; i < initialThreads; i++) {
            const start = i * chunkSize;
            const end = (i === initialThreads - 1) ? this.totalBytes - 1 : (start + chunkSize - 1);
            if (start <= end) {
              this.segments.push({
                id: i,
                start,
                end,
                current: start,
                status: 'idle',
                req: null,
                res: null,
                retryCount: 0,
                pendingBytes: 0,
                isPaused: false,
                bytesThisSession: 0,
                startTime: 0,
              });
            }
          }

          console.log(`[DL][INFO] Starting ${initialThreads} initial threads (cap: ${this.maxThreads}, file: ${Math.round(this.totalBytes / 1024 / 1024)}MB, adaptive=${this.adaptiveThreads})`);
        } else {
          this.segments.push({
            id: 0,
            start: 0,
            end: this.totalBytes > 0 ? this.totalBytes - 1 : -1,
            current: 0,
            status: 'idle',
            req: null,
            res: null,
            retryCount: 0,
            pendingBytes: 0,
            isPaused: false,
            bytesThisSession: 0,
            startTime: 0,
          });
        }

        this.saveState();
      }

      this.writeCoalescer = new WriteCoalescer(this.fd, this.memoryGovernor, this.writeBufferSize);

      for (const seg of this.segments) {
        if (seg.status !== 'completed') {
          this.startWorker(seg);
        }
      }

      // Live bandwidth auto-tuner & stall watchdog (active only when multi-segment range is supported)
      if (this.supportsRanges && this.totalBytes > this.MIN_SPLIT_SIZE * 2 && this.maxThreads > 1) {
        this._tunerTimer = setInterval(() => this._runAutoTunerTick(), 2500);
        if (this._tunerTimer.unref) this._tunerTimer.unref();
      }
    } catch (err) {
      this.cleanup();
      this.onError(err);
    }
  }

  /* ─── Segment Worker ───────────────────────────────────────────── */
  startWorker(segment) {
    if (this.checkAborted() || this.isFinished) return;

    if (segment.end !== -1 && segment.current > segment.end) {
      segment.status = 'completed';
      this.checkAndSplit(segment);
      return;
    }

    if (this.memoryGovernor.isUnderHeapPressure()) {
      console.warn(`[DL][WARN] Heap pressure detected, delaying segment ${segment.id} start`);
      setTimeout(() => {
        if (!this.checkAborted() && !this.isFinished) this.startWorker(segment);
      }, 1500);
      return;
    }

    segment.status = 'downloading';
    segment.startTime = Date.now();
    segment.bytesThisSession = 0;
    const workerToken = (segment.workerToken || 0) + 1;
    segment.workerToken = workerToken;
    this.segmentSpeeds.delete(segment.id);
    this.activeWorkers++;

    const isHttp = this.finalUrl.protocol === 'http:';
    const dlClient = isHttp ? http : https;
    const agent = isHttp ? this.httpAgent : this.httpsAgent;

    const headers = { ...this.headers };
    if (segment.end !== -1) {
      headers['range'] = `bytes=${segment.current}-${segment.end}`;
    } else if (segment.current > 0) {
      headers['range'] = `bytes=${segment.current}-`;
    }

    const req = dlClient.request(this.finalUrl, { method: 'GET', headers, agent }, (res) => {
      if (segment.workerToken !== workerToken) {
        res.destroy();
        return;
      }
      segment.res = res;

      if (this.checkAborted()) {
        res.destroy();
        return;
      }

      if (!this.cdnProfile) {
        this.cdnProfile = detectCDN(res.headers);
        console.log(`[DL][INFO] CDN detected: ${this.cdnProfile.name} (max ${this.cdnProfile.maxConns} conns)`);
      }

      if (res.headers['content-range']) {
        const rangeMatch = String(res.headers['content-range']).match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/);
        if (rangeMatch) {
          const rangeStart = parseInt(rangeMatch[1], 10);
          const drift = Math.abs(rangeStart - segment.current);
          if (drift > 0 && drift <= 20 * 1024 * 1024) {
            if (rangeStart > segment.current) {
              this.downloadedBytes += (rangeStart - segment.current);
            }
            segment.current = rangeStart;
          } else if (drift > 20 * 1024 * 1024) {
            console.warn(`[DL][WARN] Content-Range mismatch too large: expected ${segment.current}, got ${rangeStart}`);
            res.resume();
            this.handleWorkerError(segment, new Error('Range mismatch'));
            return;
          }
        }
      }

      if (res.statusCode >= 400 && res.statusCode !== 416) {
        res.resume();
        this.handleWorkerError(segment, new Error(`HTTP ${res.statusCode}`));
        return;
      }

      if (res.statusCode === 200 && headers['range'] && segment.current > 0) {
        res.resume();
        this.handleWorkerError(segment, new Error('Server does not support resuming. Please restart the download.'));
        return;
      }

      if (res.statusCode === 416) {
        res.resume();
        segment.status = 'completed';
        this.activeWorkers--;
        this.checkAndSplit(segment);
        return;
      }

      this.retryEngine.recordSuccess();
      segment.retryCount = 0;

      res.on('data', (chunk) => {
        if (segment.workerToken !== workerToken || this.checkAborted()) {
          res.destroy();
          return;
        }

        // Clamp chunk size strictly within segment.end boundary if upstream over-sent
        let effectiveChunk = chunk;
        if (segment.end !== -1) {
          const remainingAllowed = (segment.end - segment.current) + 1;
          if (remainingAllowed <= 0) {
            res.destroy();
            return;
          }
          if (chunk.length > remainingAllowed) {
            effectiveChunk = chunk.subarray(0, remainingAllowed);
          }
        }

        const writeOffset = segment.current;
        const bytesWritten = effectiveChunk.length;

        segment.current += bytesWritten;
        segment.bytesThisSession += bytesWritten;
        this.downloadedBytes += bytesWritten;

        this._updateSegmentSpeed(segment.id, segment.bytesThisSession);

        const overBudget = this.memoryGovernor.add(bytesWritten);
        if (overBudget && !segment.isPaused) {
          segment.isPaused = true;
          res.pause();
        }

        if (this.writeCoalescer) {
          this.writeCoalescer.write(effectiveChunk, writeOffset).then(() => {
            if (segment.isPaused && this.memoryGovernor.shouldResume()) {
              segment.isPaused = false;
              try { res.resume(); } catch { }
            }
          }).catch((err) => {
            if (!this.checkAborted()) res.destroy(err);
          });
        } else {
          this.memoryGovernor.release(bytesWritten);
        }

        this.reportProgress();

        if (segment.end !== -1 && segment.current > segment.end) {
          res.destroy();
        }
      });

      res.on('end', () => {
        if (segment.workerToken !== workerToken) return;
        if (segment.status !== 'completed' && segment.status !== 'idle') {
          const incompleteSegment = segment.end !== -1 && segment.current <= segment.end;
          const incompleteTotal = segment.end === -1 && this.totalBytes > 0 && this.downloadedBytes < this.totalBytes;
          if (incompleteSegment || incompleteTotal) {
            this.handleWorkerError(
              segment,
              new Error(`Premature EOF at offset ${segment.current}${segment.end !== -1 ? `/${segment.end}` : ''}`),
              workerToken
            );
            return;
          }
          segment.status = 'completed';
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
          this.checkAndSplit(segment);
        }
      });

      res.on('close', () => {
        if (segment.workerToken !== workerToken) return;
        if (segment.status === 'downloading') {
          if (segment.end !== -1 && segment.current > segment.end) {
            segment.status = 'completed';
            this.activeWorkers = Math.max(0, this.activeWorkers - 1);
            this.checkAndSplit(segment);
          } else {
            this.handleWorkerError(
              segment,
              new Error('Upstream response closed before segment completed'),
              workerToken
            );
          }
        }
      });

      res.on('error', (err) => {
        this.handleWorkerError(segment, err, workerToken);
      });
    });

    attachSocketTuning(req, { connectTimeoutMs: 15000, readTimeoutMs: 30000 });
    req.on('error', (err) => this.handleWorkerError(segment, err, workerToken));

    segment.req = req;
    req.end();
  }

  /* ─── Bandwidth Auto-Tuner & Tail Rebalancing ──────────────────── */
  _runAutoTunerTick() {
    if (this.checkAborted() || this.isFinished) return;

    const effectiveMaxWorkers = Math.min(
      this.maxThreads,
      this.cdnProfile?.maxConns || 32
    );

    const { scaleSplits, stallSegmentIds } = this.autoTuner.evaluate({
      now: Date.now(),
      segments: this.segments,
      getSegmentSpeed: (id) => this._getSegmentSpeed(id),
      aggregateSpeedBps: this.speedTracker.ewma,
      activeWorkers: this.activeWorkers,
      effectiveMaxWorkers,
      adaptiveThreads: this.adaptiveThreads,
      recentlyRateLimited: this.retryEngine.wasRecentlyRateLimited(20000),
    });

    // Recycle stalled workers on fresh sockets immediately instead of waiting 30s
    for (const segId of stallSegmentIds) {
      const stalledSeg = this.segments.find((s) => s.id === segId);
      if (stalledSeg && stalledSeg.status === 'downloading' && stalledSeg.req) {
        console.log(`[DL][WATCHDOG] Recycling stalled segment ${stalledSeg.id} (${Math.round(this._getSegmentSpeed(stalledSeg.id) / 1024)} KB/s)`);
        stalledSeg.workerToken = (stalledSeg.workerToken || 0) + 1;
        stalledSeg.status = 'idle';
        try { stalledSeg.req.destroy(); } catch { }
        stalledSeg.req = null;
        stalledSeg.res = null;
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        this.startWorker(stalledSeg);
      }
    }

    // Ramp up connections dynamically when per-connection bandwidth is throttled
    for (let i = 0; i < scaleSplits; i++) {
      if (this.activeWorkers >= effectiveMaxWorkers) break;
      const newSeg = {
        id: this.segments.length,
        start: 0,
        end: -1,
        current: 0,
        status: 'idle',
        req: null,
        res: null,
        retryCount: 0,
        pendingBytes: 0,
        isPaused: false,
        bytesThisSession: 0,
        startTime: 0,
      };
      if (this._stealWorkForSegment(newSeg)) {
        this.segments.push(newSeg);
      } else {
        break;
      }
    }
  }

  _updateSegmentSpeed(segId, totalBytesThisSession) {
    const now = Date.now();
    let entry = this.segmentSpeeds.get(segId);
    if (!entry) {
      entry = { ewma: 0, lastBytes: 0, lastTime: now };
      this.segmentSpeeds.set(segId, entry);
    }

    const elapsed = (now - entry.lastTime) / 1000;
    if (elapsed < 0.4) return;

    const instantBps = Math.max(0, totalBytesThisSession - entry.lastBytes) / elapsed;
    entry.ewma = entry.ewma === 0 ? instantBps : 0.35 * instantBps + 0.65 * entry.ewma;
    entry.lastBytes = totalBytesThisSession;
    entry.lastTime = now;
  }

  _getSegmentSpeed(segId) {
    const entry = this.segmentSpeeds.get(segId);
    return entry ? entry.ewma : 0;
  }

  /* ─── Error Handling & URL Refresh ─────────────────────────────── */
  handleWorkerError(segment, err, workerToken = null) {
    if (workerToken != null && segment.workerToken !== workerToken) return;
    if (segment.status === 'idle') return;

    segment.workerToken = (segment.workerToken || 0) + 1;
    this.activeWorkers = Math.max(0, this.activeWorkers - 1);
    segment.status = 'idle';
    segment.req = null;
    segment.res = null;

    if (this.checkAborted() || this.isFinished) return;

    segment.retryCount = (segment.retryCount || 0) + 1;

    const msg = err?.message || '';
    const is403 = msg.includes('403') || msg.includes('401');

    if (is403 && segment.retryCount <= 2) {
      console.log(`[DL][URL-REFRESH] 403 detected on segment ${segment.id}, attempting URL refresh...`);
      this._refreshUrl().then((refreshed) => {
        if (this.checkAborted() || this.isFinished) return;
        if (refreshed) {
          for (const seg of this.segments) {
            if (seg.status === 'idle') seg.retryCount = 0;
          }
        }
        const delay = refreshed ? 1000 : 3000 * Math.pow(2, segment.retryCount);
        setTimeout(() => {
          if (!this.checkAborted() && !this.isFinished) this.startWorker(segment);
        }, delay);

        if (refreshed) {
          setTimeout(() => {
            if (!this.checkAborted() && !this.isFinished) {
              for (const seg of this.segments) {
                if (seg !== segment && seg.status === 'idle' && seg.current <= seg.end) {
                  this.startWorker(seg);
                }
              }
            }
          }, 1500);
        }
      }).catch(() => {
        const delay = 3000 * Math.pow(2, segment.retryCount);
        setTimeout(() => {
          if (!this.checkAborted() && !this.isFinished) this.startWorker(segment);
        }, delay);
      });
      return;
    }

    const decision = this.retryEngine.evaluate(segment, err);
    console.warn(`[DL][RETRY] Segment ${segment.id}: ${decision.reason}`);

    if (decision.fatal) {
      segment.status = 'failed';
      console.error(`[DL][FATAL] Segment ${segment.id}: ${decision.reason}`);

      const allDead = this.segments.every((seg) => seg.status === 'completed' || seg.status === 'failed');
      const anyStillRunning = this.segments.some(
        (seg) => seg.status === 'downloading' || (seg.status === 'idle' && seg.current <= seg.end)
      );

      if (allDead && !anyStillRunning) {
        this.cleanup();
        this.onError(new Error(decision.reason));
      } else {
        setTimeout(() => {
          if (!this.checkAborted() && !this.isFinished) {
            this._refreshUrl().then((refreshed) => {
              if (!this.checkAborted() && !this.isFinished) {
                if (refreshed) {
                  segment.status = 'idle';
                  segment.retryCount = 0;
                  this.startWorker(segment);
                } else {
                  const allOthersDead = this.segments
                    .filter((s) => s.id !== segment.id)
                    .every((s) => s.status === 'completed' || s.status === 'failed');
                  if (allOthersDead) {
                    this.cleanup();
                    this.onError(new Error('All segments failed permanently.'));
                  }
                }
              }
            }).catch(() => { });
          }
        }, 15000);
      }
      return;
    }

    if (decision.shouldRetry) {
      setTimeout(() => {
        if (!this.checkAborted() && !this.isFinished) this.startWorker(segment);
      }, decision.delayMs);
    } else if (this.retryEngine.circuitOpen) {
      console.warn(`[DL][WARN] Circuit breaker open. Pausing all segments for ${this.retryEngine.cooldownMs / 1000}s...`);
      this._refreshUrl().catch(() => { });
      setTimeout(() => {
        if (!this.checkAborted() && !this.isFinished) {
          for (const seg of this.segments) {
            if ((seg.status === 'idle' || seg.status === 'failed') && seg.current <= seg.end) {
              seg.status = 'idle';
              seg.retryCount = 0;
              this.startWorker(seg);
            }
          }
        }
      }, this.retryEngine.cooldownMs);
    }
  }

  /* ─── Dynamic Steal-from-Slowest Segmentation ──────────────────── */
  _stealWorkForSegment(idleSegment) {
    let targetSegment = null;
    let targetScore = -1;

    for (const seg of this.segments) {
      if (seg.status === 'downloading' && seg.end !== -1) {
        const remaining = seg.end - seg.current;
        if (remaining <= this.MIN_SPLIT_SIZE * 2) continue;

        const speed = this._getSegmentSpeed(seg.id);
        const score = remaining / (speed + 1);
        if (score > targetScore) {
          targetScore = score;
          targetSegment = seg;
        }
      }
    }

    if (!targetSegment || !targetSegment.req) return false;

    const remaining = targetSegment.end - targetSegment.current;
    const midpoint = targetSegment.current + Math.floor(remaining / 2);
    const originalEnd = targetSegment.end;

    targetSegment.end = midpoint;

    idleSegment.start = midpoint + 1;
    idleSegment.current = midpoint + 1;
    idleSegment.end = originalEnd;
    idleSegment.status = 'idle';
    idleSegment.retryCount = 0;
    idleSegment.bytesThisSession = 0;

    console.log(`[DL][SPLIT] Stealing from segment ${targetSegment.id} (${Math.round(this._getSegmentSpeed(targetSegment.id) / 1024)} KB/s) -> segment ${idleSegment.id} at offset ${midpoint}`);

    targetSegment.workerToken = (targetSegment.workerToken || 0) + 1;
    targetSegment.status = 'idle';
    try { targetSegment.req.destroy(); } catch { }
    targetSegment.req = null;
    targetSegment.res = null;
    this.activeWorkers = Math.max(0, this.activeWorkers - 1);

    this.startWorker(targetSegment);
    this.startWorker(idleSegment);
    return true;
  }

  checkAndSplit(idleSegment) {
    if (this.checkAborted() || this.isFinished) return;

    const allDone = this.segments.every(
      (seg) => seg.status === 'completed' || (seg.end !== -1 && seg.current > seg.end)
    );

    if (allDone) {
      if (!this.isFinished) {
        this.isFinished = true;
        const finalize = async () => {
          try {
            if (this.writeCoalescer) await this.writeCoalescer.flush();
          } catch { }
          this.cleanup({ skipFlush: true });
          this.onComplete(this.filePath, this.totalBytes || this.downloadedBytes);
        };
        finalize();
      }
      return;
    }

    this._stealWorkForSegment(idleSegment);
  }

  /* ─── Progress Reporting & Lifecycle ───────────────────────────── */
  reportProgress() {
    const now = Date.now();
    if (now - this.speedTracker.lastTime < 400) return;

    const smoothedSpeed = this.speedTracker.update(this.downloadedBytes);
    const percent = this.totalBytes > 0
      ? Math.round((this.downloadedBytes / this.totalBytes) * 100)
      : 0;

    if (percent >= this.lastReportedPct) {
      this.lastReportedPct = percent;
      this.onProgress(this.downloadedBytes, this.totalBytes, smoothedSpeed, percent);
    }

    if (now - this.lastStateSaveTime > 1000) {
      this.saveState();
      this.lastStateSaveTime = now;
    }
  }

  checkAborted() {
    if (this.isAborted || (this.abortController && this.abortController.aborted)) {
      if (!this.isAborted) this.abort();
      return true;
    }
    return false;
  }

  abort() {
    this.isAborted = true;
    this.saveState();
    this.cleanup();
  }

  cleanup(options = {}) {
    if (this._tunerTimer) {
      clearInterval(this._tunerTimer);
      this._tunerTimer = null;
    }

    for (const seg of this.segments) {
      if (seg.req) {
        seg.workerToken = (seg.workerToken || 0) + 1;
        seg.status = 'idle';
        try { seg.req.destroy(); } catch { }
        seg.req = null;
        seg.res = null;
      }
    }

    const doClose = () => {
      if (this.fd !== null) {
        try { fs.closeSync(this.fd); } catch { }
        this.fd = null;
      }
      this._releaseLock();
      if (this.isFinished) {
        try { fs.unlinkSync(this.stateFilePath); } catch { }
      }
    };

    if (!options.skipFlush && this.writeCoalescer && !this.isAborted) {
      this.writeCoalescer.flush().catch(() => { }).finally(doClose);
    } else {
      doClose();
    }
  }
}

module.exports = DynamicDownloader;
