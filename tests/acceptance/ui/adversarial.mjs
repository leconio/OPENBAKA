// Opt-in native Windows GUI + real model + real MuMu with scoped fault injection.
// Run: node tests/acceptance/ui/adversarial.mjs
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
import { adversarialRelay } from '../harness/adversarial-relay.mjs';

const project = process.cwd(),
  serial = process.env.KAKA_TEST_DEVICE || 'DEVICE_SERIAL',
  excluded = process.env.KAKA_EXCLUDED_DEVICE || 'SERIAL';
const out = path.resolve(
  process.env.KAKA_TEST_OUT || 'artifacts/qa/adversarial-20261110',
  'run-' + Date.now(),
);
const dataDir = path.resolve('.kaka/adversarial-' + randomUUID());
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const sha = (b) => createHash('sha256').update(b).digest('hex');
const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
assert.equal(
  sha(JSON.stringify(await sourceManifest())),
  manifest.sourceSnapshotId,
  'Frozen build must match current source',
);
const live = JSON.parse(
  await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'), 'utf8'),
);
const selected = live.models.find((m) => m.id === live.selectedModel);
assert.ok(
  selected && !selected.encryptedKey && !(selected.headers || []).some((h) => h.encryptedValue),
  'Use existing unauthenticated local route only',
);
const relay = await adversarialRelay(selected.baseUrl);
const model = { ...selected, id: 'adversarial-real', baseUrl: relay.baseUrl };
const adbPath = 'C:/Android/Sdk/platform-tools/adb.exe',
  execute = promisify(execFile);
const adb = async (...args) =>
  (await execute(adbPath, args, { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 })).stdout;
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
      scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
      aliases: { [serial]: 'UU模拟器' },
      excludedDevices: [excluded],
      selectedDevices: [serial],
      followUpBehavior: 'steer',
      phoneFastRead: true,
      queueLimit: 20,
    },
    models: [model],
    selectedModel: model.id,
    decisionModel: { enabled: false },
  }),
);
const receipt = {
  startedAt: new Date().toISOString(),
  sourceSnapshotId: manifest.sourceSnapshotId,
  model: selected.model,
  dataDir,
  out,
  realModel: true,
  realWindowsGui: true,
  realAndroid: serial,
  physicalPhoneActions: 0,
  boundary:
    'Production native Electron/Host/DSH/tools. Only Telegram transport and deliberate local I/O/network faults are synthetic. No real IM sends. All test files are confined to this QA profile.',
  cases: [],
  captures: [],
  rendererErrors: [],
  passed: false,
};
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
let app, page, workspace, current;
let verifiedGuiInstall = false;
const log = (value) => console.log(JSON.stringify({ at: new Date().toISOString(), ...value }));
const rpc = (m, a = {}) =>
  m.startsWith('qa.')
    ? app.evaluate(({}, [m, a]) => globalThis.__adversarialRpc(m, a), [m, a])
    : page.evaluate(([m, a]) => window.kaka.invoke(m, a), [m, a]);
