import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// The previous, frozen dist can run the same regressions without modifying or
// making a development copy of the primary checkout.
const base = path.resolve(process.env.KAKA_LIFECYCLE_IMPORT_ROOT || '.');
const load = (file) => import(pathToFileURL(path.join(base, file)));
const { AppHost } = await load('packages/host/src/app-host.mjs');
const { Channels } = await load('packages/host/src/channels.mjs');
const { dialogueContext } = await load('packages/host/src/conversation-agent.mjs');
const { receiveChannelInput, recoverPendingInputs } = await load('packages/host/src/channels/input.mjs');
const { modelRuntimePolicy } = await load('packages/host/src/model-runtime-policy.mjs');
const { chatTaskResult, chatTaskStatus } = await load('packages/host/src/channels/task-messages.mjs');
const { taskActivity } = await load('packages/shared/src/task-activity.mjs');
const deferred = () => Promise.withResolvers();
const route = {
  userId: 'synthetic-owner',
  contextToken: 'synthetic-context',
  accountId: 'synthetic-account',
};
function fixture(t) {
  const model = { id: 'fixture', model: 'fixture', vision: true, tools: true };
  const host = new AppHost({
    root: base,
    dataDir: path.resolve('.kaka/lifecycle-unit-' + randomUUID()),
    vault: { seal: async (v) => v, open: async (v) => v },
  });
  const task = {
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'wechat',
    channelId: 'wechat-clawbot',
    origin: { accountId: route.accountId },
    route: JSON.stringify(route),
    prompt: '只读核对应用信息',
    model,
    receipt: { mode: 'new' },
    devices: { deviceIds: [] },
    availableDevices: [],
    attachments: [],
    updates: [],
    steps: [],
    screenshots: [],
    status: 'running',
    acceptingUpdates: true,
  };
  host.state = {
    settings: { aliases: {} },
    tasks: [task],
    sessions: [{ id: task.sessionId, deviceIds: [] }],
    models: [model],
    selectedModel: model.id,
    channelAccounts: {},
    wechat: { enabled: true, accountId: route.accountId, sessionId: task.sessionId, seen: [] },
  };
  host.queuePaused = true;
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.persist = async () => {};
  host.log = () => {};
  host.changed = () => host.channelMessages.schedule();
  host.pump = async () => {};
  host.channels = new Channels(host);
  const channel = (host.wechat = host.channels.get('wechat-clawbot'));
  channel.credentials = { userId: route.userId };
  channel.state.status = 'connected';
  const calls = { inbox: [], answers: [], sent: [], canceled: 0 };
  channel.sendText = async (_route, text) => calls.sent.push(text);
  host.runtime = {
    steer: async (_task, text) => {
      calls.inbox.push(text);
      return { messageId: randomUUID(), read: true };
    },
    cancel: async () => {
      calls.canceled++;
    },
  };
  host.media.cancelCaptures = async () => {};
  t.after(() => host.dialogue.close());
  return { host, task, channel, calls, model };
}
async function settle(host) {
  for (let n = 0; n < 3; n++) {
    await delay(0);
    await host.dialogue.idle();
    await host.channelMessages.flush();
    await Promise.allSettled([...host.channelMessages.finishing.values()]);
  }
}
const update = (text) => ({
  id: randomUUID(),
  requestId: randomUUID(),
  text,
  channel: true,
  status: 'queued',
  createdAt: new Date().toISOString(),
  attachments: [],
  receipt: { mode: 'steer' },
});

const channelInput = (f, prompt) => ({
  prompt,
  source: f.task.source,
  channelId: f.task.channelId,
  route,
  sessionId: f.task.sessionId,
});

