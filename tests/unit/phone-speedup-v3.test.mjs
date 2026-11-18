import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { AppInfo, parseAppList, validateAppQuery } from '../../packages/host/src/app-info.mjs';
import { androidPageState, observePageState } from '../../packages/host/src/android-page-state.mjs';
import { validateBatch, phoneToolDefinitions } from '../../packages/host/src/phone-tools.mjs';
const text = (value) => ({ content: [{ type: 'text', text: value }] });
const apps = text(
  'Found these apps on device: Chrome (com.android.chrome), Example, Work (com.example.work)',
);
const ready = text('@e1 Button text="Ready" at=0,0 size=20x20 clickable');
const chooser = text(
  '@e1 ListView id="android:id/resolver_list" at=0,0 size=50x50\n@e2 Button text="Only once" id="android:id/button_once" at=0,50 size=40x20 clickable',
);
function fixture() {
  const host = new AppHost({ root: '.', dataDir: '.kaka/speed-v3-unit', vault: {} });
  host.state = {
    settings: { phoneObservationMode: 'accessibility' },
    tasks: [],
    serial: 'A',
    wechat: {},
    models: [{ id: 'm' }],
    selectedModel: 'm',
  };
  const task = {
    id: 't',
    status: 'running',
    serial: 'A',
    devices: { deviceIds: ['A'] },
    source: 'desktop',
    steps: [],
    actionCount: 0,
    maxSteps: 10,
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.state.tasks = [task];
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  host.snapshot = () => ({ service: host.service });
  const calls = [],
    screens = [];
  host.mobile = {
    releaseAutomation: async () => {},
    call: async (name, args) => {
      calls.push({ name, args });
      return name === 'mobile_list_elements_on_screen' ? screens.shift() || ready : text('done');
    },
    start: async () => {},
    close: async () => {},
  };
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  host.device.stopControl = async () => {};
  host.device.input.restoreAll = async () => {};
  return { host, task, calls, screens };
}
test('app queries validate before any device access and never accept shell fragments', () => {
  for (const args of [
    {},
    { packageName: 'com.foo;id' },
    { packageName: '--user' },
    { name: ' ' },
    { name: 'Chrome', shell: 'id' },
    { packageName: 'com.example/Activity' },
  ])
    assert.throws(() => validateAppQuery(args));
  assert.doesNotThrow(() => validateAppQuery({ name: 'Chrome', packageName: 'com.android.chrome' }));
  assert.deepEqual(parseAppList(apps), [
    { name: 'Chrome', packageName: 'com.android.chrome' },
    { name: 'Example, Work', packageName: 'com.example.work' },
  ]);
  assert.throws(() => parseAppList(text('Found these apps on device: Chrome (com.android.chrome), garbage')));
});
test('native app metadata uses current user and exports only version fields, not paths or dumps', async () => {
  const device = new DeviceManager({ root: '.', config: () => ({}) });
  const calls = [];
  device.shell = async (args) => {
    calls.push(args);
    return args[0] === 'cmd'
      ? 'package:com.android.chrome'
      : 'versionCode=156 minSdk=24\nversionName=156.0.1\nsecretField=fixture-private';
  };
  const result = await device.getAppInfo('A', 'com.android.chrome');
  assert.deepEqual(result, {
    packageName: 'com.android.chrome',
    installed: true,
    versionName: '156.0.1',
    versionCode: '156',
    source: 'Android PackageManager (current user)',
  });
  assert.deepEqual(calls[0], [
    'cmd',
    'package',
    'list',
    'packages',
    '--user',
    'current',
    'com.android.chrome',
  ]);
  assert.ok(!JSON.stringify(result).includes('private'));
  device.shell = async (args) => (args[0] === 'cmd' ? '' : 'Unable to find package');
  assert.equal((await device.getAppInfo('A', 'com.example.absent')).installed, false);
  device.shell = async () => {
    throw Error('offline');
  };
  await assert.rejects(device.getAppInfo('A', 'com.android.chrome'));
});
test('app name matching stays local, handles ambiguity, invalidates on reconnect and confirms native status', async () => {
  const connections = new Map([['A', {}]]);
  const device = {
    connection: (serial) => connections.get(serial),
    getAppInfo: async (_, packageName) => ({ packageName, installed: true, versionName: '1' }),
  };
  let inventories = 0;
  const app = new AppInfo({
    device,
    inventory: async () => {
      inventories++;
      return apps;
    },
  });
  assert.equal((await app.get('A', { name: 'chrome' })).packageName, 'com.android.chrome');
  assert.equal((await app.get('A', { packageName: 'com.android.chrome' })).name, 'Chrome');
  assert.equal(inventories, 1);
  connections.set('A', {});
  await app.get('A', { name: 'Chrome' });
  assert.equal(inventories, 2);
  const ambiguous = new AppInfo({
    device,
    inventory: async () =>
      text('Found these apps on device: Chrome (com.a.chrome), Chrome (com.b.chrome), Other (com.c.other)'),
  });
  const result = await ambiguous.get('A', { name: 'Chrome' });
  assert.equal(result.reason, 'ambiguous_name');
  assert.equal(result.candidates.length, 2);
  assert.ok(!JSON.stringify(result).includes('other'));
  assert.equal((await app.get('A', { name: 'Absent' })).reason, 'name_not_found');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(app.get('A', { name: 'Chrome' }, controller.signal));
});
test('app metadata host tool keeps phone binding and uses no gestures or full inventory output', async () => {
  const { host, task, calls } = fixture();
  host.mobile.call = async (name) => {
    calls.push({ name });
    return apps;
  };
  host.device.getAppInfo = async (_, packageName) => ({ packageName, installed: true, versionName: '156' });
  const result = await host.agentCall('mobile_get_app_info', { device: 'A', name: 'Chrome' });
  assert.equal(task.actionCount, 0);
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(result).includes('Example'));
  await assert.rejects(host.agentCall('mobile_get_app_info', { device: 'B', name: 'Chrome' }));
  await assert.rejects(host.agentCall('mobile_get_app_info', { device: 'A', packageName: 'com.x;id' }));
  assert.equal(calls.length, 1);
  assert.ok(phoneToolDefinitions([]).some((t) => t.name === 'mobile_get_app_info'));
});
test('system blockers use platform resource IDs, never arbitrary app text', () => {
  assert.equal(observePageState(chooser).structuredContent.pageState.reason, 'app_chooser');
  assert.equal(
    androidPageState([{ identifier: 'com.google.android.permissioncontroller:id/permission_message' }])
      .reason,
    'permission_dialog',
  );
  assert.equal(
    androidPageState([{ identifier: 'com.example.app:id/resolver_list', text: 'Open with' }]).kind,
    'ready',
  );
  assert.equal(
    androidPageState([
      { package: 'com.android.systemui', label: 'notification', identifier: 'android:id/decoration' },
    ]).kind,
    'transition',
  );
});
test('blocked target waits stop after one read and return the actual tree', async () => {
  const f = fixture();
  f.screens.push(chooser);
  const result = await f.host.agentCall('mobile_wait_for_element', {
    device: 'A',
    target: { text: 'Destination' },
    timeoutMs: 5000,
  });
  assert.equal(result.structuredContent.matched, false);
  assert.equal(result.structuredContent.reason, 'blocked');
  assert.equal(f.calls.length, 1);
  assert.match(result.content.at(-1).text, /resolver_list/);
  assert.equal(f.task.actionCount, 0);
});
test('a trusted settled fast snapshot discharges stability locally; fallback still requires two observations', async () => {
  const f = fixture();
  f.screens.push({
    ...text('@kabc_1 Button text="Ready" at=0,0 size=20x20 clickable'),
    structuredContent: {
      uiSnapshot: { backend: 'android-rpc', settled: true },
      pageState: { kind: 'ready' },
    },
  });
  assert.equal(
    (await f.host.agentCall('mobile_wait_for_element', { device: 'A', target: { text: 'Ready' } }))
      .structuredContent.matched,
    true,
  );
  assert.equal(f.calls.length, 1);
  await f.host.agentCall('mobile_wait_for_element', { device: 'A', target: { text: 'Ready' } });
  assert.equal(f.calls.length, 3);
});
test('batch final condition returns one final tree and declares completed actions on a blocked destination', async () => {
  const f = fixture();
  f.screens.push(chooser);
  const result = await f.host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [{ name: 'mobile_press_button', arguments: { button: 'BACK' } }],
    waitFor: { text: 'Destination' },
    timeoutMs: 5000,
  });
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent.batch, { completed: 1, total: 1, postcondition: false });
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['mobile_press_button', 'mobile_list_elements_on_screen'],
  );
  assert.match(result.content.at(-1).text, /resolver_list/);
  assert.equal(f.task.actionCount, 1);
  assert.throws(() =>
    validateBatch(
      {
        steps: [{ name: 'mobile_press_button', arguments: {} }],
        waitFor: { text: 'X' },
        listElementsAtEnd: false,
      },
      'A',
      5,
    ),
  );
});
test('a blocked intermediate batch target returns the completed prefix without replay or a second read', async () => {
  const f = fixture();
  f.screens.push(chooser);
  const result = await f.host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: [
      { name: 'mobile_press_button', arguments: { button: 'BACK' } },
      { name: 'mobile_click_on_screen_at_coordinates', arguments: {}, target: { text: 'Destination' } },
    ],
  });
  assert.equal(result.structuredContent.batch.completed, 1);
  assert.equal(f.task.actionCount, 1);
  assert.equal(f.calls.length, 2);
  assert.match(result.content.at(-1).text, /resolver_list/);
});
function runtimeFixture() {
  const f = fixture();
  f.host.activeTask = null;
  f.host.state.tasks = [];
  let starts = 0,
    closes = 0;
  f.host.modelProfiles.resolve = async () => ({ model: { id: 'm' }, key: 'fixture', headers: {} });
  f.host.runtime = {
    state: 'stopped',
    start: async () => {
      starts++;
      f.host.runtime.state = 'ready';
    },
    close: async () => {
      closes++;
      f.host.runtime.state = 'stopped';
    },
  };
  return { ...f, starts: () => starts, closes: () => closes };
}

