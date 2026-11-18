import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
import { parseAppPermissions } from '../../packages/host/src/android-app-permissions.mjs';
import { parseApkBadging } from '../../packages/host/src/apk.mjs';
import { AppSetup, installSkillId, playStoreListing } from '../../packages/host/src/app-setup.mjs';

const serial = 'test-android';
const packageName = 'com.example.kakabaka.fixture';
const camera = 'android.permission.CAMERA';
const notifs = 'android.permission.POST_NOTIFICATIONS';

test('APK selections are scoped to their conversation and can be restored after a failed send', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-apk-selection-'));
  const file = path.join(folder, 'fixture.apk');
  try {
    await fs.writeFile(file, 'picker fixture');
    const setup = new AppSetup({});
    const first = await setup.select(file, 'first');
    const second = await setup.select(file, 'second');
    assert.notEqual(first.id, second.id);
    assert.equal(first.file, undefined);
    const task = {};
    assert.throws(() => setup.claim(task, first.id, 'second'));
    setup.claim(task, first.id, 'first');
    assert.deepEqual(task.apk, first);
    assert.deepEqual(setup.draftSelections(), { second });
    setup.restoreClaim(task, 'first');
    assert.deepEqual(setup.draftSelections(), { first, second });
  } finally {
    await fs.unlink(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await fs.rmdir(folder);
  }
});

test(
  'long Windows profiles use distinct MobileCLI homes within the socket path limit',
  {
    skip: process.platform !== 'win32',
  },
  () => {
    const longRoot = path.join(os.tmpdir(), 'long-profile-'.repeat(10));
    const profile = (suffix) => new MobileClient({ dataDir: longRoot + suffix }).mobilecliHome();
    const first = profile('a');
    assert.equal(first, profile('a'));
    assert.notEqual(first, profile('b'));
    assert.ok(Buffer.byteLength(path.join(first, 'daemon.sock')) <= 107);
  },
);
const apkHeader = "package: name='" + packageName + "' versionCode='19' versionName='1.9'";
const dump = (grant = false, flags = '') =>
  [
    'Packages:',
    '  Package [' + packageName + '] (1):',
    '    requested permissions:',
    '      ' + camera,
    '      ' + notifs,
    '      android.permission.INTERNET',
    '      android.permission.SYSTEM_ALERT_WINDOW',
    '    install permissions:',
    '      android.permission.INTERNET: granted=true',
    '      android.permission.SYSTEM_ALERT_WINDOW: granted=true',
    '    User 0: installed=true hidden=false',
    '      runtime permissions:',
    '        ' + camera + ': granted=' + grant + ', flags=[ ' + flags + ']',
    '        ' + notifs + ': granted=false, flags=[ USER_SET]',
    '    User 10: installed=true hidden=false',
    '      runtime permissions:',
    '        ' + notifs + ': granted=true',
    'Hidden system packages:',
    '  Package [' + packageName + '] (2):',
    '    User 0: installed=true hidden=false',
    '      runtime permissions:',
    '        ' + camera + ': granted=true',
  ].join('\n');

function hostFixture() {
  const host = new AppHost({ root: process.cwd(), dataDir: path.resolve('.kaka/unit'), vault: {} });
  const task = {
    id: 'setup-task',
    source: 'desktop',
    status: 'running',
    prompt: 'Help me configure Camera for the fixture',
    serial,
    availableDevices: [{ id: serial, name: 'Fixture phone' }],
    devices: { deviceIds: [serial] },
    skillsUsed: [{ id: installSkillId }],
    steps: [],
    actionCount: 0,
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.state = { serial, settings: {}, tasks: [task] };
  host.devices = [{ serial, state: 'device' }];
  host.changed = () => {};
  host.persist = async () => {};
  host.media.cancelCaptures = async () => {};
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  host.device.identity = async () => 'fixture-hardware';
  host.device.input.restoreAll = async () => {};
  host.mobile.fastReader = null;
  return { host, task };
}
async function waitForStatus(task, status) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (task.status === status) return;
    await delay(5);
  }
  assert.equal(task.status, status);
}

