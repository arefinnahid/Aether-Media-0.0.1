'use strict';

/**
 * Combines responsive EWMA with a recent sliding window for accurate live speed & ETA.
 */
class SpeedTracker {
  constructor(alpha = 0.3) {
    this.alpha = alpha;
    this.ewma = 0;
    this.lastTime = Date.now();
    this.lastBytes = 0;
    this.peakSpeed = 0;
    this.totalSamples = 0;
    this.speedSum = 0;
  }

  /** Record latest cumulative bytes; return smoothed bytes/sec. */
  update(totalBytes) {
    const now = Date.now();
    const elapsed = (now - this.lastTime) / 1000;
    if (elapsed < 0.1) return this.ewma;

    const deltaBytes = Math.max(0, totalBytes - this.lastBytes);
    const instantBps = deltaBytes / elapsed;
    this.lastTime = now;
    this.lastBytes = totalBytes;

    if (this.totalSamples === 0) {
      this.ewma = instantBps;
    } else {
      this.ewma = this.alpha * instantBps + (1 - this.alpha) * this.ewma;
    }

    this.totalSamples++;
    this.speedSum += instantBps;
    if (instantBps > this.peakSpeed) this.peakSpeed = instantBps;

    return this.ewma;
  }

  getEta(remainingBytes) {
    if (this.ewma <= 0) return Infinity;
    return remainingBytes / this.ewma;
  }

  getAverageSpeed() {
    return this.totalSamples > 0 ? this.speedSum / this.totalSamples : 0;
  }
}

/**
 * Retry policy with circuit breaker and rate-limit backpressure signaling.
 */
class RetryEngine {
  constructor(maxRetries = 10, circuitBreakerThreshold = 5, cooldownMs = 30000) {
    this.maxRetries = maxRetries;
    this.circuitBreakerThreshold = circuitBreakerThreshold;
    this.cooldownMs = cooldownMs;
    this.consecutiveFailures = 0;
    this.circuitOpen = false;
    this.circuitOpenTime = 0;
    this.lastRateLimitAt = 0;
  }

  evaluate(segment, err) {
    const msg = err?.message || '';
    const retryCount = segment.retryCount || 0;

    if (this.circuitOpen) {
      const elapsed = Date.now() - this.circuitOpenTime;
      if (elapsed < this.cooldownMs) {
        return {
          shouldRetry: false,
          delayMs: 0,
          fatal: false,
          reason: `Circuit breaker open (${Math.ceil((this.cooldownMs - elapsed) / 1000)}s remaining)`,
        };
      }
      this.circuitOpen = false;
      this.consecutiveFailures = 0;
    }

    if (retryCount >= this.maxRetries) {
      return {
        shouldRetry: false,
        delayMs: 0,
        fatal: true,
        reason: `Download failed after ${this.maxRetries} attempts. The server may be unreachable.`,
      };
    }

    if (msg.includes('403') || msg.includes('401')) {
      if (retryCount < 3) {
        const delay = 3000 * Math.pow(2, retryCount);
        return {
          shouldRetry: true,
          delayMs: delay,
          fatal: false,
          reason: `Server rejected request (${msg.includes('403') ? '403 Forbidden' : '401 Unauthorized'}), retrying in ${Math.round(delay / 1000)}s...`,
        };
      }
      return {
        shouldRetry: false,
        delayMs: 0,
        fatal: true,
        reason: 'Access denied by server. The download link may have expired.',
      };
    }

    if (msg.includes('416')) {
      return {
        shouldRetry: false,
        delayMs: 0,
        fatal: false,
        reason: 'Range not satisfiable — segment complete',
      };
    }

    if (msg.includes('429') || msg.includes('503')) {
      this.lastRateLimitAt = Date.now();
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= this.circuitBreakerThreshold) {
        this.circuitOpen = true;
        this.circuitOpenTime = Date.now();
        return {
          shouldRetry: false,
          delayMs: 0,
          fatal: false,
          reason: 'Server is rate limiting. Pausing downloads briefly...',
        };
      }
      const delay = Math.min(2000 * Math.pow(2, retryCount), 30000);
      return {
        shouldRetry: true,
        delayMs: delay,
        fatal: false,
        reason: `Server is busy, retrying in ${Math.round(delay / 1000)}s...`,
      };
    }

    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.circuitBreakerThreshold) {
      this.circuitOpen = true;
      this.circuitOpenTime = Date.now();
      return {
        shouldRetry: false,
        delayMs: 0,
        fatal: false,
        reason: 'Multiple connection failures. Pausing downloads briefly...',
      };
    }

    const delay = Math.min(1000 * Math.pow(1.5, retryCount), 15000);
    return {
      shouldRetry: true,
      delayMs: delay,
      fatal: false,
      reason: `Connection interrupted, retrying in ${Math.round(delay / 1000)}s...`,
    };
  }

  recordSuccess() {
    this.consecutiveFailures = 0;
    if (this.circuitOpen) this.circuitOpen = false;
  }

  wasRecentlyRateLimited(windowMs = 20000) {
    return this.lastRateLimitAt > 0 && (Date.now() - this.lastRateLimitAt) < windowMs;
  }
}

