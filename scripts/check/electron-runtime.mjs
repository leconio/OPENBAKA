import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostRuntimeEnvironment } from '../../packages/host/src/runtime-environment.mjs';

const require = createRequire(import.meta.url);
const executable = require('electron');
const addon = require.resolve('node-addon-require-builtin');
const source = `
  const assert = require('node:assert/strict');
  const requireInternal = process.versions.electron ? require : require(${JSON.stringify(addon)}).requireBuiltin;
  const loader = requireInternal('internal/modules/esm/loader').getOrInitializeCascadedLoader();
  assert.equal(typeof loader.resolveSync, 'function');
  assert.equal(typeof requireInternal('internal/modules/cjs/loader').Module._resolveFilename, 'function');
  assert.equal(typeof requireInternal('internal/modules/helpers').getCjsConditions, 'function');
  assert.equal(typeof requireInternal('internal/modules/esm/utils').getDefaultConditions, 'function');
  assert.equal(typeof requireInternal('internal/modules/esm/resolve').defaultResolve, 'function');
  console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node, v8: process.versions.v8 }));
`;
const exec = promisify(execFile);
const environment = hostRuntimeEnvironment();

async function checkRuntime(command, args, env) {
  const { stdout } = await exec(command, [...args, '-e', source], {
    env,
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 64 * 1024,
  });
  return JSON.parse(stdout);
}

try {
  const developer = await checkRuntime(process.execPath, [], environment);
  const packaged = await checkRuntime(executable, ['--expose-internals'], {
    ...environment,
    ELECTRON_RUN_AS_NODE: '1',
  });
  assert.equal(packaged.electron, require('electron/package.json').version);
  console.log(JSON.stringify({ developer, packaged }));
} catch (error) {
  console.error('DSH module loader compatibility check failed.');
  console.error((error.stderr || error.message).slice(0, 4000));
  process.exitCode = 1;
}
