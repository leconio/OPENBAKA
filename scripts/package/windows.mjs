import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, packageInfo, releaseDirectory } from '../lib/layout.mjs';
const require = createRequire(import.meta.url);
const pkg = await packageInfo();
const prepackagedIndex = process.argv.indexOf('--prepackaged');
const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
const args = [
  require.resolve('electron-builder/cli.js'),
  '--config',
  'config/electron-builder.cjs',
  '--win',
  process.argv.includes('--dir') ? 'dir' : 'nsis',
  '--x64',
  '--publish',
  'never',
  `--config.directories.output=${releaseDirectory(pkg.version)}`,
];
if (fs.existsSync(path.join(electronDist, 'electron.exe')))
  args.push(`--config.electronDist=${electronDist}`);
if (prepackagedIndex >= 0) {
  const directory = process.argv[prepackagedIndex + 1];
  if (!directory || !fs.existsSync(path.join(directory, 'resources/app/package.json')))
    throw Error('Expected a verified unpacked application after --prepackaged');
  args.push('--prepackaged', path.resolve(directory));
}
const child = spawn(process.execPath, args, {
  cwd: projectRoot,
  stdio: 'inherit',
  windowsHide: true,
  env: {
    ...process.env,
    ELECTRON_BUILDER_COMPRESSION_LEVEL: process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL || '3',
  },
});
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code || 0;
});
