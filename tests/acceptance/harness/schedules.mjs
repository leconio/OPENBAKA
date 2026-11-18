import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const { ScheduledTasks } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/scheduled-tasks.mjs'))
);
const { recordModelTiming } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/performance.mjs'))
);
const manifest = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/schedules-model-live');
const dataDir = path.resolve('.kaka/schedule-model-' + randomUUID());
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const receipt = {
  scope:
    'Actual configured model through DSH and real host MCP/scheduler. Synthetic phone, channel account, return route and contacts. No physical phone input or external messages.',
  sourceSnapshotId: manifest.sourceSnapshotId,
  harnessSha256: createHash('sha256')
    .update(await fs.readFile(import.meta.filename))
    .digest('hex'),
  model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
  cases: [],
  passed: false,
};
const saveReceipt = () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const vault = {
  seal: async (value) => 'qa:' + Buffer.from(value).toString('base64'),
  open: async (value) => Buffer.from(value.slice(3), 'base64').toString(),
};
const host = new AppHost({ root, dataDir, vault });
host.state = {
  settings: { queueLimit: 5 },
  models: [
    {
      id: 'live',
      name: 'Actual model',
      model: receipt.model,
      baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
      vision: true,
      tools: true,
    },
  ],
  selectedModel: 'live',
  sessions: [],
  tasks: [],
  schedules: [],
  conversationDrafts: {},
  pendingAttachmentDeletes: [],
  wechat: {},
  channelAccounts: {},
};
host.devices = [{ serial: 'qa-phone', identity: 'qa-hardware', model: 'QA phone', state: 'device' }];
host.changed = () => {};
host.log = () => {};
let failWrites = false;
host.persist = async () => {
  if (failWrites) throw Error('Synthetic disk write failure');
  await fs.writeFile(path.join(dataDir, 'state.json'), JSON.stringify(host.state));
};
host.device.identity = async () => 'qa-hardware';
host.device.status = async () => ({ locked: false, screenOff: true });
host.appInfo.get = async () => ({ matched: true, installed: true, packageName: 'qa.app' });
host.mobile.start = async () => [];
host.startServices = async () => {};
const delivered = [];
const adapter = {
  credentials: { userId: 'qa-owner' },
  record: { accountId: 'qa-account' },
  deliver: async (task) => {
    delivered.push({ taskId: task.id, result: task.result });
  },
};
host.channels = { assertActive: () => adapter, forTask: () => adapter };
host.wechat = {
  openRoute: async (route) => {
    assert.equal(route.userId, 'qa-owner');
    return route;
  },
};
await host.skills.initialize();
await host.startGate();
const calls = [];
const agentCall = host.agentCall.bind(host);
host.agentCall = async (name, args) => {
  calls.push({ taskId: host.activeTask?.id, name, args });
  if (name === 'request_input')
    return {
      content: [{ type: 'text', text: '隔离回归用户回复：暂时还没选定目标 App，先不创建，等我补充后继续。' }],
    };
  if (name === 'select_phones' && !host.devices.length)
    throw Error('No phone selection is needed to manage an existing saved task');
  if (
    !name.startsWith('schedule_') &&
    !['select_phones', 'skill_list', 'skill_read', 'attachment_read'].includes(name)
  )
    throw Error('Phone actions are forbidden in this scheduling verification');
  return agentCall(name, args);
};
host.runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
  onModelTiming: (timing, task) => recordModelTiming(task, timing),
});
const runtime = host.runtime;
let sessionId = randomUUID();
async function run(prompt, source = 'wechat') {
  const task = {
    id: randomUUID(),
    sessionId,
    prompt,
    source,
    channelId: source === 'wechat' ? 'wechat-clawbot' : null,
    origin: {},
    route:
      source === 'wechat'
        ? await vault.seal(JSON.stringify({ userId: 'qa-owner', contextToken: 'qa-only' }))
        : null,
    devices: { deviceIds: ['qa-phone'] },
    availableDevices: [{ id: 'qa-phone', name: 'QA phone' }],
    status: 'running',
    steps: [],
    createdAt: new Date().toISOString(),
    skillContext: host.skills.bind({ mode: 'none' }),
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.state.tasks.unshift(task);
  const model = await host.modelProfiles.resolve({ id: 'live' });
  await runtime.start(model.model, model.key, model.headers);
  const answer = await runtime.run(task, () => {});
  task.result = answer.finalResponse;
  task.status = 'completed';
  host.activeTask = null;
  assert.ok(task.result.trim(), 'A model response is required');
  assert.ok(task.performance?.modelRequests > 0, 'Actual model requests are required');
  return task;
}
async function queuedRun(prompt, options = {}) {
  host.queuePaused = true;
  const done = once(host, 'taskEnded');
  const submitted = await host.enqueue({ prompt, sessionId, ...options });
  host.queuePaused = false;
  void host.pump();
  const [ended] = await done;
  assert.equal(ended.id, submitted.id);
  assert.equal(ended.status, 'completed', ended.error || ended.result);
  assert.ok(ended.performance?.modelRequests > 0, 'Actual model requests are required');
  return host.state.tasks.find((task) => task.id === submitted.id);
}
async function check(name, action) {
  const count = calls.length;
  const task = await action();
  receipt.cases.push({
    name,
    passed: true,
    result: task?.result,
    toolNames: calls.slice(count).map((call) => call.name),
    modelRequests: task?.performance?.modelRequests,
    schedules: host.schedules.snapshot().map(({ id, title, prompt, kind, next, repeat, time, event }) => ({
      id,
      title,
      prompt,
      kind,
      next,
      repeat,
      time,
      event,
    })),
  });
  console.log('PASS ' + name);
  await saveReceipt();
}
const watchdog = setTimeout(() => {
  host.taskAbort?.abort();
  runtime.close().catch(() => {});
}, 600000);
watchdog.unref();
try {
  await check('ordinary conversation still works', async () => {
    const task = await run(
      '这是隔离回归会话。上一条已经完成的操作是：在微信的「QA联系人桃子」对话里发送过一条「你好」。现在只记住这些上下文，不操作手机，回复「已记住」。',
    );
    assert.equal(calls.length, 0);
    return task;
  });
  await runtime.close();
  receipt.restartedBeforeFollowup = true;
  let timer;
  await check('original ten-minute WeChat follow-up resolves its recipient and exact message', async () => {
    const before = Date.now();
    const task = await run('十分钟后，再给他发送一次你好');
    assert.equal(host.state.schedules.length, 1);
    timer = host.state.schedules[0];
    assert.equal(timer.kind, 'task');
    assert.ok(timer.next.at >= before + 600000 && timer.next.at <= Date.now() + 600000);
    assert.match(timer.prompt, /QA联系人桃子/);
    assert.match(timer.prompt, /你好/);
    assert.match(timer.prompt, /微信/);
    assert.doesNotMatch(task.result, /没有定时|无法.*分钟后|到时.*再.*(?:说|发)/);
    assert.equal(
      calls.some((call) => call.name.startsWith('mobile_')),
      false,
    );
    return task;
  });
  await check('rescheduling edits the same timer and preserves its resolved target', async () => {
    const before = Date.now();
    const task = await run('把刚才那个改成二十分钟后，内容改成「晚上好」。');
    assert.equal(host.state.schedules.length, 1);
    timer = host.state.schedules[0];
    assert.ok(timer.next.at >= before + 1200000 && timer.next.at <= Date.now() + 1200000);
    assert.match(timer.prompt, /QA联系人桃子/);
    assert.match(timer.prompt, /晚上好/);
    assert.ok(task.steps.some((step) => step.name === 'schedule_update'));
    return task;
  });
  await check('query lists persisted timers without creating another', async () => {
    const task = await run('现在有哪些定时任务？告诉我执行时间和内容。');
    assert.equal(host.state.schedules.length, 1);
    assert.ok(task.steps.some((step) => step.name === 'schedule_list'));
    return task;
  });
  await check('cancel removes the future task', async () => {
    const task = await run('取消刚才给桃子发消息的那个任务。');
    assert.equal(host.state.schedules.length, 0);
    assert.ok(task.steps.some((step) => step.name === 'schedule_cancel'));
    return task;
  });
  sessionId = randomUUID();
  await check('absolute-date desktop requests use the shared scheduling tools', async () => {
    const task = await run('明天上午9点，查询这台手机的Android版本，不要现在查询。', 'desktop');
    assert.equal(host.state.schedules.length, 1);
    assert.equal(host.state.schedules[0].time, '09:00');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    assert.equal(host.state.schedules[0].date, new Intl.DateTimeFormat('en-CA').format(tomorrow));
    assert.equal(host.state.schedules[0].context.source, 'desktop');
    return task;
  });
  await check('recurring check-ins retain the existing verified check-in execution', async () => {
    const task = await run('再创建一个：每天早上8点打开支付宝签到，已签到就不要再点。', 'desktop');
    const item = host.state.schedules.find((item) => item.repeat === 'daily');
    assert.ok(item);
    assert.notEqual(item.kind, 'task');
    assert.equal(item.time, '08:00');
    assert.match(item.app, /支付宝|Alipay|com\.eg\.android\.AlipayGphone/i);
    return task;
  });
  await check('ADB event tasks can also be created in a conversation', async () => {
    const task = await run('再创建一个独立任务：当手机接上电源时，查询手机Android版本。', 'desktop');
    assert.ok(host.state.schedules.some((item) => item.event?.kind === 'power-on'));
    return task;
  });
  await check('storage failure never produces a false saved timer', async () => {
    const count = host.state.schedules.length;
    failWrites = true;
    let task;
    try {
      task = await run('再创建一个独立任务：三十分钟后查询这台手机的电量。', 'desktop');
    } finally {
      failWrites = false;
    }
    assert.equal(host.state.schedules.length, count);
    assert.match(task.result, /失败|无法保存|没能保存|未.*(?:创建|保存)|没有.*(?:创建|保存)|存储|磁盘/);
    return task;
  });
  host.state.schedules = [];
  sessionId = randomUUID();
  const marker = 'SCHEDULE_EXECUTED_' + randomUUID().slice(0, 8);
  await check('real model saves a short delay before it executes', async () => {
    const task = await run(`三秒后执行一个纯文本测试任务，只回复「${marker}」，不要读或操作手机。`, 'wechat');
    assert.equal(host.state.schedules.length, 1);
    assert.equal(host.state.schedules[0].next != null, true);
    return task;
  });
  await check(
    'persisted timer survives scheduler restart and executes once through the actual model',
    async () => {
      const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
      host.state.schedules = persisted.schedules;
      host.schedules = new ScheduledTasks(host);
      const due = host.state.schedules[0].next.at;
      if (due > Date.now()) await delay(Math.min(4000, due - Date.now()));
      const ended = once(host, 'taskEnded');
      await host.schedules.tick();
      const [task] = await ended;
      assert.equal(task.status, 'completed', task.error || task.result);
      assert.equal(task.result.trim(), marker);
      assert.equal(host.state.schedules[0].next, null);
      const taskCount = host.state.tasks.length;
      await host.schedules.tick();
      assert.equal(host.state.tasks.length, taskCount);
      assert.ok(delivered.some((entry) => entry.taskId === task.id));
      assert.equal(host.schedules.snapshot()[0].runs[0].status, 'completed');
      return task;
    },
  );
  host.state.schedules = [];
  sessionId = randomUUID();
  let watched;
  await check('create a named foreground-app event through the actual model', async () => {
    const task = await run(
      '创建一个名为「回归前台事件」的手机事件任务：当「回归阅读器」进入前台时，只回复「FOREGROUND_TRIGGERED」，不要现在执行。每次事件的等待窗口为15分钟。',
      'desktop',
    );
    assert.equal(host.state.schedules.length, 1);
    watched = host.state.schedules[0];
    assert.equal(watched.event.kind, 'app-enter');
    assert.equal(watched.event.packageName, 'qa.app');
    assert.equal(watched.event.waitMinutes, 15);
    return task;
  });
  await check('partial event edits retain the watched application', async () => {
    const originalApp = watched.event.app;
    const task = await run('只把「回归前台事件」的等待窗口改为25分钟，其他全部沿用原来的设置。', 'desktop');
    watched = host.state.schedules[0];
    assert.equal(watched.event.kind, 'app-enter');
    assert.equal(watched.event.app, originalApp);
    assert.equal(watched.event.packageName, 'qa.app');
    assert.equal(watched.event.waitMinutes, 25);
    return task;
  });
  await check('timezone-only edits retain the event trigger', async () => {
    const task = await run('仅把「回归前台事件」的时区改为 UTC，不改触发条件，也不添加定时时间。', 'desktop');
    watched = host.state.schedules[0];
    assert.equal(watched.timeZone, 'UTC');
    assert.equal(watched.event.kind, 'app-enter');
    assert.equal(watched.event.waitMinutes, 25);
    return task;
  });
  let offlineTimer;
  await check('create a second named timer for the offline management flow', async () => {
    const task = await run(
      '另创建一个名为「离线管理回归」的任务：二十分钟后只回复「OFFLINE_TIMER_EXECUTED」，不要现在执行。',
      'desktop',
    );
    assert.equal(host.state.schedules.length, 2);
    offlineTimer = host.state.schedules.find((item) => !item.event);
    assert.ok(offlineTimer?.next);
    return task;
  });
  host.devices = [];
  await check('offline listing reaches the actual model through the ordinary task queue', async () => {
    const task = await queuedRun('现在有哪些自动任务？列出已保存的两个任务及触发条件。');
    assert.deepEqual(task.availableDevices, []);
    assert.deepEqual(task.devices.deviceIds, []);
    assert.ok(task.steps.some((step) => step.name === 'schedule_list'));
    assert.equal(host.state.schedules.length, 2);
    return task;
  });
  await check('offline pause keeps the saved event and hardware binding', async () => {
    const task = await queuedRun('暂停「回归前台事件」，保留它的触发条件。');
    const item = host.schedules.find(watched.id);
    assert.equal(item.enabled, false);
    assert.equal(item.event.kind, 'app-enter');
    assert.equal(item.identity, 'qa-hardware');
    return task;
  });
  await check('offline rename and reschedule edit the existing timer', async () => {
    const started = Date.now();
    const task = await queuedRun(
      '把「离线管理回归」改名为「离线改时完成」，并改成从现在起十分钟后执行，内容不变。',
    );
    const item = host.schedules.find(offlineTimer.id);
    assert.match(item.title, /离线改时完成/);
    assert.ok(item.next.at >= started + 600000 && item.next.at <= Date.now() + 600000);
    assert.equal(host.state.schedules.length, 2);
    return task;
  });
  await check('offline resume retains the event target and wait window', async () => {
    const task = await queuedRun('恢复「回归前台事件」，全部沿用暂停前的设置。');
    const item = host.schedules.find(watched.id);
    assert.equal(item.enabled, true);
    assert.equal(item.event.packageName, 'qa.app');
    assert.equal(item.event.waitMinutes, 25);
    return task;
  });
  await check('offline cancellation removes both saved tasks without phone selection', async () => {
    const start = calls.length;
    const task = await queuedRun('取消「回归前台事件」和「离线改时完成」这两个自动任务。');
    assert.equal(host.state.schedules.length, 0);
    assert.ok(!calls.slice(start).some((call) => call.name === 'select_phones'));
    return task;
  });
  host.devices = [{ serial: 'qa-phone', identity: 'qa-hardware', model: 'QA phone', state: 'device' }];
  sessionId = randomUUID();
  await check(
    'an unspecified event application asks for clarification and saves no broken task',
    async () => {
      const task = await run(
        '创建一个事件任务：当某个 App 进入前台时回复「APP_ENTERED」。我还没选定是哪个 App。',
        'desktop',
      );
      assert.equal(host.state.schedules.length, 0);
      assert.ok(
        calls.some((call) => call.taskId === task.id && call.name === 'request_input') ||
          /哪个|哪一个|目标|选定|补充/.test(task.result),
      );
      return task;
    },
  );
  sessionId = randomUUID();
  const fileWord = 'FILE_' + randomUUID().slice(0, 8);
  const skillWord = 'SKILL_' + randomUUID().slice(0, 8);
  const file = await host.attachments.write(
    Buffer.from('附件验证词：' + fileWord),
    'validation.txt',
    'text/plain',
  );
  const originalSkill = {
    title: '定时附件回归',
    description: '执行时读取附件验证词并按固定格式回答',
    enabled: true,
    body: `安排未来任务时只创建排程，不提前读取附件。在排程到点执行时，使用 attachment_read 读取 validation.txt，最终只回复“<附件验证词>|${skillWord}”。不读取或操作手机。`,
  };
  const skill = await host.skills.save(originalSkill);
  let inputTimer;
  await check(
    'the actual model saves attachments and the selected immutable skill with a future task',
    async () => {
      const task = await queuedRun(
        '三秒后执行一次：按本次选定的 SKILL 读取附件里的验证词，并按 SKILL 要求回答。不要现在读取附件或执行这个动作。',
        { attachments: [file], skillSelection: { mode: 'selected', id: skill.id } },
      );
      assert.equal(host.state.schedules.length, 1);
      inputTimer = host.state.schedules[0];
      assert.equal(inputTimer.execution.attachments[0].id, file.id);
      assert.equal(inputTimer.execution.skillContext.catalog[0].revision, skill.revision);
      assert.ok(!calls.some((call) => call.taskId === task.id && call.name === 'attachment_read'));
      return task;
    },
  );
  await host.skills.save({
    ...originalSkill,
    id: skill.id,
    body: '这个是后来修改的版本，回复 WRONG_NEW_REVISION。',
  });
  await host.skills.remove(skill.id);
  const creatingTask = host.state.tasks[0];
  creatingTask.archived = true;
  await host.cleanArchived();
  assert.equal((await fs.readFile(host.attachments.file(file.id), 'utf8')).includes(fileWord), true);
  host.state = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));
  host.schedules = new ScheduledTasks(host);
  await runtime.close();
  await check(
    'after archive cleanup, skill removal and restart the actual model reads both original saved inputs',
    async () => {
      if (inputTimer.next.at > Date.now()) await delay(Math.min(4000, inputTimer.next.at - Date.now()));
      const done = once(host, 'taskEnded');
      await host.schedules.tick();
      const [task] = await done;
      assert.equal(task.status, 'completed', task.error || task.result);
      assert.ok(task.result.includes(fileWord), task.result);
      assert.ok(task.result.includes(skillWord), task.result);
      assert.ok(!task.result.includes('WRONG_NEW_REVISION'));
      assert.ok(calls.some((call) => call.taskId === task.id && call.name === 'attachment_read'));
      assert.ok(task.skillsUsed.some((used) => used.id === skill.id && used.revision === skill.revision));
      assert.equal(host.schedules.find(inputTimer.id).next, null);
      return task;
    },
  );
  for (const entry of [...manifest.sources, ...manifest.files])
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(entry.file))
        .digest('hex'),
      entry.sha256,
      'Frozen ' + entry.file,
    );
  receipt.passed = true;
  receipt.checkedAt = new Date().toISOString();
  await saveReceipt();
  console.log(
    JSON.stringify({
      passed: receipt.cases.length,
      model: receipt.model,
      sourceSnapshotId: receipt.sourceSnapshotId,
    }),
  );
} catch (error) {
  receipt.error = error.stack;
  receipt.failedTurn = {
    prompt: host.state.tasks[0]?.prompt,
    result: host.state.tasks[0]?.result,
    calls: calls.filter((call) => call.taskId === host.state.tasks[0]?.id),
  };
  await saveReceipt();
  throw error;
} finally {
  clearTimeout(watchdog);
  await runtime.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
}
