import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import {
  batterySignals,
  eventOccurred,
  notificationSignals,
  observeDeviceEvent,
  readDeviceSignals,
} from '../../packages/host/src/device-events.mjs';
import {
  ScheduledTasks,
  checkinOutcome,
  checkinReportTool,
} from '../../packages/host/src/scheduled-tasks.mjs';
import { firstOccurrence, occurrenceFrom, shiftDate } from '../../packages/shared/src/schedule-time.mjs';

const phone = (serial, identity = serial + '-identity') => ({
  serial,
  identity,
  state: 'device',
  model: serial,
  transport: 'USB',
});
const packageName = 'com.example.checkin';

test('screen event probes use the physical display and normalize Android enum case', async () => {
  const connection = {};
  for (const [mode, expected] of [
    ['Off', false],
    ['On', true],
    ['UNKNOWN', null],
  ]) {
    const device = {
      connection: () => connection,
      adb: async () =>
        `Display 7 (HWC display 0):\nDisplay 9\n powerMode=OFF\nDisplay 7\n powerMode=${mode}\nVirtual Display 1\n powerMode=OFF`,
    };
    const signals = await readDeviceSignals(device, 'test-phone', new Set(['screenOn']));
    assert.equal(signals.screenOn, expected);
  }
});
const rule = {
  title: 'Daily check-in',
  app: packageName,
  prompt: 'Check in only if needed.',
  deviceId: 'A',
  timeZone: 'Asia/Hong_Kong',
  repeat: 'daily',
  time: '08:00',
  until: '09:00',
  enabled: true,
};

function fixture() {
  let now = Date.parse('2026-11-06T07:00:00+08:00');
  const host = new AppHost({
    root: process.cwd(),
    dataDir: '.kaka/schedules-unit',
    vault: { seal: async () => 'protected', open: async () => 'fixture' },
  });
  host.device.credentialUser = async () => 0;
  host.state = {
    settings: { queueLimit: 5, phoneObservationMode: 'accessibility' },
    models: [{ id: 'fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1' }],
    selectedModel: 'fixture',
    sessions: [],
    tasks: [],
    schedules: [],
    draft: 'Keep this draft',
    conversationDrafts: { '': { text: 'Keep this draft' } },
  };
  host.devices = [phone('A'), phone('B')];
  host.schedules = new ScheduledTasks(host, () => now);
  host.changed = () => {};
  host.log = () => {};
  host.persist = async () => {
    host.durable = structuredClone(host.state);
  };
  host.device.identity = async (serial) => host.devices.find((device) => device.serial === serial).identity;
  host.device.status = async () => ({ locked: false, screenOff: true });
  host.device.startControl = async () => ({ locked: false, screenOff: true });
  host.device.sleepDisplay = async () => ({ locked: false, screenOff: true });
  host.unlocks.prepare = async (_, status) => status;
  host.appInfo.get = async () => ({ installed: true, matched: true, packageName });
  host.startServices = async () => {};
  host.runtime = { start: async () => {}, run: async () => ({ finalResponse: 'No verified result' }) };
  const calls = [];
  host.mobile = {
    releaseAutomation: async () => {},
    call: async (name, args) => {
      calls.push({ name, args });
      return {
        content: [
          {
            type: 'text',
            text:
              name === 'mobile_get_foreground_app'
                ? 'Foreground app: Example (com.example.checkin), activity: MainActivity'
                : 'Checked in today',
          },
        ],
      };
    },
  };
  return {
    host,
    calls,
    setTime: (value) => {
      now = Date.parse(value);
    },
  };
}

