import test from 'node:test';
import assert from 'node:assert/strict';
import { AppSetup } from '../../packages/host/src/app-setup.mjs';
import { installationSources } from '../../packages/host/src/app-install-sources.mjs';

const serial = 'fixture-phone',
  packageName = 'org.example.test',
  name = 'Test App';
const galaxy = 'com.sec.android.app.samsungapps',
  play = 'com.android.vending',
  fdroid = 'org.fdroid.fdroid';
const screen = (owner, text = 'No results', prefix = '@kab') => ({
  content: [
    {
      type: 'text',
      text:
        'Found these elements on screen: ' +
        JSON.stringify([
          {
            ref: prefix + '_1',
            text,
            package: owner,
            type: 'android.widget.TextView',
            coordinates: { x: 0, y: 0, width: 20, height: 20 },
          },
        ]),
    },
  ],
});
function fixture({ packages = [galaxy, play, fdroid, 'com.android.chrome'], fail = [] } = {}) {
  const task = { prompt: 'Install Test App', id: 'install', source: 'desktop' },
    calls = [],
    lessons = [];
  let owner = galaxy,
    installed = false,
    sequence = 0,
    page;
  const device = {
    shell: async (args) => {
      if (args[1] === 'get-current-user') return '0';
      if (args[1] === 'package') return packages.map((id) => 'package:' + id).join('\n');
      if (args[1] === 'start') {
        owner = args[args.indexOf('-p') + 1];
        calls.push({ open: owner, uri: args[args.indexOf('-d') + 1] });
        if (fail.includes(owner)) throw Error('source unavailable');
        return 'Status: ok';
      }
      throw Error('Unexpected shell call: ' + args.join(' '));
    },
    identity: async () => 'same-hardware',
    getDeviceInfo: async () => ({ manufacturer: 'Samsung' }),
    getAppInfo: async () => ({ installed, packageName, versionCode: '12', versionName: '1.2' }),
  };
  const mobile = {
    call: async (method, args) => {
      calls.push({ method, args });
      if (method === 'mobile_launch_app') {
        owner = args.packageName;
        if (fail.includes(owner)) return { isError: true };
        return { content: [] };
      }
      if (method === 'mobile_list_elements_on_screen')
        return page
          ? page(owner, '@k' + (++sequence).toString(16))
          : screen(owner, 'No results', '@k' + (++sequence).toString(16));
      return { content: [] };
    },
  };
  const setup = new AppSetup({ device, mobile, appInfo: { get: async () => ({ installed: false }) } });
  const context = {
    signal: new AbortController().signal,
    save: async () => {},
    act: async (dispatch) => dispatch(() => context.signal.throwIfAborted()),
    handoff: async () => {},
    remember: async (entry) => lessons.push(entry),
  };
  const start = () =>
    setup.run(task, 'mobile_install_app', { device: serial, appName: name, packageName }, context);
  const action = (args) =>
    setup.run(task, 'mobile_install_source_action', { device: serial, ...args }, context);
  return {
    task,
    setup,
    calls,
    lessons,
    context,
    start,
    action,
    setInstalled: (value) => {
      installed = value;
    },
    setPage: (value) => {
      page = value;
    },
  };
}

test('source order prefers installed manufacturer store, Play, F-Droid clients, then other stores and web', () => {
  const sources = installationSources('Samsung', new Set([galaxy, play, fdroid]));
  assert.deepEqual(
    sources.filter((source) => source.installed && source.kind === 'store').map((source) => source.id),
    ['galaxy', 'play', 'fdroid'],
  );
  assert.deepEqual(
    sources.filter((source) => source.kind === 'web').map((source) => source.id),
    ['official-web', 'publisher-releases', 'apk-archive'],
  );
});

test('missing and failed stores automatically continue and a visible no-result advances to the next source', async () => {
  const f = fixture({ fail: [galaxy] });
  const first = await f.start();
  assert.equal(first.currentSource.id, 'play');
  assert.ok(
    first.attempts.some((attempt) => attempt.source === 'galaxy' && attempt.outcome === 'open_failed'),
  );
  assert.equal(f.lessons[0].source, 'Galaxy Store');
  const second = await f.action({ action: 'next', outcome: 'not_found', evidence: 'No results' });
  assert.equal(second.currentSource.id, 'fdroid');
  assert.equal(second.appName, name);
  assert.equal(second.packageName, packageName);
  assert.equal(f.lessons.at(-1).outcome, 'not_found');
});

