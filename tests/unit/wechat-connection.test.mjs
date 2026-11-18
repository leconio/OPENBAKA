import test from 'node:test';
import assert from 'node:assert/strict';
import { WechatChannel } from '../../packages/host/src/wechat.mjs';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function fixture(saved = {}) {
  const events = [],
    loops = [],
    starts = [];
  const host = {
    state: {
      wechat: { credentials: 'synthetic-sealed-credentials', enabled: true, seen: [], ...saved },
      tasks: [],
    },
    vault: {
      open: async () =>
        JSON.stringify({
          baseUrl: 'https://weixin.example.test/',
          token: 'synthetic-private-token',
          userId: 'synthetic-owner',
        }),
    },
    persist: async () => {
      host.saved = structuredClone(host.state);
    },
    changed: () => events.push(channel.publicState()),
  };
  const channel = new WechatChannel(host);
  channel.api = {
    notifyStart: async (request) => {
      starts.push(request);
    },
  };
  channel.loop = async (signal) => {
    loops.push(signal);
  };
  return { host, channel, events, loops, starts };
}

test('a saved WeChat account starts disconnected rather than unbound', () => {
  const { channel } = fixture();
  assert.equal(channel.publicState().bound, true);
  assert.equal(channel.publicState().status, 'disconnected');
  assert.equal(fixture({ credentials: null }).channel.publicState().status, 'unbound');
});

test('startup restores a legacy WeChat account with reception on', async () => {
  const { host, channel, starts, loops } = fixture();
  await channel.restore();
  assert.equal(channel.publicState().status, 'connected');
  assert.equal(channel.publicState().enabled, true);
  assert.equal(host.saved.wechat.autoConnect, true);
  assert.equal(starts.length, 1);
  assert.equal(loops.length, 1);
  assert.ok(!JSON.stringify(channel.publicState()).includes('synthetic-private-token'));
});

test('startup restores reception for an auto-connected WeChat account with the old switch off', async () => {
  const { channel } = fixture({ enabled: false, autoConnect: true });
  await channel.restore();
  assert.equal(channel.publicState().status, 'connected');
  assert.equal(channel.publicState().enabled, true);
  assert.equal(channel.publicState().localFiles, false);
});

test('startup leaves unbound accounts and legacy paused accounts alone', async () => {
  for (const saved of [{ credentials: null }, { enabled: false }]) {
    const { channel, starts, loops } = fixture(saved);
    await channel.restore();
    assert.equal(starts.length, 0);
    assert.equal(loops.length, 0);
  }
});

test('an explicit WeChat disconnect remains disconnected after restart', async () => {
  const { host, channel } = fixture();
  await channel.connect();
  await channel.disconnect();
  assert.equal(channel.publicState().enabled, false);
  assert.equal(host.saved.wechat.autoConnect, false);
  const next = fixture(host.saved.wechat);
  await next.channel.restore();
  assert.equal(next.channel.publicState().status, 'disconnected');
  assert.equal(next.starts.length, 0);
  await next.channel.connect();
  assert.equal(next.host.saved.wechat.autoConnect, true);
});

test('application shutdown preserves WeChat connection intent for the next launch', async () => {
  const { host, channel } = fixture();
  await channel.connect();
  await channel.disconnect(false);
  await host.persist();
  const next = fixture(host.saved.wechat);
  await next.channel.restore();
  assert.equal(next.channel.publicState().status, 'connected');
  assert.equal(next.channel.publicState().enabled, true);
});

test('a rejected WeChat startup reports failure without losing the saved account or blocking retry', async () => {
  const { channel, events } = fixture();
  channel.api.notifyStart = async () => {
    throw new Error('Synthetic startup failure');
  };
  await assert.rejects(channel.restore(), /Synthetic startup failure/);
  assert.equal(channel.publicState().status, 'failed');
  assert.equal(channel.publicState().bound, true);
  assert.equal(channel.publicState().enabled, false);
  assert.equal(events.at(-1).error, 'Synthetic startup failure');
  channel.api.notifyStart = async () => {};
  await channel.connect();
  assert.equal(channel.publicState().status, 'connected');
  assert.equal(channel.publicState().enabled, true);
  assert.equal(channel.publicState().error, null);
});

