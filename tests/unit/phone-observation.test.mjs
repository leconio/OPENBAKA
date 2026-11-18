import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { AppInfo } from '../../packages/host/src/app-info.mjs';
import { observationElements } from '../../packages/host/src/android-observation.mjs';
import { PhoneImageReader } from '../../packages/host/src/phone-image-reader.mjs';
import { phoneObservation, phoneObservationForPackage } from '../../packages/host/src/phone-observation.mjs';
import { replaceImageText } from '../../packages/host/src/phone-text-input.mjs';
import { validateBatch } from '../../packages/host/src/phone-tools.mjs';
import { createState } from '../../packages/host/src/state/create-state.mjs';

const serial = 'fixture-phone';
const pkg = 'com.example.canvas';
const focus = (pkg) => `mCurrentFocus=Window{abc123 u0 ${pkg}/.MainActivity}`;
const screenshot = (change) => {
  const png = new PNG({ width: 80, height: 120 });
  png.data.fill(255);
  if (change === 'status') png.data[0] = 140;
  if (change === 'target') png.data.fill(0, 50 * 80 * 4, 67 * 80 * 4);
  return {
    data: PNG.sync.write(png).toString('base64'),
    backend: 'adb',
    capturedAt: new Date().toISOString(),
  };
};

test('observation settings load safely and resolve the foreground package using a native window query', async () => {
  const defaultState = createState().settings;
  assert.equal(defaultState.phoneObservationMode, 'image');
  assert.equal(createState({ settings: {} }).settings.phoneObservationMode, 'image');
  const explicit = createState({ settings: { phoneObservationMode: 'accessibility' } }).settings;
  assert.equal(explicit.phoneObservationMode, 'accessibility');
  let current = focus(pkg);
  let queries = 0;
  const device = {
    adb: async (args) => {
      assert.match(args[1], /dumpsys .*window/);
      queries++;
      return current;
    },
  };
  assert.equal((await phoneObservation(defaultState, device, serial)).mode, 'image');
  assert.equal((await phoneObservation({}, device, serial)).mode, 'image');
  assert.equal(phoneObservationForPackage({}, pkg), 'image');
  assert.equal((await phoneObservation(explicit, device, serial)).mode, 'accessibility');
  assert.equal(queries, 0);
  const settings = createState({
    settings: { phoneObservationMode: 'manual', phoneAppModes: { [pkg]: 'image', broken: 'image' } },
  }).settings;
  assert.deepEqual(settings.phoneAppModes, { [pkg]: 'image' });
  assert.equal((await phoneObservation(settings, device, serial)).mode, 'image');
  current = `mCurrentFocus=Window{abc124 u0 PopupWindow:1}\nmFocusedApp=ActivityRecord{abc123 u0 ${pkg}/.MainActivity t1}`;
  assert.equal((await phoneObservation(settings, device, serial)).mode, 'image');
  current = focus('com.example.other');
  assert.equal((await phoneObservation(settings, device, serial)).mode, 'accessibility');
});

test('the app list includes installed system and non-launchable packages', async () => {
  const connection = {};
  const device = {
    connection: () => connection,
    credentialUser: async () => '0',
    shell: async (args) => {
      assert.deepEqual(args, ['cmd', 'package', 'list', 'packages', '--user', '0']);
      return `package:android\npackage:${pkg}\npackage:com.example.background`;
    },
  };
  const apps = new AppInfo({
    device,
    inventory: async () => ({ structuredContent: { apps: [{ name: 'Canvas', packageName: pkg }] } }),
  });
  assert.deepEqual(await apps.installed(serial), [
    { packageName: 'android', name: 'android' },
    { packageName: pkg, name: 'Canvas' },
    { packageName: 'com.example.background', name: 'com.example.background' },
  ]);
});

