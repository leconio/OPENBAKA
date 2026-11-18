import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteAccess } from '../../packages/host/src/remote-access.mjs';
import { handle } from '../../packages/host/src/commands/settings.mjs';

test('saving STUN keeps the host key bound to its existing broker', async () => {
  const broker = 'https://broker.example.test/p2p';
  for (const keySource of ['saved', 'file']) {
    const key = 'fixture-host-key';
    const host = {
      state: {},
      persist: async () => {},
      changed() {},
      vault: { seal: async (text) => 'sealed:' + text, open: async (text) => text.slice(7) },
    };
    const remote = (host.remoteAccess = new RemoteAccess(host, { env: {} }));
    remote.components = async () => ({});
    remote.checkNetwork = async () => remote.readiness;
    remote.localConfiguration = async () => (keySource === 'file' ? { broker, apiKey: key } : null);
    if (keySource === 'saved') await remote.saveConfiguration({ broker, apiKey: key });

    const snapshot = await handle(host, 'settings.network.mirror.save', {
      broker: broker + '/',
      stun: 'stun.example.test:5349',
    });
    const cfg = await remote.configuration();
    assert.equal(cfg.apiKey, key);
    assert.equal(cfg.tcpSTUN, 'stun.example.test:5349');
    assert.ok(!JSON.stringify(snapshot).includes(key));

    await handle(host, 'settings.network.mirror.save', { broker: 'https://new.example.test/p2p' });
    assert.equal((await remote.configuration()).temporaryRooms, true);
    assert.equal(host.state.remoteAccessConfig.key, undefined);
  }
});

test('remote configuration seals each instance key and never projects it into readiness', async () => {
  const host = {
    state: {},
    root: process.cwd(),
    dataDir: '.kaka/remote-config-fixture',
    changed() {},
    persist: async () => {},
    vault: { seal: async (text) => 'sealed:' + text, open: async (text) => text.slice(7) },
  };
  const remote = new RemoteAccess(host, { env: {} });
  remote.components = async () => ({ binary: 'synthetic-p2p', server: 'synthetic-server' });
  await remote.saveConfiguration({
    broker: 'https://private-broker.test/p2p',
    apiKey: 'synthetic-instance-key',
  });
  assert.equal(host.state.remoteAccessConfig.key, 'sealed:synthetic-instance-key');
  assert.equal(remote.readiness.ready, true);
  assert.ok(!JSON.stringify(remote.readiness).includes('synthetic-instance-key'));
  const cfg = await remote.configuration();
  assert.equal(cfg.apiKey, 'synthetic-instance-key');
  assert.equal(cfg.broker, 'https://private-broker.test/p2p');
  assert.equal(cfg.tcpSTUN, 'private-broker.test:3478');
  const saved = host.state.remoteAccessConfig;
  host.persist = async () => {
    throw Error('synthetic disk failure');
  };
  await assert.rejects(
    remote.saveConfiguration({ broker: 'https://other.test/p2p', apiKey: 'other-key' }),
    /disk/,
  );
  assert.equal(host.state.remoteAccessConfig, saved);
  for (const broker of [
    'http://localhost/p2p',
    'https://user:pass@broker.test/p2p',
    'https://broker.test/path',
    'https://broker.test/p2p/?token=private',
    'https://broker.test',
  ]) {
    await assert.rejects(remote.saveConfiguration({ broker, apiKey: 'key' }));
    assert.equal(host.state.remoteAccessConfig, saved);
  }
  await assert.rejects(remote.saveConfiguration({ broker: 'https://other.test/p2p', apiKey: '' }));
  host.persist = async () => {};
  await remote.saveConfiguration({ clear: true });
  assert.equal(await remote.configuration(), null);
  assert.equal(remote.readiness.ready, false);
  assert.equal(remote.readiness.configured, false);
  assert.deepEqual(host.state.remoteAccessConfig, { enabled: false });
});

