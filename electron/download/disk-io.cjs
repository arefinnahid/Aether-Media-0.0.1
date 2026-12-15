'use strict';

const fs = require('fs');
const util = require('util');

const fsWrite = util.promisify(fs.write);

/**
 * Tracks global pending disk-write bytes across all active download workers
 * with hysteresis so sockets pause/resume smoothly instead of thrashing.
 */
class MemoryGovernor {
  constructor(budgetBytes = 64 * 1024 * 1024) {
    this.budgetBytes = budgetBytes;
    this.resumeThreshold = Math.floor(budgetBytes * 0.75);
    this.totalPending = 0;
  }

  /** Record newly buffered bytes; returns true when over budget. */
  add(bytes) {
    this.totalPending += bytes;
    return this.totalPending >= this.budgetBytes;
  }

  /** Release bytes after disk write finishes. */
  release(bytes) {
    this.totalPending -= bytes;
    if (this.totalPending < 0) this.totalPending = 0;
  }

  isOverBudget() {
    return this.totalPending >= this.budgetBytes;
  }

  shouldResume() {
    return this.totalPending <= this.resumeThreshold;
  }

  isUnderHeapPressure() {
    try {
      return process.memoryUsage().heapUsed > 512 * 1024 * 1024;
    } catch {
      return false;
    }
  }

  get utilizationPercent() {
    return Math.round((this.totalPending / Math.max(1, this.budgetBytes)) * 100);
  }
}

/**
 * Serialized, offset-coalescing disk writer.
 *
 * Improvements over naive coalescing:
 * - Strict single-flight `_writeInFlight` loop drains queued chunks continuously.
 * - Merges contiguous offset-adjacent chunks into single larger `fs.write` syscalls.
 * - Idle timer (200ms) flushes trailing chunks cleanly when streams slow/finish.
 */
class WriteCoalescer {
  constructor(fd, memoryGovernor, flushSize = 512 * 1024) {
    this.fd = fd;
    this.memoryGovernor = memoryGovernor;
    this.flushSize = flushSize;
    this._pendingWrites = [];
    this._pendingSize = 0;
    this._writeInFlight = false;
    this._flushPromise = null;
    this._idleTimer = null;
  }

  write(buffer, offset) {
    return new Promise((resolve, reject) => {
      this._pendingWrites.push({ buffer, offset, resolve, reject });
      this._pendingSize += buffer.length;

      if (this._pendingSize >= this.flushSize) {
        this._clearIdleTimer();
        this._triggerFlush();
      } else if (!this._idleTimer && !this._writeInFlight) {
        this._idleTimer = setTimeout(() => {
          this._idleTimer = null;
          if (this._pendingWrites.length > 0) {
            this._triggerFlush();
          }
        }, 200);
      }
    });
  }

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _triggerFlush() {
    if (this._writeInFlight) return this._flushPromise;
    if (this._pendingWrites.length === 0) return Promise.resolve();
    this._flushPromise = this._drainLoop().finally(() => {
      this._flushPromise = null;
    });
    return this._flushPromise;
  }

  async flush() {
    this._clearIdleTimer();
    while (this._writeInFlight || this._pendingWrites.length > 0) {
      if (this._flushPromise) {
        await this._flushPromise;
      } else {
        await this._triggerFlush();
      }
    }
  }

  async _drainLoop() {
    if (this._writeInFlight) return;
    this._writeInFlight = true;

    try {
      while (this._pendingWrites.length > 0) {
        const batch = this._pendingWrites.splice(0);
        this._pendingSize = 0;
        batch.sort((a, b) => a.offset - b.offset);

        // Coalesce contiguous runs into larger single syscalls
        let idx = 0;
        while (idx < batch.length) {
          const group = [batch[idx]];
          let endOffset = batch[idx].offset + batch[idx].buffer.length;
          let groupBytes = batch[idx].buffer.length;
          idx++;

          while (
            idx < batch.length &&
            batch[idx].offset === endOffset &&
            groupBytes + batch[idx].buffer.length <= 2 * 1024 * 1024
          ) {
            group.push(batch[idx]);
            endOffset += batch[idx].buffer.length;
            groupBytes += batch[idx].buffer.length;
            idx++;
          }

          try {
            const writeBuf = group.length === 1
              ? group[0].buffer
              : Buffer.concat(group.map((g) => g.buffer), groupBytes);
            await fsWrite(this.fd, writeBuf, 0, writeBuf.length, group[0].offset);
            for (const item of group) {
              this.memoryGovernor.release(item.buffer.length);
              item.resolve();
            }
          } catch (err) {
            for (const item of group) {
              this.memoryGovernor.release(item.buffer.length);
              item.reject(err);
            }
          }
        }
      }
    } finally {
      this._writeInFlight = false;
    }
  }
}

module.exports = {
  MemoryGovernor,
  WriteCoalescer,
};