test('batches have no fixed step cap or legacy task-wide action limit', async () => {
  const f = fixture();
  f.task.maxSteps = 1;
  f.task.actionCount = 100;
  const r = await f.host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: ['HOME', 'BACK'].map((button) => ({ name: 'mobile_press_button', arguments: { button } })),
  });
  assert.ok(!r.isError);
  assert.equal(f.task.actionCount, 102);
});

test('a channel revoked during a batch cannot dispatch its next action or observe the page', async () => {
  const f = fixture();
  let authorized = true;
  f.task.source = 'telegram';
  f.host.channels = {
    assertActive() {
      if (!authorized) throw Error('channel revoked');
    },
  };
  const call = f.host.mobile.call;
  f.host.mobile.call = async (...args) => {
    const result = await call(...args);
    authorized = false;
    return result;
  };
  const r = await f.host.agentCall('mobile_batch_commands', {
    device: 'A',
    steps: ['HOME', 'BACK'].map((button) => ({ name: 'mobile_press_button', arguments: { button } })),
  });
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.batch.completed, 1);
  assert.deepEqual(
    f.calls.map((c) => c.name),
    ['mobile_press_button'],
  );
});
test('idle prewarming starts no phone action, runs once, and respects service stop and manual control', async () => {
  const f = runtimeFixture();
  await f.host.startServices();
  f.host.runtime.state = 'stopped';
  f.host.scheduleRuntimePrewarm(0);
  await delay(20);
  await f.host.prewarming;
  assert.equal(f.starts(), 2);
  assert.equal(f.calls.length, 0);
  assert.equal(f.host.runtimeWarmup.ok, true);
  f.host.scheduleRuntimePrewarm(0);
  await delay(5);
  assert.equal(f.starts(), 2);
  f.host.runtime.state = 'stopped';
  f.host.scheduleRuntimePrewarm(20);
  await f.host.stopServices();
  await delay(30);
  assert.equal(f.starts(), 2);
  f.host.servicesWanted = true;
  f.host.manual = true;
  f.host.scheduleRuntimePrewarm(0);
  await delay(5);
  assert.equal(f.starts(), 2);
});
test('service stop waits for in-flight prewarm and closes it; a new start joins rather than duplicating it', async () => {
  const f = runtimeFixture();
  let release, entered;
  const began = new Promise((r) => (entered = r));
  f.host.servicesWanted = true;
  f.host.runtime.start = async () => {
    entered();
    await new Promise((r) => (release = r));
    f.host.runtime.state = 'ready';
  };
  f.host.scheduleRuntimePrewarm(0);
  await began;
  const joining = f.host.startServices();
  const stopping = f.host.stopServices();
  release();
  await Promise.all([joining, stopping]);
  assert.equal(f.host.runtime.state, 'stopped');
  assert.equal(f.closes(), 1);
  assert.equal(f.host.servicesWanted, false);
  f.host.scheduleRuntimePrewarm(0);
  await delay(5);
  assert.equal(f.closes(), 1);
});
test('prewarm is suppressed while cancellation or a phone transaction remains owned by a task', async () => {
  const f = runtimeFixture();
  f.host.servicesWanted = true;
  f.host.cancelingTask = Promise.resolve();
  f.host.scheduleRuntimePrewarm(0);
  await delay(5);
  assert.equal(f.starts(), 0);
  f.host.cancelingTask = null;
  f.host.activeTask = f.task;
  f.host.scheduleRuntimePrewarm(0);
  await delay(5);
  assert.equal(f.starts(), 0);
});

