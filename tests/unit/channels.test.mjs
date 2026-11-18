import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { Channels } from '../../packages/host/src/channels.mjs';
import { ManagedChannel } from '../../packages/host/src/channels/managed.mjs';
import { ConversationAgent } from '../../packages/host/src/conversation-agent.mjs';
import { CHANNELS, validateCredentials } from '../../packages/host/src/channels/catalog.mjs';
import { cleanError, publicTask } from '../../packages/host/src/storage.mjs';

const token = '123456789:synthetic_channel_test_token';
export function encryptedVault() {
  const key = randomBytes(32);
  return {
    async seal(text) {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv),
        bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
    },
    async open(value) {
      const bytes = Buffer.from(value, 'base64'),
        cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}
function fixture(id = 'telegram') {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: path.resolve('.kaka/unit-channels'),
    vault: encryptedVault(),
  });
  host.state = {
    settings: { aliases: {}, queueLimit: 20 },
    tasks: [],
    sessions: [],
    wechat: { enabled: false, seen: [] },
    channelAccounts: {},
    models: [{ id: 'fixture', model: 'fixture', vision: true }],
    selectedModel: 'fixture',
  };
  host.service.status = 'ready';
  host.devices = [{ serial: 'fixture-phone', state: 'device', model: 'Synthetic' }];
  host.queuePaused = true;
  host.changed = () => {};
  host.persist = async () => {
    host.persisted = JSON.stringify(host.state);
  };
  host.log = (component, message) => {
    host.logs.push({ component, message });
  };
  host.channels = new Channels(host);
  host.wechat = host.channels.get('wechat-clawbot');
  const sent = [],
    contexts = [];
  const factory = async (_id, _credentials, context) => {
    contexts.push(context);
    return {
      start: async () => context.status('connected', { account: 'Synthetic bot' }),
      stop: async () => {},
      sendText: async (route, text) => {
        sent.push({ route, text });
      },
      sendFile: async (route, file) => {
        sent.push({ route, file });
      },
    };
  };
  const channel = new ManagedChannel(
    host,
    CHANNELS.find((entry) => entry.id === id),
    { platform: 'darwin', transportFactory: factory },
  );
  host.channels.adapters.set(id, channel);
  return { host, channel, sent, contexts };
}
function credentials(definition) {
  const result = Object.fromEntries(
    definition.fields.filter((field) => !field.optional).map((field) => [field.id, `synthetic_${field.id}`]),
  );
  if (definition.id === 'telegram') result.token = token;
  if (definition.id === 'slack')
    Object.assign(result, { botToken: 'xoxb-synthetic', appToken: 'xapp-synthetic' });
  if (definition.id === 'matrix') result.homeserver = 'https://matrix.example.test';
  if (definition.id === 'wecom-app')
    Object.assign(result, { agentId: '100001', encodingAESKey: 'A'.repeat(43) });
  return result;
}
const message = (id, sender = 'owner', peer = 'chat') => ({
  id,
  peerId: peer,
  senderId: sender,
  text: 'Read the phone version',
  label: `Synthetic ${sender}`,
  route: { chatId: peer },
});
async function ready(context) {
  const result = await context.host.channels.command('channels.saveAndConnect', {
    channelId: context.channel.id,
    credentials: credentials(context.channel.definition),
  });
  assert.equal(result.status, 'connected');
  return context;
}
async function allow(channel, sender = 'owner', peer = 'chat') {
  await channel.receive(message(`pair-${sender}-${peer}`, sender, peer));
  const pending = channel.publicState().pendingPeers.find((entry) => entry.label === `Synthetic ${sender}`);
  await channel.approve(pending.id, true);
  return pending.id;
}

for (const definition of CHANNELS)
  test(`${definition.id} network confirmation supports text fallback in its authorized conversation`, async (t) => {
    const f = await ready(fixture(definition.id));
    t.after(() => f.channel.disconnect());
    const conversationId = await allow(f.channel);
    await f.channel.sendChoices(
      { accountId: f.channel.record.accountId, conversationId, chatId: 'chat' },
      'Network confirmation /network abc12345 on',
      [{ label: 'Enable', value: 'kn:abc12345:on' }],
    );
    assert.equal(f.sent.at(-1).text, 'Network confirmation /network abc12345 on');
    assert.equal(f.sent.at(-1).route.conversationId, conversationId);
  });

