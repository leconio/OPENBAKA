import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../../packages/host/src/runtime.mjs';

const root = process.cwd(),
  dataDir = path.resolve('.kaka/skill-harness-' + randomUUID().slice(0, 8));
const version = JSON.parse(await fs.readFile('package.json', 'utf8')).version;
const out = path.resolve(process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`);
await fs.mkdir(out, { recursive: true });
const host = new AppHost({ root, dataDir, vault: {} });
host.persist = async () => {};
host.changed = () => {};
host.log = () => {};
host.mobile.start = async () => [];
await host.skills.initialize();
const skill = await host.skills.save({
  title: 'Skill transport verification',
  description: 'Synthetic check of the skill library integration.',
  body: '# Verification\nDo not use phone tools. The final answer must be exactly SKILL_LIBRARY_READY.',
  enabled: true,
});
const task = {
  id: randomUUID(),
  sessionId: randomUUID(),
  prompt: '只验证技能库链路，不需要手机。请读取本次指定的 SKILL.md，并遵照其中的要求给出最终回答。',
  devices: { deviceIds: [] },
  availableDevices: [],
  skillContext: host.skills.bind({ mode: 'selected', id: skill.id }),
  steps: [],
  skillsUsed: [],
  status: 'running',
};
host.activeTask = task;
host.taskAbort = new AbortController();
const agentCall = host.agentCall.bind(host),
  calls = [];
host.agentCall = async (name, args) => {
  calls.push(name);
  if (!['skill_list', 'skill_read'].includes(name))
    throw Error('Only skill tools are available in this verification');
  return agentCall(name, args);
};
await host.startGate();
const runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
});
const model = {
  name: 'Ollama',
  baseUrl: process.env.KAKA_TEST_MODEL_URL || 'http://127.0.0.1:11434/v1',
  model: process.env.KAKA_TEST_MODEL || 'deepseek-v4.1-flash:1017-cloud',
  vision: true,
};
const watchdog = setTimeout(() => {
  host.taskAbort.abort();
  runtime.close().catch(() => {});
}, 120000);
watchdog.unref();
try {
  await runtime.start(model);
  const result = await runtime.run(task, () => {});
  assert.match(result.finalResponse, /SKILL_LIBRARY_READY/);
  assert.ok(calls.includes('skill_read'));
  assert.equal(task.skillsUsed[0].revision, skill.revision);
  assert.equal(
    calls.some((name) => name.startsWith('mobile_')),
    false,
  );
  const source = {};
  for (const file of [
    'packages/host/src/skills.mjs',
    'packages/host/src/runtime.mjs',
    'packages/host/src/model-profiles.mjs',
    'packages/host/src/model-transport.mjs',
    'packages/host/src/app-host.mjs',
    'packages/shared/src/conversations.mjs',
  ])
    source[file] = createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex');
  const receipt = {
    checkedAt: new Date().toISOString(),
    provider: 'Actual Ollama route through DSH SDK and the host MCP gate',
    model: model.model,
    skillRevision: skill.revision,
    toolCalls: calls,
    phoneToolCalls: 0,
    finalResponse: result.finalResponse,
    scope: 'Synthetic skill text only; no phone, imported user script or private user content',
    source,
  };
  await fs.writeFile(path.join(out, 'skill-harness-live.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
} finally {
  clearTimeout(watchdog);
  await runtime.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
}
