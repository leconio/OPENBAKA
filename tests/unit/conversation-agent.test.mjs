import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { ConversationAgent, isStopRequest } from '../../packages/host/src/conversation-agent.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { beginIntervention } from '../../packages/host/src/task-intervention.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
function fixture(t, generate, options = {}) {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: path.resolve('.kaka/conversation-unit-' + randomUUID()),
    vault: { seal: async (v) => v, open: async (v) => v },
  });
  const model = {
    id: 'primary',
    model: 'primary-only',
    api: 'openai-completions',
    baseUrl: 'http://fixture.invalid/v1',
    contextWindow: 65536,
    maxTokens: 4096,
  };
  host.state = {
    settings: { aliases: {}, queueLimit: 20 },
    tasks: [],
    sessions: [],
    schedules: [],
    channelAccounts: {},
    models: [model],
    selectedModel: model.id,
  };
  host.persist = async () => {};
  host.memory = { search: async () => [] };
  host.log = () => {};
  host.changed = () => host.channelMessages.schedule();
  host.modelProfiles.resolve = async () => ({ model, key: '', headers: {} });
  host.dialogue = new ConversationAgent(host, { generate, debounceMs: 0, ...options });
  const calls = { started: [], steers: [], canceled: 0 };
  host.pump = async () => {
    if (host.activeTask || host.queuePaused) return;
    const task = [...host.state.tasks]
      .reverse()
      .find((task) => task.status === 'queued' && !task.queueEditing && !host.dialogue.blocked(task));
    if (!task) return;
    assert.ok(
      task.receipt.reply?.text || task.coordination?.fallback,
      'acceptance reply must precede background admission',
    );
    calls.started.push(task.id);
    task.status = 'running';
    task.acceptingUpdates = true;
    host.activeTask = task;
    host.taskAbort = new AbortController();
  };
  host.runtime = {
    steer: async (_task, text) => {
      calls.steers.push(text);
      return { messageId: randomUUID(), read: true };
    },
    cancel: async () => {
      calls.canceled++;
    },
  };
  t.after(() => host.dialogue.close());
  return { host, calls, model };
}
async function running(t, generate) {
  const f = fixture(t, generate);
  const task = {
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'desktop',
    status: 'running',
    prompt: '原来的只读任务',
    model: f.model,
    receipt: { text: '收到', mode: 'new' },
    updates: [],
    devices: { deviceIds: [] },
    attachments: [],
    steps: [],
    acceptingUpdates: true,
  };
  f.host.state.tasks.push(task);
  f.host.activeTask = task;
  f.host.taskAbort = new AbortController();
  return { ...f, task };
}
async function settled(host) {
  await host.dialogue.idle();
  await host.channelMessages.flush();
}

test('Store foreground requests require consent and revocation aborts an active decision', async (t) => {
  const entered = deferred();
  const f = fixture(t, async ({ signal, beforeRequest }) => {
    beforeRequest();
    entered.resolve(signal);
    await delay(30000, undefined, { signal });
  });
  f.host.distribution = { edition: 'microsoft-store', privacyRevision: 'fixture' };
  f.model.baseUrl = 'http://127.0.0.1:11434/v1';
  await assert.rejects(f.host.command('task.submit', { prompt: 'Synthetic prompt' }), /确认|Authorize/);
  assert.equal(f.host.state.tasks.length, 0);
  await f.host.dataSharing.accept(f.host.dataSharing.snapshot().token);
  const task = await f.host.command('task.submit', { prompt: 'Synthetic prompt' });
  const signal = await entered.promise;
  await f.host.dataSharing.revoke();
  await settled(f.host);
  assert.equal(signal.aborted, true);
  assert.equal(f.host.state.tasks.find(({ id }) => id === task.id).status, 'canceled');
  assert.equal(f.calls.started.length, 0);
});

test('an explicit automatic continuation resumes the same interruption and delivers its steer once', async (t) => {
  const f = await running(t, async ({ context }) => {
    assert.ok(context.allowedActions.includes('resume'));
    assert.equal(context.task.intervention.canResume, true);
    return { action: 'resume', text: '我来尝试自动解锁，再接着安装。' };
  });
  f.host.device.input.restoreAll = async () => {};
  f.host.mirror.releaseInput = async () => {};
  const waiting = f.host.waitForTaskUser(f.task, 'waiting_human', '需要验证');
  await delay(0);
  await f.host.steerTask({ id: f.task.id, text: '你亮屏后自动解锁' });
  await settled(f.host);
  const answer = await waiting;
  await f.host.channelMessages.flush();
  assert.match(answer, /人工未必完成/);
  assert.match(answer, /你亮屏后自动解锁/);
  assert.equal(f.host.manual, false);
  assert.equal(f.task.status, 'running');
  assert.equal(f.task.intervention.resolution, 'automatic');
  assert.equal(f.calls.started.length, 0);
  assert.equal(f.calls.steers.length, 0, 'the waiting tool carries this correction once');
  assert.equal(f.task.updates[0].deliveryVia, 'intervention');
});

