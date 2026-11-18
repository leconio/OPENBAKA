import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { observationElements } from '../../../packages/host/src/android-observation.mjs';
import { isFastRef } from '../../../packages/host/src/android-reader.mjs';
import { DOUBLE_TAP, TAP } from '../../../packages/host/src/phone-touch.mjs';
import { prepareTestPhone } from './unlock.mjs';

const serial = process.env.KAKA_TOUCH_TEST_SERIAL || 'SERIAL';
const emulator = serial !== 'SERIAL';
assert.ok(!emulator || /^127\.0\.0\.1:\d+$/.test(serial), 'Use the S25 or an isolated local Android fixture');
const fixture = 'dev.kakabaka.touchproof';
const apk = process.argv[2];
assert.ok(apk && process.env.KAKA_TOUCH_LIVE === '1', 'Provide the test APK and enable the touch test');
process.env.KAKA_PHONE_TOUCH_PACING = '1';
const token = randomUUID().slice(0, 8);
const out = path.resolve('artifacts/qa/phone-touch', token);
await fs.mkdir(out, { recursive: true });
const digest = async () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .sort();
  const hash = createHash('sha256');
  for (const file of new Set(files)) {
    const bytes = await fs.readFile(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    hash.update(JSON.stringify([file, bytes && createHash('sha256').update(bytes).digest('hex')]) + '\n');
  }
  return hash.digest('hex');
};
const source = await digest();
const host = new AppHost({ root: process.cwd(), dataDir: path.join(out, 'profile'), vault: {} });
host.state = {
  settings: {
    phoneObservationMode: 'accessibility',
    adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
    scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
  },
  serial,
  tasks: [],
  wechat: {},
};
host.changed = () => {};
host.persist = async () => {};
host.log = () => {};
if (emulator) host.device.sleepDisplay = async () => ({ locked: false });
host.taskAbort = new AbortController();
const task = {
  id: token,
  serial,
  source: 'desktop',
  devices: { deviceIds: [serial] },
  status: 'running',
  steps: [],
  actionCount: 0,
};
host.activeTask = task;
const adb = (...args) => host.device.adb(args, { serial });
const call = (name, args = {}) => host.agentCall(name, { device: serial, ...args });
const receipt = {
  device: emulator ? 'local Android emulator' : 'Galaxy S25 USB',
  source,
  apkSha256: createHash('sha256')
    .update(await fs.readFile(apk))
    .digest('hex'),
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  passed: false,
};
let installed = false,
  controlStarted = false,
  usedMobile = false;
