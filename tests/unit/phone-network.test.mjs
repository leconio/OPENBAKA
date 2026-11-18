import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { PhoneNetwork, phoneNetworkRoute, phoneNetworkUDP } from '../../packages/host/src/phone-network.mjs';
import {
  needsPhoneNetwork,
  phoneShowsOffline,
  defaultPhoneNetwork,
} from '../../packages/host/src/phone-network-detection.mjs';

function fixture() {
  const calls = [],
    configurations = [],
    adbCalls = [],
    mappings = new Map();
  let transport = {};
  const connections = new Map();
  const host = {
    root: '.',
    state: { settings: { phoneNetworkRoute: 'direct' } },
    networkProxy: { type: 'http', host: '127.0.0.1', port: 1 },
    devices: [{ serial: 'usb-phone', state: 'device', transport: 'USB' }],
    changed() {},
    taskAbort: new AbortController(),
    persist: async () => {},
    device: {
      connection: (serial) => connections.get(serial) || transport,
      async identity(serial) {
        return host.devices.find((phone) => phone.serial === serial)?.identity;
      },
      async startControl() {},
      async getAppInfo() {
        return { installed: true, versionCode: '1' };
      },
      async adb(args, { serial } = {}) {
        calls.push(args);
        adbCalls.push({ serial, args });
        if (args[0] === 'reverse') {
          const [, command, remote, local] = args;
          if (command === '--list')
            return [...mappings.entries()].map(([socket, port]) => `transport ${socket} ${port}`).join('\n');
          if (command === '--no-rebind') mappings.set(remote, local);
          if (command === '--remove') mappings.delete(remote);
        }
        return '';
      },
      async shell(args) {
        calls.push(args);
        return '';
      },
    },
  };
  const network = new PhoneNetwork(host, {
    apkDigest: () => 'fixture-apk',
    spawnRelay() {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.exitCode = null;
      child.stdin.once('data', (data) => {
        configurations.push(JSON.parse(data));
        child.stdout.write(JSON.stringify({ event: 'ready', port: 31416 }) + '\n');
      });
      child.stdin.on('finish', () => {
        child.exitCode = 0;
        child.emit('exit', 0);
      });
      child.kill = () => {
        child.exitCode = 1;
        child.emit('exit', 1);
      };
      return child;
    },
  });
  network.runtime = () => ({ executable: 'relay', apk: 'companion.apk' });
  host.phoneNetwork = network;
  return {
    host,
    network,
    calls,
    adbCalls,
    configurations,
    connect(serial = 'usb-phone') {
      network
        .sessionFor(serial)
        .child.stdout.write(JSON.stringify({ event: 'connected', connection: 1 }) + '\n');
    },
    reconnect() {
      transport = {};
    },
    connectTransport(phone) {
      connections.set(phone.serial, {});
      host.devices.push(phone);
    },
  };
}

test('phone sharing defaults to direct even when the App has a proxy', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  assert.equal(f.configurations[0].proxy, null);
  assert.equal(f.network.snapshot().sessions[0].udp, 'available');
  const token = f.configurations[0].token;
  assert.equal(token.length, 64);
  assert.ok(!JSON.stringify(f.network.snapshot()).includes(token));
  assert.ok(f.calls.some((args) => args[0] === 'reverse' && args[1] === '--no-rebind'));
  f.host.networkProxy = { type: 'socks5', host: '127.0.0.1', port: 2 };
  await f.network.reconfigure();
  assert.equal(f.configurations.length, 1, 'changing only the App proxy must not disconnect a direct phone');
  await f.network.stop('usb-phone');
  assert.ok(f.calls.some((args) => args[0] === 'reverse' && args[1] === '--remove'));
  assert.ok(!f.calls.some((args) => args.includes('--remove-all') || args.includes('force-stop')));
});

