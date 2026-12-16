'use strict';

const https = require('https');

function createDashRangeExtractor({ DESKTOP_USER_AGENT }) {
  const fetchFirstBytes = (targetUrl, bytesCount, customHeaders = null) => {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const finishOk = (buf) => {
        if (settled) return;
        settled = true;
        resolve(buf);
      };

      const headers = {};
      if (customHeaders && typeof customHeaders === 'object') {
        for (const [k, v] of Object.entries(customHeaders)) {
          if (!k || v == null) continue;
          const lk = String(k).toLowerCase();
          // Skip webpage navigation/cookie headers on media range probes
          if (lk.startsWith('sec-fetch-') || lk === 'cookie' || lk === 'origin' || lk === 'referer') continue;
          headers[lk] = String(v);
        }
      }
      if (!headers['user-agent']) {
        headers['user-agent'] = DESKTOP_USER_AGENT;
      }
      headers.range = `bytes=0-${bytesCount - 1}`;

      const performGet = (currentUrl, redirectCount = 0) => {
        if (settled) return;
        if (redirectCount > 5) {
          finishErr(new Error('Too many redirects'));
          return;
        }

        const req = https.get(currentUrl, { headers }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
            const redirectLocation = res.headers.location;
            res.resume();
            if (redirectLocation) {
              const absoluteUrl = redirectLocation.startsWith('http') ? redirectLocation : new URL(redirectLocation, currentUrl).toString();
              performGet(absoluteUrl, redirectCount + 1);
              return;
            }
          }

          if (res.statusCode !== 200 && res.statusCode !== 206) {
            res.resume();
            finishErr(new Error(`HTTP status ${res.statusCode}`));
            return;
          }
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => finishOk(Buffer.concat(chunks)));
          res.on('error', finishErr);
        });
        req.setTimeout(10000, () => {
          req.destroy(new Error('Range probe timed out'));
        });
        req.on('error', finishErr);
      };

      performGet(targetUrl);
    });
  };

  const parseVint = (buffer, offset, keepLengthBits = false) => {
    if (offset >= buffer.length) return null;
    const firstByte = buffer[offset];
    let mask = 0x80;
    let length = 1;
    while (mask > 0 && (firstByte & mask) === 0) {
      mask >>= 1;
      length++;
    }
    if (length > 8 || offset + length > buffer.length) return null;

    let value = keepLengthBits ? firstByte : (firstByte & (mask - 1));
    for (let i = 1; i < length; i++) {
      value = (value * 256) + buffer[offset + i];
    }

    return { length, value };
  };

  const extractFormatRanges = async (formatUrl, isWebm = false, proxyHeaders = null) => {
    try {
      const bytesToFetch = isWebm ? 30000 : 8000;
      const attempts = [
        { delayMs: 0, headers: proxyHeaders },
        { delayMs: 300, headers: proxyHeaders },
        { delayMs: 600, headers: null },
      ];
      let buffer = null;
      let lastErr = null;
      for (const attempt of attempts) {
        if (attempt.delayMs > 0) {
          await new Promise((r) => setTimeout(r, attempt.delayMs));
        }
        try {
          buffer = await fetchFirstBytes(formatUrl, bytesToFetch, attempt.headers);
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!buffer) {
        throw lastErr || new Error('Failed to fetch format ranges');
      }

      if (isWebm) {
        let offset = 0;
        let initRange = null;
        let indexRange = null;

        const ebmlId = parseVint(buffer, offset, true);
        if (!ebmlId || ebmlId.value !== 0x1a45dfa3) return null;
        offset += ebmlId.length;
        const ebmlSize = parseVint(buffer, offset, false);
        if (!ebmlSize) return null;
        offset += ebmlSize.length + ebmlSize.value;

        const segmentId = parseVint(buffer, offset, true);
        if (!segmentId || segmentId.value !== 0x18538067) return null;
        offset += segmentId.length;
        const segmentSize = parseVint(buffer, offset, false);
        if (!segmentSize) return null;
        offset += segmentSize.length;

        let cuesStart = -1;
        let cuesEnd = -1;
        let clusterStart = -1;

        while (offset + 4 <= buffer.length) {
          const elId = parseVint(buffer, offset, true);
          if (!elId) break;
          offset += elId.length;
          const elSize = parseVint(buffer, offset, false);
          if (!elSize) break;
          offset += elSize.length;

          const currentElementStart = offset - elId.length - elSize.length;

          if (elId.value === 0x1f43b675) { // Cluster
            if (clusterStart === -1) {
              clusterStart = currentElementStart;
            }
          } else if (elId.value === 0x1c53bb6b) { // Cues
            cuesStart = currentElementStart;
            cuesEnd = offset + elSize.value - 1;
          }

          if (cuesStart !== -1 && clusterStart !== -1) break;

          const isContainer = [0x114d9b74, 0x1549a966, 0x1654ae6b].includes(elId.value);
          if (!isContainer) {
            offset += elSize.value;
          }
        }

        if (cuesStart !== -1 && cuesEnd !== -1) {
          indexRange = { start: cuesStart, end: cuesEnd };
          if (cuesStart < clusterStart || clusterStart === -1) {
            initRange = { start: 0, end: cuesStart - 1 };
          } else {
            initRange = { start: 0, end: clusterStart - 1 };
          }
        } else if (clusterStart !== -1) {
          initRange = { start: 0, end: clusterStart - 1 };
        }

        return { initRange, indexRange };
      } else {
        let offset = 0;
        let initRange = null;
        let indexRange = null;

        while (offset + 8 <= buffer.length) {
          const size = buffer.readUInt32BE(offset);
          const type = buffer.toString('ascii', offset + 4, offset + 8);
          if (size <= 0) break;

          if (type === 'moov') {
            initRange = { start: 0, end: offset + size - 1 };
          } else if (type === 'sidx') {
            indexRange = { start: offset, end: offset + size - 1 };
            break;
          }
          offset += size;
        }
        return { initRange, indexRange };
      }
    } catch (error) {
      console.warn('[DASH-RANGE-EXTRACTOR] Failed to extract ranges:', error.message);
      return null;
    }
  };

  return {
    fetchFirstBytes,
    parseVint,
    extractFormatRanges,
  };
}

module.exports = {
  createDashRangeExtractor,
};
