import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import { setLocale, t as tr } from '../../../packages/i18n/src/index.mjs';

const language = process.argv[2] || 'zh-CN';
setLocale(language);
const root = process.cwd();
const dataDir = path.resolve('.kaka/library-ui-' + randomUUID());
const out = path.resolve(process.env.KAKA_UI_OUT || `artifacts/qa/library-pages/${language}`);
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const model = { id: 'fixture', model: 'fixture', tools: true, baseUrl: 'http://127.0.0.1:1/v1' };
const task = (id, title, prompt, result, source = 'desktop', archived = false) => ({
  id,
  sessionId: id,
  title,
  prompt,
  result,
  source,
  archived,
  status: 'completed',
  createdAt: '2026-11-08T01:00:00Z',
  endedAt: '2026-11-08T01:00:10Z',
  model,
  devices: { deviceIds: [] },
  steps: [],
  screenshots: [],
  attachments: [],
  updates: [],
});
const schedule = (id, title, app, prompt, extra = {}) => ({
  id,
  title,
  app,
  prompt,
  deviceId: 'fixture-phone',
  deviceName: language === 'en' ? 'Work phone' : '工作手机',
  packageName: 'com.example.fixture',
  identity: 'fixture-' + id,
  repeat: 'daily',
  date: '',
  weekdays: [],
  time: '08:00',
  until: '10:00',
  timeZone: 'Asia/Hong_Kong',
  enabled: false,
  next: null,
  missed: [],
  ...extra,
});
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language,
      theme: 'light',
      autoStart: false,
      notifications: false,
      closeChosen: true,
      closeBehavior: 'quit',
      adbPath: path.join(dataDir, 'no-phone.exe'),
    },
    models: [model],
    selectedModel: model.id,
    onboardingDone: true,
    tasks: [
      task(
        'daily',
        '整理今天的待办',
        '整理待办事项',
        '已整理 3 项待办：回复邮件、整理会议记录、确认出行时间。',
      ),
      task('wechat', '查看手机里的应用', '查看常用应用', '共找到 24 个应用。校验码 731。', 'wechat'),
      task('travel', '周末出行准备', '对比路线', '整理了两条路线及预计用时。', 'telegram'),
      task('archived', '已归档的任务', '归档演示', '此会话已归档。', 'desktop', true),
    ],
    schedules: [
      schedule('daily', '每日 App 签到', 'Example', '打开签到页，已签到就跳过，完成后核对结果。', {
        missed: [
          { id: 'miss', status: 'missed', at: Date.parse('2026-11-07T00:00:00Z'), deviceName: '工作手机' },
        ],
      }),
      schedule('weekly', '每周整理待办', 'Todo', '查看待办事项，整理本周未完成的项目。', {
        repeat: 'weekly',
        weekdays: [1, 3, 5],
      }),
    ],
  }),
);
const checks = [],
  captures = [],
  errors = [];
