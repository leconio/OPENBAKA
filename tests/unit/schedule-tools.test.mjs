import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { ScheduledTasks } from '../../packages/host/src/scheduled-tasks.mjs';
import { isCheckinTask } from '../../packages/host/src/schedule-tools.mjs';
import { AttachmentStore } from '../../packages/host/src/attachments.mjs';
import { SkillLibrary } from '../../packages/host/src/skills.mjs';
import { StateStore } from '../../packages/host/src/storage.mjs';

function fixture(source = 'desktop', account = 'qa-user') {
  let now = Date.parse('2026-11-07T23:59:42.250+08:00');
  const vault = {
    seal: async (value) => 'sealed:' + Buffer.from(value).toString('base64'),
    open: async (value) => Buffer.from(value.slice(7), 'base64').toString(),
  };
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/schedule-tools-unit', vault });
  host.state = {
    settings: { queueLimit: 5 },
    models: [{ id: 'qa', model: 'qa', baseUrl: 'http://127.0.0.1:9/v1' }],
    selectedModel: 'qa',
    sessions: [],
    tasks: [],
    schedules: [],
    conversationDrafts: {},
    pendingAttachmentDeletes: [],
    wechat: {},
    channelAccounts: {},
  };
  host.devices = [{ serial: 'A', identity: 'hardware-A', model: 'QA phone', state: 'device' }];
  host.schedules = new ScheduledTasks(host, () => now);
  host.changed = () => {};
  host.log = () => {};
  host.persist = async () => {
    host.durable = structuredClone(host.state);
  };
  host.device.identity = async () => 'hardware-A';
  host.device.status = async () => ({ locked: false, screenOff: true });
  host.appInfo.get = async () => ({ matched: true, installed: true, packageName: 'com.example.app' });
  host.startServices = async () => {};
  host.runtime = { start: async () => {}, run: async () => ({ finalResponse: 'Verified scheduled action' }) };
  const adapter = {
    credentials: { userId: account },
    record: { accountId: account },
    allowed: true,
    deliver: async () => {},
  };
  host.channels = {
    assertActive: () => {
      if (!adapter.allowed) throw Error('revoked');
      return adapter;
    },
    forTask: () => adapter,
  };
  host.wechat = {
    openRoute: async (route) => {
      assert.equal(route.userId, adapter.credentials.userId);
      return route;
    },
  };
  const task = {
    id: 'creating-task',
    sessionId: 'conversation',
    source,
    channelId: source === 'desktop' ? null : source === 'wechat' ? 'wechat-clawbot' : source,
    origin: { conversationId: source === 'telegram' ? 'peer-A' : null },
    devices: { deviceIds: ['A'] },
    availableDevices: [{ id: 'A', name: 'QA phone' }],
    status: 'running',
    steps: [],
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  const create = (args = {}) =>
    host.agentCall('schedule_create', {
      title: 'Delayed hello',
      prompt: 'Open WeChat and send exactly one hello to QA Contact.',
      delaySeconds: 600,
      timeZone: 'Asia/Hong_Kong',
      ...args,
    });
  return {
    host,
    task,
    adapter,
    create,
    time: () => now,
    advance: (ms) => {
      now += ms;
    },
    route: async () => {
      task.route = await vault.seal(
        JSON.stringify({
          userId: account,
          accountId: account,
          conversationId: task.origin.conversationId,
          contextToken: 'private-fixture-route',
        }),
      );
    },
  };
}
const result = (reply) => JSON.parse(reply.content[0].text);

test('the MCP gate advertises scheduling in the real tool list', async () => {
  const { host } = fixture();
  host.mobile.start = async () => [];
  await host.startGate();
  try {
    const tools = await (
      await fetch(host.gateUrl + '/tools', { headers: { authorization: 'Bearer ' + host.gateToken } })
    ).json();
    for (const name of ['schedule_create', 'schedule_list', 'schedule_update', 'schedule_cancel'])
      assert.ok(tools.some((tool) => tool.name === name));
  } finally {
    host.server.closeAllConnections();
    await new Promise((resolve) => host.server.close(resolve));
  }
});

test('a conversation can save an exact ten-minute delay across midnight without acting on the phone', async () => {
  const f = fixture();
  const saved = result(await f.create());
  assert.equal(saved.next.at, f.time() + 600000);
  assert.equal(saved.date, '2026-11-08');
  assert.equal(saved.kind, 'task');
  assert.equal(saved.app, '');
  assert.deepEqual(
    f.task.steps.map((step) => step.name),
    ['schedule_create'],
  );
  assert.equal(f.host.durable.schedules.length, 1);
  assert.equal('context' in saved, false);
});

test('a saved delay survives scheduler restart and dispatches once as an ordinary task', async () => {
  const f = fixture();
  const saved = result(await f.create());
  f.host.activeTask = null;
  f.host.state.schedules = structuredClone(f.host.durable.schedules);
  f.host.schedules = new ScheduledTasks(f.host, f.time);
  await f.host.schedules.tick();
  assert.equal(f.host.state.tasks.length, 0);
  f.advance(600001);
  const ended = once(f.host, 'taskEnded');
  await f.host.schedules.tick();
  const [run] = await ended;
  assert.equal(run.status, 'completed');
  assert.equal(isCheckinTask(f.host.state.tasks[0]), false);
  assert.equal(f.host.schedules.snapshot()[0].runs[0].status, 'completed');
  assert.equal(f.host.schedules.find(saved.id).next, null);
  await f.host.schedules.tick();
  assert.equal(f.host.state.tasks.length, 1);
  assert.doesNotThrow(() =>
    f.host.phoneArguments(f.host.state.tasks[0], 'mobile_press_button', { device: 'A', button: 'HOME' }),
  );
});

test('repeating the same creation tool call does not duplicate the saved task', async () => {
  const f = fixture();
  const first = result(await f.create());
  f.advance(3000);
  assert.equal(result(await f.create()).id, first.id);
  const reordered = {
    timeZone: 'Asia/Hong_Kong',
    delaySeconds: 600,
    prompt: 'Open WeChat and send exactly one hello to QA Contact.',
    title: 'Delayed hello',
  };
  assert.equal(result(await f.host.agentCall('schedule_create', reordered)).id, first.id);
  assert.equal(f.host.state.schedules.length, 1);
  assert.equal(f.host.state.schedules[0].next.at, first.next.at);
});

test('a changed delay replaces the pending occurrence and cancellation prevents dispatch', async () => {
  const f = fixture();
  const saved = result(await f.create());
  f.advance(10000);
  const changed = result(
    await f.host.agentCall('schedule_update', {
      id: saved.id,
      delaySeconds: 1200,
      prompt: 'Send good evening to QA Contact.',
    }),
  );
  assert.equal(changed.next.at, f.time() + 1200000);
  assert.equal(changed.prompt, 'Send good evening to QA Contact.');
  assert.equal(f.host.state.schedules.length, 1);
  const canceled = result(await f.host.agentCall('schedule_cancel', { id: saved.id }));
  assert.equal(canceled.canceled, true);
  f.host.activeTask = null;
  f.advance(2000000);
  await f.host.schedules.tick();
  assert.equal(f.host.state.tasks.length, 0);
});

test('sparse updates preserve exact time and pause/resume retains the task binding', async () => {
  const f = fixture();
  const saved = result(await f.create());
  const renamed = result(
    await f.host.agentCall('schedule_update', { id: saved.id, title: 'New name', enabled: false }),
  );
  assert.equal(renamed.at, saved.at);
  assert.equal(renamed.next, null);
  const resumed = result(await f.host.agentCall('schedule_update', { id: saved.id, enabled: true }));
  assert.equal(resumed.next.at, saved.at);
  assert.equal(f.host.state.schedules[0].identity, 'hardware-A');
});

test('weekly and phone-event triggers are reachable through conversation tools', async () => {
  const f = fixture();
  const weekly = result(
    await f.create({ delaySeconds: undefined, repeat: 'weekly', weekdays: [1, 3, 5], time: '08:30' }),
  );
  assert.equal(weekly.repeat, 'weekly');
  assert.deepEqual(weekly.weekdays, [1, 3, 5]);
  const event = result(
    await f.create({
      delaySeconds: undefined,
      event: { kind: 'app-enter', app: 'Example' },
      title: 'Event action',
    }),
  );
  assert.equal(event.event.packageName, 'com.example.app');
  assert.equal(event.next, null);
});

test('WeChat timers retain the encrypted return route and dispatch through the original channel', async () => {
  const f = fixture('wechat');
  await f.route();
  const saved = result(await f.create());
  assert.equal(JSON.stringify(saved).includes('private-fixture-route'), false);
  assert.equal(JSON.stringify(saved).includes('sealed:'), false);
  let submitted;
  f.host.enqueue = async (args) => {
    submitted = args;
  };
  f.host.activeTask = null;
  f.advance(600000);
  await f.host.schedules.tick();
  assert.equal(submitted.source, 'wechat');
  assert.equal(submitted.channelId, 'wechat-clawbot');
  assert.equal(submitted.route.contextToken, 'private-fixture-route');
  assert.equal(submitted.prompt, saved.prompt);
});

test('a revoked channel or changed account cannot execute a previously authorized timer', async () => {
  const f = fixture('wechat');
  await f.route();
  await f.create();
  let count = 0;
  f.host.enqueue = async () => {
    count++;
  };
  f.host.activeTask = null;
  f.advance(600000);
  f.adapter.allowed = false;
  await f.host.schedules.tick();
  assert.equal(f.host.schedules.snapshot()[0].waiting, 'channel');
  f.adapter.allowed = true;
  f.adapter.credentials.userId = 'different-user';
  await f.host.schedules.tick();
  assert.equal(count, 0);
});

test('a channel cannot inspect, update or cancel another conversation or account timer', async () => {
  const f = fixture('telegram');
  await f.route();
  const saved = result(await f.create());
  f.task.origin.conversationId = 'peer-B';
  await f.route();
  assert.deepEqual(result(await f.host.agentCall('schedule_list', {})), []);
  await assert.rejects(f.host.agentCall('schedule_update', { id: saved.id, title: 'hijacked' }), /不存在/);
  await assert.rejects(f.host.agentCall('schedule_cancel', { id: saved.id }), /不存在/);
  assert.equal(f.host.state.schedules.length, 1);
});

test('failed persistence rolls back creation and does not report a successful tool step', async () => {
  const f = fixture();
  f.host.persist = async () => {
    throw Error('disk unavailable');
  };
  await assert.rejects(f.create(), /disk unavailable/);
  assert.equal(f.host.state.schedules.length, 0);
  assert.equal(f.task.steps.length, 0);
});

test('stopping a task during phone identity lookup prevents timer creation', async () => {
  const f = fixture();
  f.host.device.identity = async () => {
    f.host.taskAbort.abort();
    return 'hardware-A';
  };
  await assert.rejects(f.create(), /已停止/);
  assert.equal(f.host.state.schedules.length, 0);
});

test('invalid, past or conflicting time arguments do not create timers', async () => {
  for (const args of [
    { delaySeconds: -1 },
    { delaySeconds: 600, repeat: 'daily', time: '08:00' },
    { delaySeconds: undefined, runAt: '2026-11-08T10:00:00' },
    { delaySeconds: undefined, runAt: '2027-02-31T10:00:00Z' },
    { delaySeconds: undefined, runAt: '2026-11-01T10:00:00Z' },
  ]) {
    const f = fixture();
    await assert.rejects(f.create(args));
    assert.equal(f.host.state.schedules.length, 0);
  }
});

test('partial event updates retain the watched app, threshold and pending occurrence', async () => {
  const f = fixture();
  const saved = result(
    await f.create({
      delaySeconds: undefined,
      event: { kind: 'app-enter', app: 'Example', waitMinutes: 20 },
    }),
  );
  const item = f.host.schedules.find(saved.id);
  item.next = { at: f.time(), end: f.time() + 60000, trigger: { kind: 'app-enter' } };
  const pending = structuredClone(item.next);
  const updated = result(
    await f.host.agentCall('schedule_update', {
      id: saved.id,
      event: { kind: 'app-enter', waitMinutes: 30 },
    }),
  );
  assert.equal(updated.event.app, 'Example');
  assert.equal(updated.event.packageName, 'com.example.app');
  assert.equal(updated.event.waitMinutes, 30);
  const renamed = result(
    await f.host.agentCall('schedule_update', { id: saved.id, timeZone: 'Asia/Tokyo', title: 'Keep event' }),
  );
  assert.equal(renamed.event.kind, 'app-enter');
  assert.equal(renamed.event.app, 'Example');
  const level = result(
    await f.create({ delaySeconds: undefined, event: { kind: 'battery-below', threshold: 25 } }),
  );
  const changed = result(
    await f.host.agentCall('schedule_update', {
      id: level.id,
      event: { kind: 'battery-below', waitMinutes: 30 },
    }),
  );
  assert.equal(changed.event.threshold, 25);
  // A metadata edit must not clear an already observed event waiting to run.
  const latest = f.host.schedules.find(saved.id);
  latest.next = pending;
  await f.host.agentCall('schedule_update', { id: saved.id, timeZone: 'UTC' });
  assert.deepEqual(f.host.schedules.find(saved.id).next, pending);
});

test('a bound schedule can be listed, renamed, retimed, paused, resumed and canceled while offline', async () => {
  const f = fixture();
  const saved = result(await f.create());
  f.host.devices = [];
  f.task.availableDevices = [];
  f.task.devices = { deviceIds: [] };
  f.host.device.identity = async () => assert.fail('Offline edits must reuse the existing hardware binding');
  const listed = result(await f.host.agentCall('schedule_list', {}));
  assert.equal(listed[0].id, saved.id);
  await f.host.agentCall('schedule_update', { id: saved.id, title: 'Offline edit', delaySeconds: 1200 });
  await f.host.agentCall('schedule_update', { id: saved.id, enabled: false });
  await f.host.agentCall('schedule_update', { id: saved.id, enabled: true });
  assert.equal(f.host.schedules.find(saved.id).identity, 'hardware-A');
  assert.equal(f.host.schedules.find(saved.id).next.at, f.time() + 1200000);
  await f.host.agentCall('schedule_cancel', { id: saved.id });
  assert.equal(f.host.state.schedules.length, 0);
});

test('app-specific events reject an absent target before persistence; an explicit execution app is a valid fallback', async () => {
  for (const kind of ['app-enter', 'app-leave', 'app-notification']) {
    const f = fixture();
    await assert.rejects(f.create({ delaySeconds: undefined, event: { kind } }), /App/);
    assert.equal(f.host.state.schedules.length, 0);
    assert.equal(f.host.durable, undefined);
    const saved = result(await f.create({ delaySeconds: undefined, app: 'Example', event: { kind } }));
    assert.equal(saved.event.packageName, 'com.example.app');
  }
});

test('a future run retains task-owned attachments and the exact selected skill revision across scheduler restart', async () => {
  const f = fixture();
  const file = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'brief.txt',
    kind: 'file',
    sha256: 'fixture-hash',
  };
  f.task.attachments = [file];
  f.task.skillContext = {
    mode: 'selected',
    catalog: [{ id: 'qa-skill', title: 'Original skill', revision: 'original-revision' }],
  };
  const saved = result(await f.create());
  assert.equal('execution' in saved, false, 'Tool results must not expose private execution inputs');
  // Changes to the creating task and current library must not change the saved run.
  f.task.attachments[0].name = 'changed.txt';
  f.task.skillContext.catalog[0].revision = 'changed-revision';
  f.host.skills.bind = () => assert.fail('Dispatch must use the frozen skill revision');
  f.host.state.schedules = structuredClone(f.host.durable.schedules);
  f.host.schedules = new ScheduledTasks(f.host, f.time);
  f.host.activeTask = null;
  f.advance(600001);
  const ended = once(f.host, 'taskEnded');
  await f.host.schedules.tick();
  await ended;
  const run = f.host.state.tasks[0];
  assert.equal(run.attachments[0].name, 'brief.txt');
  assert.equal(run.skillContext.mode, 'selected');
  assert.equal(run.skillContext.catalog[0].revision, 'original-revision');
  assert.deepEqual(f.host.archiveCleanupPlan().ids, []);
});

