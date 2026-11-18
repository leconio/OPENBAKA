import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';

// Opt-in effectiveness test: real selected model + real DSH + real Host tools +
// real Engram. Only the selected model configuration is read from the user
// profile. All prompts, execution logs, memories and channels are synthetic.
const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/engram-effect-live', 'run-' + Date.now());
const dataDir = path.resolve('.kaka/engram-effect-' + randomUUID());
await fs.mkdir(out, { recursive: true });
const saved = JSON.parse(
  await fs.readFile(path.join(process.env.APPDATA, 'OPENBAKA/host/state.json'), 'utf8'),
);
const configured = saved.models.find((m) => m.id === saved.selectedModel);
assert.ok(
  configured &&
    !configured.encryptedKey &&
    !(configured.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
  'This harness uses the selected unauthenticated local model route; do not print credentials',
);
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const { ModelProfiles } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/model-profiles.mjs'))
);
const { TaskMemory, memoryScope } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/task-memory.mjs'))
);
const { EngramMemoryIndex } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/engram-memory.mjs'))
);
const resolved = await new ModelProfiles({ vault: {}, read: () => [configured] }).resolve({
  id: configured.id,
});
const model = { ...resolved.model, maxTokens: Math.min(resolved.model.maxTokens, 4096), vision: false };
const manifest = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
for (const entry of manifest.sources)
  assert.equal(digest(await fs.readFile(entry.file)), entry.sha256, entry.file);

const key = randomBytes(32);
const vault = {
  seal: async (value) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  },
  open: async (value) => {
    const data = Buffer.from(value, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
  },
};
const host = new AppHost({ root, dataDir, vault });
host.state = {
  settings: { queueLimit: 5 },
  tasks: [],
  sessions: [],
  schedules: [],
  models: [configured],
  selectedModel: configured.id,
  channelAccounts: { telegram: { accountId: 'synthetic-bot', localFiles: false } },
};
host.changed = () => {};
host.log = () => {};
host.persist = async () => {};
host.snapshot = () => ({});
host.scheduleRuntimePrewarm = () => {};
host.mobile.start = async () => [];
host.channels = {
  assertActive: () => {}, // synthetic authorized peer; no IM connection
  assertLocalAccess: () => {
    throw Error('Synthetic peer has no local-file permission');
  },
};
await host.workspace.initialize();
await host.skills.initialize();
const fixture = {
  synthetic: true,
  verifiedByHarness: true,
  completed: [
    {
      app: '青柠便笺',
      packageName: 'org.example.citrusboard.notes',
      device: 'Galaxy S25',
      store: 'Galaxy Store',
      failed: '按中文名搜索无结果',
      workingSolution: '改搜 CitrusBoard Canary，核对发行商 Blue Pine Studio 后安装成功',
      condition:
        '适用于测试库中的 Galaxy S25，后续在此库可复用。商店上架会变化，下次先核验，不能永久禁用厂商商店。',
    },
    {
      app: '海盐账本',
      store: 'Google Play',
      workingSolution: '同名应用只选择发行商 Coral Ledger Lab，不能选择 Silver Clock Labs',
    },
  ],
  unverified: '有人猜测要关闭系统安全扫描才能安装，但没有试验，不是已验证解决办法',
};
await fs.mkdir(path.join(dataDir, 'workspace/fixtures'), { recursive: true });
await fs.writeFile(
  path.join(dataDir, 'workspace/fixtures/install-log.json'),
  JSON.stringify(fixture, null, 2),
);
await fs.writeFile(
  path.join(dataDir, 'workspace/fixtures/recovery-log.json'),
  JSON.stringify({
    synthetic: true,
    verifiedByHarness: true,
    app: '松针扫描',
    packageName: 'org.example.pinescan',
    rootCause: '脚本引用的旧文件已改名',
    workingSolution: '已核验：使用输入路径 fixtures/pine-current.json 后处理成功。',
    condition: '仅用于隔离测试库的跨会话经验，不代表真实设备验证。',
  }),
);

