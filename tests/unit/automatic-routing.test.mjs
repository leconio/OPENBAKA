import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { availablePhones } from '../../packages/host/src/routing.mjs';

const phone = (id) => ({ serial: id, state: 'device', model: id, transport: 'USB' });
function fixture(phones = []) {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: '.kaka/routing-unit',
    vault: { seal: async () => 'protected', open: async () => 'test' },
  });
  host.state = {
    settings: { aliases: {}, queueLimit: 5, phoneObservationMode: 'accessibility' },
    models: [{ id: 'test', model: 'test', baseUrl: 'http://127.0.0.1:11434/v1' }],
    selectedModel: 'test',
    serial: null,
    selectedDevices: [],
    sessions: [],
    tasks: [],
    wechat: {},
  };
  host.devices = phones;
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  host.channels = { snapshot: () => [] };
  host.wechat = { publicState: () => ({}) };
  const controls = [],
    dispatches = [];
  host.device.startControl = async (id) => {
    controls.push(id);
    return { locked: false, screenOff: true };
  };
  host.device.status = async () => ({ locked: false, screenOff: true });
  host.device.credentialUser = async () => 0;
  host.mobile = {
    chain: Promise.resolve(),
    releaseAutomation: async () => {},
    call: async (name, args) => {
      dispatches.push({ name, args });
      return { content: [{ type: 'text', text: 'observed' }] };
    },
  };
  host.startServices = async () => {};
  host.runtime = {
    start: async () => {},
    run: async () => ({ finalResponse: 'Done' }),
    cancel: async () => {},
    close: async () => {},
  };
  host.queuePaused = true;
  return { host, controls, dispatches };
}

test('a phone paused before route selection cannot be selected from an older candidate list', async () => {
  const { host, controls } = fixture([phone('A'), phone('B')]);
  await host.enqueue({ prompt: 'Use phone A' });
  const task = host.state.tasks[0];
  host.state.settings.excludedDevices = ['A'];
  await assert.rejects(host.choosePhones(task, ['A'], 'Earlier candidate'), /暂停|可用范围/);
  assert.deepEqual(task.devices.deviceIds, []);
  assert.equal(controls.length, 0);
});

test('a candidate replaced by different hardware cannot be bound from an older candidate list', async () => {
  const { host } = fixture([{ ...phone('A'), identity: 'physical-A' }, phone('B')]);
  await host.enqueue({ prompt: 'Use phone A' });
  const task = host.state.tasks[0];
  host.devices[0] = { ...host.devices[0], identity: 'physical-B' };
  await assert.rejects(host.choosePhones(task, ['A'], 'Earlier candidate'), /设备.*变更|标识.*变更/);
  assert.deepEqual(task.devices.deviceIds, []);
});

test('reusing a bound network address for different hardware stops before phone dispatch', async () => {
  const { host, controls, dispatches } = fixture([phone('A'), phone('B')]);
  host.devices[0].identity = 'a'.repeat(64);
  await host.enqueue({ prompt: 'Use phone A' });
  const task = host.state.tasks[0];
  await host.choosePhones(task, ['A'], 'Explicit target');
  task.status = 'running';
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.preparedPhones = new Set();
  host.devices[0].identity = 'b'.repeat(64);
  host.device.identity = async () => 'b'.repeat(64);
  await assert.rejects(
    host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' }),
    /设备.*变更|标识.*变更/,
  );
  assert.equal(controls.length, 0);
  assert.equal(dispatches.length, 0);
});

for (const identity of ['physical-B', null]) {
  test(`a live identity of ${identity} overrides a stale device inventory before control starts`, async () => {
    const { host, controls, dispatches } = fixture([{ ...phone('A'), identity: 'physical-A' }]);
    await host.enqueue({ prompt: 'Use phone A' });
    const task = host.state.tasks[0];
    await host.choosePhones(task, ['A'], 'Explicit target');
    task.status = 'running';
    host.activeTask = task;
    host.taskAbort = new AbortController();
    host.preparedPhones = new Set();
    host.device.identity = async () => identity;
    await assert.rejects(
      host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' }),
      /设备.*变更|标识.*变更/,
    );
    assert.equal(controls.length, 0);
    assert.equal(dispatches.length, 0);
  });
}

