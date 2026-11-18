import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import electronPath from 'electron';
import { _electron as electron } from 'playwright-core';

// Opt-in device acceptance. Build and install the disposable schedule-fixture first.
// Use an unlocked test phone with its panel off, or supply an authorized PIN through private stdin.
const {
  KAKA_TEST_SERIAL: serial,
  KAKA_TEST_ADB: adbPath,
  KAKA_TEST_SCRCPY: scrcpyPath,
  KAKA_TEST_MODEL: model,
  KAKA_TEST_APK: apk,
} = process.env;
assert.ok(
  serial && adbPath && scrcpyPath && model && apk,
  'Set KAKA_TEST_SERIAL, KAKA_TEST_ADB, KAKA_TEST_SCRCPY, KAKA_TEST_MODEL and KAKA_TEST_APK.',
);
const baseUrl = process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1';
const fixture = 'dev.kakabaka.scheduleproof';
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-s25-'));
const out = path.resolve(process.env.KAKA_TEST_OUT || path.join('artifacts/qa', path.basename(dataDir)));
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const apkSha256 = createHash('sha256')
  .update(await fs.readFile(apk))
  .digest('hex');
const receipt = {
  scope: 'Actual model responses, Electron task conversations, ADB triggers and a physical Android test app',
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: createHash('sha256')
    .update(await fs.readFile(import.meta.filename))
    .digest('hex'),
  fixtureSha256: apkSha256,
  model,
  profile: dataDir,
  cases: [],
  screen: [],
  passed: false,
};
await fs.mkdir(out, { recursive: true });
const saveReceipt = () =>
  fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
const exec = promisify(execFile);
const adb = async (...args) =>
  (
    await exec(adbPath, ['-s', serial, ...args], {
      timeout: 12000,
      windowsHide: true,
      maxBuffer: 6 * 1024 * 1024,
    })
  ).stdout;
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
const checkinPrompt =
  'Open Schedule Check-in Test on the bound phone and read the current screen. ' +
  'If it says Not checked in today, tap Check in once and read the resulting status. ' +
  'If it already shows a receipt, read it without tapping. For pending verification, report unconfirmed and do not submit again. ' +
  'If sign-in or a verification code is required, leave the controls alone and request human action.';
const successReceipt = /S25-REAL-01/;
let app, page;
const state = () => page.evaluate(() => window.kaka.state());
const rpc = (method, args = {}) =>
  page.evaluate(({ method, args }) => window.kaka.invoke(method, args), { method, args });
const editor = () => page.locator('#draft');
const scheduleById = (snapshot, id) => snapshot.schedules.find((item) => item.id === id);

function requireOnlyTestPhone(snapshot) {
  const online = snapshot.devices.filter((device) => device.state === 'device');
  assert.ok(online.length === 1 && online[0].serial === serial, 'Connect only the authorized test phone.');
}

async function screen(label) {
  const display = await adb('shell', 'dumpsys', 'SurfaceFlinger', '--displays');
  const policy = await adb('shell', 'dumpsys', 'window', 'policy');
  const sample = {
    label,
    off: /\bpowerMode=OFF\b/.test(display) && !/\bpowerMode=(?:ON|NORMAL)\b/.test(display),
    locked: /\bshowing=true\b/.test(policy) && /\binputRestricted=true\b/.test(policy),
  };
  receipt.screen.push(sample);
  assert.ok(sample.off, 'Physical display must be off: ' + label);
  return sample;
}

async function counts() {
  let xml;
  try {
    xml = await adb('shell', 'run-as', fixture, 'cat', 'shared_prefs/checkin.xml');
  } catch (error) {
    if (!/No such file/i.test(error.stderr || '')) throw Error('Could not read the test app counters');
    xml = '';
  }
  return Object.fromEntries(
    ['taps', 'accepted', 'loginTaps', 'pendingTaps'].map((name) => [
      name,
      Number(xml.match(new RegExp('name="' + name + '"\\s+value="(\\d+)"'))?.[1] || 0),
    ]),
  );
}

async function until(label, read, timeout = 25000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read(await state());
    if (value) return value;
    await delay(400);
  } while (Date.now() < deadline);
  throw Error('Timeout waiting for ' + label);
}

async function runCase(name, check) {
  const result = { name, passed: false };
  receipt.cases.push(result);
  console.log(JSON.stringify({ case: name, phase: 'started' }));
  try {
    Object.assign(result, await check());
    result.passed = true;
    console.log(JSON.stringify({ case: name, passed: true, outcome: result.outcome }));
    return result;
  } catch (error) {
    result.error = error.message;
    throw error;
  } finally {
    await saveReceipt();
  }
}

