import test from 'node:test';
import assert from 'node:assert/strict';
import { runWithUpdates } from '../../packages/host/src/harness-run.mjs';

function fakeClient() {
  const queue = [],
    waiters = [],
    prompts = [],
    waits = [];
  let closed = false;
  const subscription = {
    next() {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    tryNext() {
      return queue.shift();
    },
    close() {
      closed = true;
      for (const waiter of waiters.splice(0)) waiter.reject(new Error('closed'));
    },
    async *[Symbol.asyncIterator]() {
      while (!closed) yield await this.next();
    },
  };
  const emit = (event) => {
    const n = { params: { sessionId: 'session', event } },
      waiter = waiters.shift();
    waiter ? waiter.resolve(n) : queue.push(n);
  };
  const client = {
    subscribeSessionTree: () => subscription,
    prompt: async (sid, blocks) => {
      const id = 'm' + (prompts.length + 1);
      prompts.push({ sid, blocks, id });
      emit({ type: 'agent/inbox/spliced', data: { inserted: [{ id }] } });
      return id;
    },
    request: async () => new Promise((resolve) => waits.push(resolve)),
  };
  return { client, prompts, waits, emit, closed: () => closed };
}
const turn = (text) => ({
  type: 'assistant/message',
  data: { message: { content: [{ type: 'text', text }] } },
});
async function until(predicate) {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('Test did not reach state');
}

test('updates use real user prompt blocks and remain in the same session activity', async () => {
  const f = fakeClient(),
    task = { id: 'task', sessionId: 'session' };
  let context;
  const run = runWithUpdates(
    f.client,
    task,
    [{ type: 'text', text: 'original' }],
    () => {},
    (c) => {
      if (c) context = c;
    },
  );
  await until(() => context?.open);
  const receipt = await context.submit([{ type: 'text', text: 'correction' }]);
  assert.equal(receipt.messageId, 'm2');
  assert.equal(typeof receipt.read, 'boolean');
  assert.equal(f.prompts[1].sid, 'session');
  f.emit(turn('after correction'));
  await until(() => f.waits.length === 1);
  f.waits.shift()();
  await until(() => f.waits.length === 1);
  f.waits.shift()();
  const result = await run;
  assert.equal(result.finalResponse, 'after correction');
  assert.equal(receipt.read, true);
  assert.equal(task.acceptingUpdates, false);
  assert.equal(f.closed(), true);
  await assert.rejects(context.submit([{ type: 'text', text: 'too late' }]), /收尾/);
});
test('an update acknowledgement arriving after the first idle is still awaited', async () => {
  const f = fakeClient(),
    initialPrompt = f.client.prompt;
  let acknowledge, context;
  f.client.prompt = (id, blocks) =>
    blocks[0].text === 'late'
      ? new Promise((resolve) => (acknowledge = async () => resolve(await initialPrompt(id, blocks))))
      : initialPrompt(id, blocks);
  const run = runWithUpdates(
    f.client,
    { id: 'task', sessionId: 'session' },
    [{ type: 'text', text: 'original' }],
    () => {},
    (c) => {
      if (c) context = c;
    },
  );
  await until(() => context?.open);
  const update = context.submit([{ type: 'text', text: 'late' }]);
  await until(() => f.waits.length === 1);
  f.waits.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.closed(), false);
  await acknowledge();
  await update;
  await until(() => f.waits.length === 1);
  f.emit(turn('late update handled'));
  f.waits.shift()();
  assert.equal((await run).finalResponse, 'late update handled');
});
test('session event protocol failures fail the run and close its subscription', async () => {
  const f = fakeClient();
  let context;
  const run = runWithUpdates(
    f.client,
    { sessionId: 'session' },
    [{ type: 'text', text: 'task' }],
    () => {},
    (c) => {
      if (c) context = c;
    },
  );
  const rejected = assert.rejects(run, /malformed content/);
  await until(() => context?.open);
  f.emit({ type: 'assistant/message', data: { message: { content: 'bad' } } });
  await rejected;
  assert.equal(f.closed(), true);
});
test('image blocks are submitted without converting the image into text', async () => {
  const f = fakeClient();
  const image = { type: 'image', mimeType: 'image/png', data: 'fixture' };
  const run = runWithUpdates(f.client, { sessionId: 'session' }, [{ type: 'text', text: 'describe' }, image]);
  await until(() => f.waits.length === 1);
  f.emit(turn('done'));
  f.waits.shift()();
  await run;
  assert.deepEqual(f.prompts[0].blocks[1], image);
});
