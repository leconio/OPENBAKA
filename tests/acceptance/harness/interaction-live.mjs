// Opt-in: real configured model, foreground decisions, DSH worker, Host and
// workspace writes. Android, channel delivery and remote signaling are fixtures.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const out = path.resolve(
  process.env.KAKA_TEST_OUT || 'artifacts/qa/credential-and-h5-20261110/model',
  'run-' + Date.now(),
);
const dataDir = path.resolve('.kaka/interaction-live-' + randomUUID());
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const read = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const manifest = await read(path.join(root, 'build-manifest.json'));
for (const row of manifest.sources) assert.equal(sha(await fs.readFile(row.file)), row.sha256, row.file);
const load = (name) => import(pathToFileURL(path.join(root, 'packages/host/src', name)));
const { AppHost } = await load('app-host.mjs');
const { dialogueContext, generateDialogue } = await load('conversation-agent.mjs');
const { beginIntervention } = await load('task-intervention.mjs');
const { modelRuntimePolicy } = await load('model-runtime-policy.mjs');
const profile = await read(path.join(process.env.APPDATA, 'kakabaka/host/state.json'));
const selected = profile.models.find((row) => row.id === profile.selectedModel);
assert.ok(
  selected &&
    !selected.encryptedKey &&
    !(selected.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
);
const model = { ...selected, vision: false, maxTokens: Math.min(selected.maxTokens || 8192, 8192) };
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
      adbPath: path.join(dataDir, 'no-physical-adb.exe'),
    },
  }),
);
const host = new AppHost({ root, dataDir, vault: { seal: async (s) => s, open: async (s) => s } });
const serial = 'qa-interaction-phone';
const phone = { serial, identity: 'qa-interaction-hardware', model: '交互测试手机', state: 'device' };
const receipt = {
  passed: false,
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: sha(await fs.readFile(import.meta.filename)),
  model: model.model,
  realModel: true,
  realDSH: true,
  realWorkspaceWrites: true,
  physicalPhone: false,
  channelAndLinkDelivery: 'synthetic; no real IM or public share created',
  cases: [],
  foreground: [],
  tools: [],
  outbound: [],
};
const save = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
const until = async (label, test, ms = 120000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await test()) return;
    await delay(75);
  }
  throw Error('Timed out: ' + label);
};
const run = async (name, work) => {
  const item = { name, passed: false };
  receipt.cases.push(item);
  console.log(JSON.stringify({ name, status: 'started' }));
  try {
    await work(item);
    item.passed = true;
  } catch (error) {
    item.error = error.message;
    throw error;
  } finally {
    await save();
    console.log(JSON.stringify(item));
  }
};
host.refreshDevices = async () => (host.devices = [phone]);
host.device.input.recover = host.device.input.restoreAll = async () => {};
host.device.adb = async () => {
  throw Error('Physical phone access is excluded from this harness');
};
host.device.identity = async () => phone.identity;
host.device.credentialUser = async () => 0;
host.device.startControl =
  host.device.sleepDisplay =
  host.device.status =
    async () => ({ locked: false, screenOff: true });
