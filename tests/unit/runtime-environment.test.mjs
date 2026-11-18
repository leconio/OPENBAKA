import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  nodeRuntimeEnvironment,
  hostRuntimeEnvironment,
  mobileRuntimeEnvironment,
  bundledMobilecliPath,
  dshDependenciesPatch,
  desktopNodePath,
} from '../../packages/host/src/runtime-environment.mjs';
import { packageFile } from '../../packages/host/src/dependencies.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';

test('installed apps select embedded Node and source launches select developer Node', () => {
  const executable = path.resolve('.kaka/App/OPENBAKA.exe');
  const parent = { KAKA_NODE: '/foreign/node', npm_node_execpath: '/foreign/npm-node' };
  assert.equal(desktopNodePath({ packaged: true, executable, parent }), executable);
  assert.equal(desktopNodePath({ packaged: false, executable, parent }), '/foreign/node');
  assert.equal(desktopNodePath({ packaged: false, executable, parent: {} }), 'node');
  assert.equal(
    desktopNodePath({ packaged: false, executable, parent: { npm_node_execpath: '/foreign/npm-node' } }),
    '/foreign/npm-node',
  );
});

test('DSH children get a private home and app-owned Node paths without ambient startup injection', () => {
  const foreignPath = path.resolve('.kaka/foreign-tools');
  const home = path.resolve('.kaka/private-dsh');
  const env = nodeRuntimeEnvironment({
    parent: {
      PATH: foreignPath,
      HOME: '/foreign-home',
      NODE_OPTIONS: '--require=bad.js',
      NODE_PATH: foreignPath,
      DSH_PROFILE: 'foreign',
      DSH_HOME: '/foreign-dsh',
      DSH_BUNDLED_OFFICE_CLI: '/external-office',
      NPM_CONFIG_PREFIX: foreignPath,
      SHELL: '/external-shell',
      API_TOKEN: 'fixture-secret',
    },
    home,
    extra: { DSH_HOME: home, KAKA_GATE_TOKEN: 'explicit-task-gate' },
  });
  assert.equal(env.HOME, home);
  assert.equal(env.USERPROFILE, home);
  assert.equal(env.DSH_HOME, home);
  assert.equal(env.KAKA_GATE_TOKEN, 'explicit-task-gate');
  assert.ok(env.PATH.split(path.delimiter).includes(path.dirname(process.execPath)));
  assert.ok(!env.PATH.split(path.delimiter).includes(foreignPath));
  for (const key of [
    'NODE_OPTIONS',
    'NODE_PATH',
    'DSH_PROFILE',
    'DSH_BUNDLED_OFFICE_CLI',
    'NPM_CONFIG_PREFIX',
    'SHELL',
    'API_TOKEN',
  ])
    assert.equal(env[key], undefined, key);
});

test('the Host retains explicit Android, Java and certificate settings without ambient Node startup options', () => {
  const parent = {
    PATH: '/explicit/tools',
    ADB_SERVER_SOCKET: 'tcp:127.0.0.1:5038',
    ADB_VENDOR_KEYS: '/authorized/keys',
    JAVA_HOME: '/explicit/java',
    ANDROID_SDK_ROOT: '/explicit/sdk',
    NODE_EXTRA_CA_CERTS: '/explicit/ca.pem',
    KAKA_ADB_PATH: '/explicit/adb',
    KAKA_PHONE_TOUCH_PACING: '1',
    NODE_OPTIONS: '--require=bad.js',
    NODE_PATH: '/foreign/node',
    DSH_HOME: '/foreign-dsh',
    API_KEY: 'fixture-secret',
  };
  const env = hostRuntimeEnvironment(parent);
  for (const key of [
    'ADB_SERVER_SOCKET',
    'ADB_VENDOR_KEYS',
    'JAVA_HOME',
    'ANDROID_SDK_ROOT',
    'NODE_EXTRA_CA_CERTS',
    'KAKA_ADB_PATH',
    'KAKA_PHONE_TOUCH_PACING',
  ])
    assert.equal(env[key], parent[key]);
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'DSH_HOME', 'API_KEY']) assert.equal(env[key], undefined);
});

test('Mobile MCP pins its bundled CLI and explicit ADB while preserving the authorized server and keys', async () => {
  const adbPath = path.resolve('.kaka/sdk/platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  const cliHome = path.resolve('.kaka/owned-mobilecli');
  const env = mobileRuntimeEnvironment({
    adbPath,
    cliHome,
    parent: {
      PATH: '/foreign/tools',
      MOBILECLI_PATH: '/foreign/mobilecli',
      NODE_OPTIONS: '--require=bad.js',
      ADB_SERVER_SOCKET: 'tcp:127.0.0.1:5038',
      ANDROID_ADB_SERVER_ADDRESS: '127.0.0.1',
      ADB_VENDOR_KEYS: '/authorized/keys',
    },
  });
  assert.equal(env.MOBILECLI_PATH, bundledMobilecliPath());
  assert.ok((await fs.stat(env.MOBILECLI_PATH)).isFile());
  assert.equal(env.MOBILECLI_HOME, cliHome);
  assert.equal(env.ANDROID_HOME, path.dirname(path.dirname(adbPath)));
  assert.ok(env.PATH.split(path.delimiter).includes(path.dirname(adbPath)));
  assert.ok(!env.PATH.includes('/foreign/tools'));
  assert.equal(env.ADB_SERVER_SOCKET, 'tcp:127.0.0.1:5038');
  assert.equal(env.ANDROID_ADB_SERVER_ADDRESS, '127.0.0.1');
  assert.equal(env.ADB_VENDOR_KEYS, '/authorized/keys');
  assert.equal(env.NODE_OPTIONS, undefined);
});

test('the DSH profile disables unused external backends while retaining sessions and process ownership', async () => {
  const base = await fs.readFile(packageFile('@deepseek-ai/dsh-base', 'cordis.patch.yml'), 'utf8');
  const disabled = new Set(dshDependenciesPatch(base).map((row) => row.id));
  for (const id of [
    'tool-bash',
    'tool-pwsh',
    'tool-fs-search',
    'bash-sandbox',
    'pwsh-sandbox',
    'plugin-manager',
    'config-editor',
    'skill-office',
    'workspace-dependencies',
    'session-telemetry-otel',
  ])
    assert.ok(disabled.has(id), id);
  for (const id of [
    'subprocess',
    'session',
    'session-persistence-jsonl',
    'working-directory',
    'storage',
    'sdk-jsonrpc-server',
  ])
    assert.ok(!disabled.has(id), id);
});

test('the real Mobile MCP tool list starts with a poisoned parent Node and CLI environment', async (t) => {
  const parent = path.resolve('.kaka/runtime-environment-tests');
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'run-'));
  const keys = ['NODE_OPTIONS', 'NODE_PATH', 'MOBILECLI_PATH'];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  const client = new MobileClient({
    dataDir: directory,
    adbPath: () => path.join(directory, 'unavailable-sdk/platform-tools/adb'),
    log: () => {},
  });
  t.after(async () => {
    await client.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    assert.ok(path.resolve(directory).startsWith(parent + path.sep));
    await fs.rm(directory, { recursive: true, force: true });
  });
  process.env.NODE_OPTIONS = '--require=' + path.join(directory, 'must-not-load.cjs');
  process.env.NODE_PATH = path.join(directory, 'foreign-node-modules');
  process.env.MOBILECLI_PATH = path.join(directory, 'must-not-start');
  const tools = await client.start();
  assert.ok(tools.some((tool) => tool.name === 'mobile_take_screenshot'));
  assert.equal(client.state, 'ready');
});
