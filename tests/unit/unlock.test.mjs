import test from 'node:test';
import assert from 'node:assert/strict';
import { PhoneUnlocks, validateUnlockPassword } from '../../packages/host/src/unlock.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

function fixture() {
  let entries = {};
  const secrets = new Map(),
    calls = [];
  const device = {
    identity: async (serial) => 'physical-' + serial,
    status: async () => ({ locked: true, screenOff: true }),
    unlock: async (serial, password, options) => {
      options?.onInput?.();
      calls.push([serial, password]);
      return { locked: false, screenOff: true };
    },
  };
  const vault = {
    seal: async (text) => {
      const id = 'cipher-' + secrets.size;
      secrets.set(id, text);
      return id;
    },
    open: async (id) => secrets.get(id),
  };
  const unlocks = new PhoneUnlocks({
    device,
    devices: () => [
      { serial: 'A', identity: 'physical-A' },
      { serial: 'B', identity: 'physical-B' },
    ],
    vault,
    read: () => entries,
    write: async (next) => {
      entries = next;
    },
  });
  return { unlocks, device, calls, vault, read: () => entries };
}
test('unlock passwords are encrypted, never returned, scoped to one phone and removable', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  assert.ok(!JSON.stringify(f.read()).includes('739254'));
  assert.deepEqual(f.unlocks.snapshot(), {
    A: { mode: 'automatic', kind: 'pin', hasPassword: true, blocked: false },
  });
  await f.unlocks.prepare('B', { locked: true, screenOff: true });
  assert.equal(f.calls.length, 0);
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.deepEqual(f.calls, [['A', '739254']]);
  await f.unlocks.save({ serial: 'A', mode: 'manual' });
  assert.deepEqual(f.read(), {});
});
test('wrong passwords disable future automatic attempts until a replacement is saved', async () => {
  const f = fixture();
  let attempts = 0;
  f.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    attempts++;
    throw Error('private adb error');
  };
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.equal(attempts, 1);
  assert.equal(f.unlocks.snapshot().A.blocked, true);
  await assert.rejects(f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin' }));
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '846291' });
  assert.equal(f.unlocks.snapshot().A.blocked, false);
});
test('a changed Wi-Fi port follows the same physical phone, while a reused address never gets its password', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  f.device.identity = async (serial) => (serial === 'wifi-new-port' ? 'physical-A' : 'physical-B');
  await f.unlocks.prepare('wifi-new-port', { locked: true, screenOff: true });
  assert.equal(f.calls[0][0], 'wifi-new-port');
  await f.unlocks.prepare('old-ip-reused', { locked: true, screenOff: true });
  assert.equal(f.calls.length, 1);
});

test('a connection failure before typing does not pause a saved password', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  const unlock = f.device.unlock;
  f.device.unlock = async () => {
    throw Error('connection changed before typing');
  };
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.equal(f.unlocks.snapshot().A.blocked, false);
  f.device.unlock = unlock;
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.equal(f.calls.length, 1);
});

test('updating a password cancels a stale credential before private input', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const unlock = f.device.unlock;
  f.device.unlock = async (_serial, _password, options) => {
    ready.resolve();
    await release.promise;
    assert.equal(options.canInput(), false);
    return { locked: true, screenOff: true };
  };
  const pending = f.unlocks.prepare('A', { locked: true, screenOff: true });
  await ready.promise;
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '846291' });
  release.resolve();
  await pending;
  f.device.unlock = unlock;
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.deepEqual(f.calls, [['A', '846291']]);
});

test('failure from an earlier password cannot pause its replacement', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  const submitted = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    submitted.resolve();
    await release.promise;
    throw Error('earlier password rejected');
  };
  const pending = f.unlocks.prepare('A', { locked: true, screenOff: true });
  await submitted.promise;
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '846291' });
  release.resolve();
  await pending;
  assert.equal(f.unlocks.snapshot().A.blocked, false);
});

