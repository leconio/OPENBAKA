import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { hash, packageInfo, projectRoot, readBuildManifest, verifyPackagedFiles } from '../lib/layout.mjs';

const require = createRequire(import.meta.url);
const { hasUpdateConfiguration } = require('../../apps/desktop/src/main/app-updates.cjs');
const mac = process.platform === 'darwin';
const ci = process.argv.includes('--ci');
const distribution = process.argv.includes('--release');
const verifyOnly = process.argv.includes('--verify-only');
assert.ok(mac ? process.arch === 'arm64' : process.platform === 'win32' && process.arch === 'x64');
assert.ok(!(ci && distribution));
const pkg = await packageInfo();
const env = {
  ...process.env,
  KAKA_PACKAGED: '1',
  KAKA_DISTRIBUTION: distribution ? '1' : '0',
  KAKA_MAC_SMOKE: mac && ci ? '1' : '0',
};
const run = (file, args, options = {}) =>
  execFileSync(file, args, { cwd: projectRoot, env, stdio: 'inherit', windowsHide: true, ...options });
const node = (args, options) => run(process.execPath, args, options);
assert.ok(process.env.npm_execpath, 'Use npm run package:verified');
const npm = (args) => node([process.env.npm_execpath, ...args]);

node(['-e', "require('./config/electron-builder.cjs')"]);
npm(['audit', '--audit-level=moderate', '--fetch-retries=1']);
let beforeStaging;
if (!verifyOnly) {
  npm(['run', 'check']);
  npm(['run', 'build:p2p']);
  node(['scripts/p2p/build-web.mjs']);
  beforeStaging = (await readBuildManifest()).sourceSnapshotId;
  node(['scripts/build/stage-runtime.mjs']);
}
const manifest = await readBuildManifest();
const web = JSON.parse(await fs.readFile(path.join(projectRoot, 'apps/p2p-web/dist/release.json'), 'utf8'));
assert.equal(web.protocolVersion, 2);
assert.equal(web.sourceSnapshotId, manifest.sourceSnapshotId, 'P2P Web must use the desktop source snapshot');
for (const file of web.files)
  assert.equal(hash(await fs.readFile(path.join(projectRoot, file.file))), file.sha256);
assert.equal(manifest.version, pkg.version);
if (verifyOnly) {
  for (const source of manifest.sources)
    assert.equal(hash(await fs.readFile(path.join(projectRoot, source.file))), source.sha256, source.file);
} else assert.equal(manifest.sourceSnapshotId, beforeStaging, 'Source changed after the desktop build');
const expectedIndex = process.argv.indexOf('--expect-build');
if (expectedIndex !== -1) assert.equal(manifest.sourceSnapshotId, process.argv[expectedIndex + 1]);
const out = (env.KAKA_RELEASE_DIR = path.resolve(
  env.KAKA_RELEASE_DIR ||
    path.join(
      projectRoot,
      'artifacts/releases',
      pkg.version,
      `${process.platform}-${manifest.sourceSnapshotId.slice(0, 12)}`,
    ),
));
const evidence = (env.KAKA_RELEASE_EVIDENCE ||= path.join(out, 'evidence'));
await fs.mkdir(evidence, { recursive: true });

if (!verifyOnly && mac)
  node([
    require.resolve('electron-builder/cli.js'),
    '--config',
    'config/electron-builder.cjs',
    '--mac',
    ...(ci ? ['dir'] : distribution ? ['dmg', 'zip'] : ['dmg']),
    '--arm64',
    ...(existsSync(path.join(path.dirname(require.resolve('electron/package.json')), 'dist/Electron.app'))
      ? ['--config.electronDist=' + path.join(path.dirname(require.resolve('electron/package.json')), 'dist')]
      : []),
    '--publish',
    'never',
  ]);
else if (!verifyOnly) node(['scripts/package/windows.mjs']);

const bundle = path.join(out, 'mac-arm64', 'OPENBAKA.app');
const exe = mac ? path.join(bundle, 'Contents/MacOS/OPENBAKA') : path.join(out, 'win-unpacked/OPENBAKA.exe');
const resources = mac
  ? path.join(bundle, 'Contents/Resources/app')
  : path.join(out, 'win-unpacked/resources/app');
const artifact = mac
  ? ci
    ? null
    : path.join(out, `OPENBAKA-${pkg.version}-mac-arm64.dmg`)
  : path.join(out, `OPENBAKA Setup ${pkg.version}.exe`);
