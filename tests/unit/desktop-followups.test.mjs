import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AppHost } from '../../packages/host/src/app-host.mjs';

function fixture() {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: '.kaka/desktop-followup-unit',
    vault: { seal: async (v) => v, open: async (v) => v },
  });
  host.state = {
    settings: { aliases: {}, queueLimit: 20 },
    tasks: [],
    sessions: [],
    schedules: [],
    models: [{ id: 'test', model: 'test', vision: true, baseUrl: 'http://127.0.0.1:11434/v1' }],
    selectedModel: 'test',
    wechat: {},
    channelAccounts: {},
    conversationDrafts: {},
    draft: '',
  };
  host.queuePaused = true;
  host.persist = async () => {};
  host.changed = () => {};
  host.log = () => {};
  host.startServices = async () => {};
  host.scheduleRuntimePrewarm = () => {};
  const calls = [];
  host.runtime = {
    start: async () => {},
    cancel: async () => {},
    run: async () => ({ finalResponse: 'Done' }),
    steer: async (task, text, screen, attachments) => {
      calls.push({ task, text, screen, attachments });
      return { messageId: `message-${calls.length}`, read: true };
    },
  };
  return { host, calls };
}
async function running(f) {
  const result = await f.host.enqueue({ prompt: 'Original task' }),
    task = f.host.state.tasks.find((entry) => entry.id === result.id);
  task.status = 'running';
  task.acceptingUpdates = true;
  task.devices.deviceIds = ['A'];
  f.host.activeTask = task;
  f.host.taskAbort = new AbortController();
  return task;
}
const queue = async (f, task, prompt) => {
  const result = await f.host.enqueue({ prompt, sessionId: task.sessionId });
  return f.host.state.tasks.find((entry) => entry.id === result.id);
};
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};

test('editing and deleting pending messages changes the stored queue without starting work', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Before');
  await f.host.command('task.queued.editing', { id: pending.id, editing: true });
  assert.equal(pending.queueEditing, true);
  await f.host.command('task.queued.edit', { id: pending.id, text: 'After' });
  assert.equal(pending.prompt, 'After');
  assert.equal(pending.queueEditing, false);
  await f.host.command('task.queued.remove', { id: pending.id });
  assert.deepEqual(f.host.state.tasks, [task]);
  assert.equal(f.calls.length, 0);
});

test('queue order changes inside the current conversation without moving another chat', async () => {
  const f = fixture(),
    task = await running(f),
    a = await queue(f, task, 'A');
  const foreign = await f.host.enqueue({ prompt: 'Another chat' });
  const b = await queue(f, task, 'B'),
    c = await queue(f, task, 'C');
  const foreignPosition = f.host.state.tasks.findIndex((entry) => entry.id === foreign.id);
  await f.host.command('task.queued.move', { id: c.id, direction: 'up' });
  assert.deepEqual(
    [...f.host.state.tasks]
      .reverse()
      .filter((entry) => entry.sessionId === task.sessionId && entry.status === 'queued')
      .map((entry) => entry.id),
    [a.id, c.id, b.id],
  );
  assert.equal(
    f.host.state.tasks.findIndex((entry) => entry.id === foreign.id),
    foreignPosition,
  );
  assert.equal(await f.host.command('task.queued.move', { id: a.id, direction: 'up' }), false);
});

test('Steer moves a queued message and its exact screen/files into the current task only once', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Correct this goal');
  pending.contextScreen = { serial: 'A', data: 'original-image', mimeType: 'image/png' };
  pending.attachments = [{ id: 'original-file', name: 'original.txt' }];
  f.host.state.draft = 'A newer draft';
  const receipt = await f.host.command('task.queued.steer', { id: pending.id });
  const repeated = await f.host.command('task.queued.steer', { id: pending.id });
  assert.equal(receipt.mode, 'steer');
  assert.equal(repeated.update.id, receipt.update.id);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].task, task);
  assert.equal(f.calls[0].screen, pending.contextScreen);
  assert.deepEqual(f.calls[0].attachments, pending.attachments);
  assert.equal(task.attachments[0], pending.attachments[0]);
  assert.equal(f.host.state.draft, 'A newer draft');
});

