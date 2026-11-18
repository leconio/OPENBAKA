import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppExperience, appExperienceNext } from '../../packages/host/src/app-experience.mjs';
import { experienceMethods } from '../../packages/host/src/app-host/phone/experience.mjs';
import { phoneObservationForPackage } from '../../packages/host/src/phone-observation.mjs';

const device = 'test-phone';
const pkg = 'example.android';
const revision = 1;
const tap = 'mobile_click_on_screen_at_coordinates';
const back = 'mobile_press_button';
const swipe = 'mobile_swipe_on_screen';
const element = (text, index, extra) => ({
  text,
  identifier: `${pkg}:id/row${index}`,
  type: 'android.widget.TextView',
  package: pkg,
  enabled: true,
  clickable: true,
  rect: { x: 0, y: index * 48, width: 180, height: 48 },
  ...extra,
});
const ready = { kind: 'ready' };
const report = { packageName: pkg, title: 'Find app version', target: { text: 'Version details' } };

async function fixture(t) {
  const root = path.resolve('.kaka/unit-app-experience');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'run-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dir)), root);
    await fs.rm(dir, { recursive: true, force: true });
  });
  let payload;
  const vault = {
    seal: async (value) => {
      payload = value;
      return 'vault-sealed';
    },
    open: async () => payload,
  };
  const routes = new AppExperience(dir, vault);
  await routes.initialize();
  return { routes, dir, vault, payload: () => payload };
}

function start(routes, task = { id: 'source-task', prompt: 'Find the app version' }, hostState = {}) {
  let sequence = 0;
  const binding = () => routes.binding(task, hostState);
  routes.begin(task, revision, binding());
  return {
    task,
    observe(texts, state = ready, scrollable = false, image = false, focus = '1') {
      const prefix = `live${++sequence}`;
      routes.observe(
        task,
        device,
        revision,
        {
          settled: true,
          prefix,
          ...(image && { mode: 'image', focus, packageName: pkg, window: `${pkg}/.Activity` }),
          elements: texts.map((text, index) =>
            element(
              text,
              index,
              image
                ? { identifier: '', type: 'VisualText', clickable: false, confidence: 95 }
                : { scrollable },
            ),
          ),
        },
        state,
        binding(),
      );
      return routes.page(task, device, revision, binding());
    },
    tap(refIndex = 1) {
      routes.action(task, device, revision, tap, { ref: `live${sequence}_${refIndex}` }, true, binding());
    },
    back() {
      routes.action(task, device, revision, back, { button: 'BACK' }, true, binding());
    },
    swipe() {
      routes.action(task, device, revision, swipe, { direction: 'up' }, true, binding());
    },
    report: (values = report) => routes.report(task, device, revision, values, 42, binding()).eligible,
    finish: () => routes.finish(task, binding(), revision, () => {}),
  };
}

test('keeps verified transitions, removes the explored loop, and persists no raw screen labels or refs', async (t) => {
  const { routes, dir, vault, payload } = await fixture(t);
  const run = start(routes);
  run.observe(['More', 'Wrong page']);
  run.tap(2);
  run.observe(['Unrelated page']);
  run.back();
  run.observe(['More', 'Wrong page']);
  run.tap();
  run.observe(['About']);
  run.tap();
  run.observe(['Version details', 'Private account value']);
  assert.equal(run.report({ ...report, target: { text: 'Unobserved' } }), false);
  assert.equal(run.report(), true);
  assert.deepEqual(await routes.list('global'), []);
  const record = await run.finish();
  assert.equal(record.actions, 2);
  assert.equal(record.sourceTaskId, 'source-task');
  assert.equal(record.versionCode, 42);
  const disk = await fs.readFile(path.join(dir, 'app-experience.json'), 'utf8');
  assert.equal(JSON.parse(disk).sealed, 'vault-sealed');
  assert.doesNotMatch(payload(), /Wrong page|Unrelated page|Private account|Version details|live\d/);
  const reopened = new AppExperience(dir, vault);
  assert.deepEqual(await reopened.list('another-account'), []);
  assert.equal((await reopened.list('global', pkg))[0].id, record.id);
  await reopened.manage('global', record.id, 'disable');
  assert.deepEqual(await reopened.list('global', pkg, { enabled: true }), []);
  await reopened.manage('global', record.id, 'enable');
  assert.equal((await reopened.list('global', pkg, { enabled: true }))[0].id, record.id);
  await reopened.manage('global', record.id, 'forget');
  assert.deepEqual(await reopened.list('global'), []);
});

