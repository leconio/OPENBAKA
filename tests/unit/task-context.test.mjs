import test from 'node:test';
import assert from 'node:assert/strict';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { validatePhoneChoice } from '../../packages/host/src/routing.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';

const image = {
  data: 'test-image',
  mimeType: 'image/png',
  serial: 'A',
  capturedAt: new Date().toISOString(),
};
function fixture() {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/context-unit', vault: {} });
  host.state = {
    settings: { aliases: {}, queueLimit: 5 },
    models: [{ id: 'test', model: 'test', vision: true, baseUrl: 'http://127.0.0.1:11434/v1' }],
    selectedModel: 'test',
    serial: 'A',
    tasks: [],
    sessions: [],
    selectedDevices: [],
    wechat: {},
    draft: 'unsent',
  };
  host.devices = [
    { serial: 'A', state: 'device', model: 'A' },
    { serial: 'B', state: 'device', model: 'B' },
  ];
  host.queuePaused = true;
  host.changed = () => {};
  host.persist = async () => {};
  host.device.status = async () => ({ screenOff: true, locked: false });
  host.device.screenshot = async () => ({ ...image, capturedAt: new Date().toISOString() });
  return host;
}
test('a screen context is an expiring host-owned single-use token', async () => {
  const host = fixture(),
    context = await host.captureContext();
  const task = await host.enqueue({ prompt: 'Describe this screen', contextId: context.id });
  assert.equal(task.contextScreen.serial, 'A');
  assert.equal(host.contexts.has(context.id), false);
  await assert.rejects(host.enqueue({ prompt: 'Again', contextId: context.id }), /过期/);
  host.contexts.set('old', { ...image, capturedAt: new Date(Date.now() - 400000).toISOString() });
  await assert.rejects(host.enqueue({ prompt: 'Old', contextId: 'old' }), /过期/);
});
test('a retained screenshot keeps its original hardware identity when an address is reused', () => {
  const host = fixture();
  host.devices[0].identity = 'a'.repeat(64);
  const screen = { ...image };
  host.receiveScreenshot(screen, { recordTask: false });
  host.devices[0].identity = 'b'.repeat(64);
  host.receiveScreenshot(screen, { recordTask: false });
  assert.equal(host.screens.get('A').identity, 'a'.repeat(64));
});
test('screen capture refuses locked or excluded phones', async () => {
  const host = fixture();
  host.device.status = async () => ({ screenOff: true, locked: true });
  await assert.rejects(host.captureContext(), /解锁/);
  assert.equal(host.contexts.size, 0);
  host.state.settings.excludedDevices = ['A'];
  await assert.rejects(host.captureContext(), /不在线|暂停/);
});
test('a text-only model cannot receive a screenshot and routing retains the source phone', async () => {
  const host = fixture(),
    context = await host.captureContext();
  host.state.models[0].vision = false;
  await assert.rejects(host.enqueue({ prompt: 'Describe', contextId: context.id }), /图片/);
  const task = { contextScreen: image, availableDevices: [{ id: 'A' }, { id: 'B' }] };
  assert.throws(() => validatePhoneChoice(task, ['B'], host.devices), /附图/);
  assert.deepEqual(validatePhoneChoice(task, ['A', 'B'], host.devices), ['A', 'B']);
});
function running(host) {
  const task = {
    id: 't',
    sessionId: 's',
    status: 'running',
    acceptingUpdates: true,
    model: { vision: true },
    devices: { deviceIds: ['A'] },
    updates: [],
  };
  host.activeTask = task;
  host.state.tasks = [task];
  host.taskAbort = new AbortController();
  return task;
}
test('task updates are idempotent and use the active task rather than creating a new session', async () => {
  const host = fixture(),
    task = running(host),
    calls = [];
  host.runtime = {
    steer: async (t, text) => {
      calls.push({ t, text });
      return { messageId: 'message', read: true };
    },
  };
  const update = await host.steerTask({ id: 't', text: 'Use the newer value', requestId: 'one' });
  await host.steerTask({ id: 't', text: 'Duplicate', requestId: 'one' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].t.sessionId, 's');
  assert.equal(task.updates.length, 1);
  assert.equal(update.status, 'read');
  assert.equal(host.state.draft, '');
});
test('stopping, finishing and foreign-screen updates are rejected', async () => {
  const host = fixture(),
    task = running(host);
  host.runtime = { steer: async () => assert.fail('No dispatch') };
  for (const status of ['stopping']) {
    task.status = status;
    await assert.rejects(host.steerTask({ id: 't', text: 'Update' }), /暂不能/);
  }
  task.status = 'running';
  task.acceptingUpdates = false;
  await assert.rejects(host.steerTask({ id: 't', text: 'Update' }), /暂不能/);
  task.acceptingUpdates = true;
  host.contexts.set('foreign', { ...image, serial: 'B' });
  await assert.rejects(host.steerTask({ id: 't', text: 'Update', contextId: 'foreign' }), /本任务手机/);
  assert.equal(task.updates.length, 0);
});

test('manual work retains a follow-up without dispatching phone input or creating another task', async () => {
  const host = fixture(),
    task = running(host);
  task.status = 'waiting_human';
  host.manual = true;
  host.runtime = { steer: async () => assert.fail('No dispatch during manual work') };
  const update = await host.steerTask({ id: task.id, text: '先别安装，继续看一下说明' });
  assert.equal(update.status, 'queued');
  assert.equal(task.updates.length, 1);
  assert.equal(host.state.tasks.length, 1);
  assert.equal(host.manual, true);
});
test('an uncertain prompt submission remains recorded and does not clear the user draft', async () => {
  const host = fixture(),
    task = running(host);
  host.runtime = {
    steer: async () => {
      throw new Error('transport lost');
    },
  };
  await assert.rejects(host.steerTask({ id: 't', text: 'Update', requestId: 'one' }), /未确认/);
  assert.equal(task.updates[0].status, 'unknown');
  assert.equal(host.state.draft, 'unsent');
});
test('typing guards execute inside the Mobile MCP serial dispatch queue', async () => {
  const client = new MobileClient({}),
    trace = [];
  client.start = async () => {};
  client.client = {
    callTool: async ({ name }) => {
      trace.push(name);
      return { content: [] };
    },
  };
  await Promise.all([
    client.call(
      'mobile_type_keys',
      { device: 'A', text: 'test' },
      {
        around: async (fn) => {
          trace.push('save keyboard');
          await new Promise((resolve) => setImmediate(resolve));
          const r = await fn();
          trace.push('restore keyboard');
          return r;
        },
      },
    ),
    client.call('mobile_press_button', { device: 'A', button: 'BACK' }),
  ]);
  assert.deepEqual(trace, ['save keyboard', 'mobile_type_keys', 'restore keyboard', 'mobile_press_button']);
});
test('runtime retains an unproven process owner when shutdown fails', async () => {
  const runtime = new DshRuntime({}),
    owned = {
      close: async () => {
        throw new Error('not reaped');
      },
    };
  runtime.harness = owned;
  await assert.rejects(runtime.close(), /not reaped/);
  assert.equal(runtime.harness, owned);
  assert.equal(runtime.state, 'failed');
});
