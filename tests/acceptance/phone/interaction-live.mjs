import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { DeviceManager } from '../../../packages/host/src/device.mjs';
import { PNG } from 'pngjs';

const serial = process.env.KAKA_TEST_SERIAL;
const adbPath = process.env.KAKA_TEST_ADB;
const scrcpyPath = process.env.KAKA_TEST_SCRCPY;
assert.ok(serial && adbPath && scrcpyPath, 'An explicit phone, ADB and scrcpy are required');
const phase = process.env.KAKA_TEST_PHASE || 'after';
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/phone-interaction', phase);
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-interaction-'));
await fs.mkdir(out, { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const receipt = {
  phase,
  sourceSnapshotId: manifest.sourceSnapshotId,
  scope:
    'Actual Windows Electron and S25, no model, messages or phone settings changes. Vertical Settings drags and horizontal Home drags; restore original activity afterward.',
  openings: [],
  drags: [],
  wheels: [],
  cancellations: [],
  screen: [],
  passed: false,
};
const run = promisify(execFile);
const adb = async (...args) =>
  (
    await run(adbPath, ['-s', serial, ...args], {
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 8 * 1024 * 1024,
    })
  ).stdout;
const device = new DeviceManager({
  root: process.cwd(),
  dataDir,
  config: () => ({ adbPath, scrcpyPath }),
  log: () => {},
});
async function screen(label) {
  const status = await device.status(serial, { lightweight: true });
  receipt.screen.push({ label, physicalScreenOff: status.screenOff });
  assert.equal(status.screenOff, true, label);
}
let app, page, originalActivity;
const rpc = (method, args = {}) =>
  page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
const state = () => page.evaluate(() => window.kaka.state());
async function drag(direction, index) {
  const canvas = page.locator('#phone-video');
  const box = await canvas.boundingBox();
  assert.ok(box);
  const horizontal = direction === 'left' || direction === 'right';
  const reverse = direction === 'right' || direction === 'down';
  const a = reverse ? 0.27 : 0.73,
    b = reverse ? 0.73 : 0.27;
  const start = {
    x: box.x + box.width * (horizontal ? a : 0.55),
    y: box.y + box.height * (horizontal ? 0.72 : a),
  };
  const end = {
    x: box.x + box.width * (horizontal ? b : 0.55),
    y: box.y + box.height * (horizontal ? 0.72 : b),
  };
  const signature = () =>
    canvas.evaluate((canvas) => {
      const sample = document.createElement('canvas');
      sample.width = 64;
      sample.height = 96;
      sample
        .getContext('2d')
        .drawImage(canvas, 0, canvas.height * 0.12, canvas.width, canvas.height * 0.75, 0, 0, 64, 96);
      return sample.toDataURL();
    });
  const before = await signature();
  const stamp = await page.evaluate(() => {
    window.__interaction.frames = [];
    return Date.now();
  });
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= 20; step++) {
    await page.mouse.move(
      start.x + ((end.x - start.x) * step) / 20,
      start.y + ((end.y - start.y) * step) / 20,
    );
    await delay(12);
  }
  await delay(90);
  const during = await signature();
  const releasedAt = Date.now();
  const duringFrames = await page.evaluate(() => window.__interaction.frames.length);
  await page.mouse.up();
  const settledBy = Date.now() + 12000;
  while (Date.now() < settledBy) {
    const pending = await app.evaluate(
      ({}, stamp) =>
        globalThis.__interactionCalls.some(
          (call) =>
            call.startedAt >= stamp &&
            ['screen.input', 'screen.manual'].includes(call.method) &&
            call.durationMs === undefined,
        ),
      stamp,
    );
    if (!pending) break;
    await delay(30);
  }
  const inputCompletedAfterReleaseMs = Date.now() - releasedAt;
  await delay(250);
  const frames = await page.evaluate(() => window.__interaction.frames);
  const calls = await app.evaluate(() => globalThis.__interactionCalls);
  const inputs = calls.filter(
    (call) => call.startedAt >= stamp && ['screen.input', 'screen.manual'].includes(call.method),
  );
  assert.ok(
    inputs.every((input) => input.ok),
    'Every actual gesture command must succeed',
  );
  const gaps = frames
    .slice(1)
    .map((time, i) => time - frames[i])
    .sort((a, b) => a - b);
  const imageA = PNG.sync.read(Buffer.from(before.split(',')[1], 'base64'));
  const imageB = PNG.sync.read(Buffer.from(during.split(',')[1], 'base64'));
  let total = 0,
    pixels = 0;
  for (let i = 0; i < imageA.data.length; i += 4) {
    const difference =
      (Math.abs(imageA.data[i] - imageB.data[i]) +
        Math.abs(imageA.data[i + 1] - imageB.data[i + 1]) +
        Math.abs(imageA.data[i + 2] - imageB.data[i + 2])) /
      3;
    total += difference;
    if (difference > 15) pixels++;
  }
  const changedPixelRatio = pixels / (imageA.width * imageA.height);
  receipt.drags.push({
    direction,
    index,
    durationMs: releasedAt - stamp,
    // Settings is mostly blank background: moved text occupies around 10% of
    // this crop. Require both area and intensity, beyond baseline codec noise.
    pictureChangedBeforeRelease: changedPixelRatio > 0.07 && total / (imageA.width * imageA.height) > 4,
    changedPixelRatio,
    meanPixelDifference: total / (imageA.width * imageA.height),
    inputCompletedAfterReleaseMs,
    framesBeforeRelease: duringFrames,
    moveCallsBeforeRelease: inputs.filter(
      (call) => call.type === 'touch' && call.action === 'move' && call.startedAt < releasedAt,
    ).length,
    inputCalls: inputs.length,
    inputP95Ms:
      inputs.map((call) => call.durationMs).sort((a, b) => a - b)[Math.floor(inputs.length * 0.95)] || null,
    videoGapP95Ms: gaps[Math.floor(gaps.length * 0.95)] || null,
    maxVideoGapMs: gaps.at(-1) || null,
  });
  await screen('drag-' + direction + '-' + index);
}
try {
  await screen('before');
  const production = JSON.parse(
    await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'), 'utf8'),
  );
  assert.equal(
    production.tasks.some(
      (task) => !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status),
    ),
    false,
    'The actual app must not have active tasks',
  );
  const identity = await device.identity(serial);
  const localState = JSON.parse(
    await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/Local State'), 'utf8'),
  );
  await fs.mkdir(path.join(dataDir, 'electron'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'electron/Local State'),
    JSON.stringify({ os_crypt: localState.os_crypt }),
  );
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      onboardingDone: true,
      settings: {
        language: 'zh-CN',
        theme: 'light',
        autoStart: false,
        closeBehavior: 'quit',
        closeChosen: true,
        notifications: false,
        adbPath,
        scrcpyPath,
      },
      deviceUnlocks: production.deviceUnlocks?.[identity]
        ? { [identity]: production.deviceUnlocks[identity] }
        : {},
    }),
  );
  originalActivity = (await adb('shell', 'dumpsys', 'activity', 'activities')).match(
    /mResumedActivity:.*? ([\w.]+\/[\w.$]+) /,
  )?.[1];
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir, ADB: adbPath },
    timeout: 45000,
  });
  page = await app.firstWindow();
  await page.locator('#draft').waitFor();
  await page.evaluate(() => {
    window.__interaction = { frames: [] };
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      const value = draw.apply(this, args);
      if (this.canvas.id === 'phone-video') window.__interaction.frames.push(performance.now());
      return value;
    };
  });
  await rpc('device.refresh');
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('command');
    globalThis.__interactionCalls = [];
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args = {}) => {
      const entry = { method, type: args.type, action: args.action, startedAt: Date.now() };
      globalThis.__interactionCalls.push(entry);
      try {
        const result = await original(event, method, args);
        entry.ok = true;
        entry.delivered = result === true;
        return result;
      } finally {
        entry.durationMs = Date.now() - entry.startedAt;
      }
    });
  });
  await page.locator('[data-testid="nav:devices"]').first().click();
  if (phase === 'after') {
    await adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
    await delay(400);
    const wakefulnessBefore = (await adb('shell', 'dumpsys', 'power')).match(/^\s*mWakefulness=(\w+)/m)?.[1];
    await screen('cold-opening-before');
    const cold = Date.now();
    await page.locator(`.phone-card[data-serial="${serial}"]`).click();
    await page.locator('#phone-video').waitFor({ timeout: 20000 });
    receipt.openings.push({ kind: 'logical-sleep', wakefulnessBefore, firstPictureMs: Date.now() - cold });
    assert.equal((await state()).manual, false, 'Viewing must not take ownership');
    await screen('cold-opening-live');
    const pixels = await page.locator('#phone-video').evaluate((canvas) => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let visible = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] > 90) visible++;
      return visible / (data.length / 4);
    });
    assert.ok(pixels > 0.1, 'First live picture must contain actual phone content');
    await page.locator('[data-testid="nav:devices"]').first().click();
  }
  await rpc('screen.takeover', { serial });
  const started = Date.now();
  await page.locator(`.phone-card[data-serial="${serial}"]`).click();
  await page.locator('#phone-video').waitFor({ timeout: 20000 });
  receipt.openings.push({ kind: 'warm-phone', firstPictureMs: Date.now() - started });
  await page.waitForFunction(async () => (await window.kaka.state()).manual === true);
  await page.waitForFunction(() =>
    document.querySelector('#phone-video')?.classList.contains('manual-cursor'),
  );
  await adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  await delay(700);
  for (let index = 0; index < 3; index++) {
    await drag('up', index);
    await drag('down', index);
  }
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  await delay(600);
  for (let index = 0; index < 3; index++) {
    await drag('left', index);
    await drag('right', index);
  }
  await adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
  await delay(600);
  if (phase === 'after') {
    const box = await page.locator('#phone-video').boundingBox();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.6);
    for (const dy of [220, -220]) {
      const started = Date.now();
      const before = await page.locator('#phone-video').evaluate((canvas) => canvas.toDataURL());
      await page.mouse.wheel(0, dy);
      await delay(350);
      const after = await page.locator('#phone-video').evaluate((canvas) => canvas.toDataURL());
      const inputs = await app.evaluate(
        ({}, stamp) =>
          globalThis.__interactionCalls.filter(
            (call) => call.startedAt >= stamp && call.method === 'screen.input' && call.type === 'scroll',
          ),
        started,
      );
      assert.ok(inputs.length, 'Wheel must use the live control connection');
      assert.notEqual(before, after, 'Wheel must update the actual phone picture');
      receipt.wheels.push({
        dy,
        calls: inputs.length,
        maxInputMs: Math.max(...inputs.map((call) => call.durationMs)),
      });
    }
    await screen('wheel-live');
    const started = Date.now();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.65);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 8 });
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await delay(150);
    await page.mouse.up();
    const cancelled = await app.evaluate(
      ({}, stamp) =>
        globalThis.__interactionCalls.filter(
          (call) => call.startedAt >= stamp && call.method === 'screen.input' && call.type === 'touch',
        ),
      started,
    );
    assert.equal(cancelled.at(-1)?.action, 'cancel', 'Losing focus must release the actual held finger');
    assert.ok(cancelled.every((call) => call.ok && call.delivered));
    receipt.cancellations.push({
      kind: 'window-blur',
      actions: cancelled.map((call) => call.action),
      passed: true,
    });
    await page.locator('#phone-video').click({ position: { x: box.width * 0.96, y: box.height * 0.08 } });
    await page.locator('[data-testid="phoneHome"]').click();
    await delay(250);
    await page.locator('[data-testid="phoneRecent"]').click();
    await delay(250);
    await page.locator('[data-testid="phoneBack"]').click();
    await delay(250);
    const keys = await app.evaluate(
      ({}, stamp) =>
        globalThis.__interactionCalls.filter(
          (call) => call.startedAt >= stamp && call.method === 'screen.input' && call.type === 'key',
        ),
      started,
    );
    assert.equal(keys.length, 3);
    assert.ok(
      keys.every((call) => call.ok && call.delivered),
      'Navigation must work after cancelling a gesture',
    );
    receipt.cancellations.push({ kind: 'navigation-after-cancel', passed: true, keys: keys.length });
    await adb('shell', 'am', 'start', '-a', 'android.settings.SETTINGS');
    await delay(500);
    await screen('cancel-and-navigation');
  }
  await page.screenshot({ path: path.join(out, 'settings-live.png') });
  if (phase === 'after') {
    assert.ok(
      receipt.drags.every((drag) => drag.moveCallsBeforeRelease > 0),
      'Moves must reach the actual phone before release',
    );
    assert.ok(
      receipt.drags.filter((drag) => drag.pictureChangedBeforeRelease).length >= 8,
      'Most drags must produce visible feedback before release',
    );
  }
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
    const s = await state().catch(() => null);
    if (s?.manual) await rpc('screen.continue').catch(() => {});
  }
  await app?.close();
  if (originalActivity) await adb('shell', 'am', 'start', '-n', originalActivity).catch(() => {});
  await adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP');
  await screen('after-exit');
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
console.log(
  JSON.stringify({
    phase,
    passed: receipt.passed,
    firstPictureMs: receipt.openings[0]?.firstPictureMs,
    drags: receipt.drags.length,
    followedBeforeRelease: receipt.drags.filter((drag) => drag.pictureChangedBeforeRelease).length,
  }),
);
