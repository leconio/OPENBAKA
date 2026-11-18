import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';

const parent = path.resolve('.kaka/workspace-ui');
await fs.mkdir(parent, { recursive: true });
const dataDir = await fs.mkdtemp(path.join(parent, 'run-'));
const workspace = path.join(dataDir, 'workspace');
const source =
  'import fs from "node:fs"; fs.writeFileSync("result.json",JSON.stringify({node:process.versions.node,electron:process.versions.electron})); console.log("UI_SCRIPT_OK")';
await fs.mkdir(path.join(workspace, 'scripts'), { recursive: true });
await fs.writeFile(path.join(workspace, 'scripts', 'saved.mjs'), source);
const id = randomUUID();
const saved = {
  schemaVersion: 3,
  settings: {
    language: 'en',
    autoStart: false,
    closeChosen: true,
    notifications: false,
    adbPath: path.join(dataDir, 'no-phone-adb'),
  },
  models: [],
  selectedModel: null,
  tasks: [],
  sessions: [],
  schedules: [
    {
      id,
      title: 'Local report script',
      kind: 'task',
      target: 'local',
      deviceId: null,
      identity: null,
      deviceName: 'Local workspace',
      app: '',
      prompt: 'Run the saved file processor.',
      script: {
        path: 'scripts/saved.mjs',
        args: [],
        outputs: ['result.json'],
        timeoutMs: 30000,
        sha256: createHash('sha256').update(source).digest('hex'),
      },
      repeat: 'daily',
      time: '09:00',
      until: '23:59',
      date: '',
      weekdays: [],
      timeZone: 'Asia/Hong_Kong',
      enabled: false,
      event: null,
      next: null,
      missed: [],
    },
  ],
};
await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(saved));
const env = { ...process.env, KAKA_DATA_DIR: dataDir };
const executablePath = process.env.KAKA_UI_EXE;
delete env.ELECTRON_RUN_AS_NODE;
delete env.KAKA_NODE;
delete env.npm_node_execpath;
if (executablePath) env.KAKA_NODE = path.join(dataDir, 'unavailable-system-node');
const errors = [];
const app = await electron.launch({ executablePath, args: executablePath ? [] : ['.'], env });
const page = await app.firstWindow();
page.on('pageerror', (error) => errors.push(error.message));
const state = () => page.evaluate(() => window.kaka.state());
const until = async (predicate) => {
  for (let i = 0; i < 300; i++) {
    if (await predicate()) return;
    await delay(50);
  }
  throw Error('Workspace UI state did not arrive');
};
try {
  await until(async () => (await state())?.schedules?.length === 1);
  await page.evaluate(() => {
    localStorage.setItem('page', 'schedules');
  });
  await page.reload();
  await page.locator('[data-testid="schedule:edit"]').click();
  await page.getByRole('dialog').waitFor();
  assert.equal(await page.locator('#schedule-phone').inputValue(), 'local');
  assert.equal(await page.locator('#schedule-script').inputValue(), 'scripts/saved.mjs');
  assert.equal(await page.locator('#schedule-trigger option').count(), 1);
  assert.equal(await page.locator('#schedule-phone-hint').isVisible(), false);
  await page.locator('#schedule-time').fill('09:30');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await until(async () => (await state()).schedules[0].time === '09:30');
  const disk = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
  assert.equal(disk.schedules[0].script.sha256, saved.schedules[0].script.sha256);
  assert.equal(disk.schedules[0].target, 'local');
  await page.locator('[data-testid="schedule:run"]').click();
  await until(async () => (await state()).tasks?.some((task) => task.status === 'completed'));
  const task = (await state()).tasks[0];
  assert.equal(task.scriptResult.exitCode, 0, task.error);
  assert.equal(task.scriptResult.stdout.trim(), 'UI_SCRIPT_OK');
  assert.equal(task.outputFiles.length, 1);
  const runtime = JSON.parse(await fs.readFile(path.join(workspace, 'result.json'), 'utf8'));
  assert.match(runtime.electron, /^45\./);
  assert.deepEqual(errors, []);
  const manifestFile = executablePath
    ? path.join(path.dirname(executablePath), 'resources/app/dist/build-manifest.json')
    : 'dist/build-manifest.json';
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
  const out = path.resolve(process.env.KAKA_UI_OUT || 'artifacts/qa/workspace-node');
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(
    path.join(out, 'ui-receipt.json'),
    JSON.stringify(
      {
        passed: true,
        sourceSnapshotId: manifest.sourceSnapshotId,
        platform: process.platform,
        packaged: !!executablePath,
        scope:
          'Actual desktop UI with isolated data, no configured models and unavailable ADB; Host and script both use the Electron bundled Node.',
        checks: [
          'Local script editor works without a phone',
          'Time edits preserve the pinned script',
          'Run now executes with no model or phone',
          'Output files return to the task',
          'Bundled Node is used by the app',
          'No renderer errors',
        ],
        node: runtime.node,
        electron: runtime.electron,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: 6, node: runtime.node, electron: runtime.electron }));
} finally {
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 });
    })
    .catch(() => {});
  await app.close();
}
