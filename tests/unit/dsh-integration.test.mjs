import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';

const model = (id) => ({ id, model: `test-${id}`, baseUrl: 'http://127.0.0.1:11434/v1' });
async function fixture(t) {
  const parent = path.resolve('.kaka/dsh-integration-tests');
  await fs.mkdir(parent, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(parent, 'run-'));
  const host = new AppHost({
    root: process.cwd(),
    dataDir,
    vault: { seal: async (s) => s, open: async (s) => s },
  });
  host.state = {
    settings: { aliases: {}, queueLimit: 5 },
    models: [model('A'), model('B')],
    selectedModel: 'A',
    serial: null,
    selectedDevices: [],
    sessions: [],
    tasks: [],
    schedules: [],
    wechat: {},
  };
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  host.snapshot = () => ({});
  host.scheduleRuntimePrewarm = () => {};
  host.channels = { snapshot: () => [] };
  host.wechat = { publicState: () => ({}) };
  host.mobile = { start: async () => [], chain: Promise.resolve(), releaseAutomation: async () => {} };
  host.queuePaused = true;
  const activations = [];
  host.runtime = {
    start: async (m) => {
      activations.push(m.id);
    },
    run: async () => ({ finalResponse: 'OK' }),
    close: async () => {},
  };
  t.after(async () => {
    await host.workspace.chain.catch(() => {});
    host.server?.closeAllConnections();
    if (host.server) await new Promise((resolve) => host.server.close(resolve));
    assert.ok(dataDir.startsWith(parent + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  return { host, activations };
}

test('a queued task uses its saved model after the current default is deleted', async (t) => {
  const { host, activations } = await fixture(t);
  await host.enqueue({ prompt: 'Say OK' });
  await host.command('model.delete', { id: 'A' });
  host.queuePaused = false;
  await host.pump();
  assert.equal(host.state.tasks[0].status, 'completed');
  assert.deepEqual(activations, ['A']);
});

for (const kind of ['max-tokens', 'aborted']) {
  test(`a ${kind} model turn with partial text is not published as completed`, async (t) => {
    const { host } = await fixture(t);
    host.runtime.run = async () => ({
      finalResponse: 'incomplete answer',
      events: [{ type: 'turn/end', data: { reason: { kind } } }],
    });
    await host.enqueue({ prompt: 'Answer the task completely' });
    host.queuePaused = false;
    await host.pump();
    assert.equal(host.state.tasks[0].status, 'failed');
    assert.equal(host.state.tasks[0].result, 'incomplete answer');
    assert.ok(host.state.tasks[0].error);
  });
}

test('queued tasks do not activate a newly selected default before their frozen model', async (t) => {
  const { host, activations } = await fixture(t);
  await host.enqueue({ prompt: 'First' });
  await host.enqueue({ prompt: 'Second' });
  await host.command('model.select', { id: 'B' });
  host.queuePaused = false;
  // Re-pause before pump schedules the next task so both activations are awaited.
  host.once('taskEnded', () => {
    host.queuePaused = true;
  });
  await host.pump();
  host.queuePaused = false;
  await host.pump();
  assert.deepEqual(activations, ['A', 'A']);
  assert.ok(host.state.tasks.every((task) => task.status === 'completed'));
});

test('a manual service start during a task retains its frozen model', async (t) => {
  const { host, activations } = await fixture(t);
  await host.enqueue({ prompt: 'Say OK' });
  host.activeTask = host.state.tasks[0];
  host.state.selectedModel = 'B';
  await host.startServices();
  assert.deepEqual(activations, ['A']);
});

test('a different failed prewarm cannot fail the queued task model', async (t) => {
  const { host, activations } = await fixture(t);
  let release;
  host.mobile.start = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  host.runtime.start = async (m) => {
    activations.push(m.id);
    if (m.id === 'B') throw Error('default B unavailable');
  };
  const warming = host.startServices({ model: model('B') });
  const failed = assert.rejects(warming, /B unavailable/);
  const starting = host.startServices({ model: model('A') });
  host.mobile.start = async () => [];
  release();
  await failed;
  await starting;
  assert.deepEqual(activations, ['B', 'A']);
});

test('a canceled task waiting behind prewarm cannot activate its model afterwards', async (t) => {
  const { host, activations } = await fixture(t);
  let release;
  host.mobile.start = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const warming = host.startServices({ model: model('B') });
  const controller = new AbortController();
  const starting = host.startServices({ model: model('A'), signal: controller.signal });
  const canceled = assert.rejects(starting, { name: 'AbortError' });
  controller.abort();
  release();
  await Promise.all([warming, canceled]);
  assert.deepEqual(activations, ['B']);
});

test('a service start queued behind a different model cannot undo a later service stop', async (t) => {
  const { host, activations } = await fixture(t);
  let release;
  host.mobile.start = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  host.mobile.close = async () => {};
  host.device.input.restoreAll = async () => {};
  host.device.stopControl = async () => {};
  const warming = host.startServices({ model: model('B') });
  const queued = host.startServices({ model: model('A') });
  const stopping = host.stopServices();
  host.mobile.start = async () => [];
  release();
  await Promise.all([warming, queued, stopping]);
  assert.deepEqual(activations, ['B']);
  assert.equal(host.servicesWanted, false);
  assert.equal(host.service.status, 'stopped');
});

test('a delayed authenticated MCP call cannot move from a canceled task to its successor', async (t) => {
  const { host } = await fixture(t);
  await host.workspace.initialize();
  await host.startGate();
  const a = { id: 'A', status: 'running', steps: [], source: 'desktop' };
  const b = { id: 'B', status: 'running', steps: [], source: 'desktop' };
  host.activeTask = a;
  host.taskAbort = new AbortController();
  const body = JSON.stringify({
    name: 'workspace_write',
    arguments: { path: 'stale.txt', content: 'A request' },
  });
  const received = once(host.server, 'request');
  let request;
  const response = new Promise((resolve, reject) => {
    request = http.request(
      host.gateUrl + '/call',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${host.gateToken}`, 'content-length': Buffer.byteLength(body) },
      },
      async (res) => {
        let text = '';
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode, text });
      },
    );
    request.on('error', reject);
    request.write(body.slice(0, 16));
  });
  await received;
  host.taskAbort.abort();
  a.status = 'canceled';
  host.activeTask = b;
  host.taskAbort = new AbortController();
  request.end(body.slice(16));
  assert.equal((await response).status, 409);
  assert.equal(a.steps.length, 0);
  assert.equal(b.steps.length, 0);
  await assert.rejects(fs.access(path.join(host.workspace.root, 'stale.txt')), { code: 'ENOENT' });
  // An actual request from the new activity still works.
  const current = await fetch(host.gateUrl + '/call', {
    method: 'POST',
    headers: { authorization: `Bearer ${host.gateToken}` },
    body,
  });
  assert.equal(current.status, 200);
  await current.text();
  assert.equal(b.steps[0].status, 'completed');
});

test('failed native Session preparation releases its owner so the next task can resume', async (t) => {
  const { host } = await fixture(t);
  const runtime = new DshRuntime({ root: process.cwd(), dataDir: host.dataDir });
  runtime.sessions = new Map();
  let closes = 0;
  runtime.harness = {
    session: () => ({
      setWorkingDirectory: async () => {
        throw Error('workspace unavailable');
      },
    }),
    close: async () => {
      closes++;
    },
  };
  await assert.rejects(
    runtime.run({ id: 'task', sessionId: 'chat', devices: { deviceIds: [] } }),
    /workspace unavailable/,
  );
  assert.equal(closes, 1);
  assert.equal(runtime.harness, null);
  assert.equal(runtime.sessions.size, 0);
});

test('concurrent Stop and turn-failure cleanup share the complete runtime and relay shutdown', async () => {
  const runtime = new DshRuntime({});
  let stopProcess,
    stopRelay,
    processCloses = 0,
    relayCloses = 0;
  runtime.harness = {
    close: async () => {
      processCloses++;
      await new Promise((r) => {
        stopProcess = r;
      });
    },
  };
  runtime.transport = {
    close: async () => {
      relayCloses++;
      await new Promise((r) => {
        stopRelay = r;
      });
    },
  };
  runtime.sessions = new Map([['chat', {}]]);
  const first = runtime.close();
  const second = runtime.close();
  assert.equal(first, second);
  assert.equal(processCloses, 1);
  stopProcess();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(relayCloses, 1);
  assert.ok(runtime.closing);
  stopRelay();
  await Promise.all([first, second]);
  assert.equal(runtime.harness, null);
  assert.equal(runtime.transport, null);
  assert.equal(runtime.sessions.size, 0);
  assert.equal(runtime.closing, null);
});
