import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AndroidReader, forwardMatches } from '../../packages/host/src/android-reader.mjs';
import {
  normalizeHierarchy,
  hierarchyFingerprint,
  formatObservation,
  validateSelector,
  matchingElements,
  observationElements,
} from '../../packages/host/src/android-observation.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';

const rect = { x: 10, y: 20, width: 80, height: 40 };
const node = (text = 'Settings', extra = {}) => ({
  class: 'android.widget.Button',
  package: 'fixture.app',
  text,
  visible: true,
  enabled: true,
  clickable: true,
  rect,
  ...extra,
});
const hierarchy = (text = 'Settings') => ({ hierarchy: [node(text)] });
function fixture() {
  const connections = new Map([
    ['A', {}],
    ['B', {}],
  ]);
  const forwards = new Map([
    [1000, { serial: 'A', target: 'localabstract:mobilecli-server' }],
    [1001, { serial: 'B', target: 'localabstract:mobilecli-server' }],
  ]);
  const adbCalls = [],
    requests = [],
    removed = [];
  let nextPort = 2000;
  const device = {
    connection: (serial) => connections.get(serial),
    adb: async (args, options) => {
      adbCalls.push({ args, options });
      if (args[0] === 'forward' && args[1] === '--list')
        return [...forwards].map(([port, entry]) => `${entry.serial} tcp:${port} ${entry.target}`).join('\n');
      if (args[0] === 'forward' && args[1] === 'tcp:0') {
        const port = nextPort++;
        forwards.set(port, { serial: options.serial, target: args[2] });
        return String(port);
      }
      if (args[0] === 'forward' && args[1] === '--remove') {
        const port = +args[2].slice(4);
        removed.push(port);
        forwards.delete(port);
        return '';
      }
      throw Error('Unexpected command in read-only fixture');
    },
  };
  const state = { data: hierarchy(), capture: null };
  const reader = new AndroidReader({
    device,
    quietMs: 0,
    compatible: async () => true,
    request: async (port, method, params, signal) => {
      requests.push({ port, method, params });
      const value =
        method === 'device.version'
          ? { dexSha256: 'a'.repeat(64) }
          : state.capture
            ? await state.capture(signal)
            : state.data;
      return { value: structuredClone(value), bytes: 123 };
    },
  });
  reader.noteUpstream('mobile_press_button', 'A');
  reader.noteUpstream('mobile_press_button', 'B');
  return { reader, device, connections, forwards, adbCalls, requests, removed, state };
}
const firstRef = (result) => result.result.content[0].text.match(/@k[0-9a-f]+_\d+/)[0];

test('matching system-bar-only frames do not claim the app is ready', async () => {
  const f = fixture();
  let count = 0;
  const bars = {
    hierarchy: [
      node('', {
        package: 'com.android.systemui',
        clickable: false,
        'content-desc': 'Status bar',
        'resource-id': 'com.android.systemui:id/status_bar',
      }),
    ],
  };
  f.state.capture = async () => (++count < 3 ? bars : hierarchy('Ready'));
  const result = await f.reader.read('A');
  assert.ok(count >= 4);
  assert.equal(result.result.structuredContent.uiSnapshot.settled, true);
  assert.match(result.result.content[0].text, /Ready/);
  f.reader.markDirty('A');
  f.state.capture = async () => bars;
  const pending = await f.reader.read('A');
  assert.equal(pending.result.structuredContent.uiSnapshot.settled, false);
  assert.equal(pending.result.structuredContent.pageState.kind, 'transition');
});

test('compact observations retain visible static text, hints and controls while omitting empty layouts', () => {
  const data = {
    hierarchy: [
      node('', {
        class: 'android.view.ViewGroup',
        clickable: false,
        children: [
          node('Android version', { clickable: false }),
          node('17', { clickable: false }),
          node('', { editable: true, hint: 'Search' }),
          node('hidden', { visible: false }),
        ],
      }),
    ],
  };
  const result = normalizeHierarchy(data);
  assert.equal(result.visited, 5);
  assert.deepEqual(
    result.elements.map((element) => element.text || element.label),
    ['Android version', '17', 'Search'],
  );
  assert.equal(result.omitted, 2);
});

test('password data is absent from compact, JSON and raw model observations', async () => {
  const { reader, state } = fixture();
  state.data = {
    hierarchy: [
      node('private-password', {
        password: true,
        hint: 'private-password',
        'content-desc': 'private-password',
      }),
    ],
  };
  for (const format of ['text', 'json', 'raw']) {
    const result = await reader.read('A', format);
    assert.ok(!JSON.stringify(result).includes('private-password'));
  }
  await reader.close();
});

