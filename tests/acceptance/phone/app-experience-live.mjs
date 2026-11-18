import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron } from 'playwright-core';
import { DeviceManager } from '../../../packages/host/src/device.mjs';
import { appExperienceDriver } from '../../support/app-experience-driver.mjs';

const serial = process.env.KAKA_TEST_SERIAL;
const adbPath = process.env.KAKA_TEST_ADB;
const scrcpyPath = process.env.KAKA_TEST_SCRCPY;
assert.ok(process.env.KAKA_APP_EXPERIENCE_LIVE === '1' && serial && adbPath && scrcpyPath);
const root = process.cwd();
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/app-experience-live');
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-app-experience-'));
await fs.mkdir(out, { recursive: true });
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const compareConfigured = process.env.KAKA_APP_EXPERIENCE_REAL_MODEL === '1';
const driver = await appExperienceDriver(serial);
const receipt = {
  device: 'Galaxy S25 USB',
  model:
    'Local deterministic DSH model fixture for the controlled comparison; live Android observations and actions',
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: sha(await fs.readFile(import.meta.filename)),
  cases: [],
  screens: [],
  passed: false,
};
const writeReceipt = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const device = new DeviceManager({
  root,
  dataDir,
  config: () => ({ adbPath, scrcpyPath }),
  log: () => {},
});
const adb = (...args) => device.adb(args, { serial, timeout: 12000 });
const screenOff = async (name) => {
  const displays = await adb('shell', 'dumpsys', 'SurfaceFlinger', '--displays');
  const mode = /\bpowerMode=(\w+)/.exec(displays)?.[1];
  receipt.screens.push({ name, physicalPowerMode: mode });
  assert.equal(mode, 'OFF', name);
};
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
const gestures = new Set([
  'mobile_launch_app',
  'mobile_press_button',
  'mobile_swipe_on_screen',
  'mobile_open_settings',
  'mobile_click_on_screen_at_coordinates',
]);
let app, page;
const state = () => page.evaluate(() => window.kaka.state());
const rpc = (method, args = {}) =>
  page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);

async function until(label, read, timeout = 150000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(250);
  }
  throw Error('Timed out: ' + label);
}

async function position(action, pkg) {
  const result = await adb(
    'shell',
    'am',
    'start',
    '-W',
    ...(!pkg ? ['-f', '0x10008000'] : []),
    '-a',
    action,
    ...(pkg ? ['-c', 'android.intent.category.LAUNCHER', '-p', pkg] : []),
  );
  assert.match(result, /Status: ok/);
  await screenOff(action);
}

