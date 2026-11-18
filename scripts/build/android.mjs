import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { projectRoot, runtimeCache, hash } from '../lib/layout.mjs';

if (process.platform !== 'win32')
  throw Error(
    'Use the Windows project-dev entry to build Android in WSL, or open apps/android in Android Studio.',
  );
const dev = path.join(os.homedir(), 'Tools/dev.ps1');
const { stdout } = await promisify(execFile)(
  'pwsh.exe',
  ['-NoProfile', '-File', dev, 'build', '-Project', projectRoot, '-Target', 'android'],
  { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 600000 },
);
const receipt = JSON.parse(stdout.trim());
if (receipt.status !== 'passed') throw Error('Android verification failed: ' + receipt.run_id);
const directory = path.join(runtimeCache, 'network');
await fs.mkdir(directory, { recursive: true });
for (const artifact of receipt.targets.android.artifacts) {
  if (!artifact.name.endsWith('.apk')) continue;
  const source = '\\\\wsl.localhost\\Ubuntu-24.04' + artifact.path.replaceAll('/', '\\');
  const filename = artifact.name.includes('network-probe')
    ? 'kakabaka-network-probe.apk'
    : 'kakabaka-android.apk';
  const destination = path.join(directory, filename);
  await fs.copyFile(source, destination);
  if (hash(await fs.readFile(destination)) !== artifact.sha256)
    throw Error('Collected APK checksum mismatch');
}
await fs.writeFile(
  path.join(directory, 'android-build.json'),
  JSON.stringify(
    { runId: receipt.run_id, source: receipt.source, artifacts: receipt.targets.android.artifacts },
    null,
    2,
  ) + '\n',
);
console.log(`Android build, unit tests and lint passed: ${receipt.run_id}`);
