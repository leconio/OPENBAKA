import { _electron as electron } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const root = process.cwd();
const dir = path.resolve('artifacts/acceptance');
await fs.mkdir(dir, { recursive: true });
const phase = process.argv[2] || 'ui';
const packaged = !!process.env.KAKA_EXECUTABLE;
const env = {
  ...process.env,
  KAKA_DATA_DIR: process.env.KAKA_QA_DATA_DIR || path.join(root, '.kaka/desktop-acceptance'),
};
if (packaged) delete env.KAKA_NODE;
else env.KAKA_NODE = process.execPath;
const application = await electron.launch({
  executablePath: process.env.KAKA_EXECUTABLE || path.join(root, 'node_modules/electron/dist/electron.exe'),
  args: packaged ? [] : ['.'],
  env,
  timeout: 40000,
});
const page = await application.firstWindow();
const errors = [];
page.on('pageerror', (error) => {
  errors.push(error.message);
  console.log('PAGE_ERROR', error.message);
});
const state = () => page.evaluate(() => window.kaka.state());
const command = (method, args = {}) =>
  page.evaluate(({ method, args }) => window.kaka.invoke(method, args), { method, args });
const screenshot = async (name) => page.screenshot({ path: path.join(dir, name + '.png') });
async function poll(predicate, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const current = await state();
    if (current && predicate(current)) return current;
    await delay(400);
  }
  throw Error('Timed out waiting for host state');
}
async function observeVersions() {
  await command('screen.takeover');
  const observed = await command('screen.manual', { name: 'mobile_list_elements_on_screen', arguments: {} });
  const text = observed.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
  assert.match(text, /One UI 版本[\s\S]{0,350}9\.0/);
  assert.match(text, /Android 版本[\s\S]{0,350}17/);
  const screen = await command('screen.capture');
  await poll((s) => s.screen?.capturedAt === screen.capturedAt);
  await fs.writeFile(path.join(dir, 'phone-final.png'), Buffer.from(screen.data, 'base64'));
  await command('screen.continue');
  await delay(100);
  await page.evaluate(() => {
    const el = document.querySelector('.messages');
    if (el) el.scrollTop = el.scrollHeight;
  });
  await screenshot('11-device-result');
  await fs.writeFile(
    path.join(dir, 'device-observation.json'),
    JSON.stringify(
      {
        time: screen.capturedAt,
        serial: screen.serial,
        android: '17',
        oneUI: '9.0',
        fullLiveHierarchyVerified: true,
        physicalScreenOff: (await state()).deviceStatus.screenOff,
      },
      null,
      2,
    ),
  );
}
async function unlock() {
  await command('device.control');
  await command('screen.takeover');
  const adb = 'C:/Android/Sdk/platform-tools/adb.exe';
  await promisify(execFile)(
    adb,
    ['-s', 'SERIAL', 'shell', 'input keyevent 82; input swipe 540 1800 540 500 250'],
    { windowsHide: true },
  );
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
    const child = spawn(adb, ['-s', 'SERIAL', 'shell'], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(Error('Unlock input failed'))));
    child.stdin.end('input text ' + secret + '\ninput keyevent 66\n');
    secret = '';
  });
  await delay(1200);
  await command('device.sleep');
  await command('device.refresh');
  const current = await poll((s) => s.deviceStatus.locked === false, 10000);
  assert.equal(current.deviceStatus.screenOff, true);
  await command('screen.continue');
  console.log('UNLOCK_VERIFIED');
}
try {
  await page.waitForSelector('.shell', { timeout: 120000 });
  if (await page.locator('#modal-title').filter({ hasText: '首次设置' }).count()) {
    await page.getByRole('button', { name: '开始设置', exact: true }).click();
    await page.getByRole('button', { name: '开始检查', exact: true }).click();
    await page.locator('#onboard-diagnostic .component-row').first().waitFor({ timeout: 30000 });
    await screenshot('01-onboarding');
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: '下一步', exact: true }).click();
    await page.getByRole('button', { name: '完成并进入工作台', exact: true }).click();
  }
  await poll((s) => s.service.status === 'ready', 150000);
  if (phase === 'ui') {
    await page.getByRole('button', { name: '工作台', exact: true }).click();
    await screenshot('02-workbench-empty');
    await page.getByRole('button', { name: '接入渠道', exact: true }).click();
    await screenshot('03-channels');
    assert.equal(await page.locator('.nav button').filter({ hasText: '微信' }).count(), 0);
    await page.getByRole('button', { name: '管理连接', exact: true }).click();
    await screenshot('04-wechat');
    await page.getByRole('button', { name: '设备', exact: true }).click();
    await screenshot('05-devices');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '模型', exact: true }).click();
    await screenshot('06-models');
    await page.getByRole('button', { name: '检查连接', exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector('#toast')?.textContent?.includes('连接成功'),
      undefined,
      { timeout: 100000 },
    );
    await page.getByRole('button', { name: '任务与权限', exact: true }).click();
    await screenshot('07-limits');
    await page.getByRole('button', { name: '诊断', exact: true }).click();
    await page.getByRole('button', { name: '重新检查', exact: true }).click();
    await screenshot('08-diagnostics');
    await page.getByRole('button', { name: '会话记录', exact: true }).click();
    await screenshot('09-history');
    await page.setViewportSize({ width: 1080, height: 760 });
    await screenshot('10-minimum-window');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false);
  }
  if (phase === 'device' || phase === 'controls' || phase === 'observe') {
    await page.getByRole('button', { name: '设备', exact: true }).click();
    const current = await state();
    if (current.serial !== 'SERIAL' || !current.selectedDevices.includes('SERIAL'))
      await page.locator('[data-testid="selectDevice"][data-serial="SERIAL"]').click();
    await command('device.control');
    await command('device.refresh');
    await poll((s) => s.deviceStatus.screenOff === true);
    if ((await state()).deviceStatus.locked) await unlock();
    console.log('DEVICE_STATUS', (await state()).deviceStatus);
    await page.getByRole('button', { name: '工作台', exact: true }).click();
  }
  if (phase === 'device') {
    await page
      .locator('#draft')
      .fill(
        '打开手机设置，查一下这台手机的 Android 版本和 One UI 版本。不要更改任何设置；读取后截一张结果图并报告。',
      );
    const before = new Set((await state()).tasks.map((t) => t.id));
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const finalState = await poll(
      (s) => s.tasks.some((t) => !before.has(t.id) && ['completed', 'failed', 'canceled'].includes(t.status)),
      600000,
    );
    const result = finalState.tasks.find((t) => !before.has(t.id));
    await delay(200);
    await screenshot('11-device-result');
    await fs.writeFile(
      path.join(dir, 'device-task.json'),
      JSON.stringify(
        {
          ...result,
          screenshots: result.screenshots.map((s) => ({ capturedAt: s.capturedAt, serial: s.serial })),
        },
        null,
        2,
      ),
    );
    for (let i = 0; i < result.screenshots.length; i++) {
      const image = result.screenshots[i].data
        ? result.screenshots[i]
        : await command('screen.read', { id: result.screenshots[i].imageId });
      await fs.writeFile(path.join(dir, `phone-${i + 1}.png`), Buffer.from(image.data, 'base64'));
    }
    console.log(
      'TASK_RESULT',
      JSON.stringify({
        status: result.status,
        result: result.result,
        error: result.error,
        steps: result.steps.map((s) => [s.name, s.status]),
      }),
    );
    assert.equal(result.status, 'completed');
    assert.match(result.result, /Android|安卓/);
    await observeVersions();
  }
  if (phase === 'observe') {
    const completed = (await state()).tasks.find((t) => t.id === 'e37c1f6f-af0d-4eb9-b56d-2c6184eea79b');
    assert.equal(completed?.status, 'completed');
    await page.locator(`[data-testid="open"][data-id="${completed.id}"]`).first().click();
    await observeVersions();
  }
  if (phase === 'controls') {
    const phone = async (name, args = {}) => {
      const r = await command('screen.manual', { name, arguments: args });
      assert.notEqual(
        r.isError,
        true,
        r.content
          ?.filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n'),
      );
      return r;
    };
    await command('screen.takeover');
    await phone('mobile_launch_app', { packageName: 'com.android.settings' });
    await phone('mobile_press_button', { button: 'HOME' });
    await phone('mobile_launch_app', { packageName: 'com.android.settings' });
    let searchLine;
    for (let i = 0; i < 6; i++) {
      const elements = await phone('mobile_list_elements_on_screen');
      const text = elements.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n');
      searchLine = text.split('\n').find((l) => /搜索/.test(l));
      if (searchLine) break;
      await phone('mobile_press_button', { button: 'BACK' });
      await delay(200);
    }
    assert.ok(searchLine, 'Settings search control must be observed before tap');
    const ref = searchLine.match(/@e\d+/)?.[0];
    assert.ok(ref);
    await phone('mobile_click_on_screen_at_coordinates', { ref });
    await phone('mobile_type_keys', { text: '显示', submit: false });
    await delay(800);
    const typed = await phone('mobile_list_elements_on_screen');
    assert.match(
      typed.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n'),
      /显示/,
    );
    assert.equal(
      JSON.stringify((await command('state')).logs).includes('Typed text:'),
      false,
      'Manual input must not enter diagnostic logs',
    );
    const manualScreen = await command('screen.capture');
    await poll((s) => s.screen?.capturedAt === manualScreen.capturedAt);
    await delay(100);
    await fs.writeFile(path.join(dir, 'manual-chinese-phone.png'), Buffer.from(manualScreen.data, 'base64'));
    await screenshot('13-manual-chinese-input');
    await phone('mobile_press_button', { button: 'BACK' });
    await phone('mobile_press_button', { button: 'BACK' });
    await command('screen.continue');
    await command('device.refresh');
    assert.equal((await poll((s) => s.deviceStatus.screenOff === true)).deviceStatus.locked, false);
    // A real DSH run waits at the host tool, while another task remains queued.
    await page.locator('.new-task').click();
    await page
      .locator('#draft')
      .fill(
        '本次是等待与停止功能验证。先调用 request_input 问我“继续观察吗？”。在我回答之前，不要调用其他工具，也不要结束任务。',
      );
    const before = new Set((await state()).tasks.map((t) => t.id));
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const first = (
      await poll((s) => s.tasks.some((t) => !before.has(t.id) && t.status === 'waiting_input'), 120000)
    ).tasks.find((t) => !before.has(t.id));
    await screenshot('14-waiting-for-answer');
    await page.locator('#draft').fill('仅观察当前页面，不进行任何点击或输入，截一张图后结束。');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    const second = (
      await poll((s) => s.tasks.some((t) => t.id !== first.id && !before.has(t.id) && t.status === 'queued'))
    ).tasks.find((t) => t.id !== first.id && !before.has(t.id));
    const started = Date.now();
    await page.locator(`[data-testid="stop"][data-id="${first.id}"]`).click();
    const stopped = await poll((s) => s.tasks.find((t) => t.id === first.id)?.status === 'canceled', 20000);
    assert.equal(stopped.queuePaused, false);
    assert.equal(stopped.tasks.find((t) => t.id === second.id).status, 'canceled');
    const stopMs = Date.now() - started;
    await delay(1700);
    assert.equal((await state()).tasks.find((t) => t.id === second.id).actionCount, 0);
    await screenshot('15-stopped-conversation');
    console.log('STOP_VERIFIED_MS', stopMs, 'CANCELED_FOLLOW_UP_ACTIONS', 0);
    await command('service.start');
    await command('model.save', {
      id: 'qa-key',
      name: 'Protected storage verification',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'deepseek-v4.1-flash:1017-cloud',
      vision: true,
      key: 'kaka-nonsensitive-verification-token',
    });
    const stateFile = await fs.readFile('.kaka/desktop-acceptance/state.json', 'utf8');
    assert.equal(stateFile.includes('kaka-nonsensitive-verification-token'), false);
    const tested = await command('model.test', {
      model: { ...(await command('state')).models.find((m) => m.id === 'qa-key') },
    });
    assert.equal(tested.ok, true);
    await command('model.delete', { id: 'qa-key' });
    const completed = (await state()).tasks.find((t) => t.status === 'completed');
    assert.ok(completed);
    await application.evaluate(
      ({ dialog }, file) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      },
      path.join(dir, 'task-report.zip'),
    );
    await command('app.exportTask', { id: completed.id, screenshots: true });
    assert.ok((await fs.stat(path.join(dir, 'task-report.zip'))).size > 100);
    await application.evaluate(
      ({ dialog }, file) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      },
      path.join(dir, 'diagnostics.zip'),
    );
    await command('app.exportDiagnostics', { tasks: false, screenshots: false });
    assert.ok((await fs.stat(path.join(dir, 'diagnostics.zip'))).size > 100);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '常规', exact: true }).click();
    await page.locator('#setting-theme').selectOption('dark');
    await poll((s) => s.settings.theme === 'dark');
    await screenshot('16-dark-mode');
    await page.locator('#setting-theme').selectOption('light');
    await poll((s) => s.settings.theme === 'light');
    await fs.writeFile(
      path.join(dir, 'controls-detail.json'),
      JSON.stringify(
        {
          stopMs,
          queuedPhoneActions: 0,
          chineseInputObserved: true,
          protectedStorageRoundTrip: tested.ok,
          realPhone: 'SERIAL',
          pickerAutomatedForExport: true,
        },
        null,
        2,
      ),
    );
  }
  if (phase === 'channel') {
    await page.getByRole('button', { name: '接入渠道', exact: true }).first().click();
    await page.getByRole('button', { name: '管理连接', exact: true }).click();
    await page.getByRole('button', { name: '绑定微信 ClawBot', exact: true }).click();
    const qrState = await poll((s) => !!s.wechat.qr || s.wechat.status === 'failed', 30000);
    if (!qrState.wechat.qr) throw Error(qrState.wechat.error || 'No QR returned');
    await fs.writeFile(
      path.join(dir, 'clawbot-qr.png'),
      Buffer.from(qrState.wechat.qr.split(',')[1], 'base64'),
    );
    await screenshot('12-clawbot-qr');
    console.log('REAL_QR_READY');
    if (process.env.KAKA_WAIT_WECHAT === '1') await poll((s) => s.wechat.bound, 240000);
  }
  assert.deepEqual(errors, []);
  const current = await state();
  await fs.writeFile(
    path.join(dir, `${phase}-receipt.json`),
    JSON.stringify(
      {
        phase,
        time: new Date().toISOString(),
        errors,
        service: current.service,
        device: current.deviceStatus,
        channels: current.channels.map(({ qr, ...c }) => c),
        platform: process.platform,
      },
      null,
      2,
    ),
  );
  console.log('VERIFIED', phase);
} catch (error) {
  await screenshot('failure-' + phase).catch(() => {});
  console.error('VERIFY_FAILED', error.stack);
  process.exitCode = 1;
} finally {
  await command('service.stop').catch(() => {});
  await application.close();
}