test('a progress question while waiting for help answers without resuming the worker', async (t) => {
  const f = await running(t, async ({ context }) => {
    assert.equal(context.task.status, 'waiting_human');
    return { action: 'answer', text: '还没有结束，正在等你完成手机验证。' };
  });
  f.host.manual = true;
  f.task.status = 'waiting_human';
  f.task.question = '完成验证';
  beginIntervention(f.task, { kind: 'waiting_human', question: f.task.question });
  await f.host.steerTask({ id: f.task.id, text: '现在什么情况' });
  await settled(f.host);
  assert.equal(f.host.manual, true);
  assert.equal(f.task.status, 'waiting_human');
  assert.equal(f.calls.steers.length, 0);
  assert.match(f.task.updates[0].receipt.reply.text, /还没有结束/);
});

test('resuming a manual pause without a waiting tool injects the correction before opening the input gate', async (t) => {
  const f = await running(t, async () => ({ action: 'resume', text: '我会返回首页继续。' }));
  f.host.manual = true;
  f.task.status = 'waiting_human';
  beginIntervention(f.task, { kind: 'waiting_human', question: '手动接管' });
  f.host.device.input.restoreAll = async () => {};
  f.host.mirror.releaseInput = async () => {};
  const resumed = deferred();
  f.host.runtime.steer = async (_task, text) => {
    assert.equal(f.host.manual, true);
    assert.equal(f.task.status, 'waiting_human');
    f.calls.steers.push(text);
    return { messageId: 'before-resume', read: true };
  };
  f.host.resumeGate = {
    resolve: () => {
      assert.equal(f.calls.steers.length, 1);
      resumed.resolve();
    },
  };
  await f.host.steerTask({ id: f.task.id, text: '返回首页继续，不要再登录' });
  await resumed.promise;
  await settled(f.host);
  assert.equal(f.calls.steers.length, 1);
  assert.equal(f.task.updates[0].status, 'read');
  assert.equal(f.task.status, 'running');
});

test('a decision for an older interruption cannot resume a newer request', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async () => {
    entered.resolve();
    await release.promise;
    return { action: 'resume', text: '我来继续。' };
  });
  f.host.manual = true;
  f.task.status = 'waiting_human';
  beginIntervention(f.task, { kind: 'waiting_human', question: '旧请求' });
  await f.host.steerTask({ id: f.task.id, text: '你自动处理' });
  await entered.promise;
  const next = beginIntervention(f.task, { kind: 'waiting_human', question: '新请求' });
  release.resolve();
  await settled(f.host);
  assert.equal(f.host.manual, true);
  assert.equal(f.task.intervention, next);
  assert.equal(next.status, 'waiting');
  assert.equal(f.calls.steers.length, 0);
});

test('ordinary conversation completes in the foreground without a worker run', async (t) => {
  const f = fixture(t, async () => ({ action: 'answer', text: '你好，接着聊。' }));
  const accepted = await f.host.enqueue({ prompt: '你好' });
  await settled(f.host);
  const task = f.host.state.tasks.find((row) => row.id === accepted.id);
  assert.equal(task.status, 'completed');
  assert.equal(task.executionMode, 'conversation');
  assert.equal(task.result, '你好，接着聊。');
  assert.equal(task.receipt.hidden, true);
  assert.equal(f.calls.started.length, 0);
});

test('an actual operation waits for the foreground decision and a persisted acceptance reply', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = fixture(t, async () => {
    entered.resolve();
    await release.promise;
    return { action: 'execute', text: '我先核对输入文件，再生成报告。' };
  });
  await f.host.enqueue({ prompt: '核对输入文件并生成报告' });
  await entered.promise;
  assert.equal(f.calls.started.length, 0);
  release.resolve();
  await settled(f.host);
  assert.equal(f.calls.started.length, 1);
});

