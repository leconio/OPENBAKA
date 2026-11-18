import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { WechatChannel } from '../../packages/host/src/wechat.mjs';
import { RemoteAccess } from '../../packages/host/src/remote-access.mjs';

test('broker configuration keeps the p2p base path and derives STUN endpoints', () => {
  const remote = new RemoteAccess({});
  const cfg = remote.validateConfiguration({
    broker: 'https://mirror.example.test/p2p/',
    apiKey: 'synthetic',
  });
  assert.equal(cfg.broker, 'https://mirror.example.test/p2p');
  assert.equal(cfg.temporaryRooms, undefined);
  assert.equal(cfg.apiKey, 'synthetic');
  assert.equal(cfg.tcpSTUN, 'mirror.example.test:3478');
  assert.deepEqual(cfg.udpSTUN, ['mirror.example.test:3478']);
  const temporary = remote.validateConfiguration({ broker: 'https://mirror.example.test/p2p' });
  assert.equal(temporary.temporaryRooms, true);
  assert.equal(temporary.apiKey, undefined);
  assert.equal(
    remote.validateConfiguration({
      broker: 'https://mirror.example.test/p2p',
      tcpSTUN: '198.51.100.3:3478',
    }).tcpSTUN,
    '198.51.100.3:3478',
  );
  for (const broker of [
    'https://example.com',
    'https://example.com/other',
    'https://example.com/p2p/s/room',
    'https://example.com/p2p?key=secret',
    'https://example.com/p2p#secret',
    'http://example.com/p2p',
  ])
    assert.throws(() => remote.validateConfiguration({ broker, apiKey: 'synthetic' }));
});

test('saving broker credentials preserves the private transport profile without importing old credentials', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-remote-config-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'profile.json');
  const profile = {
    broker: 'https://old.example.invalid/p2p',
    tcpBindPort: 41400,
    tcpSTUN: '198.51.100.3:3478',
    tcpFallbacks: ['198.51.100.4:3478'],
    httpKeepalive: 'anchor.example.invalid:80',
    scrcpyServerPath: path.join(directory, 'scrcpy-server'),
    unrelatedSecret: 'must-not-be-imported',
  };
  await fs.writeFile(file, JSON.stringify(profile));
  const sealed = new Map();
  const host = {
    root: directory,
    dataDir: directory,
    state: {},
    vault: {
      seal: async (v) => {
        sealed.set('sealed-key', v);
        return 'sealed-key';
      },
      open: async (v) => sealed.get(v),
    },
    persist: async () => {},
    changed: () => {},
  };
  const remote = new RemoteAccess(host, { env: { KAKA_P2P_CONFIG: file } });
  remote.components = async () => ({ binary: 'synthetic', server: 'synthetic' });
  await remote.saveConfiguration({
    broker: 'https://new.example.invalid/p2p',
    apiKey: 'synthetic-new-key',
  });
  const cfg = await remote.configuration();
  assert.equal(cfg.broker, 'https://new.example.invalid/p2p');
  assert.equal(cfg.apiKey, 'synthetic-new-key');
  for (const field of ['tcpBindPort', 'tcpSTUN', 'tcpFallbacks', 'httpKeepalive', 'scrcpyServerPath'])
    assert.deepEqual(cfg[field], profile[field]);
  assert.equal(cfg.unrelatedSecret, undefined);
  assert.ok(!JSON.stringify(host.state).includes('synthetic-new-key'));
  assert.equal(remote.readiness.ready, true);
  for (const bad of [
    null,
    [],
    { tcpBindPort: -1 },
    { tcpBindPort: true },
    { tcpBindPort: 65536 },
    { tcpFallbacks: 'bad' },
  ]) {
    await fs.writeFile(file, JSON.stringify(bad));
    await assert.rejects(remote.configuration(), /配置无效/);
  }
  await fs.writeFile(file, JSON.stringify(profile));
  host.state.remoteAccessConfig = { enabled: false };
  assert.equal((await remote.configuration()).temporaryRooms, true);
  host.state.settings = { mirrorLinksEnabled: false };
  assert.equal(await remote.configuration(), null);
});

