import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';
import { t as tr } from '../../../packages/i18n/src/index.mjs';

const out = path.resolve(process.env.KAKA_UI_OUT || 'artifacts/qa/release-fixes-ui');
const dir = path.resolve('.kaka/release-fixes-ui-' + process.pid);
await fs.mkdir(dir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const png = await fs.readFile('dist/apps/desktop/resources/icon.png');
const now = new Date().toISOString();
const tasks = Array.from({ length: 500 }, (_, i) => ({
  id: 'history-' + i,
  sessionId: 'history-' + i,
  title: 'Synthetic history ' + i,
  prompt: 'Synthetic QA message ' + i,
  result: 'Synthetic result. No real phone or conversation.',
  status: 'completed',
  source: 'desktop',
  createdAt: now,
  endedAt: now,
  steps: [],
  devices: { deviceIds: [] },
  updates: [],
  attachments: [],
  screenshots: [
    {
      mimeType: 'image/png',
      serial: 'synthetic-phone',
      data: png.toString('base64'),
      capturedAt: i === 499 ? new Date(Date.now() - 2 * 86400000).toISOString() : now,
    },
  ],
}));
await fs.writeFile(
  path.join(dir, 'state.json'),
  JSON.stringify({
    settings: {
      language: 'zh-CN',
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dir, 'no-phone-access'),
      notifications: false,
    },
    tasks,
    sessions: [],
    models: [],
    wechat: {
      credentials: 'synthetic-not-opened',
      account: 'Synthetic QA account',
      autoConnect: false,
      enabled: false,
    },
    onboardingDone: true,
  }),
);
const app = await electron.launch({
  executablePath: process.env.KAKA_UI_EXE,
  args: process.env.KAKA_UI_EXE ? [] : ['.'],
  env: {
    ...process.env,
    KAKA_NODE: process.env.KAKA_UI_EXE ? '' : process.execPath,
    KAKA_DATA_DIR: dir,
  },
  timeout: 40000,
});
const checks = [],
  errors = [],
  captures = [];