test('a device replaced during control preparation cannot receive the following phone action', async () => {
  const { host, dispatches } = fixture([{ ...phone('A'), identity: 'physical-A' }]);
  await host.enqueue({ prompt: 'Use phone A' });
  const task = host.state.tasks[0];
  await host.choosePhones(task, ['A'], 'Explicit target');
  task.status = 'running';
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.preparedPhones = new Set();
  let identity = 'physical-A';
  host.device.identity = async () => identity;
  host.device.startControl = async () => {
    identity = 'physical-B';
    return { locked: false, screenOff: true };
  };
  await assert.rejects(
    host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' }),
    /设备.*变更|标识.*变更/,
  );
  assert.equal(dispatches.length, 0);
});

test('reconnecting the same hardware preserves its bound phone target', async () => {
  const { host, dispatches } = fixture([phone('A'), phone('B')]);
  host.devices[0].identity = 'a'.repeat(64);
  await host.enqueue({ prompt: 'Use phone A' });
  const task = host.state.tasks[0];
  await host.choosePhones(task, ['A'], 'Explicit target');
  task.status = 'running';
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.preparedPhones = new Set();
  host.devices[0] = { ...host.devices[0], identity: 'a'.repeat(64) };
  host.device.identity = async () => 'a'.repeat(64);
  await host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' });
  assert.ok(dispatches.some((call) => call.name === 'mobile_press_button' && call.args.device === 'A'));
});

test('saving a device name updates queued and model-visible names without requiring a new ADB scan', async () => {
  const { host } = fixture([phone('A'), phone('B')]);
  host.device.list = async () => {
    throw Error('ADB discovery temporarily unavailable');
  };
  await host.enqueue({ prompt: 'Use my work phone' });
  const task = host.state.tasks[0];
  await host.command('device.alias', { serial: 'A', name: '办公手机' });
  assert.equal(task.availableDevices.find((device) => device.id === 'A').name, '办公手机');
  host.runtime.run = async () => {
    const result = await host.agentCall('mobile_list_available_devices', {});
    assert.equal(
      JSON.parse(result.content[0].text).devices.find((device) => device.id === 'A').name,
      '办公手机',
    );
    return { finalResponse: 'Device name received' };
  };
  host.queuePaused = false;
  await host.pump();
  assert.equal(task.status, 'completed');
});

test('a task can be submitted before choosing a phone or starting services', async () => {
  const { host, controls } = fixture([phone('A'), phone('B')]);
  const task = await host.enqueue({ prompt: 'Read the system version' });
  assert.equal(task.routingMode, 'auto');
  assert.equal(task.targetState, 'pending');
  assert.deepEqual(task.devices.deviceIds, []);
  assert.equal(task.serial, null);
  assert.equal(task.availableDevices.length, 2);
  assert.equal(controls.length, 0);
});

test('one available phone is matched automatically and retained in the session', async () => {
  const { host, controls } = fixture([phone('A')]);
  host.runtime.run = async () => {
    assert.deepEqual(controls, []);
    await host.agentCall('mobile_list_elements_on_screen', {});
    await host.agentCall('mobile_list_elements_on_screen', {});
    return { finalResponse: 'Done' };
  };
  await host.enqueue({ prompt: 'Read the system version' });
  host.queuePaused = false;
  await host.pump();
  const task = host.state.tasks[0];
  assert.equal(task.status, 'completed');
  assert.deepEqual(task.devices.deviceIds, ['A']);
  assert.deepEqual(controls, ['A']);
  assert.deepEqual(host.state.sessions[0].deviceIds, ['A']);
});

test('text-only replies complete without starting or unlocking the connected phone', async () => {
  const { host, controls, dispatches } = fixture([phone('A')]);
  host.device.startControl = async (serial) => {
    controls.push(serial);
    return { locked: true, screenOff: true };
  };
  await host.enqueue({ prompt: 'Just say OK' });
  host.queuePaused = false;
  await host.pump();
  assert.equal(host.state.tasks[0].status, 'completed');
  assert.deepEqual(controls, []);
  assert.deepEqual(dispatches, []);
});