test('offline conversations reach scheduling tools through the normal model queue without a phone call', async () => {
  const f = fixture();
  const saved = result(await f.create());
  f.host.activeTask = null;
  f.host.devices = [];
  f.host.queuePaused = true;
  f.host.device.startControl = async () => assert.fail('Schedule management must not prepare a phone');
  f.host.mobile.call = async () => assert.fail('Schedule management must not call Mobile MCP');
  f.host.runtime.run = async (task) => {
    assert.deepEqual(task.availableDevices, []);
    assert.deepEqual(task.devices.deviceIds, []);
    assert.equal(result(await f.host.agentCall('schedule_list', {}))[0].id, saved.id);
    await f.host.agentCall('schedule_update', { id: saved.id, title: 'Offline from model', enabled: false });
    await f.host.agentCall('schedule_update', { id: saved.id, enabled: true });
    await f.host.agentCall('schedule_cancel', { id: saved.id });
    return { finalResponse: 'Canceled without connecting a phone' };
  };
  await f.host.enqueue({ prompt: 'Pause, resume, then cancel my saved timer' });
  f.host.queuePaused = false;
  await f.host.pump();
  assert.equal(f.host.state.tasks[0].status, 'completed');
  assert.equal(f.host.state.schedules.length, 0);
});

test('event and exact-time edits preserve their types while offline; new app bindings still need a phone', async () => {
  const f = fixture();
  const event = result(
    await f.create({ delaySeconds: undefined, event: { kind: 'app-enter', app: 'Example' } }),
  );
  const exact = result(await f.create());
  f.host.devices = [];
  f.task.availableDevices = [];
  f.host.appInfo.get = async () => assert.fail('Unchanged app bindings must not be resolved again');
  await f.host.agentCall('schedule_update', { id: event.id, timeZone: 'Asia/Tokyo' });
  const unchanged = f.host.schedules.find(event.id);
  assert.equal(unchanged.event.app, 'Example');
  assert.equal(unchanged.event.packageName, 'com.example.app');
  const converted = result(await f.host.agentCall('schedule_update', { id: exact.id, timeZone: 'UTC' }));
  assert.equal(converted.at, exact.at);
  assert.equal(converted.next.at, exact.at);
  await assert.rejects(
    f.host.agentCall('schedule_update', { id: event.id, event: { kind: 'app-enter', app: 'Other' } }),
    /手机/,
  );
  await assert.rejects(f.host.agentCall('schedule_update', { id: exact.id, device: 'Other' }), /手机/);
  assert.equal(f.host.state.schedules.length, 2);
});