async function launchFixture(mode) {
  const result = await adb(
    'shell',
    'am',
    'start',
    '-W',
    '-S',
    '--user',
    '0',
    '-n',
    fixture + '/.MainActivity',
    '--es',
    'mode',
    mode,
  );
  assert.match(result, /Status:\s*ok/i);
  await screen('fixture-' + mode);
}

async function newConversation() {
  await page.locator('.sidebar [data-testid="new"]').click();
  await editor().waitFor();
}

async function send(text) {
  await editor().fill(text);
  await editor().press('Enter');
}

async function showSchedules() {
  await newConversation();
  await send('查看自动任务');
  await page.locator('.schedule-page').waitFor();
  assert.equal(await page.locator('[data-testid="schedule:new"]').count(), 0);
}

async function createSchedule({ title, at, event, trial = false }) {
  await newConversation();
  const before = await state();
  const action = '打开 ' + fixture + ' 签到';
  await send(
    event
      ? '当 ' + fixture + (event === 'app-enter' ? ' 进入前台时，' : ' 离开前台时，') + action
      : '创建定时任务，' + action,
  );
  await page.locator('#schedule-form').waitFor();
  assert.equal((await state()).schedules.length, before.schedules.length);
  assert.equal(await page.locator('#schedule-app').inputValue(), fixture);
  assert.equal(await page.locator('#schedule-trigger').inputValue(), event ? 'event' : 'time');
  await page.locator('#schedule-title').fill(title);
  await page.locator('#schedule-phone').selectOption(serial);
  await page.locator('#schedule-prompt').fill(checkinPrompt);
  if (event) {
    assert.equal(await page.locator('#schedule-event-kind').inputValue(), event);
    assert.equal(await page.locator('#schedule-event-app').inputValue(), fixture);
  } else {
    const iso = new Date(at).toISOString();
    await page.locator('#schedule-repeat').selectOption('once');
    await page.locator('#schedule-zone').fill('UTC');
    await page.locator('#schedule-date').fill(iso.slice(0, 10));
    await page.locator('#schedule-time').fill(iso.slice(11, 16));
  }
  assert.equal(await page.locator('#schedule-title').inputValue(), title);
  assert.equal(await page.locator('#schedule-prompt').inputValue(), checkinPrompt);
  await page
    .locator(trial ? '[data-testid="schedule:trial"]' : '[form="schedule-form"][data-mode="enable"]')
    .click();
  const item = await until(title, (s) =>
    s.schedules.find(
      (candidate) => candidate.title === title && (!event || candidate.eventHealth === 'listening'),
    ),
  );
  await page.locator('#schedule-form').waitFor({ state: 'hidden' });
  assert.equal(item.enabled, !trial);
  if (!event && !trial) assert.equal(item.next?.at, at);
  return item.id;
}

function modelResult(task) {
  assert.equal(task.status, 'completed', task.error || 'Actual model task did not complete');
  assert.equal(task.model?.model, model);
  assert.ok(task.devices?.deviceIds?.includes(serial), 'Wrong device on the live task');
  const requests = task.performance?.modelRequests ?? 0;
  const responses = task.performance?.stages?.modelFirstByte?.count ?? 0;
  assert.ok(requests > 0 && responses > 0, 'An actual model response is required');
  return {
    taskId: task.id,
    sessionId: task.sessionId,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    modelRequests: requests,
    modelResponses: responses,
    incompleteTransfers: task.performance.modelFailures,
    steps: task.steps?.map(({ name, status }) => ({ name, status })) || [],
  };
}

async function scheduledResult(id, count, expected, manual = false) {
  const { run, task } = await until(
    expected,
    (s) => {
      const runs = scheduleById(s, id)?.runs || [];
      const run = runs[0];
      const task = s.tasks.find((candidate) => candidate.id === run?.taskId);
      return (
        runs.length === count &&
        task &&
        terminal.has(task.status) &&
        run.status !== 'running' && { run, task }
      );
    },
    150000,
  );
  const result = modelResult(task);
  assert.equal(run.manual, manual);
  assert.equal(run.status, expected, run.evidence || 'Unexpected scheduled result');
  await screen(expected);
  return {
    ...result,
    outcome: run.status,
    at: run.at,
    trigger: run.trigger?.kind,
    evidence: run.evidence,
    counters: await counts(),
  };
}

async function preparePhone() {
  const before = await screen('before-control');
  if (before.locked && process.env.KAKA_TEST_UNLOCK_STDIN === '1') {
    if (process.stdin.isTTY) throw Error('A private non-echoing pipe is required for the unlock PIN');
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk.toString();
      if (input.length > 20) throw Error('Invalid private unlock input');
    }
    const password = input.trim();
    input = '';
    if (!/^\d{4,16}$/.test(password)) throw Error('Invalid private unlock input');
    try {
      await rpc('device.unlock.save', { serial, mode: 'automatic', kind: 'pin', password });
    } catch {
      throw Error('Could not configure the temporary protected unlock');
    }
  }
  await rpc('screen.takeover', { serial });
  assert.equal((await screen('controlled')).locked, false, 'An unlocked phone is required');
  await rpc('screen.continue');
}

