import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import {
  DecisionModel,
  decisionDefaults,
  publicDecision,
  decisionEndpoint,
  decisionState,
} from '../../packages/host/src/decision-model.mjs';
import { publicTask } from '../../packages/host/src/storage.mjs';
import { phoneToolDefinitions } from '../../packages/host/src/phone-tools.mjs';
import { decisionRunPrompt } from '../../packages/host/src/runtime.mjs';

const vault = {
  seal: async (v) => 'sealed:' + Buffer.from(v).toString('base64'),
  open: async (v) => Buffer.from(v.slice(7), 'base64').toString(),
};
const profile = (endpoint, extra = {}) => ({
  ...decisionDefaults(),
  enabled: true,
  provider: 'custom',
  endpoint,
  model: 'fixture',
  ...extra,
});
const answer = (choice = 'c0', probabilities = { c0: 0.98, c1: 0.01, none: 0.01 }) => ({
  model: 'fixture',
  answers: { target: { type: 'choice', choice, probabilities, confidence: 0.999 } },
});
const criteria = { c0: 'Comments', c1: 'Share', none: 'No match' };
async function service(t, handler) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const call = { headers: req.headers, body: JSON.parse(text), url: req.url };
    calls.push(call);
    const value = await handler(call, res);
    if (value !== undefined && !res.destroyed) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { endpoint: `http://127.0.0.1:${server.address().port}/v1/systemone`, calls };
}
test('default is off and blank; configuration seals keys and binds retained keys to the exact destination', async () => {
  const model = new DecisionModel({ vault });
  assert.deepEqual(publicDecision(), { ...decisionDefaults(), hasKey: false });
  const saved = await model.prepare({
    ...profile('https://example.test/v1/systemone'),
    key: 'fixture-secret',
  });
  assert.equal(await vault.open(saved.encryptedKey), 'fixture-secret');
  assert.ok(!JSON.stringify(publicDecision(saved)).includes('sealed:'));
  assert.ok(!JSON.stringify(publicTask({ model: {}, decisionModel: saved })).includes('decisionModel'));
  const base = { ...publicDecision(saved) };
  delete base.hasKey;
  assert.equal((await model.prepare(base, saved)).encryptedKey, saved.encryptedKey);
  assert.equal(
    (await model.prepare({ ...base, endpoint: 'https://other.test/v1/systemone' }, saved)).encryptedKey,
    undefined,
  );
  assert.equal((await model.prepare({ ...base, clearKey: true }, saved)).encryptedKey, undefined);
  assert.equal((await model.prepare({ ...decisionDefaults(), enabled: false })).enabled, false);
  await assert.rejects(model.prepare({ ...decisionDefaults(), enabled: true }));
  await assert.rejects(model.prepare({ ...base, timeoutMs: 499 }));
  await assert.rejects(model.prepare({ ...base, minProbability: NaN }));
  for (const url of [
    'https://name:secret@example.test/v1/systemone',
    'file:///foo',
    'https://e.test/?key=secret',
    'https://e.test/#secret',
  ])
    assert.throws(() => decisionEndpoint(url));
});
for (const provider of ['ollama', 'typesafe', 'cloudflare', 'custom'])
  test(`${provider} uses typed System One choices, bearer auth and provider-specific response envelope`, async (t) => {
    const fixture = await service(t, () =>
      provider === 'cloudflare' ? { success: true, result: answer() } : answer(),
    );
    const model = new DecisionModel({ vault });
    const config = await model.prepare({ ...profile(fixture.endpoint, { provider }), key: 'fixture-secret' });
    const result = await model.choose(config, { goal: 'Comments' }, criteria);
    assert.equal(result.source, 'decision');
    assert.equal(result.choice, 'c0');
    assert.equal(fixture.calls.length, 1);
    assert.equal(fixture.calls[0].headers.authorization, 'Bearer fixture-secret');
    assert.equal(fixture.calls[0].body.questions.target.type, 'choice');
    assert.equal(fixture.calls[0].body.images, undefined);
  });
for (const [name, value, reason] of [
  ['none', answer('none', { c0: 0.01, c1: 0.01, none: 0.98 }), 'none'],
  [
    'low probability despite high confidence',
    answer('c0', { c0: 0.55, c1: 0.4, none: 0.05 }),
    'low_probability',
  ],
  ['foreign choice', answer('execute_shell'), 'invalid_answer'],
  ['missing probabilities', answer('c0', { c0: 1 }), 'invalid_answer'],
  ['unnormalized probabilities', answer('c0', { c0: 0.8, c1: 0.8, none: 0.1 }), 'invalid_answer'],
  ['non-maximum choice', answer('c0', { c0: 0.01, c1: 0.98, none: 0.01 }), 'invalid_answer'],
])
  test(`falls back for ${name}`, async (t) => {
    const f = await service(t, () => value);
    assert.equal(
      (await new DecisionModel({ vault }).choose(profile(f.endpoint), {}, criteria)).reason,
      reason,
    );
    assert.equal(f.calls.length, 1);
  });