function fixture() {
  const host = new AppHost({
    root: process.cwd(),
    dataDir: '.kaka/unit-remote',
    vault: { seal: async (value) => value, open: async (value) => value },
  });
  const events = [],
    sent = [];
  const task = {
    id: 'task-A',
    sessionId: 'session-A',
    channelId: 'wechat-clawbot',
    source: 'wechat',
    route: { userId: 'owner' },
    status: 'running',
    devices: { deviceIds: ['phone-A'] },
    steps: [],
    model: { vision: false },
  };
  host.state = { settings: { aliases: {} }, tasks: [task], wechat: { enabled: true } };
  host.devices = [{ serial: 'phone-A', state: 'device', model: 'Synthetic phone' }];
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.changed = () => {};
  host.snapshot = () => ({});
  host.persist = async () => {
    host.saved = JSON.stringify(host.state);
  };
  host.log = (component, message) => events.push([component, message]);
  host.media.cancelCaptures = async () => {};
  host.device.input.restoreAll = async () => events.push('restore-input');
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  host.prepareManualPhone = async () => ({ screenOff: true, locked: false });
  host.mirror.releaseInput = async () => events.push('release-input');
  host.wechat = new WechatChannel(host);
  task.origin = { accountId: host.state.wechat.accountId };
  host.wechat.credentials = { userId: 'owner' };
  host.wechat.state.status = 'connected';
  host.wechat.sendText = async (route, text) => {
    await host.wechat.openRoute(route);
    sent.push({ route, text });
  };
  host.channels = {
    assertActive(value) {
      if (value.source !== 'wechat' || !host.state.wechat.enabled) throw Error('Channel disabled');
    },
    forTask: () => host.wechat,
  };
  const remote = host.remoteAccess;
  const invite = {
    url: 'https://viewer.example.test/s/abcdefghijklmnopqrstuvwx',
    password: 'synthetic-access-code',
    expiresAt: Date.now() + 900000,
    deviceName: 'Synthetic phone',
    control: true,
  };
  remote.start = async () => {
    remote.broker = 'https://viewer.example.test';
  };
  remote.api = async (url, body) => {
    events.push({ url, body });
    if (url === '/api/share') return { share: invite };
    return { mode: body?.grant ? 'control' : 'view' };
  };
  const open = async () => {
    await remote.openAndSend(task, 'phone-A');
    clearInterval(remote.timer);
  };
  return { host, task, remote, sent, events, invite, open };
}

test('the model sends a viewing invitation without pausing or exposing its credentials in tool output', async () => {
  const { host, task, remote, sent, events, invite } = fixture();
  const result = await host.agentCall('share_phone', { device: 'phone-A' });
  clearInterval(remote.timer);
  assert.equal(task.status, 'running');
  assert.equal(Boolean(host.manual), false);
  assert.equal(remote.snapshot().mode, 'view');
  assert.match(sent[0].text, /https:\/\/viewer/);
  const link = sent[0].text.split('\n').find((line) => line.startsWith('https://'));
  assert.equal(new URLSearchParams(new URL(link).hash.slice(1)).get('key'), invite.password);
  assert.ok(!sent[0].text.includes('访问密码'));
  assert.ok(!JSON.stringify(result).includes(invite.password));
  assert.ok(!JSON.stringify(remote.snapshot()).includes(invite.url));
  assert.ok(!JSON.stringify(host.state).includes(invite.password));
  assert.deepEqual(events[0].body, {
    serial: 'phone-A',
    deviceName: 'Synthetic phone',
    minutes: 15,
    control: true,
    viewerUnlock: false,
  });
});

test('an active link remains available until the user explicitly requests a replacement', async () => {
  const { host, task, remote, sent, invite, open } = fixture();
  const api = remote.api;
  let consumed = false;
  remote.api = async (url, body) => {
    if (url === '/api/state?view=share') return { share: { invitationStarted: consumed } };
    return api(url, body);
  };
  invite.oneTime = true;
  await open();
  const old = remote.current;
  await open();
  assert.equal(remote.current, old);
  consumed = true;
  await open();
  assert.equal(remote.current, old);
  invite.url = 'https://viewer.example.test/s/' + 'z'.repeat(24);
  await remote.openAndSend(task, 'phone-A', '', { replace: true });
  assert.notEqual(remote.current, old);
  assert.ok(sent.at(-1).text.includes('/s/' + 'z'.repeat(24)));
  assert.equal(host.activeTask, task);
  assert.equal(task.status, 'running');
  await remote.close();
});