test('using the App proxy is explicit, persists across reconnect, and never becomes direct silently', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  f.host.state.settings.phoneNetworkRoute = 'app-proxy';
  await f.network.start('usb-phone');
  assert.deepEqual(f.configurations[0].proxy, f.host.networkProxy);
  assert.equal(f.network.snapshot().sessions[0].udp, 'unsupported');
  f.reconnect();
  await f.network.reconcile(f.host.devices);
  await Promise.all(f.network.operations.values());
  assert.equal(f.calls.filter((args) => args[0] === 'reverse' && args[1] === '--no-rebind').length, 2);
  await f.network.stop('usb-phone');
  f.host.networkProxy = null;
  await assert.rejects(() => f.network.start('usb-phone'));
  assert.equal(f.configurations.length, 1);
});

test('unsupported devices and routes fail before installing or changing a device', async () => {
  const f = fixture();
  assert.equal(phoneNetworkRoute(), 'direct');
  assert.throws(() => phoneNetworkRoute('fallback'));
  f.host.devices[0].transport = 'unsupported';
  await assert.rejects(() => f.network.start('usb-phone'));
  await assert.rejects(() => f.network.start('other-phone'));
  assert.deepEqual(f.calls, []);
  assert.equal(phoneNetworkUDP('app-proxy', { type: 'socks5' }), 'unverified');
  assert.equal(phoneNetworkUDP('app-proxy', null), 'unavailable');
});

test('one sharing session follows a paired phone from USB to Wi-Fi, across a new Wi-Fi address, and back to USB', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  const usb = f.host.devices[0];
  usb.identity = 's25';
  const wireless = { ...usb, serial: 'paired-service._adb-tls-connect._tcp', transport: 'Wi-Fi' };
  let service = {
    type: '_adb-tls-connect._tcp',
    name: 'paired-service',
    address: '192.0.2.5:44444',
  };
  f.host.device.discoverWireless = async () => [service, { ...service, name: 'unrelated' }];
  f.connectTransport(wireless);
  f.host.activeTask = { devices: { deviceIds: [wireless.serial] } };
  await assert.rejects(() => f.network.start(usb.serial));
  assert.deepEqual(f.adbCalls, []);
  f.host.activeTask = null;
  await f.network.start(wireless.serial);
  const session = f.network.sessionFor(usb.serial);
  f.connect(wireless.serial);
  assert.equal(f.network.snapshot().sessions[0].transport, 'USB');
  assert.equal(f.network.sessionFor(wireless.serial), session);

  const reconcile = async (devices) => {
    f.host.devices = devices;
    await f.network.reconcile(devices);
    await Promise.all(f.network.operations.values());
  };
  await reconcile([wireless]);
  f.connect(wireless.serial);
  assert.equal(f.network.sessionFor(wireless.serial), session);
  assert.equal(f.network.snapshot().sessions[0].transport, 'Wi-Fi');
  assert.equal(f.adbCalls.filter(({ args }) => args[0] === 'install').length, 1);
  assert.ok(f.adbCalls.some(({ serial, args }) => serial === usb.serial && args[1] === '--remove'));

  const other = { ...wireless, identity: 'another-phone' };
  service = { ...service, address: '192.0.2.5:43210' };
  await reconcile([other]);
  assert.equal(f.network.sessionFor(other.serial), undefined);
  assert.equal(f.network.snapshot().sessions[0].phase, 'reconnecting');
  assert.deepEqual(
    f.adbCalls.filter(({ args }) => args[0] === 'connect').map(({ args }) => args[1]),
    ['paired-service._adb-tls-connect._tcp', service.address],
  );
  await f.network.stop(other.serial);
  assert.equal(session.wanted, true);
  const rejoined = { ...wireless, serial: 'new-wireless-address:43210' };
  f.connectTransport(rejoined);
  await reconcile([other, rejoined]);
  assert.equal(f.network.sessionFor(rejoined.serial), session);
  assert.equal(f.network.snapshot().sessions[0].transportSerial, rejoined.serial);

  f.connectTransport(usb);
  await reconcile([other, rejoined, usb]);
  assert.equal(f.network.snapshot().sessions[0].transport, 'USB');
  assert.equal(f.configurations.length, 1);
  await f.network.stop(rejoined.serial);
  assert.deepEqual(f.network.snapshot().sessions, []);
  await f.network.start(usb.serial);
  assert.equal(
    f.network.sessionFor(usb.serial).wirelessService,
    service.name,
    'turning sharing off and back on should retain the verified discovery service',
  );
});

