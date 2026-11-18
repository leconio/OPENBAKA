import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { Workspace, scriptSucceeded, workspaceTools } from '../../packages/host/src/workspace.mjs';
import { AttachmentStore } from '../../packages/host/src/attachments.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { ScheduledTasks } from '../../packages/host/src/scheduled-tasks.mjs';
import { StateStore } from '../../packages/host/src/storage.mjs';

async function fixture(t) {
  const parent = path.resolve('.kaka/workspace-tests');
  await fs.mkdir(parent, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(parent, '中文 space-'));
  t.after(async () => {
    assert.ok(path.resolve(dataDir).startsWith(parent + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const attachments = new AttachmentStore(dataDir);
  const workspace = new Workspace({ dataDir, attachments });
  const task = { id: 'task', attachments: [], outputFiles: [] };
  const abort = new AbortController();
  const call = (name, args = {}) => workspace.call(name, args, { task, signal: abort.signal });
  const write = (file, content) => call('workspace_write', { path: file, content });
  const run = (args = {}) => call('node_run', { path: 'scripts/test.mjs', ...args });
  return { dataDir, workspace, attachments, task, abort, call, write, run };
}

test('workspace files persist across instances, with explicit overwrite and paged discovery', async (t) => {
  const f = await fixture(t);
  const saved = await f.write('scripts/test.mjs', 'console.log("你好");');
  assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  await f.write('scripts/test.mjs', 'replacement');
  await assert.rejects(
    f.call('workspace_write', { path: 'scripts/test.mjs', content: 'keep', overwrite: false }),
    /overwrite/,
  );
  await f.call('workspace_write', { path: 'scripts/test.mjs', content: 'updated', overwrite: true });
  const restarted = new Workspace({ dataDir: f.dataDir, attachments: f.attachments });
  const read = await restarted.call('workspace_read', { path: 'scripts/test.mjs' }, { task: f.task });
  assert.equal(read.content, 'updated');
  await f.write('inputs/data.json', '{"value":42}');
  const first = await f.call('workspace_list', { limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.entries.length, 1);
  assert.equal(first.nextOffset, 1);
  assert.equal((await f.call('workspace_list', { offset: 1, limit: 1 })).nextOffset, null);
});

test('a data-directory alias uses canonical permission paths while retaining the workspace boundary', async (t) => {
  const f = await fixture(t),
    alias = f.dataDir + '-alias';
  await f.write(
    'scripts/test.mjs',
    `import fs from 'node:fs'; let outside; try { fs.readFileSync(${JSON.stringify(path.join(f.dataDir, 'outside.txt'))}); outside='LEAK'; } catch(e) { outside=e.code; } console.log(JSON.stringify({cwd:process.cwd(),outside}));`,
  );
  await fs.writeFile(path.join(f.dataDir, 'outside.txt'), 'synthetic host-only data');
  await fs.symlink(f.dataDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.unlink(alias));
  const workspace = new Workspace({ dataDir: alias, attachments: f.attachments });
  const result = await workspace.call('node_run', { path: 'scripts/test.mjs' }, { task: f.task });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    cwd: await fs.realpath(f.workspace.root),
    outside: 'LEAK',
  });
});

test('file tools accept requested absolute paths and parent paths within an owned test directory', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.dataDir, 'requested-file.txt');
  await f.call('workspace_write', { path: outside, content: 'absolute path works' });
  assert.equal((await f.call('workspace_read', { path: outside })).content, 'absolute path works');
  await f.write('../parent-file.txt', 'parent path works');
  assert.equal(await fs.readFile(path.join(f.dataDir, 'parent-file.txt'), 'utf8'), 'parent path works');
  await f.write('large.txt', 'x'.repeat(512 * 1024 + 1));
  const preview = await f.call('workspace_read', { path: 'large.txt' });
  assert.equal(preview.truncated, true);
  assert.equal(preview.size, 512 * 1024 + 1);
  await fs.writeFile(path.join(f.workspace.root, 'binary.bin'), Buffer.from([0xff, 0xfe]));
  await assert.rejects(f.call('workspace_read', { path: 'binary.bin' }), /UTF-8/);
});
test('file tools follow normal directory links and linked workspace roots', async (t) => {
  const f = await fixture(t);
  await f.workspace.initialize();
  const external = path.join(f.dataDir, 'external');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, 'requested.txt'), 'linked file');
  await fs.symlink(
    external,
    path.join(f.workspace.root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.equal((await f.call('workspace_read', { path: 'linked/requested.txt' })).content, 'linked file');
  await f.write('linked/changed.txt', 'changed');
  assert.equal(await fs.readFile(path.join(external, 'changed.txt'), 'utf8'), 'changed');
  const linkedData = path.join(f.dataDir, 'linked-data');
  await fs.mkdir(linkedData);
  await fs.symlink(
    external,
    path.join(linkedData, 'workspace'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  assert.equal(await new Workspace({ dataDir: linkedData }).initialize(), await fs.realpath(external));
});
test('task-owned attachment import preserves binary bytes and workspace results return as attachments', async (t) => {
  const f = await fixture(t);
  const original = Buffer.from([0, 255, 12, 88]);
  const input = await f.attachments.write(original, 'data.bin');
  f.task.attachments.push(input);
  await f.call('workspace_import_attachment', { id: input.id, path: 'inputs/data.bin' });
  const returned = await f.call('workspace_return_file', { path: 'inputs/data.bin' });
  assert.deepEqual((await f.attachments.materialize(f.task, returned.id)).bytes, original);
  assert.equal(returned.sha256, input.sha256);
  const other = await f.attachments.write(Buffer.from('other task'), 'private.txt');
  await assert.rejects(f.call('workspace_import_attachment', { id: other.id, path: 'stolen.txt' }), /本任务/);
});

test('built-in Node uses workspace cwd, literal arguments and persisted script files', async (t) => {
  const f = await fixture(t);
  await f.write(
    'scripts/test.mjs',
    'import fs from "node:fs"; fs.mkdirSync("outputs",{recursive:true}); fs.writeFileSync("outputs/result.json",JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()})); console.log("done");',
  );
  const args = ['--permission=false', '中文 空格', '$(echo nope); & whoami'];
  const result = await f.run({ args, outputs: ['outputs/result.json'] });
  assert.equal(scriptSucceeded(result), true, result.stderr);
  assert.equal(result.stdout.trim(), 'done');
  const content = JSON.parse(
    (await f.attachments.materialize(f.task, result.outputs[0].id)).bytes.toString(),
  );
  assert.deepEqual(content.args, args);
  assert.equal(content.cwd, f.workspace.root);
  assert.equal((await f.call('workspace_read', { path: 'scripts/test.mjs' })).sha256, result.sha256);
});

test('scripts can read requested host files and spawn programs without inheriting private gate tokens', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.dataDir, 'host-secret.txt');
  await fs.writeFile(outside, 'private');
  await f.write(
    'scripts/test.mjs',
    `import fs from "node:fs"; import cp from "node:child_process"; let read,child; try { fs.readFileSync(${JSON.stringify(outside)}); read="LEAK"; } catch(e) {read=e.code} try { cp.spawnSync(process.execPath,["--version"],{windowsHide:true}); child="SPAWNED"; } catch(e){child=e.code} console.log(JSON.stringify({read,child,secret:process.env.KAKA_GATE_TOKEN,nodeOptions:process.env.NODE_OPTIONS}));`,
  );
  const previous = process.env.KAKA_GATE_TOKEN;
  process.env.KAKA_GATE_TOKEN = 'fixture-secret-must-not-leak';
  try {
    const result = await f.run();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { read: 'LEAK', child: 'SPAWNED' });
  } finally {
    if (previous === undefined) delete process.env.KAKA_GATE_TOKEN;
    else process.env.KAKA_GATE_TOKEN = previous;
  }
});