test(
  'pump waits for cancellation and phone cleanup before scheduling idle warmup',
  { timeout: 3000 },
  async () => {
    const f = runtimeFixture();
    const h = f.host,
      t = f.task;
    Object.assign(t, {
      status: 'queued',
      routingMode: 'manual',
      maxMinutes: 1,
      availableDevices: [],
      prompt: 'fixture',
      model: {
        id: 'm',
        model: 'fixture',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:11434/v1',
        vision: false,
        tools: true,
      },
    });
    h.state.tasks = [t];
    h.device.startControl = async () => ({ screenOff: true, locked: false });
    h.unlocks.prepare = async (_, s) => s;
    let entered, releaseCancel, releasePhone;
    const running = new Promise((r) => (entered = r));
    h.runtime.run = async () => {
      entered();
      return new Promise((_, reject) =>
        h.taskAbort.signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true }),
      );
    };
    h.runtime.cancel = async () => {
      await new Promise((r) => (releaseCancel = r));
      h.runtime.state = 'stopped';
    };
    const pumping = h.pump();
    await running;
    h.phoneChain = new Promise((r) => (releasePhone = r));
    const stopping = h.stopTask(t.id);
    await delay(5);
    const starts = f.starts();
    releaseCancel();
    await stopping;
    await delay(5);
    assert.equal(f.starts(), starts);
    assert.equal(h.activeTask, t);
    releasePhone();
    await pumping;
    await delay(180);
    await h.prewarming;
    assert.equal(t.status, 'canceled');
    assert.equal(h.activeTask, null);
    assert.equal(f.starts(), starts + 1);
    assert.equal(h.runtime.state, 'ready');
    await h.stopServices();
  },
);
