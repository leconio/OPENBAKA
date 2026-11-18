import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { Channels } from '../../packages/host/src/channels.mjs';
import { channelMessageIntent } from '../../packages/host/src/channels/messages.mjs';
import { ConversationAgent } from '../../packages/host/src/conversation-agent.mjs';
import { createState } from '../../packages/host/src/state/create-state.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';
import { networkReply } from '../../packages/host/src/channels/network-confirmation.mjs';
import { chatActionRequest } from '../../packages/host/src/channels/task-messages.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const route = { userId: 'synthetic-owner', contextToken: 'synthetic-context' };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};
function fixture() {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: path.resolve('.kaka/channel-message-unit'),
    vault: { seal: async (text) => text, open: async (text) => text },
  });
  host.state = {
    settings: { aliases: {}, queueLimit: 20 },
    tasks: [],
    sessions: [],
    channelAccounts: {},
    wechat: { enabled: true, seen: [] },
    models: [{ id: 'test', model: 'test', vision: true }],
    selectedModel: 'test',
    draft: 'Unsent desktop draft',
  };
  host.queuePaused = true;
  host.persisted = [];
  host.persist = async () => host.persisted.push(structuredClone(host.state));
  host.changed = () => host.channelMessages.schedule();
  host.log = () => {};
  host.channels = new Channels(host);
  const channel = (host.wechat = host.channels.get('wechat-clawbot'));
  channel.credentials = { userId: route.userId };
  channel.state.status = 'connected';
  const sent = [],
    calls = [];
  channel.sendText = async (target, text) => sent.push({ target, text });
  host.runtime = {
    steer: async (task, text, screen, attachments) => {
      calls.push({ task, text, screen, attachments });
      return { messageId: `message-${calls.length}`, read: true };
    },
    cancel: async () => {},
  };
  return { host, channel, sent, calls };
}
async function active(f, status = 'running') {
  await f.channel.receive('Original goal', route);
  const task = f.host.state.tasks[0];
  f.host.activeTask = task;
  task.status = status;
  task.acceptingUpdates = status === 'running';
  f.host.taskAbort = new AbortController();
  f.sent.length = 0;
  return task;
}
async function settle(host) {
  await new Promise((resolve) => setImmediate(resolve));
  await host.channelMessages.flush();
}

test(
  'a saved WeChat model without an API type still replies before and during background work',
  { timeout: 5000 },
  async (t) => {
    const { host, channel, sent, calls } = fixture();
    host.state.models[0].baseUrl = 'http://127.0.0.1:11434/v1';
    host.state = createState(host.state);
    const decision = deferred(),
      worker = deferred(),
      started = deferred();
    host.dialogue = new ConversationAgent(host, {
      debounceMs: 0,
      async generate({ resolved, context }) {
        assert.equal(resolved.model.api, 'openai-completions');
        if (context.allowedActions.includes('execute')) {
          await decision.promise;
          return { action: 'execute', text: '我先核对数据，再生成报告。' };
        }
        return { action: 'answer', text: '报告还在生成。' };
      },
    });
    host.queuePaused = false;
    host.startServices = async () => {};
    host.runtime.run = async (task) => {
      task.acceptingUpdates = true;
      started.resolve(task);
      await worker.promise;
      return { finalResponse: '报告已生成。' };
    };
    const finished = once(host, 'taskEnded');
    t.after(async () => {
      decision.resolve();
      worker.resolve();
      await host.dialogue.close();
    });

    await channel.receive('核对数据并生成报告', route);
    const [task] = host.state.tasks;
    assert.equal(task.coordination?.phase, 'pending');
    assert.equal(task.startedAt, undefined);
    decision.resolve();
    assert.equal(await started.promise, task);
    await host.dialogue.idle();
    assert.equal(task.receipt.reply.delivery, 'sent');
    assert.deepEqual(
      sent.map(({ text }) => text),
      ['我先核对数据，再生成报告。'],
    );

    await channel.receive('现在做到哪一步了？', route);
    await host.dialogue.idle();
    assert.equal(task.status, 'running');
    assert.equal(task.updates[0].status, 'responded');
    assert.equal(calls.length, 0);
    assert.deepEqual(
      sent.map(({ text }) => text),
      ['我先核对数据，再生成报告。', '报告还在生成。'],
    );

    worker.resolve();
    await finished;
    await host.dialogue.idle();
    assert.equal(task.delivery, 'submitted');
    assert.match(sent[2].text, /报告已生成。/);
    assert.equal(sent.length, 3);
  },
);