test('OCR observations reuse matching pixels and reject stale visual refs and coordinates', async () => {
  let connection = {};
  let frame = screenshot();
  const device = {
    connection: () => connection,
    adb: async () => focus(pkg),
    shell: async () => 'Physical size: 160x240',
  };
  const reader = new PhoneImageReader(device, async () => frame);
  let calls = 0;
  reader.recognize = async () => {
    calls++;
    return [
      {
        paragraphs: [{ lines: [{ text: 'Save', confidence: 95, bbox: { x0: 10, y0: 50, x1: 40, y1: 67 } }] }],
      },
    ];
  };
  const result = await reader.read('task', serial, 'text');
  const [save] = observationElements(result);
  assert.equal(save.text, 'Save');
  assert.equal(save.clickable, false);
  frame = screenshot('status');
  const repeated = await reader.read('task', serial, 'json');
  assert.equal(observationElements(repeated)[0].ref, save.ref);
  assert.equal(calls, 1);
  assert.deepEqual(await reader.resolve('task', serial, save.ref), { x: 50, y: 117 });
  await assert.rejects(reader.resolve('other', serial, save.ref), { code: 'PHONE_PAGE_CHANGED' });
  frame = screenshot('target');
  await assert.rejects(reader.resolve('task', serial, save.ref), { code: 'PHONE_PAGE_CHANGED' });
  await reader.screenshot('task', serial);
  assert.deepEqual(await reader.resolveCoordinates('task', serial, 50, 117), { x: 50, y: 117 });
  connection = {};
  await assert.rejects(reader.resolveCoordinates('task', serial, 50, 117), { code: 'PHONE_PAGE_CHANGED' });
});

test('a scrcpy reference can use a fresh still image when the stream is idle', async () => {
  const connection = {};
  let changed = false;
  const device = {
    connection: () => connection,
    adb: async () => focus(pkg),
    shell: async () => 'Physical size: 80x120',
  };
  const reader = new PhoneImageReader(device, async (_, _signal, backend) => ({
    ...screenshot(backend === 'adb' && changed ? 'target' : undefined),
    backend: backend || 'scrcpy',
  }));
  reader.recognize = async () => [
    {
      paragraphs: [
        {
          lines: [
            {
              text: 'Save',
              confidence: 95,
              bbox: { x0: 10, y0: 50, x1: 40, y1: 67 },
            },
          ],
        },
      ],
    },
  ];
  const [save] = observationElements(await reader.read('task', serial, 'json'));
  assert.deepEqual(await reader.resolve('task', serial, save.ref), { x: 25, y: 58 });
  changed = true;
  await assert.rejects(reader.resolve('task', serial, save.ref), { code: 'PHONE_PAGE_CHANGED' });
});

test('a stale OCR tap can re-anchor once to a nearby unique label in the same window', async () => {
  let current = screenshot();
  let window = focus(pkg);
  let candidates = [10];
  const connection = {};
  const device = {
    connection: () => connection,
    adb: async () => window,
    shell: async () => 'Physical size: 80x120',
  };
  const reader = new PhoneImageReader(device, async () => current);
  reader.recognize = async () =>
    candidates.map((x) => ({
      paragraphs: [
        { lines: [{ text: 'Search', confidence: 95, bbox: { x0: x, y0: 50, x1: x + 22, y1: 67 } }] },
      ],
    }));
  let refreshes = 0;
  const original = observationElements(await reader.read('task', serial))[0];
  const resolve = (ref) =>
    reader.resolve('task', serial, ref, undefined, undefined, {
      onRefresh: () => {
        refreshes++;
      },
    });
  current = screenshot('target');
  candidates = [13];
  assert.deepEqual(await resolve(original.ref), { x: 24, y: 58 });
  assert.equal(refreshes, 1);
  const currentPoint = observationElements(await reader.read('task', serial))[0];
  current = screenshot();
  candidates = [14];
  assert.deepEqual(
    await reader.resolveCoordinates('task', serial, currentPoint.rect.x, 57, undefined, undefined, {
      onRefresh: () => {
        refreshes++;
      },
    }),
    { x: 25, y: 58 },
  );
  assert.equal(refreshes, 2);
  const moved = observationElements(await reader.read('task', serial))[0];
  current = screenshot('target');
  candidates = [13, 48];
  await assert.rejects(resolve(moved.ref), { code: 'PHONE_PAGE_CHANGED' });
  assert.equal(refreshes, 2);
  const ambiguous = observationElements(await reader.read('task', serial))[0];
  window = focus('com.example.other');
  await assert.rejects(resolve(ambiguous.ref), { code: 'PHONE_PAGE_CHANGED' });
});

