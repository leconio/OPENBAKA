import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Channels } from '../../packages/host/src/channels.mjs';
import { ManagedChannel } from '../../packages/host/src/channels/managed.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { CHANNELS } from '../../packages/host/src/channels/catalog.mjs';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function until(predicate) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Channel fixture timeout');
    await tick();
  }
}
function credentials(definition) {
  const input = Object.fromEntries(
    definition.fields.filter((field) => !field.optional).map((field) => [field.id, `synthetic_${field.id}`]),
  );
  if (definition.id === 'telegram') input.token = '123456789:synthetic_channel_test_token';
  if (definition.id === 'slack')
    Object.assign(input, { botToken: 'xoxb-synthetic', appToken: 'xapp-synthetic' });
  if (definition.id === 'matrix') input.homeserver = 'https://matrix.example.test';
  if (definition.id === 'wecom-app')
    Object.assign(input, { agentId: '100001', encodingAESKey: 'A'.repeat(43) });
  return input;
}
function fixture({ saved, platform = 'darwin', factory, dataDir } = {}) {
  const contexts = [],
    stops = [],
    logs = [];
  const host = {
    dataDir: dataDir || path.resolve('.kaka/unit-channel-lifecycle'),
    state: saved
      ? structuredClone(saved)
      : {
          settings: { aliases: {} },
          channelAccounts: {},
          wechat: { enabled: false },
          tasks: [],
        },
    devices: [{ serial: 'synthetic-phone', state: 'device' }],
    selectedModel: () => ({ id: 'synthetic-model' }),
    vault: {
      seal: async (text) => Buffer.from(text).toString('base64'),
      open: async (text) => Buffer.from(text, 'base64').toString(),
    },
    persist: async () => {
      host.saved = structuredClone(host.state);
    },
    changed: () => {},
    log: (id, message) => logs.push({ id, message: String(message) }),
    stopTask: async (id) => {
      stops.push(id);
      const task = host.state.tasks.find((item) => item.id === id);
      if (task) task.status = 'canceled';
    },
  };
  host.channels = new Channels(host);
  for (const definition of CHANNELS)
    host.channels.adapters.set(
      definition.id,
      new ManagedChannel(host, definition, {
        platform,
        transportFactory: async (id, config, context) => {
          contexts.push({ id, config, context });
          return factory
            ? factory(id, config, context)
            : {
                start: async () => context.status('connected', { account: 'Synthetic account' }),
                stop: async () => {},
              };
        },
      }),
    );
  return { host, contexts, stops, logs, channel: host.channels.get('telegram') };
}
async function configure(f, id = 'telegram') {
  const channel = f.host.channels.get(id);
  await channel.configure(credentials(channel.definition));
  return channel;
}

test('all managed channels receive on connection without a separate switch, phone, or model', async (t) => {
  for (const definition of CHANNELS)
    await t.test(definition.id, async () => {
      const f = fixture();
      f.host.devices = [];
      f.host.selectedModel = () => assert.fail('Connecting must not require a model');
      const channel = await configure(f, definition.id);
      assert.equal(channel.publicState().enabled, false);
      await channel.connect();
      assert.equal(channel.publicState().enabled, true);
      assert.equal(channel.record.localFiles, false);
      await channel.disconnect();
      assert.equal(channel.publicState().enabled, false);
    });
});

test('all eleven managed channels restore their connection and peer permissions after shutdown', async (t) => {
  for (const definition of CHANNELS)
    await t.test(definition.id, async () => {
      const f = fixture(),
        channel = await configure(f, definition.id);
      await channel.connect();
      channel.record.peers.owner = { label: 'Synthetic approved owner' };
      channel.record.sessions.owner = 'synthetic-session';
      const accountId = channel.record.accountId;
      await f.host.channels.disconnectAll();
      const next = fixture({ saved: f.host.saved });
      await next.host.channels.restore();
      const restored = next.host.channels.get(definition.id);
      assert.equal(restored.publicState().status, 'connected');
      assert.equal(restored.enabled, true);
      assert.equal(restored.record.accountId, accountId);
      assert.ok(restored.record.peers.owner);
      assert.equal(restored.record.sessions.owner, 'synthetic-session');
      assert.equal(next.contexts.length, 1);
      assert.equal(next.host.state.tasks.length, 0);
      await next.host.channels.disconnectAll();
    });
});

