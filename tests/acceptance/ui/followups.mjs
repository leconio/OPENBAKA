import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import { setLocale, t as tr } from '../../../packages/i18n/src/index.mjs';

const language = process.argv[2] || 'zh-CN';
setLocale(language);
const root = process.cwd(),
  dataDir = path.resolve('.kaka/followup-ui-' + randomUUID());
const out = path.resolve(process.env.KAKA_UI_OUT || `artifacts/qa/desktop-followups/${language}`);
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const loader = path.join(dataDir, 'load-host.cjs');
await fs.writeFile(
  loader,
  "module.exports = (file) => import(require('node:url').pathToFileURL(file).href);\n",
);
const model = {
  id: 'fixture',
  name: 'UI fixture',
  model: 'fixture',
  vision: true,
  tools: true,
  baseUrl: 'http://127.0.0.1:1/v1',
};
const saved = {
  settings: {
    language,
    theme: 'light',
    autoStart: false,
    closeBehavior: 'quit',
    closeChosen: true,
    notifications: false,
    adbPath: path.join(dataDir, 'no-adb.exe'),
  },
  models: [model],
  selectedModel: model.id,
  onboardingDone: true,
  sessions: [{ id: 'demo-conversation', title: '追加消息演示', deviceIds: [] }],
  tasks: [
    {
      id: 'seed',
      sessionId: 'demo-conversation',
      title: '追加消息演示',
      prompt: '演示：整理今天的任务',
      source: 'desktop',
      status: 'completed',
      result: '这是一段界面演示，未连接真实手机。',
      createdAt: new Date().toISOString(),
      steps: [],
      screenshots: [],
      updates: [],
      devices: { deviceIds: [] },
      attachments: [],
      model,
    },
  ],
};
await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(saved));
const fixtureDir = path.join(dataDir, 'fixture-host');
await fs.mkdir(fixtureDir, { recursive: true });
await fs.writeFile(path.join(fixtureDir, 'state.json'), JSON.stringify(saved));
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const checks = [],
  captures = [],
  errors = [];
