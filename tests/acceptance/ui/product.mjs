import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';

const executablePath = process.env.KAKA_UI_EXE;
const out = path.resolve(process.env.KAKA_UI_OUT || 'artifacts/qa/product');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-product-'));
const stateFile = path.join(dir, 'state.json');
const archiveId = randomUUID();
const exclusive = randomUUID();
const shared = randomUUID();
const kept = randomUUID();
const checks = [];
const errors = [];
const check = (name, condition) => {
  assert.ok(condition, name);
  checks.push(name);
};
let probes = 0;
const provider = http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'cache-control': 'public, max-age=3600' });
    return res.end(Buffer.alloc(64 * 1024, 42));
  }
  const body = [];
  for await (const chunk of req) body.push(chunk);
  const request = JSON.parse(Buffer.concat(body));
  const code = request.messages[0].content.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
  probes++;
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            tool_calls: [
              { function: { name: 'kaka_connection_check', arguments: JSON.stringify({ code }) } },
            ],
          },
        },
      ],
    }),
  );
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${provider.address().port}`;
const record = (id, title, archived, attachments) => ({
  id,
  sessionId: id,
  title,
  archived,
  status: 'completed',
  attachments,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  source: 'desktop',
  screenshots: [],
  steps: [],
  updates: [],
});
const legacy = {
  settings: {
    language: 'en',
    autoStart: false,
    notifications: false,
    adbPath: path.join(dir, 'unavailable-adb'),
  },
  models: [{ id: 'fixture', name: 'Local fixture', model: 'test', baseUrl: url + '/v1' }],
  selectedModel: 'fixture',
  draft: 'Draft from the previous version',
  tasks: [
    record(archiveId, 'Old archived task', true, [{ id: exclusive }, { id: shared }]),
    record(kept, 'Keep this task', false, [{ id: shared }]),
  ],
};
await fs.mkdir(out, { recursive: true });
await fs.mkdir(path.join(dir, 'attachments'));
await fs.writeFile(path.join(dir, 'attachments', exclusive), 'exclusive fixture');
await fs.writeFile(path.join(dir, 'attachments', shared), 'shared fixture');
await fs.writeFile(stateFile, JSON.stringify(legacy));
const env = { ...process.env, KAKA_DATA_DIR: dir };
delete env.ELECTRON_RUN_AS_NODE;
if (executablePath) delete env.KAKA_NODE;
else env.KAKA_NODE = process.execPath;
let app, page;
async function until(predicate, message) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error(message);
}
async function launch(action) {
  app = await electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), ...(action ? [`--kaka-action=${action}`] : [])],
    env,
  });
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await until(async () => (await state())?.settings, 'Host did not initialize');
}
const invoke = (method, args = {}) =>
  page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
const state = () => page.evaluate(() => window.kaka.state());
const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
async function closeFixture() {
  if (!app) return;
  // Only test-owned data can be discarded by a cleanup dialog.
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    })
    .catch(() => {});
  await app.close().catch(() => {});
  app = null;
}

try {
  await launch('history');
  await page.getByRole('heading', { name: 'Conversation history', exact: true }).waitFor();
  check(
    'Cold-start history action and previous-version data',
    (await state()).tasks.some((task) => task.id === kept),
  );
  await until(
    async () =>
      JSON.parse(await fs.readFile(stateFile, 'utf8')).conversationDrafts?.['']?.text === legacy.draft,
    'Legacy draft did not migrate',
  );
  const migrated = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  check(
    'Legacy history, draft, and versioned state',
    migrated.schemaVersion === 4 && migrated.conversationDrafts[''].text === legacy.draft,
  );
  if (process.platform === 'darwin') {
    const dock = await app.evaluate(({ app }) => app.dock.getMenu().items.map((item) => item.label));
    check('Native Dock contains conversation history', dock.includes('Conversation history'));
  }
  if (executablePath) {
    const expected = await app.evaluate(({ app }) => {
      const item = app.getLoginItemSettings();
      return process.platform === 'win32' ? item.executableWillLaunchAtLogin : item.status === 'enabled';
    });
    check('Login switch uses the OS status', (await state()).loginItem.enabled === expected);
  }
  await click('new');
  await page.locator('.readiness [data-testid="checkReadyModel"]').waitFor();
  await page.locator('.readiness [data-testid="connectPhone"]').waitFor();
  await click('checkReadyModel');
  await page.locator('.readiness [data-testid="checkReadyModel"]').waitFor({ state: 'hidden' });
  check(
    'One click runs an actual model connection check and updates readiness',
    probes === 1 &&
      !!(await state()).models[0].lastCheck?.at &&
      (await page.getByRole('dialog').count()) === 0,
  );
  await page.screenshot({ path: path.join(out, 'first-task.png') });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 640));
  await invoke('settings.save', { textScale: 200 });
  await page.waitForFunction(() => getComputedStyle(document.documentElement).fontSize === '32px');
  check('Text scales to 200 percent with the draft accessible', await page.locator('#draft').isVisible());
  check(
    'No horizontal page overflow at large text',
    await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  );
  await page.screenshot({ path: path.join(out, 'large-text.png') });
  await invoke('settings.save', { textScale: 100 });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  check(
    'With default settings, the first window close goes straight to the background',
    await app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()),
  );
  const second = spawn(
    executablePath || (await import('electron')).default,
    [...(executablePath ? [] : ['.']), '--kaka-action=history'],
    { env, windowsHide: true, stdio: 'ignore' },
  );
  await new Promise((resolve, reject) => {
    second.once('error', reject);
    second.once('exit', resolve);
  });
  await page.getByRole('heading', { name: 'Conversation history', exact: true }).waitFor();
  check(
    'Second instance opens history and restores the window',
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
  );

  const preview = await invoke('data.archivePreview');
  check(
    'Archive preview measures only exclusive attachment files',
    preview.tasks === 1 && preview.files === 1 && preview.bytes > 0,
  );
  const cleaned = await invoke('data.cleanArchived');
  check(
    'Archive cleanup returns released file bytes',
    cleaned.freedBytes === preview.bytes && cleaned.pending === 0,
  );
  await assert.rejects(fs.access(path.join(dir, 'attachments', exclusive)), { code: 'ENOENT' });
  check(
    'Attachment shared with a retained task stays on disk',
    (await fs.readFile(path.join(dir, 'attachments', shared), 'utf8')) === 'shared fixture',
  );
  await app.evaluate(async ({ session }, url) => {
    const response = await session.defaultSession.fetch(url + '/cache-fixture');
    await response.arrayBuffer();
  }, url);
  const cache = await invoke('app.cache');
  const after = await invoke('app.cleanCache');
  check(
    'Actual interface cache cleanup leaves history in place',
    Number.isFinite(cache.bytes) &&
      after.bytes <= cache.bytes &&
      (await state()).tasks.some((task) => task.id === kept),
  );

  const queueTask = await invoke('task.submit', { prompt: 'Read a phone version after connecting' });
  const savedTask = JSON.parse(await fs.readFile(stateFile, 'utf8')).tasks.find(
    (task) => task.id === queueTask.id,
  );
  check('No-device task is persisted for later', ['waiting_device', 'queued'].includes(savedTask?.status));
  const stopped = await app.evaluate(() =>
    process
      ._getActiveHandles()
      .find((handle) =>
        handle.spawnargs?.some((arg) => /packages[\\/]host[\\/]src[\\/]child\.mjs$/.test(arg)),
      )
      ?.kill(),
  );
  assert.ok(stopped, 'Only the isolated app Host can be stopped for this test');
  await page.getByRole('button', { name: 'Restore service' }).waitFor();
  await click('new');
  await page.locator('#draft').fill('Keep typing while the service is offline');
  await click('recoverHost');
  await until(async () => (await state()).hostDisconnected !== true, 'Host did not recover');
  await until(
    async () =>
      (await invoke('state')).conversationDrafts?.['']?.text === 'Keep typing while the service is offline',
    'Draft typed during the outage was not persisted',
  );
  const restarted = await state();
  check(
    'Host crash recovery preserves the draft and interrupts unfinished messages',
    !restarted.queuePaused &&
      restarted.tasks.some((task) => task.id === queueTask.id && task.status === 'interrupted'),
  );
  const nextMessage = await invoke('task.submit', {
    prompt: 'Another message after recovery',
    sessionId: queueTask.sessionId,
  });
  check(
    'A fresh message continues the recovered conversation',
    nextMessage.sessionId === queueTask.sessionId,
  );
  await app.evaluate(({ dialog }) => {
    globalThis.quitDialog = dialog.showMessageBox;
    dialog.showMessageBox = async () => {
      globalThis.askedBeforeQuit = true;
      return { response: 0, checkboxChecked: false };
    };
  });
  await invoke('app.quit');
  check(
    'Quit confirms unfinished work before stopping the service',
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = globalThis.quitDialog;
      return globalThis.askedBeforeQuit === true;
    }),
  );
  await invoke('task.stop', { id: nextMessage.id });
  await closeFixture();

  await fs.writeFile(stateFile, '{"tasks":');
  await launch();
  await page.getByText('Restored from the most recent readable backup.', { exact: false }).waitFor();
  check(
    'Damaged active state is recovered with an on-screen notice',
    (await state()).tasks.some((task) => task.id === kept) &&
      (await fs.readdir(dir)).some((file) => file.startsWith('state.json.unreadable-')),
  );
  await page.screenshot({ path: path.join(out, 'recovered-history.png') });
  await closeFixture();

  await fs.unlink(stateFile + '.previous');
  const damaged = '{"tasks":{}}';
  await fs.writeFile(stateFile, damaged);
  await launch();
  await page.getByRole('heading', { name: /Local data could not be read|本机数据暂时无法读取/ }).waitFor();
  check('Invalid state without backup stays intact', (await fs.readFile(stateFile, 'utf8')) === damaged);
  const backup = path.join(dir, 'manual-backup.json');
  await fs.writeFile(backup, JSON.stringify({ ...legacy, tasks: [legacy.tasks[1]] }));
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, backup);
  await click('restoreData');
  await until(
    async () => (await state()).tasks.some((task) => task.title === 'Keep this task'),
    'The selected backup did not restore its task',
  );
  check('File picker recovery restores an explicit valid backup', !(await state()).dataRecovery);
  assert.deepEqual(errors, []);
  await fs.writeFile(
    path.join(out, 'product-ui.json'),
    JSON.stringify(
      {
        status: 'passed',
        checks,
        platform: process.platform,
        scope: 'Isolated account data, loopback model fixture and unavailable ADB',
      },
      null,
      2,
    ) + '\n',
  );
  console.log(`Product UI passed ${checks.length} checks`);
} finally {
  await closeFixture();
  provider.closeAllConnections();
  provider.close();
}