test('a progress question does not enter or interrupt the executor inbox', async (t) => {
  const f = await running(t, async () => ({ action: 'answer', text: '还在检查输入文件。' }));
  const update = await f.host.steerTask({ id: f.task.id, text: '现在做到哪一步了？' });
  await settled(f.host);
  assert.equal(update.status, 'responded');
  assert.equal(update.receipt.reply.text, '还在检查输入文件。');
  assert.deepEqual(f.calls.steers, []);
  assert.equal(f.calls.canceled, 0);
});

test('changed requirements steer the existing executor exactly once', async (t) => {
  const f = await running(t, async () => ({ action: 'steer', text: '我会按新的报告名称继续。' }));
  const update = await f.host.steerTask({ id: f.task.id, text: '报告改叫 audit-zh.json' });
  await settled(f.host);
  assert.equal(update.status, 'read');
  assert.deepEqual(f.calls.steers, ['报告改叫 audit-zh.json']);
  assert.equal(f.host.state.tasks.length, 1);
});

test('a burst retains every instruction in order rather than canceling an unforwarded message', async (t) => {
  const f = await running(t, async () => ({ action: 'steer', text: '明白。' }));
  await f.host.steerTask({ id: f.task.id, text: '只检查文件，不写报告' });
  await f.host.steerTask({ id: f.task.id, text: '更正，可以写一份 JSON 报告' });
  await settled(f.host);
  assert.deepEqual(f.calls.steers, ['只检查文件，不写报告', '更正，可以写一份 JSON 报告']);
});

test('a correction accepted at the completion boundary becomes one same-session continuation', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async () => {
    entered.resolve();
    await release.promise;
    return { action: 'steer', text: '接着补上这项。' };
  });
  await f.host.steerTask({ id: f.task.id, text: '报告还要加上校验码' });
  await entered.promise;
  f.task.status = 'completed';
  f.host.activeTask = null;
  release.resolve();
  await settled(f.host);
  const continuation = f.host.state.tasks.find((task) => task !== f.task);
  assert.ok(continuation);
  assert.equal(continuation.sessionId, f.task.sessionId);
  assert.equal(continuation.prompt, '报告还要加上校验码');
  assert.equal(f.task.updates.length, 0);
  assert.deepEqual(f.calls.steers, []);
  assert.equal(f.host.state.tasks.length, 2);
});

test('a status answer is refreshed if the worker finishes while the foreground model is responding', async (t) => {
  const entered = deferred(),
    release = deferred();
  let attempts = 0;
  const f = await running(t, async ({ context }) => {
    if (++attempts === 1) {
      entered.resolve();
      await release.promise;
    }
    return {
      action: 'answer',
      text: context.task.status === 'completed' ? context.task.latestReply : '还在处理',
    };
  });
  const update = await f.host.steerTask({ id: f.task.id, text: '现在怎样了？' });
  await entered.promise;
  f.task.status = 'completed';
  f.task.result = '报告已经生成，校验通过。';
  release.resolve();
  await settled(f.host);
  assert.equal(attempts, 2);
  assert.equal(update.receipt.reply.text, f.task.result);
  assert.deepEqual(f.calls.steers, []);
});

test('foreground failure delegates the original correction once with an explicit unclassified handoff', async (t) => {
  const f = await running(t, async () => {
    throw Error('provider unavailable');
  });
  const update = await f.host.steerTask({ id: f.task.id, text: '把报告改为中文' });
  await settled(f.host);
  assert.equal(update.coordination.phase, 'ready');
  assert.equal(update.coordination.fallback, true);
  assert.equal(update.conversationHandoff.delegatedUnclassified, true);
  assert.equal(update.status, 'read');
  assert.deepEqual(f.calls.steers, ['把报告改为中文']);
});

test('an explicit stop bypasses the model and cancels the existing worker', async (t) => {
  const f = await running(t, async () => {
    throw Error('must not call the model');
  });
  const update = await f.host.steerTask({ id: f.task.id, text: '先停一下' });
  await f.host.dialogue.respond(f.task, update);
  assert.equal(update.coordination.action, 'stop');
  assert.equal(f.calls.canceled, 1);
  assert.deepEqual(f.calls.steers, []);
  assert.equal(f.task.status, 'stopping');
  for (const text of ['不要停止', '停在哪一步了？', '做完再停止']) assert.equal(isStopRequest(text), false);
});

