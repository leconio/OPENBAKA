import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { packageInfo, releaseDirectory, evidenceDirectory, hash } from '../lib/layout.mjs';
import { DEFAULT_MODEL_API } from '../../packages/host/src/model-profiles.mjs';
const pkg = await packageInfo(),
  data = path.resolve(process.env.KAKA_PREVIEW_DATA || '.kaka/desktop-preview'),
  out = evidenceDirectory(pkg.version);
const executable =
  process.env.KAKA_UI_EXE || path.join(releaseDirectory(pkg.version), 'win-unpacked/OPENBAKA.exe');
await fs.access(executable);
const digest = (state) => {
  const settings = { ...state.settings };
  // Older previews omit the proxy setting; null is the same unconfigured state.
  if (settings.networkProxy === null) delete settings.networkProxy;
  return {
    records: state.tasks
      .map((task) => ({
        id: task.id,
        sessionId: task.sessionId,
        prompt: hash(task.prompt || ''),
        result: hash(task.result || ''),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    config: hash(
      JSON.stringify({
        settings,
        models: state.models.map(({ api, ...profile }) => ({ ...profile, api: api || DEFAULT_MODEL_API })),
        selectedModel: state.selectedModel,
        unlocks: state.deviceUnlocks,
        draft: state.draft,
        conversationDrafts: state.conversationDrafts || {},
      }),
    ),
  };
};
async function connect() {
  const port = Number(
    (await fs.readFile(path.join(data, 'electron/DevToolsActivePort'), 'utf8')).split('\n')[0],
  );
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => page.url().startsWith('file:'));
  assert.ok(page);
  await page.waitForSelector('.shell');
  return { browser, page };
}
let before;
const current = await connect().catch(() => null);
if (current) {
  const state = await current.page.evaluate(() => window.kaka.state());
  if (state.appVersion === pkg.version && !process.argv.includes('--restart')) {
    spawn(executable, [], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, KAKA_DATA_DIR: data },
    }).unref();
    console.log(`Preview already running: ${pkg.version}`);
    process.exit(0);
  }
  assert.ok(
    process.argv.includes('--restart'),
    'A different preview is running; use --restart to safely update it.',
  );
  assert.ok(
    !state.tasks.some((task) => !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status)),
    'Finish or stop active/queued work before restarting the preview.',
  );
  assert.ok(
    await current.page.evaluate(
      () =>
        !document.querySelector('.modal') &&
        !document.querySelector('.save-status.error') &&
        !Array.from(document.querySelectorAll('.save-status')).some((node) =>
          /正在保存|Saving/.test(node.textContent),
        ),
    ),
    'Finish any open form or failed save before restarting.',
  );
  const saved = await current.page.evaluate(async () => {
    const snapshot = await window.kaka.state();
    const editor = document.querySelector('#draft');
    const session = document.querySelector('.messages')?.dataset.conversation || '';
    const draft = snapshot.conversationDrafts ? snapshot.conversationDrafts[session]?.text : snapshot.draft;
    return { snapshot, matches: !editor || editor.value === (draft || '') };
  });
  assert.ok(saved.matches, 'Preserve the unsaved composer draft before restarting.');
  before = digest(saved.snapshot);
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'preview-before.json'), JSON.stringify(before, null, 2));
  await current.page
    .evaluate(() => window.kaka.invoke('app.quit'))
    .catch((error) => {
      if (!/closed|destroyed/i.test(error.message)) throw error;
    });
}
await fs.mkdir(data, { recursive: true });
if (!(await fs.stat(path.join(data, 'state.json')).catch(() => false)))
  await fs.writeFile(
    path.join(data, 'state.json'),
    JSON.stringify({
      settings: { autoStart: false, closeChosen: true, closeBehavior: 'background' },
      onboardingDone: true,
      tasks: [],
    }),
  );
spawn(executable, ['--remote-debugging-port=0'], {
  windowsHide: true,
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, KAKA_DATA_DIR: data },
}).unref();
let connected;
for (let attempt = 0; attempt < 80; attempt++) {
  connected = await connect().catch(() => null);
  if (connected) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
assert.ok(connected, 'Preview did not start');
const state = await connected.page.evaluate(() => window.kaka.state());
assert.equal(state.appVersion, pkg.version);
if (before) assert.deepEqual(digest(state), before);
await fs.mkdir(out, { recursive: true });
await fs.writeFile(
  path.join(out, 'preview-preserved.json'),
  JSON.stringify(
    {
      version: pkg.version,
      checkedAt: new Date().toISOString(),
      records: state.tasks.length,
      previousStateVerified: !!before,
      executable,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({ version: pkg.version, records: state.tasks.length, previousStateVerified: !!before }),
);
process.exit(0);
