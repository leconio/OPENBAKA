import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { Channels } from '../../packages/host/src/channels.mjs';
import { WechatChannel } from '../../packages/host/src/wechat.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function fixture(t) {
  const root = path.resolve('.kaka/release-regressions');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'case-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const old = { userId: 'synthetic-old', token: 'synthetic-token', baseUrl: 'https://example.invalid' };
  const host = new AppHost({
    root: process.cwd(),
    dataDir,
    vault: {
      seal: async (value) => value,
      open: async (value) => (value === 'old-sealed' ? JSON.stringify(old) : value),
    },
  });
  host.state = {
    settings: { language: 'zh-CN', queueLimit: 20, aliases: {} },
    tasks: [],
    sessions: [],
    schedules: [],
    pendingAttachmentDeletes: [],
    channelAccounts: {},
    models: [{ id: 'fixture', model: 'fixture', vision: true }],
    selectedModel: 'fixture',
    wechat: {
      credentials: 'old-sealed',
      enabled: true,
      autoConnect: true,
      screenshot: false,
      seen: ['old-message'],
      cursor: 'old-cursor',
      sessionId: 'old-session',
    },
  };
  host.queuePaused = true;
  host.persist = async () => {};
  host.changed = () => {};
  host.log = () => {};
  host.channels = new Channels(host);
  const channel = (host.wechat = host.channels.get('wechat-clawbot'));
  channel.credentials = old;
  channel.abort = new AbortController();
  channel.state.status = 'connected';
  channel.api = {
    pollLogin: async () => ({
      status: 'confirmed',
      userId: 'synthetic-new',
      bot_token: 'new-token',
      baseUrl: 'https://example.invalid',
    }),
    notifyStart: async () => {},
  };
  channel.loop = async () => {};
  const sent = [];
  channel.sendText = async (_route, text) => sent.push(text);
  return { host, channel, sent, dataDir, route: { userId: old.userId, contextToken: 'synthetic' } };
}

test('replacing WeChat resets account state, stops old work and never reuses its DSH session', async (t) => {
  const f = await fixture(t);
  await f.channel.receive('Old account goal', f.route);
  const oldTask = f.host.state.tasks[0];
  const oldAccount = f.host.state.wechat.accountId;
  await f.channel.pollLogin(new AbortController().signal);
  assert.notEqual(f.host.state.wechat.accountId, oldAccount);
  assert.equal(f.host.state.wechat.sessionId, null);
  assert.equal(f.host.state.wechat.cursor, undefined);
  assert.deepEqual(f.host.state.wechat.seen, []);
  assert.equal(f.channel.seen.size, 0);
  assert.equal(f.channel.publicState().enabled, true);
  assert.equal(f.channel.publicState().localFiles, false);
  assert.equal(f.host.state.wechat.screenshot, false);
  assert.equal(oldTask.status, 'canceled');
  await f.channel.receive('New account goal', { userId: 'synthetic-new', contextToken: 'new-context' });
  assert.notEqual(f.host.state.tasks[0].sessionId, oldTask.sessionId);
  assert.notEqual(f.host.state.tasks[0].origin.accountId, oldTask.origin.accountId);
  assert.equal(
    f.host.channelMessages.owns(oldTask, {
      source: 'wechat',
      channelId: 'wechat-clawbot',
      route: { accountId: f.host.state.wechat.accountId },
      sessionId: oldTask.sessionId,
    }),
    false,
  );
  assert.throws(() => f.host.channels.assertActive(oldTask));
  await assert.rejects(f.channel.openRoute(oldTask.route));
});

test('cancel during credential encryption cannot change memory or later persisted binding', async (t) => {
  const f = await fixture(t),
    sealing = deferred(),
    entered = deferred();
  const before = structuredClone(f.host.state.wechat);
  f.host.vault.seal = async () => {
    entered.resolve();
    return sealing.promise;
  };
  f.channel.loginAbort = new AbortController();
  const login = f.channel.pollLogin(f.channel.loginAbort.signal);
  await entered.promise;
  f.channel.cancelLogin();
  sealing.resolve('late-synthetic-sealed');
  await assert.rejects(login, { name: 'AbortError' });
  assert.deepEqual(f.host.state.wechat, before);
  let persisted;
  f.host.persist = async () => {
    persisted = structuredClone(f.host.state.wechat);
  };
  await f.host.persist();
  assert.deepEqual(persisted, before);
});