for (const stage of ['admission', 'route seal', 'media preparation'])
  test(`queue regression: a stale answer cannot answer another question during ${stage}`, async (t) => {
    const f = fixture(t);
    const entered = deferred(),
      release = deferred();
    const input = channelInput(f, 'first answer from channel');
    const first = f.host.waitForTaskUser(f.task, 'waiting_input', 'first question');
    let receive;
    if (stage === 'admission') {
      input.receipt = await f.host.channelMessages.acknowledge(input);
    } else if (stage === 'route seal') {
      f.host.vault.seal = async (value) => {
        entered.resolve();
        await release.promise;
        return value;
      };
      receive = f.host.channelMessages.submit(input);
      await entered.promise;
    } else {
      f.host.attachments.receive = async () => [{ id: 'late-image', name: 'late.png', kind: 'image' }];
      let held = false;
      f.host.persist = async () => {
        if (held || !f.task.updates.some((entry) => entry.inputPreparation?.status === 'pending')) return;
        held = true;
        entered.resolve();
        await release.promise;
      };
      receive = receiveChannelInput(f.host.channelMessages, input, [{ name: 'late.png' }]);
      await entered.promise;
    }
    await f.host.answerTask(f.task.id, 'first answer from desktop');
    assert.equal(await first, 'first answer from desktop');
    const second = f.host.waitForTaskUser(f.task, 'waiting_input', 'second question');
    try {
      release.resolve();
      await assert.rejects(receive || f.host.channelMessages.submit(input), {
        code: 'INPUT_REQUEST_CHANGED',
      });
      assert.equal(f.host.pendingAnswer.answered, undefined);
      assert.equal(f.task.attachments.length, 0);
      assert.equal(
        f.task.updates.some((entry) => entry.status === 'answered' || entry.status === 'queued'),
        false,
      );
    } finally {
      if (f.host.pendingAnswer && !f.host.pendingAnswer.answered)
        await f.host.answerTask(f.task.id, 'second answer');
      await second;
    }
  });

test('queue regression: retrying a desktop answer after a failed save keeps one receipt', async (t) => {
  const f = fixture(t);
  f.task.source = 'desktop';
  f.task.channelId = null;
  const first = f.host.waitForTaskUser(f.task, 'waiting_input', 'first question');
  const request = {
    id: f.task.id,
    requestId: randomUUID(),
    answer: 'first answer',
    preserveDraft: true,
    interventionId: f.task.intervention.id,
  };
  f.host.persist = async () => {
    throw Error('synthetic save failure');
  };
  await assert.rejects(f.host.replyToInput(request), /synthetic save failure/);
  assert.equal(f.task.updates.length, 0);
  assert.equal(f.task.status, 'waiting_input');
  f.host.persist = async () => {};
  await f.host.replyToInput(request);
  assert.equal(await first, 'first answer');
  const second = f.host.waitForTaskUser(f.task, 'waiting_input', 'second question');
  await f.host.replyToInput(request);
  await assert.rejects(f.host.replyToInput({ ...request, requestId: randomUUID() }), {
    code: 'INPUT_REQUEST_CHANGED',
  });
  assert.equal(f.task.updates.length, 1);
  await f.host.answerTask(f.task.id, 'second answer');
  assert.equal(await second, 'second answer');
});

test('queue regression: a correction received before a question remains a correction', async (t) => {
  const f = fixture(t);
  const input = channelInput(f, 'change the task goal');
  input.receipt = await f.host.channelMessages.acknowledge(input);
  const question = f.host.waitForTaskUser(f.task, 'waiting_input', 'which item');
  try {
    const result = await f.host.channelMessages.submit(input);
    assert.equal(result.mode, 'steer');
    assert.equal(result.update.status, 'queued');
    assert.equal(f.host.pendingAnswer.answered, undefined);
  } finally {
    if (f.host.pendingAnswer && !f.host.pendingAnswer.answered)
      await f.host.answerTask(f.task.id, 'the current item');
    await question;
  }
});

test('queue regression: canceling an independent queued turn keeps the current turn correction', async (t) => {
  const f = fixture(t);
  f.task.status = 'waiting_human';
  f.host.manual = true;
  const correction = update('keep this correction on the waiting task');
  f.task.updates.push(correction);
  const later = { ...f.task, id: randomUUID(), status: 'queued', updates: [] };
  f.host.state.tasks.unshift(later);
  await f.host.stopTask(later.id);
  assert.equal(later.status, 'canceled');
  assert.equal(correction.status, 'queued');
  assert.equal(f.task.status, 'waiting_human');
  f.host.manual = false;
  f.task.status = 'running';
  await f.host.channelMessages.flush();
  assert.deepEqual(f.calls.inbox, [correction.text]);
});

