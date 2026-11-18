import test from 'node:test';
import assert from 'node:assert/strict';
import { AndroidReader } from '../../packages/host/src/android-reader.mjs';
import { normalizeHierarchy } from '../../packages/host/src/android-observation.mjs';
import { androidTapPoint } from '../../packages/host/src/android-tap-point.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
import {
  DOUBLE_TAP,
  LONG_PRESS,
  PhoneTouch,
  TAP,
  parseTouchDisplay,
} from '../../packages/host/src/phone-touch.mjs';

const TREE = 'mobile_list_elements_on_screen';
const IMAGE = 'mobile_take_screenshot';
const tree = (label = 'Button', ref = '@e1') => ({
  content: [
    {
      type: 'text',
      text: `One element per line:\n${ref} Button text=${JSON.stringify(label)} at=100,200 size=120x50 clickable`,
    },
  ],
});
const windowDump = (overrides = {}) => {
  const { rotation = 0, focus = 'abc u0 demo.test/.Main', width = 400, height = 800 } = overrides;
  return `  Display: mDisplayId=0 (organized)
    init=400x800 160dpi cur=${width}x${height}
    overrideConfig={320dpi mDisplayRotation=ROTATION_${rotation}}
    mCurrentFocus=Window{${focus}}
    mFocusedApp=ActivityRecord{cde u0 demo.test/.Main t44}
    InsetsSource id=11 type=statusBars frame=[0,0][400,24] visible=true flags=
    mSource=InsetsSource id=11 type=statusBars frame=[0,0][400,24] visible=true
    InsetsSource id=12 type=ime frame=[0,640][400,800] visible=false
  Display: mDisplayId=2
    init=999x999 cur=999x999
    mCurrentFocus=Window{abc u0 other.test/.Main}`;
};
const node = (x, y, width, height, extra = {}) => ({
  class: 'android.widget.Button',
  package: 'demo.test',
  clickable: true,
  visible: true,
  enabled: true,
  rect: { x, y, width, height },
  ...extra,
});
const display = { width: 400, height: 800, density: 160 };
const point = (roots, index = 0, options) =>
  androidTapPoint(normalizeHierarchy({ hierarchy: roots }, { includeLayout: true }), index, display, options);