test('a refreshed QR wins even when the old encryption finishes last', async (t) => {
  const f = await fixture(t),
    pending = deferred(),
    entered = deferred();
  let qr = 0;
  f.channel.api.beginLogin = async () => ({
    qrcode: `qr-${++qr}`,
    qrcodeUrl: `https://example.invalid/qr-${qr}`,
  });
  f.channel.api.pollLogin = async ({ qrcode }) => ({
    status: 'confirmed',
    userId: qrcode,
    bot_token: qrcode,
    baseUrl: 'https://example.invalid',
  });
  f.host.vault.seal = async (value) => {
    if (JSON.parse(value).userId === 'qr-1') {
      entered.resolve();
      return pending.promise;
    }
    return value;
  };
  await f.channel.login();
  const first = f.channel.loginTask;
  await entered.promise;
  await f.channel.login();
  await f.channel.loginTask;
  const latest = f.host.state.wechat.credentials;
  pending.resolve(JSON.stringify({ userId: 'qr-1', token: 'obsolete' }));
  await first;
  assert.equal(f.host.state.wechat.credentials, latest);
  assert.equal(JSON.parse(latest).userId, 'qr-2');
});

test('failed account persistence restores the old binding and does not connect the replacement', async (t) => {
  const f = await fixture(t);
  const before = structuredClone(f.host.state.wechat);
  let connected = false;
  f.channel.api.notifyStart = async () => {
    connected = true;
  };
  f.host.persist = async () => {
    if (f.host.state.wechat.credentials !== before.credentials) throw Error('Synthetic storage failure');
  };
  await assert.rejects(f.channel.pollLogin(new AbortController().signal), /Synthetic storage failure/);
  assert.deepEqual(f.host.state.wechat, before);
  assert.equal(connected, false);
});

test('interrupted WeChat history is terminal for status and new-session commands', async (t) => {
  const f = await fixture(t);
  f.host.state.tasks.push({ id: 'old', source: 'wechat', status: 'interrupted' });
  await f.channel.receive('/status', f.route);
  assert.match(f.sent.at(-1), /没有正在处理/);
  await f.channel.receive('/new', f.route);
  assert.match(f.sent.at(-1), /新会话已准备好/);
  assert.equal(f.host.state.wechat.sessionId, null);
});

test('failed channel submissions remove unadopted attachments but keep accepted update references', async (t) => {
  const f = await fixture(t);
  f.host.channelMessages.submit = async () => {
    throw Error('Synthetic full queue');
  };
  await f.channel.receive('Rejected file', f.route, [{ bytes: Buffer.from('synthetic'), name: 'test.txt' }]);
  assert.deepEqual(
    await fs.readdir(f.host.attachments.root).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    }),
    [],
    'queue rejection happens before any attachment download',
  );
  const file = await f.host.attachments.write(Buffer.from('accepted'), 'accepted.txt');
  f.host.state.tasks.push({ id: 'task', updates: [{ attachments: [file] }] });
  await f.host.releaseAttachments([file]);
  assert.equal((await fs.readFile(f.host.attachments.file(file.id))).toString(), 'accepted');
});

test('generic post-submit errors are uncertain and resend requires explicit confirmation', async (t) => {
  const f = await fixture(t),
    channel = f.host.channels.get('telegram');
  channel.state.status = 'connected';
  channel.record.peers.peer = { label: 'Synthetic' };
  let accepted = 0;
  channel.transport = {
    sendText: async () => {
      accepted++;
      throw Error('unexpected end of JSON');
    },
  };
  const task = {
    id: 'delivery',
    status: 'completed',
    channelId: 'telegram',
    result: 'Synthetic',
    route: { accountId: channel.record.accountId, conversationId: 'peer' },
    screenshots: [],
  };
  f.host.state.tasks.push(task);
  await channel.deliver(task);
  assert.equal(task.delivery, 'unknown');
  await assert.rejects(f.host.channels.command('channels.resend', { channelId: 'telegram', id: task.id }));
  assert.equal(accepted, 1);
  await f.host.channels.command('channels.resend', { channelId: 'telegram', id: task.id, confirmed: true });
  assert.equal(accepted, 2);
});

test('connected channels can use files without a second capability switch and disconnection still stops work', async (t) => {
  const f = await fixture(t);
  await f.channel.receive('File goal', f.route);
  const task = (f.host.activeTask = f.host.state.tasks[0]);
  task.status = 'running';
  f.host.taskAbort = new AbortController();
  await f.host.agentCall('workspace_write', { path: 'test.txt', content: 'allowed' });
  assert.equal((await fs.readFile(path.join(f.host.workspace.root, 'test.txt'))).toString(), 'allowed');
  f.host.runtime = { cancel: async () => {} };
  await f.host.channels.setLocalAccess('wechat-clawbot', false);
  assert.equal(f.host.taskAbort.signal.aborted, false);
  await f.host.agentCall('workspace_read', { path: 'test.txt' });
  await f.channel.disconnect();
  assert.equal(f.host.taskAbort.signal.aborted, true);
  await assert.rejects(f.host.agentCall('workspace_read', { path: 'test.txt' }));
});