test('queue regression: stopping another task leaves queued channel corrections admissible', async (t) => {
  const f = fixture(t);
  f.task.status = 'queued';
  f.task.coordination = { phase: 'ready', action: 'execute' };
  const stopping = {
    ...f.task,
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'desktop',
    channelId: null,
    status: 'stopping',
    updates: [],
  };
  f.host.state.tasks.push(stopping);
  f.host.activeTask = stopping;
  f.host.taskAbort.abort();
  const reply = await f.host.channelMessages.submit(channelInput(f, 'correction for the queued task'));
  assert.equal(reply.task, f.task);
  assert.equal(reply.update.status, 'queued');
  assert.equal(stopping.updates.length, 0);
});

test('queue regression: failed reorder with concurrent insertion restores both memory and saved order', async (t) => {
  const { host } = fixture(t);
  host.activeTask = null;
  host.state.tasks = [];
  const a = await host.enqueue({ prompt: 'A' });
  const b = await host.enqueue({ prompt: 'B', sessionId: a.sessionId });
  const entered = deferred(),
    release = deferred();
  const order = () =>
    host.state.tasks
      .slice()
      .reverse()
      .map((task) => task.prompt);
  let chain = Promise.resolve(),
    first = true,
    saved;
  host.persist = () => {
    const snapshot = order();
    chain = chain
      .catch(() => {})
      .then(async () => {
        if (first) {
          first = false;
          entered.resolve();
          await release.promise;
          throw Error('synthetic save failure');
        }
        saved = snapshot;
      });
    return chain;
  };
  const move = assert.rejects(
    host.queuedMessages.move({ id: b.id, direction: 'up' }),
    /synthetic save failure/,
  );
  await entered.promise;
  const insertion = host.enqueue({ prompt: 'C' });
  release.resolve();
  await Promise.all([move, insertion]);
  assert.deepEqual(order(), ['A', 'B', 'C']);
  assert.deepEqual(saved, order());
});

test('queue regression: activity follows explicit queue order after moving a task', async (t) => {
  const { host } = fixture(t);
  host.activeTask = null;
  host.state.tasks = [];
  const a = await host.enqueue({ prompt: 'A' });
  const b = await host.enqueue({ prompt: 'B', sessionId: a.sessionId });
  host.state.tasks.find((task) => task.id === a.id).createdAt = '2026-11-11T00:00:00Z';
  host.state.tasks.find((task) => task.id === b.id).createdAt = '2026-11-11T00:01:00Z';
  await host.queuedMessages.move({ id: b.id, direction: 'up' });
  assert.deepEqual(
    taskActivity(host.state.tasks).map((task) => task.id),
    [b.id, a.id],
  );
});

for (const stage of ['stopping', 'finished'])
  test(`queue regression: takeover cannot overwrite a ${stage} task during cleanup`, async (t) => {
    const f = fixture(t);
    f.task.status = stage === 'finished' ? 'completed' : 'stopping';
    if (stage === 'stopping') f.host.taskAbort.abort();
    f.host.snapshot = () => ({});
    f.host.mirror.releaseInput = async () => {};
    f.host.device.input.restoreAll = async () => {};
    await assert.rejects(f.host.takeover(), /收尾|停止|finishing|stopping/i);
    assert.equal(f.task.status, stage === 'finished' ? 'completed' : 'stopping');
    assert.equal(Boolean(f.host.manual), false);
  });

test('queue regression: an admitted local takeover survives the task ending', async (t) => {
  const f = fixture(t);
  const { host, task } = f;
  task.source = 'desktop';
  task.channelId = null;
  task.status = 'queued';
  host.activeTask = null;
  host.queuePaused = false;
  host.pump = AppHost.prototype.pump.bind(host);
  host.snapshot = () => ({});
  host.startServices = async () => {};
  host.scheduleRuntimePrewarm = () => {};
  host.media.closeTask = async () => {};
  host.mirror.releaseInput = async () => {};
  host.device.input.restoreAll = async () => {};
  const started = deferred(),
    end = deferred();
  host.runtime.run = async () => {
    started.resolve();
    return end.promise;
  };
  const worker = host.pump();
  await started.promise;
  await host.takeover();
  end.resolve({ finalResponse: 'done' });
  await worker;
  assert.equal(task.status, 'completed');
  assert.equal(host.activeTask, null);
  assert.equal(host.manual, true);
});