async function run(name, prompt, { activity, landmark, packageName, beforeGuideStep } = {}) {
  driver?.start(
    name,
    receipt.cases.find((row) => row.name.startsWith(name.split('-')[0]) && row.experience?.id)?.experience.id,
    beforeGuideStep,
  );
  const existing = new Set((await state()).tasks.map((task) => task.id));
  const experienceTrace = [];
  const started = performance.now();
  await page.locator('#draft').fill(prompt);
  await page.locator('#send-task').click();
  const task = await until(name, async () => {
    const pending = (await state()).tasks.find((row) => !existing.has(row.id) && row.prompt === prompt);
    const experience = pending?.appExperience;
    if (experience && JSON.stringify(experience) !== JSON.stringify(experienceTrace.at(-1)))
      experienceTrace.push(experience);
    if (pending?.status === 'waiting_human' || pending?.status === 'waiting_confirmation')
      throw Error(`Unexpected input required in ${name}`);
    return pending && terminal.has(pending.status) ? pending : null;
  });
  const moves = task.steps.filter((step) => gestures.has(step.name));
  const lastRead = task.steps.findLast((step) => step.name === 'mobile_list_elements_on_screen');
  const navEvidence = task.steps
    .filter((step) => step.name === 'mobile_list_elements_on_screen')
    .slice(-8)
    .map((step) => ({
      fast: step.summary?.includes('UI snapshot @k'),
      controls: (step.summary || '')
        .split('\n')
        .filter((line) =>
          /timeout|font|display|theme|options|逾[時时]|超[時时]|字[型體体]|主[題题]|顯示|显示|關閉螢幕|關閉屏幕/.test(
            line,
          ),
        )
        .slice(0, 8)
        .map((line) =>
          line
            .match(/ (?:text|label)="[^"]{1,72}"/g)
            ?.join(' ')
            .trim(),
        )
        .filter(Boolean),
    }));
  const entry = {
    name,
    taskId: task.id,
    sessionId: task.sessionId,
    status: task.status,
    experience: task.appExperience,
    experienceTrace,
    gestures: moves.map(({ name, status }) => ({ name, status })),
    moves: moves.filter((step) => step.status === 'completed').length,
    taps: moves.filter(
      (step) => step.name === 'mobile_click_on_screen_at_coordinates' && step.status === 'completed',
    ).length,
    modelRequests: task.performance?.modelRequests,
    model: task.model?.model,
    suggestedExperienceId: task.coordination?.appExperienceId,
    navEvidence,
    ms: Math.round(performance.now() - started),
  };
  receipt.cases.push(entry);
  await writeReceipt();
  console.log(
    JSON.stringify({
      name,
      status: entry.status,
      steps: entry.moves,
      taps: entry.taps,
      experience: entry.experience?.status,
      experienceTrace: entry.experienceTrace.map(({ status, completed }) => ({ status, completed })),
      modelRequests: entry.modelRequests,
      ms: entry.ms,
    }),
  );
  assert.equal(task.status, 'completed', [name, driver?.errors.at(-1)].filter(Boolean).join(' '));
  assert.ok(entry.modelRequests > 0, 'The configured model must perform the task');
  if (landmark) {
    assert.ok(landmark.test(lastRead?.summary || ''), 'The live destination must be observed');
  }
  if (activity) {
    assert.equal(task.appExperience?.status, activity, name);
    assert.equal(task.appExperience?.packageName, packageName);
    await page.locator(`[data-task="${task.id}"] [data-testid="app-experience"]`).waitFor();
  }
  await screenOff(name);
  return entry;
}