test('can start from an intermediate screen and hands back an unexpected page after a completed action', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  run.observe(['More']);
  run.tap();
  run.observe(['About']);
  run.tap();
  run.observe(['Version details']);
  assert.equal(run.report(), true);
  const { id } = await run.finish();
  const row = routes.find('global', id);
  const replay = start(routes, {});
  const call = (from, next) => {
    const guide = appExperienceNext(row, replay.observe(from));
    assert.equal(guide.status, 'step_ready');
    assert.equal(guide.plan.action.label, from[0]);
    return appExperienceNext(row, replay.observe(next), guide.plan);
  };
  const resumed = call(['About'], ['Version details']);
  assert.equal(resumed.status, 'reached');
  assert.equal(resumed.completed, 1);
  const withUpdatedContent = call(['About'], ['Version details', 'Additional version information']);
  assert.equal(withUpdatedContent.status, 'page_changed');
  assert.equal(withUpdatedContent.completed, 1);
  const changed = call(['More'], ['New page']);
  assert.equal(changed.status, 'page_changed');
  assert.equal(changed.completed, 1);
});

test('stores a verified image path alongside the existing accessibility path for the same goal', async (t) => {
  const { routes, payload, dir, vault } = await fixture(t);
  const original = await learn(routes);
  const run = start(routes);
  const from = run.observe(['About'], ready, false, true);
  assert.equal(appExperienceNext(routes.find('global', original.id), from).status, 'page_changed');
  run.tap();
  const destination = run.observe(['Version details'], ready, false, true);
  assert.equal(run.report(), true);
  const image = await run.finish();
  assert.equal(image.id, original.id);
  assert.doesNotMatch(payload(), /About|Version details|live\d/);

  const reopened = new AppExperience(dir, vault);
  await reopened.initialize();
  const route = reopened.find('global', original.id);
  assert.equal(route.variants.length, 1);
  const guide = appExperienceNext(route, from);
  assert.equal(guide.status, 'step_ready');
  assert.equal(appExperienceNext(route, destination, guide.plan).status, 'reached');
  const native = start(reopened).observe(['About']);
  assert.equal(appExperienceNext(route, native).status, 'step_ready');
});

test('does not treat an in-place change near the same visual label as verified navigation', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  run.observe(['About'], ready, false, true);
  run.tap();
  run.observe(['About', 'Version details'], ready, false, true);
  assert.equal(run.report(), false);
  const navigated = start(routes);
  navigated.observe(['About'], ready, false, true);
  navigated.tap();
  navigated.observe(['Version details', 'About'], ready, false, true);
  assert.equal(navigated.report(), true);
});

test('retains a verified image transition when the destination OCR settles in the same window', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  run.observe(['About'], ready, false, true);
  run.tap();
  run.observe(['< App details', 'Version details', 'Build label'], ready, false, true);
  const final = run.observe(['App details', 'Version details', 'Build label'], ready, false, true);
  assert.equal(run.report(), true);
  const { id } = await run.finish();
  assert.equal(appExperienceNext(routes.find('global', id), final).status, 'reached');
});

test('waits for image content after the foreground window already changed', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  const source = ['About', 'App information', 'Build label'];
  run.observe(source, ready, false, true);
  run.tap();
  run.observe(source, ready, false, true, '2');
  assert.equal(run.report(), false);
  run.observe(['Version details', 'Release information', 'Build label'], ready, false, true, '2');
  const destination = run.observe(['App details', 'Version details', 'Footer'], ready, false, true, '2');
  assert.equal(run.report(), true);
  const { id } = await run.finish();
  assert.equal(appExperienceNext(routes.find('global', id), destination).status, 'reached');
});