const signature = {};
const updateArtifacts = [];
const p2p = JSON.parse(
  run(path.join(resources, 'dist/runtime/p2p', mac ? 'kaka-p2p' : 'kaka-p2p.exe'), ['--version'], {
    encoding: 'utf8',
    stdio: 'pipe',
  }),
);
assert.equal(p2p.protocolVersion, 2);
assert.deepEqual(p2p.mapping, { udp: 'go', tcp: 'go', externalHelper: false });
assert.equal(
  p2p.buildId,
  hash(JSON.stringify(manifest.sources.filter((entry) => entry.file.startsWith('packages/p2p-host/')))),
);
const signedFiles = mac
  ? [
      'dist/runtime/platform-tools/adb',
      'dist/runtime/scrcpy/scrcpy',
      'dist/runtime/p2p/kaka-p2p',
      'dist/runtime/network/kaka-network',
      'dist/runtime/engram/engram',
    ]
  : [];
await verifyPackagedFiles(resources, { signedFiles });
assert.equal(
  JSON.parse(await fs.readFile(path.join(resources, 'dist/build-manifest.json'), 'utf8')).sourceSnapshotId,
  manifest.sourceSnapshotId,
);
if (mac) {
  const info = JSON.parse(
    run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(bundle, 'Contents/Info.plist')], {
      stdio: 'pipe',
    }),
  );
  assert.equal(info.CFBundleIdentifier, require('../../apps/desktop/src/main/app-identity.cjs').id);
  assert.equal(info.CFBundleShortVersionString, pkg.version);
  assert.ok(info.CFBundleIconFile && info.NSAppleEventsUsageDescription);
  assert.ok(!info.NSCameraUsageDescription && !info.NSMicrophoneUsageDescription);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  for (const file of signedFiles)
    run('/usr/bin/codesign', ['--verify', '--strict', path.join(resources, file)]);
  signature.application = ci ? 'ad-hoc' : 'Developer ID';
  if (artifact) {
    run('/usr/bin/codesign', ['--verify', '--strict', artifact]);
    run('/usr/bin/hdiutil', ['verify', '-quiet', artifact]);
  }
  if (distribution) {
    for (const file of [bundle, artifact]) run('/usr/bin/xcrun', ['stapler', 'validate', file]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
    signature.notarized = true;
  }
} else {
  for (const [role, file] of Object.entries({ application: exe, installer: artifact })) {
    const metadata = JSON.parse(
      run(
        'pwsh.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$ErrorActionPreference="Stop"; $f=Get-Item -LiteralPath $env:KAKA_PACKAGE_FILE; $s=Get-AuthenticodeSignature -LiteralPath $f.FullName; @{status=$s.Status.ToString(); product=$f.VersionInfo.ProductName; company=$f.VersionInfo.CompanyName; version=$f.VersionInfo.FileVersion} | ConvertTo-Json -Compress',
        ],
        { env: { ...env, KAKA_PACKAGE_FILE: file }, stdio: 'pipe' },
      ),
    );
    assert.equal(metadata.product, 'OPENBAKA');
    assert.ok(metadata.version.startsWith(pkg.version));
    if (role === 'application') assert.equal(metadata.company, pkg.author.name);
    if (distribution) assert.equal(metadata.status, 'Valid', `Authenticode ${role}`);
    signature[role] = metadata.status;
  }
  node(['scripts/release/verify-brand-assets.mjs']);
  if (!env.KAKA_7ZIP) {
    const candidates = [
      'C:/Program Files/7-Zip/7z.exe',
      path.join(
        os.homedir(),
        'AppData/Local/electron-builder/Cache/7zip@1.0.0/7zip-win-x64-a34pt/bin/7za.exe',
      ),
    ];
    env.KAKA_7ZIP = candidates.find((file) => existsSync(file));
  }
  assert.ok(env.KAKA_7ZIP, 'Installer payload verification requires KAKA_7ZIP');
  node(['scripts/release/verify-installer.mjs']);
}

const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') || 'PATH';
const nativePath = (env[pathKey] || '')
  .split(path.delimiter)
  .filter((entry) => !existsSync(path.join(entry, mac ? 'node' : 'node.exe')))
  .join(path.delimiter);