const check = (name, condition) => {
  assert.ok(condition, name);
  checks.push(name);
};
const app = await electron.launch({
  executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
  args: ['.'],
  env: { ...process.env, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  timeout: 40000,
});
let page;
try {
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell');
  const invoke = (method, args = {}) =>
    page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
  const state = () => invoke('state');
  const wait = async (predicate) => {
    for (let n = 0; n < 150; n++) {
      if (await predicate()) return;
      await page.waitForTimeout(40);
    }
    throw Error('Library UI did not settle');
  };
  const click = async (action) => {
    const target = page.locator(`[data-testid="${action}"]`).first();
    if (!(await target.isVisible())) {
      const disclosure = target.locator('xpath=ancestor::details[1]');
      if (await disclosure.count()) await disclosure.locator(':scope > summary').click();
    }
    await target.click();
    await page.waitForTimeout(80);
  };
  const size = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, values) => BrowserWindow.getAllWindows()[0].setContentSize(...values),
      [width, height],
    );
    await page.waitForTimeout(80);
  };
  const shot = async (name) => {
    await page.locator('#toast.visible').waitFor({ state: 'hidden', timeout: 15000 });
    const metrics = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      overflow:
        document.documentElement.scrollWidth > innerWidth + 1 ||
        document.querySelector('.page').scrollWidth > document.querySelector('.page').clientWidth + 1,
    }));
    check(name + ': no horizontal overflow', !metrics.overflow);
    const file = path.join(out, name + '.png');
    await page.screenshot({ path: file, scale: 'css' });
    captures.push({ name, file, ...metrics });
  };
  const custom = await invoke('skills.save', {
    title: '跨 App 比价',
    description: '比较同一商品的价格、优惠与配送信息。',
    body: '比较商品并列出信息出处。',
    enabled: true,
  });
  await invoke('skills.save', {
    title: '会议后整理',
    description: '从会议记录中提取结论和待办事项。',
    body: '整理会议结论和待办。',
    enabled: false,
  });
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const original = ipcMain._invokeHandlers.get('command');
    const patch = (state) => ({
      ...state,
      wechat: {
        ...state.wechat,
        bound: true,
        status: 'connected',
        enabled: true,
        account: 'Windows 界面演示',
      },
      channels: state.channels.map((item) =>
        ['wechat-clawbot', 'telegram'].includes(item.id)
          ? {
              ...item,
              bound: true,
              status: 'connected',
              enabled: true,
              account: item.id === 'telegram' ? 'Demo bot' : 'Windows 界面演示',
              peers: [{ id: 'fixture-owner', label: '演示会话' }],
            }
          : item,
      ),
    });
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const send = contents.send.bind(contents);
    contents.send = (channel, ...args) =>
      send(channel, ...(channel === 'state' ? [patch(args[0]), ...args.slice(1)] : args));
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      if (method === 'state') return patch(await original(event, method, args));
      return original(event, method, args);
    });
  });
  await size(1440, 900);
  await click('nav:history');
  await page.locator('#history-search').fill('731');
  await wait(async () => (await page.locator('.history-row').count()) === 1);
  check(
    'history searches full response content',
    (await page.locator('.history-main').innerText()).includes('应用'),
  );
  await page.locator('#history-search').fill('');
  await page.locator('#history-source').click();
  await page.locator('.ui-select-content [data-value="telegram"]').click();
  check(
    'history source filter preserves channel routing',
    (await page.locator('.history-row').count()) === 1,
  );
  await page.locator('.library-summary button').click();
  await page.locator('#history-archived').check();
  check('archived conversations remain reachable', (await page.locator('.history-row').count()) === 4);
  await page.locator('#history-archived').uncheck();
  check('single-page history omits disabled pagination', (await page.locator('.pagination').count()) === 0);
  await page.locator('.history-main[data-id="daily"]').click();
  check(
    'history opens the existing conversation',
    (await page.locator('.transcript').innerText()).includes('整理待办事项'),
  );
  await click('nav:skills');
  await page.locator('#skill-search').fill('比价');
  check('skill search filters by purpose', (await page.locator('.skill-row').count()) === 1);
  const customId = custom.id;
  const toggle = page.locator(`[data-skill-toggle="${customId}"]`);
  await toggle.uncheck();
  await wait(async () => !(await state()).skills.items.find((item) => item.id === customId).enabled);
  check(
    'disabled skills cannot be used',
    await page.locator(`[data-testid="skill:use"][data-skill="${customId}"]`).isDisabled(),
  );
  await toggle.check();
  await wait(async () => (await state()).skills.items.find((item) => item.id === customId).enabled);
  await page.locator('#skill-search').fill('');
  const skillAlignment = await page
    .locator('.skill-main strong')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
  check(
    'skill titles align regardless of description length',
    Math.max(...skillAlignment) - Math.min(...skillAlignment) <= 1,
  );
  await page.locator('[data-detail="skills-advanced"] > summary').click();
  await page.waitForTimeout(60);
  check(
    'library menu remains visible outside the scroller',
    await page.locator('[data-detail="skills-advanced"] .menu-content').evaluate((menu) => {
      const box = menu.getBoundingClientRect();
      return (
        box.top >= document.querySelector('#window-bar').getBoundingClientRect().bottom &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight &&
        menu.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 20))
      );
    }),
  );
  await shot('skills-menu');
  await page.keyboard.press('Escape');
  await click('skill:new');
  await page.locator('#skill-title').fill('页面回归流程');
  await page.locator('#skill-description').fill('验证常用流程编辑与草稿保留。');
  await page.locator('#skill-body').fill('核对输入，整理结果。');
  await click('closeModal');
  check('skill editor retains the unsaved-input guard', await page.locator('#skill-discard').isVisible());
  await click('skill:keepEditing');
  await shot('skill-editor');
  await click('skill:save');
  await wait(async () => (await state()).skills.items.some((item) => item.title === '页面回归流程'));
  check('skill save persists through the real host', true);
  await page.locator(`[data-testid="skill:use"][data-skill="${customId}"]`).click();
  check(
    'Use skill opens a draft without starting a task',
    (await page.locator('#draft').isVisible()) && (await state()).tasks.length === 4,
  );

  await click('nav:channels');
  check(
    'connected channels are listed first',
    (await page.locator('.channel-row').first().getAttribute('data-channel-id')) === 'wechat-clawbot',
  );
  await page.locator('#channel-search').fill('Telegram');
  check('channel search filters names', (await page.locator('.channel-row').count()) === 1);
  await click('nav:channel:telegram');
  check(
    'a connected channel with an authorized chat is ready for messages',
    (await page.locator('.channel-account').innerText()).includes(
      tr('desktop.channels.sendMessagesAuthorized'),
    ),
  );
  await shot('channel-detail');
  await click('nav:channels');
  await page.locator('#channel-search').fill('');
  await click('nav:wechat');
  await shot('wechat-detail');

  await click('nav:schedules');
  await page.locator('#schedule-search').fill('整理待办');
  check('task search matches instruction text', (await page.locator('.schedule-item').count()) === 1);
  await page.locator('#schedule-search').fill('');
  await page.locator('#schedule-filter').selectOption('enabled');
  check(
    'task status filter handles no matches',
    (await page.locator('.schedule-item').count()) === 0 && (await page.locator('.empty').isVisible()),
  );
  await page.locator('#schedule-filter').selectOption('');
  await page.locator('[data-schedule-id="daily"] .schedule-runs > summary').click();
  check(
    'task run history stays in the page',
    (await page.locator('[data-schedule-id="daily"] .schedule-run').count()) === 1,
  );
  await page.locator('[data-schedule-id="daily"] .schedule-runs > summary').click();
  await click('schedule:edit');
  await page.locator('#schedule-title').fill('每日 App 签到（已修改）');
  await shot('task-editor');
  await page.locator('[form="schedule-form"][data-mode="edit"]').click();
  await wait(async () =>
    (await state()).schedules.find((item) => item.id === 'daily').title.includes('已修改'),
  );
  check('task edits persist while retaining the offline phone', true);
  check(
    'task creation remains conversation-only',
    (await page.locator('[data-testid="schedule:new"], [data-testid="schedule:create"]').count()) === 0,
  );

  await click('nav:settings');
  await click('settings:data');
  const experienceEntry = page
    .locator('section[aria-labelledby="settings-records"]')
    .getByTestId('openAppExperiences');
  await experienceEntry.click();
  const experience = page.locator('.page[data-testid="app-experience-library"]');
  await experience.getByText(tr('desktop.experienceEmpty'), { exact: true }).waitFor();
  check(
    'Conversations and files opens the separate App experience page',
    (await experience.isVisible()) && (await experienceEntry.count()) === 0,
  );
  check(
    'main navigation omits App experience',
    (await page.getByTestId('nav:app-experiences').count()) === 0,
  );
  await page.locator('[data-window-action="windowBack"]').click();
  check(
    'Back returns to the App experience entry in Conversations and files',
    await experienceEntry.isVisible(),
  );

  const fields = {
    history: '#history-search',
    skills: '#skill-search',
    channels: '#channel-search',
    schedules: '#schedule-search',
  };
  for (const [tab, field] of Object.entries(fields)) {
    await click('nav:' + tab);
    await page.locator(field).fill('no-fixture-match-917');
    check(tab + ': filtered empty state is reachable', await page.locator('.empty').isVisible());
    await shot(tab + '-empty');
    await page.locator(field).fill('');
  }
  for (const theme of ['light', 'dark']) {
    await invoke('settings.save', { theme });
    await page.waitForFunction((theme) => document.body.dataset.theme === theme, theme);
    for (const [width, height] of theme === 'light'
      ? [
          [1440, 900],
          [1080, 720],
          [860, 640],
        ]
      : [
          [1440, 900],
          [860, 640],
        ]) {
      await size(width, height);
      const lefts = [];
      for (const tab of Object.keys(fields)) {
        await click('nav:' + tab);
        lefts.push(
          await page.locator('.library-toolbar').evaluate((toolbar) => toolbar.getBoundingClientRect().left),
        );
        check(
          `${tab}/${theme}/${width}: no duplicate page heading`,
          await page
            .locator('.library-page > h1')
            .evaluate((heading) => heading.getBoundingClientRect().height <= 1),
        );
        check(
          `${tab}/${theme}/${width}: list labels retain the desktop type hierarchy`,
          await page
            .locator('.library-page h2, .library-page strong')
            .evaluateAll((nodes) => nodes.every((node) => +getComputedStyle(node).fontWeight <= 500)),
        );
        await shot(`${tab}-${theme}-${width}`);
      }
      check(
        `${theme}/${width}: all four toolbars share the content edge`,
        Math.max(...lefts) - Math.min(...lefts) <= 1,
      );
    }
  }
  await size(860, 640);
  await invoke('settings.save', { textScale: 200 });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '200');
  await click('nav:history');
  check(
    'the history source label is fully readable at 200 percent text',
    await page
      .locator('#history-source > span')
      .first()
      .evaluate((label) => label.scrollWidth <= label.clientWidth + 1),
  );
  await invoke('settings.save', { textScale: 100 });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '100');
  await size(1440, 900);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2));
  for (const tab of Object.keys(fields)) {
    await click('nav:' + tab);
    const geometry = await page.locator('.library-toolbar').evaluate((toolbar) => {
      const box = toolbar.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        bottom: box.bottom,
        width: innerWidth,
        height: innerHeight,
        overflow:
          document.querySelector('.page').scrollWidth > document.querySelector('.page').clientWidth + 1,
      };
    });
    check(
      `${tab}/200 percent: toolbar stays within the viewport`,
      geometry.left >= 0 && geometry.right <= geometry.width && geometry.bottom <= geometry.height,
    );
    check(`${tab}/200 percent: no horizontal overflow`, !geometry.overflow);
    const bytes = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
    );
    const file = path.join(out, `${tab}-dark-200-percent.png`);
    await fs.writeFile(file, Buffer.from(bytes, 'base64'));
    captures.push({ name: `${tab}-dark-200-percent`, file, ...geometry });
  }
  check('no renderer errors', errors.length === 0);
  for (const file of manifest.sources)
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(file.file))
        .digest('hex'),
      file.sha256,
      'Source changed: ' + file.file,
    );
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        language,
        sourceSnapshotId: manifest.sourceSnapshotId,
        checks,
        captures,
        errors,
        scope:
          'Actual Windows Electron UI, real history and skill/task persistence; synthetic connected channel states and reception acknowledgements. No real provider, phone or IM access.',
        testSha256: createHash('sha256')
          .update(await fs.readFile(import.meta.filename))
          .digest('hex'),
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ language, checks: checks.length, captures: captures.length, errors }));
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