test('reuses an image step after a minor OCR difference if its target is still unique', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  run.observe(['About', 'Network', 'Version', 'Device details', '1 hour'], ready, false, true);
  run.tap();
  run.observe(['Version details'], ready, false, true, '2');
  assert.equal(run.report(), true);
  const { id } = await run.finish();
  const route = routes.find('global', id);
  const current = run.observe(
    ['About', 'Network', 'Version', 'Device details', '1 Hour'],
    ready,
    false,
    true,
  );
  const step = appExperienceNext(route, current);
  assert.equal(step.status, 'step_ready');
  assert.equal(step.plan.action.args.ref, current.elements[0].ref);
  const ambiguous = run.observe(
    ['About', 'About', 'Network', 'Version', 'Device details', '1 Hour'],
    ready,
    false,
    true,
  );
  assert.equal(appExperienceNext(route, ambiguous).status, 'page_changed');
});

test('opt-out, unverified destinations and non-navigation actions cannot create experiences', async (t) => {
  const { routes } = await fixture(t);
  for (const [prompt, unsafe] of [
    ['这次别记', false],
    ['Read the version', true],
  ]) {
    const run = start(routes, { id: prompt, prompt });
    run.observe([unsafe ? 'Delete' : 'About']);
    run.tap();
    run.observe(['Version details']);
    assert.equal(run.report(), false);
    assert.equal(await run.finish(), null);
  }
  const run = start(routes);
  run.observe(['About']);
  run.tap();
  run.observe(['Version details'], { kind: 'blocked' });
  assert.equal(run.report(), false);
  assert.equal(await run.finish(), null);
});

async function learn(routes, run = start(routes), destination = report.target.text, values = report) {
  run.observe(['About']);
  run.tap();
  run.observe([destination]);
  assert.equal(run.report(values), true);
  return run.finish();
}

test('distinct destinations remain separate and a correction cannot attach the old destination as a variant', async (t) => {
  const { routes } = await fixture(t);
  const original = await learn(routes);
  const another = start(routes, { id: 'another', prompt: 'Show preferences' });
  const distinct = await learn(routes, another, 'Preferences', {
    ...report,
    target: { text: 'Preferences' },
  });
  assert.notEqual(distinct.id, original.id);
  const correction = start(routes, { id: 'correct', prompt: 'Correct route ' + original.id });
  correction.observe(['New menu']);
  correction.tap();
  correction.observe(['Package details']);
  assert.equal(
    correction.report({ ...report, replaceId: original.id, target: { text: 'Package details' } }),
    true,
  );
  assert.equal((await correction.finish()).id, original.id);
  assert.equal(routes.find('global', original.id).variants.length, 0);
});

test('deleting or changing an inspected route during learning cannot revive it', async (t) => {
  const { routes } = await fixture(t);
  const original = await learn(routes);
  const candidate = start(routes, { id: 'late', prompt: 'Open the app version again' });
  candidate.observe(['New menu']);
  candidate.tap();
  candidate.observe(['Version details']);
  await routes.manage('global', original.id, 'forget');
  assert.equal(candidate.report({ ...report, title: 'Open version info' }), true);
  assert.equal(await candidate.finish(), null);
  assert.deepEqual(await routes.desktopList(), []);

  const saved = await learn(routes);
  const revised = start(routes, { id: 'late-correction', prompt: 'Correct route ' + saved.id });
  revised.observe(['Another menu']);
  revised.tap();
  revised.observe(['Version details']);
  assert.equal(revised.report({ ...report, replaceId: saved.id }), true);
  await routes.manage('global', saved.id, 'disable');
  assert.equal(await revised.finish(), null);
  assert.equal(routes.summary(saved.id).enabled, false);
});

test('forget applies before the first observation, and a disabled route cannot return under a new title', async (t) => {
  const { routes } = await fixture(t);
  const original = await learn(routes);
  const alreadyRunning = start(routes, { id: 'running', prompt: 'Show app version information' });
  await routes.manage('global', original.id, 'forget');
  const alias = { ...report, title: 'Show version screen' };
  assert.equal(await learn(routes, alreadyRunning, report.target.text, alias), null);
  assert.deepEqual(await routes.desktopList(), []);

  const saved = await learn(routes);
  await routes.manage('global', saved.id, 'disable');
  assert.equal(await learn(routes, start(routes), report.target.text, alias), null);
  assert.deepEqual(
    (await routes.desktopList()).map(({ id, enabled }) => ({ id, enabled })),
    [{ id: saved.id, enabled: false }],
  );
});