test('reconnecting resumes reception and does not cancel this channel’s queued work', async () => {
  const f = fixture(),
    channel = await configure(f);
  await channel.connect();
  f.host.state.tasks.push({ id: 'queued', channelId: 'telegram', status: 'queued' });
  const firstSignal = f.contexts[0].context.signal;
  await channel.connect();
  assert.equal(channel.enabled, true);
  assert.equal(f.host.state.tasks[0].status, 'queued');
  assert.deepEqual(f.stops, []);
  assert.equal(firstSignal.aborted, true);
  await channel.disconnect();
});

test('an explicit disconnect persists across restarts and reception resumes after connecting again', async () => {
  const f = fixture(),
    channel = await configure(f);
  await channel.connect();
  await channel.disconnect();
  const next = fixture({ saved: f.host.saved });
  await next.host.channels.restore();
  assert.equal(next.channel.state.status, 'disconnected');
  assert.equal(next.channel.record.autoConnect, false);
  assert.equal(next.channel.publicState().enabled, false);
  assert.equal(next.contexts.length, 0);
  await next.channel.connect();
  assert.equal(next.channel.enabled, true);
  await next.channel.disconnect(false);
});

test('startup restores reception for an auto-connected channel with the old receive switch off', async () => {
  const f = fixture(),
    channel = await configure(f);
  await channel.connect();
  channel.record.enabled = false;
  channel.record.peers.owner = { label: 'Synthetic approved owner' };
  await f.host.channels.disconnectAll();
  const next = fixture({ saved: f.host.saved });
  await next.host.channels.restore();
  assert.equal(next.channel.state.status, 'connected');
  assert.equal(next.channel.enabled, true);
  assert.deepEqual(next.channel.publicState().peers, [{ id: 'owner', label: 'Synthetic approved owner' }]);
  await next.host.channels.disconnectAll();
});

test('legacy enabled accounts migrate to restore, but new unconnected configurations do not auto-connect', async () => {
  const f = fixture(),
    channel = await configure(f);
  await channel.restore();
  assert.equal(f.contexts.length, 0);
  delete channel.record.autoConnect;
  channel.record.enabled = true;
  await channel.restore();
  assert.equal(channel.enabled, true);
  assert.equal(channel.record.autoConnect, true);
  await channel.disconnect(false);
});

test('Windows skips a saved iMessage connection without changing its authorization', async () => {
  const f = fixture({ platform: 'win32' }),
    channel = await configure(f, 'telegram');
  const imessage = f.host.channels.get('imessage');
  imessage.record.sealed = await f.host.vault.seal('{}');
  imessage.record.autoConnect = true;
  await f.host.channels.restore();
  assert.equal(f.contexts.length, 0);
  assert.equal(imessage.record.autoConnect, true);
  assert.equal(imessage.publicState().enabled, false);
  assert.equal(channel.state.status, 'disconnected');
});

test('a failed channel restore does not prevent other accounts from reconnecting', async () => {
  const f = fixture({
    factory: async (id, config, context) => {
      if (id === 'telegram') throw new Error(`Synthetic invalid token ${config.token}`);
      return { start: async () => context.status('connected'), stop: async () => {} };
    },
  });
  for (const id of ['telegram', 'discord']) {
    const channel = await configure(f, id);
    channel.record.autoConnect = true;
  }
  await f.host.channels.restore();
  assert.equal(f.channel.state.status, 'failed');
  assert.equal(f.channel.record.autoConnect, true);
  assert.equal(f.host.channels.get('discord').enabled, true);
  assert.ok(!JSON.stringify(f.logs).includes(credentials(f.channel.definition).token));
  await f.host.channels.disconnectAll();
});

