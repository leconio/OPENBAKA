import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { DshRuntime } from '../../../packages/host/src/runtime.mjs';

const out = path.resolve('artifacts/adaptation-v012'),
  token = randomUUID();
let toolCalls = 0,
  context;
await fs.mkdir(out, { recursive: true });
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401);
    return res.end('{}');
  }
  if (req.url === '/tools') return res.end('[]');
  toolCalls++;
  res.writeHead(403);
  res.end('{"error":"No phone tools in this verification"}');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const runtime = new DshRuntime({
  root: process.cwd(),
  dataDir: path.resolve('.kaka/steering-live'),
  gateUrl: `http://127.0.0.1:${server.address().port}`,
  gateToken: token,
  log: () => {},
});
const model = {
  name: 'Ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'deepseek-v4.1-flash:1017-cloud',
  vision: true,
};
const task = {
  id: randomUUID(),
  sessionId: randomUUID(),
  prompt:
    '只做文字与图片传输验证，不使用工具，不操作手机。附图是无敏感内容的测试像素，不代表手机状态。先回复“初始任务”。',
  devices: { deviceIds: [] },
  availableDevices: [],
  contextScreen: {
    serial: 'fixture',
    capturedAt: new Date().toISOString(),
    mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
  },
};
task.contextScreen.data = (await fs.readFile('dist/apps/desktop/resources/icon.png')).toString('base64');
task.prompt = task.prompt.replace('测试像素', '应用图标');
const watchdog = setTimeout(() => runtime.close().catch(() => {}), 120000);
watchdog.unref();
let ready;
const updateReady = new Promise((resolve) => (ready = resolve));
try {
  const tags = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(10000) }).then(
    (r) => r.json(),
  );
  assert.ok(tags.models.some((m) => m.name === model.model));
  await runtime.start(model);
  const run = runtime.run(task, () => {
    if (task.acceptingUpdates) ready();
  });
  await Promise.race([
    updateReady,
    run.then(() => {
      throw new Error('Task finished before update entry');
    }),
  ]);
  const update = await runtime.steer(task, '更正：最终只回复“补充已生效”。不要使用任何工具。');
  const result = await run;
  assert.match(result.finalResponse, /补充已生效/);
  assert.equal(toolCalls, 0);
  const inserted = result.events
    .filter((e) => e.type === 'agent/inbox/spliced')
    .flatMap((e) => e.data?.inserted || [])
    .map((m) => m.id);
  assert.ok(inserted.includes(update.messageId));
  assert.ok(inserted.includes(result.initialMessageId));
  const receipt = {
    checkedAt: new Date().toISOString(),
    model: model.model,
    provider: 'Actual Ollama cloud route through DSH SDK',
    inputImage: 'Existing generated App icon; no phone data',
    sameSession: true,
    updateMessageId: update.messageId,
    initialMessageId: result.initialMessageId,
    insertedIds: inserted,
    finalResponse: result.finalResponse,
    phoneToolCalls: toolCalls,
    sourceHash: createHash('sha256')
      .update(await fs.readFile('packages/host/src/harness-run.mjs'))
      .digest('hex'),
  };
  await fs.writeFile(path.join(out, 'harness-live.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt));
} finally {
  clearTimeout(watchdog);
  try {
    await runtime.close();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