test('text observations retain a distinct hint and long-press state without treating label words as flags', () => {
  const elements = normalizeHierarchy({
    hierarchy: [
      node('Status clickable editable disabled text', {
        clickable: false,
        'long-clickable': true,
        hint: 'Search by name',
        'content-desc': 'Search records',
      }),
    ],
  }).elements;
  const text = formatObservation({ elements, prefix: '@kabc', settled: true, capturedAt: 'fixture' });
  const [row] = observationElements({ content: [{ type: 'text', text }] });
  assert.equal(row.hint, 'Search by name');
  assert.equal(row.label, 'Search records');
  assert.equal(row.longClickable, true);
  assert.equal(row.clickable, false);
  assert.equal(row.editable, false);
  assert.equal(row.enabled, true);
  assert.equal(matchingElements([row], { text: 'Search by name' }, { actionable: true }).length, 1);
});

test('invalid, cyclic and non-finite trees fail before formatting', () => {
  assert.throws(() => normalizeHierarchy({ hierarchy: [] }));
  assert.throws(() => normalizeHierarchy({ hierarchy: [node('x', { rect: { ...rect, x: NaN } })] }));
  const recursive = node();
  recursive.children = [recursive];
  assert.throws(() => normalizeHierarchy({ hierarchy: [recursive] }));
});

test('selectors use exact text by default and refuse arbitrary matching code', () => {
  const elements = normalizeHierarchy({
    hierarchy: [node('Search'), node('Search apps', { rect: { ...rect, y: 90 } })],
  }).elements;
  assert.equal(matchingElements(elements, validateSelector({ text: 'Search' })).length, 1);
  assert.equal(matchingElements(elements, validateSelector({ text: 'Search', exact: false })).length, 2);
  for (const value of [
    {},
    { regex: '.*' },
    { text: 'x', script: 'code' },
    { text: '' },
    { text: 'x', exact: 'yes' },
  ])
    assert.throws(() => validateSelector(value));
});

test('target selection prefers an interactive parent and preserves real ambiguity', () => {
  const elements = normalizeHierarchy({
    hierarchy: [node('Search', { clickable: false }), node('Search', { rect: { ...rect, width: 120 } })],
  }).elements;
  assert.equal(matchingElements(elements, { text: 'Search' }, { actionable: true }).length, 1);
  elements.push({ ...elements[1], rect: { ...rect, y: 150 } });
  assert.equal(matchingElements(elements, { text: 'Search' }, { actionable: true }).length, 2);
});

test('forward bindings match exact serial, local port and MobileCLI socket only', () => {
  const text = 'A tcp:123 localabstract:mobilecli-server\nB tcp:456 localabstract:other';
  assert.equal(forwardMatches(text, 'A', 123), true);
  assert.equal(forwardMatches(text, 'B', 123), false);
  assert.equal(forwardMatches(text, 'B', 456), false);
});

test('each fast read fetches live data with no idle sleep and clears no other forward', async () => {
  const { reader, state, requests, forwards, removed } = fixture();
  const first = await reader.read('A');
  state.data = hierarchy('Changed');
  const second = await reader.read('A');
  assert.match(first.result.content[0].text, /Settings/);
  assert.match(second.result.content[0].text, /Changed/);
  assert.ok(
    requests
      .filter((request) => request.method === 'device.dump.ui')
      .every((request) => request.params.waitUntilIdle === 0),
  );
  await reader.close();
  assert.deepEqual(removed, [2000]);
  assert.ok(forwards.has(1000));
});

test('post-action reads wait for two matching fresh snapshots, not a fixed long delay', async () => {
  const { reader, state } = fixture();
  let capture = 0;
  state.capture = async () => hierarchy(++capture === 1 ? 'Loading' : 'Ready');
  reader.markDirty('A');
  const result = await reader.read('A');
  assert.equal(result.timing.readSnapshots, 3);
  assert.match(result.result.content[0].text, /settled=true/);
  assert.match(result.result.content[0].text, /Ready/);
  await reader.close();
});

test('continuously changing pages have bounded settling and are explicitly marked unsettled', async () => {
  const { reader, state } = fixture();
  let capture = 0;
  state.capture = async () => hierarchy('Frame ' + ++capture);
  reader.markDirty('A');
  const result = await reader.read('A');
  assert.ok(result.timing.readSnapshots <= 5);
  assert.match(result.result.content[0].text, /settled=false/);
  await reader.close();
});

test('a ref is freshly validated and resolves to the current control center', async () => {
  const { reader } = fixture();
  const result = await reader.read('A');
  assert.deepEqual(await reader.resolve('A', firstRef(result)), { x: 50, y: 40 });
  await reader.close();
});

