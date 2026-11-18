import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AppHost } from '../../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../../packages/host/src/runtime.mjs';
import { recordModelTiming } from '../../../packages/host/src/performance.mjs';

// Native DSH + MCP transport, with local synthetic model AND phone fixtures.
// Real phone performance is verified separately by verify-phone-tools.mjs.
const root = process.cwd(),
  dataDir = path.resolve('.kaka/phone-gate-' + randomUUID().slice(0, 8));
const out = path.resolve(process.env.KAKA_PHONE_GATE_OUT || 'artifacts/phone-speedup');
await fs.mkdir(out, { recursive: true });
const host = new AppHost({ root, dataDir, vault: {} });
const task = {
  id: randomUUID(),
  sessionId: randomUUID(),
  status: 'running',
  serial: 'fixture',
  devices: { deviceIds: ['fixture'] },
  availableDevices: [{ id: 'fixture' }],
  source: 'desktop',
  maxSteps: 10,
  actionCount: 0,
  steps: [],
  prompt:
    'Synthetic protocol acceptance: perform the supplied two-action batch, then report PHONE_GATE_READY.',
};
host.state = { settings: {}, serial: 'fixture', models: [], tasks: [task], wechat: {} };
host.activeTask = task;
host.taskAbort = new AbortController();
host.persist = async () => {};
host.changed = () => {};
host.log = () => {};
const dispatched = [];
host.mobile.start = async () => [
  {
    name: 'mobile_press_button',
    description: 'Synthetic button',
    inputSchema: {
      type: 'object',
      properties: { device: { type: 'string' }, button: { type: 'string' } },
      required: ['device', 'button'],
    },
  },
  {
    name: 'mobile_list_elements_on_screen',
    description: 'Synthetic tree',
    inputSchema: { type: 'object', properties: { device: { type: 'string' } }, required: ['device'] },
  },
];
host.mobile.call = async (name, _args, options) => {
  dispatched.push(name);
  options?.onTiming?.({ queueMs: 0, connectMs: 0, toolMs: 1 });
  return {
    content: [
      {
        type: 'text',
        text:
          name === 'mobile_list_elements_on_screen'
            ? 'One element per line:\n@e1 Button text="Fixture UI" at=0,0 size=20x20'
            : 'done',
      },
    ],
  };
};
host.device.sleepDisplay = async () => ({ locked: false, screenOff: null });
let requests = 0;
const fixtureErrors = [];
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests++;
    const batch = body.tools.find((tool) => tool.function?.name.includes('mobile_batch_commands'));
    const button = body.tools.find((tool) => tool.function?.name.includes('mobile_press_button'));
    assert.equal(batch.function.parameters.properties.steps.maxItems, 6);
    assert.equal(button.function.parameters.properties.observe.default, true);
    assert.ok(JSON.stringify(body).includes('优先调用 mobile_list_elements_on_screen'));
    if (requests === 2) assert.ok(JSON.stringify(body).includes('Fixture UI'));
    const delta =
      requests === 1
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'batch_fixture',
                type: 'function',
                function: {
                  name: batch.function.name,
                  arguments: JSON.stringify({
                    device: 'fixture',
                    steps: [
                      { name: 'mobile_press_button', arguments: { button: 'HOME' } },
                      { name: 'mobile_press_button', arguments: { button: 'BACK' } },
                    ],
                  }),
                },
              },
            ],
          }
        : { role: 'assistant', content: 'PHONE_GATE_READY' };
    const frame = (change, finish = null) => ({
      id: 'synthetic',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture',
      choices: [{ index: 0, delta: change, finish_reason: finish }],
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify(frame(delta)) + '\n\n');
    res.write('data: ' + JSON.stringify(frame({}, requests === 1 ? 'tool_calls' : 'stop')) + '\n\n');
    res.end('data: [DONE]\n\n');
  } catch (error) {
    fixtureErrors.push(error.message);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Synthetic fixture assertion failed' } }));
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
await host.startGate();
const runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
  onModelTiming: (timing, origin) => recordModelTiming(origin, timing),
});
const watchdog = setTimeout(() => runtime.close().catch(() => {}), 60000);
watchdog.unref();
try {
  await runtime.start(
    {
      name: 'Local fixture',
      model: 'fixture',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      api: 'openai-completions',
      vision: false,
      tools: true,
      maxTokens: 1024,
    },
    'fixture-key',
  );
  const result = await runtime.run(task, () => {});
  assert.deepEqual(fixtureErrors, []);
  assert.equal(result.finalResponse.trim(), 'PHONE_GATE_READY');
  assert.deepEqual(dispatched, [
    'mobile_press_button',
    'mobile_press_button',
    'mobile_list_elements_on_screen',
  ]);
  assert.equal(task.actionCount, 2);
  assert.equal(task.performance.agentCalls, 1);
  assert.equal(task.performance.modelRequests, 2);
  assert.equal(task.performance.stages.modelFirstByte.count, 2);
  const source = {};
  for (const name of (await fs.readdir('packages/host/src')).filter((name) => name.endsWith('.mjs'))) {
    const file = 'packages/host/src/' + name;
    source[file] = createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex');
  }
  await fs.writeFile(
    path.join(out, 'native-gate.json'),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        passed: true,
        scope:
          'Real DSH SDK/native adapter/MCP gate against a synthetic model and an unlocked phone fixture with no display reading; no real provider or phone evidence',
        requests,
        dispatched,
        performance: task.performance,
        source,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ passed: true, scope: 'Local synthetic protocol fixture', requests, dispatched }),
  );
} finally {
  clearTimeout(watchdog);
  await runtime.close();
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