test('old WeChat polling cannot replace a pending account QR or revoke its existing task ownership', async (t) => {
  const f = await fixture(t),
    pending = deferred();
  f.channel.api.beginLogin = async () => ({
    qrcode: 'synthetic-qr',
    qrcodeUrl: 'https://example.invalid/qr',
  });
  f.channel.api.pollLogin = async () => pending.promise;
  await f.channel.login();
  let calls = 0;
  const controller = new AbortController();
  f.channel.api.getUpdates = async () => {
    if (calls++) controller.abort();
    return { ret: 0, msgs: [] };
  };
  await WechatChannel.prototype.loop.call(f.channel, controller.signal);
  assert.equal(f.channel.state.status, 'waiting_scan');
  assert.equal(f.channel.connectionStatus, 'connected');
  assert.doesNotThrow(() =>
    f.host.channels.assertActive({ source: 'wechat', origin: { accountId: f.host.state.wechat.accountId } }),
  );
  f.channel.cancelLogin();
  assert.equal(f.channel.state.status, 'connected');
});

test('a disconnected WeChat result fails before submission and can retry without uncertain-delivery confirmation', async (t) => {
  const f = await fixture(t);
  f.channel.sendText = WechatChannel.prototype.sendText;
  f.channel.connectionChanged('disconnected');
  let calls = 0;
  f.channel.api.sendText = async () => {
    calls++;
  };
  const task = {
    id: 'disconnected-result',
    source: 'wechat',
    channelId: 'wechat-clawbot',
    status: 'completed',
    route: f.route,
    result: 'Synthetic result',
    screenshots: [],
  };
  f.host.state.tasks.push(task);
  await f.channel.deliver(task);
  assert.equal(task.delivery, 'failed');
  assert.equal(calls, 0);
  f.channel.connectionChanged('connected');
  await f.host.command('wechat.resend', { id: task.id });
  assert.equal(task.delivery, 'submitted');
  assert.equal(calls, 1);
});

for (const mode of ['wechat-text', 'wechat-image', 'managed-text'])
  test(`${mode}: submission has a durable checkpoint before the external call and crash recovery requires confirmation`, async (t) => {
    const f = await fixture(t),
      accepted = deferred();
    f.host.state.settings.autoStart = false;
    f.host.state.wechat.autoConnect = false;
    f.host.persist = () => f.host.store.save(f.host.state);
    const task = {
      id: 'durable-delivery',
      source: 'wechat',
      channelId: 'wechat-clawbot',
      status: 'completed',
      route: f.route,
      result: 'Synthetic result',
      screenshots: [],
      updates: [],
    };
    let channel = f.channel;
    const stopAfterAccept = async () => {
      accepted.resolve();
      return new Promise(() => {});
    };
    if (mode === 'managed-text') {
      channel = f.host.channels.get('telegram');
      channel.state.status = 'connected';
      channel.record.peers.peer = { label: 'Synthetic' };
      task.source = task.channelId = 'telegram';
      task.route = { accountId: channel.record.accountId, conversationId: 'peer' };
      channel.transport = { sendText: stopAfterAccept };
    } else if (mode === 'wechat-image') {
      f.host.state.wechat.screenshot = true;
      task.screenshots = [
        { mimeType: 'image/png', data: Buffer.from('synthetic image bytes').toString('base64') },
      ];
      channel.sendText = async () => {};
      channel.api.sendImage = stopAfterAccept;
    } else channel.sendText = stopAfterAccept;
    task.updates = [{ id: 'interrupted-steer', text: 'Synthetic supplement', status: 'sending' }];
    f.host.state.tasks = [task];
    await f.host.persist();
    void channel.deliver(task);
    await accepted.promise;
    const durable = JSON.parse(await fs.readFile(f.host.store.file, 'utf8')).tasks[0];
    assert.equal(durable.delivery, 'sending');
    assert.equal(durable.deliveryParts[mode === 'wechat-image' ? 'image' : 'text'].status, 'sending');
    if (mode === 'wechat-image') assert.equal(durable.deliveryParts.text.status, 'submitted');
    const recovered = new AppHost({ root: process.cwd(), dataDir: f.dataDir, vault: f.host.vault });
    recovered.refreshDevices = async () => {};
    recovered.device.input.recover = async () => {};
    await recovered.initialize();
    t.after(() => recovered.close());
    const loaded = recovered.state.tasks[0];
    assert.equal(loaded.updates[0].status, 'unknown');
    assert.equal(loaded.delivery, 'unknown');
    assert.equal(loaded.deliveryParts[mode === 'wechat-image' ? 'image' : 'text'].status, 'unknown');
    if (mode === 'wechat-image') assert.equal(loaded.deliveryParts.text.status, 'submitted');
    await assert.rejects(
      recovered.command(mode === 'managed-text' ? 'channels.resend' : 'wechat.resend', {
        id: task.id,
        channelId: task.channelId,
      }),
      /确认/,
    );
  });

