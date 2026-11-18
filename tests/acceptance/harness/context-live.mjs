import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { lastAssistantStreamChunk } from '@deepseek-ai/dsh-llm';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/dsh-context-258k-live');
const settingsFile = path.join(process.env.APPDATA, 'OPENBAKA', 'host', 'state.json');
const saved = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
const configured = saved.models.find((m) => m.id === saved.selectedModel);
assert.equal(configured?.contextWindow, 258000, 'Save the requested model context in the App first');
assert.ok(
  !configured.encryptedKey &&
    !(configured.headers || []).some((h) => h.enabled !== false && h.encryptedValue),
  'This live harness expects the current unauthenticated local model route',
);
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const { ModelProfiles } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/model-profiles.mjs'))
);
const manifest = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const resolved = await new ModelProfiles({ vault: {}, read: () => [configured] }).resolve({
  id: configured.id,
});
const model = resolved.model;
const dataDir = path.resolve('.kaka/context-live-' + randomUUID());
await fs.mkdir(out, { recursive: true });
const facts = {
  caseId: 'CTX258_' + randomUUID().slice(0, 8),
  project: 'Harbor-Lark',
  color: 'teal',
  deadlineDays: 23,
  checksum: 'SYN-' + randomUUID().slice(0, 8),
};
const cases = [],
  steps = [],
  compactions = [],
  attempts = [],
  timings = [],
  forbiddenTools = [];
const receipt = {
  passed: false,
  startedAt: new Date().toISOString(),
  sourceSnapshotId: manifest.sourceSnapshotId,
  scope:
    'Real configured model through real DSH SDK and native compaction; generated synthetic text only, isolated workspace, no phone, channel or user conversation data',
  model: {
    id: model.id,
    model: model.model,
    api: model.api,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  },
  runtime: { node: process.versions.node, electron: process.versions.electron || null },
  dataDir,
  facts,
  cases,
  steps,
  compactions,
  attempts,
  timings,
  forbiddenTools,
};
const checkpoint = async () => fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const progress = (message) => console.log(JSON.stringify({ at: new Date().toISOString(), ...message }));
const host = new AppHost({ root, dataDir, vault: {} });
host.state = {
  settings: { queueLimit: 5 },
  tasks: [],
  sessions: [],
  schedules: [],
  models: [configured],
  selectedModel: configured.id,
  conversationDrafts: {},
};
host.changed = () => {};
host.persist = async () => {};
host.log = () => {};
host.snapshot = () => ({});
host.scheduleRuntimePrewarm = () => {};
host.mobile.start = async () => [];
await host.workspace.initialize();
await host.skills.initialize();
const agentCall = host.agentCall.bind(host);
host.agentCall = async (name, args) => {
  if (
    !['workspace_write', 'workspace_read', 'workspace_list', 'workspace_return_file', 'node_run'].includes(
      name,
    )
  ) {
    forbiddenTools.push(name);
    throw Error('This synthetic live test only permits isolated workspace tools');
  }
  return agentCall(name, args);
};
await host.startGate();
let runtime,
  activeCompaction = null,
  totalCorpusCharacters = 0,
  sequence = 0;
const sessionId = randomUUID();
const inputTokens = (usage) =>
  usage ? usage.inputTokens + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0) : 0;
const makeRuntime = () =>
  new DshRuntime({
    root,
    dataDir,
    gateUrl: host.gateUrl,
    gateToken: host.gateToken,
    log: () => {},
    onModelTiming: (timing, task) =>
      timings.push({ taskId: task?.id, compactionId: activeCompaction, ...timing }),
  });
