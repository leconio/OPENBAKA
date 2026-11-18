import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { ACTION_TOOLS } from '../../../packages/host/src/mobile.mjs';
import { observationElements } from '../../../packages/host/src/android-observation.mjs';
import { forwardMatches, isFastRef } from '../../../packages/host/src/android-reader.mjs';
import { prepareTestPhone } from './unlock.mjs';

// Real local USB only. No DSH initialization, model connection, screenshots,
// account changes or external requests. Phone content stays in process memory.
const root = process.cwd(),
  serial = 'SERIAL';
const out = path.resolve('artifacts/phone-speedup-v2/workflows.json');
const host = new AppHost({
  root,
  dataDir: path.resolve('.kaka/workflows-' + randomUUID().slice(0, 8)),
  vault: {},
});
host.state = {
  settings: {
    phoneObservationMode: 'accessibility',
    adbPath: 'C:/Android/Sdk/platform-tools/adb.exe',
    scrcpyPath: process.env.KAKA_SCRCPY_EXE || 'scrcpy',
  },
  wechat: {},
  tasks: [],
};
host.changed = () => {};
host.persist = async () => {};
host.log = () => {};
const source = {};
for (const name of (await fs.readdir('packages/host/src')).filter((name) => name.endsWith('.mjs'))) {
  const file = 'packages/host/src/' + name;
  source[file] = createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex');
}
const task = {
  id: randomUUID(),
  sessionId: 'local-only',
  serial,
  devices: { deviceIds: [serial] },
  status: 'running',
  source: 'desktop',
  model: { vision: true },
  maxSteps: 50,
  actionCount: 0,
  steps: [],
};
const textOf = (result) =>
  result.content
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
const labels = (result) =>
  new Set(
    observationElements(result)
      .filter((row) => !/com\.android\.systemui:id\/(clock|date)/.test(row.identifier || ''))
      .flatMap((row) => [row.text, row.label])
      .map((value) => value?.trim())
      .filter(Boolean),
  );
async function call(name, args = {}) {
  const value = await host.agentCall(name, { device: serial, ...args });
  assert.ok(!value.isError, 'A local phone workflow tool failed: ' + name);
  return value;
}
let receipt = { passed: false, checkedAt: new Date().toISOString(), source };
let nativeGestures = 0,
  nativeReads = 0;
