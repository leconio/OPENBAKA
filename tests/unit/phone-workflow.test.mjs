import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { validateBatch } from '../../packages/host/src/phone-tools.mjs';

const row = (text, ref = '@e1', id = 'fixture:id/target', y = 10) =>
  `${ref} Button text=${JSON.stringify(text)} id=${JSON.stringify(id)} at=10,${y} size=100x50 clickable`;
const result = (...rows) => ({
  content: [{ type: 'text', text: 'One element per line:\n' + rows.join('\n') }],
});
function fixture() {
  const host = new AppHost({ root: '.', dataDir: '.kaka/workflow-unit', vault: {} });
  host.state = { settings: { phoneObservationMode: 'accessibility' }, serial: 'A', wechat: {}, tasks: [] };
  const task = {
    id: 't',
    sessionId: 's',
    status: 'running',
    source: 'desktop',
    serial: 'A',
    devices: { deviceIds: ['A'] },
    steps: [],
    maxSteps: 20,
    actionCount: 0,
  };
  host.activeTask = task;
  host.state.tasks.push(task);
  host.taskAbort = new AbortController();
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  host.snapshot = () => ({ task, manual: host.manual });
  const calls = [],
    native = [],
    screens = [];
  host.mobile = {
    chain: Promise.resolve(),
    async releaseAutomation() {
      await this.chain;
    },
    call: async (name, args) => {
      calls.push({ name, args });
      return name === 'mobile_list_elements_on_screen' ? screens.shift() || result(row('Ready')) : result();
    },
  };
  host.device.sleepDisplay = async () => ({ locked: false, screenOff: true });
  host.device.status = async () => ({ locked: false, screenOff: true });
  host.device.openSettings = async (serial, args) => {
    native.push({ serial, section: args.section });
    return { opened: true };
  };
  host.device.getDeviceInfo = async () => ({ androidVersion: '17', apiLevel: 37 });
  return { host, task, calls, native, screens };
}

test('system information uses the native read path without a UI action or screenshot', async () => {
  const { host, task, calls } = fixture();
  const value = await host.agentCall('mobile_get_device_info', { device: 'A' });
  assert.equal(JSON.parse(value.content[0].text).androidVersion, '17');
  assert.equal(task.actionCount, 0);
  assert.equal(calls.length, 0);
  assert.equal(task.performance.tools.mobile_get_device_info.count, 1);
});

test('native Settings navigation retains bindings, action budget and result observation', async () => {
  const { host, task, native, calls } = fixture();
  await assert.rejects(host.agentCall('mobile_open_settings', { device: 'B', section: 'display' }));
  await assert.rejects(host.agentCall('mobile_open_settings', { device: 'A', section: 'custom-intent' }));
  await assert.rejects(
    host.agentCall('mobile_open_settings', { device: 'A', section: 'display', extra: 'shell' }),
  );
  assert.equal(native.length, 0);
  await host.agentCall('mobile_open_settings', { device: 'A', section: 'display' });
  assert.deepEqual(native, [{ serial: 'A', section: 'display' }]);
  assert.equal(task.actionCount, 1);
  assert.deepEqual(
    calls.map((call) => call.name),
    ['mobile_list_elements_on_screen'],
  );
});

test('a declared workflow waits for a unique target on the new page and then uses current bounds', async () => {
  const { host, task, calls, screens } = fixture();
  screens.push(result(), result(row('Ready')), result(row('Ready')));
  const value = await host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [
      { name: 'mobile_open_settings', arguments: { section: 'device_info' } },
      {
        name: 'mobile_click_on_screen_at_coordinates',
        arguments: {},
        target: { text: 'Ready' },
        timeoutMs: 400,
      },
    ],
  });
  assert.ok(!value.isError);
  const tap = calls.find((call) => call.name === 'mobile_click_on_screen_at_coordinates');
  assert.deepEqual(tap.args, { device: 'A', x: 60, y: 35 });
  assert.equal(task.actionCount, 2);
  assert.equal(task.performance.agentCalls, 1);
});

test('fast workflow refs are revalidated by MobileClient instead of becoming unchecked coordinates', async () => {
  const { host, calls, screens } = fixture();
  screens.push(result(row('Ready', '@kabc_1')), result(row('Ready', '@kdef_1')));
  await host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [
      {
        name: 'mobile_click_on_screen_at_coordinates',
        arguments: {},
        target: { identifier: 'fixture:id/target' },
      },
    ],
  });
  assert.deepEqual(calls.find((call) => call.name === 'mobile_click_on_screen_at_coordinates').args, {
    device: 'A',
    ref: '@kdef_1',
  });
});

