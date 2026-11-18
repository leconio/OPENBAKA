import {
  verificationFiles,
  verifyPackagedFiles,
  packageInfo,
  evidenceDirectory,
} from '../../../scripts/lib/layout.mjs';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setLocale, t } from '../../../packages/i18n/src/index.mjs';
import { openTask } from './helpers/open-task.mjs';

// Disposable Electron process with illustrative screens and intercepted IPC.
// This exercises viewing/control boundaries without a phone or model connection.
const version = (await packageInfo()).version;
const root = process.cwd(),
  language = process.env.KAKA_TEST_LANG || 'zh-CN',
  dataDir = path.resolve(process.env.KAKA_UI_DATA || path.join('.kaka', 'phone-preview-' + language)),
  out = path.resolve(
    process.env.KAKA_PREVIEW_OUT || path.join(evidenceDirectory(version), 'phone-preview'),
    language,
  );
setLocale(language);
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language,
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dataDir, 'no-device-access.exe'),
      aliases: { 'demo-A': '工作手机', 'demo-B': '备用手机' },
    },
    tasks: [],
    onboardingDone: true,
  }),
);
const sourceFiles = await verificationFiles();
const fingerprint = () =>
  Promise.all(
    sourceFiles.map(async (file) => ({
      file,
      sha256: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
    })),
  );
const source = await fingerprint();
const launchEnv = { ...process.env, KAKA_DATA_DIR: dataDir, KAKA_NODE: process.execPath };
if (process.env.KAKA_UI_EXE) delete launchEnv.KAKA_NODE;
const app = await electron.launch({
  executablePath: process.env.KAKA_UI_EXE || electronPath,
  args: process.env.KAKA_UI_EXE ? [] : ['.'],
  env: launchEnv,
  timeout: 40000,
});
const checks = [],
  captures = [],
  errors = [];