test('offline suggestions require network intent or an actual offline page, and unknown network state is not offline', () => {
  assert.equal(needsPhoneNetwork({}, 'mobile_open_url', { url: 'https://example.com' }), true);
  assert.equal(needsPhoneNetwork({}, 'mobile_open_url', { url: 'file:///test.html' }), false);
  assert.equal(needsPhoneNetwork({ prompt: '查看手机系统版本' }, 'mobile_launch_app'), false);
  assert.equal(needsPhoneNetwork({ prompt: '搜索天气' }, 'mobile_launch_app'), true);
  assert.equal(defaultPhoneNetwork('Active default network: none'), 'offline');
  assert.equal(defaultPhoneNetwork('Active default network: 101'), 'present');
  assert.equal(defaultPhoneNetwork('temporary unavailable'), 'unknown');
  const tree = (text) => ({
    content: [{ type: 'text', text: '@1 TextView text=' + JSON.stringify(text) + ' at=0,0 size=100x50' }],
  });
  assert.equal(phoneShowsOffline(tree('No internet connection')), true);
  assert.equal(phoneShowsOffline(tree('请检查网络连接')), true);
  assert.equal(phoneShowsOffline(tree('I wrote about no internet connection yesterday')), false);
  assert.equal(
    phoneShowsOffline({ content: [{ type: 'text', text: 'Found these elements on screen: invalid' }] }),
    false,
  );
});

test('canceling before network preparation stops work without an App question', async () => {
  const f = fixture();
  f.host.device.shell = async () => 'Active default network: none';
  f.host.waitForTaskUser = async () => assert.fail('No extra App approval');
  f.host.taskAbort.abort();
  await assert.rejects(
    f.network.offerIfNeeded({}, 'mobile_open_url', { device: 'usb-phone', url: 'https://example.com' }),
  );
  assert.equal(f.configurations.length, 0);
});

test('needed network preparation uses the saved route without an extra App confirmation', async () => {
  const f = fixture();
  f.host.device.shell = async () => 'Active default network: none';
  f.host.persist = async () => {};
  let asked = false;
  f.host.waitForTaskUser = async () => {
    assert.equal(f.configurations.length, 0);
    asked = true;
    return true;
  };
  const start = f.network.start.bind(f.network);
  f.network.start = async (serial, options) => {
    assert.equal(asked, false);
    await start(serial, options);
    f.network.sessions.get(serial).phase = 'connected';
  };
  const task = (f.host.activeTask = { id: 'network-task', status: 'running' });
  try {
    assert.equal(
      await f.network.offerIfNeeded(task, 'mobile_open_url', {
        device: 'usb-phone',
        url: 'https://example.com',
      }),
      true,
    );
    assert.equal(f.configurations[0].proxy, null);
  } finally {
    await f.network.close();
  }
});

test('changing the exit while disconnected closes the previous relay and applies the saved exit on reconnect', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  const old = f.network.sessions.get('usb-phone');
  const phone = f.host.devices[0];
  f.host.devices = [];
  await f.network.reconcile([]);
  f.host.state.settings.phoneNetworkRoute = 'app-proxy';
  await f.network.reconfigure();
  assert.equal(old.child.exitCode, 0, 'old direct relay must stop immediately');
  const pending = f.network.sessions.get('usb-phone');
  assert.equal(pending.route, 'app-proxy');
  assert.equal(pending.child, undefined);
  assert.equal(pending.phase, 'reconnecting');
  f.reconnect();
  // refreshDevices calls reconcile with the new list before updating host.devices.
  await f.network.reconcile([phone]);
  await Promise.all(f.network.operations.values());
  assert.deepEqual(f.configurations.at(-1).proxy, f.host.networkProxy);
  assert.equal(f.network.sessions.get('usb-phone').route, 'app-proxy');
});