test('canceling during credential decryption cannot recreate a connecting state or start a transport', async () => {
  const f = fixture(),
    channel = await configure(f),
    pending = deferred(),
    entered = deferred();
  const open = f.host.vault.open;
  f.host.vault.open = async (value) => {
    entered.resolve();
    await pending.promise;
    return open(value);
  };
  const connection = channel.connect();
  await entered.promise;
  await channel.disconnect();
  pending.resolve();
  await connection;
  assert.equal(channel.state.status, 'disconnected');
  assert.equal(channel.record.autoConnect, false);
  assert.equal(f.contexts.length, 0);
});

test('removing an account during decryption cannot restore its credentials or state', async () => {
  const f = fixture(),
    channel = await configure(f),
    pending = deferred(),
    entered = deferred();
  const open = f.host.vault.open;
  f.host.vault.open = async (value) => {
    entered.resolve();
    await pending.promise;
    return open(value);
  };
  const connection = channel.connect();
  await entered.promise;
  await channel.remove();
  pending.resolve();
  await connection;
  assert.equal(channel.state.status, 'unbound');
  assert.equal(channel.publicState().bound, false);
  assert.equal(f.contexts.length, 0);
});

test('a late failed connection cannot overwrite the successful replacement or clear its transport', async () => {
  const cleanup = deferred(),
    entered = deferred();
  let attempt = 0,
    stopCalls = 0,
    replacement;
  const f = fixture({
    factory: async (_id, _config, context) => {
      if (++attempt === 1)
        return {
          start: async () => {
            throw new Error('Synthetic old failure');
          },
          stop: async () => {
            if (++stopCalls === 1) {
              entered.resolve();
              await cleanup.promise;
            }
          },
        };
      return (replacement = { start: async () => context.status('connected'), stop: async () => {} });
    },
  });
  const channel = await configure(f);
  const first = channel.connect().catch(() => {});
  await entered.promise;
  await channel.connect();
  assert.equal(channel.state.status, 'connected');
  cleanup.resolve();
  await first;
  assert.equal(channel.state.status, 'connected');
  assert.equal(channel.state.error, null);
  assert.equal(channel.transport, replacement);
  f.contexts[0].context.status('failed', { error: 'Synthetic stale SDK event' });
  assert.equal(channel.state.status, 'connected');
  await channel.disconnect(false);
});

test('a canceled transport factory closes its late result without publishing state', async () => {
  const loading = deferred(),
    entered = deferred();
  let starts = 0,
    closes = 0;
  const f = fixture({
    factory: async () => {
      entered.resolve();
      await loading.promise;
      return {
        start: async () => {
          starts++;
        },
        stop: async () => {
          closes++;
        },
      };
    },
  });
  const channel = await configure(f),
    connection = channel.connect();
  await entered.promise;
  await channel.disconnect();
  loading.resolve();
  await connection;
  assert.equal(starts, 0);
  assert.equal(closes, 1);
  assert.equal(channel.state.status, 'disconnected');
});

test('a vault failure is visible and a subsequent connection can recover', async () => {
  const f = fixture(),
    channel = await configure(f),
    open = f.host.vault.open;
  f.host.vault.open = async () => {
    throw new Error('Synthetic vault failure');
  };
  await assert.rejects(channel.connect(), /Synthetic vault failure/);
  assert.equal(channel.state.status, 'failed');
  f.host.vault.open = open;
  await channel.connect();
  assert.equal(channel.state.status, 'connected');
  await channel.disconnect(false);
});

