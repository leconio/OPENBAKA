const { version } = require('../package.json');
const { packages } = require('../package-lock.json');
const dshDependencyExclusions = require('./dsh-dependencies.cjs');
const storePackagePolicy = require('./store-package-policy.cjs');
const redistributionPolicy = require('./redistribution-policy.cjs');
const { id, releaseOwner, releaseRepository } = require('../apps/desktop/src/main/app-identity.cjs');
const distribution = process.env.KAKA_DISTRIBUTION === '1';
const macSmoke = process.env.KAKA_MAC_SMOKE === '1';
const store = process.env.KAKA_EDITION === 'microsoft-store';
if (store) storePackagePolicy.assertVersions(packages);
const certificateSubjectName = process.env.KAKA_WIN_CERT_SUBJECT;
const windowsSigning =
  !store && Boolean(process.env.WIN_CSC_LINK || process.env.CSC_LINK || certificateSubjectName);
if (distribution && process.platform === 'win32' && !windowsSigning)
  throw new Error('Set WIN_CSC_LINK or KAKA_WIN_CERT_SUBJECT to a trusted Windows signing identity');
if (distribution && process.platform === 'darwin' && (!process.env.APPLE_KEYCHAIN_PROFILE || macSmoke))
  throw new Error('Set APPLE_KEYCHAIN_PROFILE for macOS distribution');
const modulesPath = 'node_modules/';
const appFiles = [
  'dist/**/*',
  'LICENSE',
  'NOTICE',
  'THIRD_PARTY_NOTICES.md',
  '!dist/**/*.map',
  '!dist/renderer-meta.json',
];

// OPENBAKA's SDK runtime disables the Office skill and parses attachments itself.
// Keep the JS dependency entry points, but omit LibreOffice's optional engines and debug maps.
const dependencyExclusions = [
  // Keep quantized language data and all WASM core variants selected by Tesseract on the host.
  '**/@tesseract.js-data/*/4.0.0{,/**}',
  '**/tesseract.js/dist{,/**}',
  '**/@deepseek-ai/libreoffice-kit-*{,/**}',
  '**/*.{cjs,cts,css,js,jsx,mjs,mts,ts,tsx}.map',
  ...dshDependencyExclusions(packages, {
    omittedDependencies: redistributionPolicy.dependencies,
    omittedEdges: store ? storePackagePolicy.omittedEdges : {},
  }),
  ...(store ? storePackagePolicy.excludedFiles : []),
  ...redistributionPolicy.excludedFiles,
];
const packagedFiles = [...appFiles, ...dependencyExclusions.map((pattern) => `!node_modules/${pattern}`)];

// The npm collector omits packages that are only reachable through peer dependencies.
const macPeerFiles = Object.entries(packages)
  .filter(([file, dependency]) => file.startsWith(modulesPath) && dependency.peer && !dependency.dev)
  .map(([file]) => `${file.slice(modulesPath.length)}/**`);

module.exports = {
  appId: id,
  productName: 'OPENBAKA',
  asar: false,
  npmRebuild: false,
  electronFuses: { runAsNode: true },
  publish:
    distribution && !store
      ? { provider: 'github', owner: releaseOwner, repo: releaseRepository, releaseType: 'prerelease' }
      : null,
  afterPack: './config/prepare-dsh-electron.cjs',
  ...(store ? { electronLanguages: ['en-US', 'zh-CN'] } : {}),
  directories: {
    output: process.env.KAKA_RELEASE_DIR || `artifacts/releases/${version}`,
    buildResources: 'dist/apps/desktop/resources',
  },
  files: packagedFiles,
  win: {
    target: 'nsis',
    icon: 'dist/apps/desktop/resources/icon.ico',
    signExecutable: windowsSigning,
    forceCodeSigning: distribution,
    ...(certificateSubjectName ? { signtoolOptions: { certificateSubjectName } } : {}),
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    createDesktopShortcut: true,
    include: 'config/installer.nsh',
  },
  mac: {
    target: distribution ? ['dmg', 'zip'] : 'dmg',
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
    // The platform's file list replaces the shared application file list.
    files: packagedFiles,
    category: 'public.app-category.productivity',
    icon: 'dist/apps/desktop/resources/icon-mac.png',
    minimumSystemVersion: '15.0', // Required by DSH's bundled native addon.
    forceCodeSigning: !macSmoke,
    ...(macSmoke ? { identity: '-' } : {}),
    hardenedRuntime: true,
    entitlements: 'config/entitlements.mac.plist',
    // Binary resources are covered by the app seal and have no native code to sign.
    signIgnore: ['\\.(?:avif|bcmap|gif|icc|icns|ico|jpe?g|pak|pfb|png|ttf|wasm|webp|woff2?)$'],
    extraResources: macPeerFiles.length
      ? [
          {
            from: 'node_modules',
            to: 'app/node_modules',
            filter: [...macPeerFiles, ...dependencyExclusions.map((pattern) => `!${pattern}`)],
          },
        ]
      : [],
    extendInfo: {
      NSAppleEventsUsageDescription: 'OPENBAKA uses Messages to reply when you connect the iMessage channel.',
    },
    notarize: distribution,
  },
  artifactBuildCompleted: './config/finalize-mac-dmg.cjs',
  dmg: {
    format: 'UDRO',
    sign: true,
    // Compression changes the DMG bytes, so a blockmap from this stage would be stale.
    writeUpdateInfo: false,
    artifactName: '.${productName}-${version}-mac-${arch}.staging.${ext}',
  },
};
