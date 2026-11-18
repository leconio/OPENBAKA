import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const manifest = JSON.parse(await fs.readFile(path.join(root, 'build-manifest.json'), 'utf8'));
const dataDir = path.resolve('.kaka/long-context-' + randomUUID());
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/dsh-long-context');
await fs.mkdir(out, { recursive: true });
const marker = 'CONTEXT_' + randomUUID().slice(0, 8);
// High-entropy text exercises the persisted log and replay, rather than a
// corpus that compresses down to a few repeated bytes. Include UTF-8/escapes.
const firstCorpus = randomBytes(1650000).toString('base64');
const secondCorpus = randomBytes(600000).toString('base64');
const unicode = '\n中文日本語🙂\t"\u0000\n'.repeat(1024);
const calls = [],
  events = [],
  cases = [];
let phase = 'long',
  failedOnce = false,
  shortenedOnce = false;
const summary = `## Primary Request and Intent\n- Remember ${marker}.\n\n## User Preferences and Constraints\n- Text only; no phone.\n\n## Work Completed\n- Read the synthetic corpus.\n\n## Pending Work\n- Answer with the marker.\n\n## Current Work\n- Continue this conversation.\n\n## Next Step\n- Reply ${marker}.\n\n## Critical Context\n- Marker: ${marker}.`;
const upstream = http.createServer(async (req, res) => {
  try {
    const parts = [];
    for await (const part of req) parts.push(part);
    const bytes = Buffer.concat(parts);
    const body = JSON.parse(bytes);
    const text = JSON.stringify(body.messages);
    const compacting = text.includes('You are now acting as a compaction engine');
    assert.ok(
      (body.max_tokens || body.max_completion_tokens) <= 8192,
      'Compaction must respect the configured output cap',
    );
    assert.ok(text.includes(marker), 'The native conversation/checkpoint lost the original marker');
    if (phase === 'long') {
      assert.ok(text.includes(firstCorpus.slice(-80)), 'The long native prompt was truncated');
      if (calls.some((call) => call.phase === 'long'))
        assert.ok(text.includes(secondCorpus.slice(-80)), 'The long follow-up was truncated');
    }
    calls.push({
      phase,
      compacting,
      bytes: bytes.length,
      maxTokens: body.max_tokens || body.max_completion_tokens,
      messageCount: body.messages.length,
    });
    if (phase === 'overflow' && !compacting && !failedOnce) {
      failedOnce = true;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 'context_length_exceeded',
            message: 'Input exceeds the context window of this model; synthetic-provider-secret',
          },
        }),
      );
      return;
    }
    const shortened = phase === 'short-truncation' && !compacting && !shortenedOnce;
    if (shortened) shortenedOnce = true;
    const reply = compacting ? summary : shortened ? '' : marker;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (delta, finish_reason = null, usage) =>
      'data: ' +
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'long-fixture',
        choices: [{ index: 0, delta, finish_reason }],
        ...(usage ? { usage } : {}),
      }) +
      '\n\n';
    res.write(event({ role: 'assistant', content: reply }));
    const inputTokens =
      phase === 'long' && !compacting ? Math.min(950000, Math.ceil(text.length / 3.15)) : 2000;
    res.write(
      event({}, shortened ? 'length' : 'stop', {
        prompt_tokens: inputTokens,
        completion_tokens: shortened ? 1 : 100,
        total_tokens: inputTokens + (shortened ? 1 : 100),
      }),
    );
    res.end('data: [DONE]\n\n');
  } catch (error) {
    console.error(error);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Fixture assertion failed' } }));
  }
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const model = {
  id: 'long',
  name: 'Synthetic 1M',
  api: 'openai-completions',
  baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`,
  model: 'long-fixture',
  contextWindow: 1000000,
  maxTokens: 8192,
  tools: true,
};
const host = new AppHost({ root, dataDir, vault: {} });
host.mobile.start = async () => [];
host.agentCall = async () => {
  throw Error('No phone or other tools are allowed in this fixture');
};
await host.startGate();
let runtime;
const makeRuntime = () =>
  new DshRuntime({ root, dataDir, gateUrl: host.gateUrl, gateToken: host.gateToken, log: () => {} });
const sessionId = randomUUID();
async function run(prompt, sid = sessionId) {
  const task = {
    id: randomUUID(),
    sessionId: sid,
    prompt,
    devices: { deviceIds: [] },
    availableDevices: [],
    skillContext: { mode: 'none', catalog: [] },
  };
  await runtime.start(model, 'synthetic-provider-secret', {}, { sessionId: sid });
  const result = await runtime.run(task, (n) => {
    const e = n.params?.event;
    if (e)
      events.push({
        type: e.type,
        ...(e.type === 'turn/end' ? { data: e.data } : {}),
        ...(e.type === 'assistant/message'
          ? { usage: e.data?.usage, messageUsage: e.data?.message?.usage }
          : {}),
      });
  });
  assert.equal(
    result.finalResponse.trim(),
    marker,
    JSON.stringify(result.events.filter((e) => /error|turn\/end/.test(e.type))),
  );
  return result;
}
const receipt = {
  passed: false,
  scope:
    'Real DSH SDK and native persistence/compaction, synthetic localhost provider; 1,000,000 configured context, 3,000,000 corpus characters, 950,000 synthetic input-token usage. No real cloud model, user data or phone.',
  sourceSnapshotId: manifest.sourceSnapshotId,
  cases,
  calls,
  events,
};
try {
  runtime = makeRuntime();
  const started = performance.now();
  await run(`Remember ${marker}. Corpus follows:\n` + firstCorpus + unicode);
  await run('Continue retaining the original marker. More corpus:\n' + secondCorpus);
  const oldHarness = runtime.harness;
  cases.push({
    name: 'Large native prompt',
    elapsedMs: performance.now() - started,
    maxRequestBytes: Math.max(...calls.map((c) => c.bytes)),
  });
  phase = 'pressure';
  const before = calls.length;
  await run('Recall the original marker.');
  assert.equal(runtime.harness, oldHarness, 'Same-chat turns should reuse their runtime');
  assert.ok(
    calls.slice(before).some((call) => call.compacting),
    'Provider usage near 1M must trigger native pressure compaction',
  );
  cases.push({
    name: 'Native pressure compaction',
    summaryMaxTokens: calls.slice(before).find((call) => call.compacting).maxTokens,
  });
  phase = 'overflow';
  const overflowStart = calls.length;
  await run('Continue with the same original marker after this simulated overflow.');
  assert.equal(failedOnce, true);
  assert.ok(
    calls.slice(overflowStart).some((call) => call.compacting),
    'A provider context error must trigger native recovery',
  );
  cases.push({ name: 'Provider context-overflow recovery', recovered: true });
  phase = 'short-truncation';
  const shortStart = calls.length;
  await run('Continue after an adapter-shortened output budget and preserve the original marker.');
  assert.equal(shortenedOnce, true);
  assert.ok(calls.slice(shortStart).some((call) => call.compacting));
  cases.push({ name: 'Premature output truncation uses native compaction and retry', recovered: true });
  await runtime.close();
  runtime = makeRuntime();
  phase = 'resume';
  await run('Recall the original marker after reopening the app runtime.');
  cases.push({ name: 'Persisted checkpoint resumes after restart', restored: true });
  // Opening other chats must not retain every million-token Agent in one process.
  let releasedProcesses = 0;
  for (let i = 0; i < 3; i++) {
    phase = 'switch';
    const previousHarness = runtime.harness;
    const previousPid = previousHarness.client.child.pid;
    await run(`This independent synthetic chat uses marker ${marker}. Reply with it.`, randomUUID());
    assert.equal(runtime.sessions.size, 1, 'Old native sessions must be unloaded when switching chats');
    assert.notEqual(runtime.harness, previousHarness);
    assert.throws(
      () => process.kill(previousPid, 0),
      { code: 'ESRCH' },
      'The previous owned process must actually exit',
    );
    releasedProcesses++;
  }
  phase = 'return';
  await run('Return to the first chat and recall its original marker.');
  assert.equal(runtime.sessions.size, 1);
  cases.push({
    name: 'Chat switching releases old native sessions and resumes history',
    maxLoadedSessions: 1,
    releasedProcesses,
  });
  for (const entry of manifest.files.filter((entry) => /\/host\/src\//.test(entry.file))) {
    const file = path.join(path.dirname(root), entry.file);
    assert.equal(
      createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
      entry.sha256,
      entry.file,
    );
  }
  receipt.passed = true;
  receipt.node = process.versions.node;
  receipt.electron = process.versions.electron || null;
  receipt.hostMemory = process.memoryUsage();
} catch (error) {
  receipt.error = error.stack;
  receipt.stderr = runtime?.harness?.client?.stderrTail;
  throw error;
} finally {
  await runtime?.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ passed: receipt.passed, cases: cases.length, requests: calls.length, out }));
}
