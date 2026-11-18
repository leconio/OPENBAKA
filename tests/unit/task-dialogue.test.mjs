import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { TaskDialogue, dialogueContext, generateDialogue } from '../../packages/host/src/task-dialogue.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
};
function fixture({ generate, source = 'desktop', debounceMs = 0 } = {}) {
  const task = {
    id: 'task',
    sessionId: 'same-session',
    source,
    channelId: source === 'desktop' ? null : 'telegram',
    origin: { accountId: 'account', conversationId: 'authorized-peer' },
    prompt: '检查下载入口',
    status: 'running',
    updates: [],
    model: {
      id: 'primary',
      api: 'openai-completions',
      model: 'primary-only',
      baseUrl: 'http://fixture.invalid/v1',
    },
    receipt: { text: 'immediate receipt', mode: 'new' },
    route: 'sealed-route',
    steps: [{ name: 'workspace_list', status: 'running', summary: '正在核对目录' }],
  };
  const sent = [],
    inputs = [],
    logs = [];
  let permitted = true;
  const host = {
    state: { tasks: [task] },
    activeTask: task,
    persist: async () => {},
    changed: () => {},
    modelProfiles: { resolve: async (model) => ({ model, key: 'synthetic-key', headers: {} }) },
    log: (...args) => logs.push(args),
    channels: {
      assertActive: () => {
        if (!permitted) throw Error('revoked');
      },
      forTask: () => ({ sendText: async (route, text) => sent.push({ route, text }) }),
    },
  };
  const dialogue = new TaskDialogue(host, {
    debounceMs,
    generate: async (input) => {
      inputs.push(input);
      return generate ? generate(input) : { text: '还在核对目录，完成后会继续检查下载入口。' };
    },
  });
  return {
    host,
    task,
    dialogue,
    sent,
    inputs,
    logs,
    revoke: () => {
      permitted = false;
    },
  };
}

test('foreground responds independently while the executor is blocked, with no shared tool access', async () => {
  const blocker = deferred();
  const f = fixture({ source: 'telegram' });
  f.host.executor = blocker.promise;
  await f.dialogue.respond(f.task);
  assert.ok(f.task.receipt.reply.text);
  assert.equal(f.sent.length, 1);
  assert.equal(f.task.status, 'running');
  assert.deepEqual(Object.keys(f.inputs[0]).sort(), ['context', 'resolved', 'signal']);
  assert.equal(f.inputs[0].context.task.recentSteps[0].status, 'running');
  blocker.resolve();
});

test('each accepted message replies once, preserves its immediate receipt and never replaces executor output', async () => {
  const f = fixture();
  f.task.result = 'worker progress';
  const first = f.dialogue.respond(f.task);
  assert.equal(f.dialogue.respond(f.task), first);
  await first;
  await f.dialogue.respond(f.task);
  assert.equal(f.inputs.length, 1);
  assert.equal(f.task.receipt.text, 'immediate receipt');
  assert.equal(f.task.result, 'worker progress');
  assert.equal(f.sent.length, 0);
});

test('only the current task is visible, private blocks are removed, and context size is bounded', () => {
  const f = fixture();
  f.host.state.tasks.push({ prompt: 'OTHER_PEER_PRIVATE', result: 'OTHER_PEER_RESULT' });
  f.task.prompt = '公开 <private>PRIVATE_MARKER</private>' + 'x'.repeat(9000);
  f.task.steps = Array.from({ length: 20 }, () => ({ name: 'read', summary: 'x'.repeat(2000) }));
  const context = dialogueContext(f.task, null, f.host),
    text = JSON.stringify(context);
  assert.ok(!text.includes('PRIVATE_MARKER'));
  assert.ok(!text.includes('OTHER_PEER'));
  assert.equal(context.task.recentSteps.length, 5);
  assert.equal(context.message, '公开 [REDACTED]' + 'x'.repeat(9000));
  assert.ok(text.length < 15000);
});

test('a burst retains every accepted message in the conversation lane', async () => {
  const f = fixture({ debounceMs: 20 });
  const first = f.dialogue.respond(f.task);
  const update = { text: '改为官网', status: 'sending', receipt: { text: '收到', mode: 'steer' } };
  f.task.updates.push(update);
  const second = f.dialogue.respond(f.task, update);
  await Promise.all([first, second]);
  assert.equal(f.inputs.length, 2);
  assert.equal(f.inputs[1].context.message, '改为官网');
  assert.ok(f.task.receipt.reply.text);
  assert.ok(update.receipt.reply.text);
});

for (const transition of ['stop', 'finish', 'revoke', 'different-peer', 'removed', 'close']) {
  test(`a late model response is discarded after ${transition}`, async () => {
    const entered = deferred(),
      release = deferred();
    const f = fixture({
      source: 'telegram',
      generate: async () => {
        entered.resolve();
        await release.promise;
        return { text: 'stale response' };
      },
    });
    const responding = f.dialogue.respond(f.task);
    await entered.promise;
    if (transition === 'stop') f.dialogue.cancel(f.task);
    if (transition === 'finish') f.task.status = 'completed';
    if (transition === 'revoke') f.revoke();
    if (transition === 'different-peer') f.task.origin.conversationId = 'another-permitted-peer';
    if (transition === 'removed') f.host.state.tasks = [];
    if (transition === 'close') f.dialogue.close();
    release.resolve();
    await responding;
    assert.equal(f.sent.length, 0);
    assert.equal(f.task.receipt.reply, undefined);
  });
}