test('an unsuccessful durable commit neither executes work nor publishes a fabricated answer', async (t) => {
  const f = await running(t, async () => ({ action: 'steer', text: '准备修改报告。' }));
  const update = await f.host.steerTask({ id: f.task.id, text: '再加一列' });
  f.host.persist = async () => {
    throw Error('disk full');
  };
  await settled(f.host);
  assert.deepEqual(f.calls.steers, []);
  assert.equal(update.receipt.reply, undefined);
  assert.equal(f.host.queueNeedsReview, true);
  assert.equal(update.coordination.phase, 'pending');
});

test('a requirement accepted during foreground planning is settled before the background job starts', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = fixture(t, async ({ context }) => {
    if (context.allowedActions.includes('execute')) {
      entered.resolve();
      await release.promise;
      return { action: 'execute', text: '我先读取输入。' };
    }
    assert.equal(f.calls.started.length, 0);
    return { action: 'steer', text: '按新的名称生成报告。' };
  });
  const accepted = await f.host.enqueue({ prompt: '生成审计报告' });
  await entered.promise;
  await f.host.steerTask({ id: accepted.id, text: '先别开始，报告名称改成 audit-zh.json' });
  release.resolve();
  await settled(f.host);
  assert.equal(f.calls.started.length, 1);
  assert.deepEqual(f.calls.steers, ['先别开始，报告名称改成 audit-zh.json']);
});

test('canceling a queue edit replans the accepted message without admitting stale work', async (t) => {
  const entered = deferred(),
    release = deferred();
  let plans = 0;
  const f = fixture(t, async () => {
    if (++plans === 1) {
      entered.resolve();
      await release.promise;
    }
    return { action: 'execute', text: '我会核对输入后生成报告。' };
  });
  const accepted = await f.host.enqueue({ prompt: '生成审计报告' });
  await entered.promise;
  await f.host.queuedMessages.editing({ id: accepted.id, editing: true });
  release.resolve();
  await settled(f.host);
  assert.equal(f.calls.started.length, 0);
  await f.host.queuedMessages.editing({ id: accepted.id, editing: false });
  await settled(f.host);
  assert.equal(plans, 2);
  assert.equal(f.calls.started.length, 1);
});

test('an explicitly queued message remains delegated instead of being answered ahead of the active job', async (t) => {
  const f = await running(t, async ({ context }) => {
    assert.deepEqual(context.allowedActions, ['execute']);
    return { action: 'execute', text: '这项会在当前工作结束后接着处理。' };
  });
  const accepted = await f.host.command('task.submit', {
    prompt: '稍后解释审计报告',
    sessionId: f.task.sessionId,
    executionIntent: 'queued',
  });
  await settled(f.host);
  const queued = f.host.state.tasks.find((task) => task.id === accepted.id);
  assert.equal(queued.coordination.force, 'execute');
  assert.equal(queued.status, 'queued');
  assert.equal(f.calls.started.length, 0);
  f.task.status = 'completed';
  f.host.activeTask = null;
  await f.host.pump();
  assert.deepEqual(f.calls.started, [queued.id]);
});

test('editing an explicitly queued request preserves its execution contract', async (t) => {
  const entered = deferred(),
    release = deferred();
  let plans = 0;
  const f = fixture(t, async ({ context }) => {
    assert.deepEqual(context.allowedActions, ['execute']);
    if (++plans === 1) {
      entered.resolve();
      await release.promise;
    }
    return { action: 'execute', text: '按修改后的要求排队处理。' };
  });
  const accepted = await f.host.enqueue({ prompt: '稍后解释报告', forceExecution: true });
  await entered.promise;
  await f.host.queuedMessages.edit({ id: accepted.id, text: '稍后解释中文报告' });
  release.resolve();
  await settled(f.host);
  const task = f.host.state.tasks.find((task) => task.id === accepted.id);
  assert.equal(task.coordination.force, 'execute');
  assert.equal(task.prompt, '稍后解释中文报告');
  assert.equal(plans, 2);
  assert.equal(f.calls.started.length, 1);
});

