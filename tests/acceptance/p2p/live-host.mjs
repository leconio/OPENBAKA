import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { projectRoot, runtimeCache } from '../../../scripts/lib/layout.mjs';

// Explicitly invoked acceptance only. Credentials/receipts stay in ignored
// .kaka, and media travels directly between the browser and the native Host.
const session = process.env.KAKA_P2P_TEST_SESSION;
assert.match(session || '', /^[a-zA-Z0-9-]{4,80}$/);
const directory = path.join(projectRoot, '.kaka/p2p-live', session);
await fs.mkdir(directory, { recursive: true, mode: 0o700 });
const readyFile = path.join(directory, 'ready.json');
const stopFile = path.join(directory, 'stop-parent');
const cutFile = path.join(directory, 'cut-anchor');
await fs.rm(stopFile, { force: true });
await fs.rm(cutFile, { force: true });
const ip = process.env.KAKA_P2P_TEST_IP;
assert.equal(net.isIP(ip), 4);
const sockets = new Set();
const anchors = new Set();
const track = (socket) => {
  sockets.add(socket);
  // A timed-out STUN probe may close with RST. That is a normal fixture
  // connection result, not a reason to terminate the owning acceptance run.
  socket.on('error', () => socket.destroy());
  socket.once('close', () => sockets.delete(socket));
};
const anchor = http.createServer((request, response) => {
  response.setHeader('Keep-Alive', 'timeout=60');
  response.writeHead(200, { 'content-length': '0' });
  response.end();
});
anchor.keepAliveTimeout = 60000;
anchor.on('connection', (socket) => {
  track(socket);
  anchors.add(socket);
  socket.once('close', () => anchors.delete(socket));
});
const stun = net.createServer((socket) => {
  track(socket);
  socket.setTimeout(5000, () => socket.destroy());
  let bytes = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    bytes = Buffer.concat([bytes, chunk]);
    if (bytes.length < 20) return;
    if (bytes.length !== 20 || bytes.readUInt16BE(0) !== 1 || bytes.readUInt32BE(4) !== 0x2112a442) {
      socket.destroy();
      return;
    }
    const address = socket.remoteAddress
      .replace(/^::ffff:/, '')
      .split('.')
      .map(Number);
    const response = Buffer.alloc(32);
    response.writeUInt16BE(0x101, 0);
    response.writeUInt16BE(12, 2);
    bytes.copy(response, 4, 4, 20);
    response.writeUInt16BE(0x20, 20);
    response.writeUInt16BE(8, 22);
    response[25] = 1;
    response.writeUInt16BE(socket.remotePort ^ 0x2112, 26);
    const cookie = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
    address.forEach((value, index) => {
      response[28 + index] = value ^ cookie[index];
    });
    socket.end(response);
  });
});
await new Promise((resolve, reject) => anchor.once('error', reject).listen(0, ip, resolve));
await new Promise((resolve, reject) => stun.once('error', reject).listen(0, ip, resolve));
const fixture = {
  // Acceptance owns an ephemeral mapping port; never reuse the user's fixed
  // production port. A rebuild must then advertise its new listener.
  tcpBindPort: 0,
  httpKeepalive: `${ip}:${anchor.address().port}`,
  tcpSTUN: `${ip}:${stun.address().port}`,
  tcpFallbacks: [],
};
await fs.writeFile(path.join(directory, 'fixture.json'), JSON.stringify(fixture), { mode: 0o600 });