test('all eleven added adapters use user-owned credentials and the existing host queue', async (t) => {
  for (const definition of CHANNELS)
    await t.test(definition.id, async () => {
      const context = await ready(fixture(definition.id)),
        key = await allow(context.channel);
      assert.equal(context.host.state.tasks.length, 0, 'approval must not replay the pairing message');
      await context.channel.receive(message('task-1'));
      const task = context.host.state.tasks[0];
      assert.equal(task.channelId, definition.id);
      assert.equal(task.origin.conversationId, key);
      assert.equal(task.status, 'queued');
      assert.equal(task.route.includes('chatId'), false);
      assert.equal(publicTask(task).route, undefined);
      assert.equal(context.sent.length, 0, 'no canned reply is sent ahead of the foreground model');
      assert.ok(task.receipt.createdAt);
      assert.equal(task.receipt.text, undefined);
      await context.channel.disconnect();
    });
});
test('saving secrets encrypts them and public channel state never returns stored credentials', async () => {
  const { channel, host } = fixture();
  await channel.configure({ token });
  assert.ok(!host.persisted.includes(token));
  assert.ok(!JSON.stringify(channel.publicState()).includes(token));
  assert.equal(channel.publicState().fields[0].hasValue, true);
  assert.equal(channel.publicState().fields[0].value, '');
  await channel.configure({ token: '' });
  assert.equal(JSON.parse(await host.vault.open(channel.record.sealed)).token, token);
});
test('invalid credentials do not disconnect a working channel', async () => {
  const { channel } = await ready(fixture());
  await assert.rejects(channel.configure({ token: 'invalid' }));
  assert.equal(channel.enabled, true);
  assert.equal(channel.state.status, 'connected');
});
test('save and connect keeps encrypted credentials when transport startup fails and can retry', async () => {
  const { channel, host } = fixture();
  const transport = channel.transportFactory;
  channel.transportFactory = async () => {
    throw new Error('Synthetic connection failure');
  };
  const input = { channelId: channel.id, credentials: { token } };
  const saved = await host.channels.command('channels.saveAndConnect', input);
  assert.equal(saved.bound, true);
  assert.equal(saved.status, 'failed');
  assert.ok(!host.persisted.includes(token));
  channel.transportFactory = transport;
  assert.equal(
    (await host.channels.command('channels.connect', { channelId: channel.id })).status,
    'connected',
  );
});
test('unknown senders and media cannot cause task creation or attachment downloads', async () => {
  const { channel, host } = await ready(fixture());
  let downloads = 0;
  await channel.receive({
    ...message('unknown'),
    text: '',
    attachments: [
      {
        load: () => {
          downloads++;
          return Buffer.from('secret');
        },
      },
    ],
  });
  assert.equal(downloads, 0);
  assert.equal(host.state.tasks.length, 0);
  assert.equal(channel.publicState().pendingPeers.length, 1);
});
test('senders in the same group and users on different channels retain independent sessions', async () => {
  const { channel, host } = await ready(fixture());
  await allow(channel, 'alice');
  await allow(channel, 'bob');
  await channel.receive(message('a1', 'alice'));
  await channel.receive(message('b1', 'bob'));
  await channel.receive(message('a2', 'alice'));
  const [a2, b1, a1] = host.state.tasks;
  assert.equal(a1.sessionId, a2.sessionId);
  assert.notEqual(a1.sessionId, b1.sessionId);
  await channel.receive({ ...message('stop-alice', 'alice'), text: '/stop' });
  assert.equal(a1.status, 'canceled');
  assert.equal(a2.status, 'canceled');
  assert.equal(b1.status, 'queued');
});
test('duplicate provider events create only one task', async () => {
  const { channel, host } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('once'));
  await channel.receive(message('once'));
  assert.equal(host.state.tasks.length, 1);
});
test('an unrelated conversation cannot answer another sender’s waiting input', async () => {
  const { channel, host } = await ready(fixture());
  const owner = await allow(channel),
    other = await allow(channel, 'other');
  await channel.receive(message('first'));
  host.activeTask = host.state.tasks[0];
  host.activeTask.status = 'waiting_input';
  const answers = [];
  host.pendingAnswer = {
    taskId: host.activeTask.id,
    status: 'waiting_input',
    resolve: (answer) => answers.push(answer),
  };
  await channel.receive(message('foreign', 'other'));
  assert.equal(answers.length, 0);
  await channel.receive(message('answer'));
  assert.equal(answers.length, 1);
  assert.equal(host.activeTask.origin.conversationId, owner);
  assert.notEqual(owner, other);
});
test('revoking a conversation stops only its tasks and blocks late delivery', async () => {
  const { channel, host, sent } = await ready(fixture());
  const key = await allow(channel);
  await channel.receive(message('task'));
  const task = host.state.tasks[0],
    count = sent.length;
  await channel.approve(key, false);
  assert.equal(task.status, 'canceled');
  await channel.deliver(task);
  assert.equal(sent.length, count);
  assert.equal(task.delivery, 'failed');
});
test('disconnecting stops this channel’s tasks without affecting desktop tasks', async () => {
  const { channel, host } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('channel-task'));
  const desktop = await host.enqueue({ prompt: 'Synthetic desktop task' });
  await channel.disconnect();
  assert.equal(host.state.tasks.find((task) => task.id === desktop.id).status, 'queued');
  assert.equal(host.state.tasks.find((task) => task.source === 'telegram').status, 'canceled');
});
test('changing bot credentials resets allowed conversations and prevents wrong-account delivery', async () => {
  const { channel, host, sent } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('first'));
  const task = host.state.tasks[0],
    previousAccount = channel.record.accountId,
    count = sent.length;
  const input = { channelId: channel.id, credentials: { token: '987654321:different_synthetic_token' } };
  assert.deepEqual(await host.channels.command('channels.saveAndConnect', input), {
    confirmationRequired: true,
  });
  assert.equal(channel.record.accountId, previousAccount);
  assert.equal(channel.enabled, true);
  await host.channels.command('channels.saveAndConnect', { ...input, confirmed: true });
  assert.notEqual(channel.record.accountId, previousAccount);
  assert.equal(channel.enabled, true);
  assert.deepEqual(channel.publicState().peers, []);
  await channel.receive(message('old-sender-new-message'));
  assert.equal(host.state.tasks.length, 1);
  task.status = 'completed';
  await channel.deliver(task);
  assert.equal(task.delivery, 'failed');
  assert.equal(sent.length, count);
});
test('removing an account while credential encryption is pending cannot restore the old login', async () => {
  const { channel, host } = fixture();
  let finish;
  const original = host.vault.seal;
  host.vault.seal = async (text) => {
    await new Promise((resolve) => {
      finish = resolve;
    });
    return original(text);
  };
  const saving = channel.configure({ token });
  await new Promise((resolve) => setImmediate(resolve));
  await channel.remove();
  finish();
  await assert.rejects(saving, /取消|canceled/);
  assert.equal(channel.publicState().bound, false);
});
test('forged task sources and disconnected channels fail before any phone tool or runtime starts', async () => {
  const { channel, host } = await ready(fixture());
  const key = await allow(channel);
  let calls = 0;
  await assert.rejects(
    host.enqueue({ prompt: 'x', source: 'telegram', channelId: 'qq', conversationId: key }),
  );
  await channel.receive(message('valid'));
  const task = host.state.tasks[0];
  host.activeTask = task;
  host.taskAbort = new AbortController();
  await channel.disconnect(false);
  host.mobile.call = async () => {
    calls++;
  };
  await assert.rejects(host.agentCall('mobile_list_apps', { device: 'fixture-phone' }));
  assert.equal(calls, 0);
});
test('unknown delivery results require explicit confirmation and submitted parts are not sent twice', async () => {
  const { channel, host, sent } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('first'));
  const task = host.state.tasks[0];
  task.status = 'completed';
  task.result = 'Synthetic result';
  channel.transport.sendText = async () => {
    throw new Error('network timeout');
  };
  await channel.deliver(task);
  assert.equal(task.delivery, 'unknown');
  await assert.rejects(host.channels.command('channels.resend', { channelId: 'telegram', id: task.id }));
  channel.transport.sendText = async (route, text) => sent.push({ route, text });
  await host.channels.command('channels.resend', { channelId: 'telegram', id: task.id, confirmed: true });
  const count = sent.length;
  await channel.deliver(task);
  assert.equal(sent.length, count);
});
test('a failed task sends a usable result without internal errors or task IDs', async () => {
  const { channel, host, sent } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('first'));
  const task = host.state.tasks[0];
  task.status = 'failed';
  task.error = 'MCP transport fixture failure';
  task.result = 'Partial result';
  await channel.deliver(task);
  assert.equal(task.delivery, 'submitted');
  assert.match(sent.at(-1).text, /Partial result/);
  assert.match(sent.at(-1).text, /会话记录/);
  assert.doesNotMatch(sent.at(-1).text, /任务记录/);
  assert.ok(!sent.at(-1).text.includes(task.error));
  assert.ok(!sent.at(-1).text.includes(task.id.slice(0, 8)));
});
test('iMessage has a clear platform gate and Matrix is explicitly experimental', () => {
  const { host } = fixture();
  const apple = new ManagedChannel(
    host,
    CHANNELS.find((entry) => entry.id === 'imessage'),
    { platform: 'win32' },
  );
  assert.equal(apple.publicState().available, false);
  assert.equal(CHANNELS.find((entry) => entry.id === 'matrix').experimental, true);
  assert.throws(() =>
    validateCredentials(
      CHANNELS.find((entry) => entry.id === 'wecom-app'),
      {
        corpId: 'x',
        agentId: '1',
        corpSecret: 'x',
        token: 'x',
        encodingAESKey: 'A'.repeat(43),
        callbackPort: '1',
      },
    ),
  );
});
test('provider errors redact token URL paths, signed URLs and additional platform secret fields', () => {
  for (const secret of ['123456789:synthetic', 'xapp-secret-value', 'signed-query-secret']) {
    const value = cleanError(
      `https://api.telegram.org/bot123456789:synthetic/getUpdates?token=signed-query-secret appSecret=xapp-secret-value`,
    );
    assert.ok(!value.includes(secret));
  }
});
test('a remote stop cancels an admitted message before media preparation can start phone work', async () => {
  const { channel, host, contexts } = await ready(fixture());
  await allow(channel);
  let entered;
  const loading = new Promise((resolve) => {
    entered = resolve;
  });
  const incoming = contexts[0].receive({
    ...message('media'),
    text: '',
    attachments: [
      {
        name: 'fixture.txt',
        load: ({ signal }) =>
          new Promise((_, reject) => {
            entered();
            signal.addEventListener('abort', () => reject(new Error('Download canceled')), { once: true });
          }),
      },
    ],
  });
  await loading;
  await contexts[0].receive({ ...message('stop-media'), text: '/stop' });
  await incoming;
  await channel.incoming;
  assert.equal(host.state.tasks.length, 1);
  assert.equal(host.state.tasks[0].status, 'canceled');
  assert.equal(host.state.tasks[0].actionCount, 0);
});