test('disabled mode makes no requests; deadlines and cancellation never retry; server errors cannot echo secrets', async (t) => {
  const f = await service(t, (_, res) => {
    res.writeHead(401);
    res.end('fixture-secret');
  });
  const model = new DecisionModel({ vault });
  assert.equal(
    (await model.choose({ ...profile(f.endpoint), enabled: false }, {}, criteria)).reason,
    'disabled',
  );
  assert.equal(f.calls.length, 0);
  const error = await model.choose(profile(f.endpoint), {}, criteria);
  assert.deepEqual(error, { source: 'main', reason: 'unavailable' });
  assert.equal(f.calls.length, 1);
  const slow = await service(t, () => undefined);
  assert.equal(
    (await model.choose(profile(slow.endpoint, { timeoutMs: 30 }), {}, criteria)).reason,
    'timeout',
  );
  const controller = new AbortController();
  const pending = model.choose(profile(slow.endpoint), {}, criteria, { signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(pending);
  assert.ok(slow.calls.length <= 2);
});
test('functional connection check uses fictional context and does not accept HTTP success alone', async (t) => {
  const f = await service(t, (c) => ({
    answers: {
      target: {
        type: 'choice',
        choice: 'comments',
        probabilities: { comments: 0.99, share: 0.005, none: 0.005 },
      },
    },
  }));
  const model = new DecisionModel({ vault });
  assert.equal((await model.probe(profile(f.endpoint))).ok, true);
  assert.equal(f.calls[0].body.state.goal, 'Open comments');
  const bad = await service(t, () => ({}));
  await assert.rejects(model.probe(profile(bad.endpoint)));
});

const tree = (suffix = '') => ({
  content: [
    {
      type: 'text',
      text: `@e1 Button text="Comments${suffix}" at=0,0 size=20x20 clickable\n@e2 Button text="Share" at=30,0 size=20x20 clickable`,
    },
  ],
});
function hostFixture() {
  const host = new AppHost({ root: '.', dataDir: '.kaka/decision-unit', vault });
  host.state = { settings: { phoneObservationMode: 'accessibility' }, serial: 'A', wechat: {}, tasks: [] };
  const task = {
    id: 't',
    status: 'running',
    serial: 'A',
    devices: { deviceIds: ['A'] },
    steps: [],
    actionCount: 0,
    maxSteps: 5,
    decisionModel: profile('http://fixture.test'),
  };
  host.activeTask = task;
  host.state.tasks.push(task);
  host.taskAbort = new AbortController();
  host.changed = () => {};
  host.persist = async () => {};
  host.log = () => {};
  const calls = [],
    screens = [];
  host.mobile = {
    releaseAutomation: async () => {},
    call: async (name, args) => {
      calls.push({ name, args });
      return name === 'mobile_list_elements_on_screen'
        ? screens.shift() || tree()
        : { content: [{ type: 'text', text: 'clicked' }] };
    },
  };
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  let choices = 0;
  host.decisionModel.choose = async () => {
    choices++;
    return { source: 'decision', choice: 'c0', probability: 0.99 };
  };
  return { host, task, calls, screens, choices: () => choices };
}
const goal = { device: 'A', goal: 'Open comments' };
const tap = (f) => f.host.agentCall('mobile_tap_target', goal);
test('unique exact targets use code; semantic choice hands off the action observation, never delegates arbitrary actions', async () => {
  const f = hostFixture();
  const exact = await f.host.agentCall('mobile_tap_target', { ...goal, target: { text: 'Comments' } });
  assert.equal(exact.structuredContent.decision.source, 'rules');
  assert.equal(f.choices(), 0);
  const result = await tap(f);
  assert.equal(result.structuredContent.decision.acted, true);
  assert.equal(f.choices(), 1);
  assert.match(result.content.at(-1).text, /Comments/);
  assert.equal(f.calls.filter((c) => c.name === 'mobile_click_on_screen_at_coordinates').length, 2);
  assert.equal(f.task.actionCount, 2);
  assert.ok(f.task.performance.stages.decisionModel.count === 1);
  assert.ok(phoneToolDefinitions([]).some((t) => t.name === 'mobile_tap_target'));
});
test('page changes, lock state, unbound devices, stopped tasks cannot dispatch', async () => {
  const f = hostFixture();
  f.screens.push(tree(), tree('changed'));
  assert.equal((await tap(f)).structuredContent.decision.reason, 'page_changed');
  assert.equal(f.task.actionCount, 0);
  f.host.device.sleepDisplay = async () => ({ screenOff: true, locked: true });
  assert.equal((await tap(f)).structuredContent.decision.reason, 'device_unready');
  await assert.rejects(f.host.agentCall('mobile_tap_target', { ...goal, device: 'B' }));
  f.host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  f.host.taskAbort.abort();
  await assert.rejects(tap(f));
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
test('fallback returns a new observation without clicking; task configuration is independent from current settings', async () => {
  const f = hostFixture();
  f.host.state.decisionModel = { ...decisionDefaults(), enabled: false };
  await tap(f);
  assert.equal(f.choices(), 1);
  f.host.decisionModel.choose = async () => ({ source: 'main', reason: 'low_probability' });
  const result = await tap(f);
  assert.equal(result.structuredContent.decision.acted, false);
  assert.match(result.content.at(-1).text, /Comments/);
  f.task.decisionModel.enabled = false;
  const count = f.task.actionCount;
  assert.equal((await tap(f)).structuredContent.decision.reason, 'disabled');
  assert.equal(f.task.actionCount, count);
});
test('password and editable values are omitted from decision context', () => {
  const state = decisionState(
    [
      { password: true, text: 'fixture-password' },
      { editable: true, text: 'fixture-typed-value' },
    ],
    [],
    'Open comments',
  );
  assert.ok(!JSON.stringify(state).includes('fixture-'));
});

test('enqueue freezes the private decision config and runtime exposes policy only', async () => {
  const f = hostFixture();
  Object.assign(f.host.state, {
    sessions: [],
    models: [{ id: 'main', model: 'fixture' }],
    selectedModel: 'main',
    decisionModel: { ...profile('https://private.test'), encryptedKey: 'sealed-private' },
  });
  f.host.skills.bind = () => ({ mode: 'none', catalog: [] });
  f.host.pump = () => {};
  const queued = await f.host.enqueue({ prompt: 'Fixture phone task' });
  const frozen = f.host.state.tasks[0].decisionModel;
  f.host.state.decisionModel.endpoint = 'https://changed.test';
  assert.equal(frozen.endpoint, 'https://private.test');
  assert.ok(!JSON.stringify(queued).includes('sealed-private'));
  assert.ok(!JSON.stringify(queued).includes('private.test'));
  assert.match(decisionRunPrompt(frozen), /已启用/);
  assert.match(decisionRunPrompt(), /未启用/);
  assert.ok(!decisionRunPrompt(frozen).includes('private'));
});
test('decision respects cancellation while inference is pending', async () => {
  const f = hostFixture();
  let release, entered;
  const started = new Promise((r) => (entered = r));
  f.host.decisionModel.choose = async () => {
    entered();
    return new Promise((r) => (release = r));
  };
  const pending = tap(f);
  await started;
  f.host.taskAbort.abort();
  release({ source: 'decision', choice: 'c0', probability: 1 });
  await assert.rejects(pending);
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});

test('takeover during decision requires a new observation before any old tap', async () => {
  const f = hostFixture();
  let release, entered;
  const started = new Promise((r) => (entered = r));
  f.host.decisionModel.choose = async () => {
    entered();
    return new Promise((r) => (release = r));
  };
  const pending = tap(f);
  await started;
  f.host.manual = true;
  release({ source: 'decision', choice: 'c0', probability: 1 });
  for (let n = 0; n < 20 && !f.host.resumeGate; n++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(f.host.resumeGate);
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
  f.host.manual = false;
  f.host.resumeGate.resolve();
  await assert.rejects(pending, /旧操作尚未执行/);
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
test('decision redirects never forward credentials to a second destination', async (t) => {
  const target = await service(t, () => answer());
  const origin = await service(t, (_, res) => {
    res.writeHead(302, { location: target.endpoint });
    res.end();
  });
  const model = new DecisionModel({ vault });
  const config = await model.prepare({ ...profile(origin.endpoint), key: 'fixture-secret' });
  assert.equal((await model.choose(config, {}, criteria)).reason, 'unavailable');
  assert.equal(origin.calls.length, 1);
  assert.equal(target.calls.length, 0);
});
