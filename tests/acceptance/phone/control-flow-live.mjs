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

// Opt-in acceptance: a real provider, native vault and one explicitly bound
// phone. Supply the authorized current PIN through a private non-echoing pipe.
const serial = process.env.KAKA_TEST_SERIAL;
const adbPath = process.env.KAKA_TEST_ADB;
const scrcpyPath = process.env.KAKA_TEST_SCRCPY;
const model = process.env.KAKA_TEST_MODEL;
assert.ok(serial && adbPath && scrcpyPath && model, 'Explicit phone, ADB, scrcpy and model are required');
assert.notEqual(process.stdin.isTTY, true, 'Use a private non-interactive PIN pipe');
let password = '';
for await (const chunk of process.stdin) {
  password += chunk.toString();
  if (password.length > 32) throw Error('Invalid private credential input');
}
password = password.trim();
assert.ok(/^\d{4,16}$/.test(password), 'A valid private PIN is required');
const root = process.cwd();
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-control-flow-'));
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/control-flow-live');
await fs.mkdir(out, { recursive: true });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const receipt = {
  scope: 'Real Electron, native encrypted vault, configured model and physical Android phone',
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: hash(await fs.readFile(import.meta.filename)),
  model,
  cases: [],
  screen: [],
  passed: false,
};
const saveReceipt = () =>
  fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
const execute = promisify(execFile);
const adb = async (...args) =>
  (
    await execute(adbPath, ['-s', serial, ...args], {
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 6 * 1024 * 1024,
    })
  ).stdout;
