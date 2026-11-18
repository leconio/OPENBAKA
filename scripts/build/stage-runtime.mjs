import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  androidSourceId,
  buildRoot,
  clearOutput,
  hash,
  runtimeCache,
  writeBuildManifest,
} from '../lib/layout.mjs';
import { toolPins, verifyToolFiles } from './runtime-tools.mjs';
import { p2pSourceId } from './p2p-host.mjs';
import { engramRuntime, copyMemoryNotices } from './stage-memory.mjs';
import { stagePhoneOcr } from './phone-ocr-assets.mjs';
const mac = process.platform === 'darwin';
if (!mac && process.platform !== 'win32') throw Error('Use the native platform staging command');
const arch = process.arch === 'x64' ? 'x86_64' : process.arch;
await fs.access(path.join(buildRoot, 'build-manifest.json'));
const executable = (name) => (mac ? name : `${name}.exe`);
const adb = path.resolve(process.env.KAKA_ADB || path.join(runtimeCache, 'platform-tools'));
const adbPath = path.join(adb, executable('adb'));
const scrcpy = path.resolve(process.env.KAKA_SCRCPY || path.join(runtimeCache, 'scrcpy'));
await fs.access(path.join(scrcpy, executable('scrcpy')));
const scrcpyFiles = (await fs.readdir(scrcpy)).filter(
  (name) =>
    /^(LICENSE|NOTICE)/i.test(name) ||
    (mac
      ? ['scrcpy', 'scrcpy-server', 'scrcpy.png', 'disconnected.png'].includes(name)
      : (name === 'scrcpy-server' || /\.(exe|dll)$/i.test(name)) &&
        !['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll'].includes(name)),
);
const network = path.resolve(process.env.KAKA_NETWORK_RUNTIME || path.join(runtimeCache, 'network'));
const companion = 'openbaka-android.apk';
const androidBuild = await fs.readFile(path.join(network, 'android-build.json'), 'utf8').catch((error) => {
  if (error.code !== 'ENOENT') throw error;
  throw Error('Android companion is missing. Run npm run build:android.');
});
const android = JSON.parse(androidBuild);
if (
  android.sourceSnapshotId !== (await androidSourceId()) ||
  android.artifacts?.find(({ name }) => name === companion)?.sha256 !==
    hash(await fs.readFile(path.join(network, companion)))
)
  throw Error('Android companion does not match this source. Run npm run build:android.');
const runtime = [
  ['network', network, [executable('kaka-network'), companion, 'LICENSE.gvisor', 'THIRD_PARTY_LICENSES.txt']],
  [
    'platform-tools',
    adb,
    mac
      ? ['adb', 'NOTICE.txt', 'source.properties']
      : ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'NOTICE.txt', 'source.properties'],
  ],
  ['scrcpy', scrcpy, scrcpyFiles],
];
const pins = await toolPins();
runtime.push(await engramRuntime());
await verifyToolFiles(adb, pins['platform-tools'], runtime[1][2]);
await verifyToolFiles(scrcpy, pins.scrcpy, scrcpyFiles);
// Private broker credentials stay in the Host data directory, never in the package.
const p2p = path.resolve(process.env.KAKA_P2P_RUNTIME || path.join(runtimeCache, 'p2p'));
await fs.access(path.join(p2p, executable('kaka-p2p')));
const p2pVersion = JSON.parse(
  execFileSync(path.join(p2p, executable('kaka-p2p')), ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
  }),
);
if (
  p2pVersion.protocolVersion !== 2 ||
  p2pVersion.temporaryRooms !== true ||
  p2pVersion.oneTimeLinks !== true ||
  p2pVersion.buildId !== (await p2pSourceId())
)
  throw Error('P2P host does not match this source. Run npm run build:p2p.');
runtime.push(['p2p', p2p, [executable('kaka-p2p'), 'THIRD_PARTY_LICENSES.txt']]);
if (
  p2pVersion.mapping?.udp !== 'go' ||
  p2pVersion.mapping?.tcp !== 'go' ||
  p2pVersion.mapping?.externalHelper !== false
)
  throw Error('P2P UDP/TCP mapping must be built into the native Go host.');
let thinAdb = false;
if (mac) {
  await fs.access(path.join(scrcpy, 'scrcpy-server'));
  await fs.access(path.join(scrcpy, 'LICENSE'));
  for (const file of [adbPath, path.join(scrcpy, 'scrcpy')])
    execFileSync('/usr/bin/lipo', ['-verify_arch', arch, file]);
  thinAdb = execFileSync('/usr/bin/lipo', ['-archs', adbPath], { encoding: 'utf8' }).trim() !== arch;
}
const runtimeOutput = path.join(buildRoot, 'runtime');
for (const [, directory, names] of runtime) {
  for (const name of names) {
    const input = await fs.realpath(path.join(directory, name));
    const relative = path.relative(runtimeOutput, input);
    if (relative === '' || (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)))
      throw Error(`Runtime input must be outside the generated directory: ${input}`);
  }
}
// Windows can keep a staged adb.exe mapped while the app is being tested.
// Preserve the platform-tools directory only when it matches the pinned inputs byte for byte.
const stagedAdb = path.join(runtimeOutput, 'platform-tools');
const stagedAdbEntries = mac
  ? []
  : await fs.readdir(stagedAdb, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
const adbNames = runtime[1][2];
const reuseAdb =
  stagedAdbEntries.length === adbNames.length &&
  stagedAdbEntries.every((entry) => entry.isFile() && adbNames.includes(entry.name)) &&
  (
    await Promise.all(
      adbNames.map(async (name) =>
        (await fs.readFile(path.join(stagedAdb, name))).equals(await fs.readFile(path.join(adb, name))),
      ),
    )
  ).every(Boolean);

// Drop old staged output, including standalone Node left by an earlier build.
if (reuseAdb) {
  if ((await fs.realpath(runtimeOutput)) !== runtimeOutput)
    throw Error(`Refuse to clear linked output: ${runtimeOutput}`);
  for (const name of await fs.readdir(runtimeOutput)) {
    if (name === 'platform-tools') continue;
    const target = path.resolve(runtimeOutput, name);
    if (path.dirname(target) !== runtimeOutput || (await fs.realpath(target)) !== target)
      throw Error(`Refuse to clear output outside the staged runtime: ${target}`);
    await fs.rm(target, { recursive: true, force: true });
  }
} else {
  await clearOutput('runtime');
}
for (const [kind, directory, names] of runtime) {
  if (reuseAdb && kind === 'platform-tools') continue;
  const target = path.join(buildRoot, 'runtime', kind);
  await fs.mkdir(target, { recursive: true });
  for (const name of names) {
    const source = path.join(directory, name);
    const destination = path.join(target, name);
    if (thinAdb && source === adbPath) {
      execFileSync('/usr/bin/lipo', [source, '-thin', arch, '-output', destination]);
      await fs.chmod(destination, 0o755);
    } else {
      await fs.copyFile(source, destination);
    }
  }
}
await copyMemoryNotices();
await stagePhoneOcr();
await writeBuildManifest();
console.log(`Staged native tools in dist/runtime. Cache: ${runtimeCache}`);