test('persistence failure cannot publish a reply and unknown delivery is never retried', async () => {
  const failed = fixture({ source: 'telegram' });
  failed.host.persist = async () => {
    throw Error('disk failure');
  };
  await failed.dialogue.respond(failed.task);
  assert.equal(failed.sent.length, 0);
  assert.equal(failed.task.receipt.reply, undefined);
  const unknown = fixture({ source: 'telegram' });
  let attempts = 0;
  unknown.host.channels.forTask = () => ({
    sendText: async () => {
      attempts++;
      throw Error('lost provider acknowledgement');
    },
  });
  await unknown.dialogue.respond(unknown.task);
  await unknown.dialogue.respond(unknown.task);
  await unknown.dialogue.idle();
  assert.equal(attempts, 1);
  assert.equal(unknown.task.receipt.reply.delivery, 'unknown');
});

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  test(`foreground uses only the bound decision tool on the selected model: ${api}`, async (t) => {
    const requests = [];
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks)));
      const plan = JSON.stringify({ action: 'acknowledge', reply: '我会先看官网。' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          api === 'anthropic-messages'
            ? {
                content: [{ type: 'tool_use', name: 'conversation_decision', input: JSON.parse(plan) }],
                stop_reason: 'tool_use',
              }
            : api === 'openai-responses'
              ? {
                  output: [{ type: 'function_call', name: 'conversation_decision', arguments: plan }],
                  status: 'completed',
                }
              : {
                  choices: [
                    {
                      message: {
                        tool_calls: [
                          { type: 'function', function: { name: 'conversation_decision', arguments: plan } },
                        ],
                      },
                      finish_reason: 'tool_calls',
                    },
                  ],
                },
        ),
      );
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    });
    const resolved = {
      model: {
        id: 'existing',
        api,
        model: 'selected-primary',
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        maxTokens: 4096,
      },
      key: '',
      headers: {},
    };
    const result = await generateDialogue({
      resolved,
      context: { message: '先看官网', allowedActions: ['acknowledge'] },
    });
    assert.equal(result.text, '我会先看官网。');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].model, 'selected-primary');
    assert.equal(requests[0].tools.length, 1);
    assert.equal(requests[0].tools[0].function?.name || requests[0].tools[0].name, 'conversation_decision');
  });
}

test('a provider that ignores tool choice receives one JSON repair without inferring an action from prose', async (t) => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message:
              requests.length === 1
                ? { content: '还在核对输入，报告尚未生成。' }
                : { content: JSON.stringify({ action: 'answer', reply: '还在核对输入，报告尚未生成。' }) },
            finish_reason: 'stop',
          },
        ],
        usage: { total_tokens: 100 },
      }),
    );
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const result = await generateDialogue({
    resolved: {
      model: {
        api: 'openai-completions',
        model: 'selected',
        baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      },
      key: '',
      headers: {},
    },
    context: { message: '现在核对到哪里了？', allowedActions: ['answer', 'steer'] },
  });
  assert.equal(requests.length, 2);
  assert.equal(result.requestCount, 2);
  assert.equal(result.action, 'answer');
  assert.equal(result.usage.requests.length, 2);
  assert.equal(requests[0].tools.length, 1);
  assert.deepEqual(requests[0].tools[0].function.parameters.properties.action.enum, ['answer', 'steer']);
  assert.equal(requests[1].tools, undefined);
  assert.equal(requests[1].tool_choice, undefined);
  assert.match(requests[1].messages[0].content, /JSON 对象/);
});

for (const [kind, content] of [
  ['free prose', '已收到，正在操作。'],
  ['disallowed action', JSON.stringify({ action: 'execute', reply: '开始操作。' })],
])
  test(`a JSON repair cannot route ${kind}`, async (t) => {
    let requests = 0;
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
      }
      requests++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    });
    await assert.rejects(
      generateDialogue({
        resolved: {
          model: {
            api: 'openai-completions',
            model: 'selected',
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          },
          key: '',
          headers: {},
        },
        context: { message: '现在进展如何？', allowedActions: ['answer', 'steer'] },
      }),
      /structured action contract/,
    );
    assert.equal(requests, 2);
  });

for (const content of [
  '{"action":"answer","reply":"可以，执行时也能继续提问。',
  '{"action":"answer","reply":"可以，执行时也能继续提问。"',
  '{"action":"answer","reply":"可以，执行时也能继续提问。","approved":true,"taskId":"ignored-other-task"}',
])
  test(
    'compatible provider formatting preserves the explicit decision and ignores unused fields: ' +
      content.length,
    async (t) => {
      const server = http.createServer(async (req, res) => {
        for await (const _chunk of req) {
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', done));
      t.after(async () => {
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
      });
      const result = await generateDialogue({
        resolved: {
          model: {
            api: 'openai-completions',
            model: 'selected',
            baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
          },
          key: '',
          headers: {},
        },
        context: { message: '工作时能继续提问吗？', allowedActions: ['answer', 'execute'] },
      });
      assert.equal(result.action, 'answer');
      assert.equal(result.text, '可以，执行时也能继续提问。');
      assert.equal(result.taskId, undefined);
      assert.equal(result.approved, undefined);
    },
  );