test('all store launches can fail without stopping before the Chrome website sources', async () => {
  const f = fixture({ fail: [galaxy, play, fdroid] });
  const result = await f.start();
  assert.equal(result.currentSource.id, 'official-web');
  assert.equal(f.calls.at(-2).open, 'com.android.chrome');
  const next = await f.action({ action: 'next', outcome: 'not_found', evidence: 'No results' });
  assert.equal(next.currentSource.id, 'publisher-releases');
  assert.ok(
    f.calls
      .filter((call) => call.open)
      .every((call) => [galaxy, play, fdroid, 'com.android.chrome'].includes(call.open)),
  );
});

test('install helpers keep independent source state for each selected device', async () => {
  const f = fixture();
  await f.start();
  const first = f.task.appSetup.sources;
  await f.setup.run(
    f.task,
    'mobile_install_app',
    { device: 'second-phone', appName: name, packageName },
    f.context,
  );
  const second = f.task.appSetup.sources;
  assert.notEqual(first, second);
  assert.equal(f.setup.targets.get(f.task).serial, 'second-phone');
  await f.action({ action: 'observe' });
  assert.equal(f.task.appSetup.sources, first);
  assert.equal(f.setup.targets.get(f.task).serial, serial);
});

test('the model may revise the package and explicitly select another source', async () => {
  const f = fixture();
  await f.start();
  assert.equal((await f.action({ action: 'check', packageName: 'another.app' })).packageName, 'another.app');
  f.setInstalled(true);
  const count = f.calls.length;
  const result = await f.action({ action: 'next', outcome: 'not_found', evidence: 'No results' });
  assert.equal(result.currentSource.id, 'play');
  assert.ok(f.calls.length > count);
});

test('an explicit corrected store link replaces the old candidate link without changing an executed package', async () => {
  const f = fixture();
  f.task.prompt = `Install ${name} https://play.google.com/store/apps/details?id=${packageName}`;
  await f.start();
  const corrected = 'org.example.corrected';
  f.setup.recordUserAnswer(
    f.task,
    `The correct app is https://play.google.com/store/apps/details?id=${corrected}`,
  );
  const resumed = await f.setup.run(
    f.task,
    'mobile_install_play_app',
    { device: serial, appName: name },
    f.context,
  );
  assert.equal(resumed.packageName, corrected);
  assert.equal(f.task.appSetup.sources.packageName, corrected);
  assert.equal(f.task.appSetup.sources.pending, false);
  assert.equal(f.task.appSetup.sources.listingBinding, undefined);
});

test('selected controls pass to the phone layer without a second install-specific action policy', async () => {
  const f = fixture();
  let moved = false;
  f.setPage((owner, prefix) => ({
    content: [
      {
        type: 'text',
        text:
          'Found these elements on screen: ' +
          JSON.stringify([
            {
              ref: prefix + '_1',
              text: 'Search',
              type: 'android.widget.Button',
              clickable: true,
              package: owner,
              coordinates: { x: moved ? 40 : 0, y: 0, width: 20, height: 20 },
            },
          ]),
      },
    ],
  }));
  const result = await f.start();
  const ref = JSON.parse(result.screen.content[0].text.split('screen: ')[1])[0].ref;
  moved = true;
  await f.action({ action: 'tap', ref });
  assert.ok(f.calls.some((call) => call.method === 'mobile_click_on_screen_at_coordinates'));
  f.setPage((owner, prefix) => screen(owner, 'Buy', prefix));
  const current = await f.action({ action: 'observe' });
  const buyRef = JSON.parse(current.screen.content[0].text.split('screen: ')[1])[0].ref;
  await f.action({ action: 'tap', ref: buyRef });
});

test('an installation attempt records state and allows the model to choose the next source', async () => {
  const f = fixture();
  const page = (owner, prefix) => ({
    content: [
      {
        type: 'text',
        text:
          'Found these elements on screen: ' +
          JSON.stringify([
            {
              ref: prefix + '_1',
              text: name,
              package: owner,
              type: 'android.widget.TextView',
              coordinates: { x: 0, y: 0, width: 20, height: 20 },
            },
            {
              ref: prefix + '_2',
              text: 'Example Publisher',
              package: owner,
              type: 'android.widget.TextView',
              coordinates: { x: 0, y: 30, width: 20, height: 20 },
            },
            {
              ref: prefix + '_3',
              text: 'Install',
              package: owner,
              clickable: true,
              type: 'android.widget.Button',
              coordinates: { x: 0, y: 60, width: 20, height: 20 },
            },
          ]),
      },
    ],
  });
  f.setPage(page);
  const result = await f.start();
  const ref = JSON.parse(result.screen.content[0].text.split('screen: ')[1])[2].ref;
  const pending = await f.action({ action: 'install', ref, publisher: 'Example Publisher' });
  assert.equal(pending.status, 'installation_unverified');
  const continued = await f.action({ action: 'next', outcome: 'download_failed' });
  assert.equal(continued.currentSource.id, 'play');
  assert.equal(f.calls.filter((c) => c.method === 'mobile_click_on_screen_at_coordinates').length, 1);
});