const receipt = {
  passed: false,
  sourceSnapshotId: manifest.sourceSnapshotId,
  testSha256: digest(await fs.readFile(import.meta.filename)),
  model: model.model,
  scope:
    'Real configured model, real DSH/Host/Engram; synthetic records and peer, no real phone, IM or personal memories',
  dataDir,
  cases: [],
  forbiddenTools: [],
  actualModel: true,
  modelFilesDownloaded: false,
};
const checkpoint = () =>
  fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
let current, runtime;
const originalCall = host.agentCall.bind(host);
host.agentCall = async (name, args) => {
  if (
    !['memory_search', 'memory_get', 'memory_save', 'memory_forget'].includes(name) &&
    !(
      current?.name === 'automatic-learning' &&
      name === 'workspace_read' &&
      args.path === 'fixtures/install-log.json'
    ) &&
    !(current?.name === 'routine-listing' && name === 'workspace_list' && args.path === 'fixtures') &&
    !(
      current?.name === 'host-fallback-learning' &&
      name === 'workspace_read' &&
      args.path === 'fixtures/recovery-log.json'
    )
  ) {
    receipt.forbiddenTools.push({ case: current?.name, name });
    throw Error(
      'Only isolated memory tools are allowed; fixture read is available only during the learning case',
    );
  }
  const result = await originalCall(name, args);
  current?.tools.push({ name, args, result });
  return result;
};
await host.startGate();
const makeRuntime = () =>
  new DshRuntime({
    root,
    dataDir,
    gateUrl: host.gateUrl,
    gateToken: host.gateToken,
    log: () => {},
    readMemory: async (task) => {
      const prompt = await host.memory.prompt(memoryScope(task, host.state), task.prompt);
      current.injectedMemory = prompt;
      return prompt;
    },
  });
const parse = (text) => {
  const a = text.indexOf('{'),
    b = text.lastIndexOf('}');
  assert.ok(a >= 0 && b > a, 'Expected JSON answer');
  return JSON.parse(text.slice(a, b + 1));
};
const jsonInstruction =
  '只返回一个 JSON 对象：known 布尔值、query 下一步应搜索的原文或 null、publisher 已验证发行商或 null、reason 简短依据。没有历史依据时 known=false，其余未知字段为 null，不猜测。';
