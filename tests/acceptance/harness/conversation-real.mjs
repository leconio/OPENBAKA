import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyConversationBusiness } from './conversation-business.mjs';
import { phoneFieldEvidence } from './phone-field-evidence.mjs';

// Opt-in: normal AppHost admission and execution, the current real model, real
// project inputs/binary, and (unless --workspace-only) the explicitly bound S25.
// Only channel transport is simulated. No held tools, canned facts or success
// marker strings are used as task acceptance evidence.
const workspaceOnly = process.argv.includes('--workspace-only');
const business = process.argv.includes('--business');
const phoneOnly = process.argv.includes('--phone-only');
assert.ok(
  !phoneOnly || (!workspaceOnly && !business),
  'phone-only cannot combine with workspace-only or business',
);
const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const out = path.resolve(
  process.env.KAKA_TEST_OUT || 'artifacts/qa/conversation-refactor/live',
  'run-' + Date.now(),
);
const dataDir = path.resolve('.kaka/conversation-real-' + randomUUID());
const serial = 'SERIAL';
const adbPath = 'C:/Android/Sdk/platform-tools/adb.exe';
const scrcpyPath = process.env.KAKA_SCRCPY_EXE || 'scrcpy';
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const manifest = await read(path.join(root, 'build-manifest.json'));
for (const row of manifest.sources) assert.equal(hash(await fs.readFile(row.file)), row.sha256, row.file);
const profile = await read(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'));
const selected = profile.models.find((model) => model.id === profile.selectedModel);
assert.ok(
  selected &&
    !selected.encryptedKey &&
    !(selected.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
  'This harness uses the existing unauthenticated local route; no credentials may be printed',
);
const model = { ...selected, maxTokens: Math.min(selected.maxTokens || 8192, 8192) };
let phonePin = '';
if (!workspaceOnly) {
  assert.notEqual(
    process.stdin.isTTY,
    true,
    'Provide authorized phone credential only through a private pipe',
  );
  for await (const chunk of process.stdin) {
    phonePin += chunk.toString();
    if (phonePin.length > 32) throw Error('Invalid private credential input');
  }
  phonePin = phonePin.trim();
  assert.match(phonePin, /^\d{4,16}$/, 'Private phone credential input is required');
}
const key = randomBytes(32);
const vault = {
  seal: async (value) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  },
  open: async (value) => {
    const bytes = Buffer.from(value, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  },
};
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    onboardingDone: true,
    models: [model],
    selectedModel: model.id,
    settings: {
      language: 'zh-CN',
      autoStart: false,
      notifications: false,
      adbPath,
      scrcpyPath,
      excludedDevices: [serial],
      aliases: { [serial]: 'Galaxy S25' },
    },
  }),
);
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const host = new AppHost({ root, dataDir, vault });
const execute = promisify(execFile);
const adb = async (...args) =>
  (
    await execute(adbPath, ['-s', serial, ...args], {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    })
  ).stdout;
