import { verificationFiles, verifyPackagedFiles } from '../../../scripts/lib/layout.mjs';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const language = process.argv[2] || 'zh-CN',
  version = JSON.parse(await fs.readFile('package.json', 'utf8')).version,
  out = path.resolve(
    process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`,
    language,
    'conversation',
  ),
  dataDir = path.resolve(process.env.KAKA_UI_DATA || `.kaka/conversation-ui-v${version}-${language}`),
  sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
assert.ok(['zh-CN', 'en'].includes(language));
const sourceFiles = await verificationFiles();
const fingerprint = () =>
  Promise.all(sourceFiles.map(async (file) => ({ file, sha256: sha(await fs.readFile(file)) })));
const source = await fingerprint();
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const turn = (id, sessionId, prompt, result, minute) => ({
  id,
  sessionId,
  title: prompt,
  prompt,
  result,
  source: 'desktop',
  status: 'completed',
  executionMode: 'conversation',
  createdAt: `2026-11-04T12:0${minute}:00.000Z`,
  endedAt: `2026-11-04T12:0${minute}:30.000Z`,
  devices: { deviceIds: [] },
  model: { name: 'UI fixture', model: 'fixture' },
  steps: [],
  screenshots: [],
  archived: false,
});
const flightTable = [
  '| 航班 | 起降 | 机场 | 展示价 |',
  '|---|---|---|---:|',
  '| 吉祥 HO1119 | 08:25–11:55 | 浦东T2→天府T2 | **¥450**（经济舱1.7折，页面标注“少量”） |',
  '| 南航 CZ8233 | 07:50–11:25 | 浦东T2→天府T2 | **¥450**（经济舱2.2折） |',
  '| 海南航空 HU7427 | 15:00–18:35 | 浦东T2→天府T2 | **¥450**（经济舱2.2折，晚餐） |',
];
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language,
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dataDir, 'no-phone-access.exe'),
    },
    onboardingDone: true,
    sessions: [
      { id: 'dialog', deviceIds: [] },
      { id: 'separate', deviceIds: [] },
    ],
    models: [
      { id: 'fixture', name: 'UI fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1', vision: true },
    ],
    selectedModel: 'fixture',
    tasks: [
      turn(
        'second',
        'dialog',
        '列出价格最低的三个不同航班',
        '### 最低三个不同航班（均为直飞，浦东T2→天府T2）\n\n' + flightTable.join('\n'),
        2,
      ),
      turn('other', 'separate', '另一段独立对话', 'Separate conversation.', 1),
      turn(
        'first',
        'dialog',
        '这段对话的标题',
        '第一轮回复。\n\n' + '这段文字用于核对长会话的阅读位置。\n\n'.repeat(28),
        0,
      ),
    ],
  }),
);
const env = { ...process.env, KAKA_DATA_DIR: dataDir };
if (process.env.KAKA_UI_EXE) delete env.KAKA_NODE;
else env.KAKA_NODE = process.execPath;
const app = await electron.launch({
  executablePath: process.env.KAKA_UI_EXE || electronPath,
  args: process.env.KAKA_UI_EXE ? [] : ['.'],
  env,
  timeout: 40000,
});
const checks = [],
  captures = [],
  errors = [];
const check = (name, value) => {
  assert.ok(value, name);
  checks.push(name);
};
try {
  const page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  const state = () => page.evaluate(() => window.kaka.invoke('state'));
  // Exercise real submit/persist/stop without launching a provider or phone.
  // Streamed task states below are supplied explicitly by this UI fixture.
  await page.evaluate(() => window.kaka.invoke('queue.pause'));
  const click = async (action) => {
    await page.locator(`[data-testid="${action}"]`).first().click();
    await page.waitForTimeout(100);
  };
  const waitFor = async (fn) => {
    for (let i = 0; i < 70; i++) {
      if (await fn()) return;
      await page.waitForTimeout(100);
    }
    throw Error('Conversation state timeout');
  };
  const shot = async (name) => {
    await page.locator('#toast.visible').waitFor({ state: 'hidden', timeout: 7000 });
    await page.waitForTimeout(200);
    const file = path.join(out, name + '.png');
    await page.screenshot({ path: file });
    captures.push({ name, file, sha256: sha(await fs.readFile(file)) });
    check(
      name + ': no horizontal overflow',
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    );
  };
  const push = (snapshot) =>
    app.evaluate(
      ({ BrowserWindow }, snapshot) => BrowserWindow.getAllWindows()[0].webContents.send('state', snapshot),
      snapshot,
    );
  check('legacy repeated turns appear once in recent list', (await page.locator('.recent').count()) === 2);
  await page.locator('.recent[data-id="second"]').click();
  check('opening latest turn shows earlier messages', (await page.locator('.user-message').count()) === 2);
  check('header retains first title', (await page.locator('.page-title').textContent()) === '这段对话的标题');
  const messages = page.locator('.messages');
  await messages.evaluate((el) => {
    el.scrollTop = 0;
  });
  await shot('continuous');
  const textPoint = (locator, offset) =>
    locator.evaluate((el, offset) => {
      const caret = document.createRange();
      caret.setStart(el.firstChild, offset);
      caret.collapse(true);
      const rect = caret.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    }, offset);
  const start = await textPoint(page.locator('.user-message').first(), 1);
  // End one character beyond the asserted prefix. Fractional glyph coordinates
  // can otherwise round to the preceding character on Windows display scaling.
  const end = await textPoint(page.locator('.answer-body p').first(), 4);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection().toString());
  await fs.writeFile(
    path.join(out, 'drag-selection.json'),
    JSON.stringify({ start, end, selected }, null, 2),
  );
  check(
    'drag can select from a user message into its reply',
    selected.includes('段对话的标题') && selected.includes('第一轮'),
  );
  await page.evaluate(() => {
    document.addEventListener(
      'copy',
      (event) => {
        event.preventDefault();
        document.body.dataset.copiedSelection = getSelection().toString();
      },
      { once: true },
    );
  });
  await page.keyboard.press('ControlOrMeta+c');
  check(
    'the copy shortcut uses the selected text',
    (await page.locator('body').getAttribute('data-copied-selection')) === selected,
  );
  await page.evaluate(() => getSelection().removeAllRanges());
  const flightReply = page.locator('[data-message-id="assistant-second"] .answer-body');
  const historicalTable = flightReply.getByRole('table');
  check(
    'a saved Markdown reply renders four labeled columns and three flight rows',
    (await historicalTable.getByRole('columnheader').allTextContents()).join(',') ===
      '航班,起降,机场,展示价' &&
      (await historicalTable.locator('tbody tr').count()) === 3 &&
      (await historicalTable.locator('tbody td strong').allTextContents()).every(
        (price) => price === '¥450',
      ) &&
      (await historicalTable
        .getByRole('columnheader', { name: '展示价' })
        .evaluate((cell) => getComputedStyle(cell).textAlign)) === 'right',
  );
  const tableShot = async (name) => {
    const file = path.join(out, name + '.png');
    await flightReply.scrollIntoViewIfNeeded();
    await flightReply.screenshot({ path: file, scale: 'css' });
    captures.push({ name, file, sha256: sha(await fs.readFile(file)) });
  };
  await tableShot('conversation-table');
  const tableState = await state();
  const previewTable = (replyPreview, settings = tableState.settings) =>
    push({
      ...tableState,
      settings,
      tasks: tableState.tasks.map((task) =>
        task.id === 'second' ? { ...task, status: 'running', result: '', replyPreview } : task,
      ),
    });
  const [tableHeader, tableSeparator, firstRow] = flightTable;
  await previewTable(`${tableHeader}\n|---|---|`);
  await flightReply.getByText(tableHeader, { exact: false }).waitFor();
  check(
    'partial table delimiters remain visible as text',
    (await flightReply.getByRole('table').count()) === 0,
  );
  await previewTable([tableHeader, tableSeparator, firstRow].join('\n'));
  await historicalTable.waitFor();
  check(
    'a table appears during streaming after all delimiter columns arrive',
    (await flightReply.locator('tbody tr').count()) === 1,
  );
  const wideTable = [
    '航班 | 起降 | 机场 | 价格 | 舱位 | 行李 | 退改 | 备注',
    ':--- | :---: | --- | ---: | --- | --- | --- | ---',
    '| 吉祥 HO1119 | 08:25–11:55 | 浦东T2→天府T2 | **¥450** | 经济舱 | 20kg | 改期 \\| 退款 | `直飞` |',
    '| 南航 CZ8233 | 07:50–11:25 | 浦东T2→天府T2 | ¥450 | 经济舱 | 20kg | 不可退 | <b>余票少</b> |',
  ].join('\n');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
  const compactSettings = { ...tableState.settings, textScale: 200, theme: 'dark' };
  await previewTable(wideTable, compactSettings);
  await flightReply.getByText('改期 | 退款', { exact: true }).waitFor();
  check(
    'table cells retain inline styles and escaped pipes while raw HTML displays as text',
    (await flightReply.getByRole('columnheader').count()) === 8 &&
      (await flightReply.locator('code').textContent()) === '直飞' &&
      (await flightReply.locator('strong').textContent()) === '¥450' &&
      (await flightReply.getByText('<b>余票少</b>', { exact: true }).count()) === 1 &&
      (await flightReply.locator('b').count()) === 0,
  );
  const wideTableScroll = flightReply.locator('.answer-table');
  await wideTableScroll.scrollIntoViewIfNeeded();
  await wideTableScroll.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.answer-table')?.scrollLeft > 0);
  check(
    'wide tables scroll by keyboard at minimum window size and 200 percent text',
    await wideTableScroll.evaluate((el) => {
      const viewport = el.closest('.messages');
      return viewport.scrollWidth === viewport.clientWidth && el.scrollWidth > el.clientWidth;
    }),
  );
  await wideTableScroll.evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await tableShot('conversation-table-compact-dark');
  const scrollLeft = await wideTableScroll.evaluate((el) => el.scrollLeft);
  await previewTable(
    wideTable + '\n| 追加航班 | 19:00–21:00 | 浦东T2→天府T2 | ¥500 | 经济舱 | 20kg | 不可退 | |',
    compactSettings,
  );
  await flightReply.getByRole('cell', { name: '追加航班' }).waitFor();
  check(
    'appending a streamed row preserves the focused table and its horizontal position',
    await wideTableScroll.evaluate(
      (el, position) => position > 0 && el.scrollLeft === position && document.activeElement === el,
      scrollLeft,
    ),
  );
  const fencedExample = flightTable.join('\n');
  await previewTable(['```text', fencedExample, '```'].join('\n'));
  await flightReply.locator('pre code').waitFor();
  check(
    'fenced table examples remain literal',
    (await flightReply.getByRole('table').count()) === 0 &&
      (await flightReply.locator('pre code').textContent()) === fencedExample,
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await push(tableState);
  await historicalTable.waitFor();
  check('history and streaming table checks complete without renderer errors', errors.length === 0);
  console.log('Conversation table checks passed.');
  const draft = page.locator('#draft');
  const send = page.locator('#send-task');
  await messages.evaluate((el) => {
    el.scrollTop = 112;
  });
  const readingTop = await messages.evaluate((el) => el.scrollTop);
  const earlierTurn = await page.locator('[data-turn-id="first"]').elementHandle();
  const live = await state();
  const latest = live.tasks.find((task) => task.id === 'second');
  latest.result += '\n\n新到的一段回复。';
  await push(live);
  await page.getByText('新到的一段回复。', { exact: true }).waitFor({ state: 'attached' });
  check(
    'new replies leave earlier reading position and message nodes in place',
    (await messages.evaluate((el) => el.scrollTop)) === readingTop &&
      (await earlierTurn.evaluate((el) => el.isConnected)),
  );
  await draft.fill('只给当前会话');
  await page.locator('.recent[data-id="other"]').click();
  check('another conversation opens with its own empty draft', (await draft.inputValue()) === '');
  await draft.fill('只给另一个会话');
  await page.locator('.recent[data-id="second"]').click();
  check('switching back restores the conversation draft', (await draft.inputValue()) === '只给当前会话');
  check(
    'switching back restores the reading position',
    (await messages.evaluate((el) => el.scrollTop)) === readingTop,
  );
  await page.locator('[data-testid="latest"]').click();
  check(
    'jump to latest follows the end of the transcript',
    (await messages.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)) < 2,
  );
  latest.result += '\n\n跟到这一段新回复。';
  await push(live);
  await page.getByText('跟到这一段新回复。', { exact: true }).waitFor({ state: 'attached' });
  check(
    'the transcript follows new replies after jumping to the end',
    (await messages.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)) < 2,
  );
  await page.reload();
  await page.waitForSelector('.shell');
  check('the selected conversation draft survives reload', (await draft.inputValue()) === '只给当前会话');
  await page.locator('.recent[data-id="other"]').click();
  check(
    'the second conversation draft also survives reload',
    (await draft.inputValue()) === '只给另一个会话',
  );
  await page.locator('.recent[data-id="second"]').click();
  await draft.fill('');
  const long = '\n' + '中'.repeat(10000) + 'END';
  await draft.focus();
  await page.evaluate((text) => document.execCommand('insertText', false, text), long);
  check(
    'long text remains intact and send stays enabled without an artificial limit',
    (await draft.inputValue()) === long &&
      !(await send.isDisabled()) &&
      !(await page.locator('#draft-limit').isVisible()),
  );
  await waitFor(async () => (await state()).conversationDrafts?.dialog?.text === long);
  await page.reload();
  await page.waitForSelector('.shell');
  check('the entire long draft survives reload', (await draft.inputValue()) === long);
  check('saving a long draft does not send it', (await state()).tasks.length === 3);
  await draft.fill('');
  await draft.focus();
  const editor = await draft.elementHandle();
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 });
  check('uncommitted IME text cannot be sent', await send.isDisabled());
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  check(
    'host refresh preserves the focused editor during composition',
    await editor.evaluate((field) => field === document.activeElement && field.value === 'zhongwen'),
  );
  const followUp = '第三轮，继续刚才的话题。';
  await ime.send('Input.insertText', { text: followUp });
  check('confirmed Chinese replaces the preedit text', (await draft.inputValue()) === followUp);
  await draft.press('Enter');
  await waitFor(async () => (await state()).tasks.length === 4);
  const submitted = (await state()).tasks[0];
  check('Enter sends the committed text exactly once', submitted.prompt === followUp);
  check('follow-up uses the same model session', submitted.sessionId === 'dialog');
  check('follow-up retains original title', submitted.title === '这段对话的标题');
  check(
    'a submitted execution job removes its conversation from recents',
    (await page.locator('.recent').count()) === 1,
  );
  check('all three user messages remain visible', (await page.locator('.user-message').count()) === 3);
  await shot('follow-up');
  await page.reload();
  await page.waitForSelector('.shell');
  check(
    'reload restores one entry and complete conversation',
    (await page.locator('.recent').count()) === 1 && (await page.locator('.user-message').count()) === 3,
  );
  await page.evaluate(() => {
    localStorage.setItem('task', 'first');
  });
  await page.reload();
  await page.waitForSelector('.shell');
  check(
    'legacy saved first-turn pointer opens latest conversation',
    (await page.locator('.user-message').count()) === 3,
  );
  check(
    'pending turn retains visible cancellation',
    await page.locator('.composer-wrap [data-testid="stop"]').isVisible(),
  );
  await click('stop');
  await waitFor(async () => (await state()).tasks.find((t) => t.id === submitted.id).status === 'canceled');
  const conversationMenu = page.locator('.conversation-menu');
  await conversationMenu.locator('summary').click();
  check(
    'the conversation menu contains Rename, Archive and Workspace files without a details dialog',
    (await conversationMenu.locator('.menu-content button').count()) === 3 &&
      (await conversationMenu.locator('[data-testid="rename"]').isVisible()) &&
      (await conversationMenu.locator('[data-testid="archive"]').isVisible()) &&
      (await conversationMenu.locator('[data-testid="openWorkspace"]').innerText()) ===
        (language === 'en' ? 'Workspace files' : '工作区文件') &&
      !(await page.locator('.modal').count()),
  );
  await shot('conversation-menu');
  check(
    'the open conversation menu keeps its horizontal ellipsis icon',
    await conversationMenu.locator('summary svg').evaluate((el) => getComputedStyle(el).transform === 'none'),
  );
  await page.keyboard.press('Escape');
  check(
    'Escape dismisses the conversation menu and restores its trigger focus',
    (await conversationMenu.getAttribute('open')) === null &&
      (await conversationMenu.locator('summary').evaluate((el) => el === document.activeElement)),
  );
  await conversationMenu.locator('summary').press('Enter');
  await app.evaluate(({ shell }) => {
    const original = shell.openPath;
    globalThis.workspaceOpens = [];
    shell.openPath = async (directory) => {
      try {
        const result = await original(directory);
        globalThis.workspaceOpens.push({ directory, result });
        return result;
      } finally {
        shell.openPath = original;
      }
    };
  });
  await conversationMenu.locator('[data-testid="openWorkspace"]').click();
  await waitFor(() => app.evaluate(() => globalThis.workspaceOpens.length === 1));
  const openedWorkspace = await app.evaluate(() => globalThis.workspaceOpens[0]);
  check(
    'Workspace files opens this app profile workspace through the native file manager',
    path.resolve(openedWorkspace.directory) === path.join(dataDir, 'workspace') &&
      openedWorkspace.result === '' &&
      (await fs.stat(openedWorkspace.directory)).isDirectory(),
  );
  check('opening workspace dismisses the menu', (await conversationMenu.getAttribute('open')) === null);
  await conversationMenu.locator('summary').click();
  await conversationMenu.locator('[data-testid="rename"]').click();
  const rename = page.locator('#edit-value');
  await rename.fill('连续对话测试');
  for (const imeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    await rename.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ...imeEvent });
    assert.ok(await rename.isVisible(), 'IME Enter keeps the rename dialog open');
  }
  check(
    'IME Enter keeps the draft title in the dialog without saving it',
    (await rename.inputValue()) === '连续对话测试' &&
      (await state()).tasks.every((task) => task.title !== '连续对话测试'),
  );
  await click('saveRename');
  await waitFor(async () =>
    (await state()).tasks.filter((t) => t.sessionId === 'dialog').every((t) => t.title === '连续对话测试'),
  );
  check(
    'rename applies to all saved turns',
    (await state()).sessions.find((s) => s.id === 'dialog').title === '连续对话测试',
  );
  check(
    'renaming keeps the other conversation title intact',
    (await state()).tasks.find((t) => t.id === 'other').title === '另一段独立对话',
  );
  await conversationMenu.locator('summary').click();
  await conversationMenu.locator('[data-testid="archive"]').click();
  await waitFor(async () =>
    (await state()).tasks.filter((t) => t.sessionId === 'dialog').every((t) => t.archived),
  );
  await waitFor(async () => (await page.locator('.recent').count()) === 1);
  check(
    'the header menu archives the current conversation and keeps the other conversation intact',
    !(await state()).tasks.find((t) => t.id === 'other').archived &&
      (await page.locator('.recent').count()) === 1,
  );
  await conversationMenu.locator('summary').click();
  await conversationMenu.locator('[data-testid="archive"]').click();
  await waitFor(async () =>
    (await state()).tasks.filter((t) => t.sessionId === 'dialog').every((t) => !t.archived),
  );
  await click('nav:history');
  check(
    'history counts conversations rather than execution turns',
    (await page.locator('.history-row').count()) === 2,
  );
  const search = page.locator('#history-search');
  await search.focus();
  const searchEditor = await search.elementHandle();
  await ime.send('Input.imeSetComposition', { text: 'yingwen', selectionStart: 7, selectionEnd: 7 });
  check(
    'conversation search keeps the IME editor and existing results during preedit',
    (await searchEditor.evaluate((field) => field === document.activeElement && field.value === 'yingwen')) &&
      (await page.locator('.history-row').count()) === 2,
  );
  await ime.send('Input.insertText', { text: '英文怎么写' });
  check(
    'conversation search commits Chinese without retaining pinyin',
    (await search.inputValue()) === '英文怎么写',
  );
  check(
    'search finds an earlier message without a duplicate row',
    (await page.locator('.history-row').count()) === 1,
  );
  await shot('history-search');
  await page.locator('.history-row .icon-button').click();
  await waitFor(async () =>
    (await state()).tasks.filter((t) => t.sessionId === 'dialog').every((t) => t.archived),
  );
  await waitFor(
    async () =>
      (await page.locator('.history-row').count()) === 0 && (await page.locator('.recent').count()) === 1,
  );
  check(
    'archiving hides the entire conversation',
    (await page.locator('.history-row').count()) === 0 && (await page.locator('.recent').count()) === 1,
  );
  await page.locator('#history-archived').check();
  await page.locator('.history-row .icon-button').click();
  await waitFor(async () =>
    (await state()).tasks.filter((t) => t.sessionId === 'dialog').every((t) => !t.archived),
  );
  const newControl = await page.locator('[data-testid="new"]').first().boundingBox();
  await page.mouse.move(newControl.x + newControl.width / 2, newControl.y + newControl.height / 2);
  await page.mouse.down();
  await page.evaluate(() =>
    window.kaka.onState(() => {
      document.body.dataset.navigationSnapshotReceived = 'true';
    }),
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.navigationSnapshotReceived === 'true');
  await page.mouse.up();
  await page.locator('#draft').waitFor({ state: 'visible', timeout: 2000 });
  check(
    'a snapshot between press and release preserves the New conversation navigation click',
    await page.locator('#draft').isVisible(),
  );
  await page.locator('#draft').fill('明确新建的另一项任务');
  const button = await send.boundingBox();
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  await page.evaluate(() => {
    window.kaka.onState((snapshot) => {
      if (snapshot.settings.theme === 'light') document.body.dataset.themeUpdateReceived = 'true';
    });
  });
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await page.waitForFunction(() => document.body.dataset.themeUpdateReceived === 'true');
  await page.mouse.up();
  await waitFor(async () => (await state()).tasks.length === 5);
  check(
    'a refresh between press and release preserves Send click',
    (await state()).tasks[0].prompt === '明确新建的另一项任务',
  );
  check('explicit New starts a separate session', (await state()).tasks[0].sessionId !== 'dialog');
  check(
    'an explicit new execution job also stays out of recent chats',
    (await page.locator('.recent').count()) === 1,
  );
  await shot('explicit-new');
  await click('stop');
  await click('nav:history');
  await page.locator('.history-main').filter({ hasText: '连续对话测试' }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1080, 720));
  await page.locator('.messages').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await shot('compact');
  await conversationMenu.locator('summary').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
  await page.waitForTimeout(100);
  check(
    'resizing an open conversation menu keeps both actions visible and clickable',
    await conversationMenu.locator('.menu-content').evaluate((menu) => {
      const rect = menu.getBoundingClientRect();
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        [...menu.querySelectorAll('button')].every((button) => {
          const box = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })
      );
    }),
  );
  await shot('conversation-menu-minimum-light');
  await draft.click();
  check(
    'clicking outside dismisses the conversation menu',
    (await conversationMenu.getAttribute('open')) === null,
  );
  await page.locator('.messages').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await shot('minimum');
  await page.evaluate(() => window.kaka.invoke('settings.save', { textScale: 200 }));
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '200');
  check(
    'the composer keeps its first line readable at minimum width and 200 percent text',
    await draft.evaluate((input) => {
      const style = getComputedStyle(input);
      return (
        input.clientHeight + 1 >=
        parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
      );
    }),
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { textScale: 100 }));
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '100');
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await shot('dark');
  const contextBytes = (await fs.readFile('dist/apps/desktop/resources/icon.png')).toString('base64');
  await app.evaluate(({ ipcMain }, data) => {
    const original = ipcMain._invokeHandlers.get('command');
    ipcMain.removeHandler('command');
    ipcMain.handle('command', (event, method, args) => {
      if (method === 'screen.context') {
        // The renderer still has the thumbnail, but the host has evicted the reference.
        return {
          id: 'evicted-context',
          serial: 'fixture-phone',
          mimeType: 'image/png',
          data,
          capturedAt: new Date().toISOString(),
        };
      }
      return original(event, method, args);
    });
  }, contextBytes);
  await draft.fill('保留这段草稿');
  await click('attachScreen');
  await send.click();
  await page.locator('#expired-attachment').waitFor();
  check(
    'an evicted screen keeps the draft and offers both attachment recovery actions',
    (await draft.inputValue()) === '保留这段草稿' &&
      (await send.isDisabled()) &&
      (await page.locator('.attachment-row [data-testid="attachScreen"]').isVisible()) &&
      (await page.locator('.attachment-row [data-testid="removeAttachment"]').isVisible()),
  );
  await click('removeAttachment');
  await send.click();
  await waitFor(async () => (await state()).tasks[0].prompt === '保留这段草稿');
  check(
    'removing the expired screen sends the text in the same conversation',
    (await state()).tasks[0].sessionId === 'dialog',
  );
  await click('stop');
  await click('new');
  const delayedPrompt = '立即显示发送的消息';
  await app.evaluate(({ ipcMain }, prompt) => {
    const original = ipcMain._invokeHandlers.get('command');
    const fixture = (globalThis.delayedSubmission = { attempts: [] });
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      if (method === 'task.submit' && args.prompt.trim() === prompt) {
        fixture.attempts.push(args.requestId);
        if (!(await new Promise((resolve) => (fixture.release = resolve))))
          throw Error('Fixture storage failure');
      }
      return original(event, method, args);
    });
  }, delayedPrompt);
  await page.evaluate(() => window.kaka.invoke('settings.save', { sendMode: 'modifier' }));
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.waitForFunction(
    (key) => document.querySelector('#send-task')?.title.includes(key),
    process.platform === 'darwin' ? '⌘+Enter' : 'Ctrl+Enter',
  );
  await draft.fill(delayedPrompt);
  await draft.press('Enter');
  check(
    'custom send shortcut leaves Enter for a new line',
    (await draft.inputValue()) === delayedPrompt + '\n',
  );
  await draft.press(modifier + '+Enter');
  await page.locator('.reply-loading').waitFor();
  check(
    'send clears the composer and shows the pending turn immediately',
    (await draft.inputValue()) === '' &&
      (await page.locator('.user-message').textContent()) === delayedPrompt &&
      (await page.locator('.composer-stop').isEnabled()) &&
      !(await send.isVisible()),
  );
  await shot('sending');
  await waitFor(() => app.evaluate(() => !!globalThis.delayedSubmission.release));
  await app.evaluate(() => globalThis.delayedSubmission.release(false));
  await waitFor(async () => (await draft.inputValue()) === delayedPrompt + '\n');
  check(
    'a rejected send restores the draft and removes the temporary turn',
    (await page.locator('.user-message').count()) === 0 && (await send.isEnabled()),
  );
  await draft.press(modifier + '+Enter');
  await waitFor(() => app.evaluate(() => globalThis.delayedSubmission.attempts.length === 2));
  check(
    'retry keeps the original submission identity',
    await app.evaluate(() => new Set(globalThis.delayedSubmission.attempts).size === 1),
  );
  await app.evaluate(() => globalThis.delayedSubmission.release(true));
  await waitFor(async () => (await state()).tasks[0].prompt === delayedPrompt);
  const snapshot = await state();
  const liveTurn = { ...snapshot.tasks[0], status: 'running', question: null, acceptingUpdates: true };
  const showTurn = (patch = {}, additional = [], top = {}) =>
    app.evaluate(
      ({ BrowserWindow }, next) => {
        BrowserWindow.getAllWindows()[0].webContents.send('state', next);
      },
      { ...snapshot, ...top, tasks: [...additional, { ...liveTurn, ...patch }, ...snapshot.tasks.slice(1)] },
    );
  await showTurn();
  await page.locator('.reply-loading').waitFor();
  check(
    'GUI shows immediate processing feedback without a canned host message',
    (await page.locator('.task-receipt').count()) === 0,
  );
  check(
    'only one message remains after the host accepts it',
    (await page.locator('.user-message').count()) === 1,
  );
  const partial = '这是第一段实时回复。';
  const updateReceipt = {
    createdAt: new Date().toISOString(),
    mode: 'steer',
    text: language === 'en' ? 'Got your update: use the official website.' : '收到补充：改用官网。',
  };
  await showTurn({
    updates: [{ id: 'receipt-steer', text: '改用官网', status: 'sending', receipt: updateReceipt }],
  });
  await page.locator('.update-meta').waitFor();
  check(
    'GUI immediately shows steer delivery status and suppresses legacy canned receipts',
    (await page.locator('.update-meta').textContent()).includes(language === 'en' ? 'Sending' : '发送') &&
      (await page.locator('.task-receipt').count()) === 0,
  );
  await shot('steer-receipt');
  const naturalReply =
    language === 'en'
      ? 'I will check the official download page first, as you requested.'
      : '明白，我会先看官方的下载入口。';
  await showTurn({
    updates: [
      {
        id: 'receipt-steer',
        text: '改用官网',
        status: 'sending',
        receipt: {
          ...updateReceipt,
          reply: { text: naturalReply },
        },
      },
    ],
  });
  await page.locator('.task-receipt').filter({ hasText: naturalReply }).waitFor();
  check(
    'foreground conversation can respond while the executor still awaits its inbox',
    (await page.locator('.update-meta').textContent()).includes(language === 'en' ? 'Sending' : '发送'),
  );
  await shot('foreground-reply');
  await showTurn();
  await showTurn({ replyPreview: partial });
  await page.locator('.answer-body').filter({ hasText: partial }).waitFor();
  check(
    'first visible reply text replaces the loading indicator',
    (await page.locator('.reply-loading').count()) === 0,
  );
  const queued = { ...liveTurn, id: 'queued-follow-up', prompt: '排到下一轮的消息', status: 'queued' };
  await showTurn({ replyPreview: partial }, [queued]);
  await page.locator('.composer-queue').waitFor();
  check(
    'a queued follow-up sits above the composer with its own cancel control',
    (await page.locator('.composer-queue').textContent()).includes(queued.prompt) &&
      (await page
        .locator('.composer-queue [data-testid="queued:remove"][data-id="queued-follow-up"]')
        .isVisible()) &&
      (await page.locator('.transcript .user-message').count()) === 1,
  );
  await shot('streaming');
  const intervention = {
    id: 'ui-help-1',
    status: 'waiting',
    kind: 'waiting_human',
    notification: 'sent',
    link: 'preparing',
    createdAt: new Date().toISOString(),
    device: 'fixture-phone',
  };
  const help = {
    status: 'waiting_human',
    source: 'wechat',
    question: '演示：请在手机上完成验证。',
    intervention,
  };
  await showTurn(help, [], { manual: true });
  await page.locator('.question strong').waitFor();
  await draft.fill('现在什么情况？');
  check(
    'manual waiting leaves the composer editable and send enabled',
    !(await draft.getAttribute('readonly')) &&
      (await send.isEnabled()) &&
      (await send.isVisible()) &&
      (await page.locator('.composer-continue').isHidden()),
  );
  check(
    'manual waiting explicitly says the task is unfinished',
    (await page.locator('.question').innerText()).includes(
      language === 'en' ? 'Task unfinished' : '任务未完成',
    ),
  );
  check(
    'manual waiting shows link preparation without blocking conversation',
    (await page.locator('.question [role="status"]').innerText()).includes(
      language === 'en' ? 'Preparing the operation link' : '正在准备操作链接',
    ),
  );
  check(
    'continue is bound to the current intervention',
    (await page.locator('.composer-continue').getAttribute('data-intervention')) === intervention.id,
  );
  await shot('waiting-human-link-preparing');
  await showTurn(
    { ...help, intervention: { ...intervention, notification: 'unknown', link: 'failed' } },
    [],
    { manual: true },
  );
  await page.locator('[data-testid="resendHelpLink"]').waitFor();
  check(
    'failed request delivery and failed link remain visible with a retry action',
    (await page.locator('.question [role="status"]').innerText()).includes(
      language === 'en' ? 'unconfirmed' : '未能确认送达',
    ) &&
      (await page.locator('[data-testid="resendHelpLink"]').getAttribute('data-intervention')) ===
        intervention.id,
  );
  await shot('waiting-human-link-failed');
  await showTurn(
    {
      status: 'completed',
      result: partial,
      continuationError: 'Synthetic unavailable destination',
      continuationRecovery: 'waiting',
    },
    [],
    { manual: false },
  );
  await page.locator('.reply-problem[role="status"]').waitFor();
  check(
    'a failed continuation visibly explains that its update is retained and awaits recovery',
    (await page.locator('.reply-problem[role="status"]').innerText()).includes(
      language === 'en' ? 'executor has not received' : '补充尚未交给执行者',
    ),
  );
  await shot('continuation-awaiting-recovery');
  await showTurn(
    {
      status: 'completed',
      result: partial,
      continuationError: 'Synthetic interrupted update',
      continuationRecovery: 'interrupted',
    },
    [],
    { manual: false },
  );
  check(
    'a restart-interrupted update is visible without claiming it will replay automatically',
    (await page.locator('.reply-problem[role="status"]').innerText()).includes(
      language === 'en' ? 'app restarted' : '应用重启',
    ),
  );
  await shot('continuation-interrupted');
  await draft.fill('');
  await showTurn({ replyPreview: partial, status: 'stopping' });
  await waitFor(() => page.locator('.composer-stop').isDisabled());
  check(
    'stopping keeps the partial answer and prevents repeat cancellation',
    (await page.locator('.answer-body').textContent()) === partial && !(await send.isVisible()),
  );
  await showTurn({ result: partial, status: 'canceled' });
  await send.waitFor();
  check(
    'a stopped turn keeps its text and returns the send control',
    (await page.locator('.answer-body').textContent()) === partial &&
      (await page.locator('.composer-stop').count()) === 0,
  );
  await page.evaluate((id) => window.kaka.invoke('task.stop', { id }), liveTurn.id);
  check('no renderer errors', errors.length === 0);
  check('no model or phone execution', (await state()).service.status === 'stopped');
  assert.deepEqual(await fingerprint(), source);
  if (process.env.KAKA_UI_EXE) {
    await verifyPackagedFiles(path.join(path.dirname(process.env.KAKA_UI_EXE), 'resources/app'));
  }
  const receipt = {
    checkedAt: new Date().toISOString(),
    scope: 'Isolated packaged UI/library state; no phone or model execution',
    source,
    checks,
    captures,
    errors,
    packaged: !!process.env.KAKA_UI_EXE,
  };
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ language, checks: checks.length, captures: captures.length, errors }));
} catch (error) {
  const window = app.windows()[0];
  await window?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  const ownedProcess = app.process();
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => true,
    ),
    new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
  ]);
  if (!closed) ownedProcess.kill();
}
