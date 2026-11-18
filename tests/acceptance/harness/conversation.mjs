import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../../packages/host/src/runtime.mjs';

const root = process.cwd(),
  dataDir = path.resolve('.kaka/conversation-harness-' + randomUUID().slice(0, 8)),
  version = JSON.parse(await fs.readFile('package.json', 'utf8')).version,
  out = path.resolve(process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`),
  word = 'DIALOG_' + randomUUID().slice(0, 8),
  sessionId = randomUUID();
await fs.mkdir(out, { recursive: true });
const host = new AppHost({ root, dataDir, vault: {} }),
  calls = [];
host.mobile.start = async () => [];
host.agentCall = async (name) => {
  calls.push(name);
  throw Error('No tools in this text-only verification');
};
await host.startGate();
const makeRuntime = () =>
  new DshRuntime({ root, dataDir, gateUrl: host.gateUrl, gateToken: host.gateToken, log: () => {} });
let runtime = makeRuntime();
const model = {
  name: 'Ollama',
  baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
  vision: true,
};
const outputs = [];
async function run(prompt) {
  const task = {
    id: randomUUID(),
    sessionId,
    prompt,
    devices: { deviceIds: [] },
    availableDevices: [],
    skillContext: { mode: 'none', catalog: [] },
  };
  const result = await runtime.run(task, () => {});
  if (!result.finalResponse.trim()) {
    await fs.writeFile(
      path.join(out, 'conversation-harness-failure.json'),
      JSON.stringify(
        {
          eventTypes: result.events.map((event) => event.type),
          errors: result.events
            .filter((event) => /error|fail|assistant\/attempt|llm\/retry$|turn\/end/.test(event.type))
            .map((event) => ({ type: event.type, data: event.data })),
        },
        null,
        2,
      ),
    );
  }
  assert.equal(result.finalResponse.trim(), word);
  outputs.push({ taskId: task.id, sessionId, response: result.finalResponse });
}
const watchdog = setTimeout(() => runtime.close().catch(() => {}), 180000);
watchdog.unref();
try {
  await runtime.start(model);
  await run(`这是纯文本会话检查，无需手机，不使用工具。请记住本次测试词 ${word}，仅回复这个测试词。`);
  await run('继续上一条纯文本对话：我刚才给出的测试词是什么？仅回复测试词，不使用工具。');
  await runtime.close();
  runtime = makeRuntime();
  await runtime.start(model);
  await run('继续此前的纯文本对话：请再次只回复我最初给出的测试词，不使用工具。');
  assert.equal(calls.length, 0);
  const source = {};
  for (const file of [
    'packages/host/src/runtime.mjs',
    'packages/host/src/model-profiles.mjs',
    'packages/host/src/model-transport.mjs',
    'packages/host/src/harness-run.mjs',
    'packages/host/src/app-host.mjs',
    'packages/shared/src/conversations.mjs',
  ])
    source[file] = createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex');
  const receipt = {
    checkedAt: new Date().toISOString(),
    provider: 'Actual Ollama cloud route through DSH SDK',
    model: model.model,
    scope: 'Synthetic text only; no user conversation, phone or channel calls',
    outputs,
    restoredAfterRuntimeRestart: true,
    toolCalls: calls,
    source,
  };
  await fs.writeFile(path.join(out, 'conversation-harness-live.json'), JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify({
      turns: outputs.length,
      sameSession: true,
      restoredAfterRuntimeRestart: true,
      toolCalls: calls.length,
    }),
  );
} finally {
  clearTimeout(watchdog);
  await runtime.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
}