test('text-only replies also complete when every phone is offline', async () => {
  const { host, controls, dispatches } = fixture();
  await host.enqueue({ prompt: 'Just say OK' });
  host.queuePaused = false;
  await host.pump();
  assert.equal(host.state.tasks[0].status, 'completed');
  assert.deepEqual(controls, []);
  assert.deepEqual(dispatches, []);
});

test(
  'a phone arriving while the model plans is matched on the first tool call without waiting for another USB change',
  { timeout: 5000 },
  async () => {
    const { host, controls } = fixture();
    host.runtime.run = async () => {
      host.device.list = async () => [phone('A')];
      await host.refreshDevices({ ifChanged: true });
      assert.deepEqual(host.activeTask.availableDevices, []);
      await host.agentCall('mobile_list_elements_on_screen', {});
      return { finalResponse: 'Done' };
    };
    await host.enqueue({ prompt: 'Read the phone after it connects' });
    host.queuePaused = false;
    await host.pump();
    assert.equal(host.state.tasks[0].status, 'completed');
    assert.deepEqual(controls, ['A']);
  },
);

function automaticUnlockFixture() {
  const f = fixture([{ ...phone('A'), identity: 'physical-A' }]);
  let locked = true;
  let unlocks = 0;
  const status = () => ({ locked, screenOff: true });
  f.host.unlocks.vault = { seal: async () => 'protected-pin', open: async () => '739254' };
  f.host.device.identity = async () => 'physical-A';
  f.host.device.list = async () => f.host.devices;
  f.host.device.status = async () => status();
  f.host.mirror.turnScreenOff = async () => status();
  f.host.device.sleepDisplay = async () => status();
  f.host.device.startControl = async (serial) => {
    f.controls.push(serial);
    return status();
  };
  f.host.device.unlock = async (_serial, _password, options) => {
    options.onInput();
    unlocks++;
    locked = false;
    return status();
  };
  return {
    ...f,
    setLocked: (value) => {
      locked = value;
    },
    unlockCount: () => unlocks,
    save: () =>
      f.host.command('device.unlock.save', {
        serial: 'A',
        mode: 'automatic',
        kind: 'pin',
        password: '739254',
      }),
  };
}

test('task preparation cannot decrypt or submit credentials for replacement hardware', async () => {
  const f = automaticUnlockFixture();
  await f.save();
  await f.host.enqueue({ prompt: 'Use phone A' });
  const task = f.host.state.tasks[0];
  await f.host.choosePhones(task, ['A'], 'Explicit target');
  f.host.activeTask = task;
  f.host.taskAbort = new AbortController();
  f.host.devices[0] = { ...f.host.devices[0], identity: 'physical-B' };
  f.host.device.identity = async () => 'physical-B';
  await f.save();
  let decryptions = 0;
  f.host.unlocks.vault.open = async () => {
    decryptions++;
    return '739254';
  };
  const status = await f.host.unlockPhone('A', { locked: true, screenOff: true }, f.host.taskAbort.signal);
  assert.equal(status.locked, true);
  assert.equal(decryptions, 0);
  assert.equal(f.unlockCount(), 0);
});

test('saved credentials unlock automatically at task start and again after a mid-task lock', async () => {
  const f = automaticUnlockFixture();
  await f.save();
  let waits = 0;
  f.host.changed = () => {
    if (f.host.activeTask?.status === 'waiting_human') waits++;
  };
  f.host.runtime.run = async () => {
    await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
    f.setLocked(true);
    await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
    return { finalResponse: 'Done' };
  };
  await f.host.enqueue({ prompt: 'Read the phone' });
  f.host.queuePaused = false;
  await f.host.pump();
  assert.equal(f.host.state.tasks[0].status, 'completed');
  assert.equal(f.unlockCount(), 2);
  assert.equal(waits, 0);
  assert.deepEqual(f.controls, ['A']);
});