test('stop and connection changes win over fallback, and an exhausted plan reports all attempts', async () => {
  const f = fixture({ fail: [galaxy, play, fdroid, 'com.android.chrome'] });
  const result = await f.start();
  assert.equal(result.status, 'sources_exhausted');
  assert.equal(result.attempts.filter((attempt) => attempt.outcome === 'open_failed').length, 6);
  const controller = new AbortController();
  controller.abort();
  const stopped = fixture();
  stopped.context.signal = controller.signal;
  await assert.rejects(stopped.start());
  assert.equal(stopped.calls.length, 0);
});

test('source navigation supports model-selected app and price controls', async () => {
  const f = fixture();
  f.task.prompt = 'Install PayPal';
  let title = 'PayPal';
  f.setPage((owner, prefix) => ({
    content: [
      {
        type: 'text',
        text:
          'Found these elements on screen: ' +
          JSON.stringify([
            {
              ref: prefix + '_1',
              text: title,
              package: owner,
              type: 'android.widget.Button',
              clickable: true,
              coordinates: { x: 0, y: 0, width: 20, height: 20 },
            },
          ]),
      },
    ],
  }));
  const first = await f.setup.run(
    f.task,
    'mobile_install_app',
    { device: serial, appName: 'PayPal', packageName },
    f.context,
  );
  const getRef = (result) => JSON.parse(result.screen.content[0].text.split('screen: ')[1])[0].ref;
  await f.action({ action: 'tap', ref: getRef(first) });
  assert.equal(f.calls.filter((call) => call.method === 'mobile_click_on_screen_at_coordinates').length, 1);
  title = '$4.99';
  const priced = await f.action({ action: 'observe' });
  await f.action({ action: 'tap', ref: getRef(priced) });
  assert.equal(f.calls.filter((c) => c.method === 'mobile_click_on_screen_at_coordinates').length, 2);
});

test('host action guards are not mislabeled as store failures and retry resumes the same source', async () => {
  const f = fixture();
  const dispatch = f.context.act;
  f.context.act = async () => {
    throw Error('device temporarily paused');
  };
  await assert.rejects(f.start(), /device temporarily paused/);
  assert.equal(f.lessons.length, 0);
  assert.ok(!f.task.appSetup.sources.attempts.some((attempt) => attempt.outcome === 'open_failed'));
  f.context.act = dispatch;
  const resumed = await f.start();
  assert.equal(resumed.currentSource.id, 'galaxy');
});

test('finding an existing installation after opening a store does not credit that store', async () => {
  const f = fixture();
  await f.start();
  f.setInstalled(true);
  const found = await f.action({ action: 'check' });
  assert.equal(found.status, 'already_installed');
  assert.equal(found.source, 'existing');
});

test('a human handoff never turns an externally installed app into a verified store-source success', async () => {
  const f = fixture();
  await f.start();
  f.context.handoff = async () => f.setInstalled(true);
  await f.action({ action: 'handoff', question: '请完成登录' });
  const found = await f.action({ action: 'check' });
  assert.equal(found.status, 'already_installed');
  assert.equal(found.source, 'existing');
});

test('a source installation is credited only after an issued install and remains attributed on later checks', async () => {
  const f = fixture();
  await f.start();
  await f.action({ action: 'install', x: 10, y: 10 });
  f.setInstalled(true);
  const first = await f.action({ action: 'check' }),
    second = await f.action({ action: 'check' });
  assert.equal(first.status, 'installed');
  assert.equal(first.source, 'galaxy');
  assert.equal(second.source, 'galaxy');
});

test('an unsupported store detail intent falls back to that store search UI', async () => {
  const f = fixture({ fail: [galaxy] }),
    call = f.setup.mobile.call;
  f.setup.mobile.call = async (name, args, ...rest) =>
    name === 'mobile_launch_app' && args.packageName === galaxy ? { content: [] } : call(name, args, ...rest);
  const result = await f.start();
  assert.equal(result.currentSource.id, 'galaxy');
  assert.ok(!result.attempts.some((entry) => entry.source === 'galaxy' && entry.outcome === 'open_failed'));
  assert.equal(f.lessons.length, 0);
});