test('a broker without a host key uses temporary rooms and survives a restart', async () => {
  const host = {
    state: {},
    root: process.cwd(),
    dataDir: '.kaka/remote-config-temporary',
    changed() {},
    persist: async () => {},
    vault: { seal: async () => 'unused', open: async () => 'unused' },
  };
  const remote = new RemoteAccess(host, { env: {} });
  remote.components = async () => ({ binary: 'synthetic-p2p', server: 'synthetic-server' });
  await remote.saveConfiguration({ broker: 'https://mirror.example.test/p2p/' });
  assert.deepEqual(host.state.remoteAccessConfig, {
    enabled: true,
    broker: 'https://mirror.example.test/p2p',
    temporaryRooms: true,
  });
  const restarted = new RemoteAccess(host, { env: {} });
  restarted.components = remote.components;
  const cfg = await restarted.configuration();
  assert.equal(cfg.broker, 'https://mirror.example.test/p2p');
  assert.equal(cfg.temporaryRooms, true);
  assert.equal(cfg.apiKey, undefined);
  assert.equal(cfg.tcpSTUN, 'mirror.example.test:3478');
  assert.deepEqual(cfg.udpSTUN, ['mirror.example.test:3478']);
});

test('a custom STUN address is saved, reused, and cleared back to the derived default', async () => {
  const host = {
    state: {},
    root: process.cwd(),
    dataDir: '.kaka/remote-config-stun',
    changed() {},
    persist: async () => {},
    vault: { seal: async () => 'unused', open: async () => 'unused' },
  };
  const remote = new RemoteAccess(host, { env: {} });
  remote.components = async () => ({ binary: 'synthetic-p2p', server: 'synthetic-server' });
  await remote.saveConfiguration({
    broker: 'https://mirror.example.test/p2p',
    stun: 'stun.example.test:5349',
  });
  assert.equal(host.state.remoteAccessConfig.tcpSTUN, 'stun.example.test:5349');
  assert.deepEqual(host.state.remoteAccessConfig.udpSTUN, ['stun.example.test:5349']);
  const restarted = new RemoteAccess(host, { env: {} });
  restarted.components = remote.components;
  let cfg = await restarted.configuration();
  assert.equal(cfg.tcpSTUN, 'stun.example.test:5349');
  assert.deepEqual(cfg.udpSTUN, ['stun.example.test:5349']);
  assert.equal((await restarted.configurationStatus()).readiness.stunCustom, true);
  await restarted.saveConfiguration({ broker: 'https://mirror.example.test/p2p', stun: '' });
  assert.equal(host.state.remoteAccessConfig.tcpSTUN, undefined);
  cfg = await restarted.configuration();
  assert.equal(cfg.tcpSTUN, 'mirror.example.test:3478');
  assert.deepEqual(cfg.udpSTUN, ['mirror.example.test:3478']);
});

test('mirror links require an explicitly configured broker, and the switch stops them', async () => {
  let closed = 0;
  const host = {
    state: { settings: {} },
    changed() {},
    persist: async () => {},
  };
  let compatible = false;
  let temporaryRooms = false;
  const remote = new RemoteAccess(host, {
    fetchImpl: async (url) => {
      assert.equal(url, 'https://mirror.example.test/p2p/api/health');
      return Response.json({
        protocolVersion: 2,
        transport: 'direct-only',
        temporaryRooms,
        invitationPolicy: compatible ? 'first-video-ip' : 'first-video-guest',
      });
    },
  });
  remote.localConfiguration = async () => ({ broker: 'https://mirror.example.test/p2p' });
  remote.components = async () => ({ binary: 'synthetic-host', server: 'synthetic-server' });
  remote.close = async () => closed++;
  remote.readFirewall = async (_binary, mode) => (mode === 'Request' ? 'canceled' : 'required');
  assert.equal((await remote.configuration()).temporaryRooms, true);
  assert.equal((await remote.checkNetwork()).service, 'unsupported');
  temporaryRooms = true;
  assert.equal((await remote.checkNetwork()).service, 'incompatible');
  assert.equal(await remote.checkBroker({ broker: 'https://mirror.example.test/p2p' }), 'incompatible');
  compatible = true;
  const status = await remote.checkNetwork();
  assert.equal(status.service, 'available');
  assert.equal(status.firewall, 'required');
  assert.equal(status.ready, true);
  assert.equal((await remote.allowFirewall()).permissionCanceled, true);
  assert.equal((await remote.setEnabled(false)).enabled, false);
  assert.equal(closed, 1);
  assert.equal(await remote.configuration(), null);
  assert.equal((await remote.setEnabled(true)).service, 'available');
  assert.equal(closed, 1);
  remote.localConfiguration = async () => null;
  assert.equal(await remote.configuration(), null);
  assert.equal((await remote.checkNetwork()).configured, false);
});