test('WeChat admits messages without sending a canned receipt before attachment or model work', async () => {
  const f = fixture(),
    gate = deferred(),
    entered = deferred();
  f.host.attachments.receive = async () => {
    entered.resolve();
    await gate.promise;
    return [];
  };
  const receiving = f.channel.receive('Install Test App', route, [{ id: 'synthetic-media' }]);
  await entered.promise;
  assert.equal(f.sent.length, 0);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.host.state.tasks[0].inputPreparation.status, 'pending');
  gate.resolve();
  await receiving;
  assert.equal(f.host.state.tasks[0].receipt.text, undefined);
  assert.equal(f.host.state.tasks[0].receipt.mode, 'queued');
});

test('a blocked outbound transport cannot delay admission when there is no canned receipt to send', async () => {
  const f = fixture(),
    release = deferred();
  let attempts = 0;
  f.channel.sendText = async () => {
    attempts++;
    await release.promise;
  };
  const receiving = f.channel.receive('Generate a report', route);
  const admitted = await Promise.race([receiving.then(() => true), delay(100).then(() => false)]);
  release.resolve();
  assert.equal(admitted, true);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.host.state.tasks[0].receipt.delivery, undefined);
  assert.equal(attempts, 0);
});

test('GUI steer feedback appears before a slow native inbox acknowledgement and keeps its distinct read status', async () => {
  const f = fixture(),
    task = await active(f),
    gate = deferred(),
    entered = deferred();
  f.host.runtime.steer = async () => {
    entered.resolve();
    await gate.promise;
    return { messageId: 'read-later', read: true };
  };
  const steering = f.host.steerTask({ id: task.id, text: 'Only use the official site' });
  await entered.promise;
  assert.equal(task.updates[0].receipt.mode, 'steer');
  assert.equal(task.updates[0].receipt.text, undefined);
  assert.equal(task.updates[0].status, 'sending');
  gate.resolve();
  await steering;
  assert.equal(task.updates[0].status, 'read');
});

test('only explicit independent-task requests change the default steer mode', () => {
  for (const text of [
    '/queue Check weather',
    '/task Check weather',
    '新任务：查天气',
    '另一个任务: 查天气',
    '做完这个任务后再查天气',
  ])
    assert.deepEqual(channelMessageIntent(text), {
      queued: true,
      text: text.includes('weather') ? 'Check weather' : '查天气',
    });
  for (const text of ['另外只看美食', '顺便别点广告', '不要发送了，先让我看看', '把这句话改成“新任务：你好”'])
    assert.deepEqual(channelMessageIntent(text), { queued: false, text });
});