test('a vault failure produces an actionable failed state rather than staying connecting', async () => {
  const { host, channel } = fixture();
  host.vault.open = async () => {
    throw new Error('Synthetic vault failure');
  };
  await assert.rejects(channel.restore(), /Synthetic vault failure/);
  assert.equal(channel.publicState().status, 'failed');
  assert.equal(channel.publicState().bound, true);
});

test('disconnecting while WeChat authorization is pending prevents a late connected status', async () => {
  const { channel, loops } = fixture();
  const pending = deferred(),
    entered = deferred();
  channel.api.notifyStart = async () => {
    entered.resolve();
    await pending.promise;
  };
  const connection = channel.connect();
  await entered.promise;
  await channel.disconnect();
  pending.resolve();
  await connection;
  assert.equal(channel.publicState().status, 'disconnected');
  assert.equal(loops.length, 0);
});

test('disconnecting while the vault opens prevents WeChat requests from starting afterwards', async () => {
  const { host, channel, starts } = fixture();
  const pending = deferred(),
    entered = deferred();
  const open = host.vault.open;
  host.vault.open = async () => {
    entered.resolve();
    await pending.promise;
    return open();
  };
  const connection = channel.connect();
  await entered.promise;
  await channel.disconnect();
  pending.resolve();
  await connection;
  assert.equal(channel.publicState().status, 'disconnected');
  assert.equal(starts.length, 0);
});

test('canceling startup while previous connection cleanup is pending prevents a delayed reconnect', async () => {
  const { host, channel, starts } = fixture();
  const pending = deferred();
  let closing = 0;
  host.remoteAccess = { close: () => (++closing === 1 ? pending.promise : Promise.resolve()) };
  const connection = channel.restore();
  await channel.disconnect();
  pending.resolve();
  await connection;
  assert.equal(channel.publicState().status, 'disconnected');
  assert.equal(host.state.wechat.autoConnect, false);
  assert.equal(starts.length, 0);
});

test('a late failed WeChat connection cannot overwrite a successful replacement', async () => {
  const { channel, loops } = fixture();
  const pending = deferred(),
    entered = deferred();
  let attempt = 0;
  channel.api.notifyStart = async () => {
    if (++attempt === 1) {
      entered.resolve();
      await pending.promise;
    }
  };
  const first = channel.connect();
  await entered.promise;
  await channel.connect();
  pending.reject(new Error('Synthetic stale connection failure'));
  await first;
  assert.equal(channel.publicState().status, 'connected');
  assert.equal(channel.publicState().error, null);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].aborted, false);
});

test('a recovered WeChat poll clears the earlier transient error', async () => {
  const { host, channel } = fixture();
  const controller = new AbortController();
  channel.abort = controller;
  channel.credentials = JSON.parse(await host.vault.open());
  channel.state.status = 'reconnecting';
  channel.state.error = 'Synthetic earlier timeout';
  channel.api.getUpdates = async () => ({ ret: 0, msgs: [] });
  host.changed = () => {
    if (channel.state.status === 'connected') controller.abort();
  };
  await WechatChannel.prototype.loop.call(channel, controller.signal);
  assert.equal(channel.publicState().status, 'connected');
  assert.equal(channel.publicState().error, null);
});

for (const stage of ['request', 'persist']) {
  test(`a WeChat poll completing after disconnect during ${stage} cannot resurrect the connection`, async () => {
    const { host, channel } = fixture();
    const controller = new AbortController(),
      pending = deferred(),
      entered = deferred();
    channel.abort = controller;
    channel.credentials = JSON.parse(await host.vault.open());
    channel.state.status = 'connected';
    channel.api.getUpdates = async () => {
      if (stage === 'request') {
        entered.resolve();
        await pending.promise;
      }
      return { ret: 0, msgs: [] };
    };
    host.persist = async () => {
      if (stage === 'persist') {
        entered.resolve();
        await pending.promise;
      }
    };
    const polling = WechatChannel.prototype.loop.call(channel, controller.signal);
    await entered.promise;
    await channel.disconnect(false);
    pending.resolve();
    await polling;
    assert.equal(channel.publicState().status, 'disconnected');
  });
}