test('a deletion request or cleared trace arriving during a save stops the pending commit', async (t) => {
  const { routes } = await fixture(t);
  const original = await learn(routes);
  const save = routes.store.save.bind(routes.store);
  for (const interrupt of ['clear', 'forget']) {
    const run = start(routes, { id: interrupt, prompt: 'Show version information' });
    run.observe(['New menu']);
    run.tap();
    run.observe(['Version details']);
    assert.equal(run.report({ ...report, title: 'Show version screen' }), true);

    const entered = Promise.withResolvers();
    const proceed = Promise.withResolvers();
    routes.store.save = async (value, options) => {
      entered.resolve();
      await proceed.promise;
      return save(value, options);
    };
    const finishing = run.finish();
    await entered.promise;
    let deleting;
    try {
      if (interrupt === 'clear') routes.clear(run.task);
      else {
        deleting = routes.manage('global', original.id, 'forget');
        await Promise.resolve();
        assert.equal(
          routes.isCurrent('global', original.id, routes.find('global', original.id).revision),
          false,
        );
      }
    } finally {
      proceed.resolve();
    }
    assert.equal(await finishing, null);
    await deleting;
    assert.deepEqual(
      (await routes.desktopList()).map(({ id }) => id),
      interrupt === 'clear' ? [original.id] : [],
    );
  }
});

test('a channel sharing change invalidates evidence even when it is switched back', async (t) => {
  const { routes } = await fixture(t);
  const task = {
    id: 'wechat-task',
    prompt: 'Find the app version',
    source: 'wechat',
    origin: { conversationId: 'peer' },
  };
  const state = { wechat: { accountId: 'account', localFiles: false } };
  const run = start(routes, task, state);
  run.observe(['About']);
  run.tap();
  run.observe(['Version details']);
  assert.equal(run.report(), true);
  state.wechat.localFiles = true;
  routes.invalidateChannel('wechat-clawbot');
  assert.equal(await run.finish(), null);
  state.wechat.localFiles = false;
  routes.invalidateChannel('wechat-clawbot');
  assert.equal(await run.finish(), null);
  assert.deepEqual(await routes.desktopList(), []);
  const record = await learn(routes, start(routes, { ...task, id: 'new' }, state));
  state.wechat.localFiles = true;
  assert.deepEqual(await routes.list('global'), []);
  assert.equal(routes.summary(record.id).scope, 'channel');
  assert.equal((await routes.desktopList())[0].id, record.id);
});

test('only relevant experience summaries are included in ordinary task context', async (t) => {
  const { routes } = await fixture(t);
  const route = await learn(routes);
  assert.deepEqual(await routes.candidates('global', 'Hello!'), []);
  assert.deepEqual(await routes.candidates('global', 'Check settings page'), []);
  assert.equal((await routes.candidates('global', 'Read example.android build info'))[0].id, route.id);
  await learn(routes, start(routes), 'Preferences', {
    ...report,
    title: 'View app preferences',
    target: { text: 'Preferences' },
  });
  assert.equal((await routes.candidates('global', 'Read example.android app version'))[0].id, route.id);
  await routes.manage('global', route.id, 'disable');
  assert.ok(
    !(await routes.candidates('global', 'Read example.android build info')).some(
      (row) => row.id === route.id,
    ),
  );
});