test('promotion refuses foreign turns and incompatible phone images without consuming the queued message', async () => {
  const f = fixture(),
    task = await running(f),
    foreign = await f.host.enqueue({ prompt: 'Foreign chat' });
  await assert.rejects(f.host.command('task.queued.steer', { id: foreign.id }), /暂不能/);
  const pending = await queue(f, task, 'Foreign phone');
  pending.contextScreen = { serial: 'B' };
  await assert.rejects(f.host.command('task.queued.steer', { id: pending.id }), /本任务手机/);
  assert.ok(f.host.state.tasks.includes(pending));
  assert.equal(task.updates.length, 0);
});

test('a closing native inbox leaves the original item queued with the same identity', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Keep me');
  f.host.runtime.steer = async () => {
    throw Object.assign(new Error('closed'), { code: 'TASK_FINISHING' });
  };
  const receipt = await f.host.command('task.queued.steer', { id: pending.id });
  assert.equal(receipt.mode, 'queued');
  assert.ok(f.host.state.tasks.includes(pending));
  assert.equal(pending.status, 'queued');
  assert.equal(task.updates.length, 0);
});

test('unknown promotion acknowledgements remain visible and cannot replay from the queue', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Do this once');
  let calls = 0;
  f.host.runtime.steer = async () => {
    calls++;
    throw new Error('Synthetic acknowledgement loss');
  };
  await assert.rejects(f.host.command('task.queued.steer', { id: pending.id }), /未确认/);
  assert.equal(task.updates[0].status, 'unknown');
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal((await f.host.command('task.queued.steer', { id: pending.id })).update.status, 'unknown');
  assert.equal(calls, 1);
});

test('a failed move save restores the item and file ownership before any native submission', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Not saved');
  pending.attachments = [{ id: 'original-file' }];
  f.host.persist = async () => {
    throw Error('Synthetic disk failure');
  };
  await assert.rejects(f.host.command('task.queued.steer', { id: pending.id }), /disk failure/);
  assert.ok(f.host.state.tasks.includes(pending));
  assert.equal(task.updates.length, 0);
  assert.equal(task.attachments.length, 0);
  assert.equal(f.calls.length, 0);
});

test('a stop while promotion is saving wins and does not restore executable queued work', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Stop this'),
    saving = deferred(),
    entered = deferred();
  let first = true;
  f.host.persist = async () => {
    if (first) {
      first = false;
      entered.resolve();
      await saving.promise;
    }
  };
  const promotion = f.host.command('task.queued.steer', { id: pending.id });
  await entered.promise;
  await f.host.stopTask(task.id);
  saving.resolve();
  await assert.rejects(promotion);
  assert.equal(task.updates[0].status, 'canceled');
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.calls.length, 0);
});

for (const method of ['task.queued.steer', 'task.queued.remove'])
  test(`${method}: a failed save after Stop cannot restore executable work`, async () => {
    const f = fixture(),
      task = await running(f),
      pending = await queue(f, task, 'Must stay stopped'),
      saving = deferred(),
      entered = deferred();
    let first = true;
    f.host.persist = async () => {
      if (first) {
        first = false;
        entered.resolve();
        await saving.promise;
        throw Error('Synthetic failed save after Stop');
      }
    };
    const mutation = f.host.command(method, { id: pending.id });
    await entered.promise;
    await f.host.stopTask(task.id);
    saving.resolve();
    await assert.rejects(mutation, /failed save/);
    assert.equal(pending.status, 'canceled');
    task.status = 'canceled';
    f.host.activeTask = null;
    f.host.queuePaused = false;
    const ran = [];
    f.host.runtime.run = async (entry) => {
      ran.push(entry.id);
      return { finalResponse: 'Done' };
    };
    await f.host.pump();
    assert.deepEqual(ran, []);
    assert.equal(f.calls.length, 0);
  });