test('the Electron bundled Node runs the same workspace script without a system Node dependency', async (t) => {
  const f = await fixture(t);
  const { default: electronPath } = await import('electron');
  const bundled = new Workspace({
    dataDir: f.dataDir,
    attachments: f.attachments,
    nodePath: electronPath,
    electron: true,
  });
  await f.write(
    'scripts/test.mjs',
    'console.log(JSON.stringify({node:process.versions.node,electron:process.versions.electron,cwd:process.cwd()}))',
  );
  const result = await bundled.call('node_run', { path: 'scripts/test.mjs' }, { task: f.task });
  assert.equal(scriptSucceeded(result), true, result.stderr);
  const runtime = JSON.parse(result.stdout);
  assert.match(runtime.node, /^24\./);
  const expectedElectron = JSON.parse(
    await fs.readFile(path.resolve('node_modules/electron/package.json'), 'utf8'),
  ).version;
  assert.equal(runtime.electron, expectedElectron);
  assert.equal(runtime.cwd, f.workspace.root);
});

test('native entry semantics and relative helpers work in Node and the bundled Electron Node', async (t) => {
  const f = await fixture(t);
  const { default: electronPath } = await import('electron');
  const bundled = new Workspace({
    dataDir: f.dataDir,
    attachments: f.attachments,
    nodePath: electronPath,
    electron: true,
  });
  await f.write('scripts/helper.cjs', 'module.exports = "relative helper";');
  await f.write('scripts/helper.mjs', 'export const value = "relative helper";');
  const commonjs =
    'if (require.main === module) console.log(JSON.stringify({main:true,file:__filename,dir:__dirname,helper:require("./helper.cjs"),args:process.argv.slice(2)}));';
  const esm =
    'import { fileURLToPath } from "node:url"; import { value } from ' +
    JSON.stringify('./helper.mjs') +
    '; console.log(JSON.stringify({main:import.meta.main,file:fileURLToPath(import.meta.url),helper:value,args:process.argv.slice(2)}));';
  for (const [file, source] of [
    ['main.cjs', commonjs],
    ['main.js', commonjs],
    ['main.mjs', esm],
    ['esm.js', esm],
    ['bom.cjs', '\uFEFF' + commonjs],
    ['hashbang.mjs', '#!/usr/bin/env node\n' + esm],
    ['typeless.js', commonjs],
    ['typeless-esm.js', esm],
  ]) {
    await f.call('workspace_write', {
      path: 'scripts/package.json',
      content: JSON.stringify(
        file.startsWith('typeless') ? {} : { type: file === 'main.js' ? 'commonjs' : 'module' },
      ),
      overwrite: true,
    });
    await f.write('scripts/' + file, source);
    for (const executor of [f.workspace, bundled]) {
      const result = await executor.call(
        'node_run',
        { path: 'scripts/' + file, args: ['literal 参数'] },
        { task: f.task },
      );
      assert.equal(scriptSucceeded(result), true, result.stderr);
      assert.ok(result.stdout.trim(), file + ' must execute its main entry');
      const entry = JSON.parse(result.stdout);
      assert.equal(entry.main, true, file);
      assert.equal(entry.file, path.join(f.workspace.root, 'scripts', file));
      if (entry.dir) assert.equal(entry.dir, path.join(f.workspace.root, 'scripts'));
      assert.equal(entry.helper, 'relative helper');
      assert.deepEqual(entry.args, ['literal 参数']);
    }
  }
});