function guidedHost(routes, row, startPage, goalPage, name = tap, receipt = 'confirmed') {
  const task = {
    id: 'guided',
    source: 'desktop',
    status: 'running',
    prompt: 'Check the app version',
    updates: [],
  };
  const signal = new AbortController();
  let page = startPage;
  let app = pkg;
  let focusVersion = 1;
  let gestures = 0;
  let observations = 0;
  let duringPreflight;
  const host = {
    activeTask: task,
    runtime: { activeRuns: new Map([[task.id, { open: true }]]) },
    appExperience: routes,
    state: { settings: { phoneObservationMode: 'accessibility' } },
    taskAbort: signal,
    changed() {},
    phoneArguments: (_, __, args) => args,
    device: { adb: async () => `mCurrentFocus=Window{${focusVersion} u0 ${app}/.Activity}` },
    mobile: {
      fastReader: {
        enabled: () => true,
        observedSnapshot: () => page,
        preflight: async () => {
          duringPreflight?.();
          return { digest: page.fingerprint, health: 'ready' };
        },
      },
    },
    imageReader: {
      observedSnapshot: () => (page.mode === 'image' ? page : null),
      frame: async () => {
        duringPreflight?.();
        return page;
      },
      samePage: (source, current) => source.fingerprint === current.fingerprint,
      validateTarget: async () => {
        throw Object.assign(Error('The target changed'), { code: 'PHONE_PAGE_CHANGED' });
      },
    },
    async phoneCall(_, tool, args, options) {
      if (tool === 'mobile_list_elements_on_screen') {
        observations++;
        const route = { mode: phoneObservationForPackage(host.state.settings, app) };
        await options.verifyObservation(null, route);
        return options.verifyObservation(
          {
            content: [{ type: 'text', text: 'unverified raw text' }],
            structuredContent: {
              uiSnapshot: {
                backend: route.mode === 'image' ? 'image' : 'android-rpc',
                prefix: page.prefix,
                payload: 'foreign screen metadata',
              },
              pageState: ready,
              rawEvidence: 'foreign screen metadata',
            },
          },
          route,
        );
      }
      assert.equal(tool, name);
      await options.beforeDispatch();
      gestures++;
      page = goalPage;
      return { content: [], ...(receipt && { structuredContent: { action: { outcome: receipt } } }) };
    },
  };
  return {
    host,
    task,
    call: (step) =>
      experienceMethods.appExperienceCall.call(
        host,
        task,
        'mobile_reuse_app_experience',
        { device, id: row.id, ...(step === undefined ? {} : { step }) },
        0,
      ),
    setApp: (next) => {
      app = next;
    },
    changeWindow: () => {
      focusVersion++;
    },
    changePage: (next) => {
      page = next;
    },
    onPreflight: (callback) => {
      duringPreflight = callback;
    },
    gestures: () => gestures,
    observations: () => observations,
  };
}

const livePage = (text, fingerprint, extra = []) => ({
  prefix: '@kabc1',
  settled: true,
  fingerprint,
  elements: [element(text, 0), ...extra],
});

test('route inspection is passive and only returns target-app controls', async (t) => {
  const { routes } = await fixture(t);
  const route = await learn(routes);
  const mock = guidedHost(
    routes,
    route,
    livePage('About', 'one', [
      element('Unrelated notification', 1, { package: 'com.android.systemui' }),
      element('Unowned text', 2, { package: '' }),
    ]),
    livePage('Version details', 'two'),
  );
  // Unrelated elements are allowed in the native tree, but not in the reply.
  const reply = await mock.call();
  assert.doesNotMatch(
    JSON.stringify(reply),
    /Unrelated notification|Unowned text|unverified raw text|foreign screen metadata/,
  );
  assert.equal(mock.gestures(), 0);
  mock.setApp('com.example.chat');
  const n = mock.observations();
  assert.equal((await mock.call()).structuredContent.appExperience.status, 'different_app');
  assert.equal(mock.observations(), n);
  mock.setApp(pkg);
  mock.host.state.settings.phoneObservationMode = 'image';
  assert.equal((await mock.call()).structuredContent.appExperience.status, 'observation_unavailable');
  assert.equal(mock.gestures(), 0);
});

test('image and per-app modes verify fresh pixels and allow only the selected one-time action', async (t) => {
  const { routes } = await fixture(t);
  const run = start(routes);
  run.observe(['About'], ready, false, true);
  run.tap();
  run.observe(['Version details'], ready, false, true);
  assert.equal(run.report(), true);
  const row = await run.finish();
  const visual = (label, fingerprint) => ({
    ...livePage(label, fingerprint),
    mode: 'image',
    backend: 'adb',
    focus: `1:0:${pkg}/.Activity:${pkg}`,
    window: `${pkg}/.Activity`,
    packageName: pkg,
    prefix: '@vabc1',
    elements: [element(label, 0, { identifier: '', type: 'VisualText', clickable: false, confidence: 95 })],
  });
  for (const mode of ['image', 'manual']) {
    const a = visual('About', 'one');
    const b = visual('Version details', 'two');
    const mock = guidedHost(routes, row, a, b);
    mock.host.state.settings = { phoneObservationMode: mode, phoneAppModes: { [pkg]: 'image' } };
    const inspection = (await mock.call()).structuredContent.appExperience;
    assert.equal(inspection.status, 'step_ready');
    assert.equal(inspection.next.ref, '@vabc1_1');
    assert.equal(mock.gestures(), 0);
    mock.changePage({ ...a, fingerprint: 'changed' });
    assert.equal((await mock.call(inspection.next.step)).structuredContent.appExperience.outcome, 'not_sent');
    assert.equal(mock.gestures(), 0);
    mock.changePage(a);
    const { next } = (await mock.call()).structuredContent.appExperience;
    assert.equal((await mock.call(next.step)).structuredContent.appExperience.status, 'reached');
    assert.equal((await mock.call(next.step)).structuredContent.appExperience.status, 'step_expired');
    assert.equal(mock.gestures(), 1);
  }
});

