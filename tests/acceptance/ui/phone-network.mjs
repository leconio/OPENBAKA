import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { hash, readBuildManifest } from '../../../scripts/lib/layout.mjs';
import { setLocale, t } from '../../../packages/i18n/src/index.mjs';

// Illustrative phone/IPC states. Actual networking is verified by network-live.mjs.
const language = process.argv[2] || 'zh-CN';
setLocale(language);
const out = path.resolve(`artifacts/qa/phone-network-ui/${language}`);
await fs.mkdir(out, { recursive: true });
await fs.mkdir('.kaka', { recursive: true });
const dataDir = await fs.mkdtemp(path.resolve('.kaka/phone-network-ui-'));
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    onboardingDone: true,
    models: [],
    selectedModel: null,
    settings: {
      language,
      autoStart: false,
      theme: 'light',
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dataDir, 'unavailable-adb'),
    },
  }),
);
const app = await electron.launch({
  executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
  args: ['.'],
  env: { ...process.env, KAKA_DATA_DIR: dataDir, KAKA_NODE: process.execPath },
});
const checks = [],
  captures = [],
  errors = [];
const check = (name, value) => {
  assert.ok(value, name);
  checks.push(name);
};
const page = await app.firstWindow();
page.on('pageerror', (error) => errors.push(error.message));
const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
const push = (patch) =>
  app.evaluate(({ BrowserWindow }, patch) => {
    const f = globalThis.networkUIFixture;
    Object.assign(f.state, patch);
    BrowserWindow.getAllWindows()[0].webContents.send('state', f.state);
  }, patch);
