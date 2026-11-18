// Opt-in real Electron + selected model + existing Android emulator. Only the
// owned probe APK is installed/removed. The separate S25 is always excluded.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { sourceManifest } from '../../../scripts/lib/layout.mjs';
import { inspectApk } from '../../../packages/host/src/apk.mjs';

const root = process.cwd(),
  serial = process.env.KAKA_TEST_DEVICE;
assert.ok(serial, 'Set KAKA_TEST_DEVICE to the serial of your authorized test phone');
const execute = promisify(execFile),
  adbPath = 'C:/Android/Sdk/platform-tools/adb.exe';
const adb = async (...args) =>
  (await execute(adbPath, ['-s', serial, ...args], { windowsHide: true, timeout: 20000 })).stdout;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/app-lifecycle-live', 'run-' + Date.now());
const dataDir = path.resolve('.kaka/adversarial-app-lifecycle-' + randomUUID());
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
assert.equal(sha(JSON.stringify(await sourceManifest())), manifest.sourceSnapshotId);
const apk = path.resolve('.cache/runtime/win32-x64/network/openbaka-network-probe.apk');
const info = await inspectApk(apk, adbPath, 35, AbortSignal.timeout(45000));
assert.equal(info.packageName, 'io.github.leconio.openbaka.android.networkprobe');
const initiallyInstalled = await adb('shell', 'pm', 'list', 'packages', '--user', '0', info.packageName);
assert.ok(
  !initiallyInstalled.includes('package:' + info.packageName),
  'Only run when the test probe is initially absent',
);
const profile = JSON.parse(
  await fs.readFile(path.join(process.env.APPDATA, 'kakabaka/host/state.json'), 'utf8'),
);
const model = profile.models.find((row) => row.id === profile.selectedModel);
assert.ok(
  model && !model.encryptedKey && !(model.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
);
const deviceList = (await execute(adbPath, ['devices'], { windowsHide: true })).stdout
  .split(/\r?\n/)
  .map((line) => line.match(/^(\S+)\s+device$/)?.[1])
  .filter(Boolean);
assert.ok(deviceList.includes(serial));
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    onboardingDone: true,
    models: [model],
    selectedModel: model.id,
    decisionModel: { enabled: false },
    settings: {
      language: 'zh-CN',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      notifications: false,
      adbPath,
      scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
      aliases: { [serial]: 'UU模拟器' },
      excludedDevices: [...new Set(['SERIAL', ...deviceList.filter((id) => id !== serial)])],
    },
  }),
);
const receipt = {
  passed: false,
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: sha(await fs.readFile(import.meta.filename)),
  model: model.model,
  realModel: true,
  realElectronGUI: true,
  realAndroidEmulator: serial,
  actualPackage: info.packageName,
  apkSha256: info.sha256,
  dataDir,
  cases: [],
  rendererErrors: [],
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
let app, page;
try {
  app = await electron.launch({
    executablePath: electronPath,
    args: [path.join(root, 'tests/acceptance/harness/adversarial-entry.cjs')],
    env: {
      ...process.env,
      KAKA_ADVERSARIAL_QA: '1',
      KAKA_DATA_DIR: dataDir,
      KAKA_NODE: '',
      KAKA_RUNTIME_PREWARM: '0',
      ADB: adbPath,
    },
    timeout: 45000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => receipt.rendererErrors.push(e.message));
  await page.waitForSelector('#draft');
  const rpc = (method, args = {}) =>
    page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
  const state = () => rpc('state');
  await rpc('device.refresh');
  assert.equal(
    (await state()).devices
      .filter((d) => d.state === 'device' && !d.excluded)
      .some((d) => d.serial === serial),
    true,
  );
  receipt.runtime = await app
    .evaluate(() => globalThis.__adversarialRpc('qa.audit'))
    .then((row) => row.runtime);
  assert.ok(receipt.runtime.electron, 'Use embedded Electron Node, without a system Node override');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, apk);
  for (const [label, selectApk, goal] of [
    ['install-owned-probe', true, '安装已选择的本机 APK，然后核验准确包名和版本。'],
    [
      'uninstall-then-reinstall-in-one-task',
      true,
      '先卸载当前已安装的测试探针，核验包已消失，再用已选择的本机 APK 重装，并核验准确包名和版本。',
    ],
    ['final-uninstall-restores-baseline', false, '卸载测试探针，并用系统查询核验包已消失。'],
  ]) {
    const row = { label, passed: false, approvals: [], startedAt: new Date().toISOString() };
    receipt.cases.push(row);
    await save();
    console.log(JSON.stringify({ case: label, status: 'started' }));
    await page.locator('[data-testid="new"]').first().click();
    if (selectApk) {
      await page.locator('[data-testid="chooseApk"]').first().click();
      for (
        let i = 0;
        i < 100 && !Object.values((await state()).draftApks || {}).some((value) => value?.id);
        i++
      )
        await delay(100);
      assert.ok(Object.values((await state()).draftApks || {}).some((value) => value?.id));
    }
    const before = new Set((await state()).tasks.map((task) => task.id));
    await page
      .locator('#draft')
      .fill(
        `只使用 UU模拟器（${serial}），仅处理自有测试应用 ${info.name}，准确包名 ${info.packageName}。${goal}只用 install-app 技能提供的专用工具，不操作其他应用，不改系统设置。`,
      );
    await page.locator('#send-task').click();
    const deadline = Date.now() + 240000;
    let task;
    while (Date.now() < deadline) {
      task = (await state()).tasks.find((value) => !before.has(value.id));
      if (task?.appInstallConfirmation && task.status === 'waiting_confirmation') {
        const card = task.appInstallConfirmation;
        assert.equal(card.packageName, info.packageName);
        assert.equal(card.sha256, info.sha256);
        assert.ok(card.signers.length);
        if (!row.approvals.some((entry) => entry.id === card.id)) {
          row.approvals.push({
            ...card,
            approvedBy: 'explicitly authorized QA actor for the exact owned APK',
          });
          await page.locator('[data-testid="confirmYes"]').first().click();
          await save();
        }
      } else if (task && ['waiting_input', 'waiting_human'].includes(task.status)) {
        throw Error('Unexpected user handoff: ' + task.question);
      }
      if (task && terminal.has(task.status)) break;
      await delay(500);
    }
    assert.ok(task && terminal.has(task.status), 'Actual model task must settle within its budget');
    row.task = task;
    await save();
    assert.equal(task.status, 'completed', task.error || task.result);
    assert.ok(task.performance.modelRequests > 0);
    assert.equal(row.approvals.length, 0, 'Installation must not require a second App approval');
    if (label === 'final-uninstall-restores-baseline')
      assert.equal(task.appSetup.uninstallation.status, 'uninstalled');
    else assert.equal(task.appSetup.installation.status, 'installed');
    if (label === 'uninstall-then-reinstall-in-one-task') {
      assert.equal(task.appSetup.uninstallation.status, 'uninstalled');
      assert.ok(
        task.steps.some((step) => step.name === 'mobile_uninstall_app' && step.status === 'completed'),
      );
    }
    const packages = await adb('shell', 'pm', 'list', 'packages', '--user', '0', info.packageName);
    assert.equal(
      packages.includes('package:' + info.packageName),
      label !== 'final-uninstall-restores-baseline',
    );
    row.nativeInstalled = packages.includes('package:' + info.packageName);
    row.passed = true;
    await save();
    console.log(JSON.stringify({ case: label, passed: true }));
  }
  receipt.audit = await app.evaluate(() => globalThis.__adversarialRpc('qa.audit'));
  assert.ok(receipt.audit.tools.filter((row) => row.args.device).every((row) => row.args.device === serial));
  assert.equal(receipt.rendererErrors.length, 0);
  assert.equal(sha(JSON.stringify(await sourceManifest())), manifest.sourceSnapshotId);
  receipt.passed = true;
} catch (error) {
  receipt.failure = error.stack;
  process.exitCode = 1;
} finally {
  if (app) {
    const state = await page.evaluate(() => window.kaka.invoke('state')).catch(() => null);
    for (const task of state?.tasks || [])
      if (!terminal.has(task.status))
        await page.evaluate((id) => window.kaka.invoke('task.stop', { id }), task.id).catch(() => {});
    await app.close();
  }
  const packages = await adb('shell', 'pm', 'list', 'packages', '--user', '0', info.packageName).catch(
    () => '',
  );
  if (packages.includes('package:' + info.packageName)) {
    receipt.cleanup = await adb('uninstall', info.packageName);
    receipt.cleanupWasNotModelEvidence = true;
  }
  receipt.endedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ out, passed: receipt.passed, failure: receipt.failure?.split('\n')[0] }));
}
