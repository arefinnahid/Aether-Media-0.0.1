'use strict';

const { spawn } = require('child_process');
const { HARDWARE_CODEC_META } = require('./codec-profiles.cjs');

let _cachedCapabilities = null;
let _pendingProbe = null;

function testEncoderAvailable(ffmpegPath, encoderName, timeoutMs = 6500) {
  return new Promise((resolve) => {
    const proc = spawn(
      ffmpegPath,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.1',
        '-c:v', encoderName, '-frames:v', '1',
        '-f', 'null', '-',
      ],
      { windowsHide: true, stdio: 'ignore' }
    );
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { }
      finish(false);
    }, timeoutMs);
    proc.on('close', (code) => finish(code === 0));
    proc.on('error', () => finish(false));
  });
}

/**
 * Probe usable hardware video encoders cleanly in small batches once per session
 * to avoid GPU driver initialization contention.
 * @param {string} ffmpegPath
 * @returns {Promise<{ hwEncoders: Array<{ value: string, label: string, family: string, vendor: string }> }>}
 */
async function detectEncoderCapabilities(ffmpegPath) {
  if (_cachedCapabilities) return _cachedCapabilities;
  if (_pendingProbe) return _pendingProbe;

  _pendingProbe = (async () => {
    const names = Object.keys(HARDWARE_CODEC_META);
    const checks = [];
    for (let i = 0; i < names.length; i += 3) {
      const batch = names.slice(i, i + 3);
      const batchRes = await Promise.all(
        batch.map(async (name) => ({
          name,
          ok: await testEncoderAvailable(ffmpegPath, name),
        }))
      );
      checks.push(...batchRes);
    }

    const hwEncoders = checks
      .filter((c) => c.ok)
      .map((c) => ({
        value: c.name,
        label: HARDWARE_CODEC_META[c.name].label,
        family: HARDWARE_CODEC_META[c.name].family,
        vendor: HARDWARE_CODEC_META[c.name].vendor,
      }));

    _cachedCapabilities = { hwEncoders };
    _pendingProbe = null;
    return _cachedCapabilities;
  })();

  return _pendingProbe;
}

module.exports = {
  detectEncoderCapabilities,
};