function fixture() {
  let time = 0;
  const serial = 'A';
  const device = { connection: () => connection, adb: async () => windowDump(settings.display) };
  let connection = { transportId: '1' };
  const settings = { display: {}, tree: tree(), image: 'original' };
  const advance = (ms) => {
    time += ms;
  };
  const waits = [],
    actions = [],
    reads = [],
    timing = [];
  let onWait, onAction;
  const touch = new PhoneTouch(device, {
    clock: () => time,
    random: () => 0.5,
    wait: async (ms, _, { signal }) => {
      waits.push(ms);
      advance(ms);
      await onWait?.();
      signal.throwIfAborted();
    },
  });
  const mobile = new MobileClient({ touch });
  const abort = new AbortController();
  const task = {};
  let ownership = 0;
  mobile.client = {
    callTool: async ({ name, arguments: args }) => {
      if (name === TREE) {
        reads.push(TREE);
        return settings.tree;
      }
      if (name === IMAGE) {
        reads.push(IMAGE);
        return { content: [{ type: 'image', mimeType: 'image/png', data: settings.image }] };
      }
      actions.push({ name, args, at: time });
      advance(args.duration || 0);
      return (await onAction?.(name, args)) || { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const call = (name, args = {}) => {
    const owner = ownership;
    return mobile.call(
      name,
      { device: serial, ...args },
      {
        signal: abort.signal,
        phoneAction: { task, ownership: owner, check: () => assert.equal(ownership, owner, 'takeover') },
        onTiming: (row) => timing.push(row),
      },
    );
  };
  return {
    call,
    settings,
    touch,
    mobile,
    waits,
    actions,
    reads,
    timing,
    advance,
    onWait: (fn) => {
      onWait = fn;
    },
    onAction: (fn) => {
      onAction = fn;
    },
    takeover: () => {
      ownership++;
      touch.interrupt(task);
    },
    reconnect: () => {
      connection = { transportId: '2' };
    },
    stop: () => abort.abort(),
  };
}

test('display snapshots bind the window, orientation, logical size, density and visible system insets', () => {
  const parsed = parseTouchDisplay(windowDump());
  assert.equal(parsed.width, 400);
  assert.equal(parsed.height, 800);
  assert.equal(parsed.density, 320);
  assert.deepEqual(parsed.insets, [{ left: 0, top: 0, right: 400, bottom: 24 }]);
  assert.notEqual(parseTouchDisplay(windowDump({ rotation: 180 })).key, parsed.key);
  assert.notEqual(parseTouchDisplay(windowDump({ focus: 'def u0 demo.test/.Main' })).key, parsed.key);
  const android15 = windowDump({ width: 2560, height: 1440 })
    .replace(' cur=2560x1440', '')
    .replace('320dpi mDisplayRotation=', '320dpi mBounds=Rect(0, 0 - 2560, 1440) mDisplayRotation=');
  assert.equal(parseTouchDisplay(android15).width, 2560);
});

test('ordinary targets vary inside a bounded center, tiny targets stay centered, and overlap avoids neighbors', () => {
  const target = node(100, 100, 100, 80);
  const root = (children) => node(0, 0, 400, 800, { clickable: false, children });
  let sample = 0;
  const ordinary = point([root([target])], 0, { vary: true, random: () => (sample++ % 2 ? 0 : 0.99) });
  assert.deepEqual(ordinary, { x: 156, y: 146 });
  assert.deepEqual(point([root([node(100, 100, 40, 20)])], 0, { vary: true, random: () => 0.99 }), {
    x: 120,
    y: 110,
  });
  const neighbor = point([root([target, node(131, 100, 51, 80)])]);
  assert.ok(neighbor.x < 131 || neighbor.x >= 182);
  assert.equal(point([root([target, node(100, 100, 100, 80)])]), null);

  const overlay = node(95, 100, 57, 80);
  const behind = point([overlay, root([target])], 1);
  assert.ok(behind.x >= 152 && behind.x < 200);
  assert.deepEqual(point([root([node(-10, 150, 30, 30)])]), { x: 10, y: 165 });
  const labeled = node(100, 100, 200, 80, {
    children: [node(114, 119, 40, 30, { text: 'Label', clickable: false })],
  });
  assert.deepEqual(point([root([labeled])], 0, { vary: true, random: () => 0.5 }), { x: 134, y: 134 });
});

test('Android reference resolution checks the actual visible portion and refuses a now-covered point', async () => {
  const control = node(100, 100, 100, 80, { text: 'Tap' });
  let page = { hierarchy: [control] };
  let full = page;
  const connection = {};
  const device = {
    connection: () => connection,
    adb: async (args) => (args[1] === 'tcp:0' ? '2001' : ''),
    forwardList: async () => 'A tcp:2001 localabstract:mobilecli-server',
  };
  const reader = new AndroidReader({
    device,
    quietMs: 0,
    compatible: async () => true,
    request: async (port, method, params) => ({
      bytes: 0,
      value: method === 'device.version' ? { dexSha256: '1'.repeat(64) } : params.full ? full : page,
    }),
  });
  reader.noteUpstream('mobile_launch_app', 'A');
  const read = await reader.read('A');
  const ref = read.result.structuredContent.uiSnapshot.prefix + '_1';
  assert.deepEqual(await reader.resolve('A', ref, { display }), { x: 150, y: 140 });
  full = { hierarchy: [node(85, 85, 130, 105, { package: 'other.test' }), control] };
  await assert.rejects(reader.resolve('A', ref, { display }), { code: 'PHONE_PAGE_CHANGED' });
  page = { hierarchy: [node(100, 105, 100, 80, { text: 'Tap' })] };
  await assert.rejects(reader.resolve('A', ref, { display }), { code: 'PHONE_PAGE_CHANGED' });
});

test('automatic taps use a short dwell, and same-page time already spent reduces the delay', async () => {
  const f = fixture();
  await f.call(TREE);
  await f.call(TAP, { ref: '@e1' });
  f.advance(200);
  await f.call(TAP, { x: 160, y: 225 });
  assert.deepEqual(
    f.actions.map(({ name, args }) => [name, args.duration, args.x, args.y]),
    [
      [LONG_PRESS, 73, 160, 225],
      [LONG_PRESS, 73, 160, 225],
    ],
  );
  assert.deepEqual(f.waits, [85]);
  f.advance(500);
  await f.call(TAP, { x: 161, y: 225 });
  assert.deepEqual(f.waits, [85]);
});

test('a scroll waits for stable positions and the target is rechecked at dispatch', async () => {
  const f = fixture();
  await f.call('mobile_swipe_on_screen', { direction: 'up' });
  f.onWait(() => {
    if (f.waits.length === 2) f.settings.tree = tree('New target');
  });
  await f.call(TAP, { x: 160, y: 225 });
  assert.ok(f.actions[1].at >= 740);
  assert.ok(f.reads.filter((name) => name === TREE).length > 3);
});

test('rotation or changed screenshot blocks coordinates, and a tree reference is scoped to its observed page', async () => {
  for (const mutate of [
    (f) => {
      f.settings.display.rotation = 180;
    },
    (f) => {
      f.settings.image = 'changed';
    },
  ]) {
    const f = fixture();
    await f.call(IMAGE);
    mutate(f);
    await assert.rejects(f.call(TAP, { x: 155, y: 225 }), { code: 'PHONE_PAGE_CHANGED' });
    assert.equal(f.actions.length, 0);
  }
  const f = fixture();
  await f.call(TREE);
  f.settings.tree = tree('Moved');
  await assert.rejects(f.call(TAP, { ref: '@e1' }), { code: 'PHONE_PAGE_CHANGED' });
  assert.equal(f.actions.length, 0);
});

test('a successful page-changing tap stays successful and invalidates the old coordinates', async () => {
  const f = fixture();
  await f.call(TREE);
  f.onAction(() => {
    f.settings.display.focus = 'abc2 u0 demo.test/.Next';
  });
  assert.equal((await f.call(TAP, { ref: '@e1' })).isError, undefined);
  await assert.rejects(f.call(TAP, { x: 160, y: 225 }), { code: 'PHONE_PAGE_CHANGED' });
  assert.equal(f.actions.length, 1);
});

test('double tap is serialized with a short internal gap and suppresses its second press on a page change', async () => {
  const f = fixture();
  await f.call(TREE);
  await f.call(DOUBLE_TAP, { ref: '@e1' });
  assert.deepEqual(
    f.actions.map(({ at, args }) => [at, args.duration]),
    [
      [0, 73],
      [178, 73],
    ],
  );
  const g = fixture();
  await g.call(TREE);
  g.onAction(() => {
    g.settings.display.focus = 'abc2 u0 demo.test/.Other';
  });
  assert.equal((await g.call(DOUBLE_TAP, { ref: '@e1' })).structuredContent.action.outcome, 'unknown');
  assert.equal(g.actions.length, 1);
});

test('a lost touch receipt requires fresh observation and never triggers a replay', async () => {
  const f = fixture();
  await f.call(TREE);
  f.onAction(() => {
    throw Error('transport ended');
  });
  assert.equal((await f.call(TAP, { ref: '@e1' })).structuredContent.action.outcome, 'unknown');
  assert.equal((await f.call(TAP, { x: 160, y: 225 })).structuredContent.action.outcome, 'unknown');
  assert.equal(f.actions.length, 1);
  f.advance(500);
  f.onAction(undefined);
  await f.call(TREE);
  await f.call(TAP, { x: 160, y: 225 });
  assert.equal(f.actions.length, 2);
});

test('stop, takeover and reconnect during the pacing delay cannot dispatch the waiting tap', async () => {
  for (const interrupt of ['stop', 'takeover', 'reconnect']) {
    const f = fixture();
    await f.call(TAP, { x: 160, y: 225 });
    f.onWait(f[interrupt]);
    await assert.rejects(f.call(TAP, { x: 160, y: 225 }));
    assert.equal(f.actions.length, 1);
  }
});

test('manual calls retain their exact Mobile MCP entry point', async () => {
  const f = fixture();
  await f.mobile.call(TAP, { device: 'A', x: 160, y: 225 });
  assert.deepEqual(f.actions, [{ name: TAP, args: { device: 'A', x: 160, y: 225 }, at: 0 }]);
});
