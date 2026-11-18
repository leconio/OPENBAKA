import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyMemory } from './memory.mjs';

// Run this file with the packaged executable in Electron's Node mode.
assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
const root = path.resolve(process.env.KAKA_RUNTIME_ROOT);
const memoryEvidence = await verifyMemory(root);
await assert.rejects(fs.access(path.join(root, 'runtime/node')), { code: 'ENOENT' });
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
// mobilecli creates a Unix socket whose full path is limited to 103 bytes on macOS.
const qaRoot = process.platform === 'darwin' ? '/tmp' : path.resolve('.kaka');
await fs.mkdir(qaRoot, { recursive: true });
const dataDir = await fs.mkdtemp(path.join(qaRoot, 'kaka-rt-'));
const host = new AppHost({ root, dataDir, vault: {} });
const p2pRoot = path.join(root, 'runtime/p2p');
const p2pBinary = path.join(p2pRoot, process.platform === 'win32' ? 'kaka-p2p.exe' : 'kaka-p2p');
assert.deepEqual(
  (await fs.readdir(p2pRoot)).sort(),
  [path.basename(p2pBinary), 'THIRD_PARTY_LICENSES.txt'].sort(),
);
const isolatedEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'),
);
isolatedEnvironment.PATH = '';
const p2pProbe = spawnSync(p2pBinary, ['--version'], {
  cwd: dataDir,
  env: isolatedEnvironment,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 10000,
});
assert.ifError(p2pProbe.error);
assert.equal(p2pProbe.status, 0, p2pProbe.stderr);
const p2pVersion = JSON.parse(p2pProbe.stdout);
assert.deepEqual(p2pVersion.mapping, { udp: 'go', tcp: 'go', externalHelper: false });
assert.match(await fs.readFile(path.join(p2pRoot, 'THIRD_PARTY_LICENSES.txt'), 'utf8'), /NATMap 20260214/);

// Exercise the real SDK without hitting a cloud provider or touching a phone.
const reply = 'PACKAGED_RUNTIME_READY';
let requests = 0;
const server = http.createServer(async (req, res) => {
  for await (const _ of req) {
    // Drain the request before sending the streaming response.
  }
  requests++;
  const chunk = (delta, finish_reason) => ({
    id: 'chatcmpl_fixture',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'runtime-fixture',
    choices: [{ index: 0, delta, finish_reason }],
  });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const frame of [chunk({ role: 'assistant', content: reply }, null), chunk({}, 'stop')])
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  res.end('data: [DONE]\n\n');
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
try {
  await host.initialize();
  const components = await host.remoteAccess.components();
  assert.equal(components.binary, p2pBinary);
  assert.deepEqual(Object.keys(components).sort(), ['binary', 'server']);
  Object.assign(host.state.models[0], {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    model: 'runtime-fixture',
  });
  // Explicitly authorize only this synthetic loopback model in Store fixtures.
  if (host.dataSharing.required) await host.dataSharing.accept(host.dataSharing.snapshot().token);
  const { service } = await host.startServices();
  assert.deepEqual(service, { status: 'ready', error: null, dsh: 'ready', mobile: 'ready' });
  assert.ok(host.mobile.tools.some(({ name }) => name === 'mobile_list_available_devices'));
  const devices = await host.mobile.call('mobile_list_available_devices', {});
  assert.ok(
    !devices.isError,
    devices.content
      .filter(({ type }) => type === 'text')
      .map(({ text }) => text)
      .join('\n'),
  );
  assert.ok(devices.content.some(({ type, text }) => type === 'text' && text));
  const result = await host.runtime.harness.run('Reply with the fixture text.', { sessionId: randomUUID() });
  assert.equal(result.finalResponse.trim(), reply);
  assert.equal(requests, 1);
  // Verify that the selected source-only IM adapters keep their full module
  // closure after removing the upstream bundled UI, mail and voice features.
  const { upstream } = await import(
    pathToFileURL(path.join(root, 'packages/host/src/channels/transport-utils.mjs'))
  );
  const channelImports = [
    'shared/file-download.mjs',
    'qq/qr-auth.mjs',
    'wecom/qr-auth.mjs',
    'wecom/wecom-bridge.mjs',
    'dingtalk/dingtalk-api.mjs',
  ];
  for (const module of channelImports) await upstream(module);
  if (host.distribution.edition === 'microsoft-store') await import('./packaged-store-documents.mjs');
  const scriptTask = { id: 'packaged-workspace-fixture', attachments: [], outputFiles: [] };
  const requested = path.join(dataDir, 'requested-input.txt');
  await fs.writeFile(requested, 'synthetic requested data');
  await host.workspace.call(
    'workspace_write',
    {
      path: 'scripts/workspace.mjs',
      content: `import { readFileSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      const data = readFileSync(${JSON.stringify(requested)}, 'utf8');
      const child = spawnSync(process.execPath, ['--version'], { encoding: 'utf8', windowsHide: true });
      console.log(JSON.stringify({
        data,
        childExit: child.status,
        childVersion: child.stdout?.trim(),
        privateGatePresent: Object.hasOwn(process.env, 'KAKA_GATE_TOKEN'),
        nodeOptionsPresent: Object.hasOwn(process.env, 'NODE_OPTIONS'),
        electron: process.versions.electron,
      }));`,
    },
    { task: scriptTask },
  );
  const priorGate = process.env.KAKA_GATE_TOKEN;
  const priorOptions = process.env.NODE_OPTIONS;
  process.env.KAKA_GATE_TOKEN = 'synthetic-packaged-fixture';
  process.env.NODE_OPTIONS = '--no-warnings';
  const script = await host.workspace
    .call('node_run', { path: 'scripts/workspace.mjs' }, { task: scriptTask })
    .finally(() => {
      if (priorGate === undefined) delete process.env.KAKA_GATE_TOKEN;
      else process.env.KAKA_GATE_TOKEN = priorGate;
      if (priorOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = priorOptions;
    });
  assert.equal(script.exitCode, 0, script.stderr);
  assert.deepEqual(JSON.parse(script.stdout), {
    data: 'synthetic requested data',
    childExit: 0,
    childVersion: process.version,
    privateGatePresent: false,
    nodeOptionsPresent: false,
    electron: process.versions.electron,
  });
  console.log(
    JSON.stringify({
      platform: process.platform,
      mapping: p2pVersion.mapping,
      node: process.versions.node,
      electron: process.versions.electron,
      service,
      mobileDeviceListing: true,
      dshPrompt: true,
      packagedWorkspaceScript: true,
      channelImports,
      nativeMemoryChecks: memoryEvidence.checks.length,
    }),
  );
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  if (host.server) await host.close();
}