test('partial multi-phone reconfiguration reports errors and never retains the failed phone old exit', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  f.host.devices.push({ serial: 'second-phone', state: 'device', transport: 'USB' });
  await f.network.start('usb-phone');
  await f.network.start('second-phone');
  const old = f.network.sessions.get('second-phone');
  const shell = f.host.device.shell;
  f.host.device.shell = async (args, options) => {
    if (options.serial === 'second-phone' && args[1] === 'start') throw Error('Synthetic pairing refusal');
    return shell(args, options);
  };
  f.host.state.settings.phoneNetworkRoute = 'app-proxy';
  await assert.rejects(f.network.reconfigure(), AggregateError);
  assert.equal(old.child.exitCode, 0);
  assert.equal(f.network.sessions.get('usb-phone').wanted, true);
  const failed = f.network.sessions.get('second-phone');
  assert.equal(failed.wanted, false);
  assert.equal(failed.phase, 'error');
  assert.equal(failed.route, 'app-proxy');
  assert.notEqual(failed.proxy, null);
  assert.notEqual(failed.child.exitCode, null);
});

test('the old relay closes before waiting for a delayed Android stop during an exit change', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  const previous = f.network.sessions.get('usb-phone');
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const shell = f.host.device.shell;
  f.host.device.shell = async (args, options) => {
    if (args[1] === 'broadcast') {
      entered.resolve();
      await release.promise;
    }
    return shell(args, options);
  };
  f.host.state.settings.phoneNetworkRoute = 'app-proxy';
  const changing = f.network.reconfigure();
  await entered.promise;
  try {
    assert.equal(previous.wanted, false);
    assert.equal(previous.child.stdin.writableEnded, true);
  } finally {
    release.resolve();
  }
  await changing;
});

function commandFixture() {
  const f = fixture();
  Object.assign(f.host, {
    store: { blocked: false },
    networkStore: { save: async () => {} },
    applyNetworkProxy() {},
    remoteAccess: { blocksLocalInput: false },
    snapshot: () => ({ settings: f.host.state.settings, phoneNetwork: f.network.snapshot() }),
    phoneNetworkOperation: AppHost.prototype.phoneNetworkOperation,
  });
  return f;
}

test('switching to the phone network stops USB sharing and blocks automatic USB reconnection', async (t) => {
  const f = commandFixture();
  t.after(() => f.network.close());
  const otherPhone = { serial: 'second-phone', state: 'device', transport: 'USB' };
  f.host.devices.push(otherPhone);
  await f.network.start('usb-phone');
  await f.network.start(otherPhone.serial);
  const relays = [...f.network.sessions.values()].map(({ child }) => child);
  f.host.devices.pop();
  await f.network.reconcile(f.host.devices);
  f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
  f.host.phoneChain = new Promise(() => {});
  const proxy = f.host.networkProxy;
  await AppHost.prototype.command.call(f.host, 'settings.network.save', { phoneRoute: 'native' });
  assert.equal(f.host.state.settings.phoneNetworkRoute, 'native');
  assert.equal(f.host.networkProxy, proxy);
  assert.equal(f.network.sessions.size, 0);
  assert.ok(relays.every((child) => child.exitCode === 0));
  assert.equal(f.calls.filter((args) => args[0] === 'reverse' && args[1] === '--remove').length, 2);
  f.host.activeTask = null;
  await f.network.reconcile([...f.host.devices, otherPhone]);
  assert.equal(
    await f.network.offerIfNeeded({}, 'mobile_open_url', { device: 'usb-phone', url: 'https://example.com' }),
    false,
  );
  await assert.rejects(f.network.start('usb-phone'));
  assert.equal(f.configurations.length, 2);
});

