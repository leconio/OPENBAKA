import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import {
  WirelessPairing,
  parseMdnsServices,
  endpoint,
  findWirelessPhone,
} from '../../packages/host/src/wireless.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { InputMethodGuard } from '../../packages/host/src/input-method.mjs';
import { taskWithoutImages, taskImages } from '../../packages/host/src/report.mjs';
import {
  screenPoint,
  dragGesture,
  wheelGesture,
} from '../../apps/desktop/src/renderer/lib/phone/gestures.ts';

test('wireless discovery distinguishes pairing/connect and rejects malformed addresses', () => {
  const raw =
    'List of discovered mdns services\nphone-A\t_adb-tls-connect._tcp\t192.168.1.4:37000\nphone-A\t_adb-tls-pairing._tcp.local.\t192.168.1.4:38000\nphone-B _adb-tls-connect._tcp [::1]:39000\ninvalid _adb-tls-connect._tcp 999.999.1.1:123\nzero _adb-tls-connect._tcp 0.0.0.0:100\nother _http._tcp 192.168.1.2:80';
  const services = parseMdnsServices(raw);
  assert.equal(services.length, 3);
  assert.equal(services[0].port, 37000);
  assert.match(services[1].type, /pairing/);
  assert.equal(services[2].address, '[::1]:39000');
  assert.throws(() => endpoint('host; touch bad', 100));
  assert.throws(() => endpoint('localhost', 0));
});
test('ADB wireless service names stay wireless and match only their resolved connection address', async () => {
  const adb = new DeviceManager({});
  const alias = 'adb-fixture-random._adb-tls-connect._tcp';
  adb.adb = async () => `List of devices attached\n${alias} device\nusb-fixture device\n`;
  adb.identity = async () => 'fixture-identity';
  const devices = await adb.list();
  assert.equal(devices[0].transport, 'Wi-Fi');
  assert.equal(devices[1].transport, 'USB');
  const services = parseMdnsServices('adb-fixture-random _adb-tls-connect._tcp 192.0.2.10:37002');
  assert.equal(findWirelessPhone(devices, '192.0.2.10:37002', services)?.serial, alias);
  assert.equal(findWirelessPhone(devices, '192.0.2.10:37001', services), undefined);
  adb.adb = async (args) => assert.deepEqual(args, ['disconnect', alias]);
  await adb.disconnect(alias);
});
function pairingFixture(options = {}) {
  let manager;
  const calls = [];
  const device = {
    discoverWireless: async () => [],
    pair: async (input) => calls.push(['pair', input]),
    connect: async (input) => {
      calls.push(['connect', input]);
      return [{ serial: endpoint(input.host, input.port), state: 'device' }];
    },
  };
  manager = new WirelessPairing({
    device,
    intervalMs: 60000,
    ttlMs: 60000,
    encode: async () => 'test-image',
    connected: async () => calls.push(['refresh']),
    ...options,
  });
  return { manager, device, calls };
}
test('QR flow pairs only its own service and connects only the paired host', async () => {
  const { manager, device, calls } = pairingFixture();
  try {
    await manager.start();
    device.discoverWireless = async () => [
      {
        name: 'unrelated',
        type: '_adb-tls-pairing._tcp',
        host: '192.168.1.8',
        port: 1,
        address: '192.168.1.8:1',
      },
    ];
    await manager.tick();
    assert.equal(calls.length, 0);
    device.discoverWireless = async () => [
      {
        name: manager.session.name,
        type: '_adb-tls-pairing._tcp',
        host: '192.168.1.4',
        port: 2,
        address: '192.168.1.4:2',
      },
      {
        name: 'other',
        type: '_adb-tls-connect._tcp',
        host: '192.168.1.8',
        port: 3,
        address: '192.168.1.8:3',
      },
    ];
    await manager.tick();
    assert.equal(manager.publicState().status, 'paired');
    assert.equal(calls.filter((c) => c[0] === 'connect').length, 0);
    device.discoverWireless = async () => [
      {
        name: 'phone-A',
        type: '_adb-tls-connect._tcp',
        host: '192.168.1.4',
        port: 4,
        address: '192.168.1.4:4',
      },
    ];
    await manager.tick();
    assert.equal(manager.publicState().status, 'connected');
    assert.equal(manager.publicState().serial, '192.168.1.4:4');
    assert.equal(calls.filter((c) => c[0] === 'connect').length, 1);
    assert.equal(manager.session.password, null);
    assert.equal(manager.publicState().qr, null);
  } finally {
    manager.cancel();
  }
});
test('QR timeout stops at pairing and a connection retry reuses the same pairing', async () => {
  const { manager, device, calls } = pairingFixture({ connectWaitMs: 30 });
  try {
    await manager.start();
    const { id, name } = manager.session;
    device.discoverWireless = async () => parseMdnsServices(`${name} _adb-tls-pairing._tcp 192.0.2.10:37001`);
    await manager.tick();
    assert.equal(manager.publicState().status, 'paired');
    assert.equal(manager.publicState().qr, null);
    assert.equal(manager.publicState().expiresAt, null);
    await delay(60);
    assert.equal(manager.publicState().status, 'failed');
    assert.equal(manager.publicState().paired, true);
    assert.equal(manager.publicState().host, '192.0.2.10');
    manager.cancel('canceled', 'old-qr-session');
    assert.equal(manager.publicState().status, 'failed');
    device.discoverWireless = async () => parseMdnsServices('phone _adb-tls-connect._tcp 192.0.2.10:37002');
    const connect = device.connect;
    device.connect = async (input) => {
      await connect(input);
      return [{ serial: 'phone._adb-tls-connect._tcp', state: 'device' }];
    };
    manager.retry(id);
    await delay(1);
    assert.equal(manager.publicState().status, 'connected');
    assert.equal(manager.publicState().serial, 'phone._adb-tls-connect._tcp');
    assert.equal(calls.filter(([kind]) => kind === 'pair').length, 1);
    assert.equal(calls.filter(([kind]) => kind === 'connect').length, 1);
  } finally {
    manager.cancel();
  }
});
test('QR connect does not report another authorized device as this connection', async () => {
  const { manager, device } = pairingFixture();
  try {
    await manager.start();
    device.discoverWireless = async () =>
      parseMdnsServices(
        `${manager.session.name} _adb-tls-pairing._tcp 192.0.2.10:37001\nphone _adb-tls-connect._tcp 192.0.2.10:37002`,
      );
    device.connect = async () => [{ serial: 'other-usb-phone', state: 'device' }];
    await manager.tick();
    assert.equal(manager.publicState().status, 'failed');
    assert.equal(manager.publicState().paired, true);
    assert.equal(manager.publicState().serial, null);
  } finally {
    manager.cancel();
  }
});
test('canceling during pairing aborts work and prevents a later connection', async () => {
  const { manager, device, calls } = pairingFixture();
  let finish;
  await manager.start();
  device.discoverWireless = async () => [
    {
      name: manager.session.name,
      type: '_adb-tls-pairing._tcp',
      host: '192.168.1.4',
      port: 2,
      address: '192.168.1.4:2',
    },
  ];
  device.pair = (input) => {
    calls.push(['pair', input]);
    return new Promise((resolve) => (finish = resolve));
  };
  const work = manager.tick();
  await new Promise((resolve) => setImmediate(resolve));
  manager.cancel();
  assert.equal(calls[0][1].signal.aborted, true);
  finish();
  await work;
  assert.equal(manager.publicState().status, 'canceled');
  assert.equal(manager.publicState().paired, true);
  assert.equal(calls.filter((c) => c[0] === 'connect').length, 0);
  assert.equal(manager.session.password, null);
});
test('expired QR material is cleared without executing ADB', async () => {
  const { manager, calls } = pairingFixture();
  await manager.start();
  manager.session.expiresAt = Date.now() - 1;
  await manager.tick();
  assert.equal(manager.publicState().status, 'expired');
  assert.equal(manager.publicState().qr, null);
  assert.equal(manager.session.password, null);
  assert.equal(calls.length, 0);
});
test('canceling while QR encoding is pending cannot re-expose pairing material', async () => {
  let finish;
  const device = { discoverWireless: async () => assert.fail('No discovery after cancellation') };
  const manager = new WirelessPairing({ device, encode: () => new Promise((resolve) => (finish = resolve)) });
  const creating = manager.start();
  manager.cancel();
  finish('should-not-be-visible');
  await creating;
  assert.equal(manager.publicState().qr, null);
  assert.equal(manager.session.password, null);
  assert.equal(manager.publicState().status, 'canceled');
});