let child;
try {
  const cfg = JSON.parse(
    await fs.readFile(
      process.env.KAKA_P2P_CONFIG || path.join(projectRoot, '.kaka/p2p/host-config.json'),
      'utf8',
    ),
  );
  const adb =
    process.env.KAKA_P2P_TEST_ADB ||
    path.join(runtimeCache, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  const adbPort = Number(process.env.KAKA_P2P_TEST_ADB_PORT || 5038);
  assert.ok(Number.isInteger(adbPort) && adbPort >= 1024 && adbPort <= 65535);
  const env = {
    ...process.env,
    ADB_SERVER_SOCKET: `tcp:127.0.0.1:${adbPort}`,
    ANDROID_ADB_SERVER_PORT: String(adbPort),
  };
  const command = (args) =>
    execFileSync(adb, ['-P', String(adbPort), ...args], {
      env,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000,
    });
  if (process.env.KAKA_P2P_TEST_ADB_SERVER_REMOTE !== '1')
    command(['--one-device', 'KAKA_QA_NETWORK_ONLY', 'start-server']);
  const devices = (process.env.KAKA_P2P_TEST_DEVICES || '').split(',').filter(Boolean);
  assert.ok(devices.length > 0 && devices.every((device) => /^192\.168\.51\.\d{1,3}:5555$/.test(device)));
  for (const device of devices) {
    command(['connect', device]);
    assert.equal(command(['-s', device, 'get-state']).trim(), 'device');
  }
  assert.ok(!command(['devices']).includes('SERIAL'), 'QA ADB service must exclude physical USB devices');
  const binary =
    process.env.KAKA_P2P_BINARY ||
    path.join(runtimeCache, 'p2p', process.platform === 'win32' ? 'kaka-p2p.exe' : 'kaka-p2p');
  const server = process.env.KAKA_P2P_TEST_SERVER || path.join(runtimeCache, 'scrcpy/scrcpy-server');
  const version = JSON.parse(execFileSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true }));
  assert.deepEqual(version.mapping, { udp: 'go', tcp: 'go', externalHelper: false });
  const runtime = path.join(directory, 'runtime.json');
  child = spawn(
    binary,
    [
      '--config-stdin',
      '--adb',
      adb,
      '--scrcpy-server',
      server,
      '--listen',
      '127.0.0.1:0',
      '--runtime',
      runtime,
      '--managed-control',
      '--exit-on-stdin-close',
    ],
    {
      cwd: projectRoot,
      env,
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    },
  );
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(Error(`Native Host exited ${code}`))));
  });
  void exited.catch(() => {});
  // Native output may contain details of a test failure; never forward config or
  // authorization values into the public acceptance log.
  child.stderr.on('data', (chunk) => {
    void fs.appendFile(path.join(directory, 'native-private.log'), chunk, { mode: 0o600 }).catch(() => {});
  });
  child.stdin.on('error', () => {});
  let mapping = fixture;
  if (process.env.KAKA_P2P_TEST_FIXTURE)
    mapping = JSON.parse(await fs.readFile(process.env.KAKA_P2P_TEST_FIXTURE, 'utf8'));
  child.stdin.write(
    JSON.stringify({ ...cfg, ...(process.env.KAKA_P2P_TEST_PRODUCTION === '1' ? {} : mapping) }) + '\n',
  );
  let receipt;
  for (let attempt = 0; attempt < 200; attempt++) {
    receipt = await fs
      .readFile(runtime, 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (receipt?.pid === child.pid && receipt?.buildId === version.buildId) break;
    receipt = null;
    if (child.exitCode !== null) throw Error('Native Host exited before creating its private receipt');
    await delay(50);
  }
  assert.ok(receipt);
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch('http://' + receipt.listen + '/api/state', {
        headers: { 'X-Kaka-Admin': receipt.adminToken },
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) break;
    } catch {}
    if (attempt === 99) throw Error('Native owner HTTP listener was not ready');
    await delay(25);
  }
  await fs.writeFile(
    readyFile,
    JSON.stringify({ ...receipt, ip, fixture, version, devices, stopFile, cutFile }),
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      ready: true,
      readyFile,
      buildId: version.buildId,
      discovery:
        process.env.KAKA_P2P_TEST_PRODUCTION === '1' ? 'production endpoints' : 'controlled LAN STUN/HTTP',
    }),
  );
  const monitor = setInterval(async () => {
    if (await fs.stat(stopFile).catch(() => null)) child.stdin.end();
    if (await fs.stat(cutFile).catch(() => null)) {
      await fs.rm(cutFile, { force: true });
      for (const socket of anchors) socket.destroy();
    }
  }, 100);
  try {
    await exited;
  } finally {
    clearInterval(monitor);
  }
  assert.equal(await fs.stat(runtime).catch(() => null), null, 'Native Host must remove its private receipt');
} finally {
  if (child?.pid && child.exitCode === null) {
    child.stdin.end();
    await new Promise((resolve) => child.once('exit', resolve));
  }
  for (const socket of sockets) socket.destroy();
  await Promise.all([
    new Promise((resolve) => anchor.close(resolve)),
    new Promise((resolve) => stun.close(resolve)),
  ]);
  await fs.rm(readyFile, { force: true });
  await fs.rm(stopFile, { force: true });
  await fs.rm(cutFile, { force: true });
}