test('settings changes honor Agent and remote control ownership before saving or launching a phone activity', async (t) => {
  for (const controller of ['agent', 'remote'])
    await t.test(controller, async (t) => {
      const f = commandFixture();
      t.after(() => f.network.close());
      await f.network.start('usb-phone');
      const launches = f.calls.filter((args) => args[1] === 'start').length;
      let saved = false;
      f.host.networkStore.save = async () => {
        saved = true;
      };
      if (controller === 'agent') f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
      else f.host.remoteAccess.blocksLocalInput = true;
      const proxy = { type: 'socks5', host: '127.0.0.1', port: 1080 };
      await assert.rejects(
        AppHost.prototype.command.call(f.host, 'settings.network.save', { proxy, phoneRoute: 'app-proxy' }),
      );
      assert.equal(saved, false);
      assert.equal(f.host.state.settings.phoneNetworkRoute, 'direct');
      assert.equal(f.calls.filter((args) => args[1] === 'start').length, launches);
      // Editing just the App proxy does not interfere with an unchanged direct exit.
      await AppHost.prototype.command.call(f.host, 'settings.network.save', { proxy, phoneRoute: 'direct' });
      assert.equal(saved, true);
      assert.equal(f.calls.filter((args) => args[1] === 'start').length, launches);
    });
});

test('manual network activation waits for the phone queue and rechecks ownership after waiting', async (t) => {
  const f = commandFixture();
  t.after(() => f.network.close());
  const gate = Promise.withResolvers();
  f.host.phoneChain = gate.promise;
  const starting = AppHost.prototype.command.call(f.host, 'phone.network.start', { serial: 'usb-phone' });
  assert.equal(f.calls.length, 0);
  f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
  gate.resolve();
  await assert.rejects(starting);
  assert.equal(f.calls.length, 0);
});

test('network setup during an explicit takeover does not wait on the paused Agent phone queue', async (t) => {
  const f = commandFixture();
  t.after(() => f.network.close());
  f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
  f.host.manual = true;
  f.host.phoneChain = new Promise(() => {});
  await AppHost.prototype.command.call(f.host, 'phone.network.start', { serial: 'usb-phone' });
  assert.equal(
    f.calls.some((args) => args[1] === 'start'),
    true,
  );
});

test('an unrelated proxy edit does not wait for a task that is paused on the phone queue', async (t) => {
  const f = commandFixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
  f.host.phoneChain = new Promise(() => {});
  await AppHost.prototype.command.call(f.host, 'settings.network.save', {
    phoneRoute: 'direct',
    proxy: { type: 'socks5', host: '127.0.0.1', port: 1080 },
  });
  assert.equal(f.configurations.length, 1);
});

test('an ownership or settings change during installation prevents the later phone activity', async (t) => {
  for (const change of ['ownership', 'configuration'])
    await t.test(change, async (t) => {
      const f = fixture();
      t.after(() => f.network.close());
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      const adb = f.host.device.adb;
      f.host.device.adb = async (args, options) => {
        const result = await adb(args, options);
        if (args[0] === 'install') {
          entered.resolve();
          await release.promise;
        }
        return result;
      };
      const starting = f.network.start('usb-phone');
      const rejection = assert.rejects(starting);
      await entered.promise;
      if (change === 'ownership') f.host.activeTask = { devices: { deviceIds: ['usb-phone'] } };
      else f.host.state.settings.phoneNetworkRoute = 'app-proxy';
      release.resolve();
      await rejection;
      assert.equal(
        f.calls.some((args) => args[1] === 'start'),
        false,
      );
      assert.equal(f.network.sessions.get('usb-phone').wanted, false);
      assert.equal(f.configurations.length, 0);
    });
});

