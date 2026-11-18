import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  projectRoot,
  packageInfo,
  readBuildManifest,
  releaseDirectory,
  verifyPackagedFiles,
  hash,
  sourceManifest,
} from '../lib/layout.mjs';
import { storeProfile, storeManifest } from '../lib/windows-store.mjs';

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('Build this package on native Windows x64');
const profile = await storeProfile({ submission: process.argv.includes('--submission') });
const pkg = await packageInfo();
const require = createRequire(import.meta.url);
const env = {
  ...process.env,
  KAKA_EDITION: 'microsoft-store',
  KAKA_DISTRIBUTION: '0',
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};
async function run(executable, args, extra = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: projectRoot,
      env,
      stdio: 'inherit',
      windowsHide: true,
      ...extra,
    });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(Error(`${path.basename(executable)} exited ${code}`)),
    );
  });
}
const sdkRoot = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits/10/bin');
const versions = (await fs.readdir(sdkRoot))
  .filter((s) => /^10\.0\.\d+\.0$/.test(s))
  .sort((a, b) => Number(b.split('.')[2]) - Number(a.split('.')[2]));
let makeappx;
for (const version of versions) {
  const file = path.join(sdkRoot, version, 'x64/makeappx.exe');
  if (await fs.stat(file).catch(() => null)) {
    makeappx = file;
    break;
  }
}
assert.ok(makeappx, 'Install the Windows SDK with MakeAppx first');
await run(process.execPath, ['scripts/build/desktop.mjs']);
await run(process.execPath, ['scripts/build/stage-runtime.mjs']);
const build = await readBuildManifest();
const output = path.join(
  releaseDirectory(pkg.version),
  `microsoft-store-${build.sourceSnapshotId.slice(0, 12)}`,
);
assert.ok(
  !(await fs.stat(output).catch(() => null)),
  `Preserve the previous build; choose a new KAKA_RELEASE_DIR: ${output}`,
);
await fs.mkdir(output, { recursive: true });
const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
await run(process.execPath, [
  require.resolve('electron-builder/cli.js'),
  '--config',
  'config/electron-builder.cjs',
  '--win',
  'dir',
  '--x64',
  '--publish',
  'never',
  `--config.directories.output=${output}`,
  `--config.electronDist=${electronDist}`,
]);
const unpacked = path.join(output, 'win-unpacked');
const app = path.join(unpacked, 'resources/app');
await verifyPackagedFiles(app);
const metadata = JSON.parse(await fs.readFile(path.join(app, 'dist/distribution.json'), 'utf8'));
assert.equal(metadata.edition, 'microsoft-store');
assert.equal(metadata.storeId, profile.storeId);
assert.ok(metadata.disabledChannels.includes('whatsapp'));
assert.equal(
  await fs.stat(path.join(app, 'node_modules/@whiskeysockets/baileys')).catch(() => null),
  null,
  'WhatsApp dependency leaked into Store package',
);
const nativeEnv = {
  ...env,
  ELECTRON_RUN_AS_NODE: '1',
  KAKA_RUNTIME_ROOT: path.join(app, 'dist'),
};
delete nativeEnv.KAKA_NODE;
await run(path.join(unpacked, 'OPENBAKA.exe'), ['tests/acceptance/harness/packaged-runtime.mjs'], {
  env: nativeEnv,
});
const staging = path.join(output, 'msix-root');
await fs.cp(unpacked, staging, { recursive: true, errorOnExist: true });
await fs.mkdir(path.join(staging, 'StoreAssets'));
for (const file of ['StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png'])
  await fs.copyFile(
    path.join(app, 'dist/apps/desktop/resources/store', file),
    path.join(staging, 'StoreAssets', file),
  );
const manifest = storeManifest(profile, pkg.version);
await fs.writeFile(path.join(staging, 'AppxManifest.xml'), manifest);
const artifact = path.join(output, `OPENBAKA-${pkg.version}-x64.msix`);
await run(makeappx, ['pack', '/d', staging, '/p', artifact, '/o']);
assert.equal(
  hash(JSON.stringify(await sourceManifest())),
  build.sourceSnapshotId,
  'Source changed during packaging',
);
const info = await fs.stat(artifact);
const receipt = {
  schema: 1,
  version: pkg.version,
  edition: 'microsoft-store',
  createdAt: new Date().toISOString(),
  sourceSnapshotId: build.sourceSnapshotId,
  artifact,
  bytes: info.size,
  sha256: hash(await fs.readFile(artifact)),
  manifestSha256: hash(manifest),
  profile,
  makeappx,
  signed: false,
  storeSubmitted: false,
  storeApproved: false,
  submissionReady: false,
  pending: [
    'Verify Partner Center privacy policy text against the bundled policy',
    'Windows App Certification Kit and installed MSIX acceptance',
    'Store listing screenshots and age rating',
    'Partner Center package validation and final review',
  ],
  checks: [
    'Exact Partner Center identity',
    'MakeAppx schema and content validation',
    'Packaged build file hashes',
    'Store edition marker',
    'WhatsApp disabled and Baileys omitted',
    'Packaged SDK, source channel imports, workspace scripts and environment isolation with a synthetic loopback model',
    'Source unchanged during packaging',
  ],
};
await fs.writeFile(path.join(output, 'store-package-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(
  JSON.stringify(
    {
      artifact,
      bytes: info.size,
      sha256: receipt.sha256,
      sourceSnapshotId: build.sourceSnapshotId,
      signed: false,
      submissionReady: false,
    },
    null,
    2,
  ),
);