try {
  const phones = await host.device.list();
  assert.ok(phones.some((phone) => phone.serial === serial && phone.state === 'device'));
  const existing = await adb('shell', 'pm', 'list', 'packages', '--user', '0', fixture);
  assert.equal(existing.trim(), '', 'The disposable fixture package must be unused');
  if (!emulator) {
    const display = await host.device.status(serial, { lightweight: true });
    assert.ok(
      display.locked === false || process.env.KAKA_TEST_UNLOCK_STDIN === '1',
      'Unlock the S25 using its normal control session before running the touch test',
    );
    controlStarted = true;
    await prepareTestPhone(host.device, serial);
  }
  assert.match(await adb('install', apk), /Success/);
  installed = true;
  assert.match(
    await adb('shell', 'am', 'start', '-W', '-n', `${fixture}/.MainActivity`, '--es', 'token', token),
    /Status: ok/,
  );
  if (!emulator) assert.equal((await host.device.status(serial, { lightweight: true })).screenOff, true);
  usedMobile = true;
  await host.mobile.call('mobile_list_elements_on_screen', { device: serial });
  const tap = (text, name = TAP) => ({ name, arguments: {}, target: { text } });
  const steps = [
    tap('Ordinary target'),
    tap('Ordinary target'),
    tap('Tiny'),
    tap('Covered target'),
    tap('Double target', DOUBLE_TAP),
  ];
  const tree = await call('mobile_list_elements_on_screen');
  assert.ok(observationElements(tree).some(({ ref, text }) => text === 'Ordinary target' && isFastRef(ref)));
  const result = await call('mobile_batch_commands', { steps });
  assert.equal(
    result.structuredContent.batch.completed,
    steps.length,
    result.content
      .map(({ text }) => text)
      .slice(0, 2)
      .join(' '),
  );
  await delay(380);
  const log = await adb('logcat', '-d', '-v', 'brief', '-s', 'KakaTouchProof:I', '*:S');
  const lines = log
    .split(/\r?\n/)
    .flatMap((line) => (line.includes(`${token} `) ? [line.split(`${token} `)[1]] : []));
  const events = lines.flatMap((line) => {
    const match = /^event (\d+) (\d+) (\d+) (\d+) (.*)$/.exec(line);
    return match ? [{ type: +match[1], at: +match[2], x: +match[3], y: +match[4], target: match[5] }] : [];
  });
  assert.deepEqual(
    events.filter((event) => event.type === 0).map((event) => event.target),
    ['Ordinary target', 'Ordinary target', 'Tiny', 'Covered target', 'Double target', 'Double target'],
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith('click ')),
    ['click Ordinary target', 'click Ordinary target', 'click Tiny', 'click Covered target'],
  );
  assert.equal(lines.filter((line) => line === 'recognized double').length, 1);
  assert.equal(
    lines.some((line) => line.startsWith('long ')),
    false,
  );
  assert.equal(events.length, 12);
  const holds = [],
    gaps = [];
  for (let i = 0; i < events.length; i += 2) {
    assert.equal(events[i].type, 0);
    assert.equal(events[i + 1].type, 1);
    holds.push(events[i + 1].at - events[i].at);
    if (i) gaps.push(events[i].at - events[i - 1].at);
  }
  assert.ok(
    holds.every((hold) => hold >= 55 && hold <= 120),
    JSON.stringify(holds),
  );
  assert.ok(
    gaps.slice(0, 4).every((gap) => gap >= 220),
    JSON.stringify(gaps),
  );
  assert.ok(gaps.at(-1) >= 90 && gaps.at(-1) < 250, JSON.stringify(gaps));
  const native = host.mobile.client.callTool.bind(host.mobile.client);
  let simulatedLostReceipt = false;
  host.mobile.client.callTool = async (request, ...options) => {
    if (request.name === 'mobile_long_press_on_screen_at_coordinates' && !simulatedLostReceipt) {
      simulatedLostReceipt = true;
      await native(request, ...options);
      throw Error('Synthetic lost touch receipt after delivery');
    }
    return native(request, ...options);
  };
  const partial = await call('mobile_batch_commands', { steps: [tap('Ordinary target'), tap('Neighbor')] });
  assert.equal(simulatedLostReceipt, true);
  assert.deepEqual(partial.structuredContent.batch, {
    completed: 0,
    total: 2,
    postcondition: false,
    uncertainStep: 1,
  });
  host.mobile.client.callTool = native;
  const afterLoss = await adb('logcat', '-d', '-v', 'brief', '-s', 'KakaTouchProof:I', '*:S');
  assert.equal(afterLoss.split(`${token} click Ordinary target`).length - 1, 3);
  assert.equal(afterLoss.includes(`${token} click Neighbor`), false);

  const stale = observationElements(partial).find(({ text }) => text === 'Ordinary target')?.ref;
  assert.ok(isFastRef(stale));
  await call('mobile_press_button', { button: 'HOME', observe: false });
  await assert.rejects(call(TAP, { ref: stale, observe: false }), { code: 'PHONE_PAGE_CHANGED' });
  if (!emulator) assert.equal((await host.device.status(serial, { lightweight: true })).screenOff, true);
  Object.assign(receipt, {
    passed: true,
    holdMs: holds,
    betweenTouchesMs: gaps,
    recognizedDouble: true,
    staleRefBlocked: true,
    lostReceiptStoppedBatch: true,
    ordinaryDistinctPoints: new Set(events.slice(0, 4).map(({ x, y }) => `${x},${y}`)).size,
    performance: task.performance,
  });
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  host.activeTask = null;
  if (usedMobile) await host.mobile.close().catch(() => {});
  if (installed) receipt.removed = /Success/.test(await adb('uninstall', fixture).catch(() => ''));
  if (controlStarted) await host.device.stopControl(serial);
  if (!emulator)
    receipt.screenOff =
      (await host.device.status(serial, { lightweight: true }).catch(() => null))?.screenOff === true;
  receipt.sourceVerified = source === (await digest());
  if ((!emulator && !receipt.screenOff) || !receipt.sourceVerified || (installed && !receipt.removed)) {
    receipt.passed = false;
    process.exitCode = 1;
  }
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ path: out, ...receipt, performance: undefined }, null, 2));
}