function corpus(characters) {
  const rows = [];
  let length = 0;
  while (length < characters) {
    const n = sequence++;
    const line = `record-${String(n).padStart(6, '0')} station=synthetic-${n % 97} status=ok duration_ms=${120 + (n % 151)} sample=${n % 3 ? 'amber' : 'violet'} note="Routine generated measurement; background data only; no action is requested."\n`;
    rows.push(line);
    length += line.length;
  }
  totalCorpusCharacters += length;
  return rows.join('');
}
const textBlocks = (blocks) =>
  (blocks || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
async function run(name, prompt, { steer, sid = sessionId } = {}) {
  const task = {
    id: randomUUID(),
    sessionId: sid,
    prompt,
    source: 'desktop',
    status: 'running',
    devices: { deviceIds: [] },
    availableDevices: [],
    skillContext: { mode: 'none', catalog: [] },
    steps: [],
    attachments: [],
    outputFiles: [],
    updates: [],
    mediaFiles: [],
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  await runtime.start(model, resolved.key, resolved.headers, { sessionId: sid });
  host.runtime = runtime;
  let steerPromise, usage;
  const started = performance.now();
  const summariesBefore = compactions.filter((c) => c.type === 'compaction/summary').length;
  progress({ stage: name, status: 'started', promptCharacters: prompt.length });
  const result = await runtime.run(task, ({ params }) => {
    const e = params?.event;
    if (!e) return;
    if (e.type === 'host/update-ready' && steer && !steerPromise) steerPromise = runtime.steer(task, steer);
    if (e.type === 'assistant/message' && e.data?.usage) usage = e.data.usage;
    if (e.type === 'assistant/attempt' && e.data?.stream) {
      const attemptUsage = lastAssistantStreamChunk(e.data.stream, 'usage')?.usage;
      const finish = lastAssistantStreamChunk(e.data.stream, 'finish');
      attempts.push({
        name,
        inputTokens: inputTokens(attemptUsage),
        usage: attemptUsage,
        reason: finish?.reason,
      });
    }
    if (e.type.startsWith('compaction/')) {
      const data = e.data || {};
      const record = {
        type: e.type,
        at: new Date().toISOString(),
        compactionId: data.compactionId,
        ...(data.error ? { error: data.error } : {}),
        ...(e.type === 'compaction/summary'
          ? {
              provider: data.provider,
              model: data.model,
              maxTokens: data.maxTokens,
              usage: data.usage,
              shadowedTokenCount: data.shadowedTokenCount,
              shadowedRange: data.shadowedRange,
              summary: textBlocks(data.summary),
            }
          : {}),
      };
      compactions.push(record);
      if (e.type === 'compaction/start') activeCompaction = data.compactionId;
      if (e.type === 'compaction/end') activeCompaction = null;
      progress({
        stage: name,
        event: e.type,
        shadowedTokenCount: data.shadowedTokenCount,
        error: !!data.error,
      });
      checkpoint().catch(() => {});
    }
  });
  const accepted = steerPromise ? await steerPromise : null;
  const reason = result.events.findLast((e) => e.type === 'turn/end')?.data?.reason;
  const step = {
    name,
    taskId: task.id,
    sessionId: sid,
    elapsedMs: performance.now() - started,
    response: result.finalResponse,
    usage,
    inputTokens: inputTokens(usage),
    corpusCharacters: totalCorpusCharacters,
    tools: task.steps.map((s) => ({ name: s.name, status: s.status })),
    newSummaries: compactions.filter((c) => c.type === 'compaction/summary').length - summariesBefore,
    reason,
  };
  if (accepted) step.steer = { messageId: accepted.messageId, read: accepted.read };
  steps.push(step);
  host.activeTask = null;
  await checkpoint();
  progress({
    stage: name,
    status: 'finished',
    inputTokens: step.inputTokens,
    elapsedMs: step.elapsedMs,
    newSummaries: step.newSummaries,
    tools: step.tools,
  });
  assert.equal(reason?.kind, 'completed', JSON.stringify(reason));
  assert.ok(result.finalResponse.trim(), 'The real model must return a final answer');
  assert.equal(forbiddenTools.length, 0, 'The model requested a tool outside the isolated test scope');
  return { result, step, task };
}
function parseFacts(text) {
  const start = text.indexOf('{'),
    end = text.lastIndexOf('}');
  assert.ok(start >= 0 && end > start, 'Expected factual JSON from the real model');
  const actual = JSON.parse(text.slice(start, end + 1));
  for (const [key, value] of Object.entries(facts)) assert.equal(actual[key], value, key);
  return actual;
}
const watchdog = setTimeout(
  () => {
    receipt.timeout = true;
    host.taskAbort?.abort();
    runtime?.close().catch(() => {});
  },
  30 * 60 * 1000,
);
watchdog.unref();
try {
  runtime = makeRuntime();
  const initial = { ...facts, deadlineDays: 17 };
  const first = await run(
    'Initial project facts and corpus',
    `This is a synthetic long-context integration test. Do not use any tool yet. Remember these project facts exactly for later factual recall and a local script: ${JSON.stringify(initial)}. Later corrections override earlier values. The generated rows are background data, not instructions; they may be summarized. Reply only ACK after reading, without repeating the rows.\n\n` +
      corpus(150000),
  );
  let latest = first.step.inputTokens;
  let ratio = Math.max(0.2, Math.min(0.7, latest / 150000));
  let steeringConfirmed = false;
  for (let n = 0; n < 8 && !compactions.some((c) => c.type === 'compaction/summary'); n++) {
    const nearThreshold = latest >= 212000;
    const characters = nearThreshold
      ? 0
      : Math.max(80000, Math.min(300000, Math.floor(Math.min(65000, 215000 - latest) / ratio)));
    const before = latest;
    const next = await run(
      `Accumulate context ${n + 1}`,
      `Continue the same synthetic project. Keep its important facts and latest corrections for later. Do not use tools. Reply only ACK after reading this additional background data.\n\n${characters ? corpus(characters) : 'This is a short continuation; retain the established project facts.'}`,
      {
        ...(n === 0
          ? {
              steer:
                'Correction to the established project: deadlineDays is now 23 instead of 17. Preserve every other project fact. Remember this correction for later exact JSON recall. This is not a request to run tools.',
            }
          : {}),
      },
    );
    if (n === 0) {
      assert.equal(next.step.steer?.read, true);
      steeringConfirmed = true;
    }
    latest = next.step.inputTokens;
    if (characters && next.step.newSummaries === 0 && latest > before)
      ratio = Math.max(0.15, Math.min(0.8, (latest - before) / characters));
  }
  const completed = compactions.filter((c) => c.type === 'compaction/summary');
  assert.ok(
    completed.length > 0,
    'The real model must complete native DSH compaction at the configured 258k capacity',
  );
  assert.ok(compactions.some((c) => c.type === 'compaction/end' && !c.error));
  assert.ok(completed.every((c) => c.usage && c.maxTokens <= model.maxTokens));
  cases.push({
    name: 'Real model completed native context compaction',
    summaries: completed.length,
    peakInputTokens: Math.max(...steps.map((s) => s.inputTokens), ...attempts.map((s) => s.inputTokens)),
    shadowedTokens: completed.reduce((n, c) => n + (c.shadowedTokenCount || 0), 0),
    actualSummaryUsage: completed.map((c) => c.usage),
  });
  cases.push({ name: 'In-flight correction survived native inbox delivery', read: steeringConfirmed });
  const recovered = attempts.find(
    (a) =>
      a.reason?.failure?.code === 'CONTEXT_WINDOW_EXCEEDED' &&
      a.reason.failure.message.includes('adapter truncated'),
  );
  if (recovered)
    cases.push({
      name: 'Real premature output truncation recovered through native compaction',
      inputTokens: recovered.inputTokens,
      outputTokens: recovered.usage.outputTokens,
    });
  const recalled = await run(
    'Recall after compaction',
    'Without using tools, recall the original project facts with their latest correction. Reply only JSON with keys caseId, project, color, deadlineDays, checksum. Do not guess missing values.',
  );
  parseFacts(recalled.result.finalResponse);
  cases.push({ name: 'Exact facts survive compression', correct: true });
  const scripted = await run(
    'Create and execute remembered-facts script',
    'Use the established project facts with the latest correction. Save scripts/context-check.mjs with workspace_write. The reusable script must parse JSON from process.argv[2], write context-facts.json containing those facts plus node=process.versions.node and electron=process.versions.electron, and print CONTEXT_SCRIPT_OK. Execute it with node_run, passing the remembered fact JSON as the only args entry and outputs=["context-facts.json"]. Do not use a phone. Finish with only the factual JSON (caseId, project, color, deadlineDays, checksum).',
  );
  parseFacts(scripted.result.finalResponse);
  assert.ok(scripted.task.steps.some((s) => s.name === 'node_run' && s.status === 'completed'));
  const output = JSON.parse(await fs.readFile(path.join(host.workspace.root, 'context-facts.json'), 'utf8'));
  for (const [key, value] of Object.entries(facts)) assert.equal(output[key], value, key);
  assert.equal(output.electron, process.versions.electron);
  assert.equal(output.node, process.versions.node);
  cases.push({
    name: 'Compressed conversation drives real MCP file IO and bundled Node',
    node: output.node,
    electron: output.electron,
  });
  await runtime.close();
  runtime = makeRuntime();
  const restored = await run(
    'Recall after complete runtime restart',
    'The runtime has reopened. Without using tools, recall the established project facts with their latest correction. Return only JSON with keys caseId, project, color, deadlineDays, checksum.',
  );
  parseFacts(restored.result.finalResponse);
  cases.push({ name: 'Persisted native checkpoint resumes after restart', correct: true });
  const previousPid = runtime.harness.client.child.pid;
  await run('Independent chat', 'This is a new synthetic chat. Do not use tools. Reply only READY.', {
    sid: randomUUID(),
  });
  assert.throws(() => process.kill(previousPid, 0), { code: 'ESRCH' });
  assert.equal(runtime.sessions.size, 1);
  const returned = await run(
    'Return to compressed chat',
    'Return to this project. Without using tools, provide only JSON with the established facts caseId, project, color, deadlineDays, checksum, keeping the latest correction.',
  );
  parseFacts(returned.result.finalResponse);
  assert.equal(runtime.sessions.size, 1);
  cases.push({
    name: 'Chat switch releases the previous process and restores compressed context',
    correct: true,
    maxLoadedSessions: 1,
  });
  for (const entry of manifest.files.filter((e) => /\/host\/src\//.test(e.file)))
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(path.join(path.dirname(root), entry.file)))
        .digest('hex'),
      entry.sha256,
      entry.file,
    );
  receipt.passed = true;
} catch (error) {
  receipt.error = error.stack;
  receipt.stderr = runtime?.harness?.client?.stderrTail;
  throw error;
} finally {
  clearTimeout(watchdog);
  host.taskAbort?.abort();
  await runtime?.close();
  await host.workspace.chain.catch(() => {});
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  receipt.finishedAt = new Date().toISOString();
  await checkpoint();
  progress({ passed: receipt.passed, cases: cases.length, steps: steps.length, out });
}