test('a partially received attachment whose cleanup is blocked enters the durable retry queue', async (t) => {
  const f = await fixture(t),
    unlink = fs.unlink;
  f.host.persist = () => f.host.store.save(f.host.state);
  let blocked = true;
  fs.unlink = async (file) => {
    if (blocked && String(file).startsWith(f.host.attachments.root + path.sep))
      throw Object.assign(Error('synthetic locked attachment'), { code: 'EPERM' });
    return unlink(file);
  };
  t.after(() => {
    fs.unlink = unlink;
  });
  await f.channel.receive('Partial download', f.route, [
    { name: 'first.txt', data: Buffer.from('synthetic') },
    {
      load: async () => {
        throw Error('second download failed');
      },
    },
  ]);
  assert.equal(f.host.state.tasks.length, 1);
  assert.equal(f.host.state.tasks[0].status, 'failed');
  assert.equal(f.host.state.pendingAttachmentDeletes.length, 1);
  assert.equal(JSON.parse(await fs.readFile(f.host.store.file, 'utf8')).pendingAttachmentDeletes.length, 1);
  const id = f.host.state.pendingAttachmentDeletes[0];
  blocked = false;
  await f.host.cleanArchived();
  await assert.rejects(fs.stat(f.host.attachments.file(id)), { code: 'ENOENT' });
  assert.deepEqual(f.host.state.pendingAttachmentDeletes, []);
});

for (const kind of ['image', 'file'])
  for (const retainCredentials of [false, true])
    test(`disconnected WeChat ${kind}, credentials retained=${retainCredentials}: local rejection is safe to retry`, async (t) => {
      const f = await fixture(t);
      f.host.state.wechat.screenshot = kind === 'image';
      const original = f.channel.credentials;
      f.channel.connectionChanged('disconnected');
      if (!retainCredentials) f.channel.credentials = null;
      let calls = 0;
      f.channel.api.sendImage = f.channel.api.sendFile = async () => {
        calls++;
      };
      const task = {
        id: 'retry-media',
        source: 'wechat',
        channelId: 'wechat-clawbot',
        status: 'completed',
        route: f.route,
        screenshots: [],
        deliveryParts: {
          text: { status: 'submitted' },
          image: { status: kind === 'image' ? 'pending' : 'skipped' },
        },
      };
      let key = 'image';
      if (kind === 'image')
        task.screenshots = [
          { mimeType: 'image/png', data: Buffer.from('synthetic image').toString('base64') },
        ];
      else {
        const file = await f.host.attachments.write(
          Buffer.from('synthetic file'),
          'result.txt',
          'text/plain',
        );
        task.outputFiles = [file];
        key = 'file:' + file.id;
      }
      f.host.state.tasks = [task];
      await f.channel.deliver(task);
      assert.equal(calls, 0);
      assert.equal(task.deliveryParts[key].status, 'failed');
      assert.equal(task.delivery, 'partial');
      f.channel.credentials = original;
      f.channel.connectionChanged('connected');
      await f.host.command('wechat.resend', { id: task.id });
      assert.equal(calls, 1);
      assert.equal(task.delivery, 'submitted');
    });

test('a local refusal after the first accepted WeChat text chunk remains uncertain for the whole text part', async (t) => {
  const f = await fixture(t);
  f.channel.sendText = WechatChannel.prototype.sendText;
  const route = { ...f.route, accountId: f.host.state.wechat.accountId };
  let calls = 0;
  f.channel.api.sendText = async () => {
    calls++;
    f.host.state.wechat.accountId = 'replacement-account';
  };
  await assert.rejects(
    f.channel.sendText(route, 'Synthetic long result. '.repeat(2000)),
    (error) => error.submissionStatus === 'unknown',
  );
  assert.equal(calls, 1);
});