test('a failed checkpoint before native submission restores the original pending message', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Not submitted yet');
  let saves = 0;
  f.host.persist = async () => {
    if (++saves === 2) throw Error('Synthetic pre-submission checkpoint failure');
  };
  const receipt = await f.host.command('task.queued.steer', { id: pending.id });
  assert.equal(receipt.mode, 'queued');
  assert.ok(f.host.state.tasks.includes(pending));
  assert.equal(pending.status, 'queued');
  assert.equal(task.updates.length, 0);
  assert.equal(f.calls.length, 0);
  await f.host.command('task.queued.steer', { id: pending.id });
  assert.equal(f.calls.length, 1);
  assert.equal(task.updates[0].status, 'read');
});

test('an open inline editor holds its message while other queued work can proceed', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Being edited'),
    next = await queue(f, task, 'Next ready task');
  await f.host.command('task.queued.editing', { id: pending.id, editing: true });
  const ran = [];
  f.host.runtime.run = async (entry) => {
    ran.push(entry.id);
    return { finalResponse: 'Done' };
  };
  task.status = 'completed';
  f.host.activeTask = null;
  f.host.queuePaused = false;
  await f.host.pump();
  f.host.queuePaused = true;
  assert.deepEqual(ran, [next.id]);
  assert.equal(pending.status, 'queued');
  await f.host.command('task.queued.editing', { id: pending.id, editing: false });
  assert.equal(pending.queueEditing, false);
});

test('queue edits are persisted before the dispatcher may start the edited task', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Old text'),
    saving = deferred(),
    entered = deferred();
  task.status = 'completed';
  f.host.activeTask = null;
  f.host.queuePaused = false;
  let onceOnly = true;
  f.host.persist = async () => {
    if (onceOnly) {
      onceOnly = false;
      entered.resolve();
      await saving.promise;
    }
  };
  const ran = [];
  f.host.runtime.run = async (entry) => {
    ran.push(entry.prompt);
    return { finalResponse: 'Done' };
  };
  const edit = f.host.command('task.queued.edit', { id: pending.id, text: 'Saved edit' });
  await entered.promise;
  await f.host.pump();
  assert.equal(ran.length, 0);
  const ended = once(f.host, 'taskEnded');
  saving.resolve();
  await edit;
  await ended;
  assert.deepEqual(ran, ['Saved edit']);
});

test('draft preservation and more than twenty desktop corrections use the same active session', async () => {
  const f = fixture(),
    task = await running(f);
  f.host.state.draft = 'Next unsent thought';
  f.host.state.conversationDrafts[task.sessionId] = { text: 'Next unsent thought' };
  for (let n = 0; n < 30; n++)
    await f.host.command('task.steer', { id: task.id, text: `Correction ${n}`, preserveDraft: true });
  await f.host.command('task.steer', { id: task.id, text: 'A'.repeat(10000), preserveDraft: true });
  assert.equal(f.calls.length, 31);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.host.state.draft, 'Next unsent thought');
  assert.equal(f.host.state.conversationDrafts[task.sessionId].text, 'Next unsent thought');
  await f.host.command('task.submit', {
    prompt: 'Queued thought',
    sessionId: task.sessionId,
    preserveDraft: true,
  });
  assert.equal(f.host.state.draft, 'Next unsent thought');
});

test('a task that has started cannot be deleted or edited through stale queue controls', async () => {
  const f = fixture(),
    task = await running(f),
    pending = await queue(f, task, 'Already started');
  pending.status = 'starting';
  for (const method of ['task.queued.remove', 'task.queued.edit', 'task.queued.move'])
    await assert.rejects(
      f.host.command(method, { id: pending.id, text: 'Overwrite', direction: 'up' }),
      /已经开始/,
    );
  assert.ok(f.host.state.tasks.includes(pending));
});