test('the foreground answers a new question while the previous message media is still blocked', async (t) => {
  const { channel, host, contexts, sent } = await ready(fixture());
  const model = host.state.models[0];
  Object.assign(model, { api: 'openai-completions', baseUrl: 'http://fixture.invalid/v1' });
  host.modelProfiles.resolve = async () => ({ model, key: '', headers: {} });
  host.memory = { search: async () => [] };
  host.dialogue = new ConversationAgent(host, {
    debounceMs: 0,
    generate: async ({ context }) => ({
      action: context.message.includes('progress')
        ? 'answer'
        : context.allowedActions[0] === 'execute'
          ? 'execute'
          : 'steer',
      text: context.message.includes('progress')
        ? 'The attachment is still being prepared.'
        : 'I will inspect the document after it is available.',
    }),
  });
  t.after(() => host.dialogue.close());
  t.after(() => channel.disconnect());
  await allow(channel);
  let release, enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  host.attachments.receive = async () => {
    enter();
    await new Promise((resolve) => {
      release = resolve;
    });
    return [];
  };
  await contexts[0].receive({
    ...message('slow'),
    text: 'Read this document',
    attachments: [{ id: 'synthetic' }],
  });
  await entered;
  try {
    await contexts[0].receive({ ...message('progress'), text: 'What is the progress?' });
    await channel.admitting;
    await host.dialogue.idle();
    const task = host.state.tasks[0];
    assert.equal(host.dialogue.blocked(task), true);
    assert.equal(task.inputPreparation.status, 'pending');
    assert.equal(task.updates[0].receipt.reply.action, 'answer');
    assert.ok(sent.some((entry) => entry.text === 'The attachment is still being prepared.'));
    assert.equal(task.actionCount, 0);
  } finally {
    release();
    await channel.incoming;
  }
  assert.equal(host.state.tasks[0].inputPreparation.status, 'ready');
});