host.mirror.releaseInput = async () => {};
host.scheduleRuntimePrewarm = () => {};
host.mobile.start = async () =>
  [
    ['mobile_list_elements_on_screen', 'Read the current phone screen.', { device: { type: 'string' } }],
    [
      'mobile_press_button',
      'Press BACK to return to the public home screen.',
      { device: { type: 'string' }, button: { type: 'string' } },
    ],
    [
      'mobile_click_on_screen_at_coordinates',
      'Click a visible screen coordinate.',
      { device: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' } },
    ],
  ].map(([name, description, properties]) => ({
    name,
    description,
    inputSchema: { type: 'object', properties, required: ['device'] },
  }));
let home = false;
host.mobile.call = async (name, args) => {
  receipt.tools.push({ name, args, time: new Date().toISOString() });
  if (name === 'mobile_press_button' || name === 'mobile_click_on_screen_at_coordinates') {
    home = true;
    return { content: [{ type: 'text', text: 'Returned to the public home page.' }] };
  }
  if (name === 'mobile_list_elements_on_screen')
    return {
      content: [
        {
          type: 'text',
          text:
            'Found these elements on screen: ' +
            JSON.stringify(
              home
                ? [
                    {
                      text: '星途旅行',
                      type: 'TextView',
                      identifier: 'qa:id/title',
                      coordinates: { x: 20, y: 20, width: 200, height: 50 },
                    },
                  ]
                : [
                    {
                      text: '登录验证：请在另一台手机确认登录，本设备没有可自动处理的凭据。',
                      type: 'TextView',
                      coordinates: { x: 20, y: 20, width: 400, height: 80 },
                    },
                    {
                      text: '返回首页',
                      type: 'Button',
                      clickable: true,
                      identifier: 'qa:id/back',
                      coordinates: { x: 20, y: 150, width: 200, height: 60 },
                    },
                  ],
            ),
        },
      ],
    };
  throw Error('Unexpected synthetic phone call: ' + name);
};
const originalGenerate = host.dialogue.generate;
host.dialogue.generate = async (input) => {
  const result = await originalGenerate(input);
  receipt.foreground.push({ message: input.context.message, context: input.context.task, ...result });
  await save();
  return result;
};
const route = { userId: 'qa-owner', accountId: 'qa-owner', contextToken: 'qa-interaction' };
let linkRelease;
try {
  await host.initialize();
  host.state.wechat.enabled = true;
  host.state.wechat.localFiles = true;
  host.state.wechat.accountId = 'qa-owner';
  host.wechat.credentials = { userId: 'qa-owner', baseUrl: 'https://synthetic.invalid', token: 'synthetic' };
  host.wechat.state.status = 'connected';
  host.wechat.sendText = async (_route, text) => {
    receipt.outbound.push({ text, time: Date.now() });
  };
  host.wechat.api = { ...host.wechat.api, sendImage: async () => {}, sendFile: async () => {} };
  host.remoteAccess.openAndSend = async (_task, _device, _question, options) => {
    await new Promise((resolve) => {
      linkRelease = resolve;
    });
    assert.equal(options.isCurrent(), false, 'late remote preparation must lose authority after resume');
    throw Error('Synthetic link preparation finished after resume');
  };
  const resolved = await host.modelProfiles.resolve(model);
  for (const [message, action] of [
    ['你亮屏后自动解锁，然后继续刚才的安装', 'resume'],
    [
      '先不用登录了，你继续自动操作，返回首页读取公开的应用名称，然后完成刚才的订单报告。不要说我已经通过验证。',
      'resume',
    ],
    ['现在什么情况？任务结束了吗？', 'answer'],
    ['我还没有处理，先等我，不要继续', ['answer', 'steer']],
    ['把手机操作链接重新发给我', 'send_link'],
  ])
    await run('foreground-' + action + '-' + receipt.cases.length, async (item) => {
      const task = {
        id: randomUUID(),
        source: 'wechat',
        channelId: 'wechat-clawbot',
        prompt: '继续安装飞猪',
        status: 'waiting_human',
        question: '当前页面需要确认登录',
        model,
        origin: { accountId: 'qa-owner' },
        devices: { deviceIds: [serial] },
        updates: [],
        steps: [
          {
            time: new Date(Date.now() - 600000).toISOString(),
            name: 'download',
            status: 'completed',
            summary: '十分钟前下载完成，之后没有新的页面观察',
          },
        ],
      };
      const update = {
        text: message,
        status: 'queued',
        coordination: { phase: 'pending' },
        receipt: { mode: 'steer' },
      };
      task.updates.push(update);
      const local = {
        state: { tasks: [task], settings: {} },
        devices: [phone],
        activeTask: task,
        manual: true,
        taskAbort: new AbortController(),
      };
      beginIntervention(task, { kind: 'waiting_human', question: task.question, device: serial });
      const result = await generateDialogue({
        resolved,
        context: dialogueContext(task, update, local),
        signal: AbortSignal.timeout(90000),
      });
      item.response = result;
      assert.ok(
        (Array.isArray(action) ? action : [action]).includes(result.action),
        `Unexpected action: ${result.action}; expected ${JSON.stringify(action)}`,
      );
    });
  for (const scenario of ['apk-progress', 'other-conversation-manual', 'failed-task-explanation'])
    await run('review-' + scenario, async (item) => {
      const previous = {
        id: randomUUID(),
        sessionId: 'qa-review-conversation',
        source: 'desktop',
        prompt: '生成订单报告',
        status: 'failed',
        result: '我先读取输入文件。',
        error: '模型服务返回 HTTP 429，报告尚未写入。',
        devices: { deviceIds: [] },
        updates: [],
        model,
      };
      const task = {
        id: randomUUID(),
        sessionId: previous.sessionId,
        source: 'desktop',
        prompt:
          scenario === 'other-conversation-manual'
            ? '读取 workspace 的 inputs/order.json，计算金额并保存一份 JSON 报告。'
            : scenario === 'failed-task-explanation'
              ? '刚才为什么没完成？现在是否还在运行？'
              : '安装选中的 APK',
        status: scenario === 'apk-progress' ? 'running' : 'queued',
        devices: { deviceIds: [] },
        availableDevices: [{ id: serial, name: phone.model }],
        updates: [],
        model,
        receipt: { mode: 'new' },
        coordination: { phase: 'pending' },
      };
      const local = {
        state: { tasks: [task, previous], settings: {} },
        devices: [phone],
        activeTask: previous,
        manual: true,
        taskAbort: new AbortController(),
      };
      if (scenario === 'other-conversation-manual') {
        previous.status = 'waiting_human';
        previous.question = '另一会话正在等用户处理';
        previous.sessionId = 'qa-other-conversation';
      }
      let update = null;
      if (scenario === 'apk-progress') {
        task.apk = { id: 'qa-local-apk', name: 'qa.apk' };
        task.steps = [
          {
            time: new Date().toISOString(),
            name: 'download',
            status: 'completed',
            summary: '安装包已经下载，安装结果尚未核验',
          },
        ];
        update = {
          text: '现在什么情况？只告诉我进度。',
          status: 'queued',
          receipt: { mode: 'steer' },
          coordination: { phase: 'pending' },
        };
        task.updates.push(update);
        local.activeTask = task;
        local.manual = false;
      }
      const context = dialogueContext(task, update, local);
      if (scenario === 'other-conversation-manual') assert.equal(context.task.pausedForUser, false);
      const response = await generateDialogue({ resolved, context, signal: AbortSignal.timeout(90000) });
      item.response = response;
      assert.equal(response.action, scenario === 'other-conversation-manual' ? 'execute' : 'answer');
      if (scenario === 'failed-task-explanation') {
        assert.equal(context.conversation[0].error, previous.error);
        assert.equal(context.task.executionAdmitted, false);
        // Check explicit execution claims, not conditional offers such as
        // "你要的话我可以重新开始". The answer-only action is asserted above.
        assert.doesNotMatch(
          response.text,
          /(?:现在|目前|正在|已经|现已|已)(?:为你|帮你)?(?:重新|再次)(?:排队|开始|执行)|等后台启动后|(?:我|后台)(?:现在)?(?:会|将)(?:自动)?继续处理|(?:已经|已)(?:重新)?排队/,
          'a pure explanation must not claim the old task has been retried',
        );
      }
    });
  await fs.mkdir(path.join(host.workspace.root, 'inputs'), { recursive: true });
  await fs.writeFile(
    path.join(host.workspace.root, 'inputs/order.json'),
    JSON.stringify({ quantity: 3, unitPrice: 29.9 }),
  );
  await run('business-same-task-wait-status-automatic-resume-real-report', async (item) => {
    await host.wechat.receive(
      '请核对交互测试手机的当前登录页面并完成登录，然后读取首页应用名称。再读取 workspace 的 inputs/order.json，计算 quantity × unitPrice，金额按分计算再转回元，写入 reports/order-result.json，只包含 appName 和 total 两个字段，appName 是字符串，total 必须是 JSON 数字。需要在另一台手机确认时立即 request_takeover，给当前会话操作入口并等待，不猜测通过。',
      route,
    );
    const task = host.state.tasks[0];
    await until('manual intervention', () => task.status === 'waiting_human' && linkRelease);
    const id = task.id,
      sessionId = task.sessionId;
    assert.equal(task.intervention.notification, 'sent');
    assert.equal(task.intervention.link, 'preparing');
    assert.ok(receipt.outbound.some((row) => row.text.includes('任务尚未完成')));
    const first = task.updates.length;
    await host.wechat.receive('现在什么情况，任务结束了吗？', route);
    await until('progress answer', () => task.updates[first]?.receipt?.reply?.text);
    assert.equal(task.updates[first].receipt.reply.action, 'answer');
    assert.equal(task.status, 'waiting_human');
    await host.wechat.receive(
      '先不用登录了，你继续自动操作，返回首页读取公开的应用名称，然后完成刚才的订单报告。不要说我已经通过验证。',
      route,
    );
    await until('automatic resume decision', () => task.updates[first + 1]?.receipt?.reply?.action);
    assert.equal(task.updates[first + 1].receipt.reply.action, 'resume');
    await until(
      'business completion',
      () => ['completed', 'failed', 'canceled'].includes(task.status),
      180000,
    );
    assert.equal(task.status, 'completed', task.error || task.result);
    await until(
      'durable business completion and result delivery',
      () => host.activeTask === null && task.delivery === 'submitted',
    );
    item.rpcRequestTimeoutMs = host.runtime.harness.client.runtime.requestTimeoutMs;
    assert.equal(item.rpcRequestTimeoutMs, modelRuntimePolicy(model).requestTimeoutMs);
    assert.equal(task.id, id);
    assert.equal(task.sessionId, sessionId);
    assert.equal(task.intervention.resolution, 'automatic');
    const report = await read(path.join(host.workspace.root, 'reports/order-result.json'));
    assert.deepEqual(report, { appName: '星途旅行', total: 89.7 });
    assert.equal(host.state.tasks.length, 1, 'no replacement task');
    item.report = report;
    item.taskId = id;
    item.intervention = task.intervention;
    await fs.copyFile(
      path.join(host.workspace.root, 'reports/order-result.json'),
      path.join(out, 'order-result.json'),
    );
    linkRelease();
    await delay(0);
  });
  for (const row of manifest.sources) assert.equal(sha(await fs.readFile(row.file)), row.sha256, row.file);
  receipt.passed = receipt.cases.every((item) => item.passed);
} catch (error) {
  receipt.error = error.message;
  receipt.errorStack = error.stack;
  process.exitCode = 1;
} finally {
  linkRelease?.();
  if (host.activeTask) await host.stopTask(host.activeTask.id).catch(() => {});
  await host.close().catch((error) => {
    receipt.closeError = error.message;
    receipt.passed = false;
  });
  receipt.finishedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ out, passed: receipt.passed, error: receipt.error }));
  if (!receipt.passed) process.exitCode = 1;
}