test('an ambiguous workflow target stops before clicking and preserves the completed prefix', async () => {
  const { host, task, calls, native, screens } = fixture();
  screens.push(result(row('Ready'), row('Ready', '@e2', 'other-id', 90)));
  const value = await host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [
      { name: 'mobile_open_settings', arguments: { section: 'general' } },
      { name: 'mobile_click_on_screen_at_coordinates', arguments: {}, target: { text: 'Ready' } },
      { name: 'mobile_press_button', arguments: { button: 'HOME' } },
    ],
  });
  assert.equal(value.isError, true);
  assert.equal(native.length, 1);
  assert.equal(task.actionCount, 1);
  assert.equal(calls.filter((call) => call.name !== 'mobile_list_elements_on_screen').length, 0);
});

test('a wait timeout is an explicit unmatched result and never executes a phone action', async () => {
  const { host, task, calls } = fixture();
  const value = await host.agentCall('mobile_wait_for_element', {
    device: 'A',
    target: { text: 'Missing' },
    timeoutMs: 100,
  });
  assert.equal(value.structuredContent.matched, false);
  assert.equal(task.actionCount, 0);
  assert.ok(calls.every((call) => call.name === 'mobile_list_elements_on_screen'));
});

test('stopping during a target wait prevents the subsequent gesture', async () => {
  const { host, calls } = fixture();
  const pending = host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [{ name: 'mobile_click_on_screen_at_coordinates', arguments: {}, target: { text: 'Missing' } }],
  });
  setTimeout(() => host.taskAbort.abort(), 10);
  await assert.rejects(pending);
  assert.ok(calls.every((call) => call.name === 'mobile_list_elements_on_screen'));
});

test('manual takeover waits for an already-dispatched native navigation before returning control', async () => {
  const { host, task } = fixture();
  let finish;
  host.device.openSettings = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const action = host.agentCall('mobile_open_settings', { device: 'A', section: 'general', observe: false });
  await delay(2);
  let taken = false;
  const takeover = host.takeover().then(() => {
    taken = true;
  });
  await delay(2);
  assert.equal(taken, false);
  finish({ opened: true });
  await action;
  await takeover;
  assert.equal(taken, true);
  assert.equal(task.actionCount, 1);
});

test('all workflow selectors and native arguments are validated before the first action', () => {
  const start = { name: 'mobile_press_button', arguments: { button: 'HOME' } };
  for (const invalid of [
    { name: 'mobile_open_settings', arguments: { section: 'javascript' } },
    { name: 'mobile_click_on_screen_at_coordinates', arguments: { x: 1, y: 2 }, target: { text: 'Ready' } },
    { name: 'mobile_click_on_screen_at_coordinates', arguments: {}, target: { text: 'Ready', device: 'B' } },
    { name: 'mobile_type_keys', arguments: { text: 'x' }, target: { text: 'Ready' } },
    {
      name: 'mobile_click_on_screen_at_coordinates',
      arguments: {},
      target: { text: 'Ready' },
      timeoutMs: -1,
    },
  ])
    assert.throws(() => validateBatch({ device: 'A', steps: [start, invalid] }, 'A', 10));
});

test('native metadata is cached per connection and concurrent reads share one system query', async () => {
  const device = new DeviceManager({});
  let transportId = 1,
    reads = 0;
  device.identity = async () => 'physical-A';
  device.adb = async (args) => {
    if (args[0] === 'devices')
      return `List of devices attached\nA device model:Phone transport_id:${transportId}\n`;
    reads++;
    await delay(1);
    return 'Samsung\nS25\n17\n37\narm64-v8a\nzh-CN\n90000\n';
  };
  await device.list();
  const [one, two] = await Promise.all([device.getDeviceInfo('A'), device.getDeviceInfo('A')]);
  assert.equal(reads, 1);
  assert.deepEqual(one, two);
  assert.equal(one.androidVersion, '17');
  device.controls.set('A', { exitCode: null });
  await device.getDeviceInfo('A');
  assert.equal(reads, 1);
  transportId++;
  await device.list();
  await device.getDeviceInfo('A');
  assert.equal(reads, 2);
  const canceled = new AbortController();
  canceled.abort();
  await assert.rejects(device.getDeviceInfo('A', canceled.signal));
});

test('failed or interrupted metadata reads are not cached and contain no identifiers', async () => {
  const device = new DeviceManager({});
  let reads = 0;
  device.adb = async () => {
    reads++;
    return reads === 1 ? '' : 'Samsung\nS25\n17\n37\narm64\nzh\n\n';
  };
  await assert.rejects(device.getDeviceInfo('A'));
  const value = await device.getDeviceInfo('A');
  assert.equal(reads, 2);
  assert.ok(!JSON.stringify(value).includes('serial'));
});

test('Settings shortcuts accept only fixed navigation intents and verify actual launch success', async () => {
  const device = new DeviceManager({});
  const calls = [];
  device.shell = async (args) => {
    calls.push(args);
    return 'Status: ok\n';
  };
  await device.openSettings('A', { section: 'device_info' });
  assert.equal(calls[0][4], 'android.settings.DEVICE_INFO_SETTINGS');
  await assert.rejects(device.openSettings('A', { section: 'wifi; input tap 1 1' }));
  device.shell = async () => 'Error: Activity not found';
  await assert.rejects(device.openSettings('A', { section: 'display' }));
});