test('calendar schedules respect the configured zone, weekdays and DST', () => {
  const weekdays = { ...rule, repeat: 'weekdays' };
  const next = firstOccurrence(weekdays, Date.parse('2026-11-06T08:02:00+08:00'));
  assert.equal(next.date, '2026-11-09');
  assert.equal(new Date(next.at).toISOString(), '2026-11-09T00:00:00.000Z');
  assert.equal(new Date(next.end).toISOString(), '2026-11-09T01:01:00.000Z');
  const weekly = occurrenceFrom({ ...rule, repeat: 'weekly', weekdays: [3, 6] }, '2026-11-06');
  assert.equal(weekly.date, '2026-11-07');
  const east = { ...rule, timeZone: 'America/New_York' };
  const gap = occurrenceFrom({ ...east, time: '02:30', until: '04:00' }, '2026-03-08');
  assert.equal(new Date(gap.at).toISOString(), '2026-03-08T07:30:00.000Z');
  const overlap = occurrenceFrom({ ...east, time: '01:30', until: '01:45' }, '2026-11-01');
  assert.equal(new Date(overlap.at).toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(new Date(overlap.end).toISOString(), '2026-11-01T06:46:00.000Z');
  assert.equal(occurrenceFrom(east, shiftDate(overlap.date, 1)).date, '2026-11-02');
});

test('an offline occurrence catches up once and persists its cursor with the bound task', async () => {
  const { host, calls, setTime } = fixture();
  const id = await host.command('schedule.save', rule);
  const bound = 'wireless-A';
  setTime('2026-11-06T08:30:00+08:00');
  host.devices = [phone('B'), phone('A', 'different-phone')];
  await host.schedules.tick();
  assert.equal(host.schedules.snapshot()[0].waiting, 'offline');
  assert.equal(host.state.tasks.length, 0);
  host.devices = [phone('B'), phone(bound, 'A-identity')];
  host.manual = true;
  await host.schedules.tick();
  assert.equal(host.state.tasks.length, 0);
  host.manual = false;
  host.device.status = async () => ({ locked: false, screenOff: false });
  host.runtime.run = async () => {
    await assert.rejects(host.agentCall('mobile_launch_app', { device: 'B', packageName }), /目标手机/);
    await host.agentCall('mobile_launch_app', { device: bound, packageName: 'com.example.other' });
    await host.agentCall('mobile_launch_app', { device: bound, packageName });
    await host.agentCall('mobile_click_on_screen_at_coordinates', { device: bound, x: 20, y: 20 });
    await host.agentCall(checkinReportTool.name, { status: 'checked_in', evidence: 'Checked in today' });
    await assert.rejects(
      host.agentCall('mobile_click_on_screen_at_coordinates', { device: bound, x: 20, y: 20 }),
      /已结束/,
    );
    return { finalResponse: 'Checked in today.' };
  };
  const ended = once(host, 'taskEnded');
  await host.schedules.tick();
  const [task] = await ended;
  assert.equal(task.scheduled.scheduleId, id);
  assert.equal(task.scheduled.identity, undefined);
  assert.deepEqual(task.devices.deviceIds, [bound]);
  assert.equal(calls.filter((call) => call.name.includes('click')).length, 1);
  assert.ok(calls.every((call) => call.args.device === bound));
  assert.equal(host.state.draft, 'Keep this draft');
  assert.equal(host.state.conversationDrafts[''].text, 'Keep this draft');
  assert.equal(host.schedules.snapshot()[0].runs[0].status, 'checked_in');
  host.state = structuredClone(host.durable);
  await host.schedules.tick();
  assert.equal(host.state.tasks.length, 1);
  assert.equal(host.state.schedules[0].next.date, '2026-11-07');
});

test('an expired one-time occurrence is recorded once and never enters the queue', async () => {
  const { host, setTime } = fixture();
  await host.command('schedule.save', { ...rule, repeat: 'once', date: '2026-11-06' });
  const alerts = [];
  host.on('scheduleAttention', (notice) => alerts.push(notice));
  setTime('2026-11-06T09:01:00+08:00');
  await host.schedules.tick();
  await host.schedules.tick();
  const [item] = host.schedules.snapshot();
  assert.equal(item.next, null);
  assert.deepEqual(
    item.runs.map((run) => run.status),
    ['missed'],
  );
  assert.equal(alerts.length, 1);
  assert.equal(host.state.tasks.length, 0);
});

test('a failed queue write rolls back the occurrence instead of losing or executing it', async () => {
  const { host, setTime } = fixture();
  await host.command('schedule.save', rule);
  setTime('2026-11-06T08:00:00+08:00');
  const persist = host.persist;
  host.persist = async () => {
    throw Error('disk unavailable');
  };
  await assert.rejects(host.schedules.tick(), /disk unavailable/);
  assert.equal(host.state.schedules[0].next.date, '2026-11-06');
  assert.equal(host.state.tasks.length, 0);
  host.persist = persist;
  const ended = once(host, 'taskEnded');
  await host.schedules.tick();
  await ended;
  assert.equal(host.state.tasks.length, 1);
  assert.equal(checkinOutcome(host.state.tasks[0]).status, 'unconfirmed');
});

test(
  'a locked trial continues after saving its password without rerunning or enabling the schedule',
  { timeout: 5000 },
  async () => {
    const { host, calls } = fixture();
    const id = await host.command('schedule.save', { ...rule, enabled: false });
    let locked = true;
    const waiting = Promise.withResolvers();
    host.changed = () => {
      if (host.activeTask?.waitingForUnlock) waiting.resolve();
    };
    host.device.status =
      host.device.startControl =
      host.device.sleepDisplay =
        async () => ({ locked, screenOff: true });
    delete host.unlocks.prepare;
    host.mirror.turnScreenOff = async () => ({ locked, screenOff: true });
    host.unlocks.vault = { seal: async () => 'protected-pin', open: async () => '739254' };
    host.device.unlock = async (_serial, _password, options) => {
      options.onInput();
      locked = false;
      return { locked, screenOff: true };
    };
    host.runtime.run = async () => {
      await host.agentCall('mobile_launch_app', { device: 'A', packageName });
      await host.agentCall('mobile_list_elements_on_screen', { device: 'A' });
      await host.agentCall('report_checkin_result', { status: 'already_done', evidence: 'Checked in today' });
      return { finalResponse: 'Already checked in.' };
    };
    const ended = once(host, 'taskEnded');
    await host.command('schedule.run', { id });
    await waiting.promise;
    assert.deepEqual(calls, []);
    await host.command('device.unlock.save', {
      serial: 'A',
      mode: 'automatic',
      kind: 'pin',
      password: '739254',
    });
    await ended;
    assert.equal(host.activeTask, null);
    assert.equal(host.manual, false);
    assert.equal(calls.filter((call) => call.name === 'mobile_launch_app').length, 1);
    const [item] = host.schedules.snapshot();
    assert.equal(item.enabled, false);
    assert.equal(item.runs[0].manual, true);
    assert.equal(item.runs.length, 1);
    assert.equal(item.runs[0].status, 'already_done');
  },
);

test('ADB battery and notification values are scoped and only new observations form an edge', () => {
  assert.deepEqual(batterySignals('USB powered: true\nstatus: 5\nlevel: 47\nscale: 50\n'), {
    powered: true,
    charging: false,
    level: 94,
  });
  assert.deepEqual(batterySignals('Permission denied'), { powered: null, charging: null, level: null });
  const packages = new Set(['com.example.signal']);
  const event = { kind: 'app-notification', packageName: 'com.example.signal' };
  const previous = observeDeviceEvent(event, {
    notifications: notificationSignals('0|com.example.signal|1|old-private-tag|10000', '0', packages),
  });
  const otherProfile = notificationSignals(
    '0|com.example.signal|1|old-private-tag|10000\n150|com.example.signal|2|other-user|10000',
    '0',
    packages,
  );
  assert.equal(
    eventOccurred(event, previous, observeDeviceEvent(event, { notifications: otherProfile })),
    false,
  );
  const newer = notificationSignals('0|com.example.signal|2|new-private-tag|10000', '0', packages);
  const current = observeDeviceEvent(event, { notifications: newer });
  assert.equal(eventOccurred(event, null, current), false);
  assert.equal(eventOccurred(event, previous, current), true);
  assert.equal(eventOccurred(event, current, current), false);
  assert.ok([...current].every((key) => !key.includes('private-tag')));
  assert.equal(notificationSignals('Error: permission denied', '0', packages), null);
});

test('an observed event waits through a paused queue and is consumed atomically after restart', async () => {
  const { host, setTime } = fixture();
  let battery = 'USB powered: false\nstatus: 3\nlevel: 45\nscale: 100';
  host.device.shell = async (args) => {
    assert.deepEqual(args, ['dumpsys', '-t', '3', 'battery']);
    return battery;
  };
  const id = await host.command('schedule.save', { ...rule, event: { kind: 'power-on', waitMinutes: 15 } });
  await host.schedules.tick();
  assert.equal(host.schedules.snapshot()[0].eventHealth, 'listening');
  assert.equal(host.state.tasks.length, 0);
  host.queuePaused = true;
  battery = 'USB powered: true\nstatus: 2\nlevel: 45\nscale: 100';
  setTime('2026-11-06T07:00:05+08:00');
  await host.schedules.tick();
  assert.equal(host.schedules.snapshot()[0].waiting, 'paused');
  assert.equal(host.durable.schedules[0].next.trigger.kind, 'power-on');
  assert.equal(host.state.tasks.length, 0);
  const clock = host.schedules.clock;
  host.state = structuredClone(host.durable);
  host.schedules = new ScheduledTasks(host, clock);
  host.queuePaused = false;
  const ended = once(host, 'taskEnded');
  await host.schedules.tick();
  await ended;
  const [item] = host.schedules.snapshot();
  assert.equal(item.id, id);
  assert.equal(item.enabled, true);
  assert.equal(item.next, null);
  assert.equal(item.runs[0].trigger.kind, 'power-on');
  assert.equal(item.runs[0].manual, false);
  setTime('2026-11-06T07:02:00+08:00');
  await host.schedules.tick();
  assert.equal(host.state.tasks.length, 1);
});

test('a disconnect event stays pending for its bound phone and expires without execution', async () => {
  const { host, setTime } = fixture();
  await host.command('schedule.save', { ...rule, event: { kind: 'device-offline', waitMinutes: 1 } });
  await host.schedules.tick();
  assert.equal(host.state.schedules[0].next, null);
  host.devices = [phone('B')];
  setTime('2026-11-06T07:00:05+08:00');
  await host.schedules.tick();
  assert.equal(host.schedules.snapshot()[0].waiting, 'offline');
  assert.equal(host.state.tasks.length, 0);
  setTime('2026-11-06T07:01:06+08:00');
  await host.schedules.tick();
  const [item] = host.schedules.snapshot();
  assert.equal(item.next, null);
  assert.equal(item.runs[0].status, 'missed');
  assert.equal(item.runs[0].trigger.kind, 'device-offline');
  assert.equal(host.state.tasks.length, 0);
});

test('a phone task suppresses its own foreground changes while another phone can trigger a rule', async () => {
  const { host, setTime } = fixture();
  let foreground = 'com.example.home';
  host.device.shell = async () => '0';
  host.device.adb = async (args) =>
    args[1].includes('window policy')
      ? 'showing=false\ninputRestricted=false'
      : `topResumedActivity=ActivityRecord{fixture u0 ${foreground}/.MainActivity}`;
  const event = { kind: 'app-enter', waitMinutes: 15 };
  const first = await host.command('schedule.save', { ...rule, event });
  const second = await host.command('schedule.save', { ...rule, deviceId: 'B', event });
  await host.schedules.tick();
  const active = { serial: 'A' };
  host.activeTask = active;
  foreground = packageName;
  setTime('2026-11-06T07:00:05+08:00');
  await host.schedules.tick();
  assert.equal(host.schedules.find(first).next, null);
  assert.equal(host.schedules.find(second).next.trigger.kind, 'app-enter');
  host.schedules.notePhoneActions(active);
  host.activeTask = null;
  setTime('2026-11-06T07:00:10+08:00');
  const ended = once(host, 'taskEnded');
  await host.schedules.tick();
  await ended;
  const [firstRule, secondRule] = host.schedules.snapshot();
  assert.equal(firstRule.runs.length, 0);
  assert.equal(secondRule.runs[0].trigger.kind, 'app-enter');
  assert.equal(host.state.tasks.length, 1);
  assert.equal(host.state.tasks[0].serial, 'B');
});

test('the bound task cannot trigger itself through a notification from its action app', async () => {
  const { host, setTime } = fixture();
  let notice = '0|com.example.checkin|1|baseline|10000';
  host.device.shell = async (args) => (args[0] === 'am' ? '0' : notice);
  await host.command('schedule.save', { ...rule, event: { kind: 'app-notification', waitMinutes: 15 } });
  await host.schedules.tick();
  const active = { serial: 'A', scheduled: { packageName } };
  host.activeTask = active;
  notice = '0|com.example.checkin|2|own-notice|10000';
  setTime('2026-11-06T07:00:05+08:00');
  await host.schedules.tick();
  host.schedules.notePhoneActions(active);
  host.activeTask = null;
  setTime('2026-11-06T07:00:10+08:00');
  await host.schedules.tick();
  assert.equal(host.state.tasks.length, 0);
  notice = '0|com.example.checkin|3|new-notice|10000';
  setTime('2026-11-06T07:00:15+08:00');
  const ended = once(host, 'taskEnded');
  await host.schedules.tick();
  await ended;
  assert.equal(host.schedules.snapshot()[0].runs[0].trigger.kind, 'app-notification');
  assert.ok(!JSON.stringify(host.durable).includes('new-notice'));
});
