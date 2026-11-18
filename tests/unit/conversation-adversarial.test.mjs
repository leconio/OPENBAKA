import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { ConversationAgent } from '../../packages/host/src/conversation-agent.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};
function fixture(t, generate, options = {}) {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: path.resolve('.kaka/adversarial-unit-' + randomUUID()),
    vault: { seal: async (v) => v, open: async (v) => v },
  });
  const model = {
    id: 'unit',
    api: 'openai-completions',
    model: 'synthetic-unit',
    baseUrl: 'http://fixture.invalid/v1',
    tools: true,
  };
  host.state = {
    settings: { aliases: {}, queueLimit: 100 },
    tasks: [],
    sessions: [],
    models: [model],
    selectedModel: model.id,
    channelAccounts: {},
    schedules: [],
  };
  host.persist = async () => {};
  host.log = () => {};
  host.memory = { search: async () => [] };
  host.changed = () => host.channelMessages.schedule();
  host.modelProfiles.resolve = async () => ({ model, key: '', headers: {} });
  host.dialogue = new ConversationAgent(host, { generate, debounceMs: 0, timeoutMs: 1000, ...options });
  const calls = { inbox: [], canceled: 0, admitted: [] };
  host.runtime = {
    steer: async (_task, text) => {
      calls.inbox.push(text);
      return { messageId: randomUUID(), read: true };
    },
    cancel: async () => {
      calls.canceled++;
    },
  };
  host.pump = async () => {
    if (host.activeTask || host.queuePaused) return;
    const next = [...host.state.tasks]
      .reverse()
      .find((row) => row.status === 'queued' && !host.dialogue.blocked(row));
    if (next) {
      calls.admitted.push(next.id);
      next.status = 'running';
      next.acceptingUpdates = true;
      host.activeTask = next;
      host.taskAbort = new AbortController();
    }
  };
  const task = {
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'desktop',
    status: 'running',
    prompt: '只读检查输入',
    model,
    receipt: { text: '收到', mode: 'new' },
    updates: [],
    devices: { deviceIds: [] },
    attachments: [],
    steps: [],
    acceptingUpdates: true,
  };
  host.state.tasks.push(task);
  host.activeTask = task;
  host.taskAbort = new AbortController();
  t.after(() => host.dialogue.close());
  const settle = async () => {
    await host.dialogue.idle();
    await host.channelMessages.flush();
  };
  return { host, task, calls, model, settle };
}

test('fifty mixed questions and corrections preserve all correction order without forwarding questions', async (t) => {
  const f = fixture(t, async ({ context }) => ({
    action: context.message.startsWith('追问') ? 'answer' : 'steer',
    text: '已理解这条具体消息。',
  }));
  const texts = Array.from({ length: 50 }, (_, i) => (i % 3 === 0 ? '追问进度 ' : '更正字段 ') + i);
  await Promise.all(texts.map((text) => f.host.steerTask({ id: f.task.id, text })));
  await f.settle();
  assert.deepEqual(
    f.calls.inbox,
    texts.filter((text) => !text.startsWith('追问')),
  );
  assert.equal(f.task.updates.length, 50);
  assert.ok(f.task.updates.every((u) => ['read', 'responded'].includes(u.status)));
  assert.equal(f.calls.canceled, 0);
});

test('twenty concurrent retries of a steer whose save is pending deliver one inbox message', async (t) => {
  const f = fixture(t, async () => ({ action: 'steer', text: '按这个名称继续。' }));
  const gate = deferred();
  let hold = true;
  f.host.persist = async () => {
    if (hold) {
      hold = false;
      await gate.promise;
    }
  };
  const args = { id: f.task.id, text: '报告改叫 audit.json', requestId: randomUUID() };
  const first = f.host.steerTask(args);
  const repeats = Array.from({ length: 20 }, () => f.host.steerTask(args));
  gate.resolve();
  await Promise.all([first, ...repeats]);
  await f.settle();
  assert.equal(f.task.updates.length, 1);
  assert.deepEqual(f.calls.inbox, [args.text]);
});

test('a 10000-character correction preserves the final prohibition through the foreground and inbox', async (t) => {
  let seen;
  const f = fixture(t, async ({ context }) => {
    seen = context.message;
    return { action: 'steer', text: '保留最后的限制。' };
  });
  const suffix = '最终限制：禁止上传、删除或启动任何应用。';
  const text = '中'.repeat(10000 - suffix.length) + suffix;
  await f.host.steerTask({ id: f.task.id, text });
  await f.settle();
  assert.equal(seen, text);
  assert.deepEqual(f.calls.inbox, [text]);
});

test('a correction beyond the old character cap is preserved through foreground and worker', async (t) => {
  let generated = 0,
    persisted = 0;
  const f = fixture(t, async () => {
    generated++;
    return { action: 'steer', text: 'unused' };
  });
  f.host.persist = async () => {
    persisted++;
  };
  const text = '中'.repeat(20000) + '最后要求：只保存草稿，不发送。';
  await f.host.steerTask({ id: f.task.id, text });
  await f.settle();
  assert.equal(f.task.updates.length, 1);
  assert.equal(generated, 1);
  assert.ok(persisted > 0);
  assert.deepEqual(f.calls.inbox, [text]);
});