/**
 * Compute initial thread count across file-size tiers.
 */
function computeOptimalThreads(totalBytes, maxThreads) {
  if (totalBytes <= 0) return 1;
  const clampedCap = Math.max(1, Math.min(32, maxThreads || 16));

  let optimal;
  if (totalBytes < 8 * 1024 * 1024) {
    optimal = 4;
  } else if (totalBytes < 64 * 1024 * 1024) {
    optimal = Math.min(12, Math.max(6, Math.ceil(totalBytes / (8 * 1024 * 1024))));
  } else if (totalBytes < 512 * 1024 * 1024) {
    optimal = Math.min(16, Math.max(8, Math.ceil(totalBytes / (32 * 1024 * 1024))));
  } else {
    optimal = Math.min(24, Math.max(16, Math.ceil(totalBytes / (48 * 1024 * 1024))));
  }

  return Math.min(optimal, clampedCap);
}

/**
 * Hill-climbing bandwidth auto-scaler and slow-tail watchdog for segmented downloads.
 * Dynamically scales connections up when per-socket speeds are CDN-throttled and stops
 * once aggregate bandwidth saturates or plateaus.
 */
class BandwidthAutoTuner {
  constructor(options = {}) {
    this.minSplitSize = options.minSplitSize || 2 * 1024 * 1024;
    this.lastEvalAt = 0;
    this.lastWorkerCount = 0;
    this.lastAggregateSpeed = 0;
    this.saturationLocked = false;
    this.scaleSteps = 0;
  }

  /**
   * Evaluate whether active segments need scaling up or tail rebalancing.
   * Returns `{ scaleSplits: number, stallSegmentIds: number[] }`.
   */
  evaluate({
    now,
    segments,
    getSegmentSpeed,
    aggregateSpeedBps,
    activeWorkers,
    effectiveMaxWorkers,
    adaptiveThreads,
    recentlyRateLimited,
  }) {
    const result = { scaleSplits: 0, stallSegmentIds: [] };
    if (now - this.lastEvalAt < 2500) return result;
    this.lastEvalAt = now;

    const active = segments.filter((s) => s.status === 'downloading' && s.end !== -1);
    if (active.length === 0) return result;

    // 1. Detect genuinely stalled active workers (>5s old, <8 KB/s) when other segments exist
    //    or remaining bytes are sizable — recycle them instead of waiting 30s for read timeout.
    const speeds = active.map((s) => ({ seg: s, speed: getSegmentSpeed(s.id), age: now - (s.startTime || now) }));
    const sortedSpeeds = speeds.map((x) => x.speed).filter((x) => x > 0).sort((a, b) => a - b);
    const medianSpeed = sortedSpeeds.length > 0 ? sortedSpeeds[Math.floor(sortedSpeeds.length / 2)] : 0;

    for (const item of speeds) {
      const remaining = item.seg.end - item.seg.current;
      if (
        item.age >= 6000 &&
        remaining > this.minSplitSize &&
        item.speed < 8 * 1024 &&
        (medianSpeed > 40 * 1024 || active.length === 1)
      ) {
        result.stallSegmentIds.push(item.seg.id);
      }
    }

    if (!adaptiveThreads || recentlyRateLimited || this.saturationLocked) {
      return result;
    }

    // 2. Hill-climbing ramp-up:
    //    Only add connections if workers remain under ceiling and previous bump helped (or initial eval).
    const headroom = effectiveMaxWorkers - activeWorkers;
    if (headroom <= 0) return result;

    const splittableCount = active.filter((s) => (s.end - s.current) > this.minSplitSize * 2).length;
    if (splittableCount === 0) return result;

    const perWorkerSpeed = activeWorkers > 0 ? aggregateSpeedBps / activeWorkers : aggregateSpeedBps;
    const clearlyThrottledPerConn = perWorkerSpeed > 0 && perWorkerSpeed < 1.5 * 1024 * 1024;

    if (this.scaleSteps === 0) {
      if (clearlyThrottledPerConn || aggregateSpeedBps > 0) {
        result.scaleSplits = Math.min(2, headroom, splittableCount);
      }
    } else {
      const gained = this.lastAggregateSpeed > 0
        ? (aggregateSpeedBps - this.lastAggregateSpeed) / this.lastAggregateSpeed
        : 0;

      if (activeWorkers > this.lastWorkerCount && gained < 0.04) {
        // Extra connections no longer yield net bandwidth gain; lock concurrency here
        this.saturationLocked = true;
        return result;
      }
      if (gained >= 0.06 || clearlyThrottledPerConn) {
        result.scaleSplits = Math.min(2, headroom, splittableCount);
      }
    }

    if (result.scaleSplits > 0) {
      this.scaleSteps++;
      this.lastWorkerCount = activeWorkers;
      this.lastAggregateSpeed = aggregateSpeedBps;
    }

    return result;
  }
}

module.exports = {
  SpeedTracker,
  RetryEngine,
  computeOptimalThreads,
  BandwidthAutoTuner,
};