test('APK inspection understands current build-tools output and refuses a split APK', () => {
  const raw = [
    apkHeader,
    "minSdkVersion:'26'",
    "application: label='Test App' icon=''",
    "uses-permission: name='" + camera + "'",
    "native-code: 'arm64-v8a'",
  ].join('\r\n');
  const result = parseApkBadging(raw);
  assert.equal(result.packageName, packageName);
  assert.equal(result.versionCode, '19');
  assert.equal(result.minSdk, 26);
  assert.equal(result.name, 'Test App');
  assert.deepEqual(result.requestedPermissions, [camera]);
  assert.throws(() => parseApkBadging(raw.replace(apkHeader, apkHeader + " split='config.en'")));
});

test('permission readback uses only the installed main user and represents temporary or unverified access', () => {
  const permissions = parseAppPermissions(dump(true, 'USER_SET|ONE_TIME'), packageName, 0);
  const states = Object.fromEntries(permissions.map(({ name, state }) => [name, state]));
  assert.deepEqual(states, {
    [camera]: 'one_time',
    [notifs]: 'not_granted',
    'android.permission.INTERNET': 'granted',
    'android.permission.SYSTEM_ALERT_WINDOW': 'unknown',
  });
  assert.throws(() => parseAppPermissions(dump(), packageName, 11));
});

test('Play names may be resolved from context and the latest explicit link wins', () => {
  const url = 'https://play.google.com/store/apps/details?id=' + packageName;
  const target = playStoreListing('Install Test App ' + url + '&referrer=test', 'Test App');
  assert.equal(target.url, url);
  assert.equal(target.packageName, packageName);
  assert.equal(playStoreListing('再试试', '携程旅行').appName, '携程旅行');
  assert.throws(() => playStoreListing(url.replace('play.google.com', 'play.google.com.example')));
  assert.equal(playStoreListing(url + ' ' + url.replace(packageName, 'other.app')).packageName, 'other.app');
});

test('installation confirmation only accepts the exact current card once', async () => {
  const { host, task } = hostFixture();
  const pending = host.waitForTaskUser(task, 'waiting_confirmation', 'Confirm the APK?', {
    confirmation: { id: 'install-card' },
  });
  await waitForStatus(task, 'waiting_confirmation');
  await assert.rejects(host.answerTask(task.id, 'yes'));
  await assert.rejects(host.command('task.confirm', { id: task.id, allow: true }));
  await assert.rejects(host.command('task.confirm', { id: task.id, allow: true, confirmationId: 'stale' }));
  await host.command('task.confirm', { id: task.id, allow: false, confirmationId: 'install-card' });
  assert.equal(await pending, false);
  await assert.rejects(
    host.command('task.confirm', { id: task.id, allow: true, confirmationId: 'install-card' }),
  );
  assert.equal(task.appInstallConfirmation, undefined);
});

test('permission review opens settings and leaves ordinary phone controls available', async () => {
  const { host, task } = hostFixture();
  const calls = [];
  host.device.shell = async (args) => {
    calls.push(args);
    if (args[0] === 'dumpsys') return dump(false);
    if (args[1] === 'get-current-user') return '0';
    if (args[1] === 'start') return 'Status: ok';
    throw Error('Unexpected shell');
  };
  const result = JSON.parse(
    (
      await host.agentCall('mobile_review_app_permission', {
        device: serial,
        packageName,
        permission: camera,
      })
    ).content[0].text,
  );
  assert.equal(result.reviewStatus, 'page_opened');
  assert.notEqual(host.manual, true);
  assert.equal(task.status, 'running');
  assert.equal(calls.filter((args) => args[1] === 'start').length, 1);
  assert.equal(
    host.phoneArguments(task, 'mobile_click_on_screen_at_coordinates', { device: serial, x: 1, y: 1 }).device,
    serial,
  );
});
test('a lost installation reply is reconciled from the same device without replaying the install', async () => {
  const { host, task } = hostFixture();
  task.appSetup = { installation: { packageName, status: 'unverified', source: 'apk', versionCode: '19' } };
  host.device.shell = async () => '0';
  let actualVersion = '18';
  host.device.getAppInfo = async () => ({ installed: true, versionCode: actualVersion });
  host.device.adb = async () => assert.fail('must only read the install outcome');
  const check = async () =>
    JSON.parse((await host.agentCall('mobile_install_local_apk', { device: serial })).content[0].text);
  assert.equal((await check()).status, 'unverified');
  actualVersion = '19';
  assert.equal((await check()).status, 'installed');
});