test('a transient preparation failure reconnects without asking for the saved password again', async () => {
  const f = automaticUnlockFixture();
  await f.save();
  const unlock = f.host.device.unlock;
  let attempts = 0,
    reconnects = 0,
    waits = 0;
  f.host.device.stopControl = async () => {
    reconnects++;
  };
  f.host.device.unlock = async (...args) => {
    if (++attempts === 1) throw Error('temporary preparation failure before input');
    return unlock(...args);
  };
  f.host.changed = () => {
    if (f.host.activeTask?.waitingForUnlock) waits++;
  };
  f.host.runtime.run = async () => {
    await f.host.agentCall('mobile_get_device_info', { device: 'A' });
    return { finalResponse: 'Done' };
  };
  f.host.device.getDeviceInfo = async () => ({ androidVersion: '17' });
  await f.host.enqueue({ prompt: 'Read the phone' });
  f.host.queuePaused = false;
  await f.host.pump();
  assert.equal(f.host.state.tasks[0].status, 'completed');
  assert.equal(reconnects, 1);
  assert.equal(f.unlockCount(), 1);
  assert.equal(waits, 0);
});

test(
  'an unavailable unlock connection waits automatically and recovers without manual takeover',
  { timeout: 5000 },
  async () => {
    const f = automaticUnlockFixture();
    await f.save();
    const unlock = f.host.device.unlock;
    let attempts = 0;
    const waiting = Promise.withResolvers();
    f.host.device.stopControl = async () => {};
    f.host.device.unlock = async (...args) => {
      if (++attempts <= 2) throw Error('preparation is temporarily unavailable');
      return unlock(...args);
    };
    f.host.changed = () => {
      if (f.host.activeTask?.waitingForUnlock) waiting.resolve(f.host.activeTask);
    };
    f.host.runtime.run = async () => {
      await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
      return { finalResponse: 'Done' };
    };
    await f.host.enqueue({ prompt: 'Read the phone' });
    f.host.queuePaused = false;
    const running = f.host.pump();
    const task = await waiting.promise;
    assert.equal(task.status, 'waiting_device');
    assert.equal(!!f.host.manual, false);
    assert.doesNotMatch(task.question, /保存/);
    await f.host.refreshDevices({ ifChanged: true });
    await running;
    assert.equal(task.status, 'completed');
    assert.equal(f.unlockCount(), 1);
  },
);

test(
  'saving a missing password resumes the same waiting task without Continue',
  { timeout: 5000 },
  async () => {
    const f = automaticUnlockFixture();
    const waiting = Promise.withResolvers();
    f.host.changed = () => {
      if (f.host.activeTask?.waitingForUnlock) waiting.resolve(f.host.activeTask);
    };
    f.host.runtime.run = async () => {
      await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
      return { finalResponse: 'Done' };
    };
    await f.host.enqueue({ prompt: 'Read the phone' });
    f.host.queuePaused = false;
    const running = f.host.pump();
    const task = await waiting.promise;
    assert.equal(task.waitingForUnlock, 'A');
    await f.save();
    await running;
    assert.equal(task.status, 'completed');
    assert.equal(task.waitingForUnlock, undefined);
    assert.equal(f.host.state.tasks.length, 1);
    assert.equal(f.unlockCount(), 1);
  },
);

test(
  'manually unlocking a missing-password phone resumes automatically on refresh',
  { timeout: 5000 },
  async () => {
    const f = automaticUnlockFixture();
    const waiting = Promise.withResolvers();
    f.host.changed = () => {
      if (f.host.activeTask?.waitingForUnlock) waiting.resolve();
    };
    f.host.runtime.run = async () => {
      await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
      return { finalResponse: 'Done' };
    };
    await f.host.enqueue({ prompt: 'Read the phone' });
    f.host.queuePaused = false;
    const running = f.host.pump();
    await waiting.promise;
    f.setLocked(false);
    await f.host.refreshDevices({ ifChanged: true });
    await running;
    assert.equal(f.host.state.tasks[0].status, 'completed');
    assert.equal(f.unlockCount(), 0);
  },
);

test(
  'explicit manual takeover keeps priority over automatic unlock resumption',
  { timeout: 5000 },
  async () => {
    const f = automaticUnlockFixture();
    const waiting = Promise.withResolvers();
    f.host.changed = () => {
      if (f.host.activeTask?.waitingForUnlock) waiting.resolve();
    };
    f.host.runtime.run = async () => {
      await f.host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
      return { finalResponse: 'Done' };
    };
    await f.host.enqueue({ prompt: 'Read the phone' });
    f.host.queuePaused = false;
    const running = f.host.pump();
    await waiting.promise;
    await f.host.takeover('A');
    await f.save();
    assert.equal(f.host.activeTask.status, 'waiting_human');
    assert.equal(f.host.manual, true);
    assert.equal(f.unlockCount(), 0);
    await f.host.continueTask();
    await running;
    assert.equal(f.host.state.tasks[0].status, 'completed');
  },
);

