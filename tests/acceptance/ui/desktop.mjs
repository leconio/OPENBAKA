import { verificationFiles, verifyPackagedFiles } from '../../../scripts/lib/layout.mjs';
import { t, setLocale } from '../../../packages/i18n/src/index.mjs';
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { verifyManualGestures } from './helpers/manual-gestures.mjs';
import { verifySkillsUI } from './helpers/skills.mjs';
import { verifyModelsUI } from './helpers/models.mjs';
import { verifyBrandUI } from './helpers/brand.mjs';
import { verifyWindowChromeUI } from './helpers/window-chrome.mjs';
import { verifyDeviceDetailsUI } from './helpers/device-details.mjs';
import { openTask } from './helpers/open-task.mjs';

const root = process.cwd(),
  dataDir = path.resolve(process.env.KAKA_UI_DATA || '.kaka/ui-acceptance'),
  out = path.resolve(
    process.env.KAKA_UI_OUT ||
      `artifacts/qa/${JSON.parse(await fs.readFile('package.json', 'utf8')).version}/zh-CN`,
  );
const sourceFiles = await verificationFiles();
const fingerprint = async () =>
  Promise.all(
    sourceFiles.map(async (file) => ({
      file,
      sha256: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
    })),
  );
const source = await fingerprint();
// Deterministic model fixture for the phone-arrival and cancellation UI cases.
// Offline conversations may now reach the model; these cases must ask for a
// phone read to exercise waiting, without using the user's configured provider.
const providerRequests = [];
const provider = http.createServer(async (request, response) => {
  try {
    if (request.url === '/v1/models') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'fixture-model', object: 'model' }] }));
      return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body);
    const tool = input.tools?.find((item) => item.function?.name?.endsWith('mobile_list_elements_on_screen'))
      ?.function.name;
    providerRequests.push(tool || 'text');
    const chunk = (delta, finish_reason = null) => ({
      id: 'chatcmpl_ui_fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture-model',
      choices: [{ index: 0, delta, finish_reason }],
    });
    const delta = tool
      ? {
          role: 'assistant',
          tool_calls: [
            { index: 0, id: 'call_ui_fixture', type: 'function', function: { name: tool, arguments: '{}' } },
          ],
        }
      : { role: 'assistant', content: 'UI_FIXTURE_READY' };
    response.setHeader('content-type', 'text/event-stream');
    response.end(
      [chunk(delta), chunk({}, tool ? 'tool_calls' : 'stop'), '[DONE]']
        .map((value) => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n')
        .join(''),
    );
  } catch {
    response.writeHead(400);
    response.end('{}');
  }
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
provider.unref();
if (process.env.KAKA_TEST_SKILLS === '1') {
  const library = path.join(dataDir, 'skills');
  assert.ok(
    dataDir.startsWith(path.resolve('.kaka') + path.sep),
    'Skill UI fixtures must remain under .kaka',
  );
  assert.equal(path.dirname(library), dataDir);
  await fs.rm(library, { recursive: true, force: true });
}
const language = process.env.KAKA_TEST_LANG || 'zh-CN';
setLocale(language);
const launchEnv = { ...process.env, KAKA_DATA_DIR: dataDir };
if (process.env.KAKA_UI_EXE) delete launchEnv.KAKA_NODE;
else launchEnv.KAKA_NODE = process.execPath;
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
await fs.unlink(path.join(dataDir, 'stop')).catch(() => {});
const stamp = new Date().toISOString();
const fixtureImage = {
  serial: 'demo-A',
  capturedAt: stamp,
  mimeType: 'image/png',
  data: (await fs.readFile('dist/apps/desktop/resources/icon.png')).toString('base64'),
};
const demo = (id, title, prompt, result, minutes = 1) => ({
  id,
  sessionId: id,
  title,
  prompt,
  result,
  status: 'completed',
  source: 'desktop',
  createdAt: new Date(Date.now() - minutes * 60000).toISOString(),
  startedAt: new Date(Date.now() - minutes * 60000).toISOString(),
  endedAt: stamp,
  serial: 'demo-A',
  devices: { deviceIds: ['demo-A'] },
  actionCount: 3,
  model: { name: 'Ollama', model: 'deepseek-v4.1-flash:1017-cloud' },
  steps: [
    { name: 'select_phones', status: 'completed', time: stamp, summary: '已按任务匹配工作手机。' },
    { name: 'mobile_list_elements_on_screen', status: 'completed', time: stamp, summary: '已读取系统信息。' },
  ],
  screenshots: [],
  archived: false,
});
const seed = {
  settings: {
    language,
    theme: 'light',
    autoStart: false,
    closeBehavior: 'quit',
    closeChosen: true,
    aliases: { 'demo-A': '工作手机', 'demo-B': '备用手机' },
    adbPath: path.join(dataDir, 'no-device-access.exe'),
  },
  serial: null,
  selectedDevices: [],
  sessions: [],
  onboardingDone: false,
  schedules: [
    {
      id: 'demo-schedule',
      title: language === 'en' ? 'Daily app check-in' : '每日 App 签到',
      app: 'Example',
      packageName: 'com.example.checkin',
      deviceId: 'demo-A',
      deviceName: '工作手机',
      identity: 'fixture',
      prompt: 'Open Example and check in only if needed.',
      repeat: 'daily',
      date: '',
      weekdays: [],
      time: '08:00',
      until: '10:00',
      timeZone: 'Asia/Hong_Kong',
      enabled: false,
      next: null,
      lastDate: null,
      missed: [
        { id: 'demo-miss', status: 'missed', at: Date.parse(stamp) - 86_400_000, deviceName: '工作手机' },
      ],
    },
  ],
  tasks: [
    demo(
      'example-version',
      '查看系统版本',
      '查看手机的 Android 和 One UI 版本。',
      '已查到系统版本：\n\n- **Android 17**\n- **One UI 9.0**',
      2,
    ),
    demo(
      'example-list',
      '整理待办事项',
      '查看今天的待办事项。',
      '今天有 3 项待办：\n\n1. 回复邮件\n2. 整理会议记录\n3. 确认出行时间',
      10,
    ),
  ],
  models: [
    {
      id: 'ollama',
      name: 'Ollama',
      model: 'deepseek-v4.1-flash:1017-cloud',
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      vision: true,
    },
  ],
  selectedModel: 'ollama',
  wechat: { enabled: false },
};
seed.tasks[0].contextScreen = fixtureImage;
await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(seed));
const app = await electron.launch({
  executablePath:
    process.env.KAKA_UI_EXE ||
    process.env.KAKA_ELECTRON_EXE ||
    path.join(root, 'node_modules/electron/dist/electron.exe'),
  args: process.env.KAKA_UI_EXE ? [] : ['.'],
  env: launchEnv,
  timeout: 40000,
});
const checks = [],
  errors = [],
  captures = [];
