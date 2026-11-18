import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { publicTask, redactDiagnosticPaths } from '../../packages/host/src/storage.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { EventEmitter } from 'node:events';
function fixture() {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: path.resolve('.kaka/unit'),
    vault: { seal: async (text) => 'sealed', open: async (text) => 'opened' },
  });
  host.state = {
    settings: { phoneObservationMode: 'accessibility' },
    tasks: [],
    serial: 'phone-A',
    selectedDevices: ['phone-A', 'phone-B'],
  };
  const task = {
    id: 'task',
    sessionId: 'session',
    serial: 'phone-A',
    devices: { deviceIds: ['phone-A', 'phone-B'] },
    status: 'running',
    actionCount: 0,
    steps: [],
  };
  host.activeTask = task;
  host.state.tasks.push(task);
  host.taskAbort = new AbortController();
  host.changed = () => {};
  host.persist = async () => {};
  host.snapshot = () => ({ manual: host.manual, task });
  const calls = [];
  const releases = [];
  host.mobile = {
    chain: Promise.resolve(),
    async releaseAutomation() {
      await this.chain;
      releases.push(task.status);
    },
    call: async (name, args) => {
      calls.push({ name, args });
      return { content: [{ type: 'text', text: 'observed ' + args.device }] };
    },
  };
  host.device.sleepDisplay = async () => ({ locked: false, screenOff: true });
  return { host, task, calls, releases };
}
test('diagnostics redact local paths with spaces and preserve URLs and error codes', () => {
  assert.deepEqual(
    redactDiagnosticPaths({
      log: "spawn C:\\Users\\O'Connor Test\\private\\adb.exe ENOENT",
      components: [{ detail: 'open "/Users/example user/private" EACCES' }],
      endpoint: 'https://example.invalid/v1/models',
    }),
    {
      log: 'spawn [local path] ENOENT',
      components: [{ detail: 'open [local path] EACCES' }],
      endpoint: 'https://example.invalid/v1/models',
    },
  );
});
test('one session routes observations to two explicitly bound phones', async () => {
  const { host, task, calls } = fixture();
  await host.agentCall('mobile_list_elements_on_screen', { device: 'phone-A' });
  await host.agentCall('mobile_list_elements_on_screen', { device: 'phone-B' });
  assert.deepEqual(
    calls.map((c) => c.args.device),
    ['phone-A', 'phone-B'],
  );
  assert.deepEqual(
    task.steps.map((s) => s.device),
    ['phone-A', 'phone-B'],
  );
});
test('multi-phone task rejects implicit target and unbound phone before dispatch', async () => {
  const { host, calls } = fixture();
  await assert.rejects(host.agentCall('mobile_press_button', { button: 'HOME' }), /明确/);
  await assert.rejects(host.agentCall('mobile_press_button', { device: 'phone-C', button: 'HOME' }), /授权/);
  assert.equal(calls.length, 0);
});
test('changing preview focus cannot expand task phone bindings', async () => {
  const { host, task, calls } = fixture();
  host.state.serial = 'phone-C';
  await host.agentCall('mobile_press_button', { device: 'phone-B', button: 'HOME' });
  assert.equal(calls[0].args.device, 'phone-B');
  assert.deepEqual(task.devices.deviceIds, ['phone-A', 'phone-B']);
  await assert.rejects(host.agentCall('mobile_press_button', { device: 'phone-C', button: 'HOME' }), /授权/);
});
test('button choice is left to the model while an aborted task still stops dispatch', async () => {
  const { host, calls } = fixture();
  await host.agentCall('mobile_press_button', { device: 'phone-A', button: 'POWER' });
  const dispatched = calls.length;
  host.taskAbort.abort();
  await assert.rejects(host.agentCall('mobile_press_button', { device: 'phone-A', button: 'HOME' }), /停止/);
  assert.equal(calls.length, dispatched);
});
test('manual takeover holds automation and discards an action planned before continuation', async () => {
  const { host, calls } = fixture();
  await host.takeover();
  const pending = host.agentCall('mobile_press_button', { device: 'phone-A', button: 'HOME' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 0);
  await host.continueTask();
  await assert.rejects(pending, /旧操作尚未执行/);
  assert.equal(calls.length, 0);
  await host.agentCall('mobile_list_elements_on_screen', { device: 'phone-A' });
  assert.deepEqual(
    calls.map((call) => call.name),
    ['mobile_list_elements_on_screen'],
  );
});
test('continuation checks every phone, not only preview phone', async () => {
  const { host, task } = fixture();
  host.manual = true;
  const checked = [];
  host.device.sleepDisplay = async (serial) => {
    checked.push(serial);
    return { screenOff: true, locked: serial === 'phone-B' };
  };
  await assert.rejects(host.continueTask(), /保存.*自动继续/);
  assert.equal(host.manual, true);
  assert.deepEqual(checked, task.devices.deviceIds);
});
test('idle manual control can return to viewing with a locked phone and unknown screen state', async () => {
  const { host, calls } = fixture();
  host.activeTask = null;
  host.manual = true;
  host.device.sleepDisplay = async () => ({ screenOff: null, locked: true });
  await host.continueTask();
  assert.equal(host.manual, false);
  assert.equal(calls.length, 0);
});

test('an unlocked phone can resume a task after takeover with its screen still lit', async () => {
  const { host } = fixture();
  host.manual = true;
  host.device.sleepDisplay = async () => ({ screenOff: false, locked: false });
  await host.continueTask();
  assert.equal(host.manual, false);
  assert.equal(host.activeTask.status, 'running');
});

test('cancel while awaiting user input releases pending tool call', async () => {
  const { host, task } = fixture();
  host.runtime = { cancel: async () => {} };
  const pending = { id: 'follow-up', sessionId: task.sessionId, status: 'queued' };
  const other = { id: 'other', sessionId: 'other-session', status: 'queued' };
  host.state.tasks.unshift(pending, other);
  const request = host.agentCall('request_input', { question: '选择哪个目标？' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(task.status, 'waiting_input');
  const rejected = assert.rejects(request, /停止/);
  await host.stopTask(task.id);
  await rejected;
  assert.equal(pending.status, 'canceled');
  assert.equal(other.status, 'queued');
  assert.equal(host.queuePaused, false);
});
test('desktop answers go to the current request, survive in its transcript, and cannot enqueue', async () => {
  const { host, task } = fixture();
  host.state.conversationDrafts = { session: { text: '代号', skill: { mode: 'auto' } } };
  task.model = { vision: true };
  host.contexts.set('image', {
    serial: 'phone-A',
    capturedAt: new Date().toISOString(),
    mimeType: 'image/png',
    data: 'c2NyZWVu',
  });
  const request = host.agentCall('request_input', { question: '代号是什么？' });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(host.command('task.answer', { id: 'other', answer: '错的会话' }), /等待回答/);
  await assert.rejects(host.command('task.answer', { id: task.id, answer: '   ' }), /消息内容/);
  await host.command('task.answer', { id: task.id, answer: '  代号  ', contextId: 'image' });
  await assert.rejects(host.command('task.answer', { id: task.id, answer: '重复' }), /等待回答/);
  assert.deepEqual((await request).content, [
    { type: 'text', text: '代号' },
    { type: 'image', mimeType: 'image/png', data: 'c2NyZWVu' },
  ]);
  assert.equal(task.status, 'running');
  assert.equal(host.state.tasks.length, 1);
  assert.deepEqual(
    task.updates.map(({ status, text }) => ({ status, text })),
    [{ status: 'answered', text: '代号' }],
  );
  assert.deepEqual(host.state.conversationDrafts, {});
  assert.equal(host.contexts.has('image'), false);
});
test('manual takeover leaves a pending text answer for the conversation composer', async () => {
  const { host, task } = fixture();
  const request = host.agentCall('request_input', { question: '代号是什么？' });
  await new Promise((resolve) => setImmediate(resolve));
  await host.takeover();
  await host.continueTask();
  assert.equal(task.status, 'waiting_input');
  await host.command('task.answer', { id: task.id, answer: '测试' });
  assert.deepEqual((await request).content, [{ type: 'text', text: '测试' }]);
});
test('the manual app picker gets the normalized list through the phone gate', async () => {
  const { host, calls } = fixture();
  await assert.rejects(host.command('screen.apps', { serial: 'phone-A' }), /接管/);
  host.manual = true;
  await assert.rejects(host.command('screen.apps', { serial: 'phone-B' }), /方向已变化/);
  host.mobile.call = async (name, args) => {
    calls.push({ name, args });
    return { content: [{ type: 'text', text: 'Found these apps on device: 设置 (com.android.settings)' }] };
  };
  assert.deepEqual(await host.command('screen.apps', { serial: 'phone-A' }), [
    { name: '设置', packageName: 'com.android.settings' },
  ]);
  assert.deepEqual(calls, [{ name: 'mobile_list_apps', args: { device: 'phone-A' } }]);
});
test('queued cancellation does not cancel unrelated running DSH session', async () => {
  const { host, task } = fixture();
  let canceled = false;
  host.runtime = {
    cancel: async () => {
      canceled = true;
    },
  };
  host.state.tasks.push({ id: 'queued', status: 'queued' });
  await host.stopTask('queued');
  assert.equal(canceled, false);
  assert.equal(task.status, 'running');
  assert.equal(host.state.tasks[1].status, 'canceled');
});
test('renderer/export task does not contain route or protected model key', () => {
  const task = publicTask({
    id: '1',
    route: 'protected-route',
    model: { model: 'model', encryptedKey: 'protected-key' },
  });
  assert.equal(JSON.stringify(task).includes('protected'), false);
  assert.equal(task.model.model, 'model');
});
test('a phone screenshot cannot appear under a different preview phone', () => {
  const host = new AppHost({ root: process.cwd(), dataDir: path.resolve('.kaka/unit'), vault: {} });
  host.changed = () => {};
  host.state = {
    models: [],
    tasks: [],
    settings: { phoneObservationMode: 'accessibility' },
    serial: 'phone-A',
  };
  host.channels = { snapshot: () => [] };
  host.receiveScreenshot({ serial: 'phone-A', data: 'image-A' });
  assert.equal(host.snapshot().screen.data, 'image-A');
  host.state.serial = 'phone-B';
  assert.equal(host.snapshot().screen, null);
  host.receiveScreenshot({ serial: 'phone-A', data: 'new-image-A' });
  assert.equal(host.snapshot().screen, null);
  host.receiveScreenshot({ serial: 'phone-B', data: 'image-B' });
  assert.equal(host.snapshot().screen.data, 'image-B');
});
test('phone actions continue beyond the former action limit, including legacy task metadata', async () => {
  const { host, task, calls } = fixture();
  task.maxSteps = 1;
  task.actionCount = 201;
  await host.agentCall('mobile_press_button', { device: 'phone-A', button: 'HOME' });
  assert.deepEqual(
    calls.map((call) => call.name),
    ['mobile_press_button', 'mobile_list_elements_on_screen'],
  );
  assert.equal(task.actionCount, 202);
  assert.equal(task.status, 'running');
  assert.equal(host.taskAbort.signal.aborted, false);
});

test('elapsed execution time does not stop a task with a legacy duration setting', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { host, task } = fixture();
  task.status = 'queued';
  task.prompt = 'synthetic duration regression';
  task.model = { id: 'test', model: 'test', baseUrl: 'http://127.0.0.1:11434/v1' };
  task.maxMinutes = 1;
  host.activeTask = null;
  host.startServices = async () => {};
  host.device.startControl = async () => ({ locked: false, screenOff: true });
  let finish,
    started,
    canceled = 0;
  const running = new Promise((resolve) => {
    started = resolve;
  });
  host.runtime = {
    start: async () => {},
    run: () => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    cancel: async () => {
      canceled++;
    },
  };
  const pumping = host.pump();
  try {
    await running;
    t.mock.timers.tick(60 * 60 * 1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(task.status, 'running');
    assert.equal(host.taskAbort.signal.aborted, false);
    assert.equal(canceled, 0);
  } finally {
    finish({ finalResponse: 'done' });
    await pumping;
  }
  assert.equal(task.status, 'completed');
});

test('stop remains pending until an already dispatched phone action settles', async () => {
  const { host, task, releases } = fixture();
  task.status = 'queued';
  task.prompt = 'boundary test';
  task.model = { id: 'test', model: 'test', baseUrl: 'http://127.0.0.1:11434/v1' };
  host.activeTask = null;
  host.startServices = async () => {};
  host.device.startControl = async () => ({ locked: false, screenOff: true });
  let finishAction, rejectRun, dispatch;
  const dispatched = new Promise((resolve) => (dispatch = resolve));
  host.mobile.call = () => {
    const result = new Promise((resolve) => {
      finishAction = resolve;
    });
    host.mobile.chain = result;
    dispatch();
    return result;
  };
  let toolCall;
  host.runtime = {
    start: async () => {},
    run: () => {
      toolCall = host.agentCall('mobile_press_button', { device: 'phone-A', button: 'HOME' });
      return new Promise((_, reject) => (rejectRun = reject));
    },
    cancel: async () => rejectRun(new Error('runtime closed')),
  };
  const running = host.pump();
  await dispatched;
  await host.stopTask(task.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(task.status, 'stopping');
  assert.deepEqual(releases, []);
  finishAction({ content: [{ type: 'text', text: 'gesture finished' }] });
  await toolCall;
  await running;
  assert.deepEqual(releases, ['stopping']);
  assert.equal(task.status, 'canceled');
  assert.equal(host.activeTask, null);
});
test('simultaneous requests for a phone share one control connection startup', async () => {
  const manager = new DeviceManager({});
  let starts = 0,
    finish;
  manager._startControl = () => {
    starts++;
    return new Promise((resolve) => (finish = resolve));
  };
  manager.status = async () => ({ screenOff: true });
  const first = manager.startControl('phone-A'),
    second = manager.startControl('phone-A');
  assert.equal(starts, 1);
  finish({ screenOff: true });
  await Promise.all([first, second]);
});
test('a scrcpy launch failure falls back to ADB only for an authorized device', async () => {
  const manager = new DeviceManager({});
  manager._startControl = async () => {
    throw Error('Synthetic scrcpy launch failure');
  };
  let connection = 'device';
  manager.adb = async (args, { serial }) => {
    assert.deepEqual(args, ['get-state']);
    assert.equal(serial, 'phone-A');
    return connection;
  };
  manager.status = async () => ({ locked: false, screenOff: null, controlConnected: false });
  assert.deepEqual(await manager.startControl('phone-A'), {
    locked: false,
    screenOff: null,
    controlConnected: false,
  });
  connection = 'offline';
  await assert.rejects(manager.startControl('phone-A'), /未连接|尚未授权/);
});
test('best effort recovery never puts an unlocked phone to sleep mid-task', async () => {
  const manager = new DeviceManager({});
  const lit = { locked: false, screenOff: false };
  manager.status = async () => lit;
  manager.startControl = async () => lit;
  const systemCommands = [];
  manager.shell = async (args) => systemCommands.push(args);
  assert.equal(await manager.sleepDisplay('phone-A', { bestEffort: true }), lit);
  assert.deepEqual(systemCommands, []);
});
test('viewing another phone neither prepares its control nor records it in the active task', async () => {
  const { host, task } = fixture();
  task.devices.deviceIds = ['phone-A'];
  host.devices = ['phone-A', 'phone-B'].map((serial) => ({ serial, state: 'device' }));
  const requests = [];
  host.device.startControl = () => assert.fail('Viewing must never prepare phone control');
  host.device.openPreview = async (serial) => requests.push(['mirror', serial]);
  host.device.screenshot = async (serial) => {
    requests.push(['capture', serial]);
    return { serial };
  };
  await host.command('device.preview.open', { serial: 'phone-B' });
  assert.deepEqual(await host.command('screen.preview', { serial: 'phone-B' }), { serial: 'phone-B' });
  await host.command('screen.capture');
  await assert.rejects(host.command('screen.takeover', { serial: 'phone-B' }), /未绑定/);
  await assert.rejects(host.command('screen.preview', { serial: 'offline' }), /不在线/);
  assert.deepEqual(requests, [
    ['mirror', 'phone-B'],
    ['capture', 'phone-B'],
    ['capture', 'phone-A'],
  ]);
  assert.equal(host.state.serial, 'phone-A');
  assert.equal(task.status, 'running');
  assert.deepEqual(task.devices.deviceIds, ['phone-A']);
  assert.equal(task.screenshots, undefined);
  host.receiveScreenshot({ serial: 'phone-A' });
  assert.deepEqual(task.screenshots, [{ serial: 'phone-A' }]);
});
test('model gateway error remains a failed task even with partial assistant text', async () => {
  const { host, task } = fixture();
  task.status = 'queued';
  task.prompt = 'read only';
  task.model = { id: 'test', model: 'test', baseUrl: 'http://127.0.0.1:11434/v1' };
  host.activeTask = null;
  host.startServices = async () => {};
  host.device.startControl = async () => ({ locked: false, screenOff: true });
  host.runtime = {
    start: async () => {},
    run: async () => ({
      finalResponse: 'partial',
      events: [
        {
          type: 'turn/end',
          data: { reason: { kind: 'error', error: { message: '502 TLS handshake timeout' } } },
        },
      ],
    }),
  };
  await host.pump();
  assert.equal(task.status, 'failed');
  assert.match(task.error, /502.*TLS/);
});
test('closing control kills its replacement and leaves the read-only mirror running', async () => {
  const manager = new DeviceManager({});
  const child = () => {
    const c = new EventEmitter();
    c.exitCode = null;
    c.signalCode = null;
    c.killed = false;
    c.kill = () => {
      c.killed = true;
      c.exitCode = 0;
      queueMicrotask(() => {
        c.emit('exit', 0);
        c.emit('close', 0);
      });
    };
    return c;
  };
  const old = child(),
    replacement = child(),
    mirror = child();
  manager.controls.set('phone-A', old);
  manager.previews.set('phone-A', {
    child: mirror,
    closed: new Promise((resolve) => mirror.once('close', resolve)),
  });
  manager.sleepDisplay = async () => {
    manager.controls.set('phone-A', replacement);
  };
  manager.status = async () => ({ screenOff: true });
  await manager.stopControl();
  assert.equal(replacement.killed, true);
  assert.equal(manager.controls.size, 0);
  assert.equal(mirror.killed, false);
  await manager.stopPreviews();
  assert.equal(mirror.killed, true);
});