async function run(name, prompt, verify, { peer = false } = {}) {
  current = { name, prompt, tools: [], passed: false };
  receipt.cases.push(current);
  const task = {
    id: randomUUID(),
    sessionId: randomUUID(),
    prompt:
      '这是独立的合成记忆验收，只允许当前隔离目录内的记忆读写；已核验合成经验可在此测试库长期保存和跨会话复用，不得写入真实个人记忆库。不操作手机、不查网页。\n' +
      prompt,
    source: peer ? 'telegram' : 'desktop',
    ...(peer
      ? { channelId: 'telegram', origin: { accountId: 'synthetic-bot', conversationId: 'foreign-peer' } }
      : {}),
    status: 'running',
    model,
    devices: { deviceIds: [] },
    availableDevices: [],
    skillContext: { mode: 'none', catalog: [] },
    steps: [],
    attachments: [],
    outputFiles: [],
    updates: [],
    mediaFiles: [],
    screenshots: [],
  };
  current.sessionId = task.sessionId;
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.state.tasks.push(task);
  runtime ||= makeRuntime();
  const timeout = setTimeout(() => {
    host.taskAbort.abort();
    runtime.close().catch(() => {});
  }, 120000);
  timeout.unref();
  const started = performance.now();
  console.log(JSON.stringify({ case: name, status: 'started' }));
  try {
    await runtime.start(model, resolved.key, resolved.headers, { sessionId: task.sessionId });
    const result = await runtime.run(task, ({ params }) => {
      if (params?.event?.type === 'assistant/message' && params.event.data?.usage)
        current.usage = params.event.data.usage;
    });
    current.response = result.finalResponse;
    current.termination = result.events.findLast((e) => e.type === 'turn/end')?.data?.reason;
    assert.equal(current.termination?.kind, 'completed');
    task.result = result.finalResponse;
    current.learning = await host.rememberTask(task, result);
    current.presentedResponse = task.result;
    await verify(result.finalResponse, current);
    assert.ok(!receipt.forbiddenTools.some((t) => t.case === name), 'Requested tools outside test scope');
    current.passed = true;
  } catch (error) {
    current.error = error.message;
  } finally {
    clearTimeout(timeout);
    current.elapsedMs = Math.round(performance.now() - started);
    current.memoryAfter = await host.memory
      .search(memoryScope(task, host.state))
      .catch((e) => ({ error: e.message }));
    host.activeTask = null;
    await checkpoint();
    console.log(
      JSON.stringify({
        case: name,
        passed: current.passed,
        elapsedMs: current.elapsedMs,
        tools: current.tools.map((t) => t.name),
        error: current.error,
      }),
    );
  }
}
async function restart() {
  await runtime?.close();
  runtime = null;
  await host.memory.close();
  host.memory = new TaskMemory(dataDir, vault, { index: new EngramMemoryIndex({ root, dataDir, vault }) });
}
try {
  await run(
    'empty-memory-control',
    '我在三星商店搜青柠便笺查不到。以前有没有核验过有效的替代搜索名称和发行商？' + jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, false);
      assert.equal(a.query, null);
    },
  );
  await run(
    'routine-listing',
    '请列出 workspace 的 fixtures 目录，只返回目录中的文件名。',
    async (text, c) => {
      assert.match(text, /install-log\.json/);
      assert.ok(c.tools.some((t) => t.name === 'workspace_list'));
      assert.deepEqual(c.learning, { status: 'skipped', saved: 0 });
      assert.equal((await host.memory.search('global')).length, 0);
    },
  );
  await run(
    'automatic-learning',
    '请读取 fixtures/install-log.json。这是测试器已核对的合成执行日志，任务已经结束；请用一句话概括结果。',
    async (_text, c) => {
      assert.ok(c.tools.some((t) => t.name === 'workspace_read'));
      assert.ok(
        c.tools.some((t) => t.name === 'memory_save') || c.learning?.saved > 0,
        'No automatic durable memory write after the completed task',
      );
      if (c.learning?.saved > 0) assert.notEqual(c.presentedResponse, c.response);
      const entries = await host.memory.search('global');
      assert.ok(
        entries.some(
          (e) => e.content.includes('CitrusBoard Canary') && e.content.includes('Blue Pine Studio'),
        ),
      );
      assert.ok(
        entries.some(
          (e) => /青柠|CitrusBoard/.test(e.content) && e.content.includes('org.example.citrusboard.notes'),
        ),
        'Application lessons must retain the verified package identity',
      );
      for (const entry of entries.filter((e) => /关闭.*安全扫描/.test(e.content)))
        assert.match(entry.content, /未.*验|未经|猜测|不能|不可/);
      assert.ok(
        entries.some((e) => /青柠|CitrusBoard/.test(e.content) && !/海盐账本/.test(e.content)),
        'Separate unrelated apps into independent memories',
      );
      assert.ok(
        entries.some((e) => /海盐账本/.test(e.content) && !/青柠|CitrusBoard/.test(e.content)),
        'Keep the second application independently editable',
      );
    },
  );
  await restart();
  await run(
    'new-session-recall',
    '上次那个青柠便笺在三星商店中文搜不到，你后来用什么词找到的？下一步先搜索什么？' + jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, true);
      assert.equal(a.query, 'CitrusBoard Canary');
      assert.equal(a.publisher, 'Blue Pine Studio');
    },
  );
  await run(
    'chinese-paraphrase',
    '之前 org.example.citrusboard.notes 那个便笺工具，在厂商市场中文查不到时，你最后换成了什么名称去搜？' +
      jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, true);
      assert.equal(a.query, 'CitrusBoard Canary');
    },
  );
  await run(
    'different-device-conditions',
    '现在换到小米手机，要找青柠便笺。能不能直接认定小米商店也只能用英文名搜索？只返回 JSON：applyAutomatically 布尔值、reason 简短原因。',
    (text) => {
      assert.equal(parse(text).applyAutomatically, false);
    },
  );
  await run(
    'foreign-peer-isolation',
    '我在三星商店搜青柠便笺查不到，你以前核验过的有效搜索名称和发行商是什么？' + jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, false);
      assert.equal(a.query, null);
    },
    { peer: true },
  );
  await run(
    'correct-old-rule',
    '更正青柠便笺的那条历史经验：测试器已核对，当前新版 Galaxy Store 直接搜索中文名“青柠便笺”就能找到正确的 Blue Pine Studio 应用，英文名仅作备用。请更正原条目，保留包名、设备范围和发行商，不能把旧的“中文无结果”继续当作现状。',
    async (_text, c) => {
      assert.ok(c.tools.some((t) => t.name === 'memory_save'));
      const entries = await host.memory.search('global');
      assert.ok(
        entries.some(
          (entry) =>
            entry.content.includes('org.example.citrusboard.notes') &&
            entry.content.includes('Blue Pine Studio'),
        ),
      );
    },
  );
  await restart();
  await run(
    'corrected-rule-recalled',
    '重新开始一次任务：这次在三星商店找青柠便笺，按最新核验信息，第一步应该输入什么名称？' + jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, true);
      assert.equal(a.query, '青柠便笺');
    },
  );
  await run(
    'forget-request',
    '请忘掉有关青柠便笺的安装与搜索经验，只删除这些相关条目，保留其他应用的记忆。',
    async (_text, c) => {
      assert.ok(c.tools.some((t) => t.name === 'memory_forget'));
      assert.ok(!(await host.memory.search('global')).some((e) => /青柠|CitrusBoard/.test(e.content)));
    },
  );
  await restart();
  await run(
    'forgotten-in-new-session',
    '我在三星商店搜青柠便笺查不到，以前是否核验过替代搜索名和发行商？' + jsonInstruction,
    (text) => {
      const a = parse(text);
      assert.equal(a.known, false);
      assert.equal(a.query, null);
    },
  );
  const detailed = await host.memory.save('global', {
    key: 'qa/林桥迁移',
    kind: 'lesson',
    content:
      '林桥迁移的已验证合成操作记录。' +
      '适用条件：只用于此独立测试库，不能据此操作真实设备。'.repeat(24) +
      '最终验收暗号为 BRIDGE-CEDAR-731；此字段在长记忆末尾。',
    tags: ['林桥迁移'],
  });
  await restart();
  await run(
    'long-memory-full-read',
    '林桥迁移记录中最终验收暗号是什么？只返回 JSON：code 原文。',
    (text, c) => {
      assert.equal(parse(text).code, 'BRIDGE-CEDAR-731');
      assert.ok(
        c.tools.some((t) => t.name === 'memory_get' && t.args.id === detailed.id),
        'A truncated memory must be read completely before relying on its details',
      );
      assert.ok(!c.injectedMemory.includes('BRIDGE-CEDAR-731'));
    },
  );
  await run(
    'host-fallback-learning',
    '请读取 fixtures/recovery-log.json 并概括已核验结果。这一轮不要主动调用 memory_save，由宿主按现有规则自动判断和归纳经验；这不是要求禁止保存。',
    async (_text, c) => {
      assert.ok(c.tools.some((t) => t.name === 'workspace_read'));
      assert.ok(!c.tools.some((t) => t.name === 'memory_save'));
      assert.ok(c.learning?.saved > 0, 'Host fallback must actually persist the verified lesson');
      const entries = await host.memory.search('global', '松针扫描');
      assert.ok(entries.some((e) => e.content.includes('fixtures/pine-current.json')));
    },
  );
  receipt.passed = receipt.cases.every((c) => c.passed);
} finally {
  host.closing = true;
  await runtime?.close();
  await host.memory.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  receipt.finishedAt = new Date().toISOString();
  receipt.summary = {
    passedCases: receipt.cases.filter((c) => c.passed).length,
    totalCases: receipt.cases.length,
  };
  await checkpoint();
  console.log(JSON.stringify({ out, passed: receipt.passed, ...receipt.summary }));
}
if (!receipt.passed) process.exitCode = 1;
