import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { DeviceManager } from '../../../packages/host/src/device.mjs';
import { defaultPhoneNetwork } from '../../../packages/host/src/phone-network-detection.mjs';
import { phoneNetworkFixture } from '../../support/phone-network-fixture.mjs';
import { readBuildManifest, hash } from '../../../scripts/lib/layout.mjs';

const serial = 'SERIAL',
  out = path.resolve('artifacts/qa/phone-network-desktop-live');
await fs.mkdir(out, { recursive: true });
await fs.mkdir('.kaka', { recursive: true });
let dataDir;
if (process.env.KAKA_NETWORK_ACCEPTANCE_PROFILE) {
  dataDir = await fs.realpath(process.env.KAKA_NETWORK_ACCEPTANCE_PROFILE);
  assert.equal(path.dirname(dataDir), await fs.realpath('.kaka'));
  assert.match(path.basename(dataDir), /^network-desktop-live-[A-Za-z0-9]+$/);
} else dataDir = await fs.mkdtemp(path.resolve('.kaka/network-desktop-live-'));
const settings = {
  language: 'zh-CN',
  theme: 'light',
  autoStart: false,
  phoneObservationMode: 'accessibility',
  closeBehavior: 'quit',
  closeChosen: true,
  adbPath: process.env.KAKA_ADB_PATH,
  scrcpyPath: process.env.KAKA_SCRCPY_PATH,
  aliases: { [serial]: 'Galaxy S25' },
};
assert.ok(
  settings.adbPath && path.isAbsolute(settings.adbPath),
  'Set KAKA_ADB_PATH to the existing authorized ADB executable',
);
assert.ok(
  settings.scrcpyPath && path.isAbsolute(settings.scrcpyPath),
  'Set KAKA_SCRCPY_PATH to the existing scrcpy executable',
);
const device = new DeviceManager({ root: process.cwd(), dataDir, config: () => settings, log() {} });
const shell = (args) => device.shell(args, { serial, timeout: 15000 });
const baseline = {
  wifi: (await shell(['settings', 'get', 'global', 'wifi_on'])).trim(),
  airplane: (await shell(['settings', 'get', 'global', 'airplane_mode_on'])).trim(),
  data: (await shell(['settings', 'get', 'global', 'mobile_data'])).trim(),
};
const identity = await device.identity(serial);
// Reuse only this phone's authorized, encrypted unlock entry. Never print or
// persist a plaintext credential, and never write the owner's profile.
const owner = path.join(os.homedir(), 'AppData/Roaming/kakabaka');
const ownerState = JSON.parse(await fs.readFile(path.join(owner, 'host/state.json'), 'utf8'));
const unlock = ownerState.deviceUnlocks?.[identity];
if (unlock?.encryptedPassword) {
  const local = JSON.parse(await fs.readFile(path.join(owner, 'Local State'), 'utf8'));
  await fs.mkdir(path.join(dataDir, 'electron'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'electron/Local State'),
    JSON.stringify({ os_crypt: local.os_crypt }),
  );
}
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    onboardingDone: true,
    settings,
    models: [],
    selectedModel: null,
    deviceUnlocks: unlock ? { [identity]: unlock } : {},
    channelAccounts: {},
    wechat: { enabled: false },
  }),
);
const fixture = await phoneNetworkFixture(),
  checks = [],
  captures = [];
const check = (name, condition) => {
  assert.ok(condition, name);
  checks.push(name);
  console.log(name);
};
let app,
  passed = false;