test('an agreed foreground plan reaches the actual DSH input without rewriting the user message', async (t) => {
  const filename = 'reports/agreed-forecast.json';
  const f = fixture(t, async ({ context }) =>
    context.message === '按你刚才的方案执行'
      ? { action: 'execute', text: '按约定方案生成报告。' }
      : { action: 'answer', text: `保存为 ${filename}，字段只保留 week 和 amount。` },
  );
  const first = await f.host.enqueue({ prompt: '先设计报表的文件名和字段，暂时不要操作文件' });
  await settled(f.host);
  const accepted = await f.host.enqueue({ prompt: '按你刚才的方案执行', sessionId: first.sessionId });
  await settled(f.host);
  const task = f.host.state.tasks.find((row) => row.id === accepted.id);
  assert.equal(task.prompt, '按你刚才的方案执行');
  let blocks;
  const runtime = new DshRuntime({ readMemory: async () => '' });
  runtime.sessions = new Map([[task.sessionId, {}]]);
  runtime.harness = {
    client: {
      subscribeSessionTree: () => ({ async *[Symbol.asyncIterator]() {}, close() {} }),
      prompt: async (_session, input) => {
        blocks = input;
        throw Error('captured-input');
      },
    },
    close: async () => {},
  };
  await assert.rejects(runtime.run(task), /captured-input/);
  assert.match(JSON.stringify(blocks), /agreed-forecast\.json/);
  assert.match(JSON.stringify(blocks), /week.*amount/);
});

test('a steer referring to a foreground answer carries that exchange into the native inbox', async (t) => {
  const f = await running(t, async ({ context }) =>
    context.message === '报告推荐什么字段？'
      ? { action: 'answer', text: '建议使用 checksum 和 byteCount。' }
      : { action: 'steer', text: '采用刚才的两个字段。' },
  );
  await f.host.steerTask({ id: f.task.id, text: '报告推荐什么字段？' });
  await settled(f.host);
  let handoff;
  f.host.runtime.steer = async (_task, _text, _screen, _files, context) => {
    handoff = context;
    return { messageId: 'native-message', read: true };
  };
  await f.host.steerTask({ id: f.task.id, text: '就按你说的字段改报告' });
  await settled(f.host);
  assert.match(JSON.stringify(handoff), /checksum.*byteCount/);
});

test('a closing correction settles and starts its continuation before a dependent queued job', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async ({ context }) => {
    if (context.allowedActions.includes('steer')) {
      entered.resolve();
      await release.promise;
      return { action: 'steer', text: '先补上校验码。' };
    }
    return { action: 'execute', text: '之后读取修正后的报告。' };
  });
  f.task.coordination = { phase: 'ready', action: 'execute' };
  const queued = await f.host.enqueue({
    prompt: '读取刚完成的报告',
    sessionId: f.task.sessionId,
    forceExecution: true,
  });
  await settled(f.host);
  await f.host.steerTask({ id: f.task.id, text: '报告补上校验码后再供后续任务读取' });
  await entered.promise;
  f.task.status = 'completed';
  await f.host.channelMessages.finish(f.task);
  f.host.activeTask = null;
  await f.host.pump();
  assert.deepEqual(f.calls.started, []);
  release.resolve();
  await settled(f.host);
  const continuation = f.host.state.tasks.find((row) => row !== f.task && row.id !== queued.id);
  assert.ok(continuation);
  assert.deepEqual(f.calls.started, [continuation.id]);
  assert.equal(f.host.state.tasks.find((row) => row.id === queued.id).status, 'queued');
});

test('a closing progress answer releases the next job after it is durably answered', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async ({ context }) => {
    if (context.allowedActions.includes('answer')) {
      entered.resolve();
      await release.promise;
      return { action: 'answer', text: '报告已完成。' };
    }
    return { action: 'execute', text: '接着核验。' };
  });
  f.task.coordination = { phase: 'ready', action: 'execute' };
  const queued = await f.host.enqueue({
    prompt: '后续核验',
    sessionId: f.task.sessionId,
    forceExecution: true,
  });
  await settled(f.host);
  await f.host.steerTask({ id: f.task.id, text: '现在进度如何？' });
  await entered.promise;
  f.task.status = 'completed';
  f.host.activeTask = null;
  await f.host.pump();
  assert.deepEqual(f.calls.started, []);
  release.resolve();
  await settled(f.host);
  assert.deepEqual(f.calls.started, [queued.id]);
});

test('the full accepted 10000-character message reaches routing including its last instruction', async (t) => {
  const tail = '最后：创建 reports/required-tail.json';
  const prompt = '说明'.repeat(4980) + tail;
  const f = fixture(t, async ({ context }) => {
    assert.equal(context.message, prompt);
    return { action: 'execute', text: '创建末尾要求的文件。' };
  });
  assert.ok(prompt.length <= 10000);
  const accepted = await f.host.enqueue({ prompt });
  await settled(f.host);
  const task = f.host.state.tasks.find((row) => row.id === accepted.id);
  assert.equal(task.coordination.fallback, undefined);
  assert.deepEqual(f.calls.started, [task.id]);
});