let page;
const check = (name, value) => {
  assert.ok(value, name);
  checks.push(name);
};
try {
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.nav > [data-testid="nav:channels"]');
  const invoke = (method, args = {}) => page.evaluate(([m, a]) => window.kaka.invoke(m, a), [method, args]);
  const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
  const snapshot = await invoke('state');
  check('500 migrated history tasks remain available', snapshot.tasks.length === 500);
  check(
    'history snapshot contains references without inline image bytes',
    snapshot.tasks.every((t) => t.screenshots[0].imageId && !t.screenshots[0].data),
  );
  check(
    '500-task hot snapshot stays below 2 MB',
    Buffer.byteLength(JSON.stringify(snapshot)) < 2 * 1024 * 1024,
  );
  check(
    'legacy installation retains screenshot data until explicitly changed',
    snapshot.settings.screenshotDays === 0,
  );
  await click('nav:history');
  await page.locator('.history-row .history-main').first().click();
  await page.locator('.evidence > summary').first().click();
  await page.locator('.filmstrip button').first().click();
  await page.waitForFunction(() => {
    const image = document.querySelector('#viewer-image');
    return image?.complete && image.naturalWidth > 0;
  });
  const imageURL = await page.locator('#viewer-image').getAttribute('src');
  const original = await app.evaluate(async ({ net }, url) => {
    const r = await net.fetch(url);
    return [...new Uint8Array(await r.arrayBuffer())];
  }, imageURL);
  check('custom image protocol returns the original lossless screenshot', Buffer.from(original).equals(png));
  const invalidStatus = await app.evaluate(
    async ({ net }) => (await net.fetch('kaka-image://screen/' + '0'.repeat(64))).status,
  );
  check('unreferenced image ID is denied', invalidStatus === 404);
  await click('closeModal');
  await click('nav:channels');
  await click('nav:wechat');
  const shareMemory = page.locator('#wx-share-memory');
  check('WeChat starts with separate long-term memory', !(await shareMemory.isChecked()));
  await shareMemory.check();
  await page.waitForFunction(async () => (await window.kaka.state()).wechat.localFiles === true);
  check(
    'the explicit switch shares long-term memory without a second prompt',
    (await invoke('state')).wechat.localFiles === true && (await page.getByRole('dialog').count()) === 0,
  );
  await shareMemory.uncheck();
  await page.waitForFunction(async () => (await window.kaka.state()).wechat.localFiles === false);
  check('long-term memory sharing can be turned off', (await invoke('state')).wechat.localFiles === false);
  check(
    'phone mirror links default on and the channel has no service credential form',
    snapshot.settings.mirrorLinksEnabled !== false && (await page.locator('#remote-key').count()) === 0,
  );
  // Intercept only diagnostics. The master switch still passes through the real
  // Host and disk store; Windows consent is exercised by this fixture.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const handlers = ipcMain._invokeHandlers;
    const invokeCommand = handlers.get('command');
    let firewall = 'required';
    let authorizations = 0;
    const methods = ['check', 'set', 'firewall'];
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      const command = methods.find((name) => method === 'settings.network.mirror.' + name);
      if (!command) return invokeCommand(event, method, args);
      if (command === 'set') {
        await invokeCommand(event, 'settings.network.mirror.set', args);
      }
      if (command === 'firewall') {
        firewall = ++authorizations === 1 ? 'required' : 'allowed';
      }
      const state = await ipcMain._invokeHandlers.get('state')(event);
      const result = {
        components: true,
        checkedAt: Date.now(),
        firewall,
        ipv6: true,
        service: 'available',
        permissionCanceled: command === 'firewall' && firewall === 'required',
        session: null,
      };
      BrowserWindow.fromWebContents(event.sender).webContents.send('state', {
        ...state,
        remoteAccessSettings: result,
      });
      return result;
    });
  });
  await click('open-mirror-settings');
  const mirrorSwitch = page.locator('#setting-mirror-links');
  await mirrorSwitch.waitFor();
  check('channel entry opens the shared network settings', await mirrorSwitch.isChecked());
  await page.getByTestId('mirror-firewall').waitFor();
  await click('mirror-firewall');
  await page.getByText(tr('desktop.mirrorNetwork.permissionCanceled')).waitFor();
  check('canceling Windows consent leaves mirror links enabled', await mirrorSwitch.isChecked());
  await click('mirror-firewall');
  await page
    .getByRole('status')
    .filter({ hasText: tr('desktop.mirrorNetwork.state.ready') })
    .waitFor();
  await page.locator('.mirror-network-details > summary').click();
  check(
    'network details show signaling and firewall independently from a verified peer',
    (await page.locator('.mirror-network-details').innerText()).includes(
      tr('desktop.mirrorNetwork.firewall.allowed'),
    ) &&
      (await page.locator('.mirror-network-details').innerText()).includes(
        tr('desktop.mirrorNetwork.session.idle'),
      ),
  );
  const networkShot = path.join(out, 'zh-CN-network-traversal.png');
  const networkFits = () =>
    page.locator('.settings-content').evaluate((surface) => surface.scrollWidth <= surface.clientWidth + 1);
  await page.locator('.mirror-network').screenshot({ path: networkShot, scale: 'css' });
  captures.push(networkShot);
  for (const language of ['zh-CN', 'en'])
    for (const theme of ['light', 'dark']) {
      await invoke('settings.save', { language, theme });
      for (const [width, height] of [
        [1440, 900],
        [1080, 720],
        [860, 640],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
          [width, height],
        );
        await page.waitForTimeout(100);
        check(
          `${language} ${theme} ${width}: mirror settings have no horizontal overflow`,
          await networkFits(),
        );
        const file = path.join(out, `${language}-${theme}-${width}-mirror-network.png`);
        await page.screenshot({ path: file });
        captures.push(file);
      }
    }
  for (const theme of ['light', 'dark']) {
    await invoke('settings.save', { language: 'en', theme, textScale: 200 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
    await page.waitForTimeout(100);
    check(`200 percent text ${theme}: mirror settings do not overflow`, await networkFits());
    const file = path.join(out, `en-${theme}-860-200percent-mirror-network.png`);
    await page.screenshot({ path: file });
    captures.push(file);
  }
  await invoke('settings.save', { textScale: 100 });
  await mirrorSwitch.uncheck();
  await page.waitForFunction(async () => (await window.kaka.state()).settings.mirrorLinksEnabled === false);
  check(
    'turning off the master switch persists immediately',
    JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8')).settings.mirrorLinksEnabled === false,
  );
  await mirrorSwitch.check();
  await page.waitForFunction(async () => (await window.kaka.state()).settings.mirrorLinksEnabled === true);
  await invoke('settings.save', { language: 'zh-CN', theme: 'light' });
  await click('nav:settings');
  await click('settings:data');
  await page.locator('#setting-screenshotdays').selectOption('1');
  await page.locator('[data-testid="modalYes"]').click();
  await page.waitForFunction(() => document.querySelector('#setting-screenshotdays')?.value === '1');
  const retained = await invoke('state');
  check(
    'retention removes the expired image and keeps every message',
    retained.tasks.length === 500 &&
      retained.tasks.find((t) => t.id === 'history-499').expiredScreenshots === 1 &&
      retained.tasks[0].screenshots.length === 1,
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  const file = path.join(out, 'zh-light-data-retention.png');
  await page.screenshot({ path: file });
  captures.push(file);
  check('no renderer errors', errors.length === 0);
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        scope:
          'Native Windows Electron UI with 500 synthetic legacy tasks, original screenshot bytes and local-only synthetic configuration; no device, provider or IM',
        checks,
        errors,
        captures,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(JSON.stringify({ passed: checks.length, captures: captures.length, errors }));
} finally {
  await app.close();
}