test('new messages are recorded without canned replies while earlier preparation is blocked, and stop cancels them', async (t) => {
  const { channel, host, contexts, sent } = await ready(fixture());
  t.after(() => channel.disconnect());
  await allow(channel);
  let release, enter;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  host.attachments.receive = async () => {
    enter();
    await new Promise((resolve) => {
      release = resolve;
    });
    return [];
  };
  const first = contexts[0].receive({ ...message('blocked'), attachments: [{ id: 'synthetic-media' }] });
  await entered;
  await contexts[0].receive({ ...message('fast-steer'), text: 'Use the official website instead' });
  await contexts[0].receive({ ...message('fast-steer'), text: 'Use the official website instead' });
  assert.equal(sent.length, 0);
  assert.equal(channel.receipts.size, 2, 'duplicate provider events share the same admission receipt');
  assert.equal(host.state.tasks.length, 1);
  await contexts[0].receive({ ...message('stop-blocked'), text: '/stop' });
  release();
  await first;
  await channel.incoming;
  assert.equal(host.state.tasks.length, 1);
  assert.equal(
    host.state.tasks[0].status,
    'canceled',
    'stop retains the canceled admission without resuming it',
  );
});

test('receipt deduplication never reuses a previous account message after rebinding', async (t) => {
  const f = await ready(fixture());
  t.after(() => f.channel.disconnect());
  await allow(f.channel);
  await f.channel.receive({ ...message('reused-id'), text: 'Old account task' });
  await f.channel.configure({ token: '987654321:synthetic_rebound_token' });
  await f.channel.connect();
  await allow(f.channel);
  const before = f.sent.length;
  const oldReceipt = f.host.state.tasks[0].receipt;
  await f.channel.receive({ ...message('reused-id'), text: 'New account task' });
  assert.equal(f.sent.length, before);
  assert.equal(f.host.state.tasks[0].prompt, 'New account task');
  assert.notEqual(f.host.state.tasks[0].receipt, oldReceipt);
  assert.equal(f.host.state.tasks[0].receipt.text, undefined);
});
test('disconnecting the channel during route encryption cannot append a new queued task', async () => {
  const { channel, host } = await ready(fixture());
  await allow(channel);
  const original = host.vault.seal;
  let finish, entered;
  const sealing = new Promise((resolve) => {
    entered = resolve;
  });
  host.vault.seal = async (text) => {
    entered();
    await new Promise((resolve) => {
      finish = resolve;
    });
    return original(text);
  };
  const incoming = channel.receive(message('sealing'));
  await sealing;
  await channel.disconnect();
  finish();
  await incoming;
  assert.equal(host.state.tasks.length, 0);
});
test('rebinding during result-file reading cannot send the old attachment through a new account', async () => {
  const { channel, host, sent } = await ready(fixture());
  await allow(channel);
  await channel.receive(message('file-result'));
  const task = host.state.tasks[0];
  task.status = 'completed';
  task.result = 'File ready';
  task.outputFiles = [{ id: 'synthetic-file' }];
  let finish, entered;
  const reading = new Promise((resolve) => {
    entered = resolve;
  });
  host.attachments.materialize = async () => {
    entered();
    await new Promise((resolve) => {
      finish = resolve;
    });
    return {
      fileName: 'fixture.txt',
      bytes: Buffer.from('private fixture'),
      mimeType: 'text/plain',
      kind: 'file',
    };
  };
  const delivery = channel.deliver(task);
  await reading;
  await channel.configure({ token: '987654321:another_synthetic_test_bot_token' });
  await channel.connect();
  finish();
  await delivery;
  assert.equal(sent.filter((value) => value.file).length, 0);
  assert.equal(task.delivery, 'partial');
});