test('queue regression: a delayed desktop decision cannot clear a later takeover', async (t) => {
  const { host } = fixture(t);
  host.activeTask = null;
  host.state.tasks = [];
  host.snapshot = () => ({});
  host.mirror.releaseInput = async () => {};
  host.device.input.restoreAll = async () => {};
  const enqueued = await host.enqueue({ prompt: 'earlier desktop request' });
  const task = host.state.tasks.find((entry) => entry.id === enqueued.id);
  await host.takeover();
  task.coordination = { phase: 'ready', action: 'execute' };
  host.routeConversationWork(task);
  await delay(0);
  assert.equal(host.manual, true);
  assert.equal(task.status, 'queued');
});

test('queue regression: concurrent takeovers can join only for the same phone and owner', async (t) => {
  const { host } = fixture(t);
  host.activeTask = null;
  host.devices = ['A', 'B'].map((serial) => ({ serial, model: serial, state: 'device' }));
  host.snapshot = () => ({ serial: host.state.serial });
  host.mirror.releaseInput = async () => {};
  host.device.input.restoreAll = async () => {};
  const entered = deferred(),
    release = deferred();
  host.prepareManualPhone = async () => {
    entered.resolve();
    await release.promise;
    return { locked: false };
  };
  const first = host.takeover('A');
  await entered.promise;
  const duplicate = host.takeover('A');
  try {
    const conflict = host.takeover('B');
    const remote = host.takeover('A', { remote: true });
    const rejected = Promise.all([
      assert.rejects(conflict, /切换|being transferred/i),
      assert.rejects(remote, /切换|being transferred/i),
    ]);
    release.resolve();
    await rejected;
    assert.equal((await first).serial, 'A');
    assert.equal((await duplicate).serial, 'A');
  } finally {
    release.resolve();
    await Promise.allSettled([first, duplicate]);
  }
});

test('queue regression: link failure reporting cannot end a live manual wait', async (t) => {
  const { host, task } = fixture(t);
  task.devices.deviceIds = ['synthetic-phone'];
  host.mirror.releaseInput = async () => {};
  host.device.input.restoreAll = async () => {};
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  host.remoteAccess.openAndSend = async () => {
    throw Error('synthetic channel failure');
  };
  let failed = false;
  host.persist = async () => {
    if (task.intervention?.link === 'failed' && !failed) {
      failed = true;
      throw Error('synthetic link status save failure');
    }
  };
  const waiting = host.waitForTaskUser(task, 'waiting_human', 'confirm on phone', {
    device: 'synthetic-phone',
    reason: 'manual-request',
  });
  waiting.catch(() => {});
  try {
    await delay(0);
    assert.equal(failed, true);
    assert.equal(task.status, 'waiting_human');
    assert.equal(host.manual, true);
    assert.equal(task.intervention.link, 'failed');
    await host.continueTask(task.id, { interventionId: task.intervention.id });
    assert.equal(await waiting, true);
  } finally {
    if (host.pendingAnswer) host.taskAbort.abort();
    await waiting.catch(() => {});
  }
});

test('queue regression: a later device wait proactively notifies the originating channel once', async (t) => {
  const f = fixture(t);
  f.task.routingMode = 'auto';
  const wait = f.host.waitForTaskPhone(f.task, 'select_phones');
  const stopped = assert.rejects(wait);
  try {
    await delay(0);
    assert.equal(f.task.status, 'waiting_device');
    assert.deepEqual(f.calls.sent, [chatTaskStatus(f.task, f.host)]);
  } finally {
    f.host.taskAbort.abort();
    await stopped;
  }
});

test('queue regression: an idle manual owner is reported as the actual queue blocker', async (t) => {
  const f = fixture(t);
  f.host.activeTask = null;
  f.host.queuePaused = false;
  f.host.manual = true;
  f.task.status = 'queued';
  await f.channel.receive('/status', route);
  assert.match(f.calls.sent.at(-1), /手动|manual/i);
  assert.match(dialogueContext(f.task, null, f.host).task.queueBlocker, /手动|manual/i);
});

