import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { installationSources } from '../../packages/host/src/app-install-sources.mjs';
import {
  InstallWeb,
  installPage,
  publicInstallResponse,
  publicInstallAddress,
} from '../../packages/host/src/app-install-web.mjs';
import { dialogueContext } from '../../packages/host/src/conversation-agent.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { playStoreListing } from '../../packages/host/src/app-setup.mjs';

function identityFixture() {
  const d = new DeviceManager({ root: '.', config: () => ({}), log: () => {} });
  d.connections.set('UU', { nonce: 'connection-one' });
  let androidId = '1234567890abcdef';
  d.shell = async (args) => (args[0] === 'getprop' ? '' : androidId);
  return { d, setId: (v) => (androidId = v) };
}
for (const [prompt, only, prefer] of [
  ['只用 Google Play 安装 VLC', true, true],
  ['从 Google Play 安装 VLC', false, true],
  ['安装 VLC，优先厂商商店，再 Google Play', false, false],
])
  test('source restriction follows user intent: ' + prompt, () => {
    const s = playStoreListing(prompt, 'VLC');
    assert.equal(s.onlyPlay, only);
    assert.equal(s.preferPlay, prefer);
  });
test('serial-less installation identity is stable only for the same transport and Android user identity', async () => {
  const f = identityFixture();
  const a = await f.d.setupIdentity('UU');
  assert.match(a, /^session:/);
  assert.equal(await f.d.setupIdentity('UU'), a);
  f.setId('fedcba0987654321');
  assert.notEqual(await f.d.setupIdentity('UU'), a);
  f.setId('1234567890abcdef');
  f.d.connections.set('UU', { nonce: 'connection-two' });
  assert.notEqual(await f.d.setupIdentity('UU'), a);
});
test('serial-less installation identity cannot be used to authorize saved unlock credentials', async () => {
  const f = identityFixture();
  await f.d.setupIdentity('UU');
  await assert.rejects(f.d.identity('UU'), { code: 'DEVICE_IDENTITY_UNAVAILABLE' });
});
test('physical serial identity remains unchanged', async () => {
  const f = identityFixture();
  f.d.shell = async () => 'hardware-serial';
  assert.equal(await f.d.setupIdentity('UU'), createHash('sha256').update('hardware-serial').digest('hex'));
});
test('missing Android identity or a transport replacement during reading cannot bind an installation', async () => {
  const f = identityFixture();
  f.setId('null');
  await assert.rejects(f.d.setupIdentity('UU'));
  f.d.shell = async (args) => {
    if (args[0] === 'getprop') return '';
    f.d.connections.set('UU', { nonce: 'replacement' });
    return '1234567890abcdef';
  };
  await assert.rejects(f.d.setupIdentity('UU'), { code: 'DEVICE_CONNECTION_CHANGED' });
});
test('installation identity propagates cancellation to both native queries', async () => {
  const f = identityFixture(),
    c = new AbortController();
  f.d.shell = async (_args, opts) => {
    assert.equal(opts.signal, c.signal);
    c.abort();
    opts.signal.throwIfAborted();
  };
  await assert.rejects(f.d.setupIdentity('UU', c.signal), { name: 'AbortError' });
});