let ownPorts = [];
try {
  await host.mobile.start();
  await prepareTestPhone(host.device, serial);
  const native = host.mobile.client.callTool.bind(host.mobile.client);
  host.mobile.client.callTool = (request, ...rest) => {
    if (ACTION_TOOLS.has(request.name)) nativeGestures++;
    if (request.name === 'mobile_list_elements_on_screen') nativeReads++;
    return native(request, ...rest);
  };
  await host.mobile.call('mobile_press_button', { device: serial, button: 'HOME' });
  host.taskAbort = new AbortController();
  host.activeTask = task;
  const started = performance.now();
  const actionsBeforeInfo = nativeGestures;
  let at = performance.now();
  const info = JSON.parse(textOf(await call('mobile_get_device_info')));
  const nativeInfoMs = performance.now() - at;
  at = performance.now();
  const cached = JSON.parse(textOf(await call('mobile_get_device_info')));
  const cachedInfoMs = performance.now() - at;
  assert.deepEqual(cached, info);
  assert.equal(nativeGestures, actionsBeforeInfo, 'Metadata must not navigate the phone');
  assert.equal(task.actionCount, 0);

  const fast = await call('mobile_open_settings', { section: 'general' });
  assert.ok(
    observationElements(fast).some((row) => isFastRef(row.ref)),
    'Fast observations are required',
  );
  host.state.settings.phoneFastRead = false;
  const slow = await call('mobile_list_elements_on_screen');
  host.state.settings.phoneFastRead = true;
  const originalLabels = labels(slow),
    compactLabels = labels(fast);
  const covered = [...originalLabels].filter((value) => compactLabels.has(value)).length;
  assert.ok(originalLabels.size > 10, 'A real Settings tree is required');
  assert.equal(covered, originalLabels.size, 'Compaction must retain every visible Settings label');

  const about = await call('mobile_open_settings', { section: 'device_info' });
  const softwareRows = observationElements(about).filter((row) =>
    [row.text, row.label].some((value) =>
      /^(软件信息|軟體資訊|軟件資訊|軟件資料|Software information)$/i.test(value || ''),
    ),
  );
  assert.equal(softwareRows.length, 1, 'The real software information row must be unambiguous');
  const softwareLabel = softwareRows[0].text || softwareRows[0].label;
  await call('mobile_press_button', { button: 'HOME', observe: false });
  const beforeWorkflow = nativeGestures;
  at = performance.now();
  const workflow = await call('mobile_batch_commands', {
    steps: [
      { name: 'mobile_open_settings', arguments: { section: 'device_info' } },
      {
        name: 'mobile_click_on_screen_at_coordinates',
        arguments: {},
        target: { text: softwareLabel },
        timeoutMs: 3000,
      },
    ],
  });
  const declaredWorkflowMs = performance.now() - at;
  assert.equal(task.steps.filter((step) => step.name === 'mobile_batch_commands').at(-1).status, 'completed');
  assert.equal(
    nativeGestures - beforeWorkflow,
    1,
    'The declared target must dispatch exactly one MCP gesture',
  );
  const software = observationElements(workflow);
  const versionRow = software.find((row) =>
    [row.text, row.label].some((value) => /^(Android 版本|Android版本|Android version)$/i.test(value || '')),
  );
  assert.ok(versionRow, 'The actual software page must be reached');
  assert.ok(
    software.some((row) => row.text === info.androidVersion || row.label === info.androidVersion),
    'Native Android version must match the real UI',
  );
  at = performance.now();
  const ready = await call('mobile_wait_for_element', {
    target: { text: versionRow.text || versionRow.label },
    timeoutMs: 2000,
  });
  const waitForTargetMs = performance.now() - at;
  assert.equal(ready.structuredContent.matched, true);
  const oldRef = observationElements(ready).find((row) => isFastRef(row.ref))?.ref;
  assert.ok(oldRef, 'The latest live observation must provide a fresh ref');
  await call('mobile_press_button', { button: 'HOME', observe: false });
  const beforeStale = nativeGestures;
  await assert.rejects(call('mobile_click_on_screen_at_coordinates', { ref: oldRef, observe: false }));
  assert.equal(nativeGestures, beforeStale, 'A stale ref must be rejected before native gesture dispatch');

  await call('mobile_open_settings', { section: 'general', observe: false });
  const compatible = host.mobile.fastReader.compatible;
  host.mobile.fastReader.compatible = () => false;
  const readsBeforeFallback = nativeReads;
  const fallback = await call('mobile_list_elements_on_screen');
  host.mobile.fastReader.compatible = compatible;
  assert.equal(nativeReads - readsBeforeFallback, 1);
  assert.ok(observationElements(fallback).length > 10, 'Unsupported readers must retain the upstream tree');
  const recovered = await call('mobile_list_elements_on_screen');
  assert.ok(
    observationElements(recovered).some((row) => isFastRef(row.ref)),
    'The direct reader must recover after a temporary fallback',
  );
  assert.equal((await host.device.status(serial)).screenOff, true);
  for (const [file, hash] of Object.entries(source))
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
      hash,
      'Host source changed during verification',
    );
  receipt = {
    ...receipt,
    passed: true,
    elapsedMs: performance.now() - started,
    scope:
      'Real S25, local USB only; fixed system metadata, navigation, read-only condition checks and live stale-ref validation. No model or cloud request.',
    nativeInfo: {
      androidVersion: info.androidVersion,
      apiLevel: info.apiLevel,
      matchesActualUI: true,
      navigated: false,
      nativeInfoMs,
      cachedInfoMs,
    },
    declaredWorkflow: {
      completedActions: 2,
      nativeGestures: 1,
      elapsedMs: declaredWorkflowMs,
      reachedSoftwarePage: true,
    },
    waitForTarget: { matched: true, elapsedMs: waitForTargetMs },
    visibleText: {
      before: originalLabels.size,
      after: compactLabels.size,
      covered,
      coveragePercent: (covered / originalLabels.size) * 100,
      upstreamBytes: Buffer.byteLength(textOf(slow)),
      compactBytes: Buffer.byteLength(textOf(fast)),
    },
    staleRefBlockedBeforeDispatch: true,
    unsupportedFallbackPassed: true,
    fastReaderRecovered: true,
    performance: task.performance,
    screenOff: true,
  };
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  ownPorts = [...host.mobile.fastReader.sessions.values()].map((session) => session.port);
  host.activeTask = null;
  await host.device.input.restoreAll();
  await host.mobile.close();
  const mappings = await host.device.forwardList();
  receipt.ownForwardsRemoved = ownPorts.every((port) => !forwardMatches(mappings, serial, port));
  await host.device.stopControl();
  receipt.afterCloseScreenOff = (await host.device.status(serial).catch(() => null))?.screenOff === true;
  if (!receipt.afterCloseScreenOff || !receipt.ownForwardsRemoved) {
    receipt.passed = false;
    process.exitCode = 1;
  }
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ ...receipt, source: undefined, performance: undefined }));
}