test('cancellation stops startup after APK installation and reverse setup, before any new phone activity', async (t) => {
  for (const stage of ['install', 'reverse'])
    await t.test(stage, async (t) => {
      const f = fixture();
      t.after(() => f.network.close());
      const entered = Promise.withResolvers(),
        release = Promise.withResolvers();
      const adb = f.host.device.adb;
      f.host.device.adb = async (args, options) => {
        const result = await adb(args, options);
        if (args[0] === stage && (stage !== 'reverse' || args[1] === '--no-rebind')) {
          assert.equal(options.signal, f.host.taskAbort.signal);
          entered.resolve();
          await release.promise;
        }
        return result;
      };
      const task = (f.host.activeTask = { id: 'startup-task', status: 'running', source: 'desktop' });
      f.host.waitForTaskUser = async () => true;
      const shell = f.host.device.shell;
      f.host.device.shell = async (args, options) =>
        args[0] === 'dumpsys' ? 'Active default network: none' : shell(args, options);
      const starting = f.network.offerIfNeeded(task, 'mobile_open_url', {
        device: 'usb-phone',
        url: 'https://example.com',
      });
      const rejection = assert.rejects(starting, { name: 'AbortError' });
      await entered.promise;
      f.host.taskAbort.abort();
      release.resolve();
      await rejection;
      assert.equal(
        f.calls.some((args) => args[1] === 'start'),
        false,
      );
      assert.equal(f.network.sessions.has('usb-phone'), false);
    });
});

test('cancellation interrupts relay readiness and cleans up its process', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  const configured = Promise.withResolvers();
  const spawn = f.network.spawnRelay;
  let child;
  f.network.spawnRelay = (...args) => {
    child = spawn(...args);
    child.stdout.write = () => {
      configured.resolve();
      return true;
    };
    return child;
  };
  const starting = f.network.start('usb-phone', { signal: f.host.taskAbort.signal });
  const rejection = assert.rejects(starting, { name: 'AbortError' });
  await configured.promise;
  f.host.taskAbort.abort();
  await rejection;
  assert.notEqual(child.exitCode, null);
  assert.equal(f.network.sessions.size, 0);
  assert.equal(
    f.calls.some((args) => args[1] === 'start'),
    false,
  );
});

test('canceling the permission wait stops the task-owned session but not an already connected user session', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  const task = (f.host.activeTask = { id: 'permission-task', status: 'running', source: 'desktop' });
  const bound = Promise.withResolvers();
  f.host.waitForTaskUser = async () => true;
  const shell = f.host.device.shell;
  f.host.device.shell = async (args, options) =>
    args[0] === 'dumpsys' ? 'Active default network: none' : shell(args, options);
  const start = f.network.start.bind(f.network);
  f.network.start = async (...args) => {
    const result = await start(...args);
    bound.resolve();
    return result;
  };
  const starting = f.network.offerIfNeeded(task, 'mobile_open_url', {
    device: 'usb-phone',
    url: 'https://example.com',
  });
  const rejection = assert.rejects(starting, { name: 'AbortError' });
  await bound.promise;
  f.host.taskAbort.abort();
  await rejection;
  assert.equal(f.network.sessions.size, 0);
  f.host.activeTask = null;
  await start('usb-phone');
  f.connect();
  const userSession = f.network.sessions.get('usb-phone');
  assert.equal(
    await f.network.offerIfNeeded(task, 'mobile_open_url', {
      device: 'usb-phone',
      url: 'https://example.com',
    }),
    false,
  );
  assert.equal(f.network.sessions.get('usb-phone'), userSession);
});

test('background reconnect defers to the Agent and its next network action restores the tunnel in the phone queue', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  f.connect();
  f.reconnect();
  const task = (f.host.activeTask = {
    id: 'resuming-task',
    status: 'running',
    devices: { deviceIds: ['usb-phone'] },
  });
  const before = f.calls.filter((args) => args[1] === 'start').length;
  await f.network.reconcile(f.host.devices);
  assert.equal(f.network.operations.size, 0);
  const bind = f.network.bind.bind(f.network);
  f.network.bind = async (...args) => {
    await bind(...args);
    f.connect();
  };
  assert.equal(
    await f.network.offerIfNeeded(task, 'mobile_open_url', {
      device: 'usb-phone',
      url: 'https://example.com',
    }),
    true,
  );
  assert.equal(f.calls.filter((args) => args[1] === 'start').length, before + 1);
  assert.equal(f.network.sessions.get('usb-phone').phase, 'connected');
});