test('a slow memory search fails open without occupying the foreground beyond its budget', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = fixture(
    t,
    async ({ context }) => {
      assert.equal(context.memoryUnavailable, true);
      return { action: 'answer', text: '当前记忆读取较慢，我先回答这条消息。' };
    },
    { timeoutMs: 400, memoryTimeoutMs: 15 },
  );
  f.host.memory.search = async () => {
    entered.resolve();
    return release.promise;
  };
  const accepted = await f.host.enqueue({ prompt: '你好' });
  await entered.promise;
  await delay(60);
  await f.host.dialogue.idle({ deliveries: false });
  const task = f.host.state.tasks.find((row) => row.id === accepted.id);
  assert.equal(task.status, 'completed');
  assert.equal(task.coordination.fallback, undefined);
  assert.equal(f.host.dialogue.active, 0);
  release.resolve([]);
});

test('a model that ignores cancellation cannot retain a foreground lane or commit a late decision', async (t) => {
  const release = deferred();
  const f = fixture(t, async () => release.promise, { timeoutMs: 15 });
  const accepted = await f.host.enqueue({ prompt: '生成报告' });
  await delay(60);
  await settled(f.host);
  const task = f.host.state.tasks.find((row) => row.id === accepted.id);
  assert.equal(task.coordination.phase, 'ready');
  assert.equal(task.coordination.fallback, true);
  assert.equal(task.status, 'running');
  assert.deepEqual(f.calls.started, [task.id]);
  release.resolve({ action: 'answer', text: '过期回答' });
  await delay(0);
  assert.equal(task.receipt.reply.action, 'delegated');
});

test('a slow channel send cannot delay classification or duplicate an uncertain send', async (t) => {
  const sendEntered = deferred(),
    release = deferred();
  const f = await running(t, async ({ context }) => ({
    action: context.message.includes('进度') ? 'answer' : 'steer',
    text: '具体回复。',
  }));
  f.task.source = 'telegram';
  f.task.channelId = 'telegram';
  f.task.origin = { accountId: 'test-account', conversationId: 'test-peer' };
  f.host.dialogue.sendTimeoutMs = 15;
  let attempts = 0;
  f.host.channels = {
    assertActive() {},
    forTask: () => ({
      sendText: async () => {
        if (++attempts === 1) {
          sendEntered.resolve();
          await release.promise;
        }
      },
    }),
  };
  const first = await f.host.steerTask({ id: f.task.id, text: '现在进度如何？' });
  await sendEntered.promise;
  const changed = await f.host.steerTask({ id: f.task.id, text: '报告改为中文' });
  await f.host.dialogue.idle({ deliveries: false });
  await f.host.channelMessages.flush();
  assert.equal(changed.coordination.action, 'steer');
  assert.deepEqual(f.calls.steers, ['报告改为中文']);
  await delay(40);
  await settled(f.host);
  assert.equal(first.receipt.reply.delivery, 'unknown');
  assert.equal(changed.receipt.reply.delivery, 'sent');
  release.resolve();
  await delay(0);
  assert.equal(first.receipt.reply.delivery, 'unknown');
  assert.equal(attempts, 2);
});

test('failure to save the acceptance reply pauses admission after the decision commit', async (t) => {
  const f = fixture(t, async () => ({ action: 'execute', text: '开始生成报告。' }));
  let saves = 0;
  f.host.persist = async () => {
    if (++saves === 3) throw Error('disk full saving reply');
  };
  await f.host.enqueue({ prompt: '生成报告' });
  await settled(f.host);
  assert.equal(f.host.queueNeedsReview, true);
  assert.deepEqual(f.calls.started, []);
});

test('a concurrent pump cannot start work before the acceptance reply finishes saving', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = fixture(t, async () => ({ action: 'execute', text: '开始核对报告。' }));
  let saves = 0;
  f.host.persist = async () => {
    if (++saves === 3) {
      entered.resolve();
      await release.promise;
    }
  };
  await f.host.enqueue({ prompt: '核对报告' });
  await entered.promise;
  await f.host.pump();
  const premature = [...f.calls.started];
  release.resolve();
  await settled(f.host);
  assert.deepEqual(premature, []);
  assert.equal(f.calls.started.length, 1);
});