const fresh = { taps: 0, accepted: 0, loginTaps: 0, pendingTaps: 0 };
const signed = { ...fresh, taps: 1, accepted: 1 };
try {
  await screen('preflight');
  const installed = (await adb('shell', 'pm', 'path', fixture)).trim().match(/^package:(\S+)$/)?.[1];
  assert.ok(installed, 'Install the disposable schedule fixture first');
  const hash = (await adb('shell', 'run-as', fixture, 'sha256sum', installed)).trim().split(/\s+/)[0];
  assert.equal(hash.toLowerCase(), apkSha256, 'Installed fixture must match the supplied APK');
  assert.deepEqual(await counts(), fresh, 'Use a fresh fixture install');
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      onboardingDone: true,
      selectedModel: 'live',
      settings: {
        phoneObservationMode: 'accessibility',
        language: 'zh-CN',
        adbPath,
        scrcpyPath,
        autoStart: false,
        closeBehavior: 'quit',
        closeChosen: true,
        notifications: false,
        acceptQueue: true,
      },
      models: [{ id: 'live', name: 'Live regression', baseUrl, model, tools: true, vision: true }],
    }),
  );
  app = await electron.launch({
    executablePath: electronPath,
    args: ['.'],
    timeout: 45000,
    env: { ...process.env, ADB: adbPath, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await editor().waitFor();
  assert.equal(await page.locator('.nav > [data-testid="nav:schedules"]').count(), 1);
  assert.equal(await page.locator('[data-testid="scheduleDraft"]').count(), 0);
  requireOnlyTestPhone(
    await until('bound phone', (s) =>
      s.devices.some((device) => device.serial === serial && device.state === 'device') ? s : null,
    ),
  );
  await preparePhone();
  await launchFixture('ready');

  await rpc('queue.pause');
  const minute = 60_000;
  const at = Math.ceil((Date.now() + 20_000) / minute) * minute;
  const timer = await createSchedule({ title: '回归定时签到', at });
  const marker = 'QA-CHAT-REG-01';
  const request =
    'Open the test app ' +
    fixture +
    ' and read the exact check-in status with the phone UI tool. ' +
    'Leave the controls untouched. Include reference ' +
    marker +
    ' in the answer.';
  await send(request);
  const queued = await until('ordinary message queued', (s) =>
    s.tasks.find((task) => task.prompt === request && task.status === 'queued'),
  );
  await runCase('timer waits with the ordinary queue paused', async () => {
    const held = await until(
      'due timer waiting for resume',
      (s) => {
        const item = scheduleById(s, timer);
        return item?.waiting === 'paused' && item;
      },
      100000,
    );
    assert.equal(held.next.at, at);
    assert.equal(held.runs.length, 0);
    const waitingTask = (await state()).tasks.find((task) => task.id === queued.id);
    assert.equal(waitingTask?.status, 'queued');
    assert.equal(waitingTask.performance?.modelRequests ?? 0, 0);
    assert.deepEqual(await counts(), fresh);
    return { outcome: 'waiting for resume', plannedAt: new Date(at).toISOString(), modelRequests: 0 };
  });
  requireOnlyTestPhone(await state());
  await rpc('queue.resume');
  const first = await runCase('ordinary conversation reads the phone after resume', async () => {
    const task = await until(
      'ordinary live result',
      (s) => s.tasks.find((item) => item.id === queued.id && terminal.has(item.status)),
      150000,
    );
    const result = modelResult(task);
    assert.match(task.result, /Not checked in today/i);
    assert.ok(
      result.steps.some(
        (step) => step.name === 'mobile_list_elements_on_screen' && step.status === 'completed',
      ),
    );
    return { ...result, outcome: 'observed pre-check-in status' };
  });
  await runCase('due timer catches up once after the ordinary task', async () => {
    const result = await scheduledResult(timer, 1, 'checked_in');
    assert.equal(result.at, at);
    assert.ok(Date.parse(result.startedAt) >= Date.parse(first.endedAt));
    assert.notEqual(result.sessionId, first.sessionId);
    assert.match(result.evidence, successReceipt);
    assert.deepEqual(result.counters, signed);
    assert.equal(scheduleById(await state(), timer).next, null);
    return result;
  });

  await runCase('history search opens the same live conversation for a follow-up', async () => {
    await page.locator('[data-testid="nav:history"]').click();
    await page.locator('#history-search').fill(marker);
    const row = page.locator('.history-row [data-testid="open"]');
    await row.waitFor();
    assert.equal(await row.count(), 1);
    await row.click();
    const followup =
      'Please re-read the same test app with the phone UI tool and quote the current status and receipt. Leave the controls untouched.';
    requireOnlyTestPhone(await state());
    await send(followup);
    const task = await until(
      'ordinary live follow-up',
      (s) => s.tasks.find((item) => item.prompt === followup && terminal.has(item.status)),
      150000,
    );
    const result = modelResult(task);
    assert.equal(result.sessionId, first.sessionId);
    assert.match(task.result, successReceipt);
    assert.ok(
      result.steps.some(
        (step) => step.name === 'mobile_list_elements_on_screen' && step.status === 'completed',
      ),
    );
    assert.deepEqual(await counts(), signed);
    await screen('follow-up');
    return { ...result, outcome: 'same conversation observed the new receipt' };
  });

  await runCase('app enter skips an already completed check-in and suppresses repeat execution', async () => {
    await launchFixture('ready');
    const id = await createSchedule({ title: '回归前台触发', event: 'app-enter' });
    await delay(5500);
    assert.equal(scheduleById(await state(), id).runs.length, 0, 'Existing foreground is only a baseline');
    await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await delay(6000);
    const change = Date.now();
    await launchFixture('ready');
    const result = await scheduledResult(id, 1, 'already_done');
    assert.equal(result.trigger, 'app-enter');
    assert.ok(result.at >= change);
    assert.match(result.evidence, successReceipt);
    assert.deepEqual(result.counters, signed);
    await delay(9000);
    assert.equal(scheduleById(await state(), id).runs.length, 1);
    assert.deepEqual(await counts(), signed);
    await rpc('schedule.enable', { id, enabled: false });
    return result;
  });

  const attention = await runCase('app leave requests help for a sign-in gate', async () => {
    await launchFixture('login');
    const id = await createSchedule({ title: '回归登录拦截', event: 'app-leave' });
    const change = Date.now();
    await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    const result = await scheduledResult(id, 1, 'needs_attention');
    assert.equal(result.trigger, 'app-leave');
    assert.ok(result.at >= change);
    assert.match(result.evidence, /sign.?in|log.?in|verification|登录|验证码/i);
    assert.deepEqual(result.counters, signed);
    return { ...result, scheduleId: id };
  });

  await runCase('run now rechecks after the sign-in gate clears', async () => {
    await launchFixture('ready');
    await showSchedules();
    const item = page.locator('[data-schedule-id="' + attention.scheduleId + '"]');
    await item.locator('[data-testid="schedule:run"]').click();
    const result = await scheduledResult(attention.scheduleId, 2, 'already_done', true);
    assert.match(result.evidence, successReceipt);
    assert.deepEqual(result.counters, signed);
    await rpc('schedule.enable', { id: attention.scheduleId, enabled: false });
    return result;
  });

  await runCase('save and try reports a pending receipt without submitting twice', async () => {
    await launchFixture('pending');
    const id = await createSchedule({ title: '回归待确认试跑', at: Date.now() + 86_400_000, trial: true });
    const result = await scheduledResult(id, 1, 'unconfirmed', true);
    assert.match(result.evidence, /pending|no check-in receipt|待确认|未确认|待验证|无.*回执/i);
    assert.deepEqual(result.counters, { ...signed, pendingTaps: 1 });
    assert.equal(scheduleById(await state(), id).enabled, false);
    return result;
  });
  receipt.passed = true;
} catch (error) {
  receipt.failure = error.message;
  console.error(receipt.failure);
  process.exitCode = 1;
} finally {
  if (page) {
    await rpc('queue.pause').catch(() => {});
    const snapshot = await state().catch(() => null);
    for (const task of snapshot?.tasks || [])
      if (!terminal.has(task.status)) await rpc('task.stop', { id: task.id }).catch(() => {});
    if (snapshot?.deviceUnlocks?.[serial]?.hasPassword)
      await rpc('device.unlock.save', { serial, mode: 'manual' }).catch(() => {});
  }
  await app?.close().catch(() => {});
  try {
    for (const name of ['state.json', 'state.json.previous']) {
      const file = path.join(dataDir, name);
      const text = await fs.readFile(file, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!text) continue;
      const saved = JSON.parse(text);
      if (Object.keys(saved.deviceUnlocks || {}).length)
        await fs.writeFile(file, JSON.stringify({ ...saved, deviceUnlocks: {} }, null, 2) + '\n');
    }
    await screen('after-exit');
  } catch (error) {
    receipt.cleanupFailure = error.message;
    receipt.passed = false;
    process.exitCode = 1;
  }
  await saveReceipt();
  console.log(JSON.stringify({ passed: receipt.passed, receipt: path.join(out, 'receipt.json') }));
}