test('image replacement submits only after verifying the field and the complete entered text', async () => {
  const connection = {};
  const frame = {
    focus: `abc123:0:${pkg}/.MainActivity:${pkg}`,
    packageName: pkg,
    window: `${pkg}/.MainActivity`,
    inputWidth: 80,
    inputHeight: 120,
    height: 120,
    statusRows: 4,
  };
  const args = {
    device: serial,
    text: 'Mac Studio 64G',
    replace: { x: 4, y: 4, width: 70, height: 25 },
    submit: true,
  };
  assert.throws(() =>
    validateBatch(
      {
        device: serial,
        steps: [
          {
            name: 'mobile_type_keys',
            arguments: {
              ...args,
              replace: { ...args.replace, width: -1 },
            },
          },
        ],
      },
      serial,
    ),
  );
  for (const [reads, entered] of [
    [['Mac Studio 64G'], true],
    [['Mac Studio 64G旧词'], false],
    [['Mac Studio 64G|', 'Mac Studio 64G'], true],
    [['Mac Studio 64G|', '|Mac Studio 64G'], true],
    [['Mac Studio 64G|', 'Mac Studio 64G|'], false],
  ]) {
    const calls = [];
    const options = { signal: new AbortController().signal, phoneAction: { check() {} } };
    const device = {
      connection: () => connection,
      adb: async (command) =>
        command.includes('input_method')
          ? `isShowing: true\n  curEditorInfo:\n    inputType=0x1 imeOptions=0x3 fieldId=0x12\n    packageName=${pkg}\n`
          : focus(pkg),
      shell: async (command) => {
        calls.push(command.at(-1));
      },
    };
    const reader = {
      frame: async () => frame,
      textInRegion: async () => {
        calls.push('verify');
        return reads[calls.filter((call) => call === 'verify').length - 1];
      },
    };
    const mobile = {
      call: async (_, input, opts) => {
        await opts.phoneAction.beforeDispatch();
        assert.equal(input.text, args.text);
        calls.push('type');
        return { structuredContent: { action: { outcome: 'confirmed' } } };
      },
    };
    const result = await replaceImageText(device, mobile, reader, args, options);
    assert.equal(result.structuredContent.textReplacement.verified, entered);
    assert.deepEqual(calls, [
      'KEYCODE_A',
      'type',
      'verify',
      ...(reads.length > 1 ? ['KEYCODE_MOVE_HOME', 'verify'] : []),
      ...(entered ? ['KEYCODE_ENTER'] : []),
    ]);
  }
});

test('the Agent uses only visual observation for selected apps and re-evaluates after navigation', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/phone-observation-test', vault: {} });
  const task = {
    id: 'task',
    status: 'running',
    source: 'desktop',
    serial,
    devices: { deviceIds: [serial] },
    steps: [],
    actionCount: 0,
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.state = createState({
    serial,
    settings: { phoneObservationMode: 'manual', phoneAppModes: { [pkg]: 'image' } },
  });
  host.changed = () => {};
  let focused = pkg;
  host.device.adb = async () => focus(focused);
  host.device.sleepDisplay = async () => ({ locked: false, screenOff: true });
  const calls = [];
  host.mobile.call = async (name, args) => {
    calls.push({ name, args });
    if (name === 'mobile_click_on_screen_at_coordinates') focused = 'com.example.other';
    return { content: [{ type: 'text', text: 'fixture' }] };
  };
  const ref = '@v99ab_1';
  host.imageReader.read = async () => ({
    content: [{ type: 'text', text: `${ref} VisualText text="Save" at=10,20 size=20x10 confidence=95` }],
    structuredContent: { uiSnapshot: { backend: 'image' } },
  });
  host.imageReader.resolve = async () => ({ x: 20, y: 25 });
  const result = await host.agentCall('mobile_tap_target', { device: serial, target: { text: 'Save' } });
  assert.equal(result.structuredContent.decision.acted, true);
  assert.deepEqual(
    calls.map(({ name }) => name),
    ['mobile_click_on_screen_at_coordinates', 'mobile_list_elements_on_screen'],
  );
  assert.deepEqual(calls[0].args, { device: serial, x: 20, y: 25 });
  await assert.rejects(host.agentCall('mobile_click_on_screen_at_coordinates', { device: serial, ref }), {
    code: 'PHONE_PAGE_CHANGED',
  });
  assert.equal(calls.length, 2);
});