test('attachment probe failures retain deletion ownership on disk before cleanup is attempted', async (t) => {
  const f = await fixture(t),
    lstat = fs.lstat;
  f.host.persist = () => f.host.store.save(f.host.state);
  const file = await f.host.attachments.write(Buffer.from('orphan fixture'), 'orphan.txt', 'text/plain');
  fs.lstat = async (target) => {
    if (target === f.host.attachments.file(file.id))
      throw Object.assign(Error('synthetic probe denied'), { code: 'EPERM' });
    return lstat(target);
  };
  t.after(() => {
    fs.lstat = lstat;
  });
  await assert.rejects(f.host.releaseAttachments([file]), /probe denied/);
  assert.deepEqual(JSON.parse(await fs.readFile(f.host.store.file, 'utf8')).pendingAttachmentDeletes, [
    file.id,
  ]);
  fs.lstat = lstat;
  await f.host.cleanArchived();
  await assert.rejects(fs.stat(f.host.attachments.file(file.id)), { code: 'ENOENT' });
  assert.deepEqual(f.host.state.pendingAttachmentDeletes, []);
});

test('startup orphan collection recovers an unrecorded failed cleanup and preserves backup-owned attachments', async (t) => {
  const f = await fixture(t);
  f.host.persist = () => f.host.store.save(f.host.state);
  const orphan = await f.host.attachments.write(Buffer.from('unrecorded orphan'), 'orphan.txt', 'text/plain');
  const protectedFile = await f.host.attachments.write(
    Buffer.from('backup input'),
    'backup.txt',
    'text/plain',
  );
  f.host.store.backupText = JSON.stringify({ tasks: [{ attachments: [protectedFile] }] });
  await f.host.pruneOrphanAttachments();
  await assert.rejects(fs.stat(f.host.attachments.file(orphan.id)), { code: 'ENOENT' });
  await fs.access(f.host.attachments.file(protectedFile.id));
});

test('retrying the same attachment after a failed queue save confirms durability before any filesystem probe', async (t) => {
  const f = await fixture(t),
    originalProbe = f.host.attachments.filesForCleanup.bind(f.host.attachments);
  const file = await f.host.attachments.write(Buffer.from('orphan'), 'orphan.txt', 'text/plain');
  let fail = true,
    probes = 0;
  f.host.persist = async () => {
    if (fail) {
      fail = false;
      throw Error('synthetic queue save failure');
    }
    return f.host.store.save(f.host.state);
  };
  f.host.attachments.filesForCleanup = async (ids) => {
    probes++;
    assert.ok(
      JSON.parse(await fs.readFile(f.host.store.file, 'utf8')).pendingAttachmentDeletes.includes(file.id),
    );
    return originalProbe(ids);
  };
  await assert.rejects(f.host.releaseAttachments([file]), /queue save failure/);
  assert.equal(probes, 0);
  await f.host.releaseAttachments([file]);
  assert.equal(probes, 1);
  await assert.rejects(fs.stat(f.host.attachments.file(file.id)), { code: 'ENOENT' });
});

test('concurrent channel cleanups cannot overwrite another cleanup retained after a failed probe', async (t) => {
  const f = await fixture(t),
    originalProbe = f.host.attachments.filesForCleanup.bind(f.host.attachments),
    entered = deferred(),
    resume = deferred();
  const a = await f.host.attachments.write(Buffer.from('a'), 'a.txt', 'text/plain');
  const b = await f.host.attachments.write(Buffer.from('b'), 'b.txt', 'text/plain');
  const journal = [];
  f.host.persist = async () => {
    journal.push(structuredClone(f.host.state.pendingAttachmentDeletes));
  };
  f.host.attachments.filesForCleanup = async (ids) => {
    if (ids.includes(a.id)) {
      entered.resolve();
      await resume.promise;
    }
    if (ids.includes(b.id)) throw Object.assign(Error('synthetic B probe failure'), { code: 'EPERM' });
    return originalProbe(ids);
  };
  const first = f.host.releaseAttachments([a]);
  await entered.promise;
  const second = f.host.releaseAttachments([b]);
  const failure = assert.rejects(second, /B probe failure/);
  await new Promise((resolve) => setImmediate(resolve));
  resume.resolve();
  await first;
  await failure;
  assert.deepEqual(f.host.state.pendingAttachmentDeletes, [b.id]);
  assert.deepEqual(journal.at(-1), [b.id]);
  await fs.access(f.host.attachments.file(b.id));
});