test('WeChat can answer a network confirmation without opening the desktop, and repeated/old replies never become tasks', async () => {
  const f = fixture(),
    task = await active(f);
  const id = 'abc12345-0000-4000-8000-000000000000';
  const waiting = f.host.waitForTaskUser(task, 'waiting_confirmation', 'Network is offline', {
    networkRequest: { id, serial: 'synthetic-phone', name: 'Synthetic phone' },
    device: 'synthetic-phone',
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(f.sent.at(-1).text, /abc12345/);
  assert.ok(!f.sent.at(-1).text.includes('请在电脑上打开'));
  await f.channel.receive('启用网络共享 abc12345', { ...route, contextToken: 'new-network-context' });
  assert.equal(await waiting, true);
  assert.equal(JSON.parse(task.route).contextToken, 'new-network-context');
  assert.equal(task.updates[0].status, 'answered');
  const before = f.host.state.tasks.length;
  await f.channel.receive('/network abc12345 on', route);
  assert.equal(f.host.state.tasks.length, before);
  assert.match(f.sent.at(-1).text, /失效/);
  assert.equal(networkReply('同意'), null);
});

test('network decline resolves as a boolean and an incorrect code does not resolve the request', async () => {
  const f = fixture(),
    task = await active(f);
  const waiting = f.host.waitForTaskUser(task, 'waiting_confirmation', 'Offline', {
    networkRequest: { id: 'def12345-0000-4000-8000-000000000000', serial: 'synthetic-phone' },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await f.channel.receive('/network 00000000 on', route);
  assert.equal(f.host.pendingAnswer.answered, undefined);
  assert.equal(task.status, 'waiting_confirmation');
  await f.channel.receive('暂不开启网络共享 def12345', route);
  assert.equal(await waiting, false);
  assert.equal(f.host.state.tasks.length, 1);
});

test('a different managed-channel conversation cannot answer a network request even with the code', async () => {
  const f = fixture(),
    task = await active(f);
  const id = 'aaa12345-0000-4000-8000-000000000000';
  const waiting = f.host.waitForTaskUser(task, 'waiting_confirmation', 'Offline', {
    networkRequest: { id, serial: 'synthetic-phone' },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const channel = f.host.channels.get('telegram');
  channel.state.status = 'connected';
  channel.record.peers.other = { label: 'Other' };
  const result = await f.host.channelMessages.submit({
    prompt: '/network aaa12345 on',
    source: 'telegram',
    channelId: 'telegram',
    conversationId: 'other',
    route: { accountId: channel.record.accountId, conversationId: 'other' },
  });
  assert.equal(result.mode, 'network-answer');
  assert.equal(task.status, 'waiting_confirmation');
  assert.equal(f.host.state.tasks.length, 1);
  await f.channel.receive('/network aaa12345 off', route);
  assert.equal(await waiting, false);
});

test('changing the bound WeChat account prevents a previous network confirmation from being consumed', async () => {
  const f = fixture(),
    task = await active(f);
  const id = 'bbb12345-0000-4000-8000-000000000000';
  const waiting = f.host.waitForTaskUser(task, 'waiting_confirmation', 'Offline', {
    networkRequest: { id, serial: 'synthetic-phone' },
  });
  await new Promise((resolve) => setImmediate(resolve));
  f.channel.credentials = { userId: 'replacement-owner' };
  await f.channel.receive('/network bbb12345 on', {
    userId: 'replacement-owner',
    contextToken: 'new-owner-context',
  });
  assert.equal(task.status, 'waiting_confirmation');
  f.channel.credentials = { userId: route.userId };
  await f.channel.receive('/network bbb12345 off', route);
  assert.equal(await waiting, false);
});

test('a burst of WeChat messages steers one running task in arrival order without restarting it', async () => {
  const f = fixture(),
    task = await active(f);
  for (let n = 0; n < 30; n++)
    await f.channel.receive(`Correction ${n}`, { ...route, contextToken: `latest-${n}` });
  await settle(f.host);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.calls.length, 30);
  assert.deepEqual(
    f.calls.map((call) => call.text),
    Array.from({ length: 30 }, (_, n) => `Correction ${n}`),
  );
  assert.ok(f.calls.every((call) => call.task === task));
  assert.ok(task.updates.every((update) => update.status === 'read'));
  assert.equal(JSON.parse(await f.host.vault.open(task.route)).contextToken, 'latest-29');
  assert.equal(f.host.state.draft, 'Unsent desktop draft');
  assert.equal(f.sent.length, 0, 'steers do not emit canned host messages');
  assert.ok(task.updates.every((update) => update.receipt.mode === 'steer' && !update.receipt.text));
});

test('messages received during runtime startup are saved and submitted when the native inbox opens', async () => {
  const f = fixture(),
    task = await active(f, 'starting');
  await f.channel.receive('First correction', route);
  await f.channel.receive('Second correction', route);
  await settle(f.host);
  assert.equal(f.calls.length, 0);
  assert.equal(f.host.state.tasks.length, 1);
  assert.ok(f.host.persisted.some((saved) => saved.tasks[0].updates.length === 2));
  task.status = 'running';
  task.acceptingUpdates = true;
  f.host.notification(task, { params: { event: { type: 'host/update-ready' } } });
  await settle(f.host);
  assert.deepEqual(
    f.calls.map((call) => call.text),
    ['First correction', 'Second correction'],
  );
});

test('an explicit independent request queues separately and leaves subsequent ordinary corrections on the active task', async () => {
  const f = fixture(),
    task = await active(f);
  await f.channel.receive('新任务：查天气', route);
  await f.channel.receive('只看美食', route);
  await settle(f.host);
  assert.equal(f.host.state.tasks.length, 2);
  const queued = f.host.state.tasks.find((entry) => entry !== task);
  assert.equal(queued.prompt, '查天气');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.sessionId, task.sessionId);
  assert.deepEqual(
    f.calls.map((call) => call.text),
    ['只看美食'],
  );
  assert.equal(f.sent.length, 0);
  assert.equal(queued.receipt.mode, 'queued');
  assert.equal(task.updates[0].receipt.mode, 'steer');
});

test('a different channel or conversation cannot steer the active task', async () => {
  const f = fixture(),
    task = await active(f);
  const telegram = f.host.channels.get('telegram');
  telegram.state.status = 'connected';
  telegram.record.peers.other = { label: 'Other sender' };
  const received = await f.host.channelMessages.submit({
    prompt: 'Different conversation',
    source: 'telegram',
    channelId: 'telegram',
    conversationId: 'other',
    route: { accountId: telegram.record.accountId, conversationId: 'other' },
  });
  assert.equal(received.mode, 'new');
  assert.equal(received.task.source, 'telegram');
  const desktop = await f.host.enqueue({ prompt: 'Desktop task' });
  f.host.activeTask = f.host.state.tasks.find((entry) => entry.id === desktop.id);
  f.host.activeTask.status = 'running';
  f.host.activeTask.acceptingUpdates = true;
  await f.channel.receive('Another WeChat request', route);
  await settle(f.host);
  assert.equal(f.calls.length, 0);
  assert.equal(task.updates.length, 0);
  assert.equal(f.host.activeTask.updates.length, 0);
});

test('managed-channel corrections use the same native steer path and duplicate events submit only once', async () => {
  const f = fixture(),
    channel = f.host.channels.get('telegram');
  channel.state.status = 'connected';
  const message = (id, text) => ({
    id,
    text,
    peerId: 'chat',
    senderId: 'owner',
    label: 'Synthetic owner',
    route: { chatId: 'chat' },
  });
  await channel.receive(message('pair', 'Allow this sender'));
  await channel.approve(channel.publicState().pendingPeers[0].id, true);
  await channel.receive(message('first', 'Original task'));
  const task = (f.host.activeTask = f.host.state.tasks[0]);
  task.status = 'running';
  task.acceptingUpdates = true;
  f.host.taskAbort = new AbortController();
  await channel.receive(message('correction', 'Use the corrected value'));
  await channel.receive(message('correction', 'Use the corrected value'));
  await settle(f.host);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].task, task);
  assert.equal(task.updates[0].status, 'read');
});

test('only the first waiting-input reply answers the question; later messages remain steer updates', async () => {
  const f = fixture(),
    task = await active(f, 'waiting_input'),
    answers = [];
  f.host.pendingAnswer = {
    taskId: task.id,
    status: 'waiting_input',
    answered: false,
    resolve: (answer) => answers.push(answer),
  };
  await f.channel.receive('The answer', route);
  await f.channel.receive('Also use the new value', route);
  assert.deepEqual(answers, ['The answer']);
  assert.deepEqual(
    task.updates.map((update) => update.status),
    ['answered', 'queued'],
  );
  task.status = 'running';
  task.acceptingUpdates = true;
  await settle(f.host);
  assert.deepEqual(
    f.calls.map((call) => call.text),
    ['Also use the new value'],
  );
});

test('an explicit independent task does not consume a pending question', async () => {
  const f = fixture(),
    task = await active(f, 'waiting_input');
  f.host.pendingAnswer = {
    taskId: task.id,
    status: 'waiting_input',
    answered: false,
    resolve: () => assert.fail('Not an answer'),
  };
  await f.channel.receive('新任务：稍后查天气', route);
  assert.equal(f.host.pendingAnswer.answered, false);
  assert.equal(task.updates.length, 0);
  assert.equal(f.host.state.tasks.length, 2);
});

test('ordinary messages during manual takeover wait without resuming or driving the phone', async () => {
  const f = fixture(),
    task = await active(f, 'waiting_human');
  f.host.manual = true;
  await f.channel.receive('Do not send anything yet', route);
  await settle(f.host);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.host.manual, true);
  assert.equal(f.calls.length, 0);
  f.host.manual = false;
  task.status = 'running';
  task.acceptingUpdates = true;
  await settle(f.host);
  assert.equal(f.calls[0].text, 'Do not send anything yet');
});

test('unsubmitted messages at the closing boundary become one same-session continuation before independent jobs', async () => {
  const f = fixture(),
    task = await active(f, 'starting');
  await f.channel.receive('Keep this correction', route);
  await f.channel.receive('And this one', route);
  await f.channel.receive('新任务：Independent goal', route);
  task.status = 'completed';
  await f.host.channelMessages.finish(task);
  const queued = [...f.host.state.tasks].reverse().filter((entry) => entry.status === 'queued');
  assert.equal(queued.length, 2);
  assert.equal(queued[0].prompt, 'Keep this correction\n\nAnd this one');
  assert.equal(queued[0].sessionId, task.sessionId);
  assert.equal(queued[1].prompt, 'Independent goal');
  assert.equal(task.updates.length, 0);
  await f.host.channelMessages.finish(task);
  assert.equal(f.host.state.tasks.length, 3, 'finish is idempotent');
});

test('native TASK_FINISHING is a definite non-submission and is safely continued once', async () => {
  const f = fixture(),
    task = await active(f);
  f.host.runtime.steer = async () => {
    throw Object.assign(new Error('closed'), { code: 'TASK_FINISHING' });
  };
  await f.channel.receive('Arriving at the last instant', route);
  await settle(f.host);
  assert.equal(task.updates[0].status, 'queued');
  task.status = 'completed';
  await f.host.channelMessages.finish(task);
  assert.equal(f.host.state.tasks.length, 2);
  assert.equal(f.host.state.tasks[0].prompt, 'Arriving at the last instant');
});

test('accepted closing-boundary corrections still continue when independent-task admission is full', async () => {
  const f = fixture(),
    task = await active(f, 'starting');
  f.host.state.settings.queueLimit = 1;
  await f.channel.receive('Already accepted correction', route);
  await f.channel.receive('新任务：Independent task fills the queue', route);
  task.status = 'completed';
  await f.host.channelMessages.finish(task);
  const next = [...f.host.state.tasks].reverse().find((entry) => entry.status === 'queued');
  assert.equal(next.prompt, 'Already accepted correction');
  assert.equal(task.updates.length, 0);
});

test('large closing-boundary bursts split without truncation and preserve FIFO order', async () => {
  const f = fixture(),
    task = await active(f, 'starting');
  const messages = ['A'.repeat(6000), 'B'.repeat(6000), 'C'.repeat(2000)];
  for (const message of messages) await f.channel.receive(message, route);
  await f.channel.receive('新任务：Independent goal', route);
  task.status = 'completed';
  await f.host.channelMessages.finish(task);
  const next = [...f.host.state.tasks].reverse().filter((entry) => entry.status === 'queued');
  assert.deepEqual(
    next.map((entry) => entry.prompt),
    [messages[0], messages[1] + '\n\n' + messages[2], 'Independent goal'],
  );
  assert.ok(next.every((entry) => entry.prompt.length <= 10000));
});

test('stop while a continuation route opens cancels the move and never revives its messages', async () => {
  const f = fixture(),
    task = await active(f, 'starting'),
    opening = deferred(),
    entered = deferred();
  await f.channel.receive('Never revive this', route);
  task.status = 'completed';
  const open = f.host.vault.open;
  f.host.vault.open = async (value) => {
    entered.resolve();
    await opening.promise;
    return open(value);
  };
  const finishing = f.host.channelMessages.finish(task);
  await entered.promise;
  await f.channel.receive('/stop', route);
  opening.resolve();
  await assert.rejects(finishing, /abort/i);
  assert.equal(task.updates[0].status, 'canceled');
  await f.host.channelMessages.finish(task);
  assert.equal(f.host.state.tasks.length, 1);
});

test('uncertain native inbox delivery is visible and never replayed as a new task', async () => {
  const f = fixture(),
    task = await active(f);
  f.host.runtime.steer = async () => {
    throw new Error('Synthetic transport loss');
  };
  await f.channel.receive('Important correction', route);
  await settle(f.host);
  assert.equal(task.updates[0].status, 'unknown');
  task.status = 'completed';
  await f.host.channelMessages.finish(task);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /未确认/);
});