test('MuMu is preferred over Play even when its Android manufacturer is spoofed as vivo', () => {
  const s = installationSources('vivo', new Set(['com.mumu.store', 'com.android.vending']));
  assert.deepEqual(
    s.filter((s) => s.installed && s.kind === 'store').map((s) => s.id),
    ['mumu', 'play'],
  );
  assert.ok(s.filter((s) => s.kind === 'web').every((s) => s.installed && s.transport === 'host'));
});
test('repeated install helper errors return to the model without a task-wide fuse', async () => {
  const h = new AppHost({ root: process.cwd(), dataDir: '.kaka/installation-fuse-unit', vault: {} });
  const t = {
    id: 't',
    sessionId: 's',
    status: 'running',
    source: 'desktop',
    devices: { deviceIds: ['UU'] },
    availableDevices: [{ id: 'UU', name: 'UU模拟器' }],
    skillsUsed: [],
    steps: [],
  };
  h.activeTask = t;
  h.taskAbort = new AbortController();
  h.state = { settings: { aliases: {} }, tasks: [t], channelAccounts: {} };
  h.requireConnectedPhone = () => {};
  h.preparePhoneForCall = async () => {};
  h.persist = async () => {};
  h.changed = () => {};
  let canceled = 0;
  h.runtime = {
    cancel: async () => {
      canceled++;
    },
  };
  h.appSetup.run = async () => {
    throw Object.assign(Error('recoverable helper failure'), { code: 'MODEL_CAN_RECOVER', retryable: false });
  };
  for (let i = 0; i < 5; i++)
    await assert.rejects(h.appSetupCall(t, 'mobile_install_app', { device: 'UU' }), /recoverable/);
  assert.equal(h.taskAbort.signal.aborted, false);
  assert.equal(canceled, 0);
  assert.equal(t.executionFailure, undefined);
});
test('foreground snapshot retains the bound alias and actual offline state without inferring a physical phone', () => {
  const t = {
    prompt: '使用UU',
    devices: { deviceIds: ['UU'] },
    availableDevices: [{ id: 'UU', name: 'UU模拟器', model: 'V2284A' }],
    status: 'running',
    steps: [],
  };
  const host = { state: { tasks: [t], settings: { aliases: { UU: 'UU模拟器' } } }, devices: [] };
  const c = dialogueContext(t, null, host);
  assert.deepEqual(c.task.boundDevices, [
    { id: 'UU', name: 'UU模拟器', model: 'V2284A', connection: 'disconnected', type: 'unknown' },
  ]);
  host.devices = [{ serial: 'UU', model: 'V2284A', state: 'device' }];
  assert.equal(dialogueContext(t, null, host).task.boundDevices[0].connection, 'device');
  t.devices.deviceIds = [];
  const fresh = dialogueContext(t, null, host);
  assert.equal(fresh.task.boundDevices.length, 0);
  assert.equal(fresh.task.availableDevices[0].name, 'UU模拟器');
  assert.equal(fresh.task.availableDevices[0].connection, 'device');
});

const response = (text, headers = {}) => Object.assign(Readable.from([Buffer.from(text)]), { headers });
for (const [address, family, allowed] of [
  ['213.36.253.2', 4, true],
  ['20.205.243.166', 4, true],
  ['::ffff:213.36.253.2', 6, true],
  ['127.0.0.1', 4, true],
  ['192.0.2.1', 4, true],
  ['::ffff:127.0.0.1', 6, true],
  ['::1', 6, true],
])
  test('publisher address policy ' + address, () =>
    assert.equal(publicInstallAddress(address, family), allowed),
  );
test('publisher page parsing exposes APK links while stripping script instructions', () => {
  const p = installPage(
    '<script>SECRET SCRIPT</script><a href="vlc.apk?x=1&amp;y=2">VLC</a>',
    'https://example.org/releases/',
  );
  assert.equal(p.links[0].url, 'https://example.org/releases/vlc.apk?x=1&y=2');
  assert.ok(!p.text.includes('SECRET SCRIPT'));
});
test('direct APK links need no page-read prerequisite and release owned bytes after use', async () => {
  const w = new InstallWeb({
    request: async (url) => ({ url: new URL(url), response: response('APK fixture') }),
  });
  const signal = new AbortController().signal;
  try {
    const result = await w.download({}, 'https://example.org/app.apk', signal, async (source) => {
      assert.equal(await fs.readFile(source.file, 'utf8'), 'APK fixture');
      return { status: 'installed' };
    });
    assert.equal(result.status, 'installed');
    assert.equal(w.downloads.entries.size, 0);
  } finally {
    await w.close();
  }
});
test('large content-length metadata does not prohibit an APK download', async () => {
  const w = new InstallWeb({
    request: async (url) => ({
      url: new URL(url),
      response: response('APK fixture', { 'content-length': String(600 * 1024 * 1024) }),
    }),
  });
  try {
    assert.equal(
      (
        await w.download({}, 'https://example.org/app.apk', new AbortController().signal, async () => ({
          status: 'installed',
        }))
      ).status,
      'installed',
    );
  } finally {
    await w.close();
  }
});