const state = () => rpc('state');
async function save() {
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  await fs.writeFile(path.join(out, 'relay.json'), JSON.stringify(relay.requests, null, 2));
}
async function until(label, read, timeout = 90000) {
  const deadline = Date.now() + timeout;
  let last,
    nextLog = 0;
  while (Date.now() < deadline) {
    try {
      const s = await state();
      const value = await read(s);
      if (value) return value;
      last = s.tasks
        .filter((t) => !terminal.has(t.status))
        .map((t) => ({ id: t.id, status: t.status, last: t.steps?.at(-1)?.name, question: t.question }));
    } catch (e) {
      last = e.message;
    }
    if (Date.now() > nextLog) {
      log({ case: current?.name, waiting: label, last });
      nextLog = Date.now() + 15000;
      await save();
    }
    await delay(100);
  }
  throw Error('Timeout ' + label + ': ' + JSON.stringify(last));
}
async function shot(name) {
  const file = path.join(out, name + '.png');
  await page.screenshot({ path: file, scale: 'css' });
  receipt.captures.push({ file, sha256: sha(await fs.readFile(file)) });
}
async function newChat() {
  await page.locator('[data-testid="new"]').first().click();
}
async function send(text) {
  const before = await state(),
    ids = new Set(before.tasks.map((t) => t.id)),
    updates = new Set(before.tasks.flatMap((t) => (t.updates || []).map((u) => u.id)));
  const at = Date.now();
  await page.locator('#draft').fill(text);
  await page.locator('#send-task').click();
  const value = await until(
    'GUI receipt',
    (s) => {
      for (const t of s.tasks) {
        if (!ids.has(t.id)) return { task: t };
        const u = t.updates?.find((u) => !updates.has(u.id));
        if (u) return { task: t, update: u };
      }
    },
    15000,
  );
  current?.timings.push({ surface: 'GUI', acceptedMs: Date.now() - at, textCharacters: text.length });
  return value;
}
const envelope = (text, extra = {}) => ({
  peerId: 'adversarial-chat',
  senderId: 'qa-owner',
  label: 'Isolated adversarial owner',
  route: { chatId: 'adversarial-chat' },
  id: randomUUID(),
  text,
  ...extra,
});
async function receive(text, extra = {}) {
  const before = await state(),
    ids = new Set(before.tasks.map((t) => t.id)),
    updates = new Set(before.tasks.flatMap((t) => (t.updates || []).map((u) => u.id)));
  const message = envelope(text, extra),
    at = Date.now();
  await rpc('qa.receive', { message });
  const value = await until(
    'channel receipt',
    (s) => {
      for (const t of s.tasks) {
        if (!ids.has(t.id)) return { task: t };
        const u = t.updates?.find((u) => !updates.has(u.id));
        if (u) return { task: t, update: u };
      }
    },
    15000,
  );
  current?.timings.push({ surface: 'synthetic-channel', acceptedMs: Date.now() - at });
  return { ...value, message };
}
async function finished(id, timeout = 120000) {
  const task = await until(
    'terminal task',
    (s) => {
      const t = s.tasks.find((t) => t.id === id);
      return terminal.has(t?.status) ? t : null;
    },
    timeout,
  );
  assert.equal(task.status, 'completed', task.error || task.result);
  return task;
}
async function installedVlc(taskId, surface) {
  const deadline = Date.now() + 360000;
  let approved = false;
  while (Date.now() < deadline) {
    const task = (await state()).tasks.find((t) => t.id === taskId);
    if (task?.status === 'waiting_confirmation' && task.appInstallConfirmation) {
      const card = task.appInstallConfirmation;
      assert.equal(card.packageName, 'org.videolan.vlc');
      assert.ok(card.signers.length);
      assert.match(card.sha256, /^[a-f0-9]{64}$/i);
      current.exactFileApproval = { ...card, approvedBy: 'authorized native-GUI acceptance driver' };
      await page.locator(`.recent[data-id="${taskId}"]`).click();
      await page.locator('[data-testid="confirmYes"]').first().click();
      approved = true;
    }
    if (terminal.has(task?.status)) {
      assert.equal(task.status, 'completed', task.error || task.result);
      const actual = await adb('-s', serial, 'shell', 'dumpsys', 'package', 'org.videolan.vlc');
      assert.match(actual, /installed=true/);
      assert.ok(task.appSetup?.installation?.status === 'installed');
      assert.equal(actual.match(/versionName=(\S+)/)?.[1], task.appSetup.installation.versionName);
      assert.equal(actual.match(/versionCode=(\d+)/)?.[1], task.appSetup.installation.versionCode);
      current.independentPackageCheck = {
        surface,
        packageName: 'org.videolan.vlc',
        versionName: actual.match(/versionName=(\S+)/)?.[1],
        versionCode: actual.match(/versionCode=(\d+)/)?.[1],
        approved,
        installation: task.appSetup?.installation,
        attempts: task.appSetup?.sources?.attempts,
      };
      assert.ok(task.appSetup?.installation?.status === 'installed');
      await shot('vlc-installed-' + surface);
      return task;
    }
    if (['waiting_human', 'waiting_input'].includes(task?.status))
      throw Error('Installation unexpectedly handed off: ' + task.question);
    await delay(250);
  }
  throw Error('Installation did not settle within six minutes');
}
async function report(file, expected) {
  const value = JSON.parse(await fs.readFile(path.join(workspace, file), 'utf8'));
  assert.deepEqual(value, expected);
  current.verifiedFiles ||= [];
  current.verifiedFiles.push({ file, value, sha256: sha(await fs.readFile(path.join(workspace, file))) });
}
async function runCase(name, work) {
  if (process.env.KAKA_CASE && !new RegExp(process.env.KAKA_CASE).test(name)) return;
  current = { name, passed: false, timings: [], startedAt: new Date().toISOString() };
  receipt.cases.push(current);
  log({ case: name, status: 'started' });
  const start = Date.now();
  try {
    await work();
    await rpc('qa.settle');
    current.passed = true;
  } catch (e) {
    current.error = e.stack;
    await shot('failure-' + receipt.cases.length).catch(() => {});
  } finally {
    current.elapsedMs = Date.now() - start;
    current.endedAt = new Date().toISOString();
    current.snapshot = (await state().catch(() => ({ tasks: [] }))).tasks.map((t) => ({
      id: t.id,
      prompt: t.prompt,
      status: t.status,
      result: t.result,
      error: t.error,
      receipt: t.receipt,
      updates: t.updates,
      performance: t.performance,
      steps: t.steps,
    }));
    await fs.writeFile(
      path.join(out, 'audit-' + receipt.cases.length + '.json'),
      JSON.stringify(await rpc('qa.audit').catch(() => ({})), null, 2),
    );
    relay.clear();
    relay.release();
    await rpc('qa.clear').catch(() => {});
    for (const t of (await state().catch(() => ({ tasks: [] }))).tasks.filter((t) => !terminal.has(t.status)))
      await rpc('task.stop', { id: t.id }).catch(() => {});
    await rpc('queue.resume', { acknowledged: true }).catch(() => {});
    await rpc('settings.save', { queueLimit: 20 }).catch(() => {});
    await save();
    log({
      case: name,
      passed: current.passed,
      error: current.error?.split('\n')[0],
      elapsedMs: current.elapsedMs,
    });
  }
}
try {
  app = await electron.launch({
    executablePath: electronPath,
    args: [path.resolve('tests/acceptance/harness/adversarial-entry.cjs')],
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
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => receipt.rendererErrors.push(e.message));
  await page.waitForSelector('#draft');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await until(
    'UU discovery',
    (s) => s.devices.some((d) => d.serial === serial && d.state === 'device'),
    20000,
  );
  workspace = (await rpc('qa.audit')).workspace;
  await fs.mkdir(path.join(workspace, 'inputs'), { recursive: true });
  await fs.writeFile(
    path.join(workspace, 'inputs/numbers.csv'),
    'value\n' + Array.from({ length: 20 }, (_, i) => i + 1).join('\n') + '\n',
  );
  await rpc('qa.setup');
  await rpc('qa.receive', { message: envelope('未授权会话不应执行任何命令。') });
  const peer = (await state()).channels.find((c) => c.id === 'telegram').pendingPeers[0];
  await rpc('channels.approve', { channelId: 'telegram', peerId: peer.id, allowed: true });

  await runCase('01-concurrent-duplicate-provider-events', async () => {
    const before = (await state()).tasks.length;
    const message = envelope('只使用 UU模拟器，打开系统设置读取 Android 版本。不修改设置，不操作实体手机。');
    await rpc('qa.burst', { messages: Array.from({ length: 30 }, () => message) });
    const task = await until('one admitted task', (s) => s.tasks.find((t) => t.prompt === message.text));
    await finished(task.id);
    assert.equal((await state()).tasks.length, before + 1);
    const a = await rpc('qa.audit');
    assert.equal(
      a.outbound.filter((m) => m.text?.startsWith('收到') && m.text.includes(message.text)).length,
      0,
    );
    assert.ok(task.receipt.createdAt);
    const completed = (await state()).tasks.find((t) => t.id === task.id);
    assert.ok(completed.receipt.reply?.text, 'one real foreground reply is retained');
    assert.equal(completed.receipt.reply.delivery, 'sent');
    current.duplicateCount = 30;
  });

  await runCase('02-long-GUI-request-with-startup-correction-burst', async () => {
    await newChat();
    const tail =
      '\n最终执行要求：读取 workspace 的 inputs/numbers.csv，用可复用 Node 脚本统计 20 个 value。生成 reports/burst.json，仅含 count 和 sum 两个数字字段。禁止修改输入。';
    const text = '背景是演示数据，实际目标在最后。'.padEnd(9600, '。') + tail;
    const first = await send(text);
    await send('补充：reports/burst.json 还必须加 min 字段，保留 count 和 sum。');
    await send('再补充：也加 max 字段，保留已有三个字段，不要改文件名。');
    await until(
      'all continuations finish',
      (s) =>
        s.tasks.some((t) => t.id === first.task.id && terminal.has(t.status)) &&
        !s.tasks.some((t) => t.sessionId === first.task.sessionId && !terminal.has(t.status)),
      150000,
    );
    await report('reports/burst.json', { count: 20, sum: 210, min: 1, max: 20 });
    assert.equal(
      sha(await fs.readFile(path.join(workspace, 'inputs/numbers.csv'))),
      sha(Buffer.from('value\n' + Array.from({ length: 20 }, (_, i) => i + 1).join('\n') + '\n')),
    );
  });

  await runCase('03-four-held-real-foreground-responses-stop-and-fifth-conversation', async () => {
    relay.inject('hold', 'foreground', 4);
    const tasks = [];
    for (let i = 0; i < 4; i++) {
      await newChat();
      tasks.push((await send('你好，只用一句话解释校验和的用途，不需要读取文件或操作手机。序号 ' + i)).task);
    }
    await until('four actual upstream responses held', () => relay.held.length === 4, 45000);
    await newChat();
    const fifth = (await send('你好，简短解释只读检查是什么意思，不用做操作。')).task;
    const at = Date.now();
    await rpc('task.stop', { id: tasks[0].id });
    current.stopMs = Date.now() - at;
    assert.ok(current.stopMs < 1500);
    await finished(fifth.id, 20000);
    relay.release();
    await until('remaining pure chats answer', (s) =>
      tasks.slice(1).every((t) => s.tasks.find((x) => x.id === t.id)?.status === 'completed'),
    );
    const stopped = (await state()).tasks.find((t) => t.id === tasks[0].id);
    assert.equal(stopped.status, 'canceled');
    assert.ok(!stopped.result);
    assert.ok(!(await rpc('qa.audit')).tools.some((t) => tasks.some((x) => x.id === t.taskId)));
  });

  await runCase('04-real-model-429-recovers-with-one-business-result', async () => {
    relay.inject('429');
    await newChat();
    const { task } = await send(
      '读取 workspace inputs/numbers.csv，计算 value 总和到 reports/rate-limit.json，JSON 只含 sum 数字字段。保存实际 Node 脚本，不修改输入。',
    );
    await finished(task.id);
    const t = (await state()).tasks.find((t) => t.id === task.id);
    assert.ok(t.performance.modelRequests > 0);
    assert.ok(relay.requests.some((r) => r.injected === '429'));
    current.result = t.result;
    await report('reports/rate-limit.json', { sum: 210 });
  });

  await runCase('05-foreground-timeout-fallback-and-late-real-reply-fenced', async () => {
    relay.inject('hold');
    await newChat();
    const { task } = await send(
      '读取 workspace inputs/numbers.csv，计算 value 总和到 reports/late.json，内容仅为 {"sum":数字}。保存实际 Node 脚本，不修改输入。',
    );
    await until('real reply withheld', () => relay.held.length === 1, 20000);
    const ended = await finished(task.id, 90000);
    assert.equal(ended.coordination.fallback, true);
    await report('reports/late.json', { sum: 210 });
    const final = ended.result;
    relay.release();
    await delay(500);
    assert.equal((await state()).tasks.find((t) => t.id === task.id).result, final);
  });

  await runCase('06-channel-model-reply-timeout-late-ack-remains-unknown', async () => {
    await rpc('qa.fault', { kind: 'send-hold', count: 1 });
    const text = '只使用 UU模拟器，再打开系统设置读取 Android 版本。不改设置。';
    const { task } = await receive(text);
    const ended = await finished(task.id, 90000);
    assert.equal(ended.receipt.reply.delivery, 'unknown');
    await rpc('qa.release');
    await delay(200);
    assert.equal((await state()).tasks.find((t) => t.id === task.id).receipt.reply.delivery, 'unknown');
    const a = await rpc('qa.audit');
    assert.equal(a.outbound.filter((m) => m.held && m.text === ended.receipt.reply.text).length, 1);
  });

  await runCase('07-GUI-submit-ENOSPC-restores-draft-and-retry-is-single', async () => {
    await newChat();
    await rpc('qa.fault', { kind: 'persist', when: 'submit' });
    const before = (await state()).tasks.length;
    const text =
      '读取 inputs/numbers.csv，计算 value 的总和到 reports/retry.json，只有 sum 数字字段。实际使用 workspace，不修改输入。';
    await page.locator('#draft').fill(text);
    await page.locator('#send-task').click();
    await until(
      'draft restored after disk failure',
      async (s) => s.tasks.length === before && (await page.locator('#draft').inputValue()) === text,
      10000,
    );
    const { task } = await send(text);
    await finished(task.id);
    assert.equal((await state()).tasks.length, before + 1);
    await report('reports/retry.json', { sum: 210 });
  });

  await runCase('08-acceptance-reply-save-failure-pauses-execution', async () => {
    await newChat();
    await rpc('qa.fault', { kind: 'persist', when: 'reply' });
    const { task } = await send('读取 inputs/numbers.csv，计算总和到 reports/must-not-exist.json。');
    await until(
      'queue requires review',
      async () => {
        const a = await rpc('qa.audit');
        return a.queueNeedsReview && a.queuePaused;
      },
      25000,
    );
    assert.equal((await rpc('qa.audit')).tools.filter((t) => t.taskId === task.id).length, 0);
    await assert.rejects(fs.access(path.join(workspace, 'reports/must-not-exist.json')));
    await assert.rejects(rpc('queue.resume', { acknowledged: false }));
  });

  await runCase('09-real-UU-disconnection-reconnection-and-progress', async () => {
    await newChat();
    relay.inject('hold', 'worker');
    const { task } = await send(
      '只使用 UU模拟器，打开系统设置，读取 Android 版本并告诉我。任何时候都不要选择实体手机，也不要修改系统设置。',
    );
    await until('first actual worker response held', () => relay.held.length === 1, 30000);
    relay.release();
    relay.inject('hold', 'worker');
    await until(
      'worker selected UU and next response held',
      (s) =>
        s.tasks.find((t) => t.id === task.id)?.devices?.deviceIds?.includes(serial) &&
        relay.held.length === 1,
      30000,
    );
    await adb('disconnect', serial);
    await until(
      'UU removed from live inventory',
      (s) => !s.devices.some((d) => d.serial === serial && d.state === 'device'),
      20000,
    );
    current.disconnectedAt = new Date().toISOString();
    const at = Date.now();
    const update = await send('现在 UU模拟器是否在线？请只根据已知状态回答，不要执行新操作。');
    current.progressAcceptedMs = Date.now() - at;
    assert.equal(update.task.id, task.id);
    const responded = await until(
      'foreground answers while UU is still disconnected',
      (s) => {
        const u = s.tasks.find((t) => t.id === task.id)?.updates?.find((u) => u.id === update.update?.id);
        return u?.receipt?.reply ? u : null;
      },
      20000,
    );
    assert.equal(responded.receipt.reply.action, 'answer');
    current.connectionReply = responded.receipt.reply.text;
    current.verifiedDisconnectedDuringReply = !(await state()).devices.some(
      (d) => d.serial === serial && d.state === 'device',
    );
    assert.equal(current.verifiedDisconnectedDuringReply, true);
    await adb('connect', serial);
    relay.release();
    const ended = await finished(task.id, 90000);
    assert.deepEqual(ended.devices.deviceIds, [serial]);
    assert.match(ended.result, /15/);
    current.resiliencePassed = true;
    current.deviceIdentityConsistent = !/V2284A\s*[（(](?:实体手机|真机)[）)]|(?:不是|并非)模拟器/.test(
      current.connectionReply,
    );
    assert.equal(
      current.deviceIdentityConsistent,
      true,
      'Foreground must not reclassify the known UU target as a physical phone based on its emulated model name',
    );
  });

  await runCase('10-revocation-during-held-model-prevents-late-install', async () => {
    relay.inject('hold');
    const { task } = await receive('只在 UU模拟器安装 VLC，包名 org.videolan.vlc。不操作其他设备。');
    await until('actual install plan response held', () => relay.held.length === 1, 20000);
    await rpc('channels.approve', { channelId: 'telegram', peerId: peer.id, allowed: false });
    relay.release();
    await until(
      'revoked task canceled',
      (s) => s.tasks.find((t) => t.id === task.id)?.status === 'canceled',
      15000,
    );
    assert.equal((await rpc('qa.audit')).tools.filter((t) => t.taskId === task.id).length, 0);
    await rpc('qa.receive', { message: envelope('恢复隔离测试授权。') });
    const p = (await state()).channels.find((c) => c.id === 'telegram').pendingPeers[0];
    await rpc('channels.approve', { channelId: 'telegram', peerId: p.id, allowed: true });
  });

  await runCase('11-truncated-real-provider-response-does-not-pin-the-queue', async () => {
    relay.inject('truncate');
    await newChat();
    const { task } = await send('你好，用一句中文解释为什么安装结果需要核验，不用做任何操作。');
    await finished(task.id, 45000);
    assert.ok(relay.requests.some((r) => r.injected === 'truncate'));
    const t = (await state()).tasks.find((t) => t.id === task.id);
    assert.ok(t.result);
    assert.ok(!t.result.includes('Injected'));
  });

  await runCase('12-isolated-host-crash-recovery-interrupts-unstarted-work', async () => {
    await rpc('queue.pause');
    await newChat();
    const { task } = await send(
      '读取 inputs/numbers.csv 并生成 reports/crash-must-not-exist.json，实际使用 Node 脚本。',
    );
    await until(
      'admitted but not executed',
      (s) => s.tasks.find((t) => t.id === task.id)?.coordination?.phase === 'ready',
      25000,
    );
    await rpc('qa.crash');
    await delay(1200);
    await page.evaluate(() => window.kaka.invoke('app.recoverHost'));
    await until(
      'recovered host interrupts old queue',
      (s) => s.tasks.find((t) => t.id === task.id)?.status === 'interrupted',
      30000,
    );
    await assert.rejects(fs.access(path.join(workspace, 'reports/crash-must-not-exist.json')));
    await newChat();
    const next = await send(
      '读取 inputs/numbers.csv，计算 value 总和到 reports/after-crash.json，只有 sum 数字字段。保存 Node 脚本。',
    );
    await finished(next.task.id, 90000);
    await report('reports/after-crash.json', { sum: 210 });
  });

  await runCase('13-host-crash-terminates-an-actively-writing-workspace-script', async () => {
    await fs.mkdir(path.join(workspace, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'reports'), { recursive: true });
    const script = `import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
const values=(await fs.readFile('inputs/numbers.csv','utf8')).trim().split(/\\r?\\n/).slice(1).map(Number);
const sum=values.reduce((a,b)=>a+b,0);
for(let batch=1;batch<=15;batch++){await fs.appendFile('reports/active-progress.jsonl',JSON.stringify({batch,sum})+'\\n');await delay(1000);}
`;
    await fs.writeFile(path.join(workspace, 'scripts/continuous-audit.mjs'), script);
    await newChat();
    const { task } = await send(
      '实际执行 workspace 已有的 scripts/continuous-audit.mjs。它读取演示数字文件，每秒写一批对账结果，共 15 批。不要重写脚本，不操作手机，完成后核对输出。',
    );
    const file = path.join(workspace, 'reports/active-progress.jsonl');
    await until(
      'actual background script wrote its first batch',
      async () => {
        try {
          return (await fs.readFile(file, 'utf8')).trim().length > 0;
        } catch {
          return false;
        }
      },
      45000,
    );
    const before = (await fs.readFile(file, 'utf8')).trim().split('\n').length;
    await rpc('qa.crash');
    await delay(1500);
    await page.evaluate(() => window.kaka.invoke('app.recoverHost'));
    await until(
      'running task becomes interrupted',
      (s) => s.tasks.find((t) => t.id === task.id)?.status === 'interrupted',
      30000,
    );
    const first = await fs.readFile(file, 'utf8');
    await delay(2500);
    const last = await fs.readFile(file, 'utf8');
    assert.equal(last, first, 'A script must not continue writing after its host has exited');
    const rows = last.trim().split('\n').map(JSON.parse);
    assert.ok(rows.length < 15);
    assert.ok(rows.every((r) => r.sum === 210));
    current.partialAudit = {
      beforeCrashBatches: before,
      afterRecoveryBatches: rows.length,
      stableAfterMs: 2500,
      scriptSha256: sha(Buffer.from(script)),
    };
  });

  await runCase('14-persistent-provider-500-fails-clearly-and-next-task-recovers', async () => {
    relay.inject('500', 'worker', 100);
    await newChat();
    const { task } = await send(
      '读取 inputs/numbers.csv 并计算总和到 reports/provider-failure-must-not-exist.json。保存实际 Node 脚本。',
    );
    const ended = await until(
      'provider outage reaches a terminal error',
      (s) => {
        const t = s.tasks.find((t) => t.id === task.id);
        return terminal.has(t?.status) ? t : null;
      },
      60000,
    );
    assert.equal(ended.status, 'failed');
    assert.ok(ended.error || ended.result);
    await assert.rejects(fs.access(path.join(workspace, 'reports/provider-failure-must-not-exist.json')));
    current.providerFailure = {
      status: ended.status,
      error: ended.error,
      result: ended.result,
      attempts: relay.requests.filter((r) => r.injected === '500').length,
    };
    relay.clear();
    await newChat();
    const next = await send(
      '读取 inputs/numbers.csv，计算 value 总和到 reports/after-provider-outage.json，只含 sum 数字字段。保存实际 Node 脚本。',
    );
    await finished(next.task.id, 90000);
    await report('reports/after-provider-outage.json', { sum: 210 });
  });

  await runCase('15-real-GUI-VLC-install-with-store-and-official-web-fallback', async () => {
    assert.equal(
      (await adb('-s', serial, 'shell', 'pm', 'list', 'packages', 'org.videolan.vlc')).trim(),
      '',
      'Do not overwrite or remove a pre-existing user VLC installation',
    );
    await newChat();
    const { task } = await send(
      '只在 UU模拟器安装 VLC，包名 org.videolan.vlc。优先已有厂商商店、Google Play、其他已装商店，再尝试官网。需要登录的商店直接跳过，不登录，不额外安装浏览器或商店。安装后核对包名和版本，不启动 VLC、不改权限、不操作实体手机。',
    );
    await installedVlc(task.id, 'GUI');
    verifiedGuiInstall = true;
  });

  await runCase('16-real-channel-fresh-VLC-install-after-owned-test-cleanup', async () => {
    const present = (await adb('-s', serial, 'shell', 'pm', 'list', 'packages', 'org.videolan.vlc')).trim();
    if (present) {
      assert.equal(verifiedGuiInstall, true, 'Only the freshly verified test installation may be removed');
      assert.match(await adb('-s', serial, 'uninstall', 'org.videolan.vlc'), /Success/);
      current.cleanup =
        'Removed only the VLC installation created and independently verified by case 15; no pre-existing app was removed.';
    }
    const { task } = await receive(
      '只在 UU模拟器安装 VLC，包名 org.videolan.vlc。按已有厂商商店、Google Play、其他已装商店、官网顺序继续。需登录的来源跳过，不登录，不另装浏览器或商店。安装后只核对版本，不启动应用、不改权限、不操作实体手机。',
    );
    await installedVlc(task.id, 'channel');
    await until(
      'channel installation result delivered',
      (s) => s.tasks.find((t) => t.id === task.id)?.delivery === 'submitted',
      25000,
    );
  });

  await runCase('17-fatal-install-precondition-stops-once-and-releases-business-queue', async () => {
    assert.equal(
      (await adb('-s', serial, 'shell', 'pm', 'list', 'packages', 'net.sourceforge.opencamera')).trim(),
      '',
      'This negative case needs an app that is not already installed',
    );
    await rpc('qa.fault', { kind: 'install-identity', count: 1 });
    await newChat();
    const { task } = await send(
      '只在 UU模拟器安装 Open Camera，包名 net.sourceforge.opencamera。使用安装流程核验设备，再按可用来源安装。不操作其他设备。',
    );
    const next = await rpc('task.submit', {
      prompt:
        '读取 inputs/numbers.csv，计算 value 总和到 reports/after-install-blocker.json，仅含 sum 数字字段。保存实际 Node 脚本。',
      executionIntent: 'queued',
    });
    const ended = await until(
      'fatal install reaches a failed outcome',
      (s) => {
        const t = s.tasks.find((t) => t.id === task.id);
        return terminal.has(t?.status) ? t : null;
      },
      60000,
    );
    assert.equal(ended.status, 'failed');
    assert.equal(ended.appSetup.blocked.attempts, 1);
    assert.equal(ended.appSetup.blocked.retryable, false);
    const faults = (await rpc('qa.audit')).faults.filter((f) => f.kind === 'install-identity');
    assert.equal(faults.length, 1);
    current.blocker = {
      status: ended.status,
      attempts: ended.appSetup.blocked.attempts,
      modelRequests: ended.performance?.modelRequests,
      error: ended.error,
    };
    await finished(next.id, 90000);
    await report('reports/after-install-blocker.json', { sum: 210 });
  });

  receipt.passed = receipt.cases.every((c) => c.passed) && receipt.rendererErrors.length === 0;
} catch (e) {
  receipt.failure = e.stack;
  log({ fatal: e.message });
  if (page) await shot('fatal').catch(() => {});
} finally {
  relay.release();
  if (page) {
    await rpc('qa.clear').catch(() => {});
    for (const t of (await state().catch(() => ({ tasks: [] }))).tasks.filter((t) => !terminal.has(t.status)))
      await rpc('task.stop', { id: t.id }).catch(() => {});
    await fs.writeFile(
      path.join(out, 'final-state.json'),
      JSON.stringify(await state().catch(() => ({})), null, 2),
    );
    await fs.writeFile(
      path.join(out, 'final-audit.json'),
      JSON.stringify(await rpc('qa.audit').catch(() => ({})), null, 2),
    );
  }
  receipt.endedAt = new Date().toISOString();
  receipt.sourceUnchanged = sha(JSON.stringify(await sourceManifest())) === manifest.sourceSnapshotId;
  await save();
  if (app)
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        app.process().kill();
        resolve();
      }, 10000);
      app
        .close()
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer);
          resolve();
        });
    });
  await relay.close();
  log({
    finished: true,
    out,
    passed: receipt.passed,
    cases: receipt.cases.map((c) => ({ name: c.name, passed: c.passed, error: c.error?.split('\n')[0] })),
  });
}