test('stop cancels pending startup messages and cannot resurrect them as another task', async () => {
  const f = fixture(),
    task = await active(f, 'starting');
  await f.channel.receive('Pending correction', route);
  await f.channel.receive('/stop', route);
  assert.equal(task.updates[0].status, 'canceled');
  task.status = 'canceled';
  await f.host.channelMessages.finish(task);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.calls.length, 0);
});

test('stop during route encryption cancels both steer and explicit task submissions', async (t) => {
  for (const text of ['Correction during encryption', '新任务：Later request'])
    await t.test(text, async () => {
      const f = fixture(),
        task = await active(f),
        sealing = deferred(),
        entered = deferred();
      const seal = f.host.vault.seal;
      f.host.vault.seal = async (value) => {
        entered.resolve();
        await sealing.promise;
        return seal(value);
      };
      const pending = f.channel.receive(text, route);
      await entered.promise;
      await f.channel.receive('/stop', route);
      sealing.resolve();
      await pending;
      await settle(f.host);
      assert.equal(f.host.state.tasks.length, 1);
      assert.equal(f.calls.length, 0);
      assert.equal(task.updates.length, 0);
    });
});

test('stop during a saved update cannot dispatch to the native inbox afterwards', async () => {
  const f = fixture(),
    task = await active(f),
    saving = deferred(),
    entered = deferred();
  const persist = f.host.persist;
  let once = true;
  f.host.persist = async () => {
    if (once && task.updates.length) {
      once = false;
      entered.resolve();
      await saving.promise;
    }
    return persist();
  };
  const receiving = f.channel.receive('Delayed save', route);
  await entered.promise;
  await f.channel.receive('/stop', route);
  saving.resolve();
  await receiving;
  await settle(f.host);
  assert.equal(f.calls.length, 0);
  assert.equal(task.updates[0].status, 'canceled');
});