test('changed layouts, older observations and refs from another phone are never dispatched', async () => {
  const { reader, state } = fixture();
  const first = await reader.read('A');
  await reader.read('B');
  await assert.rejects(reader.resolve('B', firstRef(first)), /重新观察/);
  state.data = hierarchy('Other page');
  await assert.rejects(reader.resolve('A', firstRef(first)), /重新观察/);
  const current = await reader.read('A');
  await assert.rejects(reader.resolve('A', firstRef(first)), /重新观察/);
  assert.deepEqual(await reader.resolve('A', firstRef(current)), { x: 50, y: 40 });
  await reader.close();
});

test('a forward rebound during a read cannot return another phone data or remove its mapping', async () => {
  const { reader, state, forwards, removed } = fixture();
  state.capture = async () => {
    forwards.set(2000, { serial: 'B', target: 'localabstract:mobilecli-server' });
    return hierarchy();
  };
  assert.equal(await reader.read('A'), null);
  assert.deepEqual(removed, []);
  assert.equal(forwards.get(2000).serial, 'B');
});

test('an ADB transport change invalidates refs before any device request', async () => {
  const { reader, connections, requests } = fixture();
  const first = await reader.read('A');
  const count = requests.length;
  connections.set('A', {});
  await assert.rejects(reader.resolve('A', firstRef(first)));
  assert.equal(requests.length, count);
  await reader.close();
});

test('unsupported versions, disabled optimization and cold devices leave the existing MCP path available', async () => {
  for (const mode of ['unsupported', 'disabled', 'cold']) {
    const { reader, adbCalls, requests } = fixture();
    if (mode === 'unsupported') reader.compatible = async () => false;
    if (mode === 'disabled') reader.enabled = () => false;
    if (mode === 'cold') reader.seen.clear();
    assert.equal(await reader.read('A'), null);
    assert.equal(adbCalls.length, 0);
    assert.equal(requests.length, 0);
  }
});

test('read failures use a bounded fallback backoff rather than delaying every request', async () => {
  const { reader, state, requests } = fixture();
  state.capture = async () => {
    throw Error('not available');
  };
  assert.equal(await reader.read('A'), null);
  const count = requests.length;
  assert.equal(await reader.read('A'), null);
  assert.equal(requests.length, count);
  assert.equal(reader.state, 'fallback');
});

test('aborting a live read propagates cancellation rather than dispatching an MCP fallback', async () => {
  const { reader, state } = fixture();
  const controller = new AbortController();
  state.capture = async (signal) => {
    await delay(100, undefined, { signal });
    return hierarchy();
  };
  const pending = reader.read('A', 'text', { signal: controller.signal });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending);
  await reader.close();
});

test('Mobile MCP still executes all gestures after fast refs are revalidated', async () => {
  const calls = [],
    checked = [];
  const client = new MobileClient({
    fastReader: {
      resolve: async (device, ref) => {
        checked.push({ device, ref });
        return { x: 50, y: 40 };
      },
      markDirty: () => {},
      noteUpstream: () => {},
    },
  });
  client.client = {
    callTool: async (call) => {
      calls.push(call);
      return { content: [] };
    },
  };
  await client.call('mobile_click_on_screen_at_coordinates', { device: 'A', ref: '@kabc_1', x: 999, y: 999 });
  assert.deepEqual(checked, [{ device: 'A', ref: '@kabc_1' }]);
  assert.deepEqual(calls[0].arguments, { device: 'A', x: 50, y: 40 });
});

test('a stale fast ref fails before the underlying MCP action is sent', async () => {
  let dispatched = 0;
  const client = new MobileClient({
    fastReader: {
      resolve: async () => {
        throw Error('stale');
      },
    },
  });
  client.client = {
    callTool: async () => {
      dispatched++;
      return { content: [] };
    },
  };
  await assert.rejects(client.call('mobile_click_on_screen_at_coordinates', { device: 'A', ref: '@kabc_1' }));
  assert.equal(dispatched, 0);
});

test('observation fingerprints include page identity, target state and geometry', () => {
  const base = normalizeHierarchy(hierarchy()).elements;
  for (const change of [
    { package: 'other.app' },
    { enabled: false },
    { checked: true },
    { rect: { ...rect, y: 90 } },
  ])
    assert.notEqual(hierarchyFingerprint(base), hierarchyFingerprint([{ ...base[0], ...change }]));
  assert.match(
    formatObservation({ prefix: '@kabc', elements: base, settled: true, capturedAt: 'now' }),
    /@kabc_1/,
  );
});

test('large and deeply nested real hierarchies remain readable without a fixed node or depth cutoff', () => {
  const deep = node('deep-target');
  let root = deep;
  for (let index = 0; index < 160; index++) root = node('', { clickable: false, children: [root] });
  const result = normalizeHierarchy({
    hierarchy: [root, ...Array.from({ length: 12500 }, (_, index) => node('item-' + index))],
  });
  assert.equal(result.visited, 12661);
  assert.equal(result.elements[0].text, 'deep-target');
  assert.equal(result.elements.at(-1).text, 'item-12499');
});
