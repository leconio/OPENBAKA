import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { PhoneMirror } from '../../packages/host/src/mirror.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
import { phoneToolDefinitions, validateBatch } from '../../packages/host/src/phone-tools.mjs';
import { recordModelTiming, recordPhoneTiming } from '../../packages/host/src/performance.mjs';

const tree = {
  content: [{ type: 'text', text: 'One element per line:\n@e1 Button text="Settings" at=0,0 size=20x20' }],
};
function fixture() {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/speedup-unit', vault: {} });
  host.state = {
    settings: { phoneObservationMode: 'accessibility' },
    serial: 'A',
    selectedDevices: ['A'],
    tasks: [],
    wechat: {},
  };
  const task = {
    id: 't',
    sessionId: 's',
    status: 'running',
    serial: 'A',
    devices: { deviceIds: ['A'] },
    source: 'desktop',
    maxSteps: 20,
    actionCount: 0,
    steps: [],
  };
  host.activeTask = task;
  host.state.tasks.push(task);
  host.taskAbort = new AbortController();
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  const calls = [];
  host.mobile = {
    chain: Promise.resolve(),
    releaseAutomation: async () => {},
    call: async (name, args, options) => {
      calls.push({ name, args, options });
      options?.onTiming?.({ queueMs: 2, connectMs: 0, toolMs: 3 });
      return name === 'mobile_list_elements_on_screen' ? tree : { content: [{ type: 'text', text: 'done' }] };
    },
  };
  host.device.sleepDisplay = async () => ({ locked: false, screenOff: true });
  host.device.status = async () => ({ locked: false, screenOff: true });
  return { host, task, calls };
}
const tap = { name: 'mobile_click_on_screen_at_coordinates', arguments: { x: 10, y: 10 } };
const type = { name: 'mobile_type_keys', arguments: { text: 'synthetic' } };

test('single actions return a fresh tree in the same call and retain the input guard', async () => {
  const { host, task, calls } = fixture();
  const result = await host.agentCall('mobile_type_keys', { device: 'A', text: 'synthetic' });
  assert.deepEqual(
    calls.map((call) => call.name),
    ['mobile_type_keys', 'mobile_list_elements_on_screen'],
  );
  assert.equal(typeof calls[0].options.around, 'function');
  assert.equal(calls[0].args.observe, undefined);
  assert.match(result.content.at(-1).text, /@e1/);
  assert.equal(task.actionCount, 1);
  assert.equal(task.steps[1].automatic, true);
  assert.equal(task.performance.tools.mobile_type_keys.count, 1);
  assert.equal(task.performance.agentCalls, 1);
  assert.ok(task.steps.every((step) => step.endedAt && step.durationMs >= 0));
});

test('visual-only actions can skip the automatic tree without changing the upstream schema', async () => {
  const { host, calls } = fixture();
  await host.agentCall('mobile_press_button', { device: 'A', button: 'HOME', observe: false });
  assert.equal(calls.length, 1);
  assert.equal(Object.hasOwn(calls[0].args, 'observe'), false);
  await assert.rejects(
    host.agentCall('mobile_press_button', { device: 'A', button: 'HOME', observe: 'false' }),
  );
  assert.equal(calls.length, 1);
});

test('the batch is executed by the host and each physical action keeps its guard', async () => {
  const { host, task, calls } = fixture();
  let checks = 0;
  host.device.sleepDisplay = async () => {
    checks++;
    return { screenOff: true };
  };
  const result = await host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] });
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name, type.name, 'mobile_list_elements_on_screen'],
  );
  assert.equal(checks, 2);
  assert.equal(task.actionCount, 2);
  assert.equal(task.performance.agentCalls, 1);
  assert.equal(typeof calls[1].options.around, 'function');
  assert.equal(result.isError, undefined);
  assert.match(result.content.at(-1).text, /@e1/);
});

test('batch device ownership and supported tools are validated before the first action', async () => {
  const { host, task, calls } = fixture();
  for (const steps of [
    [tap, { ...type, arguments: { device: 'B', text: 'synthetic' } }],
    [tap, { name: 'mobile_batch_commands', arguments: {} }],
    [tap, { name: 'request_confirmation', arguments: {} }],
    [tap, { ...type, arguments: { observe: false, text: 'synthetic' } }],
  ])
    await assert.rejects(host.agentCall('mobile_batch_commands', { device: 'A', steps }));
  assert.equal(calls.length, 0);
  assert.equal(task.actionCount, 0);
});

test('a batch stops after a failed tool and reports the completed prefix', async () => {
  const { host, task, calls } = fixture();
  const original = host.mobile.call;
  host.mobile.call = async (...args) => {
    const result = await original(...args);
    return args[0] === type.name ? { isError: true, content: [{ type: 'text', text: 'failed' }] } : result;
  };
  const result = await host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type, tap] });
  assert.equal(result.isError, true);
  assert.equal(task.actionCount, 2);
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name, type.name, 'mobile_list_elements_on_screen'],
  );
  assert.match(result.content[0].text, /1/);
  assert.match(result.content.at(-1).text, /@e1/);
  assert.equal(result.structuredContent.batch.completed, 1);
});

