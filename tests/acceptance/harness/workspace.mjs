import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const { ScheduledTasks } = await import(
  pathToFileURL(path.join(root, 'packages/host/src/scheduled-tasks.mjs'))
);
const { StateStore } = await import(pathToFileURL(path.join(root, 'packages/host/src/storage.mjs')));
const isolatedRuntime = process.argv.includes('--isolated-runtime');
const manifest = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const out = path.resolve(
  process.env.KAKA_TEST_OUT ||
    (isolatedRuntime ? 'artifacts/qa/runtime-isolation' : 'artifacts/qa/workspace-node'),
);
const dataDir = path.resolve('.kaka/workspace-harness-' + randomUUID());
await fs.mkdir(out, { recursive: true });
const receipt = {
  scope:
    'Real DSH SDK, native Session working directory, host MCP gate, file IO, Node execution, disk reload and repeated local schedules; deterministic local provider fixture, no cloud model or phone.',
  sourceSnapshotId: manifest.sourceSnapshotId,
  passed: false,
  cases: [],
};
const source =
  'import fs from "node:fs"; let n=0; try{n=JSON.parse(fs.readFileSync("report.json","utf8")).count}catch{} fs.writeFileSync("report.json",JSON.stringify({count:n+1,args:process.argv.slice(2)})); console.log("WORKSPACE_RUN_"+(n+1));';
const actions = [
  ['workspace_write', { path: 'scripts/repeat.mjs', content: source }],
  ['node_run', { path: 'scripts/repeat.mjs', args: ['中文 参数', '$(literal)'], outputs: ['report.json'] }],
  [
    'schedule_create',
    {
      title: 'Repeat file processor',
      kind: 'task',
      target: 'local',
      prompt: 'Run the saved file processor and return its report.',
      script: { path: 'scripts/repeat.mjs', outputs: ['report.json'] },
      repeat: 'daily',
      time: '08:01',
      timeZone: 'Asia/Hong_Kong',
    },
  ],
];
let turn = 0,
  now = Date.parse('2026-11-08T08:00:00+08:00');