test('stop bypasses four saturated foreground lanes and late actual decisions cannot revive its correction', async (t) => {
  const gate = deferred();
  let entered = 0;
  const f = fixture(t, async () => {
    entered++;
    await gate.promise;
    return { action: 'steer', text: 'late' };
  });
  const tasks = [f.task];
  for (let i = 0; i < 3; i++) {
    const task = { ...f.task, id: randomUUID(), sessionId: randomUUID(), updates: [], steps: [] };
    f.host.state.tasks.push(task);
    tasks.push(task);
  }
  const updates = tasks.map((task) => ({
    id: randomUUID(),
    requestId: randomUUID(),
    text: '更正报告 ' + task.id,
    receipt: { mode: 'steer', text: '收到' },
    status: 'queued',
  }));
  for (const [i, task] of tasks.entries()) {
    task.updates.push(updates[i]);
    f.host.dialogue.prepare(task, updates[i]);
    void f.host.dialogue.respond(task, updates[i]);
  }
  while (entered < 4) await delay(1);
  const before = Date.now();
  const stop = await f.host.steerTask({ id: f.task.id, text: '停止任务' });
  await f.host.dialogue.respond(f.task, stop);
  assert.ok(Date.now() - before < 300);
  assert.equal(f.calls.canceled, 1);
  assert.equal(entered, 4);
  gate.resolve();
  await f.settle();
  assert.ok(!f.calls.inbox.includes(updates[0].text));
  assert.equal(updates[0].receipt.reply, undefined);
});

test('a model-profile resolver that ignores abort releases the same conversation lane after its deadline', async (t) => {
  const f = fixture(t, async () => ({ action: 'steer', text: '后续正常处理。' }), { timeoutMs: 25 });
  const original = f.host.modelProfiles.resolve;
  let first = true;
  f.host.modelProfiles.resolve = (...args) =>
    first ? ((first = false), new Promise(() => {})) : original(...args);
  const a = await f.host.steerTask({ id: f.task.id, text: '第一条更正' });
  const b = await f.host.steerTask({ id: f.task.id, text: '第二条更正' });
  await f.settle();
  assert.equal(a.coordination.phase, 'ready');
  assert.equal(a.coordination.fallback, true);
  assert.equal(a.status, 'read');
  assert.equal(b.receipt.reply.text, '后续正常处理。');
  assert.deepEqual(f.calls.inbox, ['第一条更正', '第二条更正']);
});

test('a replacement revision fences a late old classification on the very same receipt', async (t) => {
  const gate = deferred(),
    started = deferred();
  let attempts = 0;
  const f = fixture(t, async () => {
    if (++attempts === 1) {
      started.resolve();
      await gate.promise;
      return { action: 'steer', text: '旧要求' };
    }
    return { action: 'steer', text: '新要求' };
  });
  const u = await f.host.steerTask({ id: f.task.id, text: '新报告名' });
  await started.promise;
  f.host.dialogue.prepare(f.task, u);
  void f.host.dialogue.respond(f.task, u);
  gate.resolve();
  await f.settle();
  assert.equal(u.receipt.reply.text, '新要求');
  assert.deepEqual(f.calls.inbox, ['新报告名']);
});

test('two independent conversations continue while another conversation has a non-aborting hung model', async (t) => {
  const f = fixture(
    t,
    async ({ context }) =>
      context.message === '挂起的更正'
        ? new Promise(() => {})
        : { action: 'answer', text: '独立会话正常回答。' },
    { timeoutMs: 60 },
  );
  await f.host.steerTask({ id: f.task.id, text: '挂起的更正' });
  const accepted = await Promise.all(['你好 A', '你好 B'].map((prompt) => f.host.enqueue({ prompt })));
  await delay(20);
  assert.ok(accepted.every((a) => f.host.state.tasks.find((t) => t.id === a.id).status === 'completed'));
  await f.settle();
  assert.equal(f.task.updates[0].coordination.phase, 'ready');
  assert.equal(f.task.updates[0].coordination.fallback, true);
  assert.equal(f.task.updates[0].status, 'read');
});

test('four stalled conversations do not prevent a fifth independent foreground answer', async (t) => {
  const gate = deferred();
  let entered = 0;
  const f = fixture(t, async ({ context }) => {
    if (context.message.startsWith('hold-')) {
      entered++;
      await gate.promise;
    }
    return { action: 'answer', text: '已根据当前消息回答。' };
  });
  for (let index = 0; index < 4; index++) await f.host.enqueue({ prompt: 'hold-' + index });
  while (entered < 4) await delay(1);
  const fifth = await f.host.enqueue({ prompt: '独立提问：你能回答吗？' });
  await delay(30);
  assert.equal(f.host.state.tasks.find((row) => row.id === fifth.id).status, 'completed');
  gate.resolve();
  await f.settle();
});
