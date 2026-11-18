// Real Electron + isolated Host persistence. Provider execution and phone are
// fixtures; no personal conversations, real channels or phone operations.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import { sourceManifest, hash } from '../../../scripts/lib/layout.mjs';

const root = process.cwd(),
  language = process.argv[2] || 'zh-CN';
const sourceSnapshotId = hash(JSON.stringify(await sourceManifest()));
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/task-activity-20261110/ui', language);
const dataDir = path.resolve('.kaka/activity-ui-' + randomUUID());
const fixtureDir = path.join(dataDir, 'host-fixture');
await fs.mkdir(fixtureDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const seed = {
  settings: {
    language,
    theme: 'light',
    autoStart: false,
    notifications: false,
    closeBehavior: 'quit',
    closeChosen: true,
    adbPath: path.join(dataDir, 'no-physical-adb.exe'),
    aliases: { 'qa-phone': 'UU（界面测试）' },
  },
  onboardingDone: true,
  selectedModel: 'fixture',
  models: [
    { id: 'fixture', name: 'UI fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1', vision: false },
  ],
  sessions: [{ id: 'seed', title: '任务动态界面测试', deviceIds: [] }],
  tasks: [
    {
      id: 'seed',
      sessionId: 'seed',
      title: '任务动态界面测试',
      prompt: '任务动态界面测试',
      result: '这是测试数据。',
      status: 'completed',
      executionMode: 'conversation',
      createdAt: '2026-11-10T09:00:00Z',
      steps: [],
      screenshots: [],
      devices: { deviceIds: [] },
    },
  ],
};
await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(seed));
await fs.writeFile(path.join(fixtureDir, 'state.json'), JSON.stringify(seed));
const loader = path.join(dataDir, 'load-host.cjs');
await fs.writeFile(
  loader,
  "module.exports = file => import(require('node:url').pathToFileURL(file).href);\n",
);
const env = { ...process.env, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
  args: ['.'],
  env,
  timeout: 40000,
});
const checks = [],
  captures = [],
  errors = [];