test('a new desktop task returns idle manual control to the assistant', async () => {
  const { host, controls } = fixture([phone('A')]);
  host.manual = true;
  await host.enqueue({ prompt: 'Read the phone' });
  assert.equal(host.manual, false);
  host.queuePaused = false;
  await host.pump();
  assert.equal(host.state.tasks[0].status, 'completed');
  assert.deepEqual(controls, []);
});

test('the hidden legacy queue switch does not reject an authorized follow-up task', async () => {
  const { host } = fixture([phone('A')]);
  host.state.settings.acceptQueue = false;
  await host.enqueue({ prompt: 'First task' });
  await host.enqueue({ prompt: 'Second task' });
  assert.equal(host.state.tasks.length, 2);
});

test('a locked phone waits on its first real tool call and resumes only after unlock', async () => {
  const { host, controls, dispatches } = fixture([phone('A'), phone('B')]);
  let locked = true;
  host.device.startControl = async (serial) => {
    controls.push(serial);
    return { locked, screenOff: true };
  };
  host.device.sleepDisplay = async (serial) => ({ locked: serial === 'A' || locked, screenOff: true });
  host.runtime.run = async () => {
    await host.agentCall('select_phones', { deviceIds: ['A', 'B'], reason: 'Compare' });
    await host.agentCall('mobile_list_elements_on_screen', { device: 'B' });
    return { finalResponse: 'Done' };
  };
  const { promise: waiting, resolve: onWaiting } = Promise.withResolvers();
  host.changed = () => {
    if (host.activeTask?.status === 'waiting_human') onWaiting(host.activeTask);
  };
  await host.enqueue({ prompt: 'Observe B' });
  host.queuePaused = false;
  const running = host.pump();
  const task = await waiting;
  assert.match(task.question, /保存.*自动继续/);
  assert.equal(task.waitingForUnlock, 'B');
  assert.equal(host.state.serial, 'B');
  assert.deepEqual(controls, ['B']);
  assert.deepEqual(dispatches, []);
  await assert.rejects(host.continueTask(), /保存.*自动继续/);
  locked = false;
  await host.continueTask();
  await running;
  assert.equal(task.status, 'completed');
  assert.deepEqual(
    dispatches.map(({ args }) => args.device),
    ['B'],
  );
});

test('with several phones the agent chooses its targets before phone dispatch', async () => {
  const { host, controls, dispatches } = fixture([phone('A'), phone('B')]);
  host.runtime.run = async (task) => {
    assert.deepEqual(controls, []);
    const inventory = await host.agentCall('mobile_list_available_devices', {});
    assert.match(inventory.content[0].text, /A/);
    assert.equal(dispatches.length, 0);
    await assert.rejects(host.agentCall('mobile_list_elements_on_screen', { device: 'A' }), /匹配/);
    await host.agentCall('select_phones', { deviceIds: ['B'], reason: 'The requested account is on B' });
    await host.agentCall('mobile_list_elements_on_screen', { device: 'B' });
    return { finalResponse: 'Done' };
  };
  await host.enqueue({ prompt: 'Use the second phone' });
  host.queuePaused = false;
  await host.pump();
  assert.deepEqual(controls, ['B']);
  assert.deepEqual(
    dispatches.map((c) => c.args.device),
    ['B'],
  );
});

