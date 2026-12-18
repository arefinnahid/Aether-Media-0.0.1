function createYtdlpExtractor({
  ytDlpManager,
  getExtractorProfiles,
  classifyYtdlpError,
  killProcessTree,
  killProcessTreeSync,
  formatScoring,
}) {
  const {
    getNormalizedHeight,
    isSupportedVideoCodec,
    isExtendedVideoCodec,
    isDirectHttpProtocol,
    isHlsProtocol,
    isDashProtocol,
  } = formatScoring;

  let currentExtractionSessionId = 0;
  const globalYtdlpExtractionProcesses = new Set();

  function abortActiveYtdlpExtractions() {
    currentExtractionSessionId++;
    console.log('[YTDLP] Aborting previous active yt-dlp extraction session due to new request');
    for (const p of globalYtdlpExtractionProcesses) {
      try { killProcessTree(p); } catch (e) { }
    }
    globalYtdlpExtractionProcesses.clear();
  }

  function killAllExtractionProcessesSync() {
    for (const proc of globalYtdlpExtractionProcesses) {
      killProcessTreeSync(proc);
    }
    globalYtdlpExtractionProcesses.clear();
  }

  const extractWithRetries = async (url, customReferer) => {
    const profiles = getExtractorProfiles(url);
    let lastError = null;
    let lastErrClass = null;
    const sessionId = currentExtractionSessionId;

    const runAttempt = async (profile) => {
      if (sessionId !== currentExtractionSessionId) throw new Error('Capture aborted by new request');
      console.log(`YT-DLP attempt: ${profile.name}`);
      // Inject custom referer if provided (overrides the default URL-derived referer)
      const finalOptions = customReferer
        ? { ...profile.options, referer: customReferer }
        : profile.options;

      let spawnedProc = null;
      try {
        return await ytDlpManager.runYtDlpJson(url, finalOptions, {
          timeoutMs: 45000,
          onSpawn: (proc) => {
            spawnedProc = proc;
            globalYtdlpExtractionProcesses.add(proc);
          },
        });
      } finally {
        if (spawnedProc) {
          globalYtdlpExtractionProcesses.delete(spawnedProc);
        }
      }
    };

    for (let i = 0; i < profiles.length; i++) {
      const profile = profiles[i];
      if (i > 0 && lastErrClass && typeof profile.retryWhen === 'function') {
        if (!profile.retryWhen(lastErrClass)) {
          continue;
        }
      }
      try {
        return await runAttempt(profile);
      } catch (error) {
        if (sessionId !== currentExtractionSessionId) throw new Error('Capture aborted by new request');
        lastError = error;
        const fullErrText = `${error?.stderr || ''}\n${error?.message || ''}`;
        lastErrClass = classifyYtdlpError(fullErrText);
        if (lastErrClass.isRateLimit) {
          lastError.isRateLimit = true;
        }
        if (lastErrClass.isRestricted) {
          lastError.isRestricted = true;
        }
        const stderrLine = String(error?.stderr || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.startsWith('ERROR:')) || String(error?.stderr || '').split(/\r?\n/)[0];
        const reason = stderrLine || String(error?.message || 'unknown error');
        console.warn(`YT-DLP attempt failed (${profile.name}): ${reason}`);

        if (lastErrClass.isFatalUnavailable) {
          break;
        }
        if (lastErrClass.isRestricted) {
          const hasCookieProfileLeft = profiles.slice(i + 1).some((p) => p.name === 'user-cookies-file');
          if (!hasCookieProfileLeft) {
            break;
          }
        }
        if (lastErrClass.isRateLimit && i > 0) {
          break;
        }
      }
    }

    // Self-heal: if extraction failed due to non-fatal extractor breakage and a newer yt-dlp release exists, update and retry once
    if (
      sessionId === currentExtractionSessionId &&
      lastErrClass &&
      !lastErrClass.isFatalUnavailable &&
      !lastErrClass.isRateLimit &&
      !lastErrClass.isRestricted
    ) {
      try {
        const upd = await ytDlpManager.triggerImmediateUpdate();
        if (upd?.updated && !upd?.pending && sessionId === currentExtractionSessionId) {
          console.log(`[YTDLP] Retrying extraction after auto-update to ${upd.version}`);
          return await runAttempt(profiles[0]);
        }
      } catch { }
    }

    throw lastError;
  };

  const scoreYoutubeExtractionOutput = (output) => {
    const formats = Array.isArray(output?.formats) ? output.formats : [];
    const playableVideoFormats = formats.filter(
      (format) =>
        !!format?.url &&
        format.vcodec &&
        format.vcodec !== 'none' &&
        typeof format.protocol === 'string' &&
        (isDirectHttpProtocol(format.protocol) || isHlsProtocol(format.protocol) || isDashProtocol(format.protocol)) &&
        (isSupportedVideoCodec(format.vcodec) || isExtendedVideoCodec(format.vcodec))
    );

    const heights = Array.from(
      new Set(playableVideoFormats.map((format) => getNormalizedHeight(format)).filter((value) => value > 0))
    ).sort((a, b) => b - a);

    return {
      maxHeight: heights[0] || 0,
      heightCount: heights.length,
      formatCount: playableVideoFormats.length,
      avcCount: playableVideoFormats.filter((format) => isSupportedVideoCodec(format.vcodec)).length,
      extendedCount: playableVideoFormats.filter((format) => isExtendedVideoCodec(format.vcodec)).length,
      muxedCount: playableVideoFormats.filter((format) => format.acodec && format.acodec !== 'none').length,
      adaptiveCount: playableVideoFormats.filter((format) => !format.acodec || format.acodec === 'none').length,
      smoothCount: playableVideoFormats.filter((format) => !format.fps || Number(format.fps) <= 30).length,
      labels: heights.map((height) => `${height}p`)
    };
  };

  const compareYoutubeExtractionScores = (left, right) => {
    const a = left || {};
    const b = right || {};
    const keys = [
      'maxHeight',
      'heightCount',
      'formatCount',
      'avcCount',
      'adaptiveCount',
      'muxedCount',
      'smoothCount',
      'extendedCount'
    ];

    for (const key of keys) {
      const diff = Number(a[key] || 0) - Number(b[key] || 0);
      if (diff !== 0) return diff;
    }

    return 0;
  };

  const extractYoutubeInfo = async (url) => {
    const output = await extractWithRetries(url);
    const score = scoreYoutubeExtractionOutput(output);
    console.log(
      `YouTube profile summary (windows-generic): max=${score.maxHeight || 0}p heights=${score.labels.join(', ') || 'none'} formats=${score.formatCount}`
    );
    return output;
  };

  return {
    abortActiveYtdlpExtractions,
    killAllExtractionProcessesSync,
    extractWithRetries,
    scoreYoutubeExtractionOutput,
    compareYoutubeExtractionScores,
    extractYoutubeInfo,
  };
}

module.exports = {
  createYtdlpExtractor,
};