test('cancellation between batch steps never dispatches the remaining prefix or observation', async () => {
  const { host, calls } = fixture();
  const original = host.mobile.call;
  host.mobile.call = async (...args) => {
    const result = await original(...args);
    host.taskAbort.abort();
    return result;
  };
  await assert.rejects(host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] }));
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name],
  );
});

test('manual takeover ends an old batch with partial results and a fresh observation on continuation', async () => {
  const { host, calls } = fixture();
  const original = host.mobile.call;
  host.mobile.call = async (...args) => {
    const result = await original(...args);
    if (calls.length === 1) host.manual = true;
    return result;
  };
  const pending = host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] });
  await delay(5);
  assert.equal(calls.length, 1);
  await host.continueTask();
  const result = await pending;
  assert.equal(result.structuredContent.batch.completed, 1);
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name, 'mobile_list_elements_on_screen'],
  );
});

test('parallel model calls cannot interleave an action and its result observation', async () => {
  const { host, calls } = fixture();
  await Promise.all([
    host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' }),
    host.agentCall('mobile_type_keys', { device: 'A', text: 'synthetic' }),
  ]);
  assert.deepEqual(
    calls.map((call) => call.name),
    [
      'mobile_press_button',
      'mobile_list_elements_on_screen',
      'mobile_type_keys',
      'mobile_list_elements_on_screen',
    ],
  );
});

test('a failed post-action observation does not misreport the completed action as failed', async () => {
  const { host, task, calls } = fixture();
  const original = host.mobile.call;
  host.mobile.call = async (...args) => {
    if (args[0] === 'mobile_list_elements_on_screen') throw Error('unavailable');
    return original(...args);
  };
  const result = await host.agentCall('mobile_press_button', { device: 'A', button: 'HOME' });
  assert.ok(!result.isError);
  assert.equal(task.steps[0].status, 'completed');
  assert.equal(calls.length, 1);
  assert.match(result.content.at(-1).text, /观察|observation/i);
});

test('a lit or unreadable physical screen does not interrupt an unlocked phone batch', async () => {
  for (const screenOff of [null, false]) {
    const { host, calls } = fixture();
    host.device.sleepDisplay = async () => ({ locked: false, screenOff });
    const result = await host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] });
    assert.equal(result.isError, undefined);
    assert.deepEqual(
      calls.map((call) => call.name),
      [tap.name, type.name, 'mobile_list_elements_on_screen'],
    );
  }
});

test('an actual screen lock still stops the remaining batch immediately', async () => {
  const { host, calls } = fixture();
  host.device.sleepDisplay = async () => ({ locked: true, screenOff: null });
  const result = await host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] });
  assert.equal(result.isError, true);
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name],
  );
});

test('a post-action screen lock is unlocked automatically before the remaining batch', async () => {
  const { host, calls } = fixture();
  let locked = true,
    unlocks = 0;
  host.device.sleepDisplay = async () => ({ locked, screenOff: true });
  host.unlocks.snapshot = () => ({ A: { hasPassword: true, blocked: false } });
  host.unlockPhone = async () => {
    locked = false;
    unlocks++;
    return { locked, screenOff: true };
  };
  const result = await host.agentCall('mobile_batch_commands', { device: 'A', steps: [tap, type] });
  assert.notEqual(result.isError, true);
  assert.equal(unlocks, 1);
  assert.deepEqual(
    calls.map((call) => call.name),
    [tap.name, type.name, 'mobile_list_elements_on_screen'],
  );
});

test('tool discovery exposes controlled batching and optional observations without mutating upstream tools', () => {
  const upstream = [
    {
      name: 'mobile_press_button',
      description: 'Press',
      inputSchema: { type: 'object', properties: { device: { type: 'string' } } },
    },
  ];
  const tools = phoneToolDefinitions(upstream);
  assert.equal(tools.at(-1).name, 'mobile_batch_commands');
  assert.equal(tools[0].inputSchema.properties.observe.default, true);
  assert.equal(upstream[0].inputSchema.properties.observe, undefined);
  assert.equal(validateBatch({ steps: Array(7).fill(tap) }, 'A').length, 7);
});

test('lightweight checks query fresh physical state in one ADB round-trip and never reuse a cached off state', async () => {
  const manager = new DeviceManager({});
  const calls = [];
  let off = true;
  manager.adb = async (args) => {
    calls.push(args);
    return `showing=false inputRestricted=false\nDisplay 123\n    powerMode=${off ? 'OFF' : 'ON'}`;
  };
  const first = await manager.status('A', { lightweight: true });
  off = false;
  const second = await manager.status('A', { lightweight: true });
  assert.equal(first.screenOff, true);
  assert.equal(second.screenOff, false);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((args) => !args.join(' ').includes('getprop')));
});