const check = (name, passed) => {
  assert.ok(passed, name);
  checks.push(name);
};
try {
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell');
  await page.evaluate(() => {
    localStorage.setItem('page', 'workbench');
    localStorage.setItem('phone', 'false');
    localStorage.removeItem('task');
    localStorage.removeItem('phone-thumbnails-v1');
    localStorage.removeItem('phone-control-device');
  });
  await page.reload();
  await page.waitForSelector('.shell');
  const actual = await page.evaluate(() => window.kaka.invoke('state'));
  const data = await page.evaluate((english) => {
    const canvas = document.createElement('canvas');
    canvas.width = 432;
    canvas.height = 936;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f7f7f7';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#696969';
    ctx.font = '18px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(english ? 'Illustrative screen' : '演示画面', 28, 42);
    ctx.fillStyle = '#222222';
    ctx.font = '600 32px "Segoe UI", "Microsoft YaHei UI", sans-serif';
    ctx.fillText(english ? 'Settings' : '设置', 28, 120);
    const rows = english
      ? [
          ['Connections', 'Wi-Fi · Bluetooth'],
          ['Display', 'Brightness · Text size'],
          ['Apps', 'Manage apps'],
          ['About phone', 'Device information'],
        ]
      : [
          ['连接', 'Wi-Fi · 蓝牙'],
          ['显示', '亮度 · 字体大小'],
          ['应用', '管理应用'],
          ['关于手机', '设备信息'],
        ];
    rows.forEach(([title, detail], index) => {
      const y = 185 + index * 104;
      ctx.fillStyle = '#222222';
      ctx.font = '24px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.fillText(title, 28, y);
      ctx.fillStyle = '#696969';
      ctx.font = '18px "Segoe UI", "Microsoft YaHei UI", sans-serif';
      ctx.fillText(detail, 28, y + 32);
      ctx.fillStyle = '#e7e7e7';
      ctx.fillRect(28, y + 56, 376, 1);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }, language === 'en');
  const image = { serial: 'demo-A', mimeType: 'image/png', data };
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, { actual, image }) => {
      const original = ipcMain._invokeHandlers.get('command');
      const f = (globalThis.previewFixture = {
        state: { ...actual, serial: null, devices: [], tasks: [], manual: false, screen: null },
        calls: [],
        captures: [],
        liveMirror: false,
        landscape: false,
        failCapture: false,
        delayCapture: false,
        releaseCapture: null,
      });
      f.push = () => BrowserWindow.getAllWindows()[0].webContents.send('state', f.state);
      ipcMain.removeHandler('state');
      ipcMain.handle('state', () => f.state);
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args = {}) => {
        if (method === 'fixture.capturePending') return !!f.releaseCapture;
        f.calls.push({ method, args });
        if (method === 'window.theme') return original(event, method, args);
        if (method === 'state') return f.state;
        if (method === 'device.preview.open') return true;
        if (method === 'device.wake') return { seconds: 30 };
        if (method === 'screen.apps') return [{ name: 'Demo Notes', packageName: 'com.example.notes' }];
        if (method === 'app.saveImage') return { path: 'fixture-save.png' };
        if (method === 'device.sleep') {
          f.state = { ...f.state, deviceStatus: { ...f.state.deviceStatus, screenOff: true } };
          f.push();
          return f.state;
        }
        if (method === 'screen.mirror.start') {
          if (!f.liveMirror) throw Error('This fixture uses still frames');
          const contents = BrowserWindow.getAllWindows()[0].webContents;
          const [width, height] = f.landscape ? [936, 432] : [432, 936];
          contents.send('mirror', { ...args, type: 'format', width, height });
          contents.send('mirror', {
            ...args,
            type: 'packet',
            key: true,
            timestamp: 0,
            bytes: new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0, 0x1f]),
          });
          return true;
        }
        if (method === 'screen.mirror.stop' || method === 'screen.input') return true;
        if (method === 'screen.preview') {
          if (f.delayCapture)
            await new Promise((resolve) => {
              f.releaseCapture = resolve;
            });
          if (f.failCapture) throw Error('Illustrative screen connection failure');
          const screen = {
            ...image,
            serial: args.serial,
            identity: f.state.devices.find((device) => device.serial === args.serial)?.identity,
            capturedAt: new Date().toISOString(),
          };
          f.captures.push(screen.serial);
          return screen;
        }
        if (method === 'screen.takeover' || method === 'screen.continue') {
          const manual = method === 'screen.takeover';
          f.state = {
            ...f.state,
            manual,
            serial: manual ? args.serial : f.state.serial,
            tasks: f.state.tasks.map((task) => ({ ...task, status: manual ? 'waiting_human' : 'running' })),
          };
          f.push();
          return f.state;
        }
        if (method === 'screen.manual') return { content: [] };
        throw Error('Unexpected command in isolated preview QA: ' + method);
      });
      f.original = original;
      f.push();
    },
    { actual, image },
  );
  const fixture = () =>
    app.evaluate(() => {
      const f = globalThis.previewFixture;
      return { state: f.state, calls: f.calls, captures: f.captures };
    });
  const push = (patch) =>
    app.evaluate(({}, patch) => {
      const f = globalThis.previewFixture;
      f.state = { ...f.state, ...patch };
      f.push();
    }, patch);
  const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
  const ready = () => page.waitForFunction(() => document.querySelector('#phone-image')?.naturalWidth > 0);
  const size = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height),
      [width, height],
    );
  };
  const shot = async (name) => {
    const file = path.join(out, name + '.png');
    await page.screenshot({ path: file, scale: 'css' });
    const fits = await page.evaluate(() => {
      const pane = document.querySelector('.phone-pane');
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        (!pane ||
          (pane.scrollWidth <= pane.clientWidth &&
            Array.from(pane.querySelectorAll('button'))
              .filter((button) => button.offsetParent !== null)
              .every((button) => button.getBoundingClientRect().right <= pane.getBoundingClientRect().right)))
      );
    });
    check(name + ': controls fit without horizontal overflow', fits);
    captures.push({
      file,
      name,
      sha256: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
    });
  };
  await size(1440, 900);
  check(
    'first launch offers connection when no phone is available',
    await page.locator('.readiness [data-testid="connectPhone"]').isVisible(),
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('action', { name: 'showPhone' }),
  );
  await page.waitForSelector('.phone-pane');
  check(
    'no-phone view offers connection',
    await page.locator('.phone-pane [data-testid="connectPhone"]').isVisible(),
  );
  await shot('empty');
  const task = {
    id: 'preview-demo',
    sessionId: 'preview-demo',
    title: t('desktop.checkSystemVersion'),
    prompt: t('desktop.openSettingsCheck'),
    status: 'running',
    source: 'desktop',
    createdAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    result: '',
    serial: 'demo-A',
    devices: { deviceIds: ['demo-A'] },
    steps: [],
    screenshots: [],
    acceptingUpdates: true,
    model: actual.models[0],
  };
  await push({
    serial: 'demo-A',
    devices: ['demo-A', 'demo-B'].map((serial) => ({
      serial,
      state: 'device',
      model: 'Demo',
      transport: 'USB',
    })),
    deviceStatus: { locked: false, screenOff: true },
    tasks: [task],
    service: { ...actual.service, status: 'ready' },
  });
  await ready();
  await openTask(page, task.id);
  check(
    'opening or connecting while open starts the screen automatically',
    (await fixture()).captures.length > 0,
  );
  check(
    'still-frame preview opts in to saved lock-screen credentials',
    (await fixture()).calls.some(
      ({ method, args }) => method === 'screen.preview' && args.autoUnlock === true,
    ),
  );
  check(
    'manual action is directly available for the bound phone',
    (await page.locator('.phone-pane [data-testid="takeover"]').isVisible()) &&
      !(await page.locator('[data-detail="phone-menu"]').count()),
  );
  check(
    'task stays running while the phone is viewed without redundant state copy',
    (await fixture()).state.tasks[0].status === 'running' &&
      (await page.locator('.preview-help').count()) === 0,
  );
  const [start, end] = await page.locator('.user-message').evaluate((el) => {
    const caret = document.createRange();
    return [1, 5].map((offset) => {
      caret.setStart(el.firstChild, offset);
      caret.collapse(true);
      const rect = caret.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    });
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 6 });
  const previousFrame = await page.locator('#phone-image').elementHandle();
  const previousFrameTime = await previousFrame.getAttribute('data-captured-at');
  const messageNode = await page.locator('.user-message').elementHandle();
  const frames = (await fixture()).captures.length;
  for (let i = 0; i < 60 && (await fixture()).captures.length === frames; i++) {
    await page.waitForTimeout(50);
  }
  check('a new phone frame arrived during the mouse drag', (await fixture()).captures.length > frames);
  await page.mouse.up();
  await page.waitForFunction(
    (time) => document.querySelector('#phone-image')?.dataset.capturedAt !== time,
    previousFrameTime,
  );
  check(
    'preview refresh keeps the phone image and conversation nodes mounted',
    (await previousFrame.evaluate((el) => el.isConnected)) &&
      (await messageNode.evaluate((el) => el.isConnected)),
  );
  check(
    'preview redraw preserves the selected substring',
    (await page.evaluate(() => getSelection().toString())) === task.prompt.slice(1, 5),
  );
  await page.locator('#phone-image').click();
  await page.locator('#phone-image').dblclick({ delay: 40 });
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(1700);
  check(
    'viewing clicks and scrolling send no manual or takeover commands',
    !(await fixture()).calls.some(({ method }) =>
      ['screen.manual', 'screen.takeover', 'service.start', 'device.control', 'device.focus'].includes(
        method,
      ),
    ),
  );
  check(
    'viewing clicks show no takeover error',
    !((await page.locator('#toast').getAttribute('class')) || '').includes('visible'),
  );
  await shot('view-desktop');
  await click('preview');
  const paused = (await fixture()).captures.length;
  await page.waitForTimeout(1700);
  check(
    'pause updates pauses only screen capture',
    (await fixture()).captures.length === paused && (await fixture()).state.tasks[0].status === 'running',
  );
  await click('preview');
  await ready();
  check('resuming refresh obtains a new screen', (await fixture()).captures.length > paused);
  await page.locator('#phone-device').selectOption('demo-B');
  await ready();
  check(
    'viewing a phone outside the task leaves the Agent target intact',
    (await fixture()).captures.at(-1) === 'demo-B' &&
      (await fixture()).state.serial === 'demo-A' &&
      JSON.stringify((await fixture()).state.tasks[0].devices.deviceIds) === JSON.stringify(['demo-A']),
  );
  check(
    'a phone outside the task can be viewed without offering takeover',
    !(await page.locator('.phone-pane [data-testid="takeover"]').count()),
  );
  const beforeOff = await fixture();
  const beforeOffFrame = await page.locator('#phone-image').getAttribute('data-captured-at');
  await click('sleep');
  await page.waitForFunction(
    (time) => document.querySelector('#phone-image')?.dataset.capturedAt !== time,
    beforeOffFrame,
  );
  const afterOff = await fixture();
  check(
    'physical screen-off targets the viewed phone and keeps the preview updating',
    afterOff.calls
      .slice(beforeOff.calls.length)
      .some(({ method, args }) => method === 'device.sleep' && args.serial === 'demo-B') &&
      !afterOff.calls
        .slice(beforeOff.calls.length)
        .some(({ method }) => method.startsWith('screen.mirror.')) &&
      afterOff.captures.length > beforeOff.captures.length &&
      afterOff.state.tasks[0].status === 'running',
  );
  await click('scrcpy');
  check(
    'the independent mirror opens on the viewed phone without changing the running task',
    (await fixture()).calls.some(
      ({ method, args }) => method === 'device.preview.open' && args.serial === 'demo-B',
    ) && (await fixture()).state.tasks[0].status === 'running',
  );
  await click('phone');
  const closed = (await fixture()).captures.length;
  await page.waitForTimeout(1700);
  check('closing the pane stops screen updates', (await fixture()).captures.length === closed);
  await app.evaluate(() => (globalThis.previewFixture.delayCapture = true));
  await click('phone');
  await page.waitForFunction(
    () => document.querySelector('.phone-frame')?.getAttribute('aria-busy') === 'true',
  );
  await click('phone');
  await app.evaluate(() => {
    const f = globalThis.previewFixture;
    f.delayCapture = false;
    f.releaseCapture();
  });
  await page.waitForTimeout(100);
  check(
    'closing during capture ignores the late frame and starts no new capture',
    (await fixture()).captures.length === closed + 1 && !(await page.locator('.phone-pane').count()),
  );
  await app.evaluate(() => (globalThis.previewFixture.failCapture = true));
  await click('phone');
  await page.locator('.preview-error').waitFor();
  check(
    'failed viewing offers inline recovery',
    (await page.locator('.preview-error [role="alert"]').innerText()) ===
      t('desktop.feedback.cantOpenPhone') &&
      !(await page.locator('.preview-error pre').isVisible()) &&
      (await page.locator('[data-testid="preview"]').getAttribute('aria-label')) ===
        t('desktop.tryReconnecting'),
  );
  await shot('connection-error');
  await app.evaluate(() => (globalThis.previewFixture.failCapture = false));
  await click('preview');
  await ready();
  check(
    'reconnect returns to viewing without starting AI services',
    !(await fixture()).calls.some(({ method }) => method === 'service.start'),
  );
  await size(1080, 720);
  await shot('view-compact');
  await push({ settings: { ...(await fixture()).state.settings, theme: 'dark' } });
  await shot('view-dark');
  await size(860, 640);
  await shot('view-minimum');
  check(
    'Stop stays outside the phone pane',
    await page.evaluate(() => {
      const stop = document.querySelector('.composer-actions [data-testid="stop"]').getBoundingClientRect();
      return stop.right <= document.querySelector('.phone-pane').getBoundingClientRect().left;
    }),
  );
  await size(1440, 900);
  await push({ settings: { ...(await fixture()).state.settings, theme: 'light' } });
  await page.locator('#phone-device').selectOption('demo-A');
  await ready();
  await click('takeover');
  await page.waitForFunction(
    (label) => document.querySelector('.preview-mode')?.textContent === label,
    t('desktop.controllingPhone'),
  );
  check(
    'explicit manual control pauses AI and shows exactly one continuation',
    (await fixture()).state.manual &&
      (await fixture()).state.tasks[0].status === 'waiting_human' &&
      (await page.locator('[data-testid="continue"]').count()) === 1 &&
      (await page.locator('.composer-actions [data-testid="continue"]').isVisible()) &&
      (await page.locator('.composer-actions [data-testid="stopManual"]').isVisible()) &&
      (await page.locator('.transcript .question').count()) === 0,
  );
  await ready();
  await size(860, 640);
  check(
    'all actions fit and Android navigation shares the lower edge of the screen',
    await page.evaluate(() => {
      const frame = document.querySelector('.phone-frame').getBoundingClientRect();
      const dock = document.querySelector('.manual-controls').getBoundingClientRect();
      const pane = document.querySelector('.phone-pane').getBoundingClientRect();
      const handoff = document.querySelector('.composer-actions .composer-continue').getBoundingClientRect();
      const buttons = [
        ...document.querySelectorAll(
          '.preview-actions button,.preview-handoff button,.manual-controls button',
        ),
      ];
      return (
        buttons.length === 12 &&
        handoff.right <= pane.left &&
        buttons.every((button) => {
          const box = button.getBoundingClientRect();
          return box.left >= pane.left && box.right <= pane.right && box.bottom <= pane.bottom;
        }) &&
        Math.abs(dock.top - frame.bottom) <= 1 &&
        Math.abs(dock.width - frame.width) <= 1
      );
    }),
  );
  await size(1440, 900);
  await page.locator('#phone-image').click();
  await page.waitForTimeout(450);
  check(
    'explicit takeover sends manual input only to the task phone',
    JSON.stringify(
      (await fixture()).calls
        .filter(({ method }) => method === 'screen.manual')
        .map(({ args }) => args.serial),
    ) === JSON.stringify(['demo-A']),
  );
  await shot('manual-control');
  await click('continue');
  await ready();
  check(
    'continuation returns to viewing and task execution',
    !(await fixture()).state.manual && (await fixture()).state.tasks[0].status === 'running',
  );
  await push({ tasks: [] });
  check('idle phone shows no manual controls', (await page.locator('.manual-controls').count()) === 0);
  const identities = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
  const phones = ['demo-A', 'demo-B', 'demo-C'].map((serial, index) => ({
    serial,
    identity: identities[index],
    state: 'device',
    model: 'Demo ' + index,
    transport: 'USB',
  }));
  await push({
    devices: phones,
    tasks: [task],
    manual: false,
    serial: 'demo-A',
    screen: { ...image, identity: identities[0], capturedAt: new Date().toISOString() },
  });
  await click('nav:devices');
  await page.waitForSelector('.phone-card[data-serial="demo-A"] img');
  check(
    'phone library aligns device labels below borderless thumbnails',
    await page.evaluate(() =>
      [...document.querySelectorAll('.phone-card')].every((card) => {
        const picture = card.querySelector('.phone-card-picture');
        const label = card.querySelector('.phone-card-name');
        return (
          getComputedStyle(card).borderTopWidth === '0px' &&
          picture &&
          label &&
          picture.getBoundingClientRect().bottom < label.getBoundingClientRect().top
        );
      }),
    ),
  );
  check(
    'library marks exactly the agent-owned phone and keeps an icon fallback',
    (await page.locator('.phone-card.agent-owned').count()) === 1 &&
      (await page.locator('.phone-card[data-serial="demo-A"] .phone-agent-overlay').textContent()) ===
        t('desktop.operating') &&
      (await page.locator('.phone-card[data-serial="demo-C"] .phone-card-placeholder').count()) === 1,
  );
  await shot('phone-library');
  const idleCaptures = (await fixture()).captures.length;
  await page.waitForTimeout(1700);
  check(
    'library uses cached images without polling the physical phones',
    (await fixture()).captures.length === idleCaptures,
  );
  await push({ devices: [{ ...phones[0], identity: 'd'.repeat(64) }, ...phones.slice(1)] });
  await page.locator('.phone-card[data-serial="demo-A"] .phone-card-placeholder').waitFor();
  check(
    'an active phone without a thumbnail shows its status below the icon',
    (await page.locator('.phone-card[data-serial="demo-A"] .phone-card-status').textContent()) ===
      t('desktop.operating'),
  );
  check(
    'a reused device address does not inherit another physical phone thumbnail',
    (await page.locator('.phone-card[data-serial="demo-A"] .phone-card-placeholder').count()) === 1,
  );
  await push({ devices: phones });
  await page.reload();
  await page.waitForSelector('.phone-card[data-serial="demo-A"] img');
  check('the local thumbnail survives a renderer restart for the same hardware identity', true);
  await page.locator('.phone-card[data-serial="demo-A"]').click();
  await page.waitForSelector('.phone-control-page #phone-image');
  await ready();
  check(
    'a device opens its own page with one integrated titlebar',
    (await page.locator('.phone-control-page').count()) === 1 &&
      (await page.locator('#window-bar').count()) === 1 &&
      (await page
        .locator(
          '.topbar,.phone-control-page .phone-meta,.phone-control-page .preview-selector,.phone-control-page .preview-actions',
        )
        .count()) === 0 &&
      (await page.locator('#window-bar #phone-device').inputValue()) === 'demo-A',
  );
  const readOnly = (await fixture()).calls.filter(({ method }) => method === 'screen.manual').length;
  await page.locator('#phone-image').click();
  await page.waitForTimeout(400);
  check(
    'agent-owned picture is greyed and does not dispatch manual input',
    (await page.locator('.phone-control-page .phone-agent-overlay').textContent()) ===
      t('desktop.operating') &&
      (await fixture()).calls.filter(({ method }) => method === 'screen.manual').length === readOnly,
  );
  await shot('phone-page-agent');
  await click('takeover');
  await page.waitForFunction(() => !document.querySelector('.phone-control-page .phone-agent-overlay'));
  await ready();
  check(
    'takeover stays on the independent page and enables manual navigation',
    (await page.locator('.phone-control-page').count()) === 1 &&
      !(await page.locator('[data-testid="phoneHome"]').isDisabled()) &&
      (await page.locator('[data-testid="continue"]').count()) === 1,
  );
  await click('phoneText');
  await page.locator('#phone-text').fill('manual-page-text');
  await click('doPhoneText');
  await ready();
  check(
    'standalone text input uses the existing protected manual path without submitting',
    (await fixture()).calls.some(
      ({ method, args }) =>
        method === 'screen.manual' &&
        args.serial === 'demo-A' &&
        args.name === 'mobile_type_keys' &&
        args.arguments.text === 'manual-page-text' &&
        args.arguments.submit === false,
    ),
  );
  await click('phoneApps');
  await page.locator('[data-testid="launchPhoneApp"]').click();
  await ready();
  check(
    'installed-app selection dispatches to the selected phone',
    (await fixture()).calls.some(
      ({ method, args }) =>
        method === 'screen.manual' &&
        args.serial === 'demo-A' &&
        args.name === 'mobile_launch_app' &&
        args.arguments.packageName === 'com.example.notes',
    ),
  );
  for (const action of ['phoneBack', 'phoneHome', 'phoneRecent']) await click(action);
  const navigationCalls = (await fixture()).calls.filter(
    ({ method, args }) =>
      method === 'screen.manual' && args.serial === 'demo-A' && args.name === 'mobile_press_button',
  );
  check(
    'all three Android navigation controls use the same manual command gate',
    JSON.stringify(navigationCalls.map(({ args }) => args.arguments.button)) ===
      JSON.stringify(['BACK', 'HOME', 'APP_SWITCH']),
  );
  for (const action of ['scrcpy', 'saveScreen', 'sleep', 'wake']) {
    await page.locator('.phone-tools > summary').click();
    await click(action);
  }
  const menuCalls = (await fixture()).calls.map(({ method }) => method);
  check(
    'screen, external window and save actions remain available in the phone menu',
    ['device.preview.open', 'app.saveImage', 'device.sleep', 'device.wake'].every((method) =>
      menuCalls.includes(method),
    ),
  );
  await shot('phone-page-manual');
  await click('continue');
  await ready();
  check(
    'continuing hands control back to the agent on the same page',
    (await page.locator('.phone-control-page .phone-agent-overlay').count()) === 1 &&
      !(await fixture()).state.manual,
  );
  await push({ tasks: [] });
  await page.locator('#phone-device').selectOption('demo-B');
  await ready();
  check(
    'device switching updates the standalone picture without starting control',
    (await fixture()).captures.at(-1) === 'demo-B' && (await fixture()).state.serial === 'demo-A',
  );
  await page.locator('[data-window-action="windowBack"]').click();
  await page.waitForFunction(() => document.querySelector('#phone-device')?.value === 'demo-A');
  check('Back restores the previously viewed phone', true);
  await page.locator('[data-window-action="windowBack"]').click();
  await page.waitForSelector('.phone-gallery');
  check('Back returns to the phone library', true);
  await page.locator('[data-window-action="windowForward"]').click();
  await page.waitForFunction(() => document.querySelector('#phone-device')?.value === 'demo-A');
  await page.locator('[data-window-action="windowForward"]').click();
  await ready();
  check('Forward restores the viewed phone', (await page.locator('#phone-device').inputValue()) === 'demo-B');
  const phonePage = page.locator('.phone-control-page');
  const statusCard = phonePage.locator('.phone-page-status');
  await push({ devices: [] });
  await statusCard.getByTestId('connectPhone').waitFor();
  check(
    'standalone page offers to connect when the phone is absent',
    !(await phonePage.locator('.phone-frame').count()),
  );
  await push({ devices: phones });
  await ready();

  await app.evaluate(() => {
    const f = globalThis.previewFixture;
    f.delayCapture = true;
    f.failCapture = true;
    f.releaseCapture = null;
  });
  await page.locator('#phone-device').selectOption('demo-A');
  const connecting = phonePage.getByRole('status').filter({ hasText: t('desktop.connectingScreen') });
  await connecting.waitFor();
  await page.waitForFunction(() => window.kaka.invoke('fixture.capturePending'));
  for (const [width, height] of [
    [1320, 900],
    [860, 640],
  ]) {
    await size(width, height);
    check(
      width + ': a compact connecting status stays centered without an empty device frame or navigation dock',
      await connecting.evaluate((status) => {
        const pane = status.closest('.phone-control-page');
        const panel = pane.getBoundingClientRect();
        const box = status.getBoundingClientRect();
        return (
          box.width <= 300 &&
          Math.abs((box.left + box.right) / 2 - (panel.left + panel.right) / 2) <= 1 &&
          Math.abs((box.top + box.bottom) / 2 - (panel.top + panel.bottom) / 2) <= 1 &&
          !pane.querySelector('.phone-frame, .manual-controls') &&
          pane.scrollWidth === pane.clientWidth
        );
      }),
    );
    if (width === 1320) await shot('phone-page-connecting-wide');
  }
  await size(1440, 900);
  await app.evaluate(() => {
    const f = globalThis.previewFixture;
    f.delayCapture = false;
    f.releaseCapture();
  });
  const retry = statusCard.getByRole('button', { name: t('desktop.tryReconnecting') });
  await retry.waitFor();
  check(
    'standalone failure has one centered recovery card and no empty device frame',
    await statusCard.evaluate((card) => {
      const cardBox = card.getBoundingClientRect();
      const pane = card.closest('.phone-control-page');
      const paneBox = pane.getBoundingClientRect();
      return (
        cardBox.width <= 432 &&
        Math.abs(cardBox.left + cardBox.width / 2 - (paneBox.left + paneBox.width / 2)) < 2 &&
        Math.abs(cardBox.top + cardBox.height / 2 - (paneBox.top + paneBox.height / 2)) < 2 &&
        !pane.querySelector('.phone-frame, .manual-controls') &&
        document.querySelectorAll('[data-testid="preview"]').length === 1
      );
    }),
  );
  await shot('phone-page-error');
  const details = statusCard.locator('details');
  await size(860, 640);
  const standardText = (await fixture()).state.settings;
  await push({ settings: { ...standardText, textScale: 200, theme: 'dark' } });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '200');
  await details.locator('summary').press('Enter');
  check(
    'the diagnostic expands by keyboard and fits at minimum size and 200 percent text',
    await details.locator('pre').evaluate((diagnostic) => {
      const bounds = diagnostic.getBoundingClientRect();
      return (
        bounds.height > 0 && bounds.bottom <= innerHeight && diagnostic.scrollWidth <= diagnostic.clientWidth
      );
    }),
  );
  await shot('phone-page-error-compact-dark');
  await push({ settings: standardText });
  await app.evaluate(() => (globalThis.previewFixture.failCapture = false));
  await retry.press('Enter');
  await ready();
  check(
    'standalone retry restores the picture and its navigation dock',
    await phonePage.locator('.manual-controls').isVisible(),
  );

  const imageBeforeFailure = await phonePage.locator('#phone-image').elementHandle();
  await click('preview');
  await app.evaluate(() => (globalThis.previewFixture.failCapture = true));
  await click('preview');
  await retry.waitFor();
  check(
    'standalone failure with a last frame keeps the picture, identifies it and disables navigation',
    (await imageBeforeFailure.evaluate((el) => el.isConnected)) &&
      (await phonePage.locator('.preview-paused').textContent()) === t('desktop.earlierScreen') &&
      (await phonePage.getByTestId('phoneHome').isDisabled()),
  );
  await app.evaluate(() => (globalThis.previewFixture.failCapture = false));
  await retry.click();
  await phonePage.locator('.phone-frame:not([aria-busy]) #phone-image').waitFor();
  await page.locator('#phone-device').selectOption('demo-B');
  await ready();
  for (const [width, height] of [
    [1080, 720],
    [860, 640],
  ]) {
    await size(width, height);
    check(
      width + ': standalone controls fit within the single native titlebar',
      await page.evaluate(() => {
        const bar = document.getElementById('window-bar').getBoundingClientRect();
        return [...document.querySelectorAll('#window-bar button, #window-bar summary, #window-bar select')]
          .filter((el) => el.offsetParent !== null)
          .every((el) => {
            const b = el.getBoundingClientRect();
            return b.left >= 0 && b.right <= bar.right + 1;
          });
      }),
    );
    check(
      width + ': standalone navigation fits directly below the picture',
      await phonePage.evaluate((pane) => {
        const frame = pane.querySelector('.phone-frame').getBoundingClientRect();
        const navigation = pane.querySelector('.manual-controls').getBoundingClientRect();
        return (
          Math.abs(frame.bottom - navigation.top) <= 1 &&
          Math.abs(frame.width - navigation.width) <= 1 &&
          Math.abs(frame.width / frame.height - 432 / 936) < 0.01 &&
          navigation.bottom <= pane.getBoundingClientRect().bottom
        );
      }),
    );
    await shot('phone-page-' + width);
  }
  await push({ settings: { ...standardText, textScale: 200 } });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '200');
  const tools = page.locator('.phone-tools');
  const toolTrigger = tools.locator('summary');
  await toolTrigger.press('Enter');
  await page.waitForFunction(
    () => !!document.querySelector('.phone-tools[open] .phone-tools-popover')?.style.left,
  );
  check(
    'the phone tools stay inside the window at minimum size and 200 percent text',
    await tools.locator('.phone-tools-popover').evaluate((menu) => {
      const bounds = menu.getBoundingClientRect();
      return (
        bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight
      );
    }),
  );
  check(
    'network sharing remains available from the phone tools at 200 percent text',
    await tools.getByTestId('phone-network:open').isVisible(),
  );
  await page.keyboard.press('Escape');
  check(
    'Escape closes phone tools and returns focus to their button',
    (await tools.getAttribute('open')) === null &&
      (await toolTrigger.evaluate((button) => document.activeElement === button)),
  );
  await push({ settings: standardText });

  await page.evaluate(() => {
    window.previewTestSize = [432, 936];
    window.VideoDecoder = class {
      state = 'unconfigured';
      decodeQueueSize = 0;
      constructor({ output }) {
        this.output = output;
      }
      configure() {
        this.state = 'configured';
      }
      decode({ timestamp }) {
        const frame = document.createElement('canvas');
        [frame.width, frame.height] = window.previewTestSize;
        const context = frame.getContext('2d');
        context.fillStyle = '#70a0b0';
        context.fillRect(0, 0, frame.width, frame.height);
        this.output(new VideoFrame(frame, { timestamp }));
      }
      close() {
        this.state = 'closed';
      }
    };
  });
  await app.evaluate(() => (globalThis.previewFixture.liveMirror = true));
  await page.locator('#phone-device').selectOption('demo-A');
  const liveCanvas = page.locator('#phone-video');
  await liveCanvas.waitFor();
  const originalCanvas = await liveCanvas.elementHandle();
  const mirrorCalls = async () =>
    (await fixture()).calls.filter(({ method }) => method.startsWith('screen.mirror.'));
  const beforeTakeover = await mirrorCalls();
  await click('takeover');
  await page.getByTestId('continue').waitFor();
  check(
    'takeover reuses the same live canvas and stream for the same phone',
    (await originalCanvas.evaluate((canvas) => canvas.isConnected)) &&
      (await liveCanvas.count()) === 1 &&
      JSON.stringify(await mirrorCalls()) === JSON.stringify(beforeTakeover),
  );
  await click('phoneHome');
  check(
    'manual navigation uses the retained mirror session',
    (await fixture()).calls.some(
      ({ method, args }) =>
        method === 'screen.input' &&
        args.id === beforeTakeover.at(-1).args.id &&
        args.serial === 'demo-A' &&
        args.button === 'HOME',
    ),
  );
  await click('restartPreview');
  await liveCanvas.waitFor();
  check(
    'live reconnect replaces the previous canvas without leaving a second picture',
    (await liveCanvas.count()) === 1 && !(await originalCanvas.evaluate((canvas) => canvas.isConnected)),
  );
  await size(1320, 900);
  await app.evaluate(() => (globalThis.previewFixture.landscape = true));
  await page.evaluate(() => (window.previewTestSize = [936, 432]));
  await click('restartPreview');
  await page.waitForFunction(() => document.querySelector('#phone-video')?.width === 936);
  const frameWidth = await phonePage
    .locator('.phone-frame')
    .evaluate((frame) => frame.getBoundingClientRect().width);
  check(
    'landscape video and navigation fit inside the bounded stage',
    await phonePage.evaluate((pane) => {
      const frame = pane.querySelector('.phone-frame').getBoundingClientRect();
      const navigation = pane.querySelector('.manual-controls').getBoundingClientRect();
      return (
        frame.width > 0 &&
        frame.width <= 801 &&
        Math.abs(frame.width / frame.height - 936 / 432) < 0.01 &&
        Math.abs(frame.width - navigation.width) <= 1 &&
        Math.abs(frame.bottom - navigation.top) <= 1
      );
    }),
  );
  await size(860, 640);
  check(
    'landscape preview shrinks with the window',
    await phonePage
      .locator('.phone-frame')
      .evaluate((frame, wide) => frame.getBoundingClientRect().width < wide, frameWidth),
  );
  check('no renderer exceptions', errors.length === 0);
  check('source frozen during verification', JSON.stringify(source) === JSON.stringify(await fingerprint()));
  if (process.env.KAKA_UI_EXE) {
    await verifyPackagedFiles(path.join(path.dirname(process.env.KAKA_UI_EXE), 'resources/app'));
    check('packaged renderer matches the verified build', true);
  }
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        scope: 'Isolated Electron UI and IPC fixtures; no physical phone or model execution',
        language,
        source,
        checks,
        captures,
        errors,
        checkedAt: new Date().toISOString(),
        calls: (await fixture()).calls.map(({ method }) => method),
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ language, passed: checks.length, screenshots: captures.length, errors }));
} finally {
  await app.close();
}
