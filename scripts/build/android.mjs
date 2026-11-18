import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { androidSourceId, projectRoot, runtimeCache, hash } from '../lib/layout.mjs';

const android = path.join(projectRoot, 'apps/android');
const windows = process.platform === 'win32';
const tasks = [
  ':app:assembleDebug',
  ':network-probe:assembleDebug',
  ':app:testDebugUnitTest',
  ':app:lintDebug',
];
const flags = process.argv.includes('--offline') ? ['--offline', '--no-daemon'] : ['--no-daemon'];
const source = await androidSourceId();
const wrapper = windows ? process.env.ComSpec || 'cmd.exe' : './gradlew';
const prefix = windows ? ['/d', '/c', 'gradlew.bat'] : [];
const result = spawnSync(wrapper, [...prefix, ...tasks, ...flags], {
  cwd: android,
  stdio: 'inherit',
  windowsHide: true,
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
if ((await androidSourceId()) !== source)
  throw Error('Android source changed during the build. Run it again.');

const outputs = {
  'openbaka-android.apk': 'app/build/outputs/apk/debug/app-debug.apk',
  'openbaka-network-probe.apk': 'network-probe/build/outputs/apk/debug/network-probe-debug.apk',
};
const artifacts = await Promise.all(
  Object.entries(outputs).map(async ([name, file]) => ({
    name,
    bytes: await fs.readFile(path.join(android, file)),
  })),
);
const directory = path.join(runtimeCache, 'network');
await fs.mkdir(directory, { recursive: true });
for (const { name, bytes } of artifacts) await fs.writeFile(path.join(directory, name), bytes);
await fs.writeFile(
  path.join(directory, 'android-build.json'),
  JSON.stringify(
    {
      sourceSnapshotId: source,
      artifacts: artifacts.map(({ name, bytes }) => ({ name, sha256: hash(bytes) })),
    },
    null,
    2,
  ) + '\n',
);
console.log(`Android build, unit tests and lint passed. APKs staged in ${directory}`);