test('concurrent password updates retain both phones', async () => {
  const f = fixture();
  await Promise.all(
    ['A', 'B'].map((serial) =>
      f.unlocks.save({ serial, mode: 'automatic', kind: 'pin', password: '739254' }),
    ),
  );
  assert.equal(f.unlocks.snapshot().A.hasPassword, true);
  assert.equal(f.unlocks.snapshot().B.hasPassword, true);
});

test('stopping a task during input does not invalidate its saved password', async () => {
  const f = fixture();
  const controller = new AbortController();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  f.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    controller.abort();
    controller.signal.throwIfAborted();
  };
  await assert.rejects(f.unlocks.prepare('A', { locked: true, screenOff: true }, controller.signal));
  assert.equal(f.unlocks.snapshot().A.blocked, false);
});
test('a persistence failure after an unsuccessful unlock still blocks further attempts in memory', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  let attempts = 0;
  f.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    attempts++;
    throw Error('not unlocked');
  };
  f.unlocks.write = async () => {
    throw Error('disk unavailable');
  };
  await assert.rejects(f.unlocks.prepare('A', { locked: true, screenOff: true }));
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.equal(attempts, 1);
  assert.equal(f.unlocks.snapshot().A.blocked, true);
  const revision = f.read()['physical-A'].revision;
  f.unlocks.write = async (next) => {
    Object.keys(f.read()).forEach((key) => delete f.read()[key]);
    Object.assign(f.read(), next);
  };
  await assert.rejects(f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin' }));
  assert.equal(f.read()['physical-A'].revision, revision);
  assert.equal(f.unlocks.snapshot().A.blocked, true);
  await f.unlocks.prepare('A', { locked: true, screenOff: true });
  assert.equal(attempts, 1);
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '846291' });
  assert.equal(f.unlocks.snapshot().A.blocked, false);
  assert.notEqual(f.read()['physical-A'].revision, revision);
});
test('unlocked, unknown, lit displays and aborted tasks never receive a password', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'password', password: 'A%stest $ecret' });
  for (const status of [
    { locked: false, screenOff: true },
    { locked: null, screenOff: true },
    { locked: true, screenOff: false },
  ])
    await f.unlocks.prepare('A', status);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.unlocks.prepare('A', { locked: true, screenOff: true }, controller.signal));
  assert.equal(f.calls.length, 0);
  assert.equal(f.unlocks.snapshot().A.blocked, false);
});
test('concurrent preparation makes only one private unlock attempt', async () => {
  const f = fixture();
  await f.unlocks.save({ serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' });
  let finish,
    count = 0;
  f.device.unlock = () => {
    count++;
    return new Promise((r) => (finish = r));
  };
  const first = f.unlocks.prepare('A', { locked: true, screenOff: true });
  const second = f.unlocks.prepare('A', { locked: true, screenOff: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(count, 1);
  finish({ locked: false, screenOff: true });
  await Promise.all([first, second]);
});
test('PIN and password validation rejects unsupported control characters without exposing input', () => {
  assert.throws(() => validateUnlockPassword('pin', '12'));
  assert.throws(
    () => validateUnlockPassword('password', 'test\nsecret'),
    (e) => !e.message.includes('secret'),
  );
  validateUnlockPassword('pin', '739254');
  validateUnlockPassword('password', "A%s $test's");
});
test('native unlock rechecks the lock, escapes shell text, clears stale input, verifies screen off', async () => {
  const device = new DeviceManager({
      root: '.',
      dataDir: '.kaka/unlock-unit',
      config: () => ({}),
      log: () => {},
    }),
    calls = [];
  let checks = 0;
  device.status = async () => ({ locked: ++checks < 3, screenOff: true });
  device.shell = async (args) => calls.push(args);
  device.privateShell = async (serial, script) => calls.push({ serial, script });
  await device.unlock('A', "A%s $test's");
  assert.equal(checks, 4);
  assert.deepEqual(calls[0], ['wm', 'dismiss-keyguard']);
  assert.equal(calls[1].serial, 'A');
  assert.match(calls[1].script, /KEYCODE_DEL/);
  assert.match(calls[1].script, /input text '%'\ninput text 's%s\$test/);
  assert.ok(!calls[1].script.includes('KEYCODE_ENTER'));
  assert.equal(calls.length, 2, 'Auto-confirm must never send Enter into the unlocked app');
});
test('native unlock does not type when the lock disappeared before credential dispatch', async () => {
  const device = new DeviceManager({ root: '.', config: () => ({}), log: () => {} });
  let checks = 0;
  device.status = async () => ({ locked: ++checks === 1, screenOff: true });
  device.shell = async () => {};
  device.privateShell = async () => assert.fail('Never type into an unlocked app');
  await device.unlock('A', '739254');
});
test('a password that needs confirmation receives Enter only while keyguard is still locked', async () => {
  const device = new DeviceManager({ root: '.', config: () => ({}), log: () => {} }),
    calls = [];
  let checks = 0;
  device.status = async () => ({ locked: ++checks < 4, screenOff: true });
  device.shell = async (args) => calls.push(args);
  device.privateShell = async () => {};
  await device.unlock('A', '739254');
  assert.deepEqual(calls, [
    ['wm', 'dismiss-keyguard'],
    ['input', 'keyevent', 'KEYCODE_ENTER'],
  ]);
  assert.equal(checks, 4);
});
test('native unlock rechecks physical identity immediately before secret dispatch', async () => {
  const device = new DeviceManager({ root: '.', config: () => ({}), log: () => {} });
  device.status = async () => ({ locked: true, screenOff: true });
  device.shell = async () => {};
  device.identity = async () => 'different-phone';
  device.privateShell = async () => assert.fail('Never send a password to a replacement phone');
  await assert.rejects(device.unlock('old-address', '739254', { identity: 'original-phone' }));
});

test('credential detection accepts focused system PIN and password fields only', async () => {
  const device = new DeviceManager({});
  const pin =
    '<node package="com.android.systemui" resource-id="com.android.systemui:id/pinEntry" enabled="true" focused="true" password="true"/>';
  const password = pin
    .replaceAll('com.android.systemui', 'com.android.keyguard')
    .replace('pinEntry', 'password_entry');
  let node;
  device.adb = async (args) => {
    assert.deepEqual(args, ['shell', '-tt', 'uiautomator', 'dump', '/dev/tty']);
    return `<?xml version="1.0"?><hierarchy><node><node/>${node}</node></hierarchy>\r\nUI hierarchy dumped`;
  };
  for (const [value, expected] of [
    [pin, 'pin'],
    [password, 'password'],
    [pin.replace('package="com.android.systemui"', 'package="com.android.settings"'), null],
    [pin.replace('focused="true"', 'focused="false"'), null],
    [pin.replace('enabled="true"', 'enabled="false"'), null],
    [pin.replace('password="true"', 'password="false"'), null],
    [pin.replace('pinEntry', 'pinEntryLogin'), null],
  ]) {
    node = value;
    assert.equal(await device.credentialField('A'), expected);
  }
});

test('preview input rechecks the field before typing and does not confirm a PIN after Android unlocks', async () => {
  const device = new DeviceManager({});
  let field = null,
    locked = true,
    sent = 0;
  device.status = async () => ({ locked, screenOff: true });
  device.credentialField = async () => field;
  device.shell = async () => assert.fail('Preview should not dismiss keyguard or confirm an unlocked PIN');
  device.privateShell = async () => {
    sent++;
    locked = false;
  };
  const options = { visibleOnly: true, kind: 'pin' };
  assert.equal((await device.unlock('A', '739254', options)).locked, true);
  assert.equal(sent, 0);
  field = 'pin';
  assert.equal((await device.unlock('A', '739254', options)).locked, false);
  assert.equal(sent, 1);
});
test('host edits credentials during a task, rejects offline phones and rolls back failed persistence', async () => {
  const f = fixture(),
    host = new AppHost({ root: '.', dataDir: '.kaka/unlock-unit', vault: f.vault });
  host.state = { settings: {}, deviceUnlocks: {} };
  host.devices = [];
  host.changed = () => {};
  host.persist = async () => {};
  host.device.identity = async () => 'physical-A';
  host.device.credentialUser = async () => 0;
  const input = { serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' };
  await assert.rejects(host.command('device.unlock.save', input));
  host.devices = [{ serial: 'A', identity: 'physical-A', state: 'device' }];
  host.activeTask = { id: 'running' };
  const result = await host.command('device.unlock.save', input);
  assert.equal(result.A.hasPassword, true);
  assert.ok(!JSON.stringify(result).includes(input.password));
  host.activeTask = null;
  const previous = structuredClone(host.state.deviceUnlocks);
  host.persist = async () => {
    throw Error('disk unavailable');
  };
  await assert.rejects(host.command('device.unlock.save', input));
  assert.deepEqual(host.state.deviceUnlocks, previous);
});

function previewFixture({ locked = true, screenOff = true, vault, state } = {}) {
  const local = fixture(),
    calls = [];
  const host = new AppHost({ root: '.', dataDir: '.kaka/unlock-preview-unit', vault: vault || local.vault });
  host.device.credentialUser = async () => 0;
  host.state = state || {
    settings: { phoneObservationMode: 'image' },
    tasks: [],
    deviceUnlocks: {},
    serial: 'A',
  };
  host.devices = [{ serial: 'A', identity: 'physical-A', state: 'device' }];
  host.changed = () => {};
  host.persist = async () => {};
  host.snapshot = () => ({
    serial: host.state.serial,
    deviceStatus: host.deviceStatus,
    deviceUnlocks: host.unlocks.snapshot(),
  });
  const status = () => ({ locked, screenOff });
  host.device.input.restoreAll = async () => {};
  host.device.identity = async () => 'physical-A';
  host.device.startControl = async (serial) => {
    calls.push(['control', serial]);
    return status();
  };
  host.device.status = async () => status();
  host.mirror.turnScreenOff = async () => status();
  host.device.unlock = async (serial, password, options) => {
    options?.onInput?.();
    calls.push(['unlock', serial, password]);
    locked = false;
    return status();
  };
  host.device.shell = async (args, { serial }) => calls.push(['shell', serial, ...args]);
  return {
    host,
    calls,
    vault: vault || local.vault,
    save: () =>
      host.command('device.unlock.save', { serial: 'A', mode: 'automatic', kind: 'pin', password: '739254' }),
  };
}

test('an OCR and image task from WeChat unlocks the phone before its first tool call', async () => {
  const { host, calls, save } = previewFixture();
  await save();
  const task = {
    id: 'wechat-phone-task',
    source: 'wechat',
    status: 'running',
    serial: 'A',
    devices: { deviceIds: ['A'] },
    steps: [],
  };
  host.activeTask = task;
  host.state.tasks = [task];
  host.taskAbort = new AbortController();
  host.preparedPhones = new Set();
  host.taskPhoneIdentities.set(task, new Map([['A', 'physical-A']]));
  host.channels = { assertActive: () => {} };
  host.waitForTaskUser = () => assert.fail('A saved PIN should unlock without waiting for the user');
  host.device.credentialField = () => assert.fail('Task unlock should use the native keyguard path');
  host.appInfo.get = async (serial) => {
    assert.equal((await host.device.status(serial)).locked, false);
    calls.push(['app-info', serial]);
    return { installed: true };
  };

  const result = await host.agentCall('mobile_get_app_info', {
    device: 'A',
    packageName: 'com.taobao.taobao',
  });
  assert.deepEqual(calls, [
    ['control', 'A'],
    ['unlock', 'A', '739254'],
    ['app-info', 'A'],
  ]);
  assert.deepEqual(JSON.parse(result.content[0].text), { installed: true });
  assert.equal(task.status, 'running');
  assert.equal(host.state.settings.phoneObservationMode, 'image');
  assert.ok(!JSON.stringify(task).includes('739254'));
});

test('the desktop screen-off command leaves mirror streaming on the viewed phone', async () => {
  const { host, calls } = previewFixture({ screenOff: false });
  host.devices.push({ serial: 'B', identity: 'physical-B', state: 'device' });
  host.device.sleepDisplay = () => assert.fail('Do not put Android into system sleep');
  host.mirror.stop = () => assert.fail('Do not stop preview');
  host.mirror.turnScreenOff = async (serial) => {
    calls.push(['display-off', serial]);
    return { screenOff: true };
  };
  await host.command('device.sleep', { serial: 'B' });
  assert.deepEqual(calls, [['display-off', 'B']]);
  assert.equal(host.state.serial, 'A');
});

test('preview unlocks a visible system field with saved credentials after confirming physical screen-off', async () => {
  const { host, calls, save } = previewFixture({ screenOff: false });
  let field = null,
    off = false;
  host.device.credentialField = async () => field;
  host.device.status = async () => ({ locked: true, screenOff: off });
  host.mirror.turnScreenOff = async (serial) => {
    calls.push(['display-off', serial]);
    off = true;
    return host.device.status();
  };
  host.device.screenshot = async () => {
    assert.ok(!host.mirror.credentialEntry.has('A'));
    return { serial: 'A' };
  };
  await host.command('screen.preview', { serial: 'A', autoUnlock: true });
  await save();
  for (field of [null, 'password']) await host.inspectPreviewUnlock('A');
  assert.deepEqual(calls, []);
  field = 'pin';
  await host.command('screen.preview', { serial: 'A' });
  assert.deepEqual(calls, [], 'a standalone screenshot does not initiate input');
  host.device.unlock = async (serial, secret, { visibleOnly, kind, canInput, onInput }) => {
    assert.ok(off && visibleOnly && kind === 'pin' && canInput());
    onInput();
    assert.ok(host.mirror.credentialEntry.has(serial));
    calls.push(['unlock', serial, secret]);
    return { locked: false, screenOff: true };
  };
  await Promise.all([
    host.inspectPreviewUnlock('A'),
    host.command('screen.preview', { serial: 'A', autoUnlock: true }),
  ]);
  assert.deepEqual(calls, [
    ['display-off', 'A'],
    ['unlock', 'A', '739254'],
  ]);
  assert.deepEqual(host.deviceStatus, { locked: false, screenOff: true });
});

test('a failed preview unlock pauses further attempts without invoking system sleep', async () => {
  const { host, save } = previewFixture();
  await save();
  let attempts = 0;
  host.device.credentialField = async () => 'pin';
  host.device.sleepDisplay = () => assert.fail('Do not put Android into system sleep');
  host.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    attempts++;
    throw Error('Synthetic wrong credential');
  };
  await host.inspectPreviewUnlock('A');
  await host.inspectPreviewUnlock('A');
  assert.equal(attempts, 1);
  assert.equal(host.unlocks.snapshot().A.blocked, true);
  assert.ok(!host.mirror.credentialEntry.has('A'));
});

test('manual phone input keeps priority over a preview probe that has not sent a credential', async () => {
  const { host, calls, save } = previewFixture();
  await save();
  host.manual = true;
  const enteredProbe = Promise.withResolvers();
  const field = Promise.withResolvers();
  host.device.credentialField = () => {
    enteredProbe.resolve();
    return field.promise;
  };
  const finishManual = Promise.withResolvers();
  host.mobile.call = async (name) => {
    calls.push([name]);
    await finishManual.promise;
    return { content: [] };
  };
  host.device.sleepDisplay = async () => host.device.status();
  const inspection = host.inspectPreviewUnlock('A');
  await enteredProbe.promise;
  const manual = host.manualCall('mobile_click_on_screen_at_coordinates', { x: 10, y: 10 }, 'A');
  field.resolve('pin');
  try {
    await inspection;
    assert.deepEqual(calls, [['mobile_click_on_screen_at_coordinates']]);
  } finally {
    finishManual.resolve();
    await manual;
  }
});
test('explicit takeover unlocks the saved phone in place with its screen off, including after restart', async () => {
  const first = previewFixture();
  await first.save();
  const state = JSON.parse(JSON.stringify(first.host.state));
  assert.ok(!JSON.stringify(state).includes('739254'));
  const next = previewFixture({ vault: first.vault, state });
  const result = await next.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(next.calls, [
    ['control', 'A'],
    ['unlock', 'A', '739254'],
  ]);
  assert.deepEqual(result.deviceStatus, { locked: false, screenOff: true });
  assert.ok(!JSON.stringify(result).includes('739254'));
});

test('automatic unlock wakes through screen-off control before submitting the private credential', async () => {
  const f = previewFixture();
  await f.save();
  const order = [];
  f.host.mirror.turnScreenOff = async (serial) => {
    order.push('wake-with-screen-off:' + serial);
    return { locked: true, screenOff: true };
  };
  const unlock = f.host.device.unlock;
  f.host.device.unlock = async (...args) => {
    order.push('private-input');
    return unlock(...args);
  };
  await f.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(order, ['wake-with-screen-off:A', 'private-input']);
});
test('plain focus stays read-only and an already-unlocked phone stays in its current app', async () => {
  const f = previewFixture();
  await f.save();
  await f.host.command('device.focus', { serial: 'A', inspect: true });
  assert.deepEqual(f.calls, []);
  const unlocked = previewFixture({ locked: false });
  await unlocked.save();
  await unlocked.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(unlocked.calls, [['control', 'A']]);
});
test('Takeover without a saved password opens no desktop and never guesses a password', async () => {
  const f = previewFixture();
  const result = await f.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(f.calls, [['control', 'A']]);
  assert.equal(result.deviceStatus.locked, true);
});
test('failed takeover unlocks pause future attempts and never send Home', async () => {
  const f = previewFixture();
  await f.save();
  let attempts = 0;
  f.host.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    attempts++;
    throw Error('Synthetic wrong password');
  };
  for (let i = 0; i < 2; i++) await f.host.command('screen.takeover', { serial: 'A' });
  assert.equal(attempts, 1);
  assert.equal(f.host.unlocks.snapshot().A.blocked, true);
  assert.equal(
    f.calls.some((call) => call[0] === 'shell'),
    false,
  );
});
test('manual takeover pauses the task and automatically unlocks its phone in place', async () => {
  const f = previewFixture();
  await f.save();
  f.host.activeTask = { id: 'active', devices: { deviceIds: ['A'] } };
  await f.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(f.calls, [
    ['control', 'A'],
    ['unlock', 'A', '739254'],
  ]);
  assert.equal(f.host.activeTask.status, 'waiting_human');
  f.host.activeTask.devices.deviceIds = ['B'];
  await assert.rejects(f.host.command('screen.takeover', { serial: 'A' }));
  assert.equal(f.calls.length, 2);
});
test('a task starting during a manual unlock prevents the subsequent Home action', async () => {
  const f = previewFixture();
  await f.save();
  f.host.device.unlock = async () => {
    f.host.activeTask = { id: 'new-task', devices: { deviceIds: ['A'] } };
    return { locked: false, screenOff: true };
  };
  await f.host.command('screen.takeover', { serial: 'A' });
  assert.equal(
    f.calls.some((call) => call[0] === 'shell'),
    false,
  );
});
test('takeover opens without attempting saved credentials when screen-off is unconfirmed', async () => {
  const f = previewFixture({ screenOff: null });
  await f.save();
  const result = await f.host.command('screen.takeover', { serial: 'A' });
  assert.deepEqual(result.deviceStatus, { locked: true, screenOff: null });
  assert.deepEqual(f.calls, [
    ['control', 'A'],
    ['control', 'A'],
  ]);
});
test('changing manual focus during unlock does not navigate or publish status for another phone', async () => {
  const f = previewFixture();
  await f.save();
  const previous = { locked: true, screenOff: true, owner: 'B' };
  f.host.deviceStatus = previous;
  f.host.device.unlock = async () => {
    f.host.state.serial = 'B';
    return { locked: false, screenOff: true };
  };
  await f.host.command('screen.takeover', { serial: 'A' });
  assert.equal(
    f.calls.some((call) => call[0] === 'shell'),
    false,
  );
  assert.equal(f.host.deviceStatus, previous);
});