async function cleanup(dir) {
  const full = path.resolve(dir),
    base = path.resolve(os.tmpdir());
  assert.ok(full.startsWith(base + path.sep) && path.basename(full).startsWith('kaka-ime-'));
  await fs.rm(full, { recursive: true });
}
async function keyboardFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-ime-'));
  let current = 'user.keyboard/.Main';
  const restored = [];
  const guard = new InputMethodGuard({
    dataDir: dir,
    shell: async (args) => {
      if (args[0] === 'settings') return current;
      if (args[0] === 'ime') {
        restored.push(args[2]);
        current = args[2];
        return 'ok';
      }
    },
  });
  return { guard, dir, restored, current: () => current, set: (value) => (current = value) };
}
test('temporary automation keyboard is restored after successful and failed input', async () => {
  const f = await keyboardFixture();
  try {
    assert.equal(
      await f.guard.type('A', async () => {
        f.set('com.android.adbkeyboard/.AdbIME');
        return 'typed';
      }),
      'typed',
    );
    assert.equal(f.current(), 'user.keyboard/.Main');
    await assert.rejects(
      f.guard.type('A', async () => {
        f.set('com.android.adbkeyboard/.AdbIME');
        throw new Error('input failed');
      }),
      /input failed/,
    );
    assert.equal(f.current(), 'user.keyboard/.Main');
    assert.equal(f.restored.length, 2);
    assert.deepEqual(JSON.parse(await fs.readFile(f.guard.file, 'utf8')), {});
  } finally {
    await cleanup(f.dir);
  }
});
test('keyboard restoration preserves an explicit user-selected keyboard', async () => {
  const f = await keyboardFixture();
  try {
    await f.guard.type('A', async () => f.set('another.user.keyboard/.Main'));
    assert.equal(f.current(), 'another.user.keyboard/.Main');
    assert.equal(f.restored.length, 0);
  } finally {
    await cleanup(f.dir);
  }
});
test('interrupted input restores a recorded automation keyboard on recovery', async () => {
  const f = await keyboardFixture();
  try {
    await fs.writeFile(f.guard.file, JSON.stringify({ A: 'user.keyboard/.Main' }));
    f.set('com.android.adbkeyboard/.AdbIME');
    await f.guard.recover();
    assert.equal(f.current(), 'user.keyboard/.Main');
    assert.equal(f.guard.pending.size, 0);
  } finally {
    await cleanup(f.dir);
  }
});
test('keyboard capture and restoration remain serialized around consecutive typing calls', async () => {
  const f = await keyboardFixture();
  let finish;
  const first = f.guard.type('A', async () => {
    f.set('com.android.adbkeyboard/.AdbIME');
    await new Promise((resolve) => (finish = resolve));
  });
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  let secondStarted = false;
  const second = f.guard.type('A', async () => {
    secondStarted = true;
    f.set('com.android.adbkeyboard/.AdbIME');
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondStarted, false);
  finish();
  await Promise.all([first, second]);
  assert.equal(f.current(), 'user.keyboard/.Main');
  assert.equal(f.restored.length, 2);
  await cleanup(f.dir);
});
test('diagnostic task text excludes every image body while explicit image export includes them', () => {
  const image = { data: 'private-image-body', mimeType: 'image/png', serial: 'A', capturedAt: 'now' };
  const task = {
    prompt: 'task',
    contextScreen: image,
    screenshots: [image],
    updates: [{ id: 'u', text: 'update', contextScreen: image }],
  };
  assert.equal(JSON.stringify(taskWithoutImages(task)).includes('private-image-body'), false);
  assert.equal(taskImages(task).length, 3);
  assert.equal(taskWithoutImages(task).updates[0].text, 'update');
});
test('pointer coordinates scale and clamp to the actual screenshot', () => {
  const rect = { left: 20, top: 40, width: 270, height: 585 };
  assert.deepEqual(screenPoint(155, 332.5, rect, 1080, 2340), { x: 540, y: 1170 });
  assert.deepEqual(screenPoint(-100, 5000, rect, 1080, 2340), { x: 0, y: 2339 });
  assert.throws(() => screenPoint(1, 2, { ...rect, width: 0 }, 1080, 2340));
});
test('long press and wheel generate the intended phone operations', () => {
  const point = { x: 100, y: 200 };
  assert.match(dragGesture(point, point, 700).name, /long_press/);
  assert.match(dragGesture(point, point, 100).name, /click/);
  assert.equal(dragGesture(point, { x: 100, y: 50 }, 100).arguments.direction, 'up');
  assert.equal(wheelGesture(0, 100, point, 4).arguments.direction, 'up');
  assert.equal(wheelGesture(-100, 0, point).arguments.direction, 'right');
  assert.equal(wheelGesture(0, 0, point), null);
});
