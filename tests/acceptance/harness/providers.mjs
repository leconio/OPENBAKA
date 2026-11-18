import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const runtimeRoot = path.resolve(process.env.KAKA_RUNTIME_ROOT || 'dist');
const { AppHost } = await import(pathToFileURL(path.join(runtimeRoot, 'packages/host/src/app-host.mjs')));
const { DshRuntime } = await import(pathToFileURL(path.join(runtimeRoot, 'packages/host/src/runtime.mjs')));
const root = runtimeRoot,
  version = JSON.parse(await fs.readFile('package.json', 'utf8')).version,
  out = path.resolve(process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`),
  proof = [];
await fs.mkdir(out, { recursive: true });
const pixel = await fs.readFile('dist/apps/desktop/resources/icon.png');
function events(api, tool, turn) {
  if (api === 'openai-completions') {
    const chunk = (delta, finish_reason = null) => ({
      id: 'chatcmpl_fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'fixture-model',
      choices: [{ index: 0, delta, finish_reason }],
    });
    return [
      chunk(
        turn === 1
          ? {
              role: 'assistant',
              tool_calls: [
                { index: 0, id: 'call_fixture', type: 'function', function: { name: tool, arguments: '{}' } },
              ],
            }
          : { role: 'assistant', content: 'PROTOCOL_' },
      ),
      ...(turn === 1 ? [] : [chunk({ content: 'READY' })]),
      chunk({}, turn === 1 ? 'tool_calls' : 'stop'),
      '[DONE]',
    ]
      .map((value) => 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n')
      .join('');
  }
  if (api === 'anthropic-messages') {
    const values = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_fixture',
            type: 'message',
            role: 'assistant',
            model: 'fixture-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
      ],
      [
        'content_block_start',
        {
          type: 'content_block_start',
          index: 0,
          content_block:
            turn === 1
              ? { type: 'tool_use', id: 'toolu_fixture', name: tool, input: {} }
              : { type: 'text', text: '' },
        },
      ],
      [
        'content_block_delta',
        {
          type: 'content_block_delta',
          index: 0,
          delta:
            turn === 1
              ? { type: 'input_json_delta', partial_json: '{}' }
              : { type: 'text_delta', text: 'PROTOCOL_' },
        },
      ],
      ...(turn === 1
        ? []
        : [
            [
              'content_block_delta',
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'READY' } },
            ],
          ]),
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: turn === 1 ? 'tool_use' : 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 },
        },
      ],
      ['message_stop', { type: 'message_stop' }],
    ];
    return values.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  }
  const item =
    turn === 1
      ? {
          id: 'fc_fixture',
          type: 'function_call',
          status: 'completed',
          call_id: 'call_fixture',
          name: tool,
          arguments: '{}',
        }
      : {
          id: 'msg_fixture',
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'PROTOCOL_READY', annotations: [] }],
        };
  const values = [
    {
      type: 'response.created',
      response: {
        id: 'resp_fixture_' + turn,
        object: 'response',
        status: 'in_progress',
        model: 'fixture-model',
        output: [],
      },
    },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item:
        turn === 1
          ? { ...item, status: 'in_progress', arguments: '' }
          : { ...item, status: 'in_progress', content: [] },
    },
  ];
  if (turn === 1)
    values.push(
      { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: '{}' },
      { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: '{}' },
    );
  else
    values.push(
      {
        type: 'response.content_part.added',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      },
      {
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: 'PROTOCOL_',
      },
      {
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: 'READY',
      },
      {
        type: 'response.output_text.done',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        text: 'PROTOCOL_READY',
      },
      {
        type: 'response.content_part.done',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: item.content[0],
      },
    );
  values.push(
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id: 'resp_fixture_' + turn,
        object: 'response',
        status: 'completed',
        model: 'fixture-model',
        output: [item],
        usage: {
          input_tokens: 2,
          output_tokens: 2,
          total_tokens: 4,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  );
  return values
    .map(
      (data, index) =>
        `event: ${data.type}\ndata: ${JSON.stringify({ ...data, sequence_number: index })}\n\n`,
    )
    .join('');
}
for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  const dataDir = path.resolve('.kaka/provider-harness-' + randomUUID().slice(0, 8)),
    calls = [],
    toolCalls = [],
    serverErrors = [],
    relayPaths = [];
  let turn = 0,
    finishReply;
  let previewBeforeEnd = false;
  const previews = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const body = JSON.parse(Buffer.concat(chunks));
      turn++;
      assert.equal(req.headers['x-fixture-one'], 'synthetic-header-one');
      assert.equal(req.headers['x-fixture-two'], 'synthetic-header-two');
      if (api === 'anthropic-messages') assert.equal(req.headers['x-api-key'], 'synthetic-provider-key');
      else assert.equal(req.headers.authorization, 'Bearer synthetic-provider-key');
      const tool = body.tools
        ?.map((tool) => tool.function?.name || tool.name)
        .find((name) => name?.includes('skill_list'));
      assert.ok(tool, 'Native harness must publish the synthetic skill tool');
      const text = JSON.stringify(body);
      assert.ok(text.includes('image'), 'Native adapter must carry the fixture image');
      if (turn === 2)
        assert.ok(text.includes('fixture-result'), 'Native adapter must return the tool result');
      calls.push({ path: req.url, stream: body.stream, image: true, toolResult: turn === 2 });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const wire = events(api, tool, turn);
      const split =
        turn === 2 ? wire.indexOf('\n\n', wire.indexOf('"PROTOCOL_"')) + 2 : Math.floor(wire.length / 2);
      calls.at(-1).split = split;
      calls.at(-1).sentAt = performance.now();
      res.write(wire.slice(0, split));
      const finish = () => {
        calls.at(-1).endedAt = performance.now();
        finishReply = null;
        res.end(wire.slice(split));
      };
      if (turn === 2) {
        const timeout = setTimeout(finish, 2000);
        finishReply = () => {
          clearTimeout(timeout);
          finish();
        };
      } else setTimeout(finish, 10);
    } catch (error) {
      serverErrors.push(error.message);
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const host = new AppHost({ root, dataDir, vault: {} });
  host.persist = async () => {};
  host.changed = () => {};
  host.log = () => {};
  host.state = { settings: {}, models: [], tasks: [] };
  host.mobile.start = async () => [];
  await host.skills.initialize();
  host.agentCall = async (name) => {
    assert.equal(name, 'skill_list');
    toolCalls.push(name);
    return { content: [{ type: 'text', text: 'fixture-result' }] };
  };
  await host.startGate();
  const runtime = new DshRuntime({
    root,
    dataDir,
    gateUrl: host.gateUrl,
    gateToken: host.gateToken,
    log: () => {},
  });
  const timeout = setTimeout(() => runtime.close().catch(() => {}), 60000);
  timeout.unref();
  try {
    const model = {
      name: 'Protocol fixture',
      model: 'fixture-model',
      api,
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      vision: true,
      tools: true,
      maxTokens: 1024,
    };
    await runtime.start(model, 'synthetic-provider-key', {
      'x-fixture-one': 'synthetic-header-one',
      'x-fixture-two': 'synthetic-header-two',
    });
    runtime.transport.server.on('request', (request) => relayPaths.push(request.url));
    const task = {
      id: randomUUID(),
      sessionId: randomUUID(),
      prompt: 'Read the skill list once, then reply PROTOCOL_READY. This is an isolated protocol fixture.',
      devices: { deviceIds: ['fixture'] },
      availableDevices: [{ id: 'fixture', name: 'Fixture' }],
      updates: [],
      contextScreen: {
        serial: 'fixture',
        capturedAt: new Date().toISOString(),
        mimeType: 'image/png',
        data: pixel.toString('base64'),
      },
    };
    task.status = 'running';
    host.activeTask = task;
    host.taskAbort = new AbortController();
    const result = await runtime.run(task, ({ params }) => {
      if (params?.event?.type === 'host/reply-text')
        previews.push({ text: params.event.data.text, beforeEnd: !!finishReply, at: performance.now() });
      if (
        finishReply &&
        params?.event?.type === 'host/reply-text' &&
        params.event.data.text === 'PROTOCOL_'
      ) {
        previewBeforeEnd = true;
        finishReply();
      }
    });
    if (!result.finalResponse)
      console.log(
        JSON.stringify({
          api,
          turn,
          calls,
          toolCalls,
          serverErrors,
          relayPaths,
          events: result.events?.filter(
            (event) => event.type === 'turn/end' || event.type === 'session/error',
          ),
        }),
      );
    assert.equal(result.finalResponse.trim(), 'PROTOCOL_READY');
    assert.ok(
      previewBeforeEnd,
      `The preview must arrive before the provider finishes the response: ${JSON.stringify({ api, previews, calls })}`,
    );
    assert.equal(turn, 2);
    assert.deepEqual(toolCalls, ['skill_list']);
    const patch = await fs.readFile(path.join(dataDir, 'dsh/phone.patch.yml'), 'utf8');
    for (const secret of ['synthetic-provider-key', 'synthetic-header-one', 'synthetic-header-two'])
      assert.ok(!patch.includes(secret));
    proof.push({
      api,
      requests: calls,
      toolCalls,
      finalResponse: result.finalResponse,
      previewBeforeEnd,
      patchContainsProviderSecrets: false,
    });
    console.log(JSON.stringify({ api, requests: turn, toolCalls: toolCalls.length, passed: true }));
  } finally {
    clearTimeout(timeout);
    await runtime.close();
    host.server.closeAllConnections();
    await new Promise((resolve) => host.server.close(resolve));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
const source = {};
for (const file of [
  'packages/host/src/model-profiles.mjs',
  'packages/host/src/model-transport.mjs',
  'packages/host/src/runtime.mjs',
  'packages/host/src/app-host.mjs',
])
  source[file] = createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex');
await fs.writeFile(
  path.join(out, 'providers-harness.json'),
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      scope:
        'Real DSH SDK/native pi-ai adapters against local protocol fixtures; no cloud account, real API key or phone operations',
      proof,
      source,
    },
    null,
    2,
  ),
);
