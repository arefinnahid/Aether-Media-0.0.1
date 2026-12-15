/**
 * compress-binaries.js
 * ────────────────────
 * Downloads UPX (if needed) and compresses native executables in bin/
 * with maximum LZMA compression.
 *
 * Usage:
 *   node resources/scripts/compress-binaries.js
 *   node resources/scripts/compress-binaries.js --verify   (verify only)
 */

const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const https = require('https');
const { createWriteStream, mkdirSync } = require('fs');

// ── Config ──────────────────────────────────────────────────────────
const UPX_VERSION = '4.2.4';
const UPX_URL = `https://github.com/upx/upx/releases/download/v${UPX_VERSION}/upx-${UPX_VERSION}-win64.zip`;
const CACHE_DIR = path.resolve(__dirname, '..', '..', 'node_modules', '.cache', 'upx');
const BIN_DIR = path.resolve(__dirname, '..', '..', 'bin');

const TARGETS = ['ffmpeg.exe', 'ffprobe.exe'];
// Note: yt-dlp.exe is excluded because UPX packing PyInstaller onefile binaries
// can corrupt its appended Python archive and breaks GitHub SHA-256 verification.

// ── Helpers ─────────────────────────────────────────────────────────

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const follow = (u) => {
      https.get(u, { headers: { 'User-Agent': 'AetherMedia/1.0' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return follow(res.headers.location);
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`HTTP ${res.statusCode} downloading ${u}`));
        }
        const file = createWriteStream(dest);
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
        file.on('error', reject);
      }).on('error', reject);
    };
    follow(url);
  });
}

function extractZip(zipPath, destDir) {
  // Use PowerShell to extract (available on all Windows 10+)
  execSync(
    `powershell -NoProfile -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${destDir}' -Force"`,
    { stdio: 'pipe' }
  );
}

async function ensureUpx() {
  const upxExe = path.join(CACHE_DIR, `upx-${UPX_VERSION}-win64`, 'upx.exe');
  if (fs.existsSync(upxExe)) return upxExe;

  console.log(`[UPX] Downloading UPX v${UPX_VERSION}...`);
  mkdirSync(CACHE_DIR, { recursive: true });

  const zipPath = path.join(CACHE_DIR, 'upx.zip');
  await downloadFile(UPX_URL, zipPath);

  console.log('[UPX] Extracting...');
  extractZip(zipPath, CACHE_DIR);

  if (!fs.existsSync(upxExe)) {
    throw new Error(`UPX executable not found at ${upxExe} after extraction`);
  }

  // Clean up zip
  try { fs.unlinkSync(zipPath); } catch {}

  console.log(`[UPX] Ready: ${upxExe}`);
  return upxExe;
}

function verifyBinary(binPath) {
  const name = path.basename(binPath);
  try {
    const result = spawnSync(binPath, ['--version'], {
      timeout: 10000,
      windowsHide: true,
      stdio: 'pipe',
    });
    // ffmpeg/ffprobe use -version, yt-dlp uses --version
    if (result.status !== 0) {
      // Try -version for ffmpeg/ffprobe
      const result2 = spawnSync(binPath, ['-version'], {
        timeout: 10000,
        windowsHide: true,
        stdio: 'pipe',
      });
      if (result2.status !== 0) {
        console.error(`  ✗ ${name}: exited with code ${result2.status}`);
        return false;
      }
    }
    console.log(`  ✓ ${name}: runs correctly after compression`);
    return true;
  } catch (err) {
    console.error(`  ✗ ${name}: ${err.message}`);
    return false;
  }
}

function formatSize(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const verifyOnly = process.argv.includes('--verify');

  if (verifyOnly) {
    console.log('\n═══ Verifying compressed binaries ═══\n');
    let allOk = true;
    for (const target of TARGETS) {
      const binPath = path.join(BIN_DIR, target);
      if (!fs.existsSync(binPath)) {
        console.log(`  ⊘ ${target}: not found (skipped)`);
        continue;
      }
      if (!verifyBinary(binPath)) allOk = false;
    }
    process.exit(allOk ? 0 : 1);
  }

  console.log('\n═══════════════════════════════════════════════════');
  console.log(' Aether Media — Binary Compression (UPX + LZMA)');
  console.log('═══════════════════════════════════════════════════\n');

  const upxExe = await ensureUpx();

  let totalBefore = 0;
  let totalAfter = 0;
  let compressed = 0;

  for (const target of TARGETS) {
    const binPath = path.join(BIN_DIR, target);
    if (!fs.existsSync(binPath)) {
      console.log(`  ⊘ ${target}: not found (skipped)`);
      continue;
    }

    const sizeBefore = fs.statSync(binPath).size;

    // Check if already compressed
    const checkResult = spawnSync(upxExe, ['-t', binPath], {
      timeout: 30000,
      windowsHide: true,
      stdio: 'pipe',
    });
    if (checkResult.status === 0) {
      console.log(`  ⊘ ${target}: already UPX-compressed (${formatSize(sizeBefore)})`);
      totalBefore += sizeBefore;
      totalAfter += sizeBefore;
      continue;
    }

    // Create backup
    const backupPath = binPath + '.bak';
    fs.copyFileSync(binPath, backupPath);

    console.log(`  ⟳ ${target}: compressing (${formatSize(sizeBefore)})...`);

    try {
      const result = spawnSync(upxExe, ['--best', '--lzma', binPath], {
        timeout: 600000, // 10 minutes max for large binaries
        windowsHide: true,
        stdio: 'pipe',
      });

      if (result.status !== 0) {
        const stderr = result.stderr?.toString() || '';
        console.error(`  ✗ ${target}: UPX failed — ${stderr.slice(0, 200)}`);
        // Restore backup
        fs.copyFileSync(backupPath, binPath);
        fs.unlinkSync(backupPath);
        totalBefore += sizeBefore;
        totalAfter += sizeBefore;
        continue;
      }

      const sizeAfter = fs.statSync(binPath).size;

      // Verify the compressed binary works
      if (!verifyBinary(binPath)) {
        console.error(`  ✗ ${target}: verification failed, restoring backup`);
        fs.copyFileSync(backupPath, binPath);
        fs.unlinkSync(backupPath);
        totalBefore += sizeBefore;
        totalAfter += sizeBefore;
        continue;
      }

      // Remove backup
      fs.unlinkSync(backupPath);

      const ratio = ((1 - sizeAfter / sizeBefore) * 100).toFixed(1);
      console.log(`  ✓ ${target}: ${formatSize(sizeBefore)} → ${formatSize(sizeAfter)} (${ratio}% reduction)`);

      totalBefore += sizeBefore;
      totalAfter += sizeAfter;
      compressed++;
    } catch (err) {
      console.error(`  ✗ ${target}: ${err.message}`);
      // Restore backup
      if (fs.existsSync(backupPath)) {
        fs.copyFileSync(backupPath, binPath);
        fs.unlinkSync(backupPath);
      }
      totalBefore += sizeBefore;
      totalAfter += sizeBefore;
    }
  }

  console.log('\n═══════════════════════════════════════════════════');
  console.log(` Compressed: ${compressed}/${TARGETS.length} binaries`);
  console.log(` Total: ${formatSize(totalBefore)} → ${formatSize(totalAfter)}`);
  console.log(` Saved: ${formatSize(totalBefore - totalAfter)} (${((1 - totalAfter / totalBefore) * 100).toFixed(1)}%)`);
  console.log('═══════════════════════════════════════════════════\n');
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