const check = (name, okay) => {
  assert.ok(okay, name);
  checks.push(name);
};
let page;
try {
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('#draft');
  await app.evaluate(
    async ({ ipcMain, BrowserWindow }, input) => {
      const require = process.getBuiltinModule('node:module').createRequire(input.root + '/package.json');
      const { AppHost } = await require(input.loader)(input.hostPath);
      const host = new AppHost({
        root: input.runtimeRoot,
        dataDir: input.fixtureDir,
        vault: { seal: async (text) => text, open: async (text) => text },
      });
      host.refreshDevices = async () => [];
      host.device.input.recover = host.device.input.restoreAll = async () => {};
      host.device.adb = async () => {
        throw Error('Phone access excluded');
      };
      host.mobile.start = async () => [];
      await host.initialize();
      host.queuePaused = true;
      host.scheduleRuntimePrewarm = () => {};
      host.runtime = { close: async () => {}, cancel: async () => {} };
      const fixture = (globalThis.activityFixture = { host, requests: [] });
      const original = ipcMain._invokeHandlers.get('command');
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args = {}) => {
        fixture.requests.push({ method, id: args.id, interventionId: args.interventionId });
        if (method === 'screen.continue') {
          const task = host.state.tasks.find((task) => task.id === args.id);
          if (!task || task.intervention?.id !== args.interventionId) throw Error('Wrong intervention');
          task.status = 'running';
          task.question = null;
          task.intervention.status = 'resumed';
          host.manual = null;
          host.changed();
          return host.snapshot();
        }
        if (
          method === 'state' ||
          method === 'settings.save' ||
          method === 'draft.save' ||
          method.startsWith('task.')
        )
          return host.command(method, args);
        return original(event, method, args);
      });
      const win = BrowserWindow.getAllWindows()[0];
      host.on('state', (state) => {
        if (!win.webContents.isDestroyed()) win.webContents.send('state', state);
      });
      win.setContentSize(1280, 850);
      win.webContents.send('state', host.snapshot());
    },
    {
      root,
      runtimeRoot: path.join(root, 'dist'),
      fixtureDir,
      loader,
      hostPath: path.join(root, 'dist/packages/host/src/app-host.mjs'),
    },
  );
  const until = async (predicate) => {
    for (let index = 0; index < 100; index++) {
      if (await predicate()) return;
      await page.waitForTimeout(50);
    }
    throw Error('Activity state timeout');
  };
  const invoke = (method, args = {}) =>
    page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
  const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
  const activity = page.locator('main > #task-activity');
  const row = (id) => page.locator(`[data-activity-id="${id}"]`);
  const navigateBack = () => page.locator('[data-window-action="windowBack"]').click();
  const navigateForward = () => page.locator('[data-window-action="windowForward"]').click();
  const shot = async (name) => {
    await page.waitForTimeout(150);
    const file = path.join(out, name + '.png');
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
    );
    await fs.writeFile(file, Buffer.from(png, 'base64'));
    captures.push({
      name,
      file,
      sha256: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
    });
    check(
      name + ': no horizontal overflow',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
  };
  await click('nav:history');
  await click('nav:activity');
  await activity.waitFor();
  check(
    'task activity replaces the previous page and marks its navigation entry current',
    !(await page.locator('.history-page').count()) &&
      (await page.getByTestId('nav:activity').getAttribute('aria-current')) === 'page' &&
      (await page.locator('#window-bar .page-title').innerText()) ===
        (language === 'en' ? 'Task activity' : '任务动态') &&
      (await page.locator('#activity-title').evaluate((el) => el === document.activeElement)),
  );
  check(
    'a chat-only conversation does not appear as background work',
    (await activity.locator('.activity-row').count()) === 0,
  );
  check('the empty activity page is useful', await activity.locator('.activity-empty').isVisible());
  check(
    'zero-count filters stay available without visual count noise',
    (await activity.locator('.activity-filter-count').count()) === 0 &&
      (await activity.locator('[data-testid="activity:filter"]:enabled').count()) === 3,
  );
  check(
    'empty filter counts remain available to accessibility and hover labels',
    await activity
      .locator('[data-testid="activity:filter"]')
      .evaluateAll((buttons) =>
        buttons.every(
          (button) =>
            button.getAttribute('aria-label').endsWith(' 0') &&
            button.title === button.getAttribute('aria-label'),
        ),
      ),
  );
  await navigateBack();
  await page.locator('.history-page').waitFor();
  await navigateForward();
  check('the app Back and Forward controls include the activity page', await activity.isVisible());
  const task = (id, status, more = {}) => ({
    id,
    sessionId: id,
    title: id,
    prompt: id,
    source: 'desktop',
    status,
    createdAt: '2026-11-10T09:00:00Z',
    endedAt: ['completed', 'failed', 'interrupted'].includes(status) ? '2026-11-10T09:10:00Z' : undefined,
    startedAt: status === 'queued' ? undefined : '2026-11-10T09:00:01Z',
    steps: [],
    screenshots: [],
    updates: [],
    attachments: [],
    devices: { deviceIds: [] },
    ...more,
  });
  const tasks = [
    task('human', 'waiting_human', {
      prompt: '演示：读取小红书并准备草稿，不发送',
      source: 'wechat',
      question: '请先在手机上完成登录，任务尚未结束。',
      intervention: { id: 'human-check', status: 'waiting', createdAt: '2026-11-10T09:08:00Z' },
      devices: { deviceIds: ['qa-phone'] },
      steps: [
        { name: 'download', summary: '旧记录：下载 20%', time: '2026-11-10T09:02:00Z', status: 'completed' },
      ],
    }),
    task('q-new', 'queued', {
      prompt: '<img src=x onerror="alert(1)"> 打开 Bilibili',
      createdAt: '2026-11-10T09:02:00Z',
      coordination: { phase: 'ready', action: 'execute' },
    }),
    task('q-old', 'queued', {
      prompt: '演示：整理本机 CSV 文件',
      createdAt: '2026-11-10T09:01:00Z',
      scheduled: {
        scheduleId: 'local-queue',
        target: 'local',
        app: 'CSV',
        script: { path: 'not-public.mjs' },
      },
    }),
    task('result', 'completed', {
      prompt: '演示：生成 CSV 汇总',
      result: '已生成 result.csv，共 3 行。',
      scheduled: {
        scheduleId: 'local-result',
        target: 'local',
        app: 'CSV',
        script: { path: 'not-public.mjs' },
      },
    }),
    task('failed', 'failed', { prompt: '演示：安装 App', error: '下载失败，未安装。' }),
    task('interrupted', 'interrupted', { prompt: '演示：重启中断', error: '上次运行被中断，没有自动重放。' }),
    task('foreground', 'queued', { prompt: '现在什么情况？', coordination: { phase: 'thinking' } }),
    task('answer', 'completed', { prompt: '普通聊天', executionMode: 'conversation' }),
    task('archived', 'completed', { archived: true }),
  ];
  const push = (tasks, extra = {}) =>
    app.evaluate(
      async ({ BrowserWindow }, input) => {
        const { host } = globalThis.activityFixture;
        host.state.tasks = input.tasks;
        host.state.sessions = input.tasks.map((task) => ({
          id: task.sessionId,
          title: task.title,
          deviceIds: task.devices.deviceIds,
        }));
        host.devices = [{ serial: 'qa-phone', state: 'device', model: 'UI phone fixture' }];
        host.activeTask = host.state.tasks.find(
          (task) =>
            task.id === 'human' && !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status),
        );
        host.manual =
          host.activeTask?.status === 'waiting_human' ? { serial: 'qa-phone', taskId: 'human' } : null;
        host.taskAbort = new AbortController();
        await host.persist();
        BrowserWindow.getAllWindows()[0].webContents.send('state', { ...host.snapshot(), ...input.extra });
      },
      { tasks, extra },
    );
  await push(tasks);
  await until(async () => (await page.locator('.activity-count').innerText()) === '3');
  await until(async () => (await activity.locator('.activity-row').count()) === 6);
  check(
    'background work from all conversations is visible, with foreground messages excluded',
    !(await row('foreground').count()) && !(await row('answer').count()),
  );
  check(
    'recents include interactive desktop and channel conversations before and after classification',
    (await page.locator('.recent[data-id="human"]').count()) === 1 &&
      (await page.locator('.recent[data-id="q-new"]').count()) === 1 &&
      (await page.locator('.recent[data-id="foreground"]').count()) === 1 &&
      (await page.locator('.recent[data-id="answer"]').count()) === 1 &&
      !(await page.locator('.recent[data-id="q-old"]').count()) &&
      !(await page.locator('.recent[data-id="archived"]').count()),
  );
  check(
    'human intervention has priority over the queue',
    (await activity.locator('.activity-row').first().getAttribute('data-activity-id')) === 'human',
  );
  check(
    'queued tasks retain FIFO order',
    (await activity.locator('.activity-row').nth(1).getAttribute('data-activity-id')) === 'q-old',
  );
  check(
    'source and device are visible',
    (await row('human').innerText()).includes('UU（界面测试）') &&
      (await row('human').innerText()).includes(language === 'en' ? 'WeChat' : '微信'),
  );
  check(
    'waiting shows the question rather than stale download progress',
    (await row('human').innerText()).includes('任务尚未结束') &&
      !(await row('human').innerText()).includes('下载 20%'),
  );
  check(
    'task text is escaped',
    (await row('q-new').innerText()).includes('<img src=x') &&
      (await row('q-new').locator('img').count()) === 0,
  );
  check(
    'queue pause is explained',
    (await activity.innerText()).includes(language === 'en' ? 'queue is paused' : '队列已暂停'),
  );
  check(
    'ended jobs keep results and failures',
    (await row('result').innerText()).includes('result.csv') &&
      (await row('failed').innerText()).includes('未安装'),
  );
  check(
    'Stop is visually secondary and separated from Continue',
    await row('human').evaluate((el) => {
      const stop = el.querySelector('[data-testid="activity:stop"]');
      const resume = el.querySelector('[data-testid="continue"]');
      return (
        stop.getBoundingClientRect().left >= resume.getBoundingClientRect().right + 16 &&
        getComputedStyle(stop).color !== getComputedStyle(resume).color
      );
    }),
  );
  await shot('activity-waiting-light');
  check(
    'real public schedule snapshots retain the computer label',
    (await row('q-old').innerText()).includes(language === 'en' ? 'This computer' : '本机电脑'),
  );
  await row('human').locator('[data-testid="activity:open"]').first().click();
  await page.locator('#draft').waitFor();
  await click('nav:activity');
  const continueNode = await row('human').locator('[data-testid="continue"]').elementHandle();
  await continueNode.focus();
  const refreshed = tasks.map((entry) =>
    entry.id === 'q-old' ? { ...entry, prompt: entry.prompt + '（刷新）' } : entry,
  );
  await push(refreshed);
  await until(async () => (await row('q-old').innerText()).includes('（刷新）'));
  check(
    'snapshot refresh keeps focus in the activity row rather than its duplicate conversation control',
    await page.evaluate(
      () =>
        document.activeElement.closest('[data-activity-id]')?.getAttribute('data-activity-id') === 'human',
    ),
  );
  await activity.locator('[data-filter="active"]').focus();
  await activity.locator('[data-filter="active"]').press('Enter');
  await page.waitForTimeout(60);
  check(
    'keyboard filter activation keeps focus on the selected filter',
    await activity.locator('[data-filter="active"]').evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press('Tab');
  check(
    'Tab continues from the selected filter to its next neighbor',
    await activity.locator('[data-filter="ended"]').evaluate((el) => el === document.activeElement),
  );
  await activity.locator('[data-filter="all"]').click();
  await row('human').locator('.activity-open').click();
  const menu = page.locator('.conversation-menu');
  await menu.locator('summary').click();
  const headerNode = await menu.locator('summary').elementHandle();
  await push(
    tasks.map((task) => (task.id === 'human' ? { ...task, status: 'completed', question: null } : task)),
  );
  await until(async () => (await page.locator('.recent[data-id="human"] .status-dot').count()) === 0);
  check(
    'a job ending while its title menu is open preserves header keyboard focus',
    await menu.locator('summary').evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press('Escape');
  check(
    'Escape dismisses the title menu and keeps the conversation open',
    (await page.locator('#draft').isVisible()) && (await menu.getAttribute('open')) === null,
  );
  await push(tasks);
  await click('nav:activity');
  const viewAction = await row('human')
    .locator('.activity-row-actions [data-testid="activity:open"]')
    .elementHandle();
  await viewAction.focus();
  await push(
    tasks.map((entry) =>
      entry.id === 'q-old' ? { ...entry, prompt: entry.prompt + '（再次刷新）' } : entry,
    ),
  );
  await until(async () => (await row('q-old').innerText()).includes('（再次刷新）'));
  check(
    'refresh preserves the exact row action rather than its duplicate title button',
    await page.evaluate(() => !!document.activeElement.closest('#task-activity .activity-row-actions')),
  );
  await row('human').locator('[data-testid="continue"]').click();
  await until(async () => (await row('human').locator('[data-testid="continue"]').count()) === 0);
  check(
    'Continue targets the original job and intervention',
    await app.evaluate(() =>
      globalThis.activityFixture.requests.some(
        (r) => r.method === 'screen.continue' && r.id === 'human' && r.interventionId === 'human-check',
      ),
    ),
  );
  const cancelBox = await row('q-old').locator('[data-testid="activity:stop"]').boundingBox();
  await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
  await page.mouse.down();
  await push((await invoke('state')).tasks);
  await page.mouse.up();
  await until(
    async () => (await invoke('state')).tasks.find((task) => task.id === 'q-old').status === 'canceled',
  );
  await until(async () => (await page.locator('.activity-count').innerText()) === '2');
  check(
    'canceling a queued job uses real Host persistence and preserves the running owner',
    (await invoke('state')).tasks.find((task) => task.id === 'human').status === 'running',
  );
  check(
    'the stopped job retains an ended entry',
    (await row('q-old').count()) === 1 &&
      !(await row('q-old').locator('[data-testid="activity:stop"]').count()),
  );
  await activity.locator('[data-filter="ended"]').click();
  await until(async () => (await activity.locator('.activity-row').count()) === 4);
  check('the ended filter separates results from pending work', !(await row('human').count()));
  await activity.locator('[data-filter="active"]').click();
  await until(async () => (await activity.locator('.activity-row').count()) === 2);
  await page.keyboard.press('Escape');
  check('Escape keeps task activity open as a page', await activity.isVisible());
  await click('nav:history');
  await click('nav:activity');
  check('activity is reachable from another GUI page', await activity.isVisible());
  const countBefore = (await invoke('state')).tasks.length;
  await row('q-new').locator('[data-testid="activity:open"]').first().click();
  await page.locator('#draft').waitFor();
  check(
    'opening activity returns to the original conversation without creating a job',
    (await page.evaluate(() => localStorage.getItem('task'))) === 'q-new' &&
      (await invoke('state')).tasks.length === countBefore,
  );
  const current = (await invoke('state')).tasks;
  await click('nav:settings');
  await click('settings:network');
  await page.locator('#setting-proxy-type').selectOption('http');
  await page.locator('#setting-proxy-host').fill('127.0.0.2');
  await click('nav:activity');
  await activity.locator('[data-filter="all"]').click();
  const navigationTarget = row('q-new').locator('.activity-open');
  await navigationTarget.scrollIntoViewIfNeeded();
  await navigationTarget.focus();
  await navigationTarget.press('Enter');
  await page.locator('#draft').waitFor();
  check(
    'activity opens the original task without a dialog or an incomplete settings write',
    !(await activity.count()) &&
      !(await page.getByRole('dialog').count()) &&
      (await page.evaluate(() => localStorage.getItem('task'))) === 'q-new' &&
      (await invoke('state')).tasks.length === current.length &&
      !(await invoke('state')).settings.networkProxy,
  );
  await click('nav:settings');
  await click('settings:network');
  check(
    'the unfinished settings form survives leaving through activity',
    (await page.locator('#setting-proxy-host').inputValue()) === '127.0.0.2' &&
      (await page.locator('#setting-proxy-port').inputValue()) === '',
  );
  await click('nav:activity');
  check(
    'returning to activity restores its filter',
    (await activity.locator('[data-filter="all"]').getAttribute('aria-pressed')) === 'true',
  );
  await navigateBack();
  await click('discardSettings');
  await click('nav:history');
  await click('nav:activity');
  await push(current, { hostDisconnected: true });
  await activity.locator('.notice.warning').waitFor();
  check(
    'disconnect explicitly marks stale state and disables execution controls',
    await activity.locator('[data-testid="activity:stop"]').first().isDisabled(),
  );
  await push(current);
  await invoke('settings.save', { theme: 'dark' });
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await shot('activity-dark');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
  await shot('activity-compact');
  check('compact rail preserves the task entry', await page.getByTestId('nav:activity').isVisible());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2));
  await page.waitForTimeout(600);
  const geometry = await page.evaluate(() => {
    const activity = document.querySelector('#task-activity').getBoundingClientRect();
    const filter = document.querySelector('.activity-filters').getBoundingClientRect();
    const main = document.querySelector('main').getBoundingClientRect();
    return {
      innerWidth,
      innerHeight,
      dpr: devicePixelRatio,
      filter: filter.toJSON(),
      activity: activity.toJSON(),
      main: main.toJSON(),
    };
  });
  await fs.writeFile(path.join(out, 'zoom-geometry.json'), JSON.stringify(geometry, null, 2));
  await shot('activity-zoom-200');
  check(
    'the activity page fills the main area and its filters stay in bounds at 200 percent zoom',
    geometry.activity.left >= geometry.main.left &&
      geometry.activity.right <= geometry.main.right &&
      geometry.filter.top >= geometry.main.top &&
      geometry.filter.right <= geometry.innerWidth &&
      geometry.filter.bottom <= geometry.innerHeight,
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await row('q-new').locator('[data-testid="activity:open"]').first().click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2));
  await page.waitForTimeout(300);
  await menu.locator('summary').click();
  await page.waitForTimeout(150);
  const menuHits = await menu.locator('.menu-content').evaluate((content) =>
    [...content.querySelectorAll('button')].map((button) => {
      const r = button.getBoundingClientRect(),
        target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {
        action: button.dataset.testid,
        bounds: r.toJSON(),
        hit: target?.outerHTML.slice(0, 180),
        correct: button.contains(target),
      };
    }),
  );
  await fs.writeFile(path.join(out, 'menu-hits.json'), JSON.stringify(menuHits, null, 2));
  check(
    'the title menu stays clickable after opening a task at 200 percent zoom',
    await menu.locator('.menu-content').evaluate((content) =>
      [...content.querySelectorAll('button')].every((button) => {
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
    ),
  );
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await click('nav:activity');
  await activity.locator('[data-filter="all"]').click();
  await push([
    ...current,
    ...Array.from({ length: 25 }, (_, index) =>
      task('older-' + index, 'completed', { result: '历史结果 ' + index }),
    ),
  ]);
  await until(async () => (await activity.locator('.activity-row').count()) === 20);
  await click('activity:more');
  await until(async () => (await activity.locator('.activity-row').count()) === 31);
  check('older ended jobs remain available through Show more', (await row('older-24').count()) === 1);
  await app.evaluate(() => {
    const host = globalThis.activityFixture.host;
    host.state.tasks = host.state.tasks.filter((task) =>
      ['completed', 'failed', 'canceled', 'interrupted'].includes(task.status),
    );
    host.activeTask = null;
    host.manual = null;
    host.changed();
  });
  await until(async () => !(await page.locator('.activity-count').count()));
  await activity.locator('[data-filter="active"]').click();
  check(
    'the sidebar remains reachable after all work ends',
    await page.getByTestId('nav:activity').isVisible(),
  );
  if (process.argv.includes('--audit')) {
    const observations = [];
    let auditRevision = 0;
    await page.evaluate(() =>
      window.kaka.onState((state) => {
        if (state.activityAuditRevision)
          document.body.dataset.activityAuditRevision = state.activityAuditRevision;
      }),
    );
    const auditPush = async (tasks) => {
      const revision = String(++auditRevision);
      await push(tasks, { activityAuditRevision: revision });
      await page.waitForFunction(
        (revision) => document.body.dataset.activityAuditRevision === revision,
        revision,
      );
      await page.waitForTimeout(100);
    };
    const select = async (value) => {
      await activity.locator(`[data-filter="${value}"]`).click();
      await until(
        async () =>
          (await activity.locator(`[data-filter="${value}"]`).getAttribute('aria-pressed')) === 'true',
      );
      await page.waitForTimeout(100);
    };
    const capture = async (name, contentOnly = true) => {
      await page.waitForTimeout(150);
      const bounds = contentOnly ? await activity.boundingBox() : null;
      const png = await app.evaluate(async ({ BrowserWindow }, bounds) => {
        const win = BrowserWindow.getAllWindows()[0];
        const rect = bounds
          ? {
              x: Math.round(bounds.x),
              y: Math.round(bounds.y),
              width: Math.round(bounds.width),
              height: Math.round(bounds.height),
            }
          : undefined;
        return (await win.capturePage(rect)).toPNG().toString('base64');
      }, bounds);
      const file = path.join(out, 'audit-' + name + '.png');
      await fs.writeFile(file, Buffer.from(png, 'base64'));
      return file;
    };
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 850));
    await invoke('settings.save', { theme: 'light' });
    const history = Array.from({ length: 65 }, (_, index) =>
      task('audit-ended-' + index, 'completed', {
        prompt: '演示：已完成的订单整理 ' + (index + 1),
        result: '已保存对应报告。',
        endedAt: new Date(Date.parse('2026-11-10T09:00:00Z') - index * 60000).toISOString(),
      }),
    );
    const waiting = task('human', 'waiting_input', {
      prompt: '演示：整理订单报告',
      question: '请补充收件城市，然后继续。',
    });
    const queued = [
      task('audit-q1', 'queued', { prompt: '演示：打开 Bilibili 查看收藏' }),
      task('audit-q2', 'queued', { prompt: '演示：整理 workspace 文件' }),
    ];
    await auditPush([waiting, ...queued, ...history]);
    await select('all');
    observations.push({
      name: 'counts-and-actions',
      summary: await activity.locator('.activity-summary').innerText(),
      actualUnfinished: 3,
      actualQueued: 2,
      actualWaitingForInput: 1,
      screenshot: await capture('overview', false),
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 640));
    await select('ended');
    observations.push({
      name: 'ended-view',
      pauseNoticeVisible: !!(await activity.locator('.notice:not(.warning)').count()),
      timeLabel: await row('audit-ended-0').locator('.activity-time').innerText(),
    });
    await click('activity:more');
    await activity.locator('.activity-items').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await select('active');
    await page.waitForTimeout(100);
    observations.push({
      name: 'filter-scroll',
      ...(await activity.locator('.activity-items').evaluate((el) => ({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }))),
    });
    await select('ended');
    const more = activity.locator('[data-testid="activity:more"]');
    await more.scrollIntoViewIfNeeded();
    await more.focus();
    await more.press('Enter');
    await page.waitForTimeout(100);
    observations.push({
      name: 'load-more-focus',
      ...(await page.evaluate(() => ({
        focusedAction: document.activeElement.dataset.testid || document.activeElement.dataset.action,
        focusedTask: document.activeElement.closest('[data-activity-id]')?.getAttribute('data-activity-id'),
        firstNewTask: document.querySelectorAll('.activity-row')[20]?.getAttribute('data-activity-id'),
      }))),
    });
    await auditPush([{ ...waiting, prompt: '演示：这是一份很长的订单处理任务说明。'.repeat(200) }]);
    await select('active');
    observations.push({
      name: 'long-task-heading',
      accessibleNameLength: (await row('human').locator('.activity-open').ariaSnapshot()).split('\n')[0]
        .length,
      storedPromptLength: (await invoke('state')).tasks.find((task) => task.id === 'human').prompt.length,
      ...(await row('human').evaluate((el) => ({
        headingHeight: el.querySelector('strong').getBoundingClientRect().height,
        headingWidth: el.querySelector('strong').clientWidth,
        headingScrollWidth: el.querySelector('strong').scrollWidth,
        rowWidth: el.clientWidth,
        rowScrollWidth: el.scrollWidth,
        rowHeight: el.getBoundingClientRect().height,
        accessibleTextLength: el.querySelector('.activity-open').innerText.length,
        titleTextLength: el.querySelector('strong').textContent.length,
        titleHasFullLane: el.querySelector('strong').clientWidth >= el.clientWidth - 28,
        statusBelowTitle:
          el.querySelector('.activity-status').getBoundingClientRect().top >=
          el.querySelector('.activity-row-heading').getBoundingClientRect().bottom,
        listHeight: document.querySelector('.activity-items').getBoundingClientRect().height,
      }))),
      screenshot: await capture('long-title'),
    });
    const crowd = Array.from({ length: 1200 }, (_, index) =>
      task('audit-queued-' + index, 'queued', { prompt: '演示：排队任务 ' + (index + 1) }),
    );
    const crowdStarted = Date.now();
    await auditPush(crowd);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
    await page.waitForTimeout(150);
    observations.push({
      name: 'compact-count',
      updateMs: Date.now() - crowdStarted,
      ...(await page.getByTestId('nav:activity').evaluate((el) => {
        const badge = el.querySelector('.activity-count').getBoundingClientRect(),
          icon = el.querySelector('svg').getBoundingClientRect();
        return {
          countText: el.querySelector('.activity-count').innerText,
          fullCountAccessible: el.getAttribute('aria-label').includes('1200'),
          overlapsIcon:
            Math.max(0, Math.min(badge.right, icon.right) - Math.max(badge.left, icon.left)) *
              Math.max(0, Math.min(badge.bottom, icon.bottom) - Math.max(badge.top, icon.top)) >
            0,
        };
      })),
      screenshot: await capture('compact', false),
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 850));
    const old = task('audit-old-turn', 'completed', {
      sessionId: 'audit-session',
      prompt: '演示：上一项报告任务',
      result: '这是上一项任务的报告内容。\n\n'.repeat(180),
      createdAt: '2026-11-10T08:00:00Z',
    });
    const currentJob = task('human', 'running', {
      sessionId: 'audit-session',
      prompt: '演示：当前正在整理订单',
    });
    await auditPush([currentJob, old]);
    await select('all');
    await row('audit-old-turn').locator('.activity-open').click();
    await page.waitForTimeout(150);
    await auditPush([{ ...currentJob, replyPreview: '新的运行进度。' }, old]);
    observations.push({
      name: 'open-specific-turn',
      ...(await page.evaluate(() => {
        const target = document
            .querySelector('[data-turn-id="audit-old-turn"] .user-message')
            .getBoundingClientRect(),
          viewport = document.querySelector('.messages').getBoundingClientRect();
        return {
          targetTop: target.top,
          targetBottom: target.bottom,
          viewportTop: viewport.top,
          viewportBottom: viewport.bottom,
          targetVisible: target.bottom > viewport.top && target.top < viewport.bottom,
          composerTask: localStorage.getItem('task'),
        };
      })),
      screenshot: await capture('target-turn', false),
    });
    await click('nav:activity');
    const queuedTurn = task('audit-queued-turn', 'queued', {
      sessionId: 'audit-session',
      prompt: '演示：同一会话中排队的下一项任务',
    });
    await auditPush([currentJob, old, queuedTurn]);
    await select('all');
    await row('audit-queued-turn').locator('.activity-open').click();
    await page.waitForTimeout(150);
    observations.push({
      name: 'open-queued-turn',
      ...(await page.evaluate(() => {
        const card = document.querySelector('[data-queued-id="audit-queued-turn"]'),
          queue = document.querySelector('.composer-queue');
        if (!card || !queue) return { targetVisible: false };
        const a = card.getBoundingClientRect(),
          b = queue.getBoundingClientRect();
        return {
          targetVisible: a.bottom > b.top && a.top < b.bottom,
          composerTask: localStorage.getItem('task'),
        };
      })),
      storedTasks: (await invoke('state')).tasks.length,
    });
    await click('nav:activity');
    const auditFile = path.join(out, 'audit-observations.json');
    await fs.writeFile(
      auditFile,
      JSON.stringify(
        {
          sourceSnapshotId,
          scope: 'Sanitized isolated UI fixtures; not personal data or physical phone activity',
          observations,
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ auditFile, observations: observations.length }));
    if (process.argv.includes('--assert-audit')) {
      const get = (name) => observations.find((item) => item.name === name);
      check('filter changes reset the task list scroll', get('filter-scroll').scrollTop === 0);
      check(
        'Load more moves keyboard focus to the first new task',
        get('load-more-focus').focusedTask === get('load-more-focus').firstNewTask,
      );
      check(
        'long task titles do not hide the question and controls',
        get('long-task-heading').headingHeight < 70 &&
          get('long-task-heading').rowScrollWidth <= get('long-task-heading').rowWidth + 1,
      );
      check(
        'long task buttons have a concise accessible name',
        get('long-task-heading').accessibleNameLength < 200,
      );
      check(
        'long task titles have their own lane and do not compete with status text',
        get('long-task-heading').titleHasFullLane && get('long-task-heading').statusBelowTitle,
      );
      check('paused queue notice is absent from ended results', !get('ended-view').pauseNoticeVisible);
      check(
        'ended results have an explicit end time',
        get('ended-view').timeLabel.includes(language === 'en' ? 'Ended' : '结束于'),
      );
      check(
        'summary does not count queued or waiting jobs as running',
        !get('counts-and-actions').summary.includes(language === 'en' ? 'running' : '进行中'),
      );
      check(
        'compact visual abbreviation retains the exact accessible count',
        get('compact-count').countText === '99+' && get('compact-count').fullCountAccessible,
      );
      check('compact task count does not overlap its icon', !get('compact-count').overlapsIcon);
      check('opening an older task reveals its actual message', get('open-specific-turn').targetVisible);
      check(
        'queue navigation reveals the selected message without changing the active owner',
        get('open-queued-turn').targetVisible && get('open-queued-turn').composerTask === 'human',
      );
      check(
        'queue navigation does not create or submit another job',
        get('open-queued-turn').storedTasks === 3,
      );
      check(
        'title previews do not truncate the stored task instructions',
        get('long-task-heading').storedPromptLength === get('long-task-heading').titleTextLength,
      );
    }
  }
  check('no renderer errors', errors.length === 0);
  assert.equal(hash(JSON.stringify(await sourceManifest())), sourceSnapshotId);
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        passed: true,
        language,
        sourceSnapshotId,
        scope:
          'Real Electron and isolated Host persistence; provider, phone and resume execution are fixtures',
        checks,
        captures,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ language, checks: checks.length, captures: captures.length, errors }));
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app
    .evaluate(async () => {
      const host = globalThis.activityFixture?.host;
      if (host) {
        host.activeTask = null;
        host.manual = null;
        await host.close().catch(() => {});
      }
    })
    .catch(() => {});
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => true,
    ),
    new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
  ]);
  if (!closed) app.process().kill();
}