function verifyRuntime(executable, appResources) {
  run(executable, [path.join(projectRoot, 'tests/acceptance/harness/packaged-runtime.mjs')], {
    env: {
      ...env,
      [pathKey]: nativePath,
      ELECTRON_RUN_AS_NODE: '1',
      KAKA_RUNTIME_ROOT: path.join(appResources, 'dist'),
    },
  });
  run(executable, [path.join(projectRoot, 'tests/acceptance/remote-access-service.mjs')], {
    env: {
      ...env,
      [pathKey]: nativePath,
      ELECTRON_RUN_AS_NODE: '1',
      KAKA_RUNTIME_ROOT: path.join(appResources, 'dist'),
      KAKA_P2P_BINARY: path.join(appResources, 'dist/runtime/p2p', mac ? 'kaka-p2p' : 'kaka-p2p.exe'),
      KAKA_REMOTE_EVIDENCE: path.join(evidence, 'remote-access-service'),
    },
  });
  node(['tests/acceptance/ui/product.mjs'], {
    env: { ...env, KAKA_UI_EXE: executable, KAKA_UI_OUT: evidence },
  });
}
if (mac && artifact) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-install-'));
  const mount = path.join(temp, 'volume');
  const installed = path.join(temp, 'OPENBAKA.app');
  await fs.mkdir(mount);
  let attached = false;
  try {
    run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, artifact]);
    attached = true;
    run('/usr/bin/ditto', [path.join(mount, 'OPENBAKA.app'), installed]);
    const installedResources = path.join(installed, 'Contents/Resources/app');
    await verifyPackagedFiles(installedResources, { signedFiles });
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed]);
    verifyRuntime(path.join(installed, 'Contents/MacOS/OPENBAKA'), installedResources);
  } finally {
    if (attached) run('/usr/bin/hdiutil', ['detach', mount]);
    await fs.rm(temp, { recursive: true, force: true });
  }
} else verifyRuntime(exe, resources);

async function digestFile(file, algorithm, encoding) {
  const digest = createHash(algorithm);
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest(encoding);
}

async function describeArtifact(file, name = path.basename(file)) {
  const localName = path.basename(file);
  return {
    name,
    ...(name === localName ? {} : { file: localName }),
    bytes: (await fs.stat(file)).size,
    sha256: await digestFile(file, 'sha256', 'hex'),
  };
}

if (distribution) {
  assert.ok(
    hasUpdateConfiguration(process.platform, path.dirname(resources)),
    'Missing signed update configuration',
  );
  const updateManifest = path.join(out, mac ? 'latest-mac.yml' : 'latest.yml');
  const info = parse(await fs.readFile(updateManifest, 'utf8'));
  assert.equal(info.version, pkg.version);
  assert.equal(info.files.length, 1, 'Expected one installable update artifact');
  const updateFile = info.files[0];
  const payload = mac ? path.join(out, `OPENBAKA-${pkg.version}-mac-arm64.zip`) : artifact;
  assert.match(updateFile.url, mac ? /^[\w.-]+\.zip$/ : /^[\w.-]+\.exe$/);
  if (mac) assert.equal(updateFile.url, path.basename(payload));
  assert.equal(updateFile.sha512, await digestFile(payload, 'sha512', 'base64'));
  if (updateFile.size !== undefined) assert.equal(updateFile.size, (await fs.stat(payload)).size);
  if (mac) {
    const unpacked = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-update-zip-'));
    try {
      run('/usr/bin/ditto', ['-x', '-k', payload, unpacked]);
      const app = path.join(unpacked, 'OPENBAKA.app');
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
      run('/usr/bin/xcrun', ['stapler', 'validate', app]);
      const manifestFile = path.join(app, 'Contents/Resources/app/dist/build-manifest.json');
      assert.equal(
        JSON.parse(await fs.readFile(manifestFile, 'utf8')).sourceSnapshotId,
        manifest.sourceSnapshotId,
      );
    } finally {
      await fs.rm(unpacked, { recursive: true, force: true });
    }
  }
  updateArtifacts.push(
    await describeArtifact(updateManifest),
    await describeArtifact(payload, updateFile.url),
  );
  const blockmap = `${payload}.blockmap`;
  if (existsSync(blockmap))
    updateArtifacts.push(await describeArtifact(blockmap, `${updateFile.url}.blockmap`));
}
const receipt = {
  version: pkg.version,
  sourceSnapshotId: manifest.sourceSnapshotId,
  head: env.DEVFLOW_HEAD || run('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }).trim(),
  platform: process.platform,
  arch: process.arch,
  distribution,
  signature,
  audit: { dependencies: 'all, including shipped Electron', threshold: 'moderate' },
  installerPayloadVerified: !mac,
  components: { protocolVersion: 2, p2p, web, brokerDeploymentVerified: false },
  artifact: artifact ? await describeArtifact(artifact) : null,
  ...(distribution ? { updateArtifacts } : {}),
  scope: 'Build, dependency audit, native package, bundled runtime and isolated desktop UI',
};
await fs.writeFile(path.join(out, 'release-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt));
