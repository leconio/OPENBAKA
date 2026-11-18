import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../lib/layout.mjs';
import { p2pSourceId } from '../build/p2p-host.mjs';

// Windows Firewall identifies executables by path. Never run a network test
// directly from go test's new temporary directory on every invocation.
const output = path.join(projectRoot, '.cache/native-tests');
await fs.mkdir(output, { recursive: true });
const binary = path.join(output, process.platform === 'win32' ? 'p2p-host.test.exe' : 'p2p-host.test');
const buildId = await p2pSourceId();
const run = (program, args, options = {}) => {
  const result = spawnSync(program, args, {
    cwd: projectRoot,
    env: process.env,
    windowsHide: true,
    stdio: 'inherit',
    ...options,
  });
  if (result.error || result.status !== 0)
    throw result.error || Error(`Native P2P check exited ${result.status}`);
};
run(process.env.KAKA_GO || 'go', [
  '-C',
  'packages/p2p-host',
  'test',
  '-c',
  ...(process.argv.includes('--race') ? ['-race'] : []),
  '-ldflags',
  `-X github.com/kakabaka/kakabaka/p2p-host.buildID=${buildId}`,
  '-o',
  binary,
  '.',
]);
run(binary, ['-test.v', '-test.timeout=60s']);
