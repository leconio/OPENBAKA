import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { DeviceManager } from '../../../packages/host/src/device.mjs';
import { PhoneMirror } from '../../../packages/host/src/mirror.mjs';
import { projectRoot } from '../../../scripts/lib/layout.mjs';

// Explicit live acceptance against the task's isolated, network-only ADB server.
assert.equal(process.env.ADB_SERVER_SOCKET, 'tcp:127.0.0.1:5038');
const serials = (process.env.KAKA_P2P_TEST_DEVICES || '').split(',');
assert.equal(serials.length, 2);
assert.ok(serials.every((serial) => /^192\.168\.51\.\d+:5555$/.test(serial)));
const out = path.resolve(process.env.KAKA_MIRROR_OUT || 'artifacts/qa/p2p-review-20261108/live-mirror');
await fs.mkdir(out, { recursive: true });
const device = new DeviceManager({
  root: projectRoot,
  config: () => ({
    adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
    scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
  }),
});
assert.ok(!(await device.adb(['devices'])).includes('SERIAL'));
const module = await build({
  entryPoints: ['apps/desktop/src/renderer/lib/phone/mirror.ts'],
  absWorkingDir: projectRoot,
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'KakaMirrorQA',
});
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const receipt = {
  passed: false,
  boundary:
    'Actual desktop PhoneMirror and PhoneVideo modules, real MuMu Android and Google Chrome WebCodecs; isolated renderer acceptance, not a full desktop window test.',
  cases: [],
};
let mirror,
  tail = Promise.resolve();
async function until(read, predicate, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(100);
  }
  throw Error('Live desktop mirror did not reach the required device/decoder state');
}
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    bypassCSP: true,
    viewport: { width: 760, height: 850 },
  });
  const page = await context.newPage();
  await page.goto('https://127.0.0.1:18787/', { waitUntil: 'domcontentloaded' });
  await page.addScriptTag({ content: module.outputFiles[0].text });
  for (const [index, serial] of serials.entries()) {
    await device.shell(['am', 'start', '-a', 'android.settings.SETTINGS'], { serial });
    const id = await page.evaluate((serial) => {
      document.body.replaceChildren();
      window.mirrorFailures = 0;
      window.phoneVideo = new KakaMirrorQA.PhoneVideo(
        serial,
        () => {},
        () => window.mirrorFailures++,
      );
      document.body.append(window.phoneVideo.canvas);
      window.phoneVideo.canvas.style.cssText = 'height:800px;max-width:100%;object-fit:contain';
      return window.phoneVideo.id;
    }, serial);
    let packets = 0,
      keyframes = 0;
    mirror = new PhoneMirror(device, (event) => {
      if (event.type === 'packet') {
        packets++;
        if (event.key) keyframes++;
      }
      tail = tail.then(() =>
        page.evaluate(
          (event) => {
            if (event.bytes) event.bytes = Uint8Array.from(event.bytes);
            window.phoneVideo.receive(event);
          },
          { ...event, ...(event.bytes ? { bytes: [...event.bytes] } : {}) },
        ),
      );
      void tail.catch(() => {});
    });
    mirror.start(serial, id);
    const picture = await until(
      async () => {
        await tail;
        return page.evaluate(() => ({
          ready: window.phoneVideo.hasPicture,
          failures: window.mirrorFailures,
          width: window.phoneVideo.canvas.width,
          height: window.phoneVideo.canvas.height,
        }));
      },
      (value) => value.ready || value.failures,
    );
    assert.equal(picture.failures, 0);
    assert.ok(picture.ready && packets > 0 && keyframes > 0);
    const off = await until(
      () => device.status(serial, { lightweight: true }),
      (value) => value.screenOff === true,
    );
    assert.equal(off.screenOff, true);
    await page.screenshot({ path: path.join(out, `MuMu-${index + 1}-desktop-mirror.png`) });
    const { width, height } = mirror.session;
    await mirror.input(serial, { id, width, height, type: 'key', button: 'HOME' });
    await until(
      () => device.shell(['dumpsys', 'activity', 'activities'], { serial }),
      (value) => /ResumedActivity:.*?\s(?!com\.android\.settings\/)[\w.]+\/[\w.$]+\s/.test(value),
    );
    await mirror.stop();
    mirror = null;
    await tail;
    assert.equal((await device.status(serial, { lightweight: true })).screenOff, true);
    await page.evaluate(() => window.phoneVideo.close());
    receipt.cases.push({
      serial,
      packets,
      keyframes,
      width: picture.width,
      height: picture.height,
      decoded: true,
      actualHomeNavigation: true,
      physicalDisplayOff: true,
    });
    console.log(`PASS MuMu-${index + 1}: desktop H.264 decoding, Home input, physical display off`);
  }
  receipt.passed = true;
} finally {
  await mirror?.stop();
  await tail.catch(() => {});
  await browser.close();
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
}
