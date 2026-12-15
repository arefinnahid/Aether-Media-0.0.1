const fs = require('fs');
const path = require('path');

function getExecutableName(baseName) {
  return process.platform === 'win32' ? `${baseName}.exe` : baseName;
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.F_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function getUserBinDir() {
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'bin');
    }
  } catch (_) {}
  return null;
}

function getBinaryCandidates(baseName) {
  const executableName = getExecutableName(baseName);
  const candidates = [];

  // 1. User data dir (runtime / auto-updated location)
  const userBin = getUserBinDir();
  if (userBin) {
    candidates.push(path.resolve(userBin, executableName));
  }

  // 2. Bundled resources (packaged app)
  if (process.resourcesPath) {
    candidates.push(path.resolve(process.resourcesPath, 'bin', executableName));
  }

  // 3. Project bin/ (dev mode)
  candidates.push(path.resolve(__dirname, '..', 'bin', executableName));
  return candidates;
}

function resolveBinary(envVarName, baseName) {
  const envValue = process.env[envVarName];
  if (envValue) {
    return path.resolve(envValue);
  }

  for (const candidate of getBinaryCandidates(baseName)) {
    if (isExecutable(candidate)) {
      return candidate;
    }
  }

  return getExecutableName(baseName);
}

function getFfmpegPath() {
  return resolveBinary('FFMPEG_PATH', 'ffmpeg');
}

function getFfprobePath() {
  return resolveBinary('FFPROBE_PATH', 'ffprobe');
}

module.exports = {
  getFfmpegPath,
  getFfprobePath
};