test('a correction cannot enter the worker before its foreground reply finishes saving', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async () => ({ action: 'steer', text: '按新字段整理。' }));
  let held = false;
  f.host.persist = async () => {
    if (!held && f.task.updates[0]?.receipt?.reply) {
      held = true;
      entered.resolve();
      await release.promise;
    }
  };
  await f.host.steerTask({ id: f.task.id, text: '增加 checksum 字段' });
  await entered.promise;
  const flushing = f.host.channelMessages.flush();
  await delay(0);
  const premature = [...f.calls.steers];
  release.resolve();
  await flushing;
  await settled(f.host);
  assert.deepEqual(premature, []);
  assert.deepEqual(f.calls.steers, ['增加 checksum 字段']);
});

test('stopping during a decision save does not turn successful persistence into a global queue failure', async (t) => {
  const entered = deferred(),
    release = deferred();
  const f = await running(t, async () => ({ action: 'steer', text: '增加一列。' }));
  let saves = 0;
  f.host.persist = async () => {
    if (++saves === 2) {
      entered.resolve();
      await release.promise;
    }
  };
  const update = await f.host.steerTask({ id: f.task.id, text: '增加 checksum' });
  await entered.promise;
  await f.host.stopTask(f.task.id);
  release.resolve();
  await settled(f.host);
  assert.notEqual(f.host.queuePaused, true);
  assert.notEqual(f.host.queueNeedsReview, true);
  assert.equal(update.receipt.reply, undefined);
  assert.deepEqual(f.calls.steers, []);
});

test('a progress answer is refreshed when the worker enters a human pause while the model responds', async (t) => {
  const entered = deferred(),
    release = deferred();
  let attempts = 0;
  const f = await running(t, async ({ context }) => {
    if (++attempts === 1) {
      entered.resolve();
      await release.promise;
    }
    return {
      action: 'answer',
      text: context.task.status === 'waiting_human' ? '还没结束，正在等你完成登录验证。' : '还在自动处理。',
    };
  });
  const update = await f.host.steerTask({ id: f.task.id, text: '现在怎么样了？' });
  await entered.promise;
  f.host.manual = true;
  f.task.status = 'waiting_human';
  f.task.question = '需要在另一台手机确认登录';
  beginIntervention(f.task, { kind: 'waiting_human', question: f.task.question });
  release.resolve();
  await settled(f.host);
  assert.equal(attempts, 2);
  assert.match(update.receipt.reply.text, /正在等你/);
  assert.equal(f.host.manual, true);
  assert.deepEqual(f.calls.steers, []);
});

test('a slow memory read cannot leave the first model snapshot at the previous lifecycle state', async (t) => {
  const entered = deferred(),
    release = deferred();
  let observed;
  const f = await running(t, async ({ context }) => {
    observed = context.task;
    return { action: 'answer', text: '正在等登录验证。' };
  });
  f.host.memory.search = async () => {
    entered.resolve();
    await release.promise;
    return [];
  };
  await f.host.steerTask({ id: f.task.id, text: '现在什么情况？' });
  await entered.promise;
  f.host.manual = true;
  f.task.status = 'waiting_human';
  f.task.question = '请确认登录';
  beginIntervention(f.task, { kind: 'waiting_human', question: f.task.question });
  release.resolve();
  await settled(f.host);
  assert.equal(observed.status, 'waiting_human');
  assert.equal(observed.pausedForUser, true);
});

test('a follow-up explanation receives the actual error of the failed preceding task', async (t) => {
  let history, admitted;
  const f = await running(t, async ({ context }) => {
    history = context.conversation;
    admitted = context.task.executionAdmitted;
    return { action: 'answer', text: '上轮请求超时，文件没有写完。' };
  });
  f.task.status = 'failed';
  f.task.result = '我先读取文件。';
  f.task.error = 'Provider request timed out before writing report';
  f.host.activeTask = null;
  await f.host.enqueue({ prompt: '刚才为什么失败？', sessionId: f.task.sessionId });
  await settled(f.host);
  assert.equal(history.at(-1).error, f.task.error);
  assert.equal(admitted, false, 'a question about old work has not admitted new execution');
});

test('an explicit transport rejection is a failed foreground delivery rather than an uncertain one', async (t) => {
  const f = await running(t, async () => ({ action: 'answer', text: '仍在检查报告。' }));
  f.task.source = 'telegram';
  f.task.channelId = 'telegram';
  f.task.origin = { accountId: 'test-account', conversationId: 'test-peer' };
  f.host.channels = {
    assertActive() {},
    forTask: () => ({
      sendText: async () => {
        throw Object.assign(Error('peer unavailable'), { submissionStatus: 'not-submitted' });
      },
    }),
  };
  const update = await f.host.steerTask({ id: f.task.id, text: '现在进度？' });
  await settled(f.host);
  assert.equal(update.receipt.reply.delivery, 'failed');
});