test('WhatsApp reauthorization creates a fresh QR session and removes only the old account cache', async (t) => {
  const root = path.resolve('.kaka/unit-channel-lifecycle');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'whatsapp-'));
  t.after(async () => {
    assert.ok(dataDir.startsWith(root + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  let attempt = 0;
  const finishLogin = deferred();
  const f = fixture({
    dataDir,
    factory: async (_id, _config, context) => ({
      start: async () => {
        if (++attempt === 2) {
          context.qr('data:image/png;base64,synthetic');
          await finishLogin.promise;
        }
        context.status('connected');
      },
      stop: async () => {},
    }),
  });
  const channel = await configure(f, 'whatsapp');
  await channel.connect();
  channel.record.peers.owner = { label: 'Old account peer' };
  const oldAccount = channel.record.accountId,
    oldDirectory = f.contexts[0].context.dataDir;
  await fs.mkdir(oldDirectory, { recursive: true });
  await fs.writeFile(path.join(oldDirectory, 'state.json'), 'synthetic old login');
  const otherDirectory = path.join(dataDir, 'channels', 'whatsapp', 'synthetic-other-account');
  await fs.mkdir(otherDirectory, { recursive: true });
  await fs.writeFile(path.join(otherDirectory, 'keep'), 'synthetic unrelated cache');
  await channel.login();
  await until(() => channel.state.status === 'waiting_scan');
  assert.notEqual(channel.record.accountId, oldAccount);
  assert.notEqual(f.contexts[1].context.dataDir, oldDirectory);
  assert.deepEqual(channel.record.peers, {});
  assert.equal(channel.enabled, false);
  await assert.rejects(fs.stat(oldDirectory), { code: 'ENOENT' });
  assert.ok(await fs.stat(path.join(otherDirectory, 'keep')));
  finishLogin.resolve();
  await channel.loginTask;
  assert.equal(channel.state.status, 'connected');
  assert.equal(channel.enabled, true);
  await channel.disconnect(false);
});

test('the real host startup and shutdown path restores saved channels independently of the model runtime', async (t) => {
  const root = path.resolve('.kaka/unit-channel-lifecycle');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'host-restart-'));
  const seed = fixture();
  seed.host.state.settings.autoStart = false;
  for (const id of ['telegram', 'discord']) {
    const channel = await configure(seed, id);
    channel.record.autoConnect = true;
    channel.record.peers.owner = { label: 'Synthetic approved owner' };
  }
  await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(seed.host.state));
  const restore = Channels.prototype.restore,
    hosts = [],
    connections = [];
  let restoring;
  Channels.prototype.restore = function () {
    for (const [id, adapter] of this.adapters)
      if (adapter instanceof ManagedChannel) {
        adapter.transportFactory = async (_id, _credentials, context) => ({
          start: async () => {
            connections.push(id);
            context.status('connected');
          },
          stop: async () => {},
        });
      }
    return (restoring = restore.call(this));
  };
  t.after(async () => {
    Channels.prototype.restore = restore;
    for (const host of hosts) if (!host.closing && host.server) await host.close();
    assert.ok(dataDir.startsWith(root + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  for (let launch = 0; launch < 2; launch++) {
    const host = new AppHost({ root: process.cwd(), dataDir, vault: seed.host.vault });
    host.refreshDevices = async () => [];
    hosts.push(host);
    restoring = null;
    await host.initialize();
    assert.ok(restoring, 'initialize must invoke channel restoration');
    await restoring;
    assert.equal(host.service.status, 'stopped');
    for (const id of ['telegram', 'discord']) {
      assert.equal(host.channels.get(id).enabled, true);
      assert.ok(host.channels.get(id).record.peers.owner);
    }
    await host.close();
    const saved = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(saved.channelAccounts.telegram.autoConnect, true);
    assert.equal(saved.channelAccounts.discord.autoConnect, true);
  }
  assert.deepEqual(connections.sort(), ['discord', 'discord', 'telegram', 'telegram']);
});