test('an updated script executes without a stale approval and reports the actual entry hash', async (t) => {
  const f = await fixture(t);
  const { default: electronPath } = await import('electron');
  const bundled = new Workspace({
    dataDir: f.dataDir,
    attachments: f.attachments,
    nodePath: electronPath,
    electron: true,
  });
  for (const executor of [f.workspace, bundled]) {
    await f.write('scripts/test.mjs', 'console.log("old source");');
    const pinned = await executor.pinScript({ path: 'scripts/test.mjs' });
    await f.write('scripts/test.mjs', 'console.log("updated source");');
    const result = await executor.call('node_run', pinned, { task: f.task });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'updated source');
    assert.notEqual(result.sha256, pinned.sha256);
    assert.equal(result.sha256, (await f.call('workspace_read', { path: 'scripts/test.mjs' })).sha256);
  }
});
test('Node can follow an existing directory junction to a requested file', async (t) => {
  const f = await fixture(t);
  await f.workspace.initialize();
  const outside = path.join(f.dataDir, 'external');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'requested.txt'), 'requested host contents');
  await fs.symlink(
    outside,
    path.join(f.workspace.root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await f.write(
    'scripts/test.mjs',
    'import fs from "node:fs";console.log(fs.readFileSync("linked/requested.txt","utf8"));',
  );
  const result = await f.run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'requested host contents');
});
test('Node reports syntax failures, nonzero exits, missing outputs and bounded logs', async (t) => {
  const f = await fixture(t);
  await f.write('scripts/bad.mjs', 'this is invalid JS');
  const invalid = await f.run({ path: 'scripts/bad.mjs' });
  assert.equal(scriptSucceeded(invalid), false);
  assert.match(invalid.stderr, /SyntaxError/);
  await f.write('scripts/test.mjs', 'console.log("x".repeat(200000)); process.exitCode=7;');
  const noisy = await f.run();
  assert.equal(noisy.exitCode, 7);
  assert.equal(noisy.outputTruncated, true);
  assert.ok(Buffer.byteLength(noisy.stdout) <= 65536);
  assert.equal(await fs.readFile(noisy.stdoutPath, 'utf8'), 'x'.repeat(200000) + '\n');
  assert.equal(await fs.readFile(noisy.stderrPath, 'utf8'), '');
  const missing = await f.run({ path: 'scripts/empty.mjs' }).catch((error) => error);
  assert.match(missing.message, /不存在/);
  await f.write('scripts/empty.mjs', 'console.log("ok")');
  assert.equal(scriptSucceeded(await f.run({ path: 'scripts/empty.mjs', outputs: ['missing.csv'] })), false);
});

