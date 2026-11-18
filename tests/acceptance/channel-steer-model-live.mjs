import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { channel as diagnosticsChannel } from 'node:diagnostics_channel';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { Channels } from '../../packages/host/src/channels.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';
import { recordModelTiming } from '../../packages/host/src/performance.mjs';

// Opt-in: real provider + DSH native inbox + host MCP gate. WeChat delivery is
// synthetic; phone access is disabled. No user profile or real chat is touched.
const root = process.cwd();
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/channel-steer-model-live');
const dataDir = path.resolve('.kaka/channel-steer-live-' + randomUUID());
await fs.mkdir(out, { recursive: true });
await fs.mkdir(path.join(dataDir, 'logs'), { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
async function verifySource() {
  for (const entry of manifest.sources)
    assert.equal(hash(await fs.readFile(entry.file)), entry.sha256, 'Source changed: ' + entry.file);
}
await verifySource();
const model = {
  id: 'actual-model',
  name: 'Actual model acceptance',
  baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
  api: 'openai-completions',
  tools: true,
  vision: false,
  maxTokens: 2048,
  contextWindow: 65536,
};
const receipt = {
  at: new Date().toISOString(),
  sourceSnapshotId: manifest.sourceSnapshotId,
  testSha256: hash(await fs.readFile(import.meta.filename)),
  model: model.model,
  scope:
    'Real model, real DSH native steer inbox, real host MCP workspace tools and persistence. Synthetic WeChat transport and account; no real IM sends, ADB, phone input or deployment.',
  cases: [],
  passed: false,
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const host = new AppHost({
  root,
  dataDir,
  vault: { seal: async (value) => value, open: async (value) => value },
});
host.state = {
  settings: { aliases: {}, queueLimit: 20, autoStart: false, notifications: false },
  models: [model],
  selectedModel: model.id,
  tasks: [],
  sessions: [],
  schedules: [],
  wechat: { enabled: true, seen: [] },
  channelAccounts: {},
  deviceUnlocks: {},
};
host.queuePaused = true;
host.changed = () => host.channelMessages.schedule();
host.device.adb = async () => {
  throw Error('No physical phone access in this acceptance');
};
host.mobile.start = async () => [];
host.startServices = async () => {};
host.scheduleRuntimePrewarm = () => {};
host.channels = new Channels(host);
const channel = (host.wechat = host.channels.get('wechat-clawbot'));
channel.credentials = { userId: 'synthetic-owner' };
channel.state.status = 'connected';
const route = { userId: 'synthetic-owner', contextToken: 'synthetic-context' };
let current;
channel.sendText = async (_route, text) => {
  current?.outbound.push(text);
};
const providerResponses = diagnosticsChannel('undici:request:headers');
const recordResponse = ({ request, response }) => {
  const url = String(request.origin) + request.path;
  if (url.startsWith(model.baseUrl) && url.includes('/chat/completions'))
    current?.http.push({ status: response.statusCode });
};
// Observe both Node fetch and the relay's imported Undici fetch without replacing either.
providerResponses.subscribe(recordResponse);
const originalCall = host.agentCall.bind(host);
let barrier;
host.agentCall = async (name, args) => {
  current?.tools.push(name);
  if (name === 'workspace_list' && barrier) {
    const gate = barrier;
    gate.entered = true;
    await gate.promise;
  }
  return originalCall(name, args);
};
await host.workspace.initialize();
await host.skills.initialize();
await host.startGate();
const runtime = (host.runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
  onModelTiming: (timing, task) => recordModelTiming(task, timing),
}));
async function until(label, predicate) {
  const end = Date.now() + 90000;
  while (!predicate()) {
    if (Date.now() > end || current.finished) throw Error('Did not reach ' + label);
    await delay(20);
  }
}
async function runCase(mode) {
  current = { name: mode, http: [], tools: [], outbound: [], passed: false, finished: false };
  receipt.cases.push(current);
  host.state.wechat.sessionId = null;
  const expected =
    mode === 'startup-steer'
      ? 'STARTUP_STEER_OK_682'
      : mode === 'separate-queue'
        ? 'ACTIVE_STEER_OK_314'
        : 'NATIVE_STEER_OK_593';
  let release;
  barrier =
    mode === 'startup-steer'
      ? null
      : { promise: new Promise((resolve) => (release = resolve)), entered: false };
  const initialPrompt =
      '这是多消息验收，不需要手机。先调用 workspace_list 查看工作区根目录，再回复 INITIAL_ONLY_127。后续用户如果修改答案，以最新补充为准。只做只读操作。',
    desktop = mode === 'desktop-queued-promotion';
  if (desktop) await host.enqueue({ prompt: initialPrompt });
  else await channel.receive(initialPrompt, route);
  const task = host.state.tasks[0];
  host.activeTask = task;
  host.taskAbort = new AbortController();
  task.status = mode === 'startup-steer' ? 'starting' : 'running';
  task.acceptingUpdates = false;
  task.availableDevices = [];
  let run;
  const timeout = setTimeout(() => {
    release?.();
    host.taskAbort.abort();
    runtime.close().catch(() => {});
  }, 120000);
  timeout.unref();
  try {
    if (mode === 'startup-steer') {
      await channel.receive('补充：最终答案改为 INTERMEDIATE_891。保留原来的只读要求。', route);
      await channel.receive(`补充：最终只回复 ${expected}，不要回复旧答案。`, route);
      assert.ok(task.updates.every((update) => update.status === 'queued'));
    }
    task.status = 'running';
    run = runtime.run(task, (event) => host.notification(task, event));
    run.then(
      () => {
        current.finished = true;
      },
      () => {
        current.finished = true;
      },
    );
    if (mode !== 'startup-steer') {
      await until('a real model workspace call', () => barrier.entered);
      if (mode === 'separate-queue')
        await channel.receive(
          '新任务：这是独立的后续任务，不需要工具。最终只回复 QUEUED_MODEL_OK_926。',
          route,
        );
      const corrections = [
        '补充：把原答案改成 INTERMEDIATE_891，不要增加其他工作。',
        `补充：本任务最终只回复 ${expected}。这两条是当前任务补充。`,
      ];
      if (desktop) {
        for (const prompt of corrections) {
          const queued = await host.enqueue({ prompt, sessionId: task.sessionId });
          const receipt = await host.command('task.queued.steer', { id: queued.id });
          assert.equal(receipt.mode, 'steer');
          assert.ok(!host.state.tasks.some((entry) => entry.id === queued.id));
        }
      } else for (const correction of corrections) await channel.receive(correction, route);
      await host.channelMessages.flush();
      assert.ok(task.updates.every((update) => ['submitted', 'read'].includes(update.status)));
      release();
    }
    const result = await run;
    task.status = 'completed';
    task.result = result.finalResponse;
    await host.channelMessages.finish(task);
    assert.ok(result.finalResponse.includes(expected), result.finalResponse);
    assert.ok(!result.finalResponse.includes('INITIAL_ONLY_127'));
    assert.equal(task.updates.length, 2);
    assert.ok(task.updates.every((update) => update.status === 'read'));
    assert.ok(task.updates.every((update) => update.messageId));
    assert.ok(current.http.length > 0 && current.http.every((response) => response.status === 200));
    current.finalResponse = result.finalResponse;
    current.steers = task.updates.map(({ text, status, messageId }) => ({ text, status, messageId }));
    current.taskCountBeforeDrain = host.state.tasks.filter(
      (entry) => entry.sessionId === task.sessionId,
    ).length;
    host.activeTask = null;
    if (mode === 'separate-queue') {
      const queued = host.state.tasks.find(
        (entry) => entry.sessionId === task.sessionId && entry.status === 'queued',
      );
      assert.ok(queued);
      assert.equal(current.taskCountBeforeDrain, 2);
      assert.ok(!task.result.includes('QUEUED_MODEL_OK_926'));
      barrier = null;
      host.queuePaused = false;
      await host.pump();
      host.queuePaused = true;
      assert.equal(queued.status, 'completed', queued.error || queued.result);
      assert.ok(queued.result.includes('QUEUED_MODEL_OK_926'), queued.result);
      current.queuedFinalResponse = queued.result;
    } else assert.equal(current.taskCountBeforeDrain, 1);
    current.passed = true;
    console.log(
      JSON.stringify({
        case: mode,
        passed: true,
        modelRequests: current.http.length,
        steersRead: task.updates.length,
      }),
    );
  } finally {
    host.dialogue.cancel(task);
    release?.();
    clearTimeout(timeout);
    if (!current.finished) {
      await runtime.close().catch(() => {});
      await run?.catch(() => {});
    }
    host.activeTask = null;
    barrier = null;
    await save();
  }
}
async function runForegroundCase(surface) {
  current = {
    name: `foreground-${surface}`,
    http: [],
    tools: [],
    outbound: [],
    passed: false,
    finished: false,
  };
  receipt.cases.push(current);
  host.state.wechat.sessionId = null;
  let release;
  barrier = { promise: new Promise((done) => (release = done)), entered: false };
  const expected = surface === 'desktop' ? 'FOREGROUND_GUI_OK_471' : 'FOREGROUND_CHANNEL_OK_216';
  const prompt =
    '这是前台对话并发验收，不访问手机。先调用 workspace_list 查看工作区根目录，等待工具返回后再结束。只做只读操作。';
  if (surface === 'desktop') await host.enqueue({ prompt });
  else await channel.receive(prompt, route);
  const task = host.state.tasks[0];
  host.activeTask = task;
  host.taskAbort = new AbortController();
  task.status = 'running';
  task.availableDevices = [];
  let run;
  const timeout = setTimeout(() => {
    release();
    host.taskAbort.abort();
    runtime.close().catch(() => {});
  }, 120000);
  timeout.unref();
  try {
    run = runtime.run(task, (event) => host.notification(task, event));
    run.then(
      () => {
        current.finished = true;
      },
      () => {
        current.finished = true;
      },
    );
    await until('a real model tool call blocked by the harness', () => barrier.entered);
    task.steps.push({
      time: new Date().toISOString(),
      name: 'workspace_list',
      status: 'running',
      summary: '正在核对验收工作区目录，等待工具返回',
    });
    const message =
      surface === 'desktop'
        ? `What is still running right now? Tell me what you are waiting for. Keep the original job read-only. When that job finishes, the final answer should be exactly ${expected}.`
        : `现在做到哪一步了？先说说还在等什么。保持原来的只读要求，等原任务完成后最终只回复 ${expected}。`;
    const started = performance.now();
    let steering;
    if (surface === 'desktop') steering = host.steerTask({ id: task.id, text: message });
    else steering = channel.receive(message, route);
    await steering;
    const update = task.updates.at(-1);
    await until(
      'foreground reply while executor is blocked',
      () =>
        update?.receipt?.reply?.text && (surface === 'desktop' || update.receipt.reply.delivery === 'sent'),
    );
    assert.equal(current.finished, false);
    assert.equal(task.status, 'running');
    assert.match(
      update.receipt.reply.text,
      surface === 'desktop' ? /workspace|directory|tool|list/i : /工作区|目录|工具|列表/,
    );
    assert.match(
      update.receipt.reply.text,
      surface === 'desktop'
        ? /wait|pending|still|not.*(?:done|finish)/i
        : /等待|还在|正在|等.*(?:返回|工具)|返回前/,
    );
    assert.notEqual(
      update.receipt.reply.text.trim(),
      expected,
      'Foreground must not present the final executor result',
    );
    if (surface === 'channel') assert.ok(current.outbound.includes(update.receipt.reply.text));
    current.foregroundResponse = update.receipt.reply.text;
    current.foregroundMs = Math.round(performance.now() - started);
    current.foregroundUsage = update.receipt.reply.usage;
    current.executorStillBlockedAtReply = true;
    release();
    const result = await run;
    task.status = 'completed';
    task.result = result.finalResponse;
    assert.ok(result.finalResponse.includes(expected), result.finalResponse);
    assert.equal(task.updates.at(-1).status, 'read');
    current.finalResponse = result.finalResponse;
    current.passed = true;
    console.log(
      JSON.stringify({
        case: current.name,
        passed: true,
        foregroundMs: current.foregroundMs,
        foregroundResponse: current.foregroundResponse,
        executorStillBlockedAtReply: true,
      }),
    );
  } finally {
    host.dialogue.cancel(task);
    release();
    clearTimeout(timeout);
    if (!current.finished) {
      await runtime.close().catch(() => {});
      await run?.catch(() => {});
    }
    host.activeTask = null;
    barrier = null;
    await save();
  }
}
try {
  const resolved = await host.modelProfiles.resolve({ id: model.id });
  await runtime.start(resolved.model, resolved.key);
  if (!process.argv.includes('--foreground-only')) {
    await runCase('native-steer-while-tool-running');
    await runCase('startup-steer');
    await runCase('separate-queue');
    await runCase('desktop-queued-promotion');
  }
  await runForegroundCase('channel');
  await runForegroundCase('desktop');
  await verifySource();
  receipt.passed = true;
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
  console.error(error.message);
} finally {
  host.dialogue.close();
  await runtime.close().catch(() => {});
  await host.logWrites;
  await new Promise((resolve) => host.server.close(resolve));
  providerResponses.unsubscribe(recordResponse);
  await save();
}
