'use strict';

const fs = require('fs');
const path = require('path');

async function syncJassubAssets() {
  const rootDir = path.resolve(__dirname, '..', '..');
  const jassubDistDir = path.join(rootDir, 'node_modules', 'jassub', 'dist');
  const outAssDir = path.join(rootDir, 'resources', 'public', 'ass');

  if (!fs.existsSync(jassubDistDir)) {
    throw new Error(`JASSUB dist directory not found at ${jassubDistDir}. Run npm install first.`);
  }

  let esbuild;
  try {
    esbuild = require('esbuild');
  } catch (err) {
    throw new Error(`esbuild is required to bundle JASSUB worker: ${err.message}`);
  }

  fs.mkdirSync(outAssDir, { recursive: true });

  // Clean legacy SubtitlesOctopus artifacts or stale JASSUB artifacts
  for (const entry of fs.readdirSync(outAssDir)) {
    if (
      entry.startsWith('subtitles-octopus') ||
      entry.startsWith('jassub-') ||
      entry === 'default.woff2'
    ) {
      try {
        fs.rmSync(path.join(outAssDir, entry), { recursive: true, force: true });
      } catch { /* ignore */ }
    }
  }

  // Bundle jassub/dist/worker/worker.js into a single self-contained ESM worker
  // with zero bare module specifiers (abslink, lfa-ponyfill inlined).
  const workerEntry = path.join(jassubDistDir, 'worker', 'worker.js');
  const workerOut = path.join(outAssDir, 'jassub-worker.js');
  await esbuild.build({
    entryPoints: [workerEntry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    outfile: workerOut,
    logLevel: 'silent',
  });

  // Copy WASM and Emscripten glue modules with explicit non-colliding names
  const fileCopies = [
    [path.join(jassubDistDir, 'wasm', 'jassub-worker.js'), path.join(outAssDir, 'jassub-wasm-worker.js')],
    [path.join(jassubDistDir, 'wasm', 'jassub-worker.wasm'), path.join(outAssDir, 'jassub-wasm-worker.wasm')],
    [path.join(jassubDistDir, 'wasm', 'jassub-worker-modern.js'), path.join(outAssDir, 'jassub-wasm-worker-modern.js')],
    [path.join(jassubDistDir, 'wasm', 'jassub-worker-modern.wasm'), path.join(outAssDir, 'jassub-wasm-worker-modern.wasm')],
    [path.join(jassubDistDir, 'default.woff2'), path.join(outAssDir, 'default.woff2')],
  ];

  for (const [src, dest] of fileCopies) {
    if (!fs.existsSync(src)) {
      throw new Error(`Expected JASSUB asset missing: ${src}`);
    }
    fs.copyFileSync(src, dest);
  }

  console.log('[JASSUB] Synced worker & WASM assets into resources/public/ass');
}

syncJassubAssets().catch((err) => {
  console.error('[JASSUB] Failed to sync assets:', err);
  process.exit(1);
});