test('a prefixed broker accepts its own invitation and rejects another path on the same origin', async () => {
  const state = fixture();
  state.remote.start = async () => {
    state.remote.broker = 'https://viewer.example.test/p2p';
  };
  state.invite.url = 'https://viewer.example.test/p2p/s/abcdefghijklmnopqrstuvwx';
  await state.open();
  assert.ok(state.sent[0].text.includes('https://viewer.example.test/p2p/s/'));
  await state.remote.close();
  const other = fixture();
  other.remote.start = async () => {
    other.remote.broker = 'https://viewer.example.test/p2p';
  };
  other.invite.url = 'https://viewer.example.test/s/abcdefghijklmnopqrstuvwx';
  await assert.rejects(other.open(), /Invalid remote invitation/);
  assert.equal(other.sent.length, 0);
});

test('a viewing request cannot send to another account, unbound phone, or stopped task', async () => {
  const { host, task, remote, sent } = fixture();
  await assert.rejects(host.agentCall('share_phone', { device: 'other-phone' }));
  task.route = { userId: 'another-user' };
  await assert.rejects(host.agentCall('share_phone', { device: 'phone-A' }), /不一致/);
  assert.equal(sent.length, 0);
  assert.equal(Boolean(remote.current), false);
  host.taskAbort.abort();
  await assert.rejects(host.agentCall('share_phone', { device: 'phone-A' }), /停止/);
});

test('takeover waits for dispatched phone operations before the native input lease is granted', async () => {
  const { host, task, remote, events, open } = fixture();
  await open();
  const dispatched = Promise.withResolvers();
  host.dispatchedPhoneCall = dispatched.promise;
  const request = remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  await turn();
  assert.equal(host.manual, true);
  assert.equal(task.status, 'waiting_human');
  assert.equal(
    events.some((e) => e.body?.grant === true),
    false,
  );
  dispatched.resolve();
  await request;
  assert.equal(remote.mode, 'control');
  assert.equal(remote.controlled.task, task);
  assert.equal(events.at(-1).body.grant, true);
  await assert.rejects(host.manualInput({ serial: 'phone-A' }), /远程操作/);
});

test('explicit completion revokes remote input before resuming the same Agent task', async () => {
  const { host, task, remote, events, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  events.length = 0;
  await remote.handleRequest({ id: 'request-2', kind: 'continue' });
  assert.deepEqual(events[0], { url: '/api/control', body: { grant: false } });
  assert.equal(host.manual, false);
  assert.equal(task.status, 'running');
  assert.equal(remote.mode, 'view');
});

test('an old browser completion cannot resume a replacement task or a different pending question', async () => {
  const { host, task, remote, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  host.activeTask = { ...task, id: 'replacement' };
  let continued = false;
  host.continueTask = async () => {
    continued = true;
  };
  await remote.handleRequest({ id: 'old-request', kind: 'continue' });
  assert.equal(continued, false);
  assert.equal(remote.mode, 'view');
  assert.equal(host.manual, true);
});

test('Agent-requested manual work releases input before sending its link and resumes the waiting tool', async () => {
  const { host, task, remote, sent } = fixture();
  const dispatched = Promise.withResolvers();
  host.dispatchedPhoneCall = dispatched.promise;
  let notified = false;
  let resumeOptions;
  host.device.sleepDisplay = async (_serial, options) => {
    resumeOptions = options;
    return { screenOff: true, locked: false };
  };
  remote.openAndSend = async () => {
    assert.equal(host.manual, true);
    assert.equal(task.status, 'waiting_human');
    notified = true;
  };
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '请完成页面上的验证。' });
  await turn();
  assert.equal(notified, false);
  assert.match(sent[0].text, /任务尚未完成/);
  assert.match(sent[0].text, /正在准备手机操作链接/);
  assert.equal(task.intervention.notification, 'sent');
  dispatched.resolve();
  await turn();
  assert.equal(notified, true);
  assert.equal(host.pendingAnswer.taskId, task.id);
  await host.wechat.receive('继续任务', { userId: 'owner' });
  const answer = await waiting;
  assert.match(answer.content[0].text, /重新观察/);
  assert.equal(task.status, 'running');
  assert.equal(host.manual, false);
  assert.equal(resumeOptions.bestEffort, true, 'ordinary manual requests retain the existing resume checks');
});