test('a real waiting-input lifecycle receives an image answer once with its inbox still open', async (t) => {
  const f = fixture(t);
  f.host.persist = async () => {
    await delay(0);
  };
  const file = { id: randomUUID(), name: 'answer.png', kind: 'image', mimeType: 'image/png', size: 12 };
  f.host.attachments.receive = async () => [file];
  const question = f.host.waitForTaskUser(f.task, 'waiting_input', '请提供截图');
  await delay(10);
  assert.equal(f.task.acceptingUpdates, true);
  await f.channel.receive('看这张图', route, [{ name: 'answer.png' }]);
  const answer = await question;
  await settle(f.host);
  assert.deepEqual(answer.attachments, [file]);
  assert.equal(f.task.updates[0].status, 'answered');
  assert.deepEqual(f.calls.inbox, []);
});

test('a failed answer save cannot wake the executor or consume the input request', async (t) => {
  const f = fixture(t);
  f.task.status = 'waiting_input';
  f.host.pendingAnswer = {
    taskId: f.task.id,
    status: 'waiting_input',
    answered: false,
    resolve: (value) => f.calls.answers.push(value),
  };
  f.host.persist = async () => {
    throw Error('synthetic disk full');
  };
  await assert.rejects(
    f.host.answerTask(f.task.id, '回答', [{ id: randomUUID(), name: 'input.png' }]),
    /disk full/,
  );
  assert.deepEqual(f.calls.answers, []);
  assert.equal(f.host.pendingAnswer.answered, false);
  assert.equal(f.task.attachments.length, 0);
});

test('a manual pause during update persistence does not close the live inbox permanently', async (t) => {
  const f = fixture(t),
    entered = deferred(),
    release = deferred();
  const entry = update('不要继续安装，改成读取应用信息');
  f.task.updates.push(entry);
  let held = false;
  f.host.persist = async () => {
    if (!held && entry.status === 'sending') {
      held = true;
      entered.resolve();
      await release.promise;
    }
  };
  const flushing = f.host.channelMessages.flush();
  await entered.promise;
  f.host.manual = true;
  f.task.status = 'waiting_human';
  release.resolve();
  await flushing;
  const accepting = f.task.acceptingUpdates;
  f.host.manual = false;
  f.task.status = 'running';
  await settle(f.host);
  assert.equal(accepting, true);
  assert.deepEqual(f.calls.inbox, [entry.text]);
});

test('a failed continuation retries on new admission and retains its text, files and FIFO order', async (t) => {
  const f = fixture(t),
    enqueue = f.host.enqueue.bind(f.host);
  f.task.status = 'completed';
  f.host.activeTask = null;
  const entry = update('补上校验码再交给后续任务');
  entry.attachments = [{ id: randomUUID(), name: 'original.txt', kind: 'text', size: 8 }];
  f.task.updates.push(entry);
  f.task.attachments.push(...entry.attachments);
  let fail = true,
    attempts = 0;
  f.host.enqueue = async (...args) => {
    if (args[1]?.acceptedContinuation) {
      attempts++;
      if (fail) throw Error('synthetic temporary admission failure');
    }
    return enqueue(...args);
  };
  await assert.rejects(f.host.channelMessages.finish(f.task), /temporary admission/);
  await delay(20);
  const attemptsBeforeRecovery = attempts;
  fail = false;
  await f.channel.receive('/queue 读取修正后的报告', route);
  await settle(f.host);
  assert.equal(attemptsBeforeRecovery, 1, 'no tight automatic retry loop');
  const continuation = f.host.state.tasks.find((row) => row.prompt === entry.text);
  assert.ok(continuation);
  assert.deepEqual(continuation.attachments, entry.attachments);
  assert.equal(continuation.sessionId, f.task.sessionId);
  assert.equal(f.task.updates.length, 0);
  assert.equal(f.task.continuationError, undefined);
  assert.deepEqual(
    [...f.host.state.tasks].reverse().map((row) => row.prompt),
    [f.task.prompt, entry.text, '读取修正后的报告'],
  );
});