test('screen-off verification uses the primary physical display, including when virtual and external displays are off', () => {
  const manager = new DeviceManager({});
  const policy = 'showing=true\ninputRestricted=true';
  const physical = 'Display 123 (HWC display 0):\nDisplay 99\n    powerMode=OFF\nDisplay 123';
  const virtual = '\nVirtual Display 456\n    powerMode=OFF';
  assert.equal(manager.parseStatus('A', policy, physical + '\n    powerMode=ON' + virtual).screenOff, false);
  assert.equal(manager.parseStatus('A', policy, physical + '\n    powerMode=OFF' + virtual).screenOff, true);
  for (const mode of ['Off', 'off'])
    assert.equal(
      manager.parseStatus('A', policy, physical + '\n    powerMode=' + mode + virtual).screenOff,
      true,
    );
  assert.equal(manager.parseStatus('A', policy, physical + '\n    powerMode=On' + virtual).screenOff, false);
  assert.equal(manager.parseStatus('A', policy, virtual.trim()).screenOff, null);
  assert.equal(manager.parseStatus('A', 'showing=true', physical).locked, null);
});

test('mirror screen-off sends power control over the existing stream, waking Android only from logical sleep', async () => {
  for (const initial of ['Awake', 'Dozing']) {
    let wakefulness = initial;
    const writes = [];
    const device = {
      shell: async (args) => {
        assert.deepEqual(args, ['dumpsys', 'power']);
        return '  mWakefulness=' + wakefulness;
      },
      status: async () => ({ screenOff: true }),
    };
    const mirror = new PhoneMirror(device, () => {});
    const session = {
      serial: 'A',
      controller: new AbortController(),
      control: {
        writable: true,
        write: (message, done) => {
          writes.push(message);
          wakefulness = 'Awake';
          done();
        },
      },
    };
    mirror.session = session;
    await mirror.turnScreenOff('A');
    assert.equal(mirror.session, session);
    assert.equal(writes.length, 1);
    const packet = writes[0];
    if (initial === 'Awake') assert.deepEqual(packet, Buffer.from([10, 0]));
    else {
      assert.equal(packet.length, 32);
      assert.deepEqual([...packet.subarray(0, 4)], [10, 0, 0, 0]);
      assert.deepEqual([...packet.subarray(16, 18)], [0, 1]);
      assert.equal(packet.readUInt32BE(4), 224);
      assert.equal(packet.readUInt32BE(18), 224);
      assert.deepEqual([...packet.subarray(-2)], [10, 0]);
    }
  }
});

test('full status caches only successful Android-version reads per device and connection', async () => {
  const manager = new DeviceManager({});
  let reads = 0,
    transport = 1;
  manager.adb = async () =>
    `List of devices attached\nA device transport_id:${transport}\nB device transport_id:2\n`;
  manager.identity = async (serial) => serial;
  manager.shell = async (args) => {
    if (args[0] === 'getprop') {
      reads++;
      return '17';
    }
    return args[1] === 'SurfaceFlinger' ? 'powerMode=OFF' : 'showing=false inputRestricted=false';
  };
  await manager.list();
  await manager.status('A');
  await manager.status('A');
  await manager.status('B');
  assert.equal(reads, 2);
  transport = 3;
  await manager.list();
  await manager.status('A');
  await manager.status('B');
  assert.equal(reads, 3);
});

test('mobile timings separate queue, device dispatch and the input-method guard', async () => {
  const client = new MobileClient({});
  client.client = {
    callTool: async () => {
      await delay(3);
      return { content: [] };
    },
  };
  const timings = [];
  await Promise.all([
    client.call(
      type.name,
      { device: 'A', text: 'private-content' },
      {
        around: async (dispatch) => {
          await delay(3);
          return dispatch();
        },
        onTiming: (sample) => timings.push(sample),
      },
    ),
    client.call(
      'mobile_list_elements_on_screen',
      { device: 'A' },
      { onTiming: (sample) => timings.push(sample) },
    ),
  ]);
  assert.equal(timings.length, 2);
  assert.ok(timings[0].inputGuardMs > 0);
  assert.ok(timings[1].queueMs > timings[0].queueMs);
  assert.ok(!JSON.stringify(timings).includes('private-content'));
});

test('performance summaries only retain numeric timings and counts', () => {
  const task = {};
  recordPhoneTiming(task, type.name, { toolMs: 12, queueMs: 4, secret: 'private-ui-content' });
  recordModelTiming(task, { durationMs: 30, firstByteMs: 10, ok: true, body: 'private-ui-content' });
  assert.equal(task.performance.modelRequests, 1);
  assert.equal(task.performance.stages.modelFirstByte.totalMs, 10);
  assert.ok(!JSON.stringify(task).includes('private-ui-content'));
});

test('a longer batch can use an authorized power action and still observes its completed prefix', async () => {
  const f = fixture();
  const steps = Array.from({ length: 8 }, (_, index) =>
    index === 0 ? { name: 'mobile_press_button', arguments: { button: 'POWER' } } : tap,
  );
  const result = await f.host.agentCall('mobile_batch_commands', { device: 'A', steps });
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.batch.completed, 8);
  assert.equal(f.task.actionCount, 8);
  assert.equal(f.calls[0].name, 'mobile_press_button');
});
