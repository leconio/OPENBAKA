import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const { RemoteAccess } = await import(
  process.env.KAKA_RUNTIME_ROOT
    ? pathToFileURL(path.join(process.env.KAKA_RUNTIME_ROOT, 'packages/host/src/remote-access.mjs')).href
    : new URL('../../packages/host/src/remote-access.mjs', import.meta.url).href
);

const evidence = path.resolve(process.env.KAKA_REMOTE_EVIDENCE || 'artifacts/qa/remote-access-service');
await fs.mkdir(evidence, { recursive: true });
const fixtures = path.join(evidence, 'fixtures');
await fs.mkdir(fixtures, { recursive: true });
const config = path.join(fixtures, 'host-config.json');
const server = path.join(fixtures, 'scrcpy-server');
await fs.writeFile(
  config,
  JSON.stringify({
    broker: 'https://broker.example',
    apiKey: 'acceptance-only-not-a-live-broker-key',
    scrcpyServerPath: server,
  }),
  { mode: 0o600 },
);
await fs.writeFile(server, 'synthetic fixture; no phone session is started');
const host = {
  root: process.env.KAKA_RUNTIME_ROOT || process.cwd(),
  dataDir: fixtures,
  device: { adbPath: () => 'adb', scrcpyPath: () => 'scrcpy' },
  changed() {},
};
const remote = new RemoteAccess(host, { env: { ...process.env, KAKA_P2P_CONFIG: config } });
const checks = [];
try {
  await remote.start();
  if (process.env.KAKA_RUNTIME_ROOT) {
    const components = await remote.components();
    assert.equal(
      components.binary,
      path.join(host.root, 'runtime/p2p', process.platform === 'win32' ? 'kaka-p2p.exe' : 'kaka-p2p'),
    );
    assert.deepEqual(Object.keys(components).sort(), ['binary', 'server']);
    checks.push('the managed Host uses its bundled Go service with no external mapping helper');
  }
  assert.match(remote.address, /^http:\/\/127\.0\.0\.1:\d+$/);
  checks.push('native managed service starts on a private random loopback port');
  const denied = await fetch(remote.address + '/api/control');
  assert.equal(denied.status, 401);
  checks.push('unauthenticated control endpoint is rejected');
  await assert.rejects(remote.api('/api/control'), (error) => error.ended === true);
  checks.push('authenticated service explicitly reports no active share');
  assert.equal(remote.snapshot(), null);
  assert.ok(!JSON.stringify(remote.snapshot()).includes(remote.token));
  const exited = remote.exited;
  await remote.close();
  await exited;
  checks.push('closing the parent stdin stops the native service and removes its receipt');
  const runs = await fs.readdir(path.join(fixtures, 'remote-access'));
  assert.equal(runs.length, 0);
  await fs.writeFile(
    path.join(evidence, 'receipt.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        scope:
          'Real native packaged service, bundled component discovery, loopback HTTP and parent-stdin lifecycle. Synthetic credentials; no cloud room, phone session, model call or WeChat delivery.',
        checks,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    JSON.stringify({ passed: true, checks: checks.length, receipt: path.join(evidence, 'receipt.json') }),
  );
} finally {
  await remote.close();
  await fs.unlink(config).catch(() => {});
  await fs.unlink(server).catch(() => {});
}