test('permission completion preserves a channel user takeover until the user hands control back', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  const task = (f.host.activeTask = {
    id: 'channel-task',
    source: 'telegram',
    status: 'running',
    route: 'synthetic-route',
  });
  f.host.remoteAccess = { blocksLocalInput: false };
  f.host.channels = { forTask: () => ({ sendText: async () => {} }) };
  f.host.waitForTaskUser = async () => true;
  const shell = f.host.device.shell;
  f.host.device.shell = async (args, options) =>
    args[0] === 'dumpsys' ? 'Active default network: none' : shell(args, options);
  const permissionPrompt = Promise.withResolvers();
  const start = f.network.start.bind(f.network);
  f.network.start = async (...args) => {
    const result = await start(...args);
    permissionPrompt.resolve();
    return result;
  };
  const sharing = f.network.offerIfNeeded(task, 'mobile_open_url', {
    device: 'usb-phone',
    url: 'https://example.com',
  });
  await permissionPrompt.promise;
  f.host.manual = true;
  f.host.remoteAccess.blocksLocalInput = true;
  f.connect();
  assert.equal(await sharing, true);
  assert.equal(f.host.manual, true);
  assert.equal(f.network.sessions.get('usb-phone').wanted, true);
});

test('cancellation after dispatch closes the relay while Android stop is still pending', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  const activity = Promise.withResolvers(),
    releaseActivity = Promise.withResolvers();
  const stopping = Promise.withResolvers(),
    releaseStop = Promise.withResolvers();
  const shell = f.host.device.shell;
  let dispatched = false;
  f.host.device.shell = async (args, options) => {
    if (args[1] === 'start') {
      dispatched = true;
      activity.resolve();
      await releaseActivity.promise;
    }
    if (args[1] === 'broadcast' && dispatched) {
      stopping.resolve();
      await releaseStop.promise;
    }
    return shell(args, options);
  };
  const starting = f.network.start('usb-phone', { signal: f.host.taskAbort.signal });
  const rejection = assert.rejects(starting, { name: 'AbortError' });
  try {
    await activity.promise;
    const session = f.network.sessions.get('usb-phone');
    f.host.taskAbort.abort();
    releaseActivity.resolve();
    await stopping.promise;
    assert.equal(session.child.stdin.writableEnded, true);
  } finally {
    releaseActivity.resolve();
    releaseStop.resolve();
  }
  await rejection;
  assert.equal(f.network.sessions.size, 0);
});

test('a relay crash stops its Android service and cleanup is serialized before replacement', async (t) => {
  const f = fixture();
  t.after(() => f.network.close());
  await f.network.start('usb-phone');
  f.connect();
  const old = f.network.sessions.get('usb-phone');
  const originalStop = f.network.stopAndroid.bind(f.network);
  let entered;
  const stopping = new Promise((resolve) => {
    entered = resolve;
  });
  let finish;
  const release = new Promise((resolve) => {
    finish = resolve;
  });
  f.network.stopAndroid = async (serial) => {
    entered();
    await release;
    return originalStop(serial);
  };
  old.child.kill();
  await stopping;
  const replacement = f.network.start('usb-phone');
  assert.equal(f.network.sessions.get('usb-phone'), old);
  finish();
  await replacement;
  assert.notEqual(f.network.sessions.get('usb-phone'), old);
  assert.ok(
    f.calls.some(
      (args) =>
        args.includes('io.github.leconio.openbaka.android.STOP_NETWORK') &&
        args.includes(
          'io.github.leconio.openbaka.android/com.kakabaka.android.feature.network.DesktopControlReceiver',
        ),
    ),
  );
  assert.equal(f.network.sessions.get('usb-phone').wanted, true);
});
