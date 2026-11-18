import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { decisionDefaults } from '../../../packages/host/src/decision-model.mjs';
import { observationElements } from '../../../packages/host/src/android-observation.mjs';
import { prepareTestPhone } from './unlock.mjs';

assert.equal(process.env.KAKA_PROFILE_PHONE, '1');
const root = process.cwd(),
  serial = 'SERIAL',
  id = new Date().toISOString().replace(/[:.]/g, '-');
const model = {
  id: 'speedup-fixture',
  name: 'Local verification',
  model: 'fixture',
  api: 'openai-completions',
  vision: false,
  tools: true,
};
const desktopStateFile = process.env.KAKA_PROFILE_DESKTOP_STATE || '.kaka/desktop-preview/state.json';
const original = await fs.readFile(desktopStateFile, 'utf8').then(JSON.parse, (error) => {
  if (error.code !== 'ENOENT' || process.env.KAKA_PROFILE_DESKTOP_STATE) throw error;
  return null;
});
assert.ok(
  !original?.tasks?.some((task) => !['completed', 'failed', 'canceled', 'interrupted'].includes(task.status)),
  'An existing desktop task still owns the phone',
);
const out = path.resolve('artifacts/phone-speedup-v3', id),
  dataDir = path.resolve('.kaka/v3-' + randomUUID().slice(0, 8));
await fs.mkdir(out, { recursive: true });
const host = new AppHost({ root, dataDir, vault: {} });
host.log = () => {};
const receipt = {
  checkedAt: new Date().toISOString(),
  dataDir,
  passed: false,
  source: {},
  native: [],
  batch: [],
  blocked: [],
  runs: [],
  warmups: [],
  decisionRequests: 0,
  scope:
    'Production host, real S25 over USB, and native DSH with a loopback-only model fixture. Decision model disabled. No cloud inference or upload. Idle warmup cost is recorded separately.',
};
const hash = (b) => createHash('sha256').update(b).digest('hex');
for (const n of (await fs.readdir('packages/host/src')).filter((n) => n.endsWith('.mjs')))
  receipt.source['packages/host/src/' + n] = hash(await fs.readFile('packages/host/src/' + n));
for (const file of ['tests/acceptance/phone/speedup.mjs', 'tests/acceptance/phone/unlock.mjs'])
  receipt.source[file] = hash(await fs.readFile(file));
let phase = 'setup',
  primaryRequests = 0,
  physicalActions = 0,
  fixtureRequests = 0,
  fixtureFailures = 0,
  expectedVersion;
// Exercise the real DSH tool protocol without sending device data to a provider.
const server = http.createServer(async (req, res) => {
  const isChrome = phase.startsWith('version-');
  try {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const { messages, tools } = JSON.parse(Buffer.concat(chunks));
    fixtureRequests++;
    const last = messages.at(-1);
    const done = last.role === 'tool';
    let delta;
    if (done) {
      if (isChrome) assert.ok(expectedVersion && JSON.stringify(last.content).includes(expectedVersion));
      delta = {
        role: 'assistant',
        content: isChrome ? `Chrome ${expectedVersion}` : 'Android read complete',
      };
    } else {
      const suffix = isChrome ? 'mobile_get_app_info' : 'mobile_get_device_info';
      const tool = tools.find((item) => item.function?.name.endsWith(suffix));
      assert.ok(tool);
      delta = {
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'phone_fixture_' + randomUUID(),
            type: 'function',
            function: {
              name: tool.function.name,
              arguments: JSON.stringify({
                device: serial,
                ...(isChrome ? { packageName: 'com.android.chrome' } : {}),
              }),
            },
          },
        ],
      };
    }
    const frame = (change, reason = null) =>
      `data: ${JSON.stringify({ id: 'phone-fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: change, finish_reason: reason }] })}\n\n`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(frame(delta) + frame({}, done ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
  } catch {
    if (req.aborted || res.destroyed) return;
    fixtureFailures++;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"Local phone fixture assertion failed"}');
  }
});
const previousWarm = process.env.KAKA_RUNTIME_PREWARM;
const text = (r) =>
  r.content
    ?.filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n') || '';