test('a slow remote setup cannot hold an explicitly resumed waiting tool', async () => {
  const { host, task, remote } = fixture();
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  let isCurrent;
  remote.openAndSend = async (_task, _serial, _question, options) => {
    isCurrent = options.isCurrent;
    entered.resolve();
    await release.promise;
    assert.equal(isCurrent(), false, 'a late link cannot be sent after resume');
    throw Error('request superseded');
  };
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '完成验证' });
  await entered.promise;
  const interventionId = task.intervention.id;
  await host.continueTask(task.id, { interventionId, automatic: true });
  const answer = await waiting;
  assert.match(answer.content[0].text, /人工未必完成/);
  assert.equal(task.status, 'running');
  assert.equal(task.intervention.status, 'resolved');
  release.resolve();
  await turn();
});

test('link failure is proactively reported while the unfinished task stays paused', async () => {
  const { host, task, remote, sent } = fixture();
  remote.openAndSend = async () => {
    throw Error('unavailable');
  };
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '完成验证' });
  await turn();
  assert.equal(task.status, 'waiting_human');
  assert.equal(task.intervention.link, 'failed');
  assert.equal(task.intervention.linkNotice, 'sent');
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /尚未结束/);
  await host.continueTask(task.id);
  await waiting;
});

test('duplicate resume is serialized and a stale intervention cannot resume another question', async () => {
  const { host, task, remote } = fixture();
  remote.openAndSend = async () => ({});
  let releases = 0;
  remote.releaseControl = async () => {
    releases++;
    await turn();
  };
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '第一步' });
  await turn();
  const interventionId = task.intervention.id;
  await Promise.all([
    host.continueTask(task.id, { interventionId }),
    host.continueTask(task.id, { interventionId }),
  ]);
  await waiting;
  assert.equal(releases, 1);
  await host.continueTask(task.id, { interventionId });
  assert.equal(releases, 1, 'a replay after resolution must not release current input again');
  const next = host.agentCall('request_takeover', { device: 'phone-A', question: '第二步' });
  await turn();
  await assert.rejects(host.continueTask(task.id, { interventionId }));
  assert.equal(task.status, 'waiting_human');
  await host.continueTask(task.id, { interventionId: task.intervention.id });
  await next;
});

test('expired intervention links notify once without resuming or finishing the task', async () => {
  const { host, task, remote, sent, invite } = fixture();
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '完成验证' });
  await turn();
  clearInterval(remote.timer);
  invite.expiresAt = Date.now() - 1;
  await remote.poll();
  assert.equal(task.intervention.link, 'expired');
  assert.match(sent.at(-1).text, /链接已过期/);
  const count = sent.length;
  await remote.poll();
  assert.equal(sent.length, count);
  assert.equal(task.status, 'waiting_human');
  await host.continueTask(task.id);
  await waiting;
});

test('a new manual takeover wins over a slow in-progress resume', async () => {
  const { host, task, remote } = fixture();
  remote.openAndSend = async () => ({});
  const waiting = host.agentCall('request_takeover', { device: 'phone-A', question: '完成验证' });
  await turn();
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  host.device.sleepDisplay = async () => {
    entered.resolve();
    await release.promise;
    return { screenOff: true, locked: false };
  };
  const continuing = host
    .continueTask(task.id, { interventionId: task.intervention.id })
    .catch((error) => error);
  await entered.promise;
  await host.takeover('phone-A');
  release.resolve();
  assert.ok((await continuing) instanceof Error);
  assert.equal(host.manual, true);
  assert.equal(task.status, 'waiting_human');
  assert.equal(task.intervention.status, 'waiting');
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  await host.continueTask(task.id);
  await waiting;
});