test('failed persistence rolls back an unaccepted correction and does not dispatch it', async () => {
  const f = fixture(),
    task = await active(f);
  f.host.persist = async () => {
    throw Error('Synthetic disk failure');
  };
  await f.channel.receive('Unsaved correction', route);
  await settle(f.host);
  assert.equal(task.updates.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.sent.length, 1, 'only the failure is sent; there is no premature receipt');
});

test('finishing while a channel update is saving does not lose the accepted message', async () => {
  const f = fixture(),
    task = await active(f, 'starting'),
    saving = deferred(),
    entered = deferred();
  const persist = f.host.persist;
  let once = true;
  f.host.persist = async () => {
    if (once && task.updates.length) {
      once = false;
      entered.resolve();
      await saving.promise;
    }
    return persist();
  };
  const receiving = f.channel.receive('Save crosses task end', route);
  await entered.promise;
  task.status = 'completed';
  const finishing = f.host.channelMessages.finish(task);
  saving.resolve();
  await Promise.all([receiving, finishing]);
  assert.equal(f.host.state.tasks.length, 2);
  assert.equal(f.host.state.tasks[0].prompt, 'Save crosses task end');
});

test('a correction with an original image uses real native image blocks and keeps file ownership', async (t) => {
  const root = path.resolve('.kaka/channel-message-files');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'run-'));
  t.after(async () => {
    assert.ok(dataDir.startsWith(root + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const f = fixture(),
    task = await active(f);
  const runtime = new DshRuntime({ dataDir });
  const { AttachmentStore } = await import('../../packages/host/src/attachments.mjs');
  f.host.attachments = new AttachmentStore(dataDir);
  const original = await fs
    .readFile('assets/brand/icon.png')
    .catch(() => fs.readFile('dist/apps/desktop/resources/icon.png'));
  let blocks;
  runtime.activeRuns.set(task.id, {
    submit: async (value) => {
      blocks = value;
      return { messageId: 'image', read: true };
    },
  });
  f.host.runtime = runtime;
  await f.channel.receive('Use this original image', route, [
    { name: 'original.png', mimeType: 'image/png', data: original },
  ]);
  await settle(f.host);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(task.attachments.length, 1);
  assert.equal(task.updates[0].attachments[0].id, task.attachments[0].id);
  assert.match(blocks[0].text, /Use this original image/);
  assert.deepEqual(Buffer.from(blocks[1].data, 'base64'), original);
});

test('an attachment answer is owned once by the question, task and model reply', async () => {
  const f = fixture(),
    task = await active(f, 'waiting_input'),
    answers = [];
  const file = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'answer.png',
    mimeType: 'image/png',
    size: 12,
    kind: 'image',
  };
  f.host.attachments.receive = async () => [file];
  f.host.pendingAnswer = {
    taskId: task.id,
    status: 'waiting_input',
    answered: false,
    resolve: (answer) => answers.push(answer),
  };
  await f.channel.receive('看这张图', route, [{ name: 'answer.png' }]);
  assert.deepEqual(task.attachments, [file]);
  assert.deepEqual(task.updates[0].attachments, [file]);
  assert.deepEqual(answers[0].attachments, [file]);
});

test('an old queueLimit setting does not reject a burst or truncate the final instruction', async () => {
  const f = fixture();
  f.host.state.settings.queueLimit = 1;
  for (let index = 0; index < 25; index++)
    await f.host.enqueue({ prompt: '独立任务 ' + index + ' ' + '说明'.repeat(6000) + '。只保存，不发送。' });
  assert.equal(f.host.state.tasks.length, 25);
  assert.ok(f.host.state.tasks.every((task) => task.prompt.endsWith('只保存，不发送。')));
});
