import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const { AppHost } = await import(pathToFileURL(path.join(root, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(root, 'packages/host/src/runtime.mjs')));
const dataDir = path.resolve('.kaka/media-harness-' + randomUUID().slice(0, 8));
const out = path.resolve('artifacts/qa/media-understanding');
await fs.mkdir(out, { recursive: true });
const bytes = Buffer.alloc(44 + 16000 * 2);
bytes.write('RIFF', 0);
bytes.writeUInt32LE(bytes.length - 8, 4);
bytes.write('WAVEfmt ', 8);
bytes.writeUInt32LE(16, 16);
bytes.writeUInt16LE(1, 20);
bytes.writeUInt16LE(1, 22);
bytes.writeUInt32LE(16000, 24);
bytes.writeUInt32LE(32000, 28);
bytes.writeUInt16LE(2, 32);
bytes.writeUInt16LE(16, 34);
bytes.write('data', 36);
bytes.writeUInt32LE(bytes.length - 44, 40);
for (let sample = 0; sample < 16000; sample++)
  bytes.writeInt16LE(Math.round(Math.sin((sample * 2 * Math.PI * 440) / 16000) * 1000), 44 + sample * 2);
const originalSha = createHash('sha256').update(bytes).digest('hex');
const calls = [],
  errors = [];
let attachmentId,
  streamed = 0;
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(req.headers.authorization, 'Bearer synthetic-media-key');
    assert.equal(body.model, 'one-primary-model');
    assert.equal(req.url, '/v1/chat/completions');
    const input = body.messages[0]?.content;
    if (!body.stream) {
      const audio = input.find((part) => part.type === 'input_audio');
      assert.deepEqual(Buffer.from(audio.input_audio.data, 'base64'), bytes);
      calls.push({ kind: 'primary-original-media', originalSha, bytes: bytes.length });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  'SYNTHETIC_RESULT: 1802, not 1803. This fixture does not perform real speech recognition.',
              },
              finish_reason: 'stop',
            },
          ],
        }),
      );
      return;
    }
    streamed++;
    const tool = body.tools.map((item) => item.function?.name).find((name) => name?.includes('media_read'));
    assert.ok(tool, 'The real DSH must expose media_read through the MCP gate');
    if (streamed === 2) {
      const resultText = JSON.stringify(body.messages);
      assert.ok(resultText.includes('SYNTHETIC_RESULT: 1802, not 1803'));
      assert.ok(resultText.includes(originalSha));
      assert.ok(resultText.includes('whole-file-submitted'));
    }
    calls.push({ kind: 'native-dsh-stream', turn: streamed, resultReturned: streamed === 2 });
    const delta =
      streamed === 1
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'media_call',
                type: 'function',
                function: {
                  name: tool,
                  arguments: JSON.stringify({
                    id: attachmentId,
                    question: 'Inspect the original media for the requested number and negation.',
                  }),
                },
              },
            ],
          }
        : { role: 'assistant', content: 'MEDIA_GATE_READY: 1802, not 1803' };
    const chunk = (delta, finish_reason = null) => ({
      id: 'media_fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'one-primary-model',
      choices: [{ index: 0, delta, finish_reason }],
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const value of [chunk(delta), chunk({}, streamed === 1 ? 'tool_calls' : 'stop')])
      res.write('data: ' + JSON.stringify(value) + '\n\n');
    res.end('data: [DONE]\n\n');
  } catch (error) {
    errors.push(error.message);
    if (!res.headersSent) res.writeHead(500);
    res.end('{}');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const model = {
  id: 'primary',
  name: 'Media protocol fixture',
  api: 'openai-completions',
  model: 'one-primary-model',
  baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
  vision: true,
  tools: true,
  mediaInput: 'openai-audio',
  maxTokens: 2048,
  contextWindow: 32768,
  encryptedKey: 'fixture-ciphertext',
};
const host = new AppHost({ root, dataDir, vault: { open: async () => 'synthetic-media-key' } });
host.persist = async () => {};
host.changed = () => {};
host.log = () => {};
host.state = { settings: {}, models: [model], tasks: [] };
host.mobile.start = async () => [];
host.taskAbort = new AbortController();
const attachments = await host.attachments.receive([
  { name: 'synthetic-tone.wav', mimeType: 'audio/wav', data: bytes },
]);
attachmentId = attachments[0].id;
const task = {
  id: randomUUID(),
  sessionId: randomUUID(),
  prompt: 'Read the supplied original with media_read, then reply MEDIA_GATE_READY.',
  model,
  attachments,
  updates: [],
  devices: { deviceIds: [] },
  availableDevices: [],
  steps: [],
  status: 'running',
};
host.activeTask = task;
await host.startGate();
const runtime = new DshRuntime({
  root,
  dataDir,
  gateUrl: host.gateUrl,
  gateToken: host.gateToken,
  log: () => {},
});
const timeout = setTimeout(() => {
  host.taskAbort.abort();
  runtime.close().catch(() => {});
}, 60000);
try {
  await runtime.start(model, 'synthetic-media-key');
  const result = await runtime.run(task, () => {});
  assert.equal(result.finalResponse?.trim(), 'MEDIA_GATE_READY: 1802, not 1803');
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.deepEqual(
    calls.map((item) => item.kind),
    ['native-dsh-stream', 'primary-original-media', 'native-dsh-stream'],
  );
  assert.equal(task.steps[0].name, 'media_read');
  const manifest = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
  const receipt = {
    sourceSnapshotId: manifest.sourceSnapshotId,
    calls,
    finalResponse: result.finalResponse,
    passed: true,
    limits: [
      'Local synthetic provider only; no cloud-account, real speech recognition, phone or media-quality acceptance.',
    ],
  };
  await fs.writeFile(path.join(out, 'harness-media.json'), JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify({
      passed: true,
      nativeDshRequests: streamed,
      primaryOriginalMediaRequests: 1,
      originalSha,
    }),
  );
} finally {
  clearTimeout(timeout);
  host.taskAbort.abort();
  await runtime.close();
  await host.media.closeTask(task);
  host.server.closeAllConnections();
  await new Promise((resolve) => host.server.close(resolve));
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