let page;
const check = (name, condition) => {
  assert.ok(condition, name);
  checks.push(name);
};
const click = async (action) => {
  const target = page.locator(`[data-testid="${action}"]`).first();
  if (!(await target.isVisible())) {
    const disclosure = target.locator('xpath=ancestor::details[1]');
    if (await disclosure.count()) await disclosure.locator(':scope > summary').click();
  }
  await target.click();
  await page.waitForTimeout(100);
};
const state = () => page.evaluate(() => window.kaka.invoke('state'));
const waitFor = async (fn, timeout = 7000) => {
  const end = Date.now() + timeout;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('State timeout');
    await page.waitForTimeout(80);
  }
};
async function shot(name) {
  if (
    [
      'connect-phone',
      'wireless-qr-demo',
      'connection-password',
      'connection-password-saved',
      'connection-compact',
      'connection-minimum',
      'connection-dark',
    ].includes(name)
  )
    await page.locator('.modal-body').evaluate((element) => {
      element.scrollTop = 0;
    });
  if (name.startsWith('skill') || name.startsWith('task-settings'))
    await page.locator('#toast.visible').waitFor({ state: 'hidden', timeout: 7000 });
  await page.waitForTimeout(150);
  const file = path.join(out, name + '.png');
  await page.screenshot({ path: file });
  const metrics = await page.evaluate(() => {
    const settingsSurface = document.querySelector('.main :is(.settings-page, .channel-page)');
    return {
      width: innerWidth,
      height: innerHeight,
      pageOverflow: document.documentElement.scrollWidth > innerWidth,
      mainOverflow:
        document.querySelector('.main')?.scrollWidth > document.querySelector('.main')?.clientWidth,
      phoneOverflow:
        document.querySelector('.phone-pane')?.scrollWidth >
        document.querySelector('.phone-pane')?.clientWidth,
      settingsOverflow: settingsSurface
        ? settingsSurface.scrollWidth > settingsSurface.clientWidth + 1
        : false,
      composer: document.querySelector('.composer-wrap')?.getBoundingClientRect().toJSON(),
      messages: document.querySelector('.messages')?.getBoundingClientRect().toJSON(),
    };
  });
  captures.push({
    name,
    file,
    ...metrics,
    sha256: createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex'),
  });
  check(
    name + ': no horizontal overflow',
    !metrics.pageOverflow && !metrics.mainOverflow && !metrics.phoneOverflow && !metrics.settingsOverflow,
  );
}
async function size(width, height) {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height],
  );
  await page.waitForTimeout(100);
}
try {
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForSelector('.shell', { timeout: 40000 });
  await size(1440, 900);
  check(
    'first launch opens the setup guide without a modal',
    (await page.locator('.onboarding-page').isVisible()) &&
      (await page.locator('#onboarding-title').isVisible()) &&
      (await page.locator('.onboarding-step').count()) === 4 &&
      !(await page.locator('.modal').count()),
  );
  await shot('first-use');
  await page.getByRole('button', { name: t('desktop.onboarding.direct') }).click();
  await page.waitForSelector('#draft', { timeout: 10000 });
  await page.locator('.readiness [data-testid="connectPhone"]').waitFor();
  check(
    'setup can be skipped to task entry',
    (await page.locator('.readiness [data-testid="connectPhone"]').isVisible()) &&
      (await page.locator('#draft').isVisible()) &&
      !(await page.locator('.modal').count()),
  );
  await click('new');
  const interfaceScale = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  check('application launches at fixed 100 percent scale', (await interfaceScale()) === 1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5));
  await page.reload();
  await page.waitForSelector('.shell');
  check('reload resets legacy interface zoom to 100 percent', (await interfaceScale()) === 1);
  for (const key of ['=', '+', '-', '0']) {
    await app.evaluate(({ BrowserWindow }, keyCode) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      contents.sendInputEvent({ type: 'keyDown', keyCode: 'Control' });
      contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: ['control'] });
      contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: ['control'] });
      contents.sendInputEvent({ type: 'keyUp', keyCode: 'Control' });
    }, key);
  }
  await page.waitForTimeout(100);
  check('former interface zoom shortcuts have no effect', (await interfaceScale()) === 1);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({
      type: 'mouseWheel',
      x: 300,
      y: 300,
      deltaY: -120,
      modifiers: ['control'],
    }),
  );
  await page.waitForTimeout(100);
  check('control wheel does not zoom the interface', (await interfaceScale()) === 1);
  await page.keyboard.up('Control');
  const scaleSession = await page.context().newCDPSession(page);
  await scaleSession.send('Input.synthesizePinchGesture', { x: 300, y: 300, scaleFactor: 1.5 });
  check(
    'pinch leaves visual scale at 100 percent',
    (await page.evaluate(() => visualViewport.scale)) === 1 && (await interfaceScale()) === 1,
  );
  await scaleSession.detach();
  check(
    'removed zoom API is unavailable',
    await page.evaluate(() =>
      window.kaka.invoke('app.zoom', { value: 1.5 }).then(
        () => false,
        () => true,
      ),
    ),
  );
  check(
    'View menu contains only panel controls',
    await app.evaluate(
      ({ Menu }, label) =>
        Menu.getApplicationMenu().items.find((item) => item.label === label).submenu.items.length === 2,
      t('desktop.view'),
    ),
  );
  check('phone pane defaults closed', (await page.locator('.phone-pane').count()) === 0);
  await shot('desktop');
  check(
    'sidebar has one conversation history entry and no search shortcut',
    (await page.locator('.sidebar [data-testid="nav:history"]').count()) === 1 &&
      (await page.locator('.sidebar [data-testid="searchTasks"]').count()) === 0,
  );
  check(
    'SKILL channels and schedules are always-visible top-level navigation',
    (await page.locator('.nav > [data-testid="nav:skills"]').innerText()) === 'SKILL' &&
      (await page.locator('.nav > [data-testid="nav:channels"]').innerText()) === t('common.channels') &&
      (await page.locator('.nav > [data-testid="nav:schedules"]').innerText()) ===
        t('common.scheduledTasks') &&
      (await page.locator('.side-more,.nav details').count()) === 0,
  );
  check(
    'automation creation remains conversation-only',
    (await page.locator('[data-testid="scheduleDraft"]').count()) === 0,
  );
  const beforeScheduleNavigation = (await state()).tasks.length;
  await click('nav:schedules');
  check(
    'schedule navigation opens management without starting a task',
    (await page.locator('.schedule-page h1').innerText()) === t('common.scheduledTasks') &&
      (await state()).tasks.length === beforeScheduleNavigation,
  );
  await click('new');
  await page
    .locator('#draft')
    .fill(
      language === 'en' ? 'Every day at 8 AM, open Example and check in' : '每天早上 8 点打开 Example 签到',
    );
  await page.locator('#draft').press('Enter');
  await page.locator('#schedule-form').waitFor({ timeout: 7000 });
  await waitFor(() =>
    page.locator('#schedule-prompt').evaluate((prompt) => document.activeElement === prompt),
  );
  check(
    'the schedule dialog preserves focus after selecting the prompt field',
    await page
      .locator('#schedule-prompt')
      .evaluate(
        (prompt) =>
          new Promise((resolve) => setTimeout(() => resolve(document.activeElement === prompt), 50)),
      ),
  );
  check(
    'trial requires explicit activation and creating a schedule needs a phone',
    (await page.locator('[data-testid="schedule:trial"]').getAttribute('type')) === 'button' &&
      (await page.locator('[data-testid="schedule:trial"]').isDisabled()) &&
      (await page.locator('[form="schedule-form"][data-mode="enable"]').isDisabled()) &&
      (await page.locator('#schedule-phone-hint').isVisible()),
  );
  check(
    'conversation schedule intent prefills time, app and cadence without a phone task',
    (await page.locator('#schedule-time').inputValue()) === '08:00' &&
      (await page.locator('#schedule-app').inputValue()) === 'Example' &&
      (await page.locator('#schedule-repeat').inputValue()) === 'daily' &&
      (await state()).tasks.length === 2,
  );
  check(
    'conversation schedule intent prefills the localized title from the app',
    (await page.locator('#schedule-title').inputValue()) ===
      t('desktop.schedules.checkIn', { p0: 'Example' }),
  );
  await shot('schedule-editor');
  await size(860, 640);
  await shot('schedule-editor-compact');
  check(
    'schedule form fits the minimum window',
    await page
      .locator('.schedule-editor .modal-body')
      .evaluate((body) => body.scrollWidth <= body.clientWidth),
  );
  await size(1440, 900);
  await page.locator('#schedule-repeat').selectOption('weekly');
  check('weekly schedule reveals weekday selection', await page.locator('#schedule-weekdays').isVisible());
  await page.locator('#schedule-repeat').selectOption('once');
  check(
    'one-time schedule requires a date',
    (await page.locator('#schedule-date').isVisible()) &&
      (await page.locator('#schedule-date').getAttribute('required')) !== null,
  );
  await page.keyboard.press('Escape');
  await page.locator('#draft').fill(language === 'en' ? 'Show my automations' : '查看自动任务');
  await page.locator('#draft').press('Enter');
  await page.locator('.schedule-page').waitFor();
  check(
    'the conversation opens schedule management without creating a phone task or a creation button',
    (await page.locator('[data-testid="schedule:new"]').count()) === 0 &&
      (await state()).tasks.length === 2 &&
      (await page.evaluate(() => localStorage.getItem('page'))) === 'schedules',
  );
  await page.locator('.schedule-runs summary').click();
  check(
    'missed occurrence appears in run history',
    (await page.locator('.schedule-run strong').textContent()) === t('desktop.schedules.missed'),
  );
  await click('schedule:edit');
  await size(860, 640);
  await page.locator('#schedule-until').fill('07:00');
  await page.locator('[form="schedule-form"][data-mode="edit"]').click();
  const scheduleError = page.locator('.schedule-save-error');
  await scheduleError.waitFor({ state: 'visible', timeout: 7000 });
  check(
    'a failed compact save focuses and reveals the reason without discarding the form',
    (await scheduleError.evaluate((el) => {
      const error = el.getBoundingClientRect();
      const body = el.parentElement.getBoundingClientRect();
      return document.activeElement === el && error.top >= body.top && error.bottom <= body.bottom;
    })) && (await page.locator('#schedule-until').inputValue()) === '07:00',
  );
  await shot('schedule-editor-error');
  await page.locator('#schedule-until').fill('11:00');
  await page.locator('#schedule-title').press('Enter');
  await waitFor(async () => (await state()).schedules[0].until === '11:00');
  check('keyboard save edits the schedule without running it', (await state()).tasks.length === 2);
  await size(1440, 900);
  await click('schedule:enable');
  await waitFor(async () => !!(await state()).schedules[0].next);
  await shot('scheduled-tasks');
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await size(860, 640);
  await shot('scheduled-tasks-dark');
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await size(1440, 900);
  await click('schedule:enable');
  await waitFor(async () => !(await state()).schedules[0].enabled);
  await click('schedule:edit');
  await page.locator('#schedule-trigger').selectOption('event');
  await page.locator('#schedule-event-kind').selectOption('app-notification');
  check(
    'notification trigger shows an app selector and hides schedule fields',
    (await page.locator('#schedule-event-app').isVisible()) &&
      !(await page.locator('#schedule-time').isVisible()),
  );
  await page.locator('#schedule-event-kind').selectOption('battery-below');
  await page.locator('#schedule-event-threshold').fill('25');
  await page.locator('#schedule-event-wait').fill('12');
  await shot('automation-event-form');
  await page.locator('[form="schedule-form"][data-mode="edit"]').click();
  await waitFor(async () => (await state()).schedules[0].event?.threshold === 25);
  await click('schedule:enable');
  await waitFor(async () => (await state()).schedules[0].eventHealth === 'offline');
  check(
    'enabled event rule listens without a scheduled clock time',
    (await state()).schedules[0].next === null && (await state()).tasks.length === 2,
  );
  await shot('automation-event-waiting');
  await click('schedule:remove');
  await click('modalYes');
  await waitFor(async () => (await state()).schedules.length === 0);
  check('deleting a schedule keeps existing conversations', (await state()).tasks.length === 2);
  await click('new');
  await page
    .locator('#draft')
    .fill(
      language === 'en'
        ? 'When the phone is plugged in, open Example and check in'
        : '手机接上电源后打开 Example 签到',
    );
  await page.locator('#draft').press('Enter');
  await page.locator('#schedule-form').waitFor({ timeout: 7000 });
  check(
    'conversation event intent opens a confirmation form without running a phone task',
    (await page.locator('#schedule-trigger').inputValue()) === 'event' &&
      (await page.locator('#schedule-event-kind').inputValue()) === 'power-on' &&
      (await page.locator('#schedule-app').inputValue()) === 'Example' &&
      (await state()).tasks.length === 2,
  );
  await page.keyboard.press('Escape');
  await page.locator('#draft').fill(language === 'en' ? 'Create a phone event task' : '创建触发任务');
  await page.locator('#draft').press('Enter');
  await page.locator('#schedule-form').waitFor();
  check(
    'an explicit event request exposes all triggers with no default event',
    (await page.locator('#schedule-trigger').inputValue()) === 'event' &&
      (await page.locator('#schedule-event-kind').inputValue()) === '' &&
      (await page.locator('#schedule-event-kind optgroup option').count()) === 21,
  );
  await page.keyboard.press('Escape');
  check(
    'canceling a confirmation preserves the conversation draft and creates nothing',
    (await page.locator('#draft').inputValue()) ===
      (language === 'en' ? 'Create a phone event task' : '创建触发任务') &&
      (await state()).schedules.length === 0 &&
      (await state()).tasks.length === 2,
  );
  await page.locator('#draft').fill(language === 'en' ? 'Create a scheduled task' : '创建定时任务');
  await page.locator('#draft').press('Enter');
  await page.locator('#schedule-form').waitFor();
  check(
    'an explicit schedule request waits for a time rather than guessing one',
    (await page.locator('#schedule-trigger').inputValue()) === 'time' &&
      (await page.locator('#schedule-time').inputValue()) === '',
  );
  await page.keyboard.press('Escape');
  await page
    .locator('#draft')
    .fill(
      language === 'en'
        ? 'When com.example.signal enters the foreground, open com.example.checkin and check in'
        : '当 com.example.signal 进入前台时，打开 com.example.checkin 签到',
    );
  await page.locator('#draft').press('Enter');
  await page.locator('#schedule-form').waitFor();
  check(
    'a foreground event can watch one package and act in another',
    (await page.locator('#schedule-trigger').inputValue()) === 'event' &&
      (await page.locator('#schedule-event-kind').inputValue()) === 'app-enter' &&
      (await page.locator('#schedule-event-app').inputValue()) === 'com.example.signal' &&
      (await page.locator('#schedule-app').inputValue()) === 'com.example.checkin',
  );
  await page.keyboard.press('Escape');
  await page.locator('#draft').fill('无手机等待验证');
  await page.locator('#draft').dispatchEvent('compositionstart');
  await page.locator('#draft').press('Enter');
  check('IME confirmation does not send', (await state()).tasks.length === 2);
  await page.locator('#draft').dispatchEvent('compositionend');
  await page.locator('#draft').press('Shift+Enter');
  check('Shift+Enter inserts a newline', (await page.locator('#draft').inputValue()).includes('\n'));
  await page.locator('#draft').press('Enter');
  // A cold local DSH process needs longer than a normal UI transition.
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device', 45000);
  let current = (await state()).tasks[0];
  check('Enter submits without phone selection', current.prompt === '无手机等待验证');
  check(
    'a phone-dependent action starts the model and waits for connection',
    (await state()).service.status === 'ready' &&
      providerRequests.some((name) => name.endsWith('mobile_list_elements_on_screen')),
  );
  await shot('waiting-device');
  await click('stop');
  await waitFor(async () => (await state()).tasks[0]?.status === 'canceled');
  check('cancel clears the waiting question', !(await state()).tasks[0].question);
  await page.locator('#draft').fill('继续这个任务');
  await page.locator('#draft').press('Enter');
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device');
  check('follow-up shares the session', (await state()).tasks[0].sessionId === current.sessionId);
  await waitFor(async () => (await page.locator('.message.user').count()) === 2);
  check('conversation retains previous turn', (await page.locator('.message.user').count()) === 2);
  await click('stop');
  await click('new');
  await page.locator('#draft').fill('<img src=x onerror="window.uiXss=1">');
  await page.locator('#draft').press('Enter');
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device');
  check(
    'user text is escaped',
    (await page.locator('.user-message img').count()) === 0 && !(await page.evaluate(() => window.uiXss)),
  );
  await click('stop');
  await waitFor(async () => (await state()).tasks[0]?.status === 'canceled');
  await page.evaluate(() => window.kaka.invoke('service.stop'));
  for (const t of (await state()).tasks.filter((t) => !t.id.startsWith('example-')))
    await page.evaluate((id) => window.kaka.invoke('task.archive', { id }), t.id);
  await page.waitForTimeout(100);
  await click('nav:history');
  await app.evaluate(({ Menu }) => {
    const search = Menu.getApplicationMenu()
      .items.flatMap((menu) => menu.submenu?.items || [])
      .find((item) => /(?:Ctrl|Control)\+F$/i.test(item.accelerator || ''));
    if (!search) throw Error('Conversation search accelerator is missing');
    search.click();
  });
  await waitFor(() => page.locator('#history-search').evaluate((input) => document.activeElement === input));
  check('native search accelerator focuses the history search field', true);
  await page.locator('#history-search').fill('查看系统版本');
  check('history search filters tasks', (await page.locator('.history-row').count()) === 1);
  await shot('history');
  await page.locator('.history-main').first().click();
  await page.waitForTimeout(100);
  check(
    'answer renders Markdown',
    (await page.locator('.answer-body strong').first().textContent()) === 'Android 17',
  );
  check(
    'tool details start collapsed',
    !(await page
      .locator('.steps')
      .first()
      .evaluate((el) => el.open)),
  );
  await shot('result');
  await page.locator('.steps summary').first().click();
  await page.evaluate(() => window.kaka.invoke('draft.save', { text: '' }));
  await page.waitForTimeout(100);
  check(
    'expanded steps survive state updates',
    await page
      .locator('.steps')
      .first()
      .evaluate((el) => el.open),
  );
  await page.locator('.steps summary').first().click();
  await click('viewContext');
  await shot('context-view');
  const contextExport = path.join(out, 'saved-context.png');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, contextExport);
  await click('saveContext');
  check(
    'context image viewer saves the intended input image',
    (await fs.readFile(contextExport)).toString('base64') === fixtureImage.data,
  );
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send('action', { name: 'showPhone' }),
  );
  await page.waitForSelector('.phone-pane');
  check('phone drawer opens on request', (await page.locator('.phone-pane').count()) === 1);
  await shot('phone-drawer');
  await click('phone');
  await click('nav:devices');
  await shot('devices-empty');
  const qrState = await state();
  const qr = (await import('qrcode')).default;
  const connectionState = {
    ...qrState,
    devices: [
      { serial: 'demo-A', state: 'device', model: 'Galaxy 演示手机', transport: 'USB' },
      { serial: 'demo-B', state: 'device', model: 'Android · Backup', transport: 'Wi-Fi' },
    ],
    deviceUnlocks: {},
  };
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, { base, image, fallbackPhone, picture }) => {
      const original = ipcMain._invokeHandlers.get('command');
      const f = (globalThis.connectionFixture = {
        original,
        saved: [],
        starts: 0,
        retries: 0,
        paired: [],
        fail: false,
        state: { ...base, devices: [], deviceUnlocks: {} },
      });
      f.push = () => BrowserWindow.getAllWindows()[0].webContents.send('state', f.state);
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args = {}) => {
        if (method === 'device.refresh') {
          f.push();
          return f.state.devices;
        }
        if (method === 'device.qr.start') {
          f.starts++;
          f.state.wireless = {
            id: args.id,
            status: 'waiting_scan',
            qr: image,
            expiresAt: Date.now() + 120000,
          };
          f.push();
          return f.state.wireless;
        }
        if (method === 'device.qr.cancel') return {};
        if (method === 'device.qr.retry') {
          f.retries++;
          f.state.wireless = { ...f.state.wireless, id: args.id, status: 'paired', error: null };
          f.push();
          return f.state.wireless;
        }
        if (method === 'device.pair') {
          f.paired.push({ port: args.port, codeLength: args.code.length });
          return { paired: true };
        }
        if (method === 'device.connect' && args.confirmTarget) {
          const phone = {
            serial: args.host + ':' + args.port,
            state: 'device',
            model: 'Galaxy S25 · Demo',
            transport: 'Wi-Fi',
          };
          f.state.devices = [fallbackPhone, phone];
          f.push();
          return { serial: phone.serial };
        }
        if (method === 'screen.mirror.start') {
          f.viewSerial = args.serial;
          throw Error('Use a still frame for this fixture');
        }
        if (method === 'screen.mirror.stop') return true;
        if (method === 'screen.preview')
          return { ...picture, serial: args.serial, capturedAt: new Date().toISOString() };
        if (method === 'device.unlock.save') {
          if (f.fail) throw Error('Synthetic persistence failure');
          f.saved.push({
            serial: args.serial,
            mode: args.mode,
            kind: args.kind,
            hasPassword: !!args.password,
          });
          return {};
        }
        return original(event, method, args);
      });
      f.push();
    },
    {
      base: qrState,
      image: await qr.toDataURL('Design fixture only'),
      fallbackPhone: connectionState.devices[1],
      picture: fixtureImage,
    },
  );
  const pushConnection = async (patch) => {
    await app.evaluate(({}, patch) => {
      const f = globalThis.connectionFixture;
      f.state = { ...f.state, ...patch };
      f.push();
    }, patch);
    await page.waitForTimeout(120);
  };
  const wireless = () => app.evaluate(() => globalThis.connectionFixture.state.wireless);
  const reviewShot = async (name) => {
    const reviewDir = process.env.KAKA_CONNECTION_REVIEW_OUT;
    if (!reviewDir) return;
    await fs.mkdir(reviewDir, { recursive: true });
    await page
      .locator('.connectionGuide')
      .screenshot({ path: path.join(reviewDir, name + '.png'), scale: 'css' });
  };
  const finishConnection = page.locator('[data-testid="connectionDone"]');
  await click('connectPhone');
  await shot('connect-phone');
  await reviewShot('01-usb-setup');
  check(
    'USB is selected and the setup instructions are visible from the start',
    (await page.locator('#connection-steps').isVisible()) &&
      (await page.locator('[name="connection-method"][value="usb"]').isChecked()) &&
      !(await finishConnection.count()),
  );
  check(
    'the initial focus is the selected connection method and unlock is deferred',
    (await page
      .locator('[name="connection-method"]:checked')
      .evaluate((input) => input === document.activeElement)) &&
      !(await page.locator('#connection-lock').isVisible()),
  );
  await page.locator('#connection-brand').selectOption('samsung');
  check(
    'Samsung developer path is provided in the same dialog',
    (await page.locator('#connection-steps').textContent()).includes(
      t('desktop.connection.settingsPhoneSoftware'),
    ),
  );
  const [phoneA, phoneB] = connectionState.devices;
  await pushConnection({ devices: [{ ...phoneA, state: 'unauthorized' }, phoneB] });
  check(
    'a ready phone does not complete an unrelated USB authorization',
    (await page.locator('#connection-status').textContent()).includes(
      t('desktop.connection.waitingPermission', { p0: '工作手机' }),
    ) && !(await finishConnection.count()),
  );
  await reviewShot('02-usb-authorization');
  await pushConnection({ devices: [{ ...phoneA, state: 'offline' }, phoneB] });
  check(
    'a detected offline phone has its own message and a recovery button',
    (await page.locator('#connection-status').textContent()).includes(
      t('desktop.connection.phoneUnavailable', { p0: '工作手机' }),
    ) && (await page.locator('[data-testid="connect:detect"]').isEnabled()),
  );
  await page.locator('[name="connection-method"][value="wireless"]').check();
  await page.locator('#wireless-qr img').waitFor();
  await size(860, 640);
  await shot('wireless-qr-demo');
  await reviewShot('03-qr-scan');
  check(
    'QR and phone instructions fit together in the compact dialog',
    await page.evaluate(() => {
      const body = document.querySelector('.connectionGuide .modal-body');
      const bounds = body.getBoundingClientRect();
      const code = document.querySelector('#wireless-qr img').getBoundingClientRect();
      const steps = document.querySelector('#connection-qr-setup ol').getBoundingClientRect();
      return (
        body.scrollHeight <= body.clientHeight + 1 &&
        code.right < steps.left &&
        code.bottom < bounds.bottom &&
        steps.bottom < bounds.bottom
      );
    }),
  );
  const scanning = await wireless();
  await pushConnection({ wireless: { id: 'earlier-wizard', status: 'connected', serial: 'demo-B' } });
  check('an old QR session cannot complete a new one', !(await finishConnection.count()));
  await pushConnection({ wireless: { ...scanning, status: 'paired', paired: true, host: '192.0.2.10' } });
  check(
    'paired has its own status and removes the QR code',
    (await page.locator('#connection-status').textContent()).includes(
      t('desktop.connection.pairedWaitingConnect'),
    ) &&
      !(await page.locator('#wireless-qr img').count()) &&
      !(await finishConnection.count()),
  );
  const pairedFailure = { ...(await wireless()), status: 'failed' };
  await pushConnection({ wireless: pairedFailure });
  check(
    'paired recovery names wireless connection and groups the two recovery actions',
    (await page.locator('#connection-wireless-label').textContent()) ===
      t('desktop.connection.wirelessConnection') &&
      (await page.locator('.modal-footer [data-testid="connect:address"]').isVisible()) &&
      (await page.locator('.modal-footer [data-testid="connect:retry"]').textContent()) ===
        t('common.reconnect'),
  );
  await reviewShot('04-paired-recovery');
  await click('connect:retry');
  check(
    'retry after pairing keeps the same QR session without starting another',
    await app.evaluate(() => {
      const f = globalThis.connectionFixture;
      return f.retries === 1 && f.starts === 1 && f.state.wireless.status === 'paired';
    }),
  );
  await pushConnection({ wireless: pairedFailure });
  await click('connect:address');
  check(
    'paired recovery opens only the connection port and prefills the paired host',
    (await page.locator('#wireless-port').isVisible()) &&
      (await page.locator('#connection-paired-host').inputValue()) === '192.0.2.10' &&
      !(await page.locator('#wireless-code').isVisible()),
  );
  await click('connect:wireless');
  await pushConnection({ wireless: { ...(await wireless()), status: 'expired' } });
  check(
    'an expired QR code is removed and Refresh becomes the main action',
    !(await page.locator('#wireless-qr img').count()) &&
      (await page.locator('.modal-footer .primary[data-testid="connect:qr"]').isEnabled()),
  );
  await click('connect:qr');
  await click('connect:manual');
  await shot('connection-pairing-code');
  await reviewShot('05-manual-pairing');
  check(
    'manual pairing replaces the QR area and shows only pairing inputs',
    !(await page.locator('#wireless-qr img').count()) &&
      (await page.locator('#wireless-code').isVisible()) &&
      !(await page.locator('#wireless-port').isVisible()),
  );
  check(
    'manual pairing waits for the required fields and shows sample formats',
    (await page.locator('[data-testid="connect:submit"]').isDisabled()) &&
      !!(await page.locator('#wireless-pair-port').getAttribute('placeholder')) &&
      !!(await page.locator('#wireless-code').getAttribute('placeholder')),
  );
  await page.locator('#wireless-host').fill('192.0.2.10');
  await page.locator('#wireless-pair-port').fill('37001');
  await page.locator('#wireless-code').fill('00000');
  await click('connect:submit');
  check(
    'invalid manual details show a local error and focus the field',
    (await page.locator('#connection-form-error').textContent()).includes(
      t('desktop.connection.enterSixDigit'),
    ) && (await page.locator('#wireless-code').getAttribute('aria-invalid')) === 'true',
  );
  await page.locator('#wireless-code').fill('000000');
  await page.locator('#wireless-code').press('Enter');
  await page.locator('#wireless-port').waitFor({ timeout: 7000 });
  check(
    'manual connection requests the second port only after pairing and clears the code',
    (await page.locator('#wireless-code').inputValue()) === '' &&
      !(await page.locator('#wireless-pair-port').isVisible()) &&
      (await page.locator('#wireless-port').inputValue()) === '',
  );
  await page.locator('#wireless-port').fill('37002');
  await click('connect:submit');
  await finishConnection.waitFor();
  check(
    'manual connection shows only the confirmed phone and a view action',
    (await page.locator('#connection-phone-name').textContent()) === 'Galaxy S25 · Demo' &&
      (await page.locator('[data-testid="connectionView"]').isVisible()) &&
      !(await page.locator('#connection-methods').isVisible()),
  );
  await reviewShot('06-connected');
  await click('connectionView');
  await page.locator('#phone-image').waitFor({ timeout: 7000 });
  check(
    'view this phone opens the just-connected target instead of another online phone',
    (await app.evaluate(() => globalThis.connectionFixture.viewSerial)) === '192.0.2.10:37002',
  );
  await click('nav:devices');
  await pushConnection(connectionState);
  await click('connectPhone');
  check('pre-existing online phones require explicit selection', !(await finishConnection.count()));
  await page.locator('#connection-existing > summary').click();
  await page.locator('[data-testid="connect:select"][data-serial="demo-A"]').click();
  check(
    'an explicitly selected authorized phone is ready without configuring auto unlock',
    (await page.locator('#connection-status').textContent()).includes(
      t('desktop.connection.phoneConnectedSend'),
    ) &&
      !(await page.locator('#connection-steps').isVisible()) &&
      (await page.locator('#connection-password').isVisible()) &&
      (await page.locator('[name="connection-unlock-mode"]').count()) === 0,
  );
  await size(1440, 900);
  await shot('connection-ready');
  await page.locator('#connection-password').fill('739254');
  check(
    'English lock-kind choices remain complete at fixed 100 percent',
    language !== 'en' ||
      (await page.locator('#connection-lock-kind option').allTextContents()).join('|') === 'PIN|Password',
  );
  check(
    'new password is masked by default',
    (await page.locator('#connection-password').getAttribute('type')) === 'password',
  );
  await click('connect:reveal');
  check(
    'only a newly entered password can be revealed',
    (await page.locator('#connection-password').getAttribute('type')) === 'text',
  );
  await click('connect:reveal');
  await shot('connection-password');
  await click('connect:save');
  check(
    'successful save clears and masks the input',
    (await page.locator('#connection-password').inputValue()) === '' &&
      (await page.locator('#connection-password').getAttribute('type')) === 'password',
  );
  check(
    'password settings bind only the chosen phone',
    await app.evaluate(() => globalThis.connectionFixture.saved[0].serial === 'demo-A'),
  );
  await app.evaluate(
    ({ BrowserWindow }, s) =>
      BrowserWindow.getAllWindows()[0].webContents.send('state', {
        ...s,
        deviceUnlocks: { 'demo-A': { mode: 'automatic', kind: 'pin', hasPassword: true, blocked: false } },
      }),
    connectionState,
  );
  await page.locator('#connection-password').fill('846291');
  await app.evaluate(() => {
    globalThis.connectionFixture.fail = true;
  });
  await click('connect:save');
  check(
    'failed persistence keeps the typed password for retry',
    (await page.locator('#connection-password').inputValue()) === '846291' &&
      (await page.locator('#connection-lock-status').textContent()).includes(
        t('common.unlockSettingsWerent'),
      ) &&
      !(await page.locator('[role="dialog"]').textContent()).includes('Error invoking remote method') &&
      !(await page.locator('[role="dialog"]').textContent()).includes('Synthetic persistence failure'),
  );
  check(
    'failed save offers an enabled localized retry action',
    (await page.locator('[data-testid="connect:save"]').isEnabled()) &&
      (await page.locator('[data-testid="connect:save"]').textContent()) ===
        t('desktop.connection.retrySaving'),
  );
  await shot('connection-save-error');
  await app.evaluate(() => {
    globalThis.connectionFixture.fail = false;
  });
  await click('connect:save');
  check(
    'retry clears the password and reports a successful save',
    (await page.locator('#connection-password').inputValue()) === '' &&
      (await page.locator('#connection-lock-status').textContent()) ===
        t('desktop.connection.automaticUnlockSaved'),
  );
  await shot('connection-password-saved');
  await page.keyboard.press('Escape');
  await click('connectPhone');
  await page.locator('#connection-existing > summary').click();
  await page.locator('[data-testid="connect:select"][data-serial="demo-B"]').click();
  check(
    'switching phones does not carry another phone password',
    (await page.locator('#connection-password').inputValue()) === '' &&
      (await page.locator('#connection-password').isVisible()),
  );
  await size(1080, 720);
  await shot('connection-compact');
  await size(860, 640);
  await shot('connection-minimum');
  await app.evaluate(
    ({ BrowserWindow }, s) =>
      BrowserWindow.getAllWindows()[0].webContents.send('state', {
        ...s,
        settings: { ...s.settings, theme: 'dark' },
      }),
    connectionState,
  );
  await shot('connection-dark');
  await page.locator('#connection-password').scrollIntoViewIfNeeded();
  await shot('connection-minimum-password');
  check(
    'minimum-window password fields and fixed footer remain reachable',
    (await page.locator('#connection-password').isVisible()) &&
      (await page.locator('.modal-footer [data-testid="connectionDone"]').isVisible()),
  );
  await size(1440, 900);
  await app.evaluate(({ ipcMain }) => {
    const f = globalThis.connectionFixture;
    ipcMain.removeHandler('command');
    ipcMain.handle('command', f.original);
    delete globalThis.connectionFixture;
  });
  await app.evaluate(
    ({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('state', s),
    qrState,
  );
  await page.keyboard.press('Escape');
  check('Escape closes dialogs', (await page.locator('[role="dialog"]').count()) === 0);
  await click('nav:channels');
  await shot('channels');
  await click('nav:wechat');
  await shot('wechat');
  check(
    'WeChat help label stays inside its own button',
    await page.getByRole('button', { name: t('desktop.wechatHelp'), exact: true }).evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const label = button.querySelector('span');
      if (!label) return false;
      const range = document.createRange();
      range.selectNodeContents(label);
      return [...range.getClientRects()].every(
        (rect) => rect.left >= bounds.left && rect.right <= bounds.right,
      );
    }),
  );
  check(
    'WeChat breadcrumb has no workbench suffix',
    !(await page
      .locator('.window-heading')
      .innerText()
      .then((text) => text.includes(t('desktop.workspace')))),
  );
  await click('wechatHelp');
  check(
    'WeChat help opens the inline help page at the WeChat topic',
    (await page.locator('.settings-nav [data-testid="settings:help"]').getAttribute('aria-current')) ===
      'page' &&
      (await page.locator('#help-topic-wechat').evaluate((el) => document.activeElement === el)) &&
      (await page.locator('.modal').count()) === 0,
  );
  if (process.platform === 'win32') {
    await page.locator('[data-window-action="windowBack"]').click();
    await page.locator('[data-testid="wechatHelp"]').waitFor();
    check(
      'back from contextual help restores the WeChat page',
      await page.locator('.channel-page').isVisible(),
    );
  }
  await click('nav:settings');
  check(
    'general settings omits interface scaling control',
    (await page.locator('#setting-zoom').count()) === 0,
  );
  await click('settings:general');
  check(
    'settings navigation is a flat list of seven direct categories',
    (await page.locator('.settings-nav > button').count()) === 7 &&
      (await page
        .locator('.settings-nav details,.settings-nav > h2,.settings-section-picker optgroup')
        .count()) === 0 &&
      (await page.locator('.settings-nav > button > svg').count()) === 7,
  );
  check(
    'general settings omits duplicate service controls and layout tools',
    (await page.locator('#setting-start-service,[data-testid="resetLayout"],.settings-tools').count()) === 0,
  );
  check(
    'preference dividers meet the rounded group outline',
    await page.locator('.settings-content > .settings-group').evaluateAll((groups) =>
      groups.every((group) => {
        const outer = group.getBoundingClientRect();
        const style = getComputedStyle(group);
        const left = outer.left + parseFloat(style.borderLeftWidth);
        const right = outer.right - parseFloat(style.borderRightWidth);
        return [...group.querySelectorAll(':scope > .setting-row')].every((row) => {
          const box = row.getBoundingClientRect();
          return Math.abs(box.left - left) < 1 && Math.abs(box.right - right) < 1;
        });
      }),
    ),
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { autoStart: true }));
  const before = (await state()).settings.notifications;
  await page.locator('label[for="setting-notifications"]').click();
  await waitFor(async () => (await state()).settings.notifications !== before);
  check('general settings save immediately', true);
  check(
    'editing general settings preserves the hidden runtime startup preference',
    (await state()).settings.autoStart === true,
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { autoStart: false }));
  await shot('settings');
  const storedContent = JSON.stringify((await state()).tasks.map((t) => [t.prompt, t.result]));
  const serviceBeforeLanguageChange = (await state()).service.status;
  const alternate = language === 'en' ? 'zh-CN' : 'en';
  await page.locator('#setting-language').selectOption(alternate);
  await waitFor(async () => (await page.locator('html').getAttribute('lang')) === alternate);
  check('language switches immediately', (await state()).settings.language === alternate);
  await page.reload();
  await page.waitForSelector('.shell');
  check(
    'language persists after renderer reload',
    (await page.locator('html').getAttribute('lang')) === alternate &&
      (await page.locator('#setting-language').inputValue()) === alternate,
  );
  check(
    'language changes preserve original task content',
    JSON.stringify((await state()).tasks.map((t) => [t.prompt, t.result])) === storedContent,
  );
  await page.locator('#setting-language').selectOption(language);
  await waitFor(async () => (await page.locator('html').getAttribute('lang')) === language);
  check(
    'language can switch back while preserving service status',
    (await state()).service.status === serviceBeforeLanguageChange,
  );
  await size(1080, 720);
  await shot('scale-general-compact');
  await size(860, 640);
  await shot('scale-general-minimum');
  await page.locator('#setting-theme').selectOption('dark');
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await shot('scale-general-dark');
  await page.locator('#setting-theme').selectOption('light');
  await page.waitForFunction(() => document.body.dataset.theme === 'light');
  await size(1440, 900);
  check('interface scale stays fixed across themes and window sizes', (await interfaceScale()) === 1);
  await click('settings:data');
  check(
    'screenshot retention is consolidated into Data controls',
    (await page.locator('.settings-content > h1').innerText()) === t('desktop.dataControls'),
  );
  await click('manageArchived');
  check(
    'archived conversation management opens the existing history filter',
    await page.locator('#history-archived').isChecked(),
  );
  await click('nav:settings');
  await click('settings:data');
  check(
    'task settings has no manual save or reset controls',
    (await page.locator('[data-testid="saveTasks"],[data-testid="resetTaskSettings"]').count()) === 0,
  );
  check(
    'task settings omits duplicate takeover help panel',
    (await page.locator('[data-testid="capabilities"],[data-testid="rules"]').count()) === 0,
  );
  check(
    'action and duration limit controls are removed',
    (await page.locator('#setting-steps,#setting-minutes').count()) === 0,
  );
  check('conversation settings omit the queue toggle', (await page.locator('#setting-queue').count()) === 0);
  await page.locator('#setting-screenshots').uncheck();
  await waitFor(async () => (await state()).settings.saveScreenshots === false);
  check('screenshot preference auto-saves without a button', true);
  await page.waitForFunction(() => document.querySelector('#task-settings-status').textContent === '');
  await shot('task-settings');
  const stateFile = path.join(dataDir, 'state.json'),
    backupFile = path.join(dataDir, 'settings-save-backup.json');
  await fs.rename(stateFile, backupFile);
  await fs.mkdir(stateFile);
  try {
    await page.locator('#setting-screenshots').check();
    await page.locator('[data-testid="retryTaskSettings"]').waitFor({ state: 'visible' });
    check(
      'failed persistence is shown rather than claiming saved',
      await page
        .locator('#task-settings-status')
        .getAttribute('class')
        .then((value) => value.includes('error')),
    );
    await shot('task-settings-save-error');
  } finally {
    await fs.rmdir(stateFile);
    await fs.rename(backupFile, stateFile);
  }
  await click('retryTaskSettings');
  await waitFor(
    async () => JSON.parse(await fs.readFile(stateFile, 'utf8')).settings.saveScreenshots === true,
  );
  check('retry writes the actual settings file', true);
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('command');
    globalThis.settingsRace = { original, release: null, held: false, once: true };
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      const race = globalThis.settingsRace;
      if (method === 'settings.save' && args.saveScreenshots === false && race.once) {
        race.once = false;
        race.held = true;
        await new Promise((resolve) => {
          race.release = resolve;
        });
        throw Error('Synthetic delayed save failure');
      }
      return original(event, method, args);
    });
  });
  try {
    await page.locator('#setting-screenshots').uncheck();
    await waitFor(() => app.evaluate(() => globalThis.settingsRace.held));
    await page.locator('#setting-screenshots').check();
    await app.evaluate(() => globalThis.settingsRace.release());
    await waitFor(async () => {
      const saved = JSON.parse(await fs.readFile(stateFile, 'utf8')).settings;
      return saved.saveScreenshots === true;
    });
    check('a newer screenshot preference supersedes a delayed failed save', true);
    await page.waitForFunction(
      (label) => document.querySelector('#task-settings-status').textContent === label,
      '',
    );
    check(
      'queued write recovery does not leave a stuck Saving state',
      !(await page.locator('[data-testid="retryTaskSettings"]').isVisible()),
    );
  } finally {
    await app.evaluate(({ ipcMain }) => {
      const race = globalThis.settingsRace;
      race.release?.();
      ipcMain.removeHandler('command');
      ipcMain.handle('command', race.original);
      delete globalThis.settingsRace;
    });
  }
  await page.locator('#setting-screenshots').uncheck();
  await click('settings:models');
  await waitFor(async () => (await state()).settings.saveScreenshots === false);
  check('navigation flushes edits without a save dialog', (await page.getByRole('dialog').count()) === 0);
  await click('settings:data');
  await page.evaluate(() => localStorage.setItem('section', 'tasks'));
  await page.reload();
  await page.waitForSelector('#setting-screenshots');
  check('autosaved value survives reload', !(await page.locator('#setting-screenshots').isChecked()));
  check(
    'an old Task settings location restores Data controls',
    (await page.locator('.settings-nav [aria-current="page"]').getAttribute('data-testid')) ===
      'settings:data',
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await shot('task-settings-dark');
  await size(1080, 720);
  await shot('task-settings-compact');
  await size(860, 640);
  await shot('task-settings-minimum');
  await size(1440, 900);
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'light');
  await click('settings:models');
  await shot('models');
  await click('addModel');
  await shot('model-dialog');
  const modalEdges = await page.evaluate(() => {
    const title = document.querySelector('#modal-title').getBoundingClientRect(),
      field = document.querySelector('.modal-body .field').getBoundingClientRect(),
      footer = document.querySelector('.modal-footer').getBoundingClientRect();
    return {
      title: title.left,
      field: field.left,
      fieldRight: field.right,
      footerRight:
        footer.right - parseFloat(getComputedStyle(document.querySelector('.modal-footer')).paddingRight),
    };
  });
  check('dialog title and fields share a left edge', Math.abs(modalEdges.title - modalEdges.field) < 1);
  await page.keyboard.press('Escape');
  if (process.env.KAKA_TEST_MODELS === '1')
    await verifyModelsUI({ app, page, dataDir, click, state, check, shot, waitFor, size });
  await click('settings:diagnostics');
  await shot('environment');
  await click('settings:data');
  await shot('data');
  await click('settings:diagnostics');
  await shot('diagnostics');
  await click('settings:about');
  const aboutActionsFit = (stacked) =>
    page.locator('.about-summary, .about-row').evaluateAll((rows, stacked) => {
      const rightEdge = rows[0].querySelector('.about-actions').getBoundingClientRect().right;
      return rows.every((row) => {
        const content = row.firstElementChild.getBoundingClientRect();
        const actions = row.lastElementChild;
        const box = actions.getBoundingClientRect();
        const buttons = [...actions.querySelectorAll('button')].map((button) =>
          button.getBoundingClientRect(),
        );
        return (
          buttons.length > 0 &&
          Math.abs(box.right - rightEdge) <= 1 &&
          Math.abs(Math.max(...buttons.map((button) => button.right)) - box.right) <= 1 &&
          buttons.every((button) => button.left >= box.left - 1 && button.right <= box.right + 1) &&
          row.scrollWidth <= row.clientWidth + 1 &&
          (stacked ? content.bottom <= box.top : content.right <= box.left)
        );
      });
    }, stacked);
  check('About actions align on a common right edge beside their labels', await aboutActionsFit(false));
  await shot('about');
  const originalUpdateState = await page.evaluate(() => window.kaka.invoke('app.updateState'));
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('app-update', {
      status: 'downloading',
      version: '0.5.0',
      progress: 42,
    });
  });
  await page.getByRole('progressbar').waitFor();
  check(
    'About keeps update progress on the left and the disabled action aligned right',
    (await page.getByRole('progressbar').getAttribute('value')) === '42' &&
      (await page.getByTestId('checkUpdates').isDisabled()) &&
      (await aboutActionsFit(false)),
  );
  await app.evaluate(
    ({ BrowserWindow }, update) => BrowserWindow.getAllWindows()[0].webContents.send('app-update', update),
    originalUpdateState,
  );
  await page.getByRole('progressbar').waitFor({ state: 'hidden' });
  const windowsBeforeHelp = app.windows().length;
  await click('help');
  check(
    'About help opens as a selected settings page without a dialog or extra window',
    (await page.locator('.settings-nav [data-testid="settings:help"]').getAttribute('aria-current')) ===
      'page' &&
      (await page.locator('.modal,#app[inert]').count()) === 0 &&
      app.windows().length === windowsBeforeHelp,
  );
  check(
    'help includes current keyboard behavior',
    await page
      .locator('.help-body')
      .innerText()
      .then((t) => t.includes('Shift+Enter')),
  );
  await shot('help');
  await page.locator('#help-search').fill('shift+enter');
  check(
    'help search matches English text without case sensitivity',
    (await page.locator('.help-section:visible').count()) === 1,
  );
  await app.evaluate(
    ({ BrowserWindow }, snapshot) => BrowserWindow.getAllWindows()[0].webContents.send('state', snapshot),
    await state(),
  );
  await waitFor(async () => (await page.locator('#help-search').inputValue()) === 'shift+enter');
  check(
    'help search and its filtered results survive host updates',
    (await page.locator('.help-section:visible').count()) === 1 &&
      (await page.locator('#help-search').evaluate((el) => document.activeElement === el)),
  );
  await page.locator('#help-search').fill('no-matching-help-topic-8173');
  check('help search explains an empty result', await page.locator('#help-empty').isVisible());
  await page.locator('#help-search').fill('');
  check(
    'clearing help search restores all instructions',
    (await page.locator('.help-section:visible').count()) === 7 &&
      !(await page.locator('#help-empty').isVisible()),
  );
  await page.keyboard.press('Escape');
  check('Escape keeps inline help open', await page.locator('#help-search').isVisible());
  if (process.platform === 'win32') {
    await page.locator('[data-window-action="windowBack"]').click();
    await page.locator('[data-testid="copyVersion"]').waitFor();
    check('back from help restores About', await page.locator('.about-logo').isVisible());
    await page.locator('[data-window-action="windowForward"]').click();
    await page.locator('#help-search').waitFor();
    check('forward reopens the inline help page', (await page.locator('.modal').count()) === 0);
  }
  await click('settings:about');
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()
      .items.find((item) => item.id === 'help')
      .submenu.items[0].click();
  });
  await page.locator('#help-search').waitFor();
  check('native menu help uses the inline page', (await page.locator('.modal').count()) === 0);
  for (const [name, topic] of [
    ['deviceHelp', 'device'],
    ['rules', 'rules'],
    ['capabilities', 'capabilities'],
  ]) {
    await app.evaluate(({ BrowserWindow }, name) => {
      BrowserWindow.getAllWindows()[0].webContents.send('action', { name });
    }, name);
    await waitFor(async () =>
      page.locator(`#help-topic-${topic}`).evaluate((el) => document.activeElement === el),
    );
    check(`${name} focuses its topic on the same help page`, (await page.locator('.modal').count()) === 0);
  }
  await size(860, 640);
  await shot('help-minimum');
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark', textScale: 200 }));
  await page.waitForFunction(
    () => document.documentElement.dataset.textScale === '200' && document.body.dataset.theme === 'dark',
  );
  await shot('help-minimum-dark-large-text');
  const settingsPicker = page.getByRole('combobox', { name: t('desktop.settingsSections'), exact: true });
  await settingsPicker.waitFor();
  check(
    'large-text settings navigation exposes all seven categories in one picker',
    (await settingsPicker.locator('option').count()) === 7 && (await settingsPicker.inputValue()) === 'help',
  );
  const docsHome = /^zh/i.test(language) ? 'https://example.com/zh/docs/' : 'https://example.com/docs/';
  await app.evaluate(({ shell }) => {
    globalThis.openedSites = [];
    shell.openExternal = async (url) => {
      globalThis.openedSites.push(url);
    };
  });
  for (const section of ['general', 'models', 'network', 'data', 'diagnostics', 'help', 'about']) {
    if (section === 'help') {
      await page.evaluate(() => {
        const select = document.getElementById('settings-compact-picker');
        const previous = select.value;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'help');
        select._valueTracker?.setValue(previous);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await waitFor(async () => (await app.evaluate(() => globalThis.openedSites.at(-1))) === docsHome);
      check(
        'minimum-window settings help opens the documentation site without leaving the current page',
        (await settingsPicker.inputValue()) === 'diagnostics' &&
          (await page.getByTestId('settings:diagnostics').getAttribute('aria-current')) === 'page',
      );
      continue;
    }
    await settingsPicker.selectOption(section);
    await waitFor(
      async () => (await page.getByTestId(`settings:${section}`).getAttribute('aria-current')) === 'page',
    );
    check(
      `minimum-window 200 percent settings ${section}: page and selected options fit`,
      await page.locator('.settings-page').evaluate((surface) => {
        if (surface.scrollWidth > surface.clientWidth + 1) return false;
        const context = document.createElement('canvas').getContext('2d');
        return [...surface.querySelectorAll('select')].every((select) => {
          if (!select.getClientRects().length || !select.selectedOptions.length) return true;
          const style = getComputedStyle(select);
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const labelWidth = context.measureText(select.selectedOptions[0].label).width;
          return (
            labelWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <=
            select.clientWidth + 2
          );
        });
      }),
    );
    if (section === 'diagnostics') {
      await click('exportDiagnostics');
      check(
        'both diagnostics export options fit inside the dialog at 200 percent text',
        await page.locator('.modal-body').evaluate((body) => {
          const bounds = body.getBoundingClientRect();
          const boxes = [...body.querySelectorAll('input[type="checkbox"]')];
          return (
            boxes.length === 2 &&
            body.scrollWidth <= body.clientWidth + 1 &&
            boxes.every((box) => {
              const rect = box.getBoundingClientRect();
              return rect.left >= bounds.left && rect.right <= bounds.right;
            })
          );
        }),
      );
      await page.keyboard.press('Escape');
    }
    if (section === 'about') {
      check(
        'About actions remain right-aligned below their labels at 200 percent text',
        await aboutActionsFit(true),
      );
      await shot('about-minimum-dark-large-text');
    }
  }
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light', textScale: 100 }));
  await page.waitForFunction(
    () => document.documentElement.dataset.textScale === '100' && document.body.dataset.theme === 'light',
  );
  await size(1440, 900);
  await click('settings:network');
  await page.locator('#setting-proxy-type').selectOption('http');
  await page.locator('#setting-proxy-host').fill('unsaved-help.test');
  await click('settings:help');
  await waitFor(async () => (await app.evaluate(() => globalThis.openedSites.at(-1))) === docsHome);
  check(
    'settings help opens the documentation site and keeps the incomplete draft',
    (await page.locator('.modal').count()) === 0 &&
      (await page.locator('#setting-proxy-host').inputValue()) === 'unsaved-help.test',
  );
  await click('settings:about');
  await click('settings:network');
  check(
    'returning to network settings restores the incomplete draft',
    (await page.locator('#setting-proxy-host').inputValue()) === 'unsaved-help.test',
  );
  await click('discardSettings');
  await click('settings:general');
  await page.locator('#setting-theme').selectOption('dark');
  await waitFor(async () => (await page.locator('body').getAttribute('data-theme')) === 'dark');
  await click('new');
  await shot('dark-desktop');
  await size(1080, 720);
  await shot('compact-dark');
  await click('nav:settings');
  await click('settings:general');
  await page.locator('#setting-theme').selectOption('light');
  await page.waitForTimeout(120);
  await click('new');
  await shot('compact');
  await size(860, 640);
  await shot('minimum-window');
  await click('nav:settings');
  await shot('minimum-settings');
  await size(1440, 900);
  await click('new');
  const actual = await state();
  const demoPhones = ['demo-A', 'demo-B'].map((serial, i) => ({
    serial,
    state: 'device',
    model: i ? '备用手机' : '工作手机',
    transport: i ? 'Wi-Fi' : 'USB',
  }));
  await app.evaluate(({ ipcMain }, frame) => {
    const original = ipcMain._invokeHandlers.get('command');
    ipcMain.removeHandler('command');
    ipcMain.handle('command', (event, method, args) => {
      if (method === 'task.answer' && args?.id === 'example-running') {
        globalThis.__kakaAnswer = args;
        return;
      }
      if (method === 'screen.preview' && ['demo-A', 'demo-B'].includes(args?.serial))
        return { ...frame, serial: args.serial, capturedAt: new Date().toISOString() };
      return original(event, method, args);
    });
  }, fixtureImage);
  const push = async (snapshot) => {
    await app.evaluate(
      ({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].webContents.send('state', s),
      snapshot,
    );
    await page.waitForTimeout(100);
  };
  const running = {
    ...seed.tasks[0],
    id: 'example-running',
    sessionId: 'example-running',
    title: '比较两台手机的系统版本',
    status: 'running',
    acceptingUpdates: true,
    result: '',
    endedAt: null,
    devices: { deviceIds: ['demo-A', 'demo-B'] },
    routingMode: 'auto',
    targetState: 'selected',
    targetReason: '比较两台手机，已匹配全部可用手机。',
    updates: [
      { id: 'update-example', text: '只汇总版本号，不要更改设置。', status: 'read', createdAt: stamp },
    ],
  };
  let snapshot = {
    ...actual,
    devices: demoPhones,
    serial: 'demo-A',
    deviceStatus: { screenOff: true, locked: false },
    tasks: [running, ...actual.tasks],
    service: { ...actual.service, status: 'ready' },
  };
  await push(snapshot);
  await click('nav:devices');
  await shot('devices-demo');
  await page.locator('.phone-card').first().click({ button: 'right' });
  await shot('device-detail-demo');
  await page.keyboard.press('Escape');
  await openTask(page, 'example-running');
  await page.waitForTimeout(100);
  await shot('multi-phone-demo');
  check(
    'an active conversation uses the same Send message control',
    (await page.locator('#send-task').getAttribute('aria-label')) === t('desktop.sendMessage'),
  );
  await size(1080, 720);
  await click('phone');
  await shot('compact-preview-demo');
  for (const [width, height] of [
    [1080, 720],
    [860, 640],
  ]) {
    await size(width, height);
    const edges = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return {
        stop: r('.composer-actions [data-testid="stop"]').right,
        send: r('#send-task').right,
        pane: r('.phone-pane').left,
        conversation: r('.conversation').right,
      };
    });
    check(`${width}: phone pane reserves layout space`, edges.conversation <= edges.pane + 1);
    check(`${width}: Stop and Send remain uncovered`, edges.stop <= edges.pane && edges.send <= edges.pane);
    const stopVisible = () =>
      page.evaluate(() => {
        const stop = document.querySelector('.composer-actions [data-testid="stop"]'),
          r = stop.getBoundingClientRect();
        const composer = document.querySelector('.composer').getBoundingClientRect(),
          header = document.querySelector('#window-bar').getBoundingClientRect();
        return (
          stop.closest('.composer') &&
          r.top >= header.bottom &&
          r.bottom <= composer.bottom &&
          r.left >= 0 &&
          r.right <= innerWidth &&
          document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('button') ===
            stop
        );
      });
    check(`${width}: active Stop is visible in the composer`, await stopVisible());
    await page.locator('.messages').evaluate((el) => {
      el.scrollTop = 0;
    });
    check(`${width}: reading earlier attachments keeps Stop reachable`, await stopVisible());
    await page.locator('#draft').focus();
    for (
      let i = 0;
      i < 4 && !(await page.locator('.composer-stop').evaluate((el) => el === document.activeElement));
      i++
    )
      await page.keyboard.press('Tab');
    check(
      `${width}: keyboard reaches the visible Stop control`,
      await page.locator('.composer-stop').evaluate((el) => document.activeElement === el),
    );
    if (width === 860) await shot('minimum-preview-demo');
  }
  await click('phone');
  await size(1440, 900);
  for (const [status, question, name] of [
    ['waiting_input', '要使用哪个账号？', 'input-request-demo'],
    ['waiting_confirmation', '允许这次操作吗？', 'confirmation-demo'],
    ['waiting_human', '请解锁工作手机，然后继续。', 'takeover-demo'],
  ]) {
    snapshot = {
      ...snapshot,
      tasks: [{ ...running, status, question }, ...actual.tasks],
      manual: status === 'waiting_human',
    };
    await push(snapshot);
    await shot(name);
    check(
      name + ': one actionable state block',
      (await page.locator('.question').count()) === 1 && (await page.locator('.manual-banner').count()) === 0,
    );
    check(name + ': no generic processing answer', (await page.locator('.answer-body').count()) === 0);
    if (status === 'waiting_input') {
      check(
        'the conversation composer is the only answer field',
        (await page.locator('textarea:visible').count()) === 1,
      );
      const editor = page.getByRole('textbox', { name: t('desktop.yourAnswer'), exact: true });
      await editor.fill('使用测试账号');
      await editor.press('Enter');
      await waitFor(async () => !!(await app.evaluate(() => globalThis.__kakaAnswer)));
      const answer = await app.evaluate(() => globalThis.__kakaAnswer);
      check(
        'Enter answers the active request without opening a new turn',
        answer.id === 'example-running' && answer.answer === '使用测试账号',
      );
    }
  }
  await click('phone');
  await shot('takeover-preview-demo');
  check('takeover has one Continue action', (await page.locator('[data-testid="continue"]').count()) === 1);
  if (process.env.KAKA_TEST_GESTURES === '1')
    checks.push(...(await verifyManualGestures(app, page, fixtureImage, snapshot, push, shot)));
  await click('phone');
  const oldFailure = {
    ...running,
    status: 'failed',
    actionCount: 0,
    error: 'FIXTURE-01：息屏未确认，请检查手机连接',
  };
  await push({ ...snapshot, manual: false, tasks: [oldFailure, ...actual.tasks] });
  const failure = page.locator('article[data-task="example-running"] .reply-problem');
  check(
    'old task shows a plain recovery message',
    (await failure.locator('p').innerText()) === t('desktop.feedback.openPhonesCheck'),
  );
  check('old internal error is collapsed by default', !(await failure.locator('pre').isVisible()));
  await shot('task-recovery');
  await failure.locator('summary').click();
  check(
    'the original error remains available in details',
    (await failure.locator('pre').innerText()).includes('FIXTURE-01'),
  );
  await push(actual);
  await click('new');
  check(
    'document language matches preference',
    (await page.locator('html').getAttribute('lang')) === language,
  );
  const nativeLabels = await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu().items.map((item) => item.label),
  );
  check(
    'native menus follow language preference',
    nativeLabels.includes(t('desktop.file')) && nativeLabels.includes(t('common.edit')),
  );
  if (process.env.KAKA_TEST_SKILLS === '1') {
    await page.evaluate(() => window.kaka.invoke('model.select', { id: 'ollama' }));
    await verifySkillsUI({ app, page, dataDir, click, state, check, shot, waitFor, size });
    await page.evaluate(() => window.kaka.invoke('service.stop'));
  }
  if (process.env.KAKA_TEST_BRAND === '1')
    await verifyBrandUI({ app, page, click, state, check, shot, size });
  if (process.env.KAKA_TEST_CHROME === '1')
    await verifyWindowChromeUI({ app, page, click, state, check, shot, size, waitFor });
  if (process.env.KAKA_TEST_DEVICE_DETAILS === '1')
    await verifyDeviceDetailsUI({ app, page, click, state, check, shot, size, waitFor });
  check('no renderer exceptions', errors.length === 0);
  check(
    'UI QA uses local model fixtures, unavailable ADB and leaves services stopped',
    (await state()).service.status === 'stopped' &&
      (await state()).settings.adbPath === seed.settings.adbPath &&
      providerRequests.some((name) => name.endsWith('mobile_list_elements_on_screen')),
  );
  check(
    'source unchanged throughout UI verification',
    JSON.stringify(source) === JSON.stringify(await fingerprint()),
  );
  const packagedMatches = [];
  if (process.env.KAKA_UI_EXE) {
    check('application is packaged', await app.evaluate(({ app }) => app.isPackaged));
    packagedMatches.push(
      ...(await verifyPackagedFiles(path.join(path.dirname(process.env.KAKA_UI_EXE), 'resources/app'))),
    );
    check('packaged runtime files match verified source', packagedMatches.length > 10);
  }
  await fs.writeFile(
    path.join(out, process.env.KAKA_UI_EXE ? 'packaged-receipt.json' : 'receipt.json'),
    JSON.stringify(
      {
        scope:
          'Real Electron interaction with isolated illustrative data; optional local provider fixtures, no cloud model or device calls',
        executable: process.env.KAKA_UI_EXE || 'development Electron',
        bundledNode: !!process.env.KAKA_UI_EXE,
        source,
        packagedMatches,
        checkedAt: new Date().toISOString(),
        checks,
        errors,
        captures,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: checks.length, screenshots: captures.length, errors }));
  if (process.env.KAKA_UI_HOLD === '1') {
    const port = (await fs.readFile(path.join(dataDir, 'electron/DevToolsActivePort'), 'utf8')).split(
      '\n',
    )[0];
    await fs.writeFile(
      path.join(out, 'session.json'),
      JSON.stringify({ port: Number(port), pid: app.process().pid, dataDir }),
    );
    console.log('REVIEW_READY', port);
    while (
      !(await fs
        .stat(path.join(dataDir, 'stop'))
        .then(() => true)
        .catch(() => false))
    )
      await page.waitForTimeout(500);
  }
} catch (error) {
  console.error('UI acceptance failed:', error);
  throw error;
} finally {
  if (page && !page.isClosed()) {
    await page
      .evaluate(async () => {
        const snapshot = await window.kaka.invoke('state');
        for (const task of snapshot.tasks || []) {
          if (!['completed', 'failed', 'canceled'].includes(task.status))
            await window.kaka.invoke('task.stop', { id: task.id });
        }
        await window.kaka.invoke('service.stop');
      })
      .catch(() => {});
  }
  await app.close();
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
}