test('an explicit step is single-use and rechecks current user requirements and page before a gesture', async (t) => {
  const { routes } = await fixture(t);
  const route = await learn(routes);
  const a = livePage('About', 'one');
  const b = livePage('Version details', 'two');
  for (const change of ['request', 'page', 'window', 'closed']) {
    const mock = guidedHost(routes, route, a, b);
    const offered = (await mock.call()).structuredContent.appExperience;
    assert.equal(offered.status, 'step_ready');
    assert.equal(mock.gestures(), 0);
    if (change === 'request') mock.task.updates.push({ status: 'queued', text: 'Stay on this page' });
    if (change === 'page') mock.changePage(livePage('About', 'changed'));
    if (change === 'window') mock.changeWindow();
    if (change === 'closed') mock.host.runtime.activeRuns.get(mock.task.id).open = false;
    assert.equal((await mock.call(offered.next.step)).structuredContent.appExperience.outcome, 'not_sent');
    assert.equal((await mock.call(offered.next.step)).structuredContent.appExperience.status, 'step_expired');
    assert.equal(mock.gestures(), 0);
  }
  const mock = guidedHost(routes, route, a, b);
  const { next } = (await mock.call()).structuredContent.appExperience;
  const reached = (await mock.call(next.step)).structuredContent.appExperience;
  assert.equal(reached.status, 'reached');
  assert.equal(reached.completed, 1);
  assert.equal((await mock.call(next.step)).structuredContent.appExperience.status, 'step_expired');
  assert.equal(mock.gestures(), 1);
});

test('BACK and swipe recheck the active worker and new user input during native preflight', async (t) => {
  const { routes } = await fixture(t);
  for (const [method, tool] of [
    ['back', back],
    ['swipe', swipe],
  ]) {
    const run = start(routes);
    const from = run.observe(['About'], ready, true);
    run[method]();
    run.observe(['Version details']);
    assert.equal(run.report({ ...report, title: `Navigate using ${method}` }), true);
    const record = await run.finish();
    const row = routes.find('global', record.id);
    const mock = guidedHost(
      routes,
      row,
      { ...livePage('About', 'one'), elements: from.elements },
      livePage('Version details', 'two'),
      tool,
    );
    const { next } = (await mock.call()).structuredContent.appExperience;
    assert.equal(next.action, tool);
    mock.onPreflight(() => {
      if (method === 'back') mock.host.runtime.activeRuns.get(mock.task.id).open = false;
      else mock.task.updates.push({ status: 'queued', text: 'Stay on this page' });
    });
    const response = (await mock.call(next.step)).structuredContent.appExperience;
    assert.equal(response.status, 'task_changed');
    assert.equal(response.outcome, 'not_sent');
    assert.equal(mock.gestures(), 0);
  }
});

test('an action without a native receipt can return the live page but cannot advance the route', async (t) => {
  const { routes } = await fixture(t);
  const row = await learn(routes);
  const mock = guidedHost(
    routes,
    row,
    livePage('About', 'one'),
    livePage('Version details', 'two'),
    tap,
    null,
  );
  const { next } = (await mock.call()).structuredContent.appExperience;
  const reply = await mock.call(next.step);
  assert.deepEqual(reply.structuredContent.appExperience, {
    status: 'action_unverified',
    completed: 0,
    outcome: 'unknown',
  });
  assert.match(reply.content[1].text, /Version details/);
  assert.equal(mock.gestures(), 1);
});