try {
  const identity = await device.identity(serial);
  const profile = path.join(process.env.APPDATA, 'OPENBAKA');
  const saved = JSON.parse(await fs.readFile(path.join(profile, 'host/state.json'), 'utf8'));
  const unlock = saved.deviceUnlocks?.[identity];
  assert.ok(unlock?.encryptedPassword && !unlock.blocked, 'A usable native unlock entry is required');
  const native = JSON.parse(await fs.readFile(path.join(profile, 'Local State'), 'utf8'));
  assert.ok(native.os_crypt?.encrypted_key);
  const model = {
    id: 'experience-driver',
    model: 'experience-driver',
    api: 'openai-completions',
    baseUrl: driver.url,
    tools: true,
  };
  const configured = saved.models.find((row) => row.id === saved.selectedModel);
  if (compareConfigured)
    assert.ok(
      configured?.tools !== false && configured?.model,
      'A configured tool-capable model is required',
    );
  await fs.mkdir(path.join(dataDir, 'electron'), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'electron/Local State'),
    JSON.stringify({ os_crypt: native.os_crypt }),
  );
  await fs.writeFile(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      onboardingDone: true,
      selectedModel: model.id,
      models: compareConfigured ? [model, configured] : [model],
      serial,
      selectedDevices: [serial],
      deviceUnlocks: { [identity]: unlock },
      settings: {
        language: 'zh-CN',
        adbPath,
        scrcpyPath,
        autoStart: false,
        notifications: false,
        closeBehavior: 'quit',
        closeChosen: true,
        phoneObservationMode: 'accessibility',
      },
    }),
  );
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, ADB: adbPath, KAKA_DATA_DIR: dataDir },
    timeout: 45000,
  });
  page = await app.firstWindow();
  await page.locator('#draft').waitFor();
  await rpc('device.refresh');
  const phones = (await state()).devices;
  assert.ok(phones.some((phone) => phone.serial === serial && phone.state === 'device'));
  await rpc('settings.save', {
    excludedDevices: phones.filter((phone) => phone.serial !== serial).map((phone) => phone.serial),
  });
  await rpc('device.control');
  await screenOff('control started');

  const settings = 'com.android.settings';
  const display = 'android.settings.DISPLAY_SETTINGS';
  const font = /(?:Font style|字体风格|字型風格|字型樣式|字體樣式)/i;
  await position(display);
  const settingsFirst = await run(
    'settings-first',
    '手机在系统设置（com.android.settings）的「显示」页。先进入「字体大小和样式」，看见标题后返回「显示」，再打开原来的「字体大小和样式」页面并保留该页面，只查看「字体风格」这一栏。全程只导航和读取，不改变设置。',
    { activity: 'learned', landmark: font, packageName: settings },
  );
  await position(display);
  const settingsRepeat = await run(
    'settings-repeat',
    '请在手机的系统设置（com.android.settings）打开能查看手机字形和文字大小的界面，确认能看到字体风格。保留当前设置。',
    { activity: 'reused', landmark: font, packageName: settings },
  );
  assert.ok(settingsRepeat.moves < settingsFirst.moves, 'The verified route must skip the initial detour');
  await position('android.settings.SOUND_SETTINGS');
  const settingsChanged = await run(
    'settings-different-start',
    '从系统设置（com.android.settings）当前页面打开「字体大小和样式」，看看是否显示字体风格。保持当前设置。',
    {
      landmark: font,
      packageName: settings,
    },
  );
  assert.ok(
    ['fallback', 'learned'].includes(settingsChanged.experience?.status),
    'Continue from the different Settings page',
  );
  await position(display);
  const interrupted = await run(
    'settings-page-changed-before-step',
    '在系统设置（com.android.settings）去看字体大小和样式，确认字体风格，别改设置。这次别记。',
    {
      activity: 'fallback',
      landmark: font,
      packageName: settings,
      beforeGuideStep: () => position('android.settings.SOUND_SETTINGS'),
    },
  );
  assert.equal(interrupted.experience.completed, 0);

  const calculator = 'com.google.android.calculator';
  const calculatorMain = 'android.intent.action.MAIN';
  const theme = /(?:Choose theme|選擇主題|选择主题|選取主題)/i;
  await position(calculatorMain, calculator);
  const calcFirst = await run(
    'calculator-first',
    '在 Google 计算器（com.google.android.calculator）只进入主题选择界面。先展开右上角更多选项，按返回收起，再打开菜单进入「选择主题」。停在选择界面，只回复界面标题，不选择主题。',
    {
      activity: 'learned',
      landmark: theme,
      packageName: calculator,
    },
  );
  assert.match(await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'), /^\s*$/);
  await screenOff('calculator dialog dismissed');
  const calcRepeat = await run(
    'calculator-repeat',
    '打开 Google 计算器（com.google.android.calculator）切换外观的选项页，告诉我页名。保持当前外观。',
    {
      activity: 'reused',
      landmark: theme,
      packageName: calculator,
    },
  );
  assert.ok(calcRepeat.moves < calcFirst.moves, 'The verified route must skip reopening the menu');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await run(
    'calculator-position-menu',
    '在 Google 计算器（com.google.android.calculator）展开右上角菜单，停在展开的状态。这次别记。',
  );
  const calcMiddle = await run(
    'calculator-start-from-menu',
    '在 Google 计算器（com.google.android.calculator）打开主题选择，告诉我界面标题，保持当前主题。',
    {
      activity: 'reused',
      landmark: theme,
      packageName: calculator,
    },
  );
  assert.ok(calcMiddle.moves < calcRepeat.moves, 'Resume from the open menu');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');

  const card = page.locator(`[data-task="${calcMiddle.taskId}"] [data-testid="app-experience"]`);
  await card.locator('summary').click();
  await card.getByRole('button', { name: '停用', exact: true }).click();
  const experienceRecord = async () =>
    (await state()).tasks.find(({ id }) => id === calcMiddle.taskId)?.appExperienceRecord;
  await until('disable the learned route', async () => (await experienceRecord())?.enabled === false, 8000);
  await card.getByRole('button', { name: '启用', exact: true }).click();
  await until('enable the learned route', async () => (await experienceRecord())?.enabled === true, 8000);
  receipt.management = { taskDetails: 'Disabled and re-enabled a route' };

  if (compareConfigured) {
    const checkReuse = (actual, learned) => {
      assert.equal(actual.model, configured.model);
      assert.notEqual(actual.sessionId, learned.sessionId);
      assert.ok(
        actual.experienceTrace.some(
          ({ id, status }) => id === learned.experience.id && ['reused', 'fallback'].includes(status),
        ),
        'The configured model must try the matched experience in a new conversation',
      );
    };
    await rpc('model.select', { id: configured.id });
    await page.getByTestId('new').click();
    await position(display);
    const settingsReal = await run(
      'settings-configured-model',
      '在系统设置（com.android.settings）里带我去查看字体风格和字号的页面。只查看，保留当前设置。',
      { landmark: font },
    );
    checkReuse(settingsReal, settingsFirst);
    await page.getByTestId('new').click();
    await position(calculatorMain, calculator);
    const calcReal = await run(
      'calculator-configured-model',
      '到 Google 计算器（com.google.android.calculator）选择界面配色的地方看看，只停在选主题的页面，保留当前主题。',
      { landmark: theme },
    );
    checkReuse(calcReal, calcFirst);
    await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  }

  await rpc('task.archive', { id: calcFirst.taskId });
  await rpc('data.cleanArchived');
  assert.ok(!(await state()).tasks.some((task) => task.id === calcFirst.taskId));
  await page.getByTestId('nav:settings').click();
  await page.getByTestId('settings:data').click();
  await page.locator('section[aria-labelledby="settings-records"]').getByTestId('openAppExperiences').click();
  const library = page.getByTestId('app-experience-library');
  const calcRoute = library.locator(`[data-app-experience="${calcFirst.experience.id}"]`);
  const settingsRoute = library.locator(`[data-app-experience="${settingsFirst.experience.id}"]`);
  await calcRoute.waitFor();
  await settingsRoute.waitFor();
  assert.equal(await calcRoute.getByRole('button', { name: '查看来源任务', exact: true }).count(), 0);
  await library.getByRole('searchbox').fill(calculator);
  await settingsRoute.waitFor({ state: 'hidden' });
  await calcRoute.getByRole('button', { name: '停用', exact: true }).click();
  await calcRoute.getByRole('button', { name: '启用', exact: true }).click();
  await calcRoute.getByRole('button', { name: '停用', exact: true }).waitFor();
  await calcRoute.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByTestId('modalYes').click();
  await calcRoute.waitFor({ state: 'hidden' });
  await library.getByRole('searchbox').fill('');
  await settingsRoute.waitFor();
  assert.ok(!(await rpc('appExperience.list')).some((row) => row.id === calcFirst.experience.id));
  receipt.management.settings =
    'Searched, disabled, enabled, and deleted a route after cleaning its source task';
  await screenOff('managed routes');

  const savedRoutes = JSON.parse(await fs.readFile(path.join(dataDir, 'app-experience.json'), 'utf8'));
  assert.equal(savedRoutes.version, 1);
  assert.ok(typeof savedRoutes.sealed === 'string' && savedRoutes.sealed.length > 0);
  for (const entry of [...manifest.sources, ...manifest.files])
    assert.equal(
      sha(await fs.readFile(entry.file)),
      entry.sha256,
      `Frozen source or build changed: ${entry.file}`,
    );
  receipt.passed = true;
} catch (error) {
  receipt.error = error.message;
  if (driver?.errors.length) receipt.driverErrors = driver.errors;
  throw error;
} finally {
  if (page && !page.isClosed()) {
    const pending = (await state().catch(() => ({ tasks: [] }))).tasks.filter(
      (task) => !terminal.has(task.status),
    );
    for (const task of pending) await rpc('task.stop', { id: task.id }).catch(() => {});
  }
  await app?.close().catch(() => {});
  await driver?.close();
  await screenOff('after exit').catch((error) => {
    receipt.passed = false;
    receipt.error ||= error.message;
  });
  await writeReceipt();
  // The test profile held a copy of the native vault configuration and the
  // encrypted unlock entry. Keep the redacted receipt outside that profile.
  assert.equal(path.dirname(path.resolve(dataDir)), path.resolve(os.tmpdir()));
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(async () => {
    // A Windows daemon can hold its log open briefly after Electron exits.
    await Promise.all([
      fs.rm(path.join(dataDir, 'state.json'), { force: true }),
      fs.rm(path.join(dataDir, 'electron/Local State'), { force: true }),
    ]);
  });
  console.log(`App experience receipt: ${path.join(out, 'receipt.json')}`);
}
assert.ok(receipt.passed, receipt.error);