test('an APK on the original task does not force an unrelated progress question into the worker', async (t) => {
  const f = await running(t, async ({ context }) => {
    assert.ok(context.allowedActions.includes('answer'));
    return { action: 'answer', text: '下载已结束，安装结果还未确认。' };
  });
  f.task.apk = { id: 'synthetic-installer' };
  const update = await f.host.steerTask({ id: f.task.id, text: '现在什么情况？' });
  await settled(f.host);
  assert.equal(update.coordination.action, 'answer');
  assert.deepEqual(f.calls.steers, []);
});

test('terminal text follows previous replies while result-file upload leaves the next reply free', async (t) => {
  const sending = deferred(),
    release = deferred(),
    fileRelease = deferred();
  const events = [];
  const f = await running(t, async ({ context }) => ({
    action: context.allowedActions.includes('execute') ? 'execute' : 'answer',
    text: context.allowedActions.includes('execute') ? '后续任务开始核验。' : '仍在核验。',
  }));
  f.task.source = 'telegram';
  f.task.channelId = 'telegram';
  f.task.origin = { accountId: 'synthetic-account', conversationId: 'synthetic-peer' };
  const channel = {
    sendText: async (_route, text) => {
      if (text === '仍在核验。') {
        sending.resolve();
        await release.promise;
      }
      events.push(text);
    },
    deliver: async (task, { sendText, onTextSettled } = {}) => {
      await (sendText || channel.sendText)(task.route, '上一轮核验结束。');
      onTextSettled?.();
      await fileRelease.promise;
    },
  };
  f.host.channels = { assertActive() {}, forTask: () => channel };
  await f.host.steerTask({ id: f.task.id, text: '现在进度？' });
  await sending.promise;
  f.task.status = 'completed';
  f.host.activeTask = null;
  f.host.dialogue.backgroundEnded(f.task);
  await delay(0);
  const premature = [...events];
  const next = {
    ...f.task,
    id: randomUUID(),
    status: 'queued',
    prompt: '后续核验',
    receipt: { mode: 'new' },
    updates: [],
    attachments: [],
    result: '',
  };
  f.host.state.tasks.unshift(next);
  f.host.dialogue.prepare(next);
  void f.host.dialogue.respond(next);
  release.resolve();
  await f.host.dialogue.idle({ deliveries: false });
  await delay(20);
  const beforeFiles = [...events];
  fileRelease.resolve();
  await settled(f.host);
  assert.deepEqual(premature, []);
  assert.deepEqual(beforeFiles, ['仍在核验。', '上一轮核验结束。', '后续任务开始核验。']);
});

test('a terminal save failure sends a factual notice without claiming durable delivery', async (t) => {
  const f = await running(t, async () => ({ action: 'answer', text: 'unused' })),
    sent = [];
  f.task.source = 'telegram';
  f.task.channelId = 'telegram';
  f.task.status = 'completed';
  f.host.persist = async () => {
    throw Error('synthetic disk full');
  };
  f.host.channels = {
    assertActive() {},
    forTask: () => ({
      sendText: async (_route, text) => sent.push(text),
      deliver: async () => {
        throw Error('must not attempt normal durable delivery');
      },
    }),
  };
  f.host.dialogue.backgroundEnded(f.task, { persisted: false });
  await f.host.dialogue.idle();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /保存失败|could not be saved/);
  assert.equal(f.task.delivery, 'unknown');
});

for (const phase of ['starting', 'selecting_devices', 'initial-prompt'])
  test(`a desktop correction during ${phase} remains on its original task until the inbox is open`, async (t) => {
    const f = await running(t, async () => ({ action: 'steer', text: '按新的文件名继续。' }));
    f.task.status = phase === 'initial-prompt' ? 'running' : phase;
    f.task.acceptingUpdates = false;
    f.task.updatePhase = phase === 'initial-prompt' ? 'starting' : 'preparing';
    const update = await f.host.steerTask({ id: f.task.id, text: '改成 startup-report.json' });
    await settled(f.host);
    assert.equal(update.status, 'queued');
    assert.equal(f.host.state.tasks.length, 1);
    assert.deepEqual(f.calls.steers, []);
    f.task.status = 'running';
    f.task.updatePhase = 'open';
    f.task.acceptingUpdates = true;
    await f.host.channelMessages.flush();
    assert.deepEqual(f.calls.steers, ['改成 startup-report.json']);
    assert.equal(update.status, 'read');
  });
