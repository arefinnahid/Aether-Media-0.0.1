const fs = require('fs');
const path = require('path');

const strictMode = process.argv.includes('--strict');
const adblockDir = path.join(__dirname, '..', 'adblock');
const bundledTxtPath = path.join(adblockDir, 'bundled-filters.txt');
const resourcesOutPath = path.join(adblockDir, 'resources.json');

function loadOptionalModule(name) {
  try {
    return require(name);
  } catch {
    return null;
  }
}

async function run() {
  const pwPkg = loadOptionalModule('@ghostery/adblocker-playwright');
  const corePkg = loadOptionalModule('@ghostery/adblocker');

  if (!pwPkg?.PlaywrightBlocker || !corePkg) {
    const msg = 'Skipping adblock cache build: optional @ghostery/adblocker packages are not installed.';
    if (strictMode) {
      console.error(`Error: ${msg}`);
      process.exit(1);
    }
    console.warn(msg);
    return;
  }

  console.log('Reading bundled filters from:', bundledTxtPath);
  if (!fs.existsSync(bundledTxtPath)) {
    const msg = `Bundled filters file not found at: ${bundledTxtPath}`;
    if (strictMode) {
      console.error(`Error: ${msg}`);
      process.exit(1);
    }
    console.warn(`Skipping adblock cache build: ${msg}`);
    return;
  }

  const AdBlockManager = require('../../electron/adblock-manager.cjs');
  const {
    normalizeFilterListText,
    buildMergedResourcesJson,
  } = require('../../electron/adblock-resources.cjs');
  const outputBinPath = path.join(adblockDir, `pw-engine-v${AdBlockManager.ENGINE_VERSION}.bin`);

  // 1. Build combined AdGuard + uBO resources.json (scriptlets + VAST/VMAP/IMA3 shims)
  let baseResources = '';
  if (typeof corePkg.fetchResources === 'function' && typeof fetch === 'function') {
    try {
      console.log('Fetching latest uBO resources.json...');
      baseResources = await corePkg.fetchResources(fetch);
    } catch (err) {
      console.warn('Warning: could not fetch remote resources.json:', err.message);
    }
  }
  if (!baseResources && fs.existsSync(resourcesOutPath)) {
    baseResources = fs.readFileSync(resourcesOutPath, 'utf-8');
  }
  const mergedResources = buildMergedResourcesJson(baseResources);
  fs.mkdirSync(adblockDir, { recursive: true });
  fs.writeFileSync(resourcesOutPath, mergedResources, 'utf-8');
  console.log('Wrote merged AdGuard + uBO resources bundle:', resourcesOutPath);

  // 2. Normalize AdGuard #%#//scriptlet & #$# rules + compile with custom rules
  const combinedText = fs.readFileSync(bundledTxtPath, 'utf-8');
  const fullText = normalizeFilterListText(combinedText + '\n' + AdBlockManager.CUSTOM_FILTER_RULES);

  console.log('Parsing rules + scriptlets + redirects (this may take a few seconds)...');
  const blocker = pwPkg.PlaywrightBlocker.parse(fullText, {
    loadCosmeticFilters: true,
    loadNetworkFilters: true,
  });
  blocker.updateResources(mergedResources, `aether-adguard-v${AdBlockManager.ENGINE_VERSION}`);

  console.log(`Compiled resources=${blocker.resources?.resources?.length || 0}, scriptlets=${blocker.resources?.scriptlets?.length || 0}`);
  console.log('Serializing engine...');
  const buffer = blocker.serialize();

  console.log('Writing binary engine to:', outputBinPath);
  fs.writeFileSync(outputBinPath, buffer);
  console.log('Successfully pre-compiled AdGuard-parity adblocker engine!');
}

run().catch((err) => {
  console.error('Failed to build adblock cache:', err);
  process.exit(1);
});
