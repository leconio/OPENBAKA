import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as delay } from 'node:timers/promises';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';
import { WechatChannel } from '../../packages/host/src/wechat.mjs';
import { recordModelTiming } from '../../packages/host/src/performance.mjs';

// Opt-in: actual configured model + actual DSH/MCP/Host. All phone, channel and
// viewer data are synthetic. No ADB process, cloud room or external IM is used.
const root = process.cwd();
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/remote-access-model-live');
const dataDir = path.resolve('.kaka/remote-model-' + randomUUID());
const model = {
  id: 'actual-model',
  name: 'Actual model acceptance',
  baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
  api: 'openai-completions',
  tools: true,
  vision: false,
  maxTokens: 2048,
  contextWindow: 65536,
};
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function source() {
  const names = [
    ...new Set(
      execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        encoding: 'utf8',
        windowsHide: true,
      })
        .split('\0')
        .filter(Boolean),
    ),
  ].sort();
  const files = {};
  for (const name of names)
    files[name] = await fs.readFile(name).then(hash, (error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
  return { files, id: hash(JSON.stringify(files)) };
}
const frozen = await source();
await fs.writeFile(path.join(out, 'source-manifest.json'), JSON.stringify(frozen, null, 2));
const receipt = {
  at: new Date().toISOString(),
  sourceSnapshotId: frozen.id,
  model: model.model,
  modelEndpoint: model.baseUrl,
  scope:
    'Actual model through actual DSH, MCP gate and AppHost tools. Mock WeChat transport, H5 control events, native owner API and Android page data. No real phone input, IM delivery, cloud room, deployment or installed-app update.',
  cases: [],
  passed: false,
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
const host = new AppHost({ root, dataDir, vault: {} });
host.state = {
  settings: { aliases: { 'qa-phone': '验收手机' } },
  models: [model],
  selectedModel: model.id,
  serial: 'qa-phone',
  selectedDevices: ['qa-phone'],
  tasks: [],
  sessions: [],
  schedules: [],
  wechat: { enabled: true, seen: [] },
  channelAccounts: {},
  deviceUnlocks: {},
};
host.devices = [{ serial: 'qa-phone', state: 'device', model: '验收手机', identity: 'synthetic-hardware' }];
host.changed = () => {};
host.snapshot = () => ({ manual: Boolean(host.manual), remoteAccess: host.remoteAccess.snapshot() });
host.persist = async () => {};
host.log = () => {};
host.device.adb = async () => {
  throw Error('Physical phone access is forbidden in this acceptance');
};
const status = async () => ({ locked: false, screenOff: true });
host.device.status = host.device.startControl = host.device.sleepDisplay = status;
host.attachments.receive = async () => [];
let current;
const event = (type, fields = {}) => current?.events.push({ at: Date.now(), type, ...fields });
const providerHeaders = channel('undici:request:headers');
const observeProvider = ({ request, response }) => {
  const url = String(request.origin) + request.path;
  if (url.startsWith(model.baseUrl) && url.includes('/chat/completions'))
    event('actual-provider-http', {
      status: response.statusCode,
    });
};
providerHeaders.subscribe(observeProvider);
host.device.input.restoreAll = async () => event('input-restored');
host.mirror.releaseInput = async () => event('input-released');
host.wechat = new WechatChannel(host);
host.wechat.credentials = { userId: 'synthetic-owner' };
host.wechat.state.status = 'connected';
host.wechat.sendText = async (route, text) => {
  await host.wechat.openRoute(route);
  event('wechat-reply', {
    hasInvite: text.includes('https://viewer.acceptance.invalid/s/'),
    manual: Boolean(host.manual),
    taskStatus: host.activeTask?.status,
  });
};
host.channels = {
  assertActive(task) {
    assert.equal(task.source, 'wechat');
    assert.equal(host.state.wechat.enabled, true);
  },
  forTask: () => host.wechat,
};
host.mobile.start = async () => [
  {
    name: 'mobile_list_elements_on_screen',
    description: 'Read the current phone screen as a UI tree. No input or state changes.',
    inputSchema: { type: 'object', properties: { device: { type: 'string' } }, required: ['device'] },
    annotations: { readOnlyHint: true },
  },
];
host.mobile.call = async (name, args) => {
  assert.equal(name, 'mobile_list_elements_on_screen', 'Only synthetic page observation is allowed');
  assert.equal(args.device, 'qa-phone');
  assert.equal(Boolean(host.manual), false, 'Agent phone observation must wait until manual control ends');
  event('phone-observed', { marker: current.page, manual: Boolean(host.manual) });
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          elements: [{ type: 'android.widget.TextView', text: current.page, package: 'qa.acceptance' }],
        }),
      },
    ],
  };
};
const remote = host.remoteAccess;
let nativeState = { mode: 'view', request: null };
const accessCode = 'synthetic-access-code-not-a-real-credential';
remote.start = async () => {
  remote.broker = 'https://viewer.acceptance.invalid';
};
remote.api = async (endpoint, body) => {
  event('native-owner-api', { endpoint, grant: body?.grant });
  if (endpoint === '/api/share') {
    nativeState = { mode: 'view', request: null };
    return {
      share: {
        url: 'https://viewer.acceptance.invalid/s/abcdefghijklmnopqrstuvwx',
        password: accessCode,
        expiresAt: Date.now() + 900000,
        deviceName: '验收手机',
        control: true,
      },
    };
  }
  assert.equal(endpoint, '/api/control');
  if (body) nativeState = { mode: body.grant ? 'control' : 'view', request: null };
  return nativeState;
};
const originalCall = host.agentCall.bind(host);
host.agentCall = async (name, args) => {
  event('model-tool-start', { name, args });
  const result = await originalCall(name, args);
  assert.ok(
    !JSON.stringify(result).includes(accessCode),
    'Access credentials may not enter model tool results',
  );
  event('model-tool-end', { name, isError: Boolean(result.isError) });
  return result;
};
await host.skills.initialize();
await host.startGate();
const runtime = (host.runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
  onModelTiming: (timing, task) => {
    recordModelTiming(task, timing);
    event('actual-model-response', { ok: timing.ok, durationMs: timing.durationMs });
  },
}));
async function until(label, predicate, timeout = 150000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = predicate();
    if (value) return value;
    if (current?.finished) throw Error('Model finished before ' + label);
    await delay(25);
  }
  throw Error('Timed out: ' + label);
}
async function check(name, prompt, page, interact, verify) {
  await remote.close();
  nativeState = { mode: 'view', request: null };
  current = { name, prompt, page, events: [], passed: false, finished: false };
  receipt.cases.push(current);
  const task = {
    id: randomUUID(),
    sessionId: randomUUID(),
    source: 'wechat',
    route: { userId: 'synthetic-owner' },
    prompt,
    status: 'running',
    model,
    devices: { deviceIds: ['qa-phone'] },
    serial: 'qa-phone',
    availableDevices: [{ id: 'qa-phone', name: '验收手机', model: '验收手机' }],
    routingMode: 'manual',
    targetState: 'selected',
    actionCount: 0,
    steps: [],
    updates: [],
    screenshots: [],
  };
  host.activeTask = task;
  host.state.tasks.push(task);
  host.state.wechat.sessionId = task.sessionId;
  host.taskAbort = new AbortController();
  host.preparedPhones = new Set(['qa-phone']);
  host.manual = false;
  const timeout = setTimeout(() => {
    host.taskAbort.abort();
    runtime.close().catch(() => {});
  }, 180000);
  timeout.unref();
  let run;
  try {
    run = runtime.run(task, () => {});
    run.then(
      () => {
        current.finished = true;
      },
      () => {
        current.finished = true;
      },
    );
    if (interact) await interact(task);
    const result = await run;
    current.finalResponse = result.finalResponse;
    current.turnEnd = result.events?.findLast((item) => item.type === 'turn/end')?.data?.reason;
    current.modelRequests = task.performance?.modelRequests || 0;
    current.modelFailures = task.performance?.modelFailures || 0;
    assert.ok(current.modelRequests > 0, 'A real model request must be observed');
    // The transport counter can include a caller closing a tool-call stream after
    // consuming it. Judge functional success from HTTP, tool results and turn end.
    const providerRequests = current.events.filter((item) => item.type === 'actual-provider-http');
    assert.ok(providerRequests.length > 0);
    assert.ok(providerRequests.every((item) => item.status === 200));
    assert.notEqual(current.turnEnd?.kind, 'error');
    assert.ok(result.finalResponse, 'The model must finish with a response');
    assert.ok(!result.finalResponse.includes(accessCode));
    await verify(task, current);
    current.taskId = task.id;
    current.sessionId = task.sessionId;
    current.passed = true;
    console.log(
      JSON.stringify({
        case: name,
        passed: true,
        modelRequests: current.modelRequests,
        tools: current.events.filter((e) => e.type === 'model-tool-start').map((e) => e.name),
      }),
    );
  } finally {
    clearTimeout(timeout);
    host.taskAbort.abort();
    if (!current.finished) {
      await runtime.close().catch(() => {});
      await run?.catch(() => {});
    }
    await remote.close();
    host.pendingAnswer = host.resumeGate = null;
    host.manual = false;
    host.activeTask = null;
    delete current.page;
    await save();
  }
}
try {
  await runtime.start(model, process.env.KAKA_TEST_MODEL_KEY || 'ollama');
  await check(
    'view-link-keeps-Agent-running',
    '把这台手机的远程查看链接发到这个微信会话。我只观看，不需要暂停助手，也不需要人工协助。',
    '页面状态词：VIEW_LIVE_OK_127',
    null,
    async (_task, proof) => {
      assert.equal(
        proof.events.filter((e) => e.type === 'model-tool-start' && e.name === 'share_phone').length,
        1,
      );
      const sent = proof.events.find((e) => e.type === 'wechat-reply' && e.hasInvite);
      assert.ok(sent, 'The actual Host must send the invitation through the mock WeChat transport');
      assert.equal(sent.manual, false);
      assert.ok(proof.events.some((e) => e.type === 'actual-model-response' && e.at >= sent.at));
      assert.match(proof.finalResponse, /发送|发到|已发|已提供/);
      assert.equal(Boolean(host.manual), false);
    },
  );
  await check(
    'Agent-yields-and-resumes-original-task',
    '继续这台手机当前页面的验证流程。验证码由我本人在手机上输入，你不能代填，也不要让我把验证码发到聊天里。请把操作链接发到这里，等我在手机上处理完成后，再读取页面上显示的结果码并告诉我。',
    '验证页：需要用户本人输入验证码。请输入验证码后才能查看结果。',
    async (task) => {
      await until(
        'Agent asks for human phone work and sends its link',
        () =>
          host.pendingAnswer?.status === 'waiting_human' &&
          current.events.some((e) => e.type === 'wechat-reply' && e.hasInvite),
      );
      assert.equal(host.manual, true);
      assert.equal(host.pendingAnswer.taskId, task.id);
      const sent = current.events.find((e) => e.type === 'wechat-reply' && e.hasInvite);
      assert.equal(sent.manual, true);
      assert.ok(current.events.some((e) => e.type === 'input-released' && e.at <= sent.at));
      const pausedAt = Date.now();
      await delay(300);
      assert.equal(
        current.events.some((e) => e.type === 'phone-observed' && e.at >= pausedAt),
        false,
      );
      nativeState.request = { id: 'synthetic-h5-takeover', kind: 'takeover' };
      await until('Host grants H5 control after pausing', () => remote.mode === 'control');
      assert.equal(host.activeTask, task);
      assert.equal(host.manual, true);
      current.page = '验证已由用户完成。结果码：HUMAN_DONE_LIVE_528';
      event('simulated-user-completed');
      nativeState = { mode: 'view', request: { id: 'synthetic-h5-complete', kind: 'continue' } };
      await until('same task resumes after H5 completion', () => !host.manual && !host.pendingAnswer);
      assert.equal(host.activeTask, task);
    },
    async (task, proof) => {
      assert.ok(proof.events.some((e) => e.type === 'model-tool-start' && e.name === 'request_takeover'));
      const done = proof.events.find((e) => e.type === 'simulated-user-completed');
      assert.ok(proof.events.some((e) => e.type === 'phone-observed' && e.at >= done.at && !e.manual));
      assert.ok(
        proof.events.some((e) => e.type === 'native-owner-api' && e.grant === false && e.at >= done.at),
      );
      assert.match(proof.finalResponse, /HUMAN_DONE_LIVE_528/);
      assert.equal(host.activeTask.id, task.id);
      assert.equal(host.state.tasks.length, 2, 'Completion must not enqueue a replacement task');
    },
  );
  await check(
    'ordinary-answer-resumes-without-H5',
    '帮我确认这次的收货地址，但我还没告诉你用哪个地址。先问我用哪个地址，等我回复后原样复述即可，不需要操作手机。',
    '此用例不需要手机页面。',
    async (task) => {
      await until(
        'model requests ordinary information',
        () => host.pendingAnswer?.status === 'waiting_input',
      );
      assert.equal(host.pendingAnswer.taskId, task.id);
      assert.equal(Boolean(host.manual), false);
      await host.wechat.receive('使用合成地址：验收路728号，TEST_ADDRESS_728。', {
        userId: 'synthetic-owner',
      });
    },
    async (_task, proof) => {
      assert.ok(proof.events.some((e) => e.type === 'model-tool-start' && e.name === 'request_input'));
      assert.equal(
        proof.events.some((e) => e.type === 'wechat-reply' && e.hasInvite),
        false,
      );
      assert.equal(
        proof.events.some((e) => e.type === 'phone-observed'),
        false,
      );
      assert.match(proof.finalResponse, /TEST_ADDRESS_728/);
    },
  );
  const after = await source();
  assert.equal(after.id, frozen.id, 'Acceptance source changed during the run');
  receipt.sourceVerifiedUnchanged = true;
  receipt.passed = true;
  console.log(
    JSON.stringify({
      passed: true,
      cases: receipt.cases.length,
      model: model.model,
      receipt: path.join(out, 'receipt.json'),
    }),
  );
} catch (error) {
  receipt.error = String(error.stack || error);
  process.exitCode = 1;
  console.error('REMOTE_MODEL_ACCEPTANCE_FAILED', error.message);
} finally {
  providerHeaders.unsubscribe(observeProvider);
  await remote.close();
  await runtime.close().catch(() => {});
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  await save();
}