test('a permanent continuation failure is visible and retries only after a new trigger', async (t) => {
  const f = fixture(t),
    enqueue = f.host.enqueue.bind(f.host);
  f.task.status = 'completed';
  f.host.activeTask = null;
  f.task.updates.push(update('保留这条还没有执行的补充'));
  let attempts = 0;
  f.host.enqueue = async (...args) => {
    if (args[1]?.acceptedContinuation) {
      attempts++;
      throw Error('synthetic unavailable');
    }
    return enqueue(...args);
  };
  await assert.rejects(f.host.channelMessages.finish(f.task));
  await settle(f.host);
  assert.equal(attempts, 1);
  assert.equal(f.task.continuationRecovery, 'waiting');
  assert.match(f.task.continuationError, /unavailable/);
  assert.equal(f.task.updates[0].status, 'queued');
  await f.channel.receive('/queue 后续独立任务', route);
  await settle(f.host);
  assert.equal(attempts, 2);
});

test('restart preserves unsubmitted update content without replaying it or blocking the conversation', () => {
  const queued = {
    ...update('旧补充'),
    frontend: true,
    coordination: { phase: 'pending' },
    attachments: [{ id: 'synthetic-file' }],
  };
  const unknown = { ...update('已提交但回执不确定'), status: 'unknown' };
  const task = { status: 'completed', updates: [queued, unknown] };
  recoverPendingInputs(task);
  assert.equal(queued.status, 'interrupted');
  assert.equal(queued.coordination.phase, 'canceled');
  assert.equal(queued.text, '旧补充');
  assert.equal(queued.attachments.length, 1);
  assert.equal(unknown.status, 'unknown');
  assert.equal(task.continuationRecovery, 'interrupted');
});

test('a natural-language stop during an input question bypasses the model and never becomes an answer', async (t) => {
  const f = fixture(t);
  f.task.status = 'waiting_input';
  f.host.pendingAnswer = {
    taskId: f.task.id,
    status: 'waiting_input',
    answered: false,
    resolve: (v) => f.calls.answers.push(v),
    reject: () => {},
  };
  await f.channel.receive('先停一下', route);
  await settle(f.host);
  assert.deepEqual(f.calls.answers, []);
  assert.equal(f.calls.canceled, 1);
  assert.equal(f.task.status, 'stopping');
});

test('canceling an unstarted queued task reports an already-stopped state', async (t) => {
  const f = fixture(t);
  Object.assign(f.model, { api: 'openai-completions', baseUrl: 'http://fixture.invalid/v1' });
  f.task.status = 'queued';
  f.task.coordination = { phase: 'pending', revision: randomUUID() };
  f.host.activeTask = null;
  f.host.dialogue.generate = async () => {
    throw Error('a stop must bypass generation');
  };
  await f.channel.receive('先停一下', route);
  await settle(f.host);
  assert.equal(f.task.status, 'canceled');
  assert.match(f.calls.sent.at(-1), /已停止|Stopped/i);
  assert.doesNotMatch(f.calls.sent.at(-1), /正在停止|Stopping/i);
});

test('another task owning manual control does not mark a newly admitted conversation as paused', async (t) => {
  const f = fixture(t);
  f.host.manual = true;
  f.task.status = 'waiting_human';
  const other = {
    ...f.task,
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'desktop',
    channelId: null,
    origin: { kind: 'desktop' },
    status: 'queued',
    updates: [],
    coordination: { phase: 'pending' },
  };
  const context = dialogueContext(other, null, f.host);
  assert.equal(context.task.pausedForUser, false);
});

test('the default foreground network deadline follows the existing model transport policy', async (t) => {
  const f = fixture(t);
  assert.equal(f.host.dialogue.requestTimeout(f.model), modelRuntimePolicy(f.model).requestTimeoutMs);
  f.host.dialogue.timeoutMs = 0;
  assert.equal(f.host.dialogue.requestTimeout(f.model), 0, 'an explicit caller override is preserved');
});

test('failure reasons redact sensitive values and translate internal transport terminology', () => {
  const text = chatTaskResult({
    status: 'failed',
    result: '',
    error: 'Provider failed api_key=synthetic-only-key Bearer synthetic-only-bearer',
  });
  assert.doesNotMatch(text, /synthetic-only-key|synthetic-only-bearer/);
  const protocol = chatTaskResult({
    status: 'failed',
    result: 'Partial result',
    error: 'MCP transport synthetic internal details',
  });
  assert.match(protocol, /操作服务|operation.*service/i);
  assert.doesNotMatch(protocol, /MCP transport/);
});