test('a phone action planned before manual control must observe again after resuming', async () => {
  const { host, task } = fixture();
  host.manual = true;
  task.status = 'waiting_human';
  const action = host.phoneReady(task, 'mobile_click_on_screen_at_coordinates').catch((error) => error);
  await turn();
  assert.ok(host.resumeGate);
  host.manual = false;
  task.status = 'running';
  host.resumeGate.resolve();
  assert.match((await action).message, /旧操作尚未执行/);
  await host.phoneReady(task, 'mobile_list_elements_on_screen');
});

test('remote invitations use the current authorized managed channel as well as WeChat', async () => {
  const { host, task, remote, sent } = fixture();
  task.source = 'telegram';
  task.channelId = 'telegram';
  const adapter = {
    openRoute: async () => task.route,
    sendText: async (route, text) => sent.push({ route, text }),
  };
  host.channels.forTask = () => adapter;
  host.channels.assertActive = () => adapter;
  await remote.openAndSend(task, 'phone-A');
  clearInterval(remote.timer);
  assert.match(sent[0].text, /https:\/\/viewer/);
  assert.equal(remote.current.channel, adapter);
  assert.equal(remote.current.task, task);
});

test('ordinary information can be answered in WeChat without starting a remote session', async () => {
  const { host, remote } = fixture();
  host.attachments.receive = async () => [];
  remote.openAndSend = async () => assert.fail('No remote link is needed');
  const waiting = host.agentCall('request_input', { question: '使用哪个收货地址？' });
  await turn();
  await host.wechat.receive('使用公司地址', { userId: 'owner' });
  assert.equal((await waiting).content[0].text, '使用公司地址');
});

test('desktop takeover revokes the remote lease and leaves the task paused for local input', async () => {
  const { host, task, remote, events, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  events.length = 0;
  await host.takeover('phone-A');
  assert.deepEqual(events[0], { url: '/api/control', body: { grant: false } });
  assert.equal(host.manual, true);
  assert.equal(task.status, 'waiting_human');
  assert.equal(remote.mode, 'view');
});

test('a lost connection never resumes the Agent', async () => {
  const { host, remote, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  remote.api = async () => {
    throw Error('Synthetic disconnect');
  };
  let continued = false;
  host.continueTask = async () => {
    continued = true;
  };
  await remote.poll();
  assert.equal(continued, false);
  assert.equal(host.manual, true);
  assert.equal(remote.current, null);
});

test('a disabled channel cannot start a viewing service', async () => {
  const { host, task, remote } = fixture();
  host.state.wechat.enabled = false;
  remote.start = async () => assert.fail('Disabled input may not start a service');
  await assert.rejects(remote.openAndSend(task, 'phone-A'), /disabled/);
});

test('a WeChat completion from another account cannot resume the task', async () => {
  const { host, remote, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  await assert.rejects(host.wechat.receive('继续任务', { userId: 'not-the-owner' }), /不一致/);
  assert.equal(host.manual, true);
  assert.equal(remote.mode, 'control');
});

test('expired links close the share without completing a pending handoff', async () => {
  const { host, task, remote, invite, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  invite.expiresAt = Date.now() - 1;
  await remote.poll();
  assert.equal(host.manual, true);
  assert.equal(task.status, 'waiting_human');
  assert.equal(remote.current, null);
});

test('stopping the current task revokes the remote lease', async () => {
  const { host, task, remote, events, open } = fixture();
  await open();
  await remote.handleRequest({ id: 'request-1', kind: 'takeover' });
  host.runtime = { cancel: async () => {} };
  events.length = 0;
  await host.stopTask(task.id);
  assert.equal(host.taskAbort.signal.aborted, true);
  assert.equal(remote.mode, 'view');
  assert.equal(
    events.some((e) => e.body?.grant === false),
    true,
  );
});