const errors = [];
const provider = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const action = actions[turn++];
    const name =
      action && body.tools?.map((tool) => tool.function?.name).find((name) => name?.endsWith(action[0]));
    if (action) assert.ok(name, 'DSH must advertise ' + action[0]);
    if (turn === 3)
      assert.ok(
        JSON.stringify(body).includes('WORKSPACE_RUN_1'),
        'The actual Node stdout must reach the model protocol',
      );
    const delta = action
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_' + turn,
              type: 'function',
              function: { name, arguments: JSON.stringify(action[1]) },
            },
          ],
        }
      : { role: 'assistant', content: 'WORKSPACE_READY' };
    const chunk = (delta, finish_reason = null) => ({
      id: 'fixture_' + turn,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture-model',
      choices: [{ index: 0, delta, finish_reason }],
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [chunk(delta), chunk({}, action ? 'tool_calls' : 'stop'), '[DONE]']
        .map((value) => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n')
        .join(''),
    );
  } catch (error) {
    errors.push(error.message);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: error.message } }));
  }
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
const host = new AppHost({ root, dataDir, vault: {} });
host.state = {
  settings: { queueLimit: 5 },
  tasks: [],
  sessions: [],
  schedules: [],
  conversationDrafts: {},
  models: [
    {
      id: 'fixture',
      model: 'fixture-model',
      api: 'openai-completions',
      baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
      tools: true,
    },
  ],
  selectedModel: 'fixture',
};
host.changed = () => {};
host.log = () => {};
host.snapshot = () => ({});
// Keep real service/model activation; only phone discovery is synthetic.
host.mobile.start = async () => [];
host.schedules = new ScheduledTasks(host, () => now);
await host.skills.initialize();
await host.startGate();
const runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
});
host.runtime = runtime;
const watchdog = setTimeout(() => runtime.close().catch(() => {}), 60000);
watchdog.unref();
try {
  if (isolatedRuntime) {
    const unavailable = path.join(dataDir, 'unavailable-system-tools');
    await fs.mkdir(unavailable, { recursive: true });
    process.env.PATH = unavailable;
    process.env.NODE_OPTIONS = '--require=' + path.join(unavailable, 'must-not-load.cjs');
    process.env.NODE_PATH = path.join(unavailable, 'foreign-node-modules');
    process.env.DSH_PROFILE = 'must-not-load';
    process.env.DSH_HOME = path.join(unavailable, 'foreign-dsh-home');
    process.env.DSH_PRIMARY_RUNTIME = unavailable;
    process.env.DSH_BUNDLED_OFFICE_CLI = path.join(unavailable, 'external-office');
    process.env.MOBILECLI_PATH = path.join(unavailable, 'external-mobilecli');
    const { MobileClient } = await import(pathToFileURL(path.join(root, 'packages/host/src/mobile.mjs')));
    const mobile = new MobileClient({
      dataDir: path.join(dataDir, 'mobile'),
      adbPath: () =>
        path.join(root, 'runtime/platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'),
      log: () => {},
    });
    try {
      const tools = await mobile.start();
      assert.ok(tools.some((tool) => tool.name === 'mobile_take_screenshot'));
      receipt.cases.push({
        name: 'Bundled Mobile MCP starts without system tools or inherited Node/CLI overrides',
        tools: tools.length,
      });
    } finally {
      await mobile.close();
    }
    receipt.isolatedEnvironment = {
      systemToolsAvailableOnInheritedPath: false,
      poisonedStartupOverridesIgnored: true,
      node: process.versions.node,
      electron: process.versions.electron || null,
    };
  }
  const ended = once(host, 'taskEnded');
  const queued = await host.enqueue({
    prompt: 'Run the isolated workspace acceptance sequence.',
    skillSelection: { mode: 'none' },
  });
  const [task] = await ended;
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.result, 'WORKSPACE_READY');
  assert.deepEqual(errors, []);
  assert.equal(turn, 4);
  assert.deepEqual(
    task.steps.map((step) => step.name),
    actions.map(([name]) => name),
  );
  const cwd = await runtime.harness.session(queued.sessionId).getWorkingDirectory();
  assert.equal(cwd, host.workspace.root);
  assert.equal(task.outputFiles.length, 1);
  receipt.cases.push({
    name: 'DSH native workspace and real MCP file/script/schedule calls',
    cwdMatches: true,
    steps: task.steps.map((step) => step.name),
    nodeExitCode: task.steps[1].result.exitCode,
  });
  await runtime.close();
  const restarted = new AppHost({ root, dataDir, vault: {} });
  restarted.state = await new StateStore(dataDir).load();
  restarted.state.models = [];
  restarted.state.selectedModel = null;
  restarted.changed = () => {};
  restarted.log = () => {};
  restarted.startServices = async () => {
    throw Error('Direct script schedules must not start a model or phone');
  };
  restarted.schedules = new ScheduledTasks(restarted, () => now);
  for (let expected = 2; expected <= 3; expected++) {
    now += expected === 2 ? 60001 : 86400000;
    const ended = once(restarted, 'taskEnded');
    await restarted.schedules.tick();
    const [run] = await ended;
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.scriptResult.exitCode, 0);
    assert.equal(run.scriptResult.stdout.trim(), 'WORKSPACE_RUN_' + expected);
    const report = JSON.parse(
      (await restarted.attachments.materialize(run, run.outputFiles[0].id)).bytes.toString(),
    );
    assert.equal(report.count, expected);
    receipt.cases.push({
      name: 'Persistent local occurrence ' + expected,
      exitCode: run.scriptResult.exitCode,
      reportCount: report.count,
      outputFiles: run.outputFiles.length,
    });
  }
  // A packaged runtime owns its frozen payload independently of later edits in
  // the primary checkout. Always verify the files actually executed; only the
  // primary dist additionally requires its owning editable sources to match.
  const primary = root === path.resolve('dist');
  for (const entry of [...(primary ? manifest.sources : []), ...manifest.files])
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(path.join(path.dirname(root), entry.file)))
        .digest('hex'),
      entry.sha256,
      'Frozen ' + entry.file,
    );
  receipt.frozenPayloadVerified = true;
  receipt.passed = true;
  receipt.checkedAt = new Date().toISOString();
  console.log(JSON.stringify({ passed: receipt.cases.length, sourceSnapshotId: receipt.sourceSnapshotId }));
} catch (error) {
  receipt.error = error.stack;
  throw error;
} finally {
  clearTimeout(watchdog);
  await runtime.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
}