test('an update file appears with its own steer rather than in both the initial prompt and the steer', async (t) => {
  const { DshRuntime } = await load('packages/host/src/runtime.mjs');
  const { AttachmentStore } = await load('packages/host/src/attachments.mjs');
  const f = fixture(t);
  const first = { id: 'synthetic-initial', name: 'initial.txt' },
    later = { id: 'synthetic-update', name: 'later.txt' };
  f.task.attachments = [first, later];
  f.task.updates = [{ ...update('使用后发的文件'), attachments: [later] }];
  const original = AttachmentStore.prototype.promptBlocks,
    inputs = [];
  AttachmentStore.prototype.promptBlocks = async function (task, text) {
    inputs.push(task.attachments.map((file) => file.id));
    return [{ type: 'text', text }];
  };
  const runtime = new DshRuntime({ dataDir: f.host.dataDir, readMemory: async () => '' });
  runtime.sessions = new Map([[f.task.sessionId, {}]]);
  runtime.harness = {
    client: {
      subscribeSessionTree: () => ({ async *[Symbol.asyncIterator]() {}, close() {} }),
      prompt: async () => {
        throw Error('captured initial input');
      },
    },
    close: async () => {},
  };
  try {
    await assert.rejects(runtime.run(f.task), /captured initial input/);
    runtime.activeRuns.set(f.task.id, { submit: async () => ({ messageId: 'synthetic-steer', read: true }) });
    await runtime.steer(f.task, '使用后发的文件', null, [later]);
  } finally {
    AttachmentStore.prototype.promptBlocks = original;
  }
  assert.deepEqual(inputs, [[first.id], [later.id]]);
  assert.equal(f.task.attachments.length, 2, 'file ownership is retained');
});

test('a timed-out terminal send stays uncertain even when its late provider acknowledgement arrives', async (t) => {
  const f = fixture(t),
    release = deferred();
  f.task.status = 'completed';
  f.task.result = '核验结束';
  f.host.activeTask = null;
  f.host.dialogue.sendTimeoutMs = 15;
  f.channel.sendText = async () => release.promise;
  f.host.dialogue.backgroundEnded(f.task);
  await f.host.dialogue.idle();
  const before = f.task.delivery;
  release.resolve();
  await delay(0);
  assert.equal(before, 'unknown');
  assert.equal(f.task.delivery, 'unknown');
  assert.equal(f.task.deliveryParts.text.status, 'unknown');
});

test('the terminal text settlement callback fires once regardless of later file processing', async (t) => {
  const f = fixture(t);
  f.task.status = 'completed';
  f.task.result = '核验结束';
  let settled = 0;
  await f.channel.deliver(f.task, { onTextSettled: () => settled++ });
  assert.equal(settled, 1);
  assert.equal(f.task.delivery, 'submitted');
});

test('startup reports a newly interrupted channel task after connection restoration without replaying work', async (t) => {
  const f = fixture(t),
    ready = deferred();
  f.task.status = 'interrupted';
  f.task.error = '上一次操作已中断';
  f.host.activeTask = null;
  f.host.channels.restore = async () => ready.promise;
  const restoring = f.host.restoreChannels([f.task]);
  await delay(0);
  assert.deepEqual(f.calls.sent, []);
  ready.resolve();
  await restoring;
  await f.host.dialogue.idle();
  assert.equal(f.calls.sent.length, 1);
  assert.match(f.calls.sent[0], /已中断/);
  assert.equal(f.task.delivery, 'submitted');
  assert.deepEqual(f.calls.inbox, []);
  assert.equal(f.host.state.tasks.length, 1);
});

test('a late connection restoration cannot send restart notices after the Host has closed', async (t) => {
  const f = fixture(t),
    ready = deferred();
  f.task.status = 'interrupted';
  f.host.channels.restore = async () => ready.promise;
  const restoring = f.host.restoreChannels([f.task]);
  f.host.closing = true;
  ready.resolve();
  await restoring;
  assert.deepEqual(f.calls.sent, []);
});