const check = (name, value) => {
  assert.ok(value, name);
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
  await page.waitForSelector('#draft');
  await app.evaluate(
    async ({ ipcMain, BrowserWindow }, input) => {
      const localRequire = process
        .getBuiltinModule('node:module')
        .createRequire(input.root + '/package.json');
      const { AppHost } = await localRequire(input.loader)(input.hostPath);
      const win = BrowserWindow.getAllWindows()[0];
      const host = new AppHost({
        root: input.root,
        dataDir: input.fixtureDir,
        vault: { seal: async (text) => text, open: async (text) => text },
      });
      host.refreshDevices = async () => [];
      host.device.input.recover = async () => {};
      host.device.adb = async () => {
        throw Error('Phone access forbidden in UI acceptance');
      };
      host.mobile.start = async () => [];
      await host.initialize();
      host.queuePaused = true;
      host.scheduleRuntimePrewarm = () => {};
      const fixture = (globalThis.followupFixture = {
        host,
        native: [],
        requests: [],
        hold: null,
        starts: 0,
      });
      host.startServices = async () => {
        fixture.starts++;
        throw Error('No real model execution in UI acceptance');
      };
      host.runtime = {
        cancel: async () => {},
        close: async () => {},
        steer: async (task, text, screen, attachments) => {
          fixture.native.push({ taskId: task.id, text, screen, attachments });
          return { messageId: `native-${fixture.native.length}`, read: true };
        },
      };
      const current = await host.enqueue({
        prompt: '演示：正在整理应用信息，可以继续补充要求。',
        sessionId: 'demo-conversation',
      });
      const task = (host.activeTask = host.state.tasks.find((entry) => entry.id === current.id));
      task.status = 'running';
      task.acceptingUpdates = true;
      host.taskAbort = new AbortController();
      const original = ipcMain._invokeHandlers.get('command');
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args = {}) => {
        if (
          method === 'state' ||
          method === 'settings.save' ||
          method === 'draft.save' ||
          method.startsWith('task.')
        ) {
          fixture.requests.push({ method, text: args.text || args.prompt });
          if (
            fixture.hold &&
            fixture.hold.method === method &&
            fixture.hold.text === (args.text || args.prompt)
          ) {
            fixture.hold.entered = true;
            const accepted = await new Promise((resolve) => (fixture.hold.release = resolve));
            fixture.hold = null;
            if (!accepted) throw Error('Synthetic delayed request failure');
          }
          return host.command(method, args);
        }
        return original(event, method, args);
      });
      host.on('state', (state) => {
        if (!win.webContents.isDestroyed()) win.webContents.send('state', state);
      });
      win.setContentSize(1440, 900);
      win.webContents.send('state', host.snapshot());
    },
    { root, fixtureDir, loader, hostPath: path.join(root, 'packages/host/src/app-host.mjs') },
  );
  const invoke = (method, args = {}) =>
    page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
  const state = () => invoke('state');
  const nativeCount = () => app.evaluate(() => globalThis.followupFixture.native.length);
  const cards = () => page.locator('.queued-message[data-queued-id]');
  const card = (id) => page.locator(`[data-queued-id="${id}"]`);
  const draft = () => page.locator('#draft');
  const wait = async (predicate) => {
    for (let n = 0; n < 120; n++) {
      if (await predicate()) return;
      await page.waitForTimeout(40);
    }
    throw Error('Follow-up UI state did not settle');
  };
  const send = async (text, shortcut = 'Enter') => {
    await draft().fill(text);
    await wait(() => page.locator('#send-task').isEnabled());
    await draft().press(shortcut);
    await wait(() =>
      page
        .locator('#send-task')
        .getAttribute('aria-busy')
        .then((value) => value !== 'true'),
    );
    await page.waitForTimeout(60);
  };
  const settings = async (input) => {
    await invoke('settings.save', input);
    if (input.followUpBehavior)
      await wait(async () =>
        (await page.locator('#send-task').getAttribute('title')).includes(
          tr(input.followUpBehavior === 'queue' ? 'desktop.steer' : 'desktop.queue'),
        ),
      );
    else await page.waitForTimeout(80);
  };
  const shot = async (name) => {
    await page.locator('#toast.visible').waitFor({ state: 'hidden', timeout: 15000 });
    const file = path.join(out, name + '.png');
    await page.screenshot({ path: file });
    captures.push(file);
    if (name === 'queued-light' || name === 'queued-dark-1440') {
      const focused = path.join(out, name + '-controls.png');
      await page.locator('.composer-wrap').screenshot({ path: focused });
      captures.push(focused);
    }
    check(
      `${name}: no horizontal overflow`,
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    );
  };
  await page.locator('[data-testid="nav:history"]').click();
  await page.locator('.history-main').first().click();
  await page.locator('.composer-stop').waitFor();
  await settings({ followUpBehavior: 'queue', sendMode: 'enter' });
  const originalBubbles = await page.locator('.transcript .user-message').count();
  await send('第一条待发消息：核对系统版本，并保留完整的结果。');
  await wait(async () => (await cards().count()) === 1);
  const first = await cards().first().getAttribute('data-queued-id');
  await send('第二条待发消息：整理今天的应用更新。');
  await wait(async () => (await cards().count()) === 2);
  const second = await cards().nth(1).getAttribute('data-queued-id');
  check(
    'queued messages stay above the composer instead of duplicating in the transcript',
    (await page.locator('.transcript .user-message').count()) === originalBubbles,
  );
  check(
    'cards expose steer, delete and more actions',
    (await card(first).locator('[data-testid="queued:steer"]').innerText()) === tr('desktop.steer') &&
      (await card(first).locator('[data-testid="queued:remove"]').isVisible()) &&
      (await card(first).locator('summary').isVisible()),
  );
  await draft().fill('主输入框里尚未发送的草稿');
  await card(first).locator('summary').click();
  await page.waitForTimeout(80);
  check(
    'more menu escapes the queue scroller and remains inside the viewport',
    await card(first)
      .locator('.menu-content')
      .evaluate((menu) => {
        const box = menu.getBoundingClientRect();
        return (
          box.top >= 0 &&
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight &&
          menu.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
        );
      }),
  );
  await card(first).locator('[data-testid="queued:edit"]').click();
  const editor = card(first).locator('textarea');
  await editor.waitFor();
  await editor.focus();
  await editor.press('Escape');
  await wait(async () => (await editor.count()) === 0);
  check(
    'Escape cancels the focused queued editor and preserves the composer draft',
    (await draft().inputValue()) === '主输入框里尚未发送的草稿',
  );
  await card(first).locator('summary').click();
  await card(first).locator('[data-testid="queued:edit"]').click();
  await editor.waitFor();
  await editor.fill('');
  await editor.focus();
  const editorNode = await editor.elementHandle();
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'bianji', selectionStart: 6, selectionEnd: 6 });
  await app.evaluate(() => globalThis.followupFixture.host.changed());
  await page.waitForTimeout(100);
  check(
    'Chromium IME keeps the composing editor node across a streaming state update',
    await editorNode.evaluate((field) => field.isConnected && field.value === 'bianji'),
  );
  await ime.send('Input.insertText', { text: '编辑后的中文排队消息' });
  await app.evaluate(() => {
    const fixture = globalThis.followupFixture;
    fixture.previousActive = fixture.host.activeTask;
    fixture.previousActive.status = 'completed';
    fixture.host.activeTask = null;
    fixture.host.changed();
  });
  await page.waitForTimeout(100);
  check(
    'the first held editor stays visible when the current task completes',
    (await card(first).locator('textarea').isVisible()) &&
      (await card(first).locator('textarea').inputValue()) === '编辑后的中文排队消息',
  );
  await card(first).locator('textarea').press('Control+Enter');
  await ime.detach();
  await wait(async () => (await card(first).locator('textarea').count()) === 0);
  check(
    'inline edits persist without replacing the main composer draft',
    (await state()).tasks.find((task) => task.id === first).prompt === '编辑后的中文排队消息' &&
      (await draft().inputValue()) === '主输入框里尚未发送的草稿',
  );
  await app.evaluate(() => {
    const fixture = globalThis.followupFixture;
    fixture.host.activeTask = fixture.previousActive;
    fixture.previousActive.status = 'running';
    fixture.host.changed();
  });
  await page.locator('.composer-stop').waitFor();
  await card(second).locator('summary').click();
  await card(second).locator('[data-testid="queued:up"]').click();
  await wait(async () => (await cards().first().getAttribute('data-queued-id')) === second);
  check(
    'moving a message changes the visible FIFO queue',
    (await cards().nth(1).getAttribute('data-queued-id')) === first,
  );
  await page.getByTestId('nav:activity').click();
  const activityRows = page.locator('#task-activity [data-activity-id]');
  const queuedOrder = () =>
    activityRows.evaluateAll(
      (rows, ids) => rows.map((row) => row.dataset.activityId).filter((id) => ids.includes(id)),
      [first, second],
    );
  await wait(async () => (await queuedOrder()).length === 2);
  check(
    'task activity follows the same manually reordered queue',
    (await queuedOrder()).join() === [second, first].join(),
  );
  await page.locator('[data-window-action="windowBack"]').click();
  await shot('queued-light');
  await card(first).locator('[data-testid="queued:remove"]').click();
  await wait(async () => (await card(first).count()) === 0);
  check(
    'delete removes only the pending message and keeps the draft',
    !(await state()).tasks.some((task) => task.id === first) &&
      (await draft().inputValue()) === '主输入框里尚未发送的草稿',
  );
  await card(second).locator('[data-testid="queued:steer"]').click();
  await wait(
    async () =>
      (await cards().count()) === 0 &&
      (await state()).tasks.find((task) => task.status === 'running')?.updates[0]?.status === 'read',
  );
  check(
    'Steer moves the queued message into the current turn once',
    (await nativeCount()) === 1 &&
      (await state()).tasks.find((task) => task.status === 'running').updates.length === 1,
  );
  check(
    'read acknowledgement appears on the steered message',
    (await page.locator('.update-meta').innerText()).includes(tr('desktop.readAssistant')),
  );
  await send('临时引导当前任务', 'Control+Shift+Enter');
  await wait(async () => (await nativeCount()) >= 2);
  check('the alternate shortcut steers when the default is queue', (await nativeCount()) === 2);
  await settings({ followUpBehavior: 'steer' });
  await send('临时排队下一轮', 'Control+Shift+Enter');
  await wait(async () => (await cards().count()) === 1);
  check('the alternate shortcut queues when the default is steer', (await nativeCount()) === 2);
  await send('普通发送继续引导');
  await wait(async () => (await nativeCount()) >= 3);
  check('normal send retains the configured steer behavior', (await nativeCount()) === 3);

  await app.evaluate(() => {
    globalThis.followupFixture.hold = { method: 'task.steer', text: '延迟确认的补充', entered: false };
  });
  await draft().fill('延迟确认的补充');
  await page.locator('#send-task').click();
  await wait(() => app.evaluate(() => !!globalThis.followupFixture.hold?.entered));
  check(
    'the composer remains editable while a follow-up acknowledgement is pending',
    (await draft().getAttribute('readonly')) === null,
  );
  await draft().fill('回执等待期间');
  const nextDraftIME = await page.context().newCDPSession(page);
  await nextDraftIME.send('Input.imeSetComposition', {
    text: 'caogao',
    selectionStart: 6,
    selectionEnd: 6,
  });
  await app.evaluate(() => globalThis.followupFixture.hold.release(true));
  await wait(() => app.evaluate(() => globalThis.followupFixture.native.length === 4));
  await page.waitForTimeout(100);
  check(
    'a slow acknowledgement leaves the next draft IME composition intact',
    (await draft().inputValue()) === '回执等待期间caogao',
  );
  await nextDraftIME.send('Input.insertText', { text: '写下的下一条草稿' });
  await nextDraftIME.detach();
  await page.waitForTimeout(400);
  check(
    'a successful acknowledgement does not clear newer typed text or its saved draft',
    (await draft().inputValue()) === '回执等待期间写下的下一条草稿' &&
      (await state()).conversationDrafts['demo-conversation'].text === '回执等待期间写下的下一条草稿',
  );

  await app.evaluate(() => {
    globalThis.followupFixture.hold = {
      method: 'task.steer',
      text: '回执失败也要保留的补充',
      entered: false,
    };
  });
  await draft().fill('回执失败也要保留的补充');
  await page.locator('#send-task').click();
  await wait(() => app.evaluate(() => !!globalThis.followupFixture.hold?.entered));
  await draft().fill('失败发生前已经写好的新草稿');
  await app.evaluate(() => globalThis.followupFixture.hold.release(false));
  await page.locator('.queued-message-failed').waitFor();
  check(
    'a failed send keeps both the earlier message and newer draft recoverable',
    (await page.locator('.queued-message-failed').innerText()).includes('回执失败也要保留的补充') &&
      (await draft().inputValue()) === '失败发生前已经写好的新草稿',
  );
  await send('失败发生前已经写好的新草稿');
  check(
    'sending a newer draft does not discard the earlier failed message',
    (await page.locator('.queued-message-failed').innerText()).includes('回执失败也要保留的补充'),
  );
  await draft().fill('删除失败消息时写好的新草稿');
  await page.locator('[data-testid="failed:remove"]').click();
  check(
    'discarding a failed local message leaves newer text intact',
    (await draft().inputValue()) === '删除失败消息时写好的新草稿',
  );

  await settings({ followUpBehavior: 'queue' });
  await send('另一条排队消息，测试长内容在窄窗口中自动换行，按钮仍然可以直接操作。');
  for (const theme of ['light', 'dark']) {
    await settings({ theme });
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
        `${theme}/${width}: queue toolbar and composer fit together`,
        await page.locator('.composer-queue').evaluate((queue) => {
          const box = queue.getBoundingClientRect(),
            composer = document.querySelector('.composer').getBoundingClientRect();
          return (
            Math.abs(box.left - composer.left - 8) <= 1 &&
            Math.abs(box.right - composer.right + 8) <= 1 &&
            box.bottom > composer.top &&
            composer.bottom <= innerHeight
          );
        }),
      );
      await shot(`queued-${theme}-${width}`);
    }
  }
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1440, 900);
    window.webContents.setZoomFactor(2);
  });
  await page.waitForTimeout(150);
  const zoomGeometry = await page.locator('.composer').evaluate((composer) => {
    const box = composer.getBoundingClientRect();
    return { width: innerWidth, height: innerHeight, left: box.left, right: box.right, bottom: box.bottom };
  });
  check(
    '200 percent zoom keeps the composer within the visible viewport',
    zoomGeometry.left >= 0 &&
      zoomGeometry.right <= zoomGeometry.width &&
      zoomGeometry.bottom <= zoomGeometry.height,
  );
  await fs.writeFile(path.join(out, 'zoom-geometry.json'), JSON.stringify(zoomGeometry));
  const nativeZoom = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
  );
  const zoomFile = path.join(out, 'queued-dark-200-percent.png');
  await fs.writeFile(zoomFile, Buffer.from(nativeZoom, 'base64'));
  captures.push(zoomFile);
  const manualState = await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1);
    const f = globalThis.followupFixture;
    const task = f.host.activeTask;
    f.host.manual = true;
    task.status = 'waiting_human';
    task.question = '演示：正在等你在手机上完成验证。';
    task.model.api = 'openai-completions';
    task.intervention = {
      id: 'manual-ui-request',
      kind: 'waiting_human',
      status: 'waiting',
      question: task.question,
      notification: 'local',
      link: 'none',
      createdAt: new Date().toISOString(),
    };
    f.host.state.settings.followUpBehavior = 'steer';
    f.host.state.settings.sendMode = 'enter';
    f.host.modelProfiles.resolve = async (model) => ({ model, key: '', headers: {} });
    f.host.memory.search = async () => [];
    f.host.dialogue.generate = async () => ({
      action: 'answer',
      text: '任务还没结束，正在等手机验证；你也可以继续补充要求。',
    });
    f.host.changed();
    return { taskId: task.id, nativeCount: f.native.length, tasks: f.host.state.tasks.length };
  });
  await page.locator('.composer-continue').waitFor({ state: 'visible' });
  await draft().fill('现在什么情况？');
  await page.locator('#send-task').waitFor({ state: 'visible' });
  check(
    'typing during manual waiting exposes Send instead of Continue',
    (await page.locator('#send-task').isEnabled()) && (await page.locator('.composer-continue').isHidden()),
  );
  await page.locator('#send-task').click();
  await wait(async () =>
    (await state()).tasks
      .find((row) => row.id === manualState.taskId)
      .updates.some((row) => row.text === '现在什么情况？' && row.receipt?.reply?.action === 'answer'),
  );
  const afterManualMessage = await state();
  check(
    'clicking Send while paused answers in the same task without resuming phone input',
    afterManualMessage.manual === true &&
      afterManualMessage.tasks.length === manualState.tasks &&
      (await app.evaluate(() => globalThis.followupFixture.native.length)) === manualState.nativeCount,
  );
  await page.locator('.task-receipt').filter({ hasText: '任务还没结束' }).waitFor();
  await page.locator('.composer-continue').waitFor({ state: 'visible' });
  check(
    'an empty manual-waiting composer retains the explicit Continue action',
    (await page.locator('#send-task').isHidden()) && (await page.locator('.composer-continue').isEnabled()),
  );
  await shot('manual-progress-sent');
  const openingState = await app.evaluate(() => {
    const f = globalThis.followupFixture,
      task = f.host.activeTask;
    f.host.manual = false;
    task.status = 'starting';
    task.updatePhase = 'preparing';
    task.acceptingUpdates = false;
    task.question = null;
    task.intervention.status = 'resolved';
    f.host.dialogue.generate = async () => ({ action: 'steer', text: '按新文件名继续准备。' });
    f.host.changed();
    return { taskId: task.id, tasks: f.host.state.tasks.length, native: f.native.length };
  });
  await draft().fill('文件改成 startup-report.json');
  await page.locator('#send-task').waitFor({ state: 'visible' });
  await page.locator('#send-task').click();
  await wait(async () =>
    (await state()).tasks
      .find((t) => t.id === openingState.taskId)
      .updates.some((u) => u.text === '文件改成 startup-report.json' && u.coordination?.action === 'steer'),
  );
  const afterOpening = await state();
  check(
    'clicking Send during startup queues an update on the same task instead of creating a new task',
    afterOpening.tasks.length === openingState.tasks &&
      (await app.evaluate(() => globalThis.followupFixture.native.length)) === openingState.native,
  );
  await app.evaluate(() => {
    const f = globalThis.followupFixture,
      task = f.host.activeTask;
    task.status = 'running';
    task.updatePhase = 'open';
    task.acceptingUpdates = true;
    f.host.changed();
  });
  await wait(
    async () =>
      (await app.evaluate(() => globalThis.followupFixture.native.length)) === openingState.native + 1,
  );
  check(
    'the startup correction reaches the same worker exactly once after its inbox opens',
    (await app.evaluate(() => globalThis.followupFixture.native.at(-1).text)) ===
      '文件改成 startup-report.json',
  );
  await shot('startup-update-sent');
  check(
    'no real model or phone execution is started by the fixture',
    await app.evaluate(() => globalThis.followupFixture.starts === 0),
  );
  check('no renderer errors', errors.length === 0);
  for (const entry of manifest.sources)
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(entry.file))
        .digest('hex'),
      entry.sha256,
      'Source changed: ' + entry.file,
    );
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        scope:
          'Actual Electron renderer, real AppHost queue/steer/edit/remove/reorder/persistence, synthetic native inbox acknowledgements. No provider calls, ADB or physical phone input.',
        language,
        sourceSnapshotId: manifest.sourceSnapshotId,
        checks,
        captures,
        errors,
        testSha256: createHash('sha256')
          .update(await fs.readFile(import.meta.filename))
          .digest('hex'),
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ language, checks: checks.length, screenshots: captures.length, errors }));
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app
    .evaluate(async () => {
      const fixture = globalThis.followupFixture;
      if (fixture) {
        fixture.hold?.release?.(false);
        await fixture.host.close();
      }
    })
    .catch(() => {});
  await app.close();
}