test('a session can expand to multiple phones without reassigning an active task', async () => {
  const { host, controls } = fixture([phone('A'), phone('B')]);
  host.runtime.run = async (task) => {
    await host.agentCall('select_phones', { deviceIds: ['A', 'B'], reason: 'Compare both' });
    await host.agentCall('select_phones', { deviceIds: ['B', 'A'], reason: 'Same set' });
    await assert.rejects(host.agentCall('select_phones', { deviceIds: ['A'] }), /绑定/);
    assert.deepEqual(controls, []);
    await host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
    await host.agentCall('mobile_list_elements_on_screen', { device: 'B' });
    return { finalResponse: 'Compared both' };
  };
  const first = await host.enqueue({ prompt: 'Compare both phones' });
  host.queuePaused = false;
  await host.pump();
  assert.deepEqual(controls, ['A', 'B']);
  assert.deepEqual(host.state.sessions[0].deviceIds, ['A', 'B']);
  host.queuePaused = true;
  const next = await host.enqueue({ prompt: 'Continue with another comparison', sessionId: first.sessionId });
  assert.equal(next.sessionId, first.sessionId);
  assert.deepEqual(next.devices.deviceIds, []);
});

test('unavailable and excluded phones cannot be matched', async () => {
  const { host, controls } = fixture([phone('A'), phone('B'), { ...phone('C'), state: 'unauthorized' }]);
  host.state.settings.excludedDevices = ['B'];
  assert.deepEqual(
    availablePhones(host.devices, host.state.settings).map((d) => d.id),
    ['A'],
  );
  const task = await host.enqueue({ prompt: 'Read version' });
  await assert.rejects(host.choosePhones(host.state.tasks[0], ['B']), /范围/);
  await assert.rejects(host.choosePhones(host.state.tasks[0], ['C']), /范围/);
  host.devices = [];
  await assert.rejects(host.choosePhones(host.state.tasks[0], ['A']), /离线/);
  assert.equal(controls.length, 0);
  assert.equal(task.targetState, 'pending');
});

test(
  'a waiting task automatically uses a plugged-in phone even without a screen-off reading',
  { timeout: 5000 },
  async () => {
    const { host, controls, dispatches } = fixture();
    const waiting = Promise.withResolvers();
    host.changed = () => {
      if (host.activeTask?.status === 'waiting_device') waiting.resolve();
    };
    let starts = 0;
    host.startServices = async () => {
      starts++;
    };
    host.device.list = async () => [phone('A')];
    host.device.startControl = async (serial) => {
      controls.push(serial);
      return { locked: false, screenOff: null };
    };
    host.runtime.run = async () => {
      await host.agentCall('mobile_list_elements_on_screen', {});
      return { finalResponse: 'Done' };
    };
    await host.enqueue({ prompt: 'Read version' });
    host.queuePaused = false;
    const running = host.pump();
    await waiting.promise;
    assert.equal(host.state.tasks[0].status, 'waiting_device');
    assert.equal(starts, 1);
    await host.refreshDevices({ ifChanged: true });
    await running;
    assert.equal(host.state.tasks[0].status, 'completed');
    assert.equal(starts, 1);
    assert.deepEqual(controls, ['A']);
    assert.deepEqual(dispatches, [{ name: 'mobile_list_elements_on_screen', args: { device: 'A' } }]);
  },
);

test(
  'waiting for a phone remains cancelable without blocking further queue admission',
  { timeout: 5000 },
  async () => {
    const { host } = fixture();
    const waiting = Promise.withResolvers();
    host.changed = () => {
      if (host.activeTask?.status === 'waiting_device') waiting.resolve();
    };
    host.runtime.run = async () => {
      await host.agentCall('mobile_list_elements_on_screen', {});
      return { finalResponse: 'Done' };
    };
    host.state.settings.queueLimit = 1;
    const task = await host.enqueue({ prompt: 'Read version' });
    host.queuePaused = false;
    const running = host.pump();
    await waiting.promise;
    const extra = await host.enqueue({ prompt: 'Another task' });
    assert.equal(extra.status, 'queued');
    host.queuePaused = true;
    await host.stopTask(task.id);
    await running;
    const stopped = host.state.tasks.find((row) => row.id === task.id);
    assert.equal(stopped.status, 'canceled');
    assert.equal(stopped.question, null);
    assert.equal(host.deviceArrival, null);
    assert.equal(host.activeTask, null);
  },
);

test('inspecting a phone does not start control or alter a task binding', async () => {
  const { host, controls } = fixture([phone('A'), phone('B')]);
  await host.command('device.focus', { serial: 'B', inspect: true });
  assert.equal(host.state.serial, 'B');
  assert.equal(controls.length, 0);
  assert.deepEqual(host.state.selectedDevices, []);
});