async function capture(name, width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
    [width, height],
  );
  await page.waitForTimeout(200);
  check(
    `no horizontal overflow at ${width}x${height}`,
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  const file = path.join(out, name + '.png');
  captures.push({
    file,
    width,
    height,
    sha256: hash(await page.screenshot({ path: file, animations: 'disabled' })),
  });
}
try {
  await page.waitForSelector('.shell');
  await page.waitForFunction(async () => (await window.kaka.invoke('state')).service?.status === 'ready');
  const actual = await page.evaluate(() => window.kaka.invoke('state'));
  check('phone route defaults to direct', actual.settings.phoneNetworkRoute === 'direct');
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 432;
    canvas.height = 936;
    const c = canvas.getContext('2d');
    c.fillStyle = '#f3f3f3';
    c.fillRect(0, 0, 432, 936);
    c.fillStyle = '#222222';
    c.font = '24px sans-serif';
    c.fillText('OPENBAKA', 28, 72);
    c.font = '18px sans-serif';
    c.fillText('UI acceptance fixture', 28, 120);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const state = {
    ...actual,
    devices: [
      {
        serial: 'demo-A',
        identity: 'a'.repeat(64),
        state: 'device',
        model: 'Galaxy · QA',
        transport: 'Wi-Fi',
      },
    ],
    serial: 'demo-A',
    selectedDevices: ['demo-A'],
    phoneNetwork: { available: true, udp: 'available', sessions: [] },
    screen: {
      serial: 'demo-A',
      identity: 'a'.repeat(64),
      data: image,
      mimeType: 'image/png',
      capturedAt: new Date().toISOString(),
    },
  };
  await app.evaluate(({ ipcMain, BrowserWindow }, state) => {
    const original = ipcMain._invokeHandlers.get('command');
    const f = (globalThis.networkUIFixture = { state, calls: [] });
    const window = BrowserWindow.getAllWindows()[0];
    const send = window.webContents.send.bind(window.webContents);
    // Suppress later, asynchronous Host state messages so the fixture stays in
    // charge after the desktop starts mirroring or changes settings.
    window.webContents.send = (channel, ...args) => {
      if (channel !== 'state' || args[0] === f.state) return send(channel, ...args);
    };
    const push = () => window.webContents.send('state', f.state);
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      if (method === 'state') return f.state;
      if (method === 'device.focus' || method === 'device.select' || method === 'device.refresh')
        return f.state;
      if (method === 'screen.mirror.start') throw Error('UI fixture uses static screenshots');
      if (method === 'screen.preview') return { ...f.state.screen, capturedAt: new Date().toISOString() };
      if (method === 'screen.mirror.stop') return true;
      if (method === 'phone.network.start' || method === 'phone.network.stop') {
        f.calls.push({ method, args });
        f.state.phoneNetwork.sessions = method.endsWith('start')
          ? [{ serial: args.serial, wanted: true, phase: 'connected', transport: 'Wi-Fi', udp: 'verified' }]
          : [];
        push();
        return f.state.phoneNetwork;
      }
      if (method === 'settings.network.save') {
        f.state = {
          ...f.state,
          settings: {
            ...f.state.settings,
            ...('proxy' in args ? { networkProxy: args.proxy } : {}),
            phoneNetworkRoute: args.phoneRoute,
          },
          phoneNetwork:
            args.phoneRoute === 'native' ? { ...f.state.phoneNetwork, sessions: [] } : f.state.phoneNetwork,
        };
        push();
        return f.state;
      }
      if (method === 'task.confirm') {
        f.calls.push({ method, args });
        return true;
      }
      return original(event, method, args);
    });
    push();
  }, state);
  await click('nav:settings');
  await click('settings:network');
  const route = page.getByLabel(t('desktop.phoneInternetConnection'));
  const options = await route.locator('option').allTextContents();
  assert.deepEqual(
    options,
    ['desktop.phoneNetworkNative', 'desktop.phoneNetworkComputer', 'desktop.phoneNetworkConfiguredProxy'].map(
      (label) => t(label),
    ),
  );
  checks.push('all three connection choices have the expected labels');
  await route.selectOption('app-proxy');
  await page.getByLabel(t('desktop.proxyMode')).selectOption('http');
  await page.getByLabel(t('desktop.proxyAddress')).fill('127.0.0.1');
  await page.getByLabel(t('desktop.proxyPort')).fill('7890');
  await page
    .getByText(t('desktop.settings.httpProxiesSupport'), {
      exact: true,
    })
    .waitFor();
  await capture('network-settings-http', 1080, 720);
  await click('saveNetwork');
  await page.waitForFunction(() => !document.querySelector('#setting-phone-network-route')?.disabled);
  await push({
    phoneNetwork: { available: true, sessions: [{ serial: 'demo-A', wanted: true, phase: 'connected' }] },
  });
  await route.selectOption('native');
  await page.getByText(t('desktop.phoneNetworkNativeHelp'), { exact: true }).waitFor();
  check(
    'selecting the phone network saves immediately without changing the configured proxy',
    await app.evaluate(() => {
      const { settings, phoneNetwork } = globalThis.networkUIFixture.state;
      return (
        settings.phoneNetworkRoute === 'native' &&
        settings.networkProxy?.port === 7890 &&
        phoneNetwork.sessions.length === 0
      );
    }),
  );
  await capture('network-settings-native', 860, 640);
  await push({ settings: { ...state.settings, phoneNetworkRoute: 'direct' } });
  await click('nav:devices');
  await push({ devices: state.devices, serial: 'demo-A', selectedDevices: ['demo-A'] });
  await page.locator('.phone-card[data-serial="demo-A"]').click();
  await push({ devices: state.devices, serial: 'demo-A', selectedDevices: ['demo-A'] });
  const entry = page.locator('.phone-header-actions > [data-testid="phone-network:open"]');
  await entry.waitFor();
  check('network sharing is beside the mirror controls', await entry.isVisible());
  await entry.click();
  await page.getByRole('dialog', { name: t('desktop.phoneNetworkSharing'), exact: true }).waitFor();
  check(
    'opening the optional panel does not start sharing',
    await app.evaluate(() => globalThis.networkUIFixture.calls.length === 0),
  );
  await capture('phone-network-dialog', 1440, 900);
  await click('phone-network:start');
  await page.getByText(t('desktop.phoneNetworkSharingWifi'), { exact: false }).waitFor();
  await page.getByText(t('desktop.udpResponseReceived'), { exact: false }).waitFor();
  check(
    'start targets the viewed phone',
    await app.evaluate(() => globalThis.networkUIFixture.calls[0].args.serial === 'demo-A'),
  );
  await push({ settings: { ...state.settings, theme: 'dark' } });
  await capture('phone-network-connected-dark', 860, 640);
  await click('phone-network:stop');
  check(
    'stop routes through the network stop command',
    await app.evaluate(() => globalThis.networkUIFixture.calls.at(-1).method === 'phone.network.stop'),
  );
  await click('closeModal');
  const task = {
    id: 'network-question',
    sessionId: 'network-question',
    title: 'Network confirmation fixture',
    prompt: 'Open a webpage',
    source: 'desktop',
    status: 'waiting_confirmation',
    question: t('host.phoneHasAvailable'),
    phoneNetworkRequest: { id: 'network-request', serial: 'demo-A' },
    confirmationDevice: 'demo-A',
    devices: { deviceIds: ['demo-A'] },
    steps: [],
    screenshots: [],
    attachments: [],
    updates: [],
    createdAt: new Date().toISOString(),
  };
  await push({ tasks: [task] });
  await page.locator('.phone-tools summary').click();
  await click('phoneConversation');
  await page.getByRole('button', { name: t('common.notNow'), exact: true }).waitFor();
  await capture('offline-confirmation', 1080, 720);
  await click('confirmNo');
  check(
    'decline preserves the exact confirmation request id',
    await app.evaluate(() => {
      const call = globalThis.networkUIFixture.calls.at(-1);
      return (
        call.method === 'task.confirm' &&
        call.args.allow === false &&
        call.args.confirmationId === 'network-request'
      );
    }),
  );
  check('renderer has no uncaught errors', errors.length === 0);
  const manifest = await readBuildManifest();
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      { passed: true, illustrative: true, sourceSnapshotId: manifest.sourceSnapshotId, checks, captures },
      null,
      2,
    ),
  );
  console.log(`Phone network UI passed (${language}): ${checks.length} checks, ${captures.length} captures.`);
} finally {
  await app.close();
}