const round = (n) => Math.round(n * 10) / 10;
const call = async (name, args = {}) => {
  const r = await host.agentCall(name, { device: serial, ...args });
  assert.ok(!r.isError, name + ' failed');
  return r;
};
host.decisionModel.choose = async () => {
  receipt.decisionRequests++;
  throw Error('Decision models disabled');
};
const mobile = host.mobile.call.bind(host.mobile);
host.mobile.call = async (name, ...rest) => {
  if (
    [
      'mobile_press_button',
      'mobile_click_on_screen_at_coordinates',
      'mobile_swipe_on_screen',
      'mobile_launch_app',
      'mobile_open_url',
      'mobile_type_keys',
    ].includes(name)
  )
    physicalActions++;
  return mobile(name, ...rest);
};
const progress = setInterval(
  () =>
    console.log(
      JSON.stringify({
        phase,
        status: host.activeTask?.status,
        modelRequests: primaryRequests,
        steps: host.activeTask?.steps.length,
      }),
    ),
  15000,
);
progress.unref();
const watchdog = setTimeout(() => {
  if (host.activeTask) host.stopTask(host.activeTask.id).catch(() => {});
}, 240000);
watchdog.unref();
async function enqueue(prompt) {
  host.queuePaused = true;
  await host.enqueue({ prompt, sessionId: randomUUID(), skillSelection: { mode: 'none' } });
  const task = host.state.tasks[0];
  assert.equal(task.decisionModel.enabled, false);
  host.queuePaused = false;
  return task;
}
async function cancelReadTask() {
  await prepareTestPhone(host.device, serial);
  const task = await enqueue('读取手机的 Android 版本和 API 级别，只读，不打开应用或修改设置。');
  const pumping = host.pump();
  for (let n = 0; task.status !== 'running' && n < 1500; n++) {
    assert.ok(!['completed', 'failed', 'canceled'].includes(task.status));
    await delay(10);
  }
  assert.equal(task.status, 'running');
  await host.stopTask(task.id);
  await pumping;
  assert.equal(task.status, 'canceled');
  assert.equal(host.activeTask, null);
  return task;
}
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  model.baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await host.initialize();
  host.queuePaused = true;
  Object.assign(host.state.settings, {
    adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
    scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
    phoneObservationMode: 'accessibility',
    phoneFastRead: true,
    notifications: false,
    saveScreenshots: false,
  });
  host.state.models = [structuredClone(model)];
  host.state.selectedModel = model.id;
  host.state.decisionModel = decisionDefaults();
  host.state.serial = serial;
  host.state.wechat.enabled = false;
  host.devices = host.devices.filter((d) => d.serial === serial);
  assert.equal(host.devices.length, 1);
  await host.startServices();
  await prepareTestPhone(host.device, serial);
  const onTiming = host.runtime.onModelTiming;
  host.runtime.onModelTiming = (t, origin) => {
    primaryRequests++;
    onTiming?.(t, origin);
  };
  const local = {
    id: randomUUID(),
    sessionId: randomUUID(),
    serial,
    devices: { deviceIds: [serial] },
    status: 'running',
    source: 'desktop',
    model,
    decisionModel: decisionDefaults(),
    actionCount: 0,
    steps: [],
    screenshots: [],
    result: '',
  };
  host.activeTask = local;
  host.taskAbort = new AbortController();
  host.state.tasks.unshift(local);
  phase = 'native-app-info';
  for (const query of [
    { name: 'Chrome' },
    { packageName: 'com.android.chrome' },
    { packageName: 'com.kakabaka.nonexistent.speedprobe' },
  ]) {
    const at = performance.now();
    const result = JSON.parse(text(await call('mobile_get_app_info', query)));
    if (query.packageName?.includes('nonexistent')) assert.equal(result.installed, false);
    else {
      assert.equal(result.installed, true);
      assert.ok(result.versionName);
      expectedVersion ||= result.versionName;
      assert.equal(result.versionName, expectedVersion);
      assert.ok(result.name);
    }
    receipt.native.push({ query, elapsedMs: round(performance.now() - at), ...result });
  }
  assert.equal(local.actionCount, 0);
  phase = 'conditional-batch';
  const initial = await call('mobile_open_settings', { section: 'display' });
  const label = observationElements(initial).find((r) =>
    /^(自动调节亮度|自适应亮度|Adaptive brightness)$/i.test(r.text || r.label),
  )?.text;
  assert.ok(label, 'Exact brightness setting label required');
  for (const mode of [
    'two-calls',
    'final-condition',
    'final-condition',
    'two-calls',
    'two-calls',
    'final-condition',
  ]) {
    const before = local.steps.length,
      at = performance.now();
    let result = await call('mobile_batch_commands', {
      steps: [{ name: 'mobile_open_settings', arguments: { section: 'display' } }],
      ...(mode === 'final-condition' ? { waitFor: { text: label }, timeoutMs: 3000 } : {}),
    });
    if (mode === 'two-calls')
      result = await call('mobile_wait_for_element', { target: { text: label }, timeoutMs: 3000 });
    assert.equal(result.structuredContent.matched, true);
    receipt.batch.push({
      mode,
      elapsedMs: round(performance.now() - at),
      reads: local.steps.slice(before).filter((s) => s.name === 'mobile_list_elements_on_screen').length,
      hostCalls: mode === 'two-calls' ? 2 : 1,
    });
  }
  phase = 'system-blocker';
  const blocked = await call('mobile_open_settings', { section: 'storage' });
  if (blocked.structuredContent?.pageState?.kind === 'blocked') {
    for (let n = 0; n < 2; n++) {
      const at = performance.now(),
        before = local.steps.length;
      const result = await call('mobile_wait_for_element', {
        target: { text: '__KAKA_ABSENT_DESTINATION__' },
        timeoutMs: 5000,
      });
      assert.equal(result.structuredContent.reason, 'blocked');
      receipt.blocked.push({
        elapsedMs: round(performance.now() - at),
        reads: local.steps.slice(before).filter((s) => s.name === 'mobile_list_elements_on_screen').length,
        pageState: result.structuredContent.pageState,
      });
    }
  } else receipt.blockerNotReproduced = true;
  await call('mobile_press_button', { button: 'HOME', observe: false });
  local.status = 'completed';
  host.activeTask = null;
  host.queuePaused = true;
  assert.equal(primaryRequests, 0, 'Local tool verification must not invoke a model');
  for (const mode of ['cold', 'warm', 'warm', 'cold']) {
    phase = 'cancel-' + mode;
    if (mode === 'cold') process.env.KAKA_RUNTIME_PREWARM = '0';
    else delete process.env.KAKA_RUNTIME_PREWARM;
    host.runtimeWarmup = null;
    const cancelled = await cancelReadTask();
    await delay(50);
    const beforeWarm = primaryRequests,
      fixtureBeforeWarm = fixtureRequests,
      actionsBeforeWarm = physicalActions,
      idleAt = performance.now();
    if (mode === 'warm') {
      for (let n = 0; !host.runtimeWarmup && n < 1500; n++) await delay(10);
      assert.equal(host.runtimeWarmup?.ok, true);
      assert.equal(host.runtime.state, 'ready');
      assert.equal(primaryRequests, beforeWarm, 'Idle prewarm must not request a model response');
      assert.equal(fixtureRequests, fixtureBeforeWarm, 'The fixture must receive no idle request');
      assert.equal(physicalActions, actionsBeforeWarm, 'Idle prewarm must not operate the phone');
      receipt.warmups.push({
        mode,
        idleWaitMs: round(performance.now() - idleAt),
        ...host.runtimeWarmup,
        modelRequests: primaryRequests - beforeWarm,
        phoneActions: physicalActions - actionsBeforeWarm,
        cancelledTaskId: cancelled.id,
      });
    } else assert.equal(host.runtime.state, 'stopped');
    await prepareTestPhone(host.device, serial);
    phase = 'version-' + mode;
    const task = await enqueue(
      '请查一下 Chrome 当前安装的版本号。只查询信息，不要求走界面，不打开应用或设置，不改变任何配置，简短回答。',
    );
    const at = performance.now();
    await host.pump();
    host.queuePaused = true;
    assert.equal(task.status, 'completed');
    assert.ok(task.result.includes(expectedVersion));
    assert.equal(task.actionCount, 0);
    assert.ok(task.steps.some((s) => s.name === 'mobile_get_app_info'));
    receipt.runs.push({
      mode,
      elapsedMs: round(performance.now() - at),
      taskId: task.id,
      versionMatches: true,
      actions: task.actionCount,
      performance: task.performance,
      tools: task.steps.map((s) => s.name),
    });
    console.log(
      JSON.stringify({
        mode,
        elapsedMs: receipt.runs.at(-1).elapsedMs,
        preparationMs: task.performance.stages.taskPreparation.totalMs,
        requests: task.performance.modelRequests,
      }),
    );
  }
  assert.equal(receipt.decisionRequests, 0);
  assert.equal(fixtureFailures, 0);
  for (const [file, hashAtStart] of Object.entries(receipt.source))
    assert.equal(hash(await fs.readFile(file)), hashAtStart, 'Source changed ' + file);
  receipt.sourceUnchanged = true;
  receipt.passed = true;
} catch (e) {
  receipt.error = e.message;
  process.exitCode = 1;
} finally {
  if (previousWarm === undefined) delete process.env.KAKA_RUNTIME_PREWARM;
  else process.env.KAKA_RUNTIME_PREWARM = previousWarm;
  clearInterval(progress);
  clearTimeout(watchdog);
  await host.close().catch(() => {});
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  receipt.fixtureRequests = fixtureRequests;
  receipt.fixtureFailures = fixtureFailures;
  receipt.afterClose = await host.device.status(serial).catch(() => null);
  if (receipt.afterClose?.screenOff !== true) {
    receipt.passed = false;
    process.exitCode = 1;
  }
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify({
      passed: receipt.passed,
      error: receipt.error,
      queries: receipt.runs.length,
      blockerSamples: receipt.blocked.length,
      screenOff: receipt.afterClose?.screenOff,
      receipt: path.join(out, 'receipt.json'),
    }),
  );
}