try {
  await device.adb(
    ['install', '-r', path.resolve('.cache/runtime/win32-x64/network/openbaka-network-probe.apk')],
    { serial, timeout: 60000 },
  );
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, KAKA_DATA_DIR: dataDir, KAKA_NODE: process.execPath },
    timeout: 30000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.shell');
  const waitNetwork = async (predicate, timeout = 90000) => {
    const deadline = Date.now() + timeout;
    do {
      const current = (await page.evaluate(() => window.kaka.invoke('state'))).phoneNetwork;
      if (predicate(current)) return current;
      const failed = current.sessions.find((session) => session.phase === 'error');
      if (failed) throw Error(failed.error);
      await delay(250);
    } while (Date.now() < deadline);
    throw Error('Timed out waiting for the actual desktop network state');
  };
  const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
  await click('nav:devices');
  await page.locator('.phone-card[data-serial="SERIAL"]').click();
  await click('takeover');
  const unlockUntil = Date.now() + 60000;
  while ((await device.status(serial)).locked && Date.now() < unlockUntil) await delay(250);
  check(
    'the desktop unlocks the S25 through its saved authorized credential with the physical display off',
    (await device.status(serial)).locked === false && (await device.status(serial)).screenOff === true,
  );
  await page.locator('.phone-header-actions > [data-testid="phone-network:open"]').click();
  await shell(['svc', 'wifi', 'disable']);
  await shell(['svc', 'data', 'disable']);
  await shell(['cmd', 'connectivity', 'airplane-mode', 'enable']);
  await delay(1500);
  check(
    'the actual phone has no default network before starting',
    defaultPhoneNetwork(await shell(['dumpsys', 'connectivity'])) === 'offline',
  );
  await click('phone-network:start');
  await waitNetwork((network) => network.sessions.some((entry) => entry.phase === 'connected'));
  check('the actual desktop mirror button enables the bundled Android app and relay', true);
  const state = await page.evaluate(() => window.kaka.invoke('state'));
  check('the actual desktop starts on the computer network', state.settings.phoneNetworkRoute === 'direct');
  // Android publishes the default network after VpnService.establish returns.
  const readyUntil = Date.now() + 10000;
  while (
    defaultPhoneNetwork(await shell(['dumpsys', 'connectivity'])) !== 'present' &&
    Date.now() < readyUntil
  )
    await delay(250);
  await delay(1000);
  const nonce = randomUUID();
  const output = await device.shell(
    [
      'am',
      'instrument',
      '-w',
      '-e',
      'host',
      fixture.host,
      '-e',
      'tcpPort',
      String(fixture.tcpPort),
      '-e',
      'udpPort',
      String(fixture.udpPort),
      '-e',
      'nonce',
      nonce,
      '-e',
      'expectUDP',
      'true',
      '-e',
      'internet',
      'true',
      'io.github.leconio.openbaka.android.networkprobe/com.kakabaka.android.NetworkAcceptance',
    ],
    { serial, timeout: 70000 },
  );
  const probe = JSON.parse(output.match(/INSTRUMENTATION_RESULT: network=(.*)/)[1]);
  if (!probe.passed) {
    probe.deviceStatus = await device.status(serial);
    const failedState = await page.evaluate(() => window.kaka.invoke('state'));
    probe.desktopNetwork = failedState.phoneNetwork;
    await fs.writeFile(path.join(out, 'failed-connectivity.txt'), await shell(['dumpsys', 'connectivity']));
    await fs.writeFile(
      path.join(out, 'failed-service.txt'),
      await shell(['dumpsys', 'activity', 'services', 'io.github.leconio.openbaka.android']),
    );
  }
  await fs.writeFile(path.join(out, 'native-probe.json'), JSON.stringify(probe, null, 2));
  check(
    'the desktop-started connection carries native TCP, UDP, DNS and HTTPS with phone radios off',
    probe.passed || (console.log(probe), false),
  );
  await click('closeModal');
  await shell([
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    'https://example.com/?kakabaka_network_acceptance=' + nonce,
    '-p',
    'com.android.chrome',
  ]);
  let browser = '';
  const browserLoaded = () =>
    /Example Domain|This domain is for use in documentation examples/i.test(browser);
  const browserUntil = Date.now() + 30000;
  do {
    await delay(1000);
    await shell(['uiautomator', 'dump', '/sdcard/kaka-network-browser.xml']);
    browser = await shell(['cat', '/sdcard/kaka-network-browser.xml']);
  } while (!browserLoaded() && Date.now() < browserUntil);
  const phone = await device.screenshot(serial);
  const phonePath = path.join(out, 'android-chrome-usb.png');
  await fs.writeFile(phonePath, Buffer.from(phone.data, 'base64'));
  captures.push({ file: phonePath, sha256: hash(Buffer.from(phone.data, 'base64')) });
  check('Android Chrome renders the public example.com page through USB', browserLoaded());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1080, 720));
  await delay(1500);
  const desktopPath = path.join(out, 'desktop-mirror-usb.png');
  captures.push({
    file: desktopPath,
    sha256: hash(await page.screenshot({ path: desktopPath, animations: 'disabled' })),
  });
  await page.locator('.phone-header-actions > [data-testid="phone-network:open"]').click();
  await click('phone-network:stop');
  await waitNetwork((network) => !network.sessions.length);
  check('the actual desktop stop button removes its sharing session', true);
  passed = true;
} finally {
  await app?.close().catch(() => {});
  await fixture.close();
  await shell([
    'cmd',
    'connectivity',
    'airplane-mode',
    baseline.airplane === '1' ? 'enable' : 'disable',
  ]).catch(() => {});
  await shell(['svc', 'data', baseline.data === '1' ? 'enable' : 'disable']).catch(() => {});
  await shell(['svc', 'wifi', baseline.wifi === '1' ? 'enable' : 'disable']).catch(() => {});
  check(
    'physical S25 display remains off after the desktop exits',
    (await device.status(serial)).screenOff === true,
  );
  const manifest = await readBuildManifest();
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        passed,
        serial,
        sourceSnapshotId: manifest.sourceSnapshotId,
        checks,
        captures,
        baseline,
        finishedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