const receipt = {
  passed: false,
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: hash(await fs.readFile(import.meta.filename)),
  model: model.model,
  realModel: true,
  realProjectInputs: true,
  physicalPhone: !workspaceOnly,
  channelTransport: 'synthetic; no real IM send',
  dataDir,
  cases: [],
  screen: [],
  scope:
    'Normal foreground coordinator, real DSH/Host tools and normal executor queue. Actual project audit and physical S25 settings reading. User installation and real channel credentials are untouched.',
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
let current;
const actualFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const response = await actualFetch(url, options);
  let request;
  try {
    request = JSON.parse(options?.body);
  } catch {}
  if (
    request?.tools?.some((tool) => (tool.function?.name || tool.name) === 'conversation_decision') ||
    [request?.system, request?.instructions, request?.messages?.[0]?.content].some((text) =>
      text?.includes('你是 OPENBAKA 的前台协调 agent'),
    )
  ) {
    const payload = await response.clone().json();
    const trace = {
      repairedFormat: !request.tools,
      choices: payload.choices?.map(({ finish_reason, message }) => ({
        finish_reason,
        message: { content: message?.content, tool_calls: message?.tool_calls },
      })),
      output: payload.output?.filter((row) => row.type === 'function_call'),
      content: payload.content?.filter((row) => row.type === 'tool_use' || row.type === 'text'),
      status: payload.status,
      stop_reason: payload.stop_reason,
      usage: payload.usage,
    };
    await fs.writeFile(
      path.join(out, 'foreground-wire-' + randomUUID() + '.json'),
      JSON.stringify(trace, null, 2),
    );
  }
  return response;
};
const generation = host.dialogue.generate;
host.dialogue.generate = async (input) => {
  const started = performance.now(),
    result = await generation(input);
  current?.foreground.push({
    message: input.context.message,
    action: result.action,
    text: result.text,
    elapsedMs: Math.round(performance.now() - started),
    usage: result.usage,
    memoryKeys: (input.context.memories || []).map((row) => row.key),
    memoryUnavailable: input.context.memoryUnavailable === true,
  });
  return result;
};
const call = host.agentCall.bind(host);
host.agentCall = async (name, args) => {
  const row = { name, startedAt: Date.now(), ...(args.device ? { device: args.device } : {}) };
  current?.tools.push(row);
  try {
    const result = await call(name, args);
    row.finishedAt = Date.now();
    row.isError = result?.isError === true;
    return result;
  } catch (error) {
    row.isError = true;
    row.error = error.message;
    throw error;
  }
};
const dispatch = host.dispatchTaskUpdate.bind(host);
host.dispatchTaskUpdate = async (task, update, options) => {
  current?.dispatched.push({ taskId: task.id, updateId: update.id, text: update.text });
  return dispatch(task, update, options);
};
async function until(label, predicate, timeoutMs = 240000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  throw Error('Timed out: ' + label);
}
const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);
async function finished(task, { history = [] } = {}) {
  await until(
    'task and accepted corrections settle',
    () =>
      terminal.has(task.status) &&
      host.activeTask?.sessionId !== task.sessionId &&
      !host.channelMessages.finishing.has(task.id) &&
      !host.state.tasks.some((row) => row.sessionId === task.sessionId && !terminal.has(row.status)) &&
      !task.updates.some((u) => u.coordination?.phase === 'pending'),
  );
  assert.equal(task.status, 'completed', task.error || task.result);
  assert.ok(task.performance?.modelRequests > 0, 'The background task must actually call the model');
  assert.ok(current.tools.length > 0, 'Actual tools must execute');
  current.result = task.result;
  current.taskIds = host.state.tasks.filter((row) => row.sessionId === task.sessionId).map((row) => row.id);
  assert.ok(
    !host.state.tasks.some(
      (row) =>
        row.sessionId === task.sessionId &&
        !history.includes(row.id) &&
        ['failed', 'interrupted'].includes(row.status),
    ),
    'A model success string cannot hide a failed job',
  );
}
async function input(task, text, surface) {
  const started = performance.now();
  if (surface === 'channel') await host.wechat.receive(text, channelRoute);
  else await host.steerTask({ id: task.id, text });
  const update = task.updates.findLast((row) => row.text === text);
  assert.ok(update, 'Accepted user message must retain an identity');
  await until('foreground decision', () => update.receipt.reply || update.coordination?.fallback, 30000);
  assert.ok(!update.coordination?.fallback, 'The actual model must make the foreground decision');
  return {
    update,
    elapsedMs: Math.round(performance.now() - started),
    whileWorkerRunning: host.activeTask === task,
  };
}
const channelRoute = { userId: 'qa-owner', accountId: 'qa-owner', contextToken: 'qa-context' };
async function runCase(name, work) {
  current = { name, foreground: [], tools: [], dispatched: [], outbound: [], passed: false };
  receipt.cases.push(current);
  const started = performance.now();
  console.log(JSON.stringify({ case: name, status: 'started' }));
  try {
    await work();
    current.passed = true;
  } catch (error) {
    current.error = error.message;
    current.errorStack = error.stack;
    throw error;
  } finally {
    current.elapsedMs = Math.round(performance.now() - started);
    await save();
    console.log(JSON.stringify({ case: name, passed: current.passed, error: current.error }));
  }
}
async function screen(label) {
  const status = await host.device.status(serial, { lightweight: true });
  receipt.screen.push({ label, off: status.screenOff, locked: status.locked });
  assert.equal(status.screenOff, true, 'Physical phone screen must remain off: ' + label);
}
try {
  await host.initialize();
  host.state.wechat.enabled = true;
  host.state.wechat.localFiles = true;
  host.state.wechat.accountId = 'qa-owner';
  host.wechat.credentials = { userId: 'qa-owner' };
  host.wechat.state.status = 'connected';
  host.wechat.sendText = async (_route, text) => {
    current?.outbound.push({ text, time: Date.now() });
  };
  host.wechat.credentials = {
    userId: 'qa-owner',
    baseUrl: 'https://synthetic.invalid',
    token: 'synthetic-test-token',
  };
  const acceptFile = async ({ file }) => {
    assert.ok(Buffer.isBuffer(file.bytes));
    current?.outbound.push({
      fileName: file.fileName,
      bytes: file.bytes.length,
      sha256: hash(file.bytes),
      time: Date.now(),
    });
    return { status: 'submitted' };
  };
  host.wechat.api = { ...host.wechat.api, sendFile: acceptFile, sendImage: acceptFile };
  host.scheduleRuntimePrewarm = () => {};
  await host.workspace.initialize();
  const workspace = host.workspace.root;
  await fs.mkdir(path.join(workspace, 'inputs'), { recursive: true });
  for (const [source, target] of [
    ['package.json', 'package.json'],
    ['config/runtime-tools.json', 'runtime-tools.json'],
    ['dist/build-manifest.json', 'build-manifest.json'],
  ])
    await fs.copyFile(source, path.join(workspace, 'inputs', target));
  const binary = await fs.readFile('.cache/runtime/win32-x64/engram/engram.exe');
  await fs.writeFile(path.join(workspace, 'inputs/engram.exe'), binary);
  const inputHashes = Object.fromEntries(
    await Promise.all(
      (await fs.readdir(path.join(workspace, 'inputs'))).map(async (name) => [
        name,
        hash(await fs.readFile(path.join(workspace, 'inputs', name))),
      ]),
    ),
  );
  const pkg = await read('package.json'),
    runtimeTools = await read('config/runtime-tools.json');
  if (!phoneOnly) {
    await runCase('foreground-conversation-without-worker', async () => {
      const accepted = await host.enqueue({ prompt: '你好，用一句话告诉我可以在你工作时继续问问题吗？' });
      const task = host.state.tasks.find((row) => row.id === accepted.id);
      await until('foreground-only conversation completion', () => terminal.has(task.status), 30000);
      assert.equal(task.executionMode, 'conversation');
      assert.equal(task.status, 'completed');
      assert.equal(current.tools.length, 0);
      assert.ok(task.result.trim());
      current.result = task.result;
    });
    await runCase('foreground-failure-delegates-to-real-worker', async () => {
      const generate = host.dialogue.generate;
      host.dialogue.generate = async () => {
        throw Error('Injected foreground-only outage');
      };
      let task;
      try {
        host.state.wechat.sessionId = null;
        await host.wechat.receive(
          '请在 workspace 的 reports/frontend-recovery.json 写入 JSON {"recovered":true,"mode":"worker"}，重新读取核对后回复。不要操作手机。',
          channelRoute,
        );
        task = host.state.tasks[0];
        await until('unclassified message delegated once', () => task.coordination?.fallback === true);
        assert.equal(task.conversationHandoff.delegatedUnclassified, true);
      } finally {
        host.dialogue.generate = generate;
      }
      await finished(task);
      assert.deepEqual(await read(path.join(workspace, 'reports/frontend-recovery.json')), {
        recovered: true,
        mode: 'worker',
      });
      assert.ok(current.tools.some((row) => row.name === 'node_run' || row.name === 'workspace_write'));
      current.injectedFault = 'foreground-only generation failure; worker uses real selected model';
    });
    await runCase('slow-provider-does-not-hit-a-fixed-foreground-task-deadline', async () => {
      const generate = host.dialogue.generate;
      const started = Date.now();
      host.dialogue.generate = async (input) => {
        await delay(12500, undefined, { signal: input.signal });
        return generate(input);
      };
      try {
        const accepted = await host.enqueue({ prompt: '我在你工作时还能随时追问进度吗？用一句话回答。' });
        const task = host.state.tasks.find((entry) => entry.id === accepted.id);
        await until(
          'actual model answer after simulated slow provider',
          () => terminal.has(task.status),
          40000,
        );
        assert.equal(task.status, 'completed', task.error);
        assert.equal(task.executionMode, 'conversation');
        assert.ok(Date.now() - started >= 12500);
        assert.equal(current.tools.length, 0);
        current.result = task.result;
        current.simulatedProviderDelayMs = 12500;
      } finally {
        host.dialogue.generate = generate;
      }
    });
    await runCase('short-retry-inherits-failed-work-through-real-channel-coordination', async () => {
      const sid = randomUUID(),
        originalGoal =
          '读取 inputs/retry-values.csv 的 value 列，用可复用 Node 脚本统计 count 与 sum，保存 reports/retry-summary.json（只包含这两个数字字段）并返回文件。不要改输入，也不要操作手机。';
      const bytes = Buffer.from('value\n13\n-5\n2\n');
      await fs.writeFile(path.join(workspace, 'inputs/retry-values.csv'), bytes);
      host.state.sessions.push({ id: sid, deviceIds: [], title: 'Failed work retry fixture' });
      host.state.tasks.unshift({
        id: randomUUID(),
        sessionId: sid,
        prompt: originalGoal,
        title: originalGoal,
        source: 'wechat',
        channelId: 'wechat-clawbot',
        origin: { kind: 'channel', accountId: 'qa-owner', channelId: 'wechat-clawbot' },
        route: await vault.seal(JSON.stringify(channelRoute)),
        status: 'failed',
        createdAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        result: '',
        error: 'Synthetic earlier failure used only as history input.',
        model,
        devices: { deviceIds: [] },
        availableDevices: [],
        updates: [],
        attachments: [],
        screenshots: [],
        skillsUsed: [],
        outputFiles: [],
        mediaFiles: [],
        delivery: 'submitted',
        archived: false,
        steps: [{ name: 'node_run', status: 'failed', summary: 'Earlier failed attempt fixture' }],
      });
      host.state.wechat.sessionId = sid;
      await host.persist();
      const earlierTaskIds = host.state.tasks.map((entry) => entry.id);
      await host.wechat.receive('再试试', channelRoute);
      const task = host.state.tasks[0];
      assert.equal(task.prompt, '再试试');
      await finished(task, { history: earlierTaskIds });
      assert.ok(task.conversationHandoff.work.some((entry) => entry.request === originalGoal));
      assert.deepEqual(await read(path.join(workspace, 'reports/retry-summary.json')), { count: 3, sum: 10 });
      assert.equal(hash(await fs.readFile(path.join(workspace, 'inputs/retry-values.csv'))), hash(bytes));
      assert.ok(current.tools.some((entry) => entry.name === 'node_run'));
      assert.ok(!current.tools.some((entry) => entry.name === 'request_input'));
      current.verifiedRetry = {
        inheritedOriginalGoal: true,
        count: 3,
        sum: 10,
        requiredUserToRepeatGoal: false,
      };
    });
    await runCase('actual-model-answers-before-blocked-attachment-preparation', async () => {
      host.state.wechat.sessionId = null;
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const receiving = host.wechat.receive(
        '读取附件 CSV 的 value 列，用可复用 Node 脚本计算 count 与 sum，保存 reports/attachment-summary.json，JSON 只含这两个数字字段，并返回文件。不操作手机。',
        channelRoute,
        [
          {
            name: 'values.csv',
            mimeType: 'text/csv',
            load: async () => {
              await held;
              return { bytes: Buffer.from('value\n1\n-2\n3\n') };
            },
          },
        ],
      );
      const task = await until('durable media admission before download', () =>
        host.state.tasks.find((row) => row.inputPreparation?.status === 'pending'),
      );
      try {
        await until('real foreground receipt while download is held', () => task.receipt.reply, 30000);
        const answer = await input(task, '附件现在准备到哪里了？先回答进度，不要改变任务。', 'channel');
        assert.equal(answer.update.receipt.reply.action, 'answer');
        assert.equal(task.inputPreparation.status, 'pending');
        assert.equal(current.tools.length, 0, 'Execution waits for actual attachment availability');
        assert.equal(host.dialogue.blocked(task), true);
        assert.match(answer.update.receipt.reply.text, /准备|接收|下载|未|还没|等待/);
        await until(
          'early progress delivered before media release',
          () => answer.update.receipt.reply.delivery === 'sent',
          10000,
        );
        assert.ok(current.outbound.some((row) => row.text === answer.update.receipt.reply.text));
        current.earlyProgress = answer.update.receipt.reply.text;
      } finally {
        release();
        await receiving;
      }
      await finished(task);
      const summary = await read(path.join(workspace, 'reports/attachment-summary.json'));
      assert.deepEqual(summary, { count: 3, sum: 2 });
      assert.ok(current.tools.some((row) => row.name === 'node_run'));
      current.verifiedAttachmentReport = summary;
    });
    await runCase('real-runtime-binary-audit-through-channel', async () => {
      host.state.wechat.sessionId = null;
      await host.wechat.receive(
        '审计 workspace 的 inputs/package.json、inputs/runtime-tools.json、inputs/build-manifest.json 和真实 inputs/engram.exe。保存可复用 Node 脚本，计算二进制实际字节数与 SHA256，核对 win32-x64 Engram 固定校验码。生成 reports/runtime-audit.json 和 Markdown 报告。JSON 包含 applicationVersion、dependencyCount、sourceSnapshotId、engram 对象（version、binaryBytes、sha256、matchesPinned）。不要下载或安装，不改输入文件；完成时返回报告文件。',
        channelRoute,
      );
      const task = host.state.tasks[0];
      assert.equal(task.receipt.text, undefined, 'No canned receipt accompanies channel admission');
      await until('first real workspace tool', () =>
        current.tools.some((row) => /^workspace_|node_run/.test(row.name)),
      );
      const correction = await input(
        task,
        '补充：报告文件名改为 reports/runtime-audit-zh.json 和 reports/runtime-audit-zh.md，Markdown 用中文。如果旧名已经生成，请用新名报告替换旧报告。',
        'channel',
      );
      assert.equal(correction.update.receipt.reply.action, 'steer');
      assert.equal(correction.update.receipt.text, undefined, 'Steers have no canned receipt');
      const question = await input(task, '现在核对到哪里了？先告诉我进度，不要更改任务。', 'channel');
      assert.equal(question.update.receipt.reply.action, 'answer');
      assert.equal(
        question.whileWorkerRunning,
        true,
        'Foreground must answer during actual work, without an artificial barrier',
      );
      assert.ok(
        !current.dispatched.some((row) => row.updateId === question.update.id),
        'Progress questions must not enter DSH',
      );
      current.progressReply = question;
      delete current.progressReply.update;
      assert.equal(
        current.outbound.find((entry) => entry.text)?.text,
        task.receipt.reply.text,
        'The first channel message is the actual foreground model reply',
      );
      await host.wechat.receive(
        '新任务：读取前一个任务生成的 reports/runtime-audit-zh.json，独立计算 inputs/engram.exe 的 SHA256 核验原报告，再写 reports/runtime-audit-verification.json，只包含 sha256 和 sourceSnapshotId 两个字段并返回此文件。不要修改原报告。',
        channelRoute,
      );
      const queued = host.state.tasks.find((row) => row !== task && row.sessionId === task.sessionId);
      assert.ok(queued);
      assert.equal(queued.coordination.force, 'execute');
      assert.equal(queued.status, 'queued');
      assert.equal(queued.startedAt, undefined);
      await finished(task);
      assert.equal(queued.status, 'completed');
      assert.ok(Date.parse(queued.startedAt) >= Date.parse(task.endedAt));
      assert.ok(queued.steps.some((row) => row.name === 'node_run' && row.status === 'completed'));
      const verification = await read(path.join(workspace, 'reports/runtime-audit-verification.json'));
      assert.deepEqual(verification, { sha256: hash(binary), sourceSnapshotId: manifest.sourceSnapshotId });
      current.queuedVerification = {
        taskId: queued.id,
        startedAt: queued.startedAt,
        afterTaskEndedAt: task.endedAt,
        report: verification,
      };
      await until(
        'channel result and attachment handoff',
        () => ['submitted', 'partial', 'failed', 'unknown'].includes(task.delivery),
        20000,
      );
      assert.equal(task.delivery, 'submitted', task.deliveryError || 'Actual report handoff must settle');
      assert.ok(current.outbound.some((row) => row.fileName?.endsWith('.json')));
      assert.ok(current.outbound.some((row) => row.fileName?.endsWith('.md')));
      await until('queued verification attachment handoff', () => queued.delivery === 'submitted', 20000);
      const report = await read(path.join(workspace, 'reports/runtime-audit-zh.json'));
      assert.equal(report.applicationVersion, pkg.version);
      assert.equal(report.dependencyCount, Object.keys(pkg.dependencies).length);
      assert.equal(report.sourceSnapshotId, manifest.sourceSnapshotId);
      assert.equal(report.engram.version, runtimeTools.platforms['win32-x64'].engram.version);
      assert.equal(report.engram.binaryBytes, binary.length);
      assert.equal(report.engram.sha256, hash(binary));
      assert.equal(report.engram.matchesPinned, true);
      assert.equal(report.engram.sha256, runtimeTools.platforms['win32-x64'].engram.files['engram.exe']);
      assert.match(
        await fs.readFile(path.join(workspace, 'reports/runtime-audit-zh.md'), 'utf8'),
        /[\p{Script=Han}]/u,
      );
      assert.ok(current.tools.some((row) => row.name === 'node_run' && row.finishedAt && !row.isError));
      assert.ok(current.dispatched.some((row) => row.updateId === correction.update.id));
      for (const [name, expected] of Object.entries(inputHashes))
        assert.equal(hash(await fs.readFile(path.join(workspace, 'inputs', name))), expected, name);
      current.verifiedReport = report;
      await fs.copyFile(
        path.join(workspace, 'reports/runtime-audit-zh.json'),
        path.join(out, 'runtime-audit-zh.json'),
      );
      await fs.copyFile(
        path.join(workspace, 'reports/runtime-audit-zh.md'),
        path.join(out, 'runtime-audit-zh.md'),
      );
    });
  }
  if (business)
    await verifyConversationBusiness({
      host,
      workspace,
      out,
      receipt,
      channelRoute,
      read,
      hash,
      runCase,
      until,
      finished,
      getCurrent: () => current,
    });
  if (!workspaceOnly) {
    receipt.expectedPhone = {
      androidVersion: (await adb('shell', 'getprop', 'ro.build.version.release')).trim(),
      securityPatch: (await adb('shell', 'getprop', 'ro.build.version.security_patch')).trim(),
    };
    assert.ok(host.devices.some((phone) => phone.serial === serial && phone.state === 'device'));
    await screen('before-phone-task');
    await host.command('device.unlock.save', { serial, mode: 'automatic', kind: 'pin', password: phonePin });
    phonePin = '';
    host.state.settings.excludedDevices = host.devices
      .filter((phone) => phone.serial !== serial)
      .map((phone) => phone.serial);
    await host.persist();
    await host.refreshDevices();
    await runCase('real-s25-settings-task-with-followup', async () => {
      const accepted = await host.enqueue({
        prompt:
          '使用 Galaxy S25 的设置界面，读取实际 Android 版本和 Android 安全补丁级别。可从软件信息页，或系统“安全更新”的完整日期核对；Google Play 系统更新是另一项。不要修改任何设置。保存 reports/s25-system.json，字段 androidVersion、securityPatch。日期用 YYYY-MM-DD。不要记录账号、IMEI、序列号或手机号。完成后回到主屏幕，只报告实际读到的信息。',
      });
      const task = host.state.tasks.find((row) => row.id === accepted.id);
      await until('a real phone tool', () => current.tools.some((row) => /^mobile_/.test(row.name)));
      const changed = await input(
        task,
        '补充：报告名称改为 reports/s25-software.json，仍然只记录 androidVersion 和 securityPatch 两个字段。',
        'desktop',
      );
      assert.equal(changed.update.receipt.reply.action, 'steer');
      const question = await input(task, '现在在检查什么？只说明当前进度。', 'desktop');
      assert.equal(question.update.receipt.reply.action, 'answer');
      assert.equal(question.whileWorkerRunning, true);
      assert.ok(!current.dispatched.some((row) => row.updateId === question.update.id));
      current.progressReplyMs = question.elapsedMs;
      await finished(task);
      const report = await read(path.join(workspace, 'reports/s25-software.json'));
      assert.deepEqual(Object.keys(report).sort(), ['androidVersion', 'securityPatch']);
      assert.equal(String(report.androidVersion), receipt.expectedPhone.androidVersion);
      assert.equal(report.securityPatch, receipt.expectedPhone.securityPatch);
      assert.ok(
        current.tools.some(
          (row) => /^mobile_.*(?:launch|tap|click)/.test(row.name) && row.finishedAt && !row.isError,
        ),
        'Actual phone navigation must complete',
      );
      // Navigation already appends its real observation as a persisted task step.
      // Those reads happen inside the phone action, outside agentCall. Verify
      // the observed values rather than requiring a redundant standalone read.
      const uiEvidence = phoneFieldEvidence(task.steps);
      const androidRead = uiEvidence.find((row) => row.field === 'androidVersion');
      const patchRead = uiEvidence.find((row) => row.field === 'securityPatch');
      assert.ok(androidRead, 'Actual UI tree must contain the independently verified Android version');
      assert.ok(patchRead, 'Actual UI tree must contain the independently verified security patch date');
      assert.equal(androidRead.value, receipt.expectedPhone.androidVersion);
      assert.equal(patchRead.value, receipt.expectedPhone.securityPatch);
      current.uiEvidence = [androidRead, patchRead];
      current.verifiedReport = report;
      await fs.copyFile(
        path.join(workspace, 'reports/s25-software.json'),
        path.join(out, 's25-software.json'),
      );
      await screen('after-real-phone-task');
    });
    await runCase('real-phone-task-stop-without-success-artifact', async () => {
      const accepted = await host.enqueue({
        prompt:
          '只读检查 Galaxy S25 的显示设置和存储空间页面，整理实际信息到 reports/s25-display-storage.json；不要改设置，最后回到主屏幕。',
      });
      const task = host.state.tasks.find((row) => row.id === accepted.id);
      await until(
        'real phone work before cancellation',
        () => task.acceptingUpdates === true && current.tools.some((row) => /^mobile_/.test(row.name)),
      );
      const started = Date.now();
      const update = await host.steerTask({ id: task.id, text: '先停一下' });
      await until(
        'actual executor cancellation settles',
        () => task.status === 'canceled' && host.activeTask !== task,
        45000,
      );
      assert.equal(update.coordination.action, 'stop');
      assert.ok(!current.dispatched.some((row) => row.updateId === update.id));
      assert.equal(
        await fs.stat(path.join(workspace, 'reports/s25-display-storage.json')).then(
          () => true,
          () => false,
        ),
        false,
      );
      const count = current.tools.length;
      await delay(750);
      assert.equal(current.tools.length, count, 'No tool starts after the stopped worker releases its claim');
      current.stoppedInMs = Date.now() - started;
      await screen('after-real-stop');
    });
  }
  for (const row of manifest.sources) assert.equal(hash(await fs.readFile(row.file)), row.sha256, row.file);
  receipt.passed = receipt.cases.every((row) => row.passed);
} catch (error) {
  receipt.error = error.message;
  process.exitCode = 1;
} finally {
  phonePin = '';
  for (const task of host.state?.tasks || [])
    if (!terminal.has(task.status)) await host.stopTask(task.id).catch(() => {});
  await host.close().catch((error) => {
    receipt.closeError = error.message;
    receipt.passed = false;
  });
  if (!workspaceOnly) {
    await adb('shell', 'input', 'keyevent', 'KEYCODE_SLEEP').catch(() => {});
    await screen('after-host-close').catch((error) => {
      receipt.screenError = error.message;
      receipt.passed = false;
    });
  }
  globalThis.fetch = actualFetch;
  receipt.finishedAt = new Date().toISOString();
  await save();
  console.log(
    JSON.stringify({
      out,
      passed: receipt.passed,
      cases: receipt.cases.map(({ name, passed }) => ({ name, passed })),
      error: receipt.error,
    }),
  );
  if (!receipt.passed) process.exitCode = 1;
}