test('saved inputs survive origin cleanup, skill edits/removal and disk reload, then release after schedule cancellation', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-schedule-inputs-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('kaka-schedule-inputs-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const f = fixture();
  f.host.attachments = new AttachmentStore(directory);
  f.host.skills = new SkillLibrary(directory);
  f.host.store = new StateStore(directory);
  f.host.persist = async () => f.host.store.save(f.host.state);
  await f.host.skills.initialize();
  const skillInput = {
    title: 'Pinned check-in',
    description: 'Read the original guide',
    body: 'ORIGINAL_SKILL_GUIDE',
    enabled: true,
  };
  const skill = await f.host.skills.save(skillInput);
  const file = await f.host.attachments.write(
    Buffer.from('ORIGINAL_ATTACHMENT_GUIDE'),
    'guide.txt',
    'text/plain',
  );
  f.task.skillContext = f.host.skills.bind({ mode: 'selected', id: skill.id });
  f.task.attachments = [file];
  f.task.screenshots = [];
  f.host.state.tasks.unshift(f.task);
  const saved = result(await f.create({ kind: 'checkin', app: 'Example' }));
  await f.host.skills.save({ ...skillInput, id: skill.id, body: 'MODIFIED_SKILL_GUIDE' });
  await f.host.skills.remove(skill.id);
  f.task.status = 'completed';
  f.task.archived = true;
  f.host.activeTask = null;
  assert.deepEqual(f.host.archiveCleanupPlan().ids, []);
  await f.host.cleanArchived();
  assert.equal(f.host.state.tasks.length, 0);
  assert.equal(await fs.readFile(f.host.attachments.file(file.id), 'utf8'), 'ORIGINAL_ATTACHMENT_GUIDE');
  f.host.state = await f.host.store.load();
  assert.equal(f.host.store.recovery, null);
  f.host.schedules = new ScheduledTasks(f.host, f.time);
  f.host.skills = new SkillLibrary(directory);
  await f.host.skills.initialize();
  f.host.runtime.run = async (task) => {
    assert.equal(isCheckinTask(task), true);
    const guidance = await f.host.agentCall('skill_read', { id: skill.id });
    assert.match(guidance.content[0].text, /ORIGINAL_SKILL_GUIDE/);
    assert.doesNotMatch(guidance.content[0].text, /MODIFIED_SKILL_GUIDE/);
    const input = await f.host.agentCall('attachment_read', { id: file.id });
    assert.match(input.content[0].text, /ORIGINAL_ATTACHMENT_GUIDE/);
    return { finalResponse: 'Original saved inputs verified' };
  };
  f.advance(600001);
  const done = once(f.host, 'taskEnded');
  await f.host.schedules.tick();
  await done;
  assert.equal(f.host.state.tasks[0].status, 'completed');
  f.host.state.tasks[0].archived = true;
  await f.host.schedules.command('schedule.remove', { id: saved.id });
  await f.host.cleanArchived();
  await assert.rejects(fs.stat(f.host.attachments.file(file.id)), { code: 'ENOENT' });
});

test('saved screenshot context survives transport changes without becoming a new phone authorization', async () => {
  const f = fixture();
  f.host.state.models[0].vision = true;
  f.task.contextScreen = {
    serial: 'A',
    mimeType: 'image/png',
    data: Buffer.from('original-fixture-screen').toString('base64'),
    capturedAt: '2026-11-07T12:00:00Z',
  };
  const saved = result(await f.create());
  assert.equal('execution' in saved, false);
  f.host.devices = [{ serial: 'A-wifi', identity: 'hardware-A', model: 'QA phone', state: 'device' }];
  f.host.activeTask = null;
  f.advance(600001);
  const done = once(f.host, 'taskEnded');
  await f.host.schedules.tick();
  await done;
  const run = f.host.state.tasks[0];
  assert.equal(run.serial, 'A-wifi');
  assert.equal(run.contextScreen.serial, 'A');
  assert.equal(run.contextScreen.data, undefined, 'completed task keeps only screenshot metadata');
  assert.equal(
    Buffer.from((await f.host.readScreenshot(run.contextScreen)).data, 'base64').toString(),
    'original-fixture-screen',
  );
  assert.deepEqual(run.devices.deviceIds, ['A-wifi']);
});
