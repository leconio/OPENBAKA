import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { DeviceManager } from '../../../packages/host/src/device.mjs';

// Opt-in acceptance: existing encrypted unlock entry, explicit physical phone,
// actual model, and a read-only Android-version query. Never sends a message.
const serial = process.env.KAKA_TEST_SERIAL;
const adbPath = process.env.KAKA_TEST_ADB;
const scrcpyPath = process.env.KAKA_TEST_SCRCPY;
assert.ok(serial && adbPath && scrcpyPath, 'Explicit phone and tools are required');
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/schedule-conversation-live');
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-schedule-conversation-'));
await fs.mkdir(out, { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const receipt = {
  scope:
    'Real Windows Electron, actual model, wall-clock timer and explicitly bound Android phone in an isolated app profile. Query only; no messages or phone settings changed.',
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: createHash('sha256')
    .update(await fs.readFile(import.meta.filename))
    .digest('hex'),
  cases: [],
  screens: [],
  passed: false,
};
const saveReceipt = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const device = new DeviceManager({
  root: process.cwd(),
  dataDir,
  config: () => ({ adbPath, scrcpyPath }),
  log: () => {},
});
const execute = promisify(execFile);
const adb = async (...args) =>
  (
    await execute(adbPath, ['-s', serial, ...args], {
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 6 * 1024 * 1024,
    })
  ).stdout;
const screenOff = async (name) => {
  const start = Date.now();
  let off = false;
  let physicalPowerMode;
  let logicalDisplayState;
  do {
    const [display, compositor] = await Promise.all([
      adb('shell', 'dumpsys', 'display'),
      adb('shell', 'dumpsys', 'SurfaceFlinger'),
    ]);
    const internal = display.split('\n').filter((line) => /^\s*DisplayDeviceInfo.*type INTERNAL/.test(line));
    logicalDisplayState = internal[0]?.match(/state (\w+), committedState (\w+)/)?.[0];
    // scrcpy powers down the physical compositor display while Android can
    // keep its logical display awake for input. Check HWC display 0 itself,
    // not the logical DisplayDeviceInfo state or an unrelated virtual display.
    const primaryId = compositor.match(/^\s*Display (\d+) \(HWC display 0\)/m)?.[1];
    const lines = compositor.split('\n');
    const startLine = lines.findIndex((line) => line.trim() === `Display ${primaryId}`);
    const primaryLines = [];
    if (primaryId && startLine >= 0)
      for (const line of lines.slice(startLine + 1)) {
        if (/^\s*(?:Display \d+\b|Virtual Display\b)/.test(line)) break;
        primaryLines.push(line);
      }
    physicalPowerMode = primaryLines.join('\n').match(/\bpowerMode=(\w+)/)?.[1];
    off = physicalPowerMode === 'OFF';
    if (!off) await delay(150);
  } while (!off && Date.now() - start < 3000);
  receipt.screens.push({
    name,
    physicalScreenOff: off,
    physicalPowerMode,
    logicalDisplayState,
    settledAfterMs: Date.now() - start,
  });
  assert.ok(off, 'Physical phone screen must stay off: ' + name);
};
let app, page;
const state = () => page.evaluate(() => window.kaka.state());
const rpc = (method, args = {}) =>
  page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
async function until(label, read, timeout = 180000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(250);
  }
  throw Error('Timed out: ' + label);
}
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
try {
  await screenOff('before');
  const identity = await device.identity(serial);
  const saved = JSON.parse(
    await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'), 'utf8'),
  );
  const entry = saved.deviceUnlocks?.[identity];
  assert.ok(
    entry?.encryptedPassword && !entry.blocked,
    'An existing usable encrypted unlock entry is required',
  );
  // Windows safeStorage uses this app profile's DPAPI-wrapped encryption key.
  // Reuse only that wrapped key with the encrypted entry; no plaintext PIN is
  // read, printed, passed as an argument or written to a test artifact.
  const localState = JSON.parse(
    await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/Local State'), 'utf8'),
  );
  assert.ok(localState.os_crypt?.encrypted_key, 'The app native-vault key is required');
  await fs.mkdir(path.join(dataDir, 'electron'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'electron/Local State'),
    JSON.stringify({ os_crypt: localState.os_crypt }),
  );
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      onboardingDone: true,
      selectedModel: 'live',
      models: [
        {
          id: 'live',
          name: '实际模型定时回归',
          baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
          model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
          tools: true,
          vision: true,
        },
      ],
      settings: {
        phoneObservationMode: 'accessibility',
        language: 'zh-CN',
        theme: 'light',
        adbPath,
        scrcpyPath,
        autoStart: false,
        closeBehavior: 'quit',
        closeChosen: true,
        notifications: false,
      },
      deviceUnlocks: { [identity]: entry },
    }),
  );
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    timeout: 45000,
    env: { ...process.env, ADB: adbPath, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  });
  page = await app.firstWindow();
  await page.locator('#draft').waitFor();
  await rpc('device.refresh');
  const initial = await state();
  assert.ok(initial.devices.some((phone) => phone.serial === serial && phone.state === 'device'));
  await rpc('settings.save', {
    excludedDevices: initial.devices.filter((phone) => phone.serial !== serial).map((phone) => phone.serial),
  });
  const android = (await adb('shell', 'getprop', 'ro.build.version.release')).trim();
  await page.locator('#draft').fill('5秒后，查询这台手机的Android版本号，只回答版本号。不要现在查询。');
  await page.locator('#send-task').click();
  const created = await until('real model creates timer', async () => {
    const s = await state();
    const task = s.tasks.find((task) => task.prompt.startsWith('5秒后'));
    if (!task || !terminal.has(task.status)) return false;
    assert.equal(task.status, 'completed', task.error || task.result);
    assert.ok(
      task.steps.some((step) => step.name === 'schedule_create'),
      task.result,
    );
    assert.ok(task.performance?.modelRequests > 0);
    assert.equal(
      task.steps.some((step) => step.name.startsWith('mobile_')),
      false,
      'The future query must not run immediately',
    );
    assert.equal(s.schedules.length, 1);
    return { task, schedule: s.schedules[0] };
  });
  receipt.cases.push({
    name: 'conversation-created-real-timer',
    result: created.task.result,
    modelRequests: created.task.performance.modelRequests,
    toolNames: created.task.steps.map((step) => step.name),
    nextAt: created.schedule.next?.at,
  });
  console.log('PASS conversation-created-real-timer');
  const executed = await until('wall-clock execution on the real phone', async () => {
    const s = await state();
    const run = s.tasks.find((task) => task.scheduled?.scheduleId === created.schedule.id);
    if (!run) return false;
    assert.ok(
      !['waiting_input', 'waiting_human', 'waiting_confirmation'].includes(run.status),
      run.question || run.status,
    );
    if (!terminal.has(run.status)) return false;
    assert.equal(run.status, 'completed', run.error || run.result);
    assert.ok(run.result.includes(android), 'Result must match the physical device');
    assert.ok(run.performance?.modelRequests > 0);
    assert.ok(run.steps.some((step) => step.name === 'mobile_get_device_info'));
    assert.equal(
      run.steps.some((step) => step.name === 'report_checkin_result'),
      false,
    );
    assert.equal(s.schedules[0].next, null);
    assert.equal(s.schedules[0].runs[0].status, 'completed');
    return run;
  });
  receipt.cases.push({
    name: 'real-model-executed-on-S25-once',
    result: executed.result,
    toolNames: executed.steps.map((step) => step.name),
    modelRequests: executed.performance.modelRequests,
  });
  console.log('PASS real-model-executed-on-S25-once');
  await screenOff('after-execution');
  await page.locator('[data-testid="nav:schedules"]').first().click();
  const row = page.locator(`[data-schedule-id="${created.schedule.id}"]`);
  await row.waitFor();
  await page.screenshot({ path: path.join(out, 'actual-timer-result.png') });
  await row.locator('[data-testid="schedule:edit"]').click();
  await page.getByLabel('执行指令', { exact: true }).waitFor();
  assert.equal(await page.locator('#schedule-app').getAttribute('required'), null);
  const at = (await state()).schedules[0].at;
  await page.locator('#schedule-title').fill('实际模型回归：延时查询手机版本');
  await page.locator('[form="schedule-form"][data-mode="edit"]').click();
  await page.locator('#schedule-form').waitFor({ state: 'hidden' });
  const updated = await state();
  assert.equal(updated.schedules[0].kind, 'task');
  assert.equal(updated.schedules[0].at, at);
  assert.equal(updated.schedules[0].runs.length, 1);
  receipt.cases.push({ name: 'generic-task-visible-and-editable-without-checkin-fields', passed: true });
  await page.screenshot({ path: path.join(out, 'actual-timer-edited.png') });
  await delay(2500);
  assert.equal(
    (await state()).tasks.filter((task) => task.scheduled?.scheduleId === created.schedule.id).length,
    1,
  );
  for (const entry of [...manifest.sources, ...manifest.files])
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(entry.file))
        .digest('hex'),
      entry.sha256,
      'Frozen ' + entry.file,
    );
  receipt.passed = true;
} catch (error) {
  receipt.error = error.stack;
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  if (page && !page.isClosed()) {
    const pending = (await state().catch(() => ({ tasks: [] }))).tasks.filter(
      (task) => !terminal.has(task.status),
    );
    for (const task of pending) await rpc('task.stop', { id: task.id }).catch(() => {});
  }
  await app?.close();
  await device.stopControl();
  try {
    await screenOff('after-exit');
  } catch (error) {
    receipt.passed = false;
    receipt.error ||= error.stack;
    throw error;
  } finally {
    await saveReceipt();
  }
}
console.log(
  JSON.stringify({ passed: receipt.cases.length, sourceSnapshotId: receipt.sourceSnapshotId, phone: serial }),
);
