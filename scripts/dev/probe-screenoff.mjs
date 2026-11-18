import path from 'node:path';
import fs from 'node:fs/promises';
import { DeviceManager } from '../../packages/host/src/device.mjs';
import { MobileClient } from '../../packages/host/src/mobile.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
const serial = process.env.KAKA_TEST_SERIAL || 'DEVICE_SERIAL';
const device = new DeviceManager({
  root: process.cwd(),
  dataDir: path.resolve('.kaka/screen-probe'),
  config: () => ({}),
  log: () => {},
});
const mobile = new MobileClient({
  dataDir: path.resolve('.kaka/screen-probe'),
  adbPath: () => device.adbPath(),
  log: () => {},
});
const save = async (name) => {
  const s = await device.screenshot(serial);
  await fs.writeFile(`artifacts/acceptance/${name}.png`, Buffer.from(s.data, 'base64'));
};
try {
  await device.startControl(serial);
  console.log('STATUS', await device.status(serial));
  if ((await device.status(serial)).locked) {
    await device.shell(['input', 'keyevent', 'KEYCODE_WAKEUP'], { serial });
    await device.sleepDisplay(serial);
    await device.shell(['input', 'swipe', '540', '1800', '540', '500', '250'], { serial });
    await delay(500);
    await save('unlock-before');
    console.log('UNLOCK_INPUT_REQUIRED');
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    let secret = await new Promise((resolve) => {
      let value = '';
      const receive = (bytes) => {
        for (const char of bytes.toString()) {
          if (/\d/.test(char)) value += char;
          if ((char === '\r' || char === '\n') && value) {
            process.stdin.off('data', receive);
            resolve(value);
            return;
          }
        }
      };
      process.stdin.on('data', receive);
    });
    process.stdin.setRawMode?.(false);
    process.stdin.pause();
    await new Promise((resolve, reject) => {
      const child = spawn(device.adbPath(), ['-s', serial, 'shell'], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.on('error', reject);
      child.on('exit', resolve);
      child.stdin.end('input text ' + secret + '\ninput keyevent 66\n');
      secret = '';
    });
    await delay(1200);
    await save('unlock-after');
    console.log('AFTER_UNLOCK', await device.status(serial));
    if ((await device.status(serial)).locked)
      throw Error('Unlock was not confirmed; no phone actions performed');
  }
  await mobile.start();
  console.log(
    'LAUNCH',
    await mobile.call('mobile_launch_app', { device: serial, packageName: 'com.android.settings' }),
  );
  const tap = await mobile.call('mobile_click_on_screen_at_coordinates', { device: serial, x: 500, y: 400 });
  console.log('TAP_RESULT', tap.isError ? tap.content : 'ok');
  const swipe = await mobile.call('mobile_swipe_on_screen', {
    device: serial,
    direction: 'up',
    distance: 300,
  });
  console.log('SWIPE_RESULT', swipe.isError ? swipe.content : 'ok');
  console.log('FINAL_STATUS', await device.status(serial));
  await save('screenoff-probe');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await mobile.close();
  await device.stopControl();
  console.log('CLOSED_STATUS', await device.status(serial));
}