const device = new DeviceManager({ root, dataDir, config: () => ({ adbPath, scrcpyPath }), log: () => {} });
let app, page;
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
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
async function screen(label) {
  const status = await device.status(serial, { lightweight: true });
  receipt.screen.push({ label, locked: status.locked, off: status.screenOff });
  assert.equal(status.screenOff, true, 'Physical phone screen must remain off: ' + label);
  return status;
}
async function lockPhone() {
  await adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
  await until(
    'phone locked',
    async () => (await device.status(serial, { lightweight: true })).locked === true,
    15000,
  );
  await screen('locked');
}
async function send(prompt) {
  const existing = new Set((await state()).tasks.map((task) => task.id));
  await page.getByRole('button', { name: '新会话', exact: true }).click();
  await page.locator('#draft').fill(prompt);
  await page.locator('#send-task').click();
  return until(
    'submitted task',
    async () => (await state()).tasks.find((task) => !existing.has(task.id) && task.prompt === prompt),
    15000,
  );
}
async function finished(id, allowUnlockWait = false) {
  return until('task completed', async () => {
    const task = (await state()).tasks.find((task) => task.id === id);
    if (!allowUnlockWait && ['waiting_human', 'waiting_input', 'waiting_confirmation'].includes(task?.status))
      throw Error('Unexpected user-action gate: ' + task.status);
    if (!task || !terminal.has(task.status)) return false;
    assert.equal(task.status, 'completed', 'Task must complete: ' + (task.error || 'no result'));
    assert.ok(task.result.trim(), 'A real model answer is required');
    assert.ok(task.performance?.modelRequests > 0, 'Real provider requests are required');
    assert.ok(
      task.steps.some((step) => /^(mobile_|media_)/.test(step.name)),
      'Real phone tools are required',
    );
    return task;
  });
}
const record = (name, task, extra = {}) => {
  receipt.cases.push({
    name,
    passed: true,
    result: task?.result,
    toolNames: task?.steps.map((step) => step.name),
    modelRequests: task?.performance?.modelRequests,
    ...extra,
  });
  console.log('PASS ' + name);
};
async function proof(name) {
  const file = path.join(out, name + '.png');
  const bytes = await page.screenshot({ path: file, animations: 'disabled', scale: 'css' });
  return { file, sha256: hash(bytes) };
}
try {
  const android = (await adb('shell', 'getprop', 'ro.build.version.release')).trim();
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      onboardingDone: true,
      selectedModel: 'live',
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
      models: [
        {
          id: 'live',
          name: 'Live regression',
          baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
          model,
          tools: true,
          vision: true,
        },
      ],
    }),
  );
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    timeout: 45000,
    env: { ...process.env, ADB: adbPath, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.locator('#draft').waitFor();
  await until(
    'authorized phone',
    async () => (await state()).devices.some((phone) => phone.serial === serial && phone.state === 'device'),
    20000,
  );
  await lockPhone();
  const first = await send('读取这台手机的 Android 版本，只用一句话回答版本号。');
  await until('password setup request', async () => {
    const task = (await state()).tasks.find((task) => task.id === first.id);
    if (terminal.has(task?.status)) throw Error('The model ended before reading the phone');
    return task?.waitingForUnlock === serial;
  });
  await page.getByRole('button', { name: '设置锁屏密码', exact: true }).click();
  assert.equal(await page.locator('#device-lock-password').isDisabled(), false);
  try {
    await rpc('device.unlock.save', { serial, mode: 'automatic', kind: 'pin', password });
  } catch {
    throw Error('Could not save the private credential');
  }
  assert.equal(await page.locator('#device-lock-password').inputValue(), '');
  await page.locator('[data-testid="closeModal"]').first().click();
  const firstResult = await finished(first.id);
  assert.ok(firstResult.result.includes(android), 'The answer must match Android on the actual device');
  record('save-password-resumes-same-model-task', firstResult, {
    editableDuringTask: true,
    proof: await proof('01-auto-resume'),
  });
  await screen('after-password-save');

  await lockPhone();
  const second = await send('请读取当前手机的 Android 版本号，只回答版本号。');
  const secondResult = await finished(second.id);
  assert.ok(secondResult.result.includes(android));
  record('saved-password-starts-locked-phone-without-handoff', secondResult, {
    proof: await proof('02-locked-start'),
  });
  await screen('after-locked-start');

  await adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  await lockPhone();
  await rpc('screen.takeover', { serial });
  assert.equal((await screen('manual-unlock')).locked, false);
  const top = await adb('shell', 'dumpsys', 'activity', 'activities');
  assert.match(top, /topResumedActivity[^\n]*com\.android\.settings/);
  record('manual-unlock-preserves-current-app', null);
  assert.equal((await state()).manual, true);
  const third = await send('读取手机 Android 版本，用一句话简短回答。');
  const thirdResult = await finished(third.id);
  assert.equal((await state()).manual, false);
  record('send-task-returns-idle-manual-control-automatically', thirdResult);
  await screen('after-manual-to-agent');

  if (process.env.KAKA_TEST_XHS === '1') {
    assert.match(await adb('shell', 'pm', 'path', 'com.xingin.xhs'), /^package:/m);
    const xhs = await send(
      '看看小红书首页有啥好玩的，选两三条内容简单告诉我。只浏览，不要点赞、评论、关注或发消息。',
    );
    const xhsResult = await finished(xhs.id);
    record('real-model-reads-xiaohongshu-home', xhsResult, { proof: await proof('03-xiaohongshu') });
    await screen('after-xiaohongshu');
  }
  for (const entry of [...manifest.sources, ...manifest.files])
    assert.equal(hash(await fs.readFile(entry.file)), entry.sha256, 'Source or build changed: ' + entry.file);
  receipt.passed = true;
} catch (error) {
  receipt.error = String(error.message).slice(0, 1000);
  if (page) {
    const snapshot = await state().catch(() => null);
    receipt.taskStates = snapshot?.tasks.map((task) => ({
      id: task.id,
      status: task.status,
      waitingForUnlock: task.waitingForUnlock,
      stepNames: task.steps.map((step) => step.name),
      error: task.error,
    }));
    for (const task of snapshot?.tasks || [])
      if (!terminal.has(task.status)) await rpc('task.stop', { id: task.id }).catch(() => {});
    await until(
      'failed acceptance stopped',
      async () => !(await state()).tasks.some((task) => !terminal.has(task.status)),
      15000,
    ).catch(() => {});
  }
  throw Error(receipt.error);
} finally {
  password = '';
  await app?.close();
  await screen('after-app-close').catch((error) => {
    receipt.screenError = error.message;
    receipt.passed = false;
  });
  await saveReceipt();
  console.log(
    JSON.stringify({
      passed: receipt.passed,
      cases: receipt.cases.length,
      receipt: path.join(out, 'receipt.json'),
    }),
  );
}