test('timeouts and cancellation kill the Node process before the operation resolves', async (t) => {
  const f = await fixture(t);
  await f.write('scripts/test.mjs', 'setInterval(()=>{},1000)');
  const timeout = await f.run({ timeoutMs: 150 });
  assert.equal(timeout.timedOut, true);
  assert.equal(scriptSucceeded(timeout), false);
  const running = f.run();
  await delay(100);
  f.abort.abort();
  const canceled = await running;
  assert.equal(canceled.canceled, true);
  assert.equal(scriptSucceeded(canceled), false);
});

test('a script terminates when its owning Host process exits unexpectedly', async (t) => {
  const f = await fixture(t);
  await f.write(
    'scripts/test.mjs',
    'import fs from "node:fs"; fs.writeFileSync("child-pid.txt",String(process.pid)); setInterval(()=>{},1000);',
  );
  const module = new URL('../../packages/host/src/workspace.mjs', import.meta.url).href;
  const parent = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { Workspace } from ${JSON.stringify(module)}; await new Workspace({dataDir:${JSON.stringify(f.dataDir)}}).run({path:"scripts/test.mjs"});`,
    ],
    { windowsHide: true, stdio: 'ignore' },
  );
  const exited = once(parent, 'close');
  let childId;
  t.after(() => {
    parent.kill();
    if (childId) {
      try {
        process.kill(childId, 'SIGKILL');
      } catch {}
    }
  });
  for (let i = 0; i < 200; i++) {
    const text = await fs.readFile(path.join(f.workspace.root, 'child-pid.txt'), 'utf8').catch(() => '');
    if (text) {
      childId = Number(text);
      break;
    }
    await delay(10);
  }
  assert.ok(childId, 'The owned script must start');
  parent.kill('SIGKILL');
  await exited;
  let alive = true;
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(childId, 0);
    } catch {
      alive = false;
      break;
    }
    await delay(10);
  }
  assert.equal(alive, false, 'The script must not outlive its Host');
  childId = null;
});

test('canceling a script also stops the programs it started', async (t) => {
  const f = await fixture(t);
  await f.write(
    'scripts/test.mjs',
    `import fs from 'node:fs';import{spawn}from'node:child_process';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});fs.writeFileSync('spawned-pid.txt',String(child.pid));setInterval(()=>{},1000);`,
  );
  const work = f.run();
  let childId;
  for (let i = 0; i < 200; i++) {
    const value = await fs.readFile(path.join(f.workspace.root, 'spawned-pid.txt'), 'utf8').catch(() => '');
    if (value) {
      childId = Number(value);
      break;
    }
    await delay(10);
  }
  assert.ok(childId);
  t.after(() => {
    try {
      process.kill(childId, 'SIGKILL');
    } catch {}
  });
  f.abort.abort();
  assert.equal((await work).canceled, true);
  let alive = true;
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(childId, 0);
    } catch {
      alive = false;
      break;
    }
    await delay(10);
  }
  assert.equal(alive, false);
});

test('script hashes describe executed versions without requiring another approval for an edit', async (t) => {
  const f = await fixture(t);
  await f.write('scripts/test.mjs', 'console.log("original")');
  const pinned = await f.workspace.pinScript({ path: 'scripts/test.mjs' });
  assert.equal((await f.run(pinned)).stdout.trim(), 'original');
  await f.call('workspace_write', { path: pinned.path, content: 'console.log("changed")', overwrite: true });
  const updated = await f.run(pinned);
  assert.equal(updated.stdout.trim(), 'changed');
  assert.notEqual(updated.sha256, pinned.sha256);
  assert.equal((await f.run(await f.workspace.pinScript(pinned))).stdout.trim(), 'changed');
});

async function hostFixture(t) {
  const f = await fixture(t);
  let now = Date.parse('2026-11-08T08:00:00+08:00');
  const host = new AppHost({ root: process.cwd(), dataDir: f.dataDir, vault: {} });
  host.state = {
    settings: { queueLimit: 5 },
    tasks: [],
    sessions: [],
    schedules: [],
    models: [],
    conversationDrafts: {},
  };
  host.changed = () => {};
  host.log = () => {};
  host.persist = () => host.store.save(host.state);
  host.startServices = async () => {
    throw Error('Local script must not start DSH or Mobile MCP');
  };
  host.schedules = new ScheduledTasks(host, () => now);
  host.device.status = async () => {
    throw Error('Local script must not inspect a phone');
  };
  const creating = {
    id: 'creating',
    status: 'running',
    source: 'desktop',
    availableDevices: [],
    devices: { deviceIds: [] },
    steps: [],
  };
  host.activeTask = creating;
  host.taskAbort = new AbortController();
  const create = async (extra = {}) =>
    JSON.parse(
      (
        await host.agentCall('schedule_create', {
          title: 'Process local data',
          prompt: 'Run the saved local file processor.',
          kind: 'task',
          target: 'local',
          script: { path: 'scripts/test.mjs' },
          repeat: 'daily',
          time: '08:01',
          timeZone: 'Asia/Hong_Kong',
          ...extra,
        })
      ).content[0].text,
    );
  return {
    ...f,
    host,
    creating,
    create,
    advance: (ms) => {
      now += ms;
    },
    time: () => now,
  };
}

test('the MCP gate advertises local file and Node tools, and stopped tasks cannot write', async (t) => {
  const f = await hostFixture(t);
  f.host.mobile.start = async () => [];
  await f.host.startGate();
  try {
    const activeTask = f.host.activeTask;
    f.host.activeTask = null;
    const tools = await (
      await fetch(f.host.gateUrl + '/tools', { headers: { authorization: 'Bearer ' + f.host.gateToken } })
    ).json();
    f.host.activeTask = activeTask;
    for (const tool of workspaceTools) assert.ok(tools.some((item) => item.name === tool.name));
    assert.ok(
      tools.some((item) => item.name === 'share_phone'),
      'prewarming must retain the sharing definition for later authorized WeChat tasks',
    );
    await f.host.agentCall('workspace_write', { path: 'saved.txt', content: 'saved' });
    assert.equal(f.creating.steps.at(-1).status, 'completed');
    f.host.taskAbort.abort();
    await assert.rejects(
      f.host.agentCall('workspace_write', { path: 'forbidden.txt', content: 'no' }),
      /停止/,
    );
    await assert.rejects(fs.access(path.join(f.workspace.root, 'forbidden.txt')));
  } finally {
    f.host.server.closeAllConnections();
    await new Promise((resolve) => f.host.server.close(resolve));
  }
});

test('a local recurring script survives disk reload and executes twice without a model or phone', async (t) => {
  const f = await hostFixture(t);
  await f.write(
    'scripts/test.mjs',
    'import fs from "node:fs"; let n=0; try{n=Number(fs.readFileSync("count.txt","utf8"))}catch{} fs.writeFileSync("count.txt",String(n+1)); console.log(n+1)',
  );
  const saved = await f.create({ script: { path: 'scripts/test.mjs', outputs: ['count.txt'] } });
  assert.equal(saved.target, 'local');
  assert.equal(saved.deviceId, null);
  const store = new StateStore(f.dataDir);
  f.host.state = await store.load();
  assert.equal(JSON.parse(await fs.readFile(store.file, 'utf8')).schemaVersion, 4);
  f.host.activeTask = null;
  f.host.schedules = new ScheduledTasks(f.host, f.time);
  for (let i = 1; i <= 2; i++) {
    f.advance(i === 1 ? 60001 : 86400000);
    const finished = once(f.host, 'taskEnded');
    await f.host.schedules.tick();
    const [task] = await finished;
    assert.equal(task.status, 'completed', task.error);
    assert.equal(task.scriptResult.exitCode, 0);
    assert.equal(task.scriptResult.stdout.trim(), String(i));
    assert.equal(task.outputFiles.length, 1);
    assert.deepEqual(task.devices.deviceIds, []);
    assert.equal(task.steps[0].name, 'node_run');
    await f.host.schedules.tick();
    assert.equal(f.host.state.tasks.length, i);
  }
  assert.equal((await f.call('workspace_read', { path: 'count.txt' })).content, '2');
});

test('a local schedule from a screenshot conversation runs without any model configuration', async (t) => {
  const f = await hostFixture(t);
  await f.write('scripts/test.mjs', 'console.log("LOCAL_WITHOUT_MODEL");');
  f.creating.contextScreen = {
    serial: 'previous-phone',
    capturedAt: new Date().toISOString(),
    mimeType: 'image/png',
    data: 'aW1hZ2U=',
  };
  const saved = await f.create();
  assert.ok(f.host.schedules.find(saved.id).execution.contextScreen);
  f.host.activeTask = null;
  f.host.state.models = [];
  f.host.state.selectedModel = null;
  const finished = once(f.host, 'taskEnded');
  await f.host.schedules.command('schedule.run', { id: saved.id });
  const [task] = await finished;
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.scriptResult.stdout.trim(), 'LOCAL_WITHOUT_MODEL');
  assert.equal(task.contextScreen, null);
});

for (const failure of ['runtime-exit', 'turn-error']) {
  test(`a ${failure} terminates a pending Node tool before publishing the failed task`, async (t) => {
    const f = await hostFixture(t);
    await f.write(
      'scripts/test.mjs',
      'import fs from "node:fs"; fs.writeFileSync("ready.txt","ready"); setTimeout(()=>fs.writeFileSync("after-failure.txt","bad"),400); setInterval(()=>{},1000);',
    );
    f.host.activeTask = null;
    f.host.state.models = [
      { id: 'fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:9/v1', tools: true },
    ];
    f.host.state.selectedModel = 'fixture';
    f.host.startServices = async () => {};
    let pending;
    f.host.runtime = {
      start: async () => {},
      run: async () => {
        pending = f.host.agentCall('node_run', { path: 'scripts/test.mjs', timeoutMs: 2000 });
        pending.catch(() => {});
        let ready = false;
        for (let i = 0; i < 150; i++) {
          ready = await fs.access(path.join(f.workspace.root, 'ready.txt')).then(
            () => true,
            () => false,
          );
          if (ready) break;
          await delay(10);
        }
        assert.equal(ready, true);
        if (failure === 'runtime-exit') throw Error('Synthetic DSH exit');
        return {
          events: [
            {
              type: 'turn/end',
              data: { reason: { kind: 'error', error: { message: 'Synthetic turn error' } } },
            },
          ],
        };
      },
    };
    t.after(() => f.host.taskAbort.abort());
    const finished = once(f.host, 'taskEnded');
    await f.host.enqueue({ prompt: 'Run the local file processor', skillSelection: { mode: 'none' } });
    const [task] = await finished;
    await pending.catch(() => {});
    assert.equal(task.status, 'failed');
    assert.match(task.error, failure === 'runtime-exit' ? /Synthetic DSH exit/ : /Synthetic turn error/);
    assert.equal(f.host.taskAbort.signal.aborted, true);
    assert.equal(task.steps[0].result.canceled, true);
    await delay(500);
    await assert.rejects(fs.access(path.join(f.workspace.root, 'after-failure.txt')));
  });
}

test('pausing or editing timing preserves the script pin, while explicit script update adopts new code', async (t) => {
  const f = await hostFixture(t);
  await f.write('scripts/test.mjs', 'console.log("old")');
  const saved = await f.create();
  const before = f.host.schedules.find(saved.id).script.sha256;
  await f.call('workspace_write', {
    path: 'scripts/test.mjs',
    content: 'console.log("new")',
    overwrite: true,
  });
  await f.host.schedules.command('schedule.enable', { id: saved.id, enabled: false });
  await f.host.agentCall('schedule_update', { id: saved.id, enabled: true, time: '08:02' });
  assert.equal(f.host.schedules.find(saved.id).script.sha256, before);
  f.host.activeTask = null;
  const failed = once(f.host, 'taskEnded');
  await f.host.schedules.command('schedule.run', { id: saved.id });
  assert.equal((await failed)[0].status, 'completed');
  f.host.activeTask = f.creating;
  f.host.taskAbort = new AbortController();
  await f.host.agentCall('schedule_update', { id: saved.id, script: { path: 'scripts/test.mjs' } });
  assert.notEqual(f.host.schedules.find(saved.id).script.sha256, before);
  f.host.activeTask = null;
  const completed = once(f.host, 'taskEnded');
  await f.host.schedules.command('schedule.run', { id: saved.id });
  const [task] = await completed;
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.scriptResult.stdout.trim(), 'new');
});

test('local schedules reject phone events, check-ins, unsafe script paths and missing scripts', async (t) => {
  const f = await hostFixture(t);
  await f.write('scripts/test.mjs', 'console.log("ok")');
  for (const extra of [
    { kind: 'checkin', app: 'Example' },
    { repeat: undefined, time: undefined, event: { kind: 'power-on', waitMinutes: 10 } },
    { script: { path: '../outside.mjs' } },
    { script: null },
  ])
    await assert.rejects(f.create(extra));
  assert.equal(f.host.state.schedules.length, 0);
});

test('a scheduled script stop waits for termination and never writes its delayed output', async (t) => {
  const f = await hostFixture(t);
  await f.write(
    'scripts/test.mjs',
    'import fs from "node:fs"; fs.writeFileSync("ready.txt","ready"); setTimeout(()=>fs.writeFileSync("too-late.txt","bad"),1000);',
  );
  const saved = await f.create();
  f.host.activeTask = null;
  const finished = once(f.host, 'taskEnded');
  const queued = await f.host.schedules.command('schedule.run', { id: saved.id });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    ready = await fs.access(path.join(f.workspace.root, 'ready.txt')).then(
      () => true,
      () => false,
    );
    if (ready) break;
    await delay(10);
  }
  assert.equal(ready, true);
  await f.host.stopTask(queued.id);
  assert.equal((await finished)[0].status, 'canceled');
  await delay(1100);
  await assert.rejects(fs.access(path.join(f.workspace.root, 'too-late.txt')));
});
