import test from 'node:test';
import assert from 'node:assert/strict';
import { AppSetup } from '../../packages/host/src/app-setup.mjs';

const serial = 'qa-android',
  packageName = 'org.example.qa',
  appName = 'QA App';
const play = 'com.android.vending',
  browser = 'com.android.chrome';
function fixture({
  packages = [play, browser],
  title = appName,
  publisher = 'QA Publisher',
  listingPackage = packageName,
} = {}) {
  let user = '0',
    identity = 'same-phone',
    installed = false,
    readError = false,
    count = 0,
    owner = play,
    duplicates = false;
  const calls = [],
    controller = new AbortController();
  const task = { id: 'qa-task', prompt: 'Install QA App', source: 'desktop' };
  const screen = () => ({
    content: [
      {
        type: 'text',
        text:
          'Found these elements on screen: ' +
          JSON.stringify(
            [
              { text: title, type: 'android.widget.TextView' },
              { text: publisher, type: 'android.widget.TextView' },
              { text: 'Install', type: 'android.widget.Button', clickable: true },
              ...(duplicates ? [{ text: 'Install', type: 'android.widget.Button', clickable: true }] : []),
              ...(listingPackage
                ? [{ text: 'Package: ' + listingPackage, type: 'android.widget.TextView' }]
                : []),
            ].map((e, i) => ({
              ...e,
              ref: '@k' + (++count).toString(16) + '_' + i,
              enabled: true,
              package: owner,
              coordinates: { x: 0, y: i * 40, width: 200, height: 30 },
            })),
          ),
      },
    ],
  });
  const device = {
    identity: async () => identity,
    shell: async (args) => {
      if (args[0] === 'am' && args[1] === 'get-current-user') return user;
      if (args[0] === 'cmd') return packages.map((p) => 'package:' + p).join('\n');
      if (args[1] === 'start') {
        owner = args[args.indexOf('-p') + 1];
        calls.push({ open: owner });
        return 'Status: ok';
      }
      throw Error('Unexpected shell command');
    },
    getDeviceInfo: async () => ({ manufacturer: 'Generic' }),
    getAppInfo: async () => {
      if (readError) throw Error('device offline');
      return { installed, packageName, versionCode: '1', versionName: '1.0' };
    },
  };
  const mobile = {
    call: async (name, args) => {
      if (name === 'mobile_list_elements_on_screen') return screen();
      calls.push({ name, args });
      return { content: [] };
    },
  };
  const setup = new AppSetup({ device, mobile, appInfo: { get: device.getAppInfo } });
  const context = {
    signal: controller.signal,
    save: async () => {},
    act: async (dispatch) => dispatch(() => controller.signal.throwIfAborted()),
    handoff: async () => {},
  };
  const start = () =>
    setup.run(task, 'mobile_install_app', { device: serial, appName, packageName }, context);
  const action = (args) =>
    setup.run(task, 'mobile_install_source_action', { device: serial, ...args }, context);
  const ref = (result) => JSON.parse(result.screen.content[0].text.split('screen: ')[1])[2].ref;
  return {
    task,
    setup,
    device,
    calls,
    controller,
    context,
    start,
    action,
    ref,
    setUser: (v) => (user = v),
    setIdentity: (v) => (identity = v),
    setInstalled: (v) => (installed = v),
    setReadError: (v) => (readError = v),
    setDuplicates: (v) => (duplicates = v),
  };
}

test('malformed installed-store inventory returns a recoverable transport error', async () => {
  const f = fixture(),
    shell = f.device.shell;
  f.device.shell = async (args) =>
    args[0] === 'cmd' ? 'package:com.android.vending\nerror: transport lost' : shell(args);
  await assert.rejects(f.start(), /读取已安装的商店/);
  assert.equal(f.calls.length, 0);
});
test('the Android framework package is accepted in current inventory', async () => {
  const f = fixture({ packages: ['android', play] });
  assert.equal((await f.start()).currentSource.id, 'play');
});
test('missing stores and a missing phone browser fall through to host web sources', async () => {
  const f = fixture({ packages: ['org.example.unrelated'] });
  const result = await f.start();
  assert.equal(result.currentSource.id, 'official-web');
  assert.equal(result.currentSource.transport, 'host');
  assert.equal(f.task.appSetup.installation, undefined);
});
test('the model can select an install ref without publisher or identity attestation fields', async () => {
  const f = fixture();
  const first = await f.start();
  await f.action({ action: 'install', ref: f.ref(first) });
  assert.equal(f.calls.filter((c) => c.name === 'mobile_click_on_screen_at_coordinates').length, 1);
  assert.equal(f.task.appSetup.sources.pending, true);
});
test('a title difference does not require user knowledge of the full app name', async () => {
  const f = fixture({ appName: 'Example', title: 'Example Travel Official' });
  const first = await f.start();
  await f.action({ action: 'install', ref: f.ref(first) });
  assert.ok(f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
test('the model may resolve a package correction without an extra user package-name answer', async () => {
  const f = fixture();
  await f.start();
  const result = await f.action({ action: 'observe', packageName: 'org.example.corrected' });
  assert.equal(result.packageName, 'org.example.corrected');
  assert.equal(f.task.appSetup.sources.packageName, 'org.example.corrected');
});
test('the helper permits a source change without an exact copied failure quote', async () => {
  const f = fixture();
  await f.start();
  const next = await f.action({ action: 'next' });
  assert.equal(next.currentSource.id, 'official-web');
  assert.ok(next.attempts.some((attempt) => attempt.outcome === 'model_selected_next_source'));
});
test('the short retry message resumes the original app context even when source action is called first', async () => {
  const f = fixture();
  f.task.prompt = '再试试';
  f.task.conversationHandoff = {
    work: [{ request: '帮我安装目标应用', appName, packageName, status: 'failed' }],
  };
  const result = await f.action({ action: 'observe' });
  assert.equal(result.appName, appName);
  assert.equal(result.currentSource.id, 'play');
});
test('current Android user and transport observations do not impose an extra installation policy', async () => {
  const f = fixture();
  const first = await f.start();
  f.setUser('10');
  f.setIdentity('replacement');
  await f.action({ action: 'install', ref: f.ref(first) });
  assert.equal(f.setup.targets.get(f.task).userId, 10);
  assert.ok(f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
test('an explicit model-selected ref works even when more than one install control is visible', async () => {
  const f = fixture();
  f.setDuplicates(true);
  const first = await f.start();
  await f.action({ action: 'install', ref: f.ref(first) });
  assert.equal(f.calls.filter((c) => c.name === 'mobile_click_on_screen_at_coordinates').length, 1);
});
test('an actual native read failure cannot be mistaken for installation success', async () => {
  const f = fixture();
  const first = await f.start();
  f.setReadError(true);
  await assert.rejects(f.action({ action: 'install', ref: f.ref(first) }), /device offline/);
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
test('cancellation before dispatch prevents a click', async () => {
  const f = fixture();
  const first = await f.start();
  f.controller.abort();
  await assert.rejects(f.action({ action: 'install', ref: f.ref(first) }));
  assert.ok(!f.calls.some((c) => c.name === 'mobile_click_on_screen_at_coordinates'));
});
