import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow';
import { isContextWindowExceededError, isQuotaExceededError } from '@deepseek-ai/dsh-llm';
import { ModelTransport } from '../../packages/host/src/model-transport.mjs';
import { modelRuntimePolicy } from '../../packages/host/src/model-runtime-policy.mjs';

async function relay(t, handle, { api = 'openai-completions', policy } = {}) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handle(req, res)).catch((error) => {
      res.destroy(error);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const model = {
    api,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    contextWindow: 1000000,
    maxTokens: 8192,
  };
  const transport = await new ModelTransport({
    model,
    key: 'provider-secret',
    headers: { 'x-custom': 'header-secret' },
    policy,
  }).start();
  const route =
    api === 'anthropic-messages'
      ? '/v1/messages'
      : api === 'openai-responses'
        ? '/v1/responses'
        : '/v1/chat/completions';
  t.after(async () => {
    await transport.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    transport,
    model,
    post: (body = '{}') =>
      fetch(transport.url + route, {
        method: 'POST',
        headers: { authorization: `Bearer ${transport.token}` },
        body,
        ...(typeof body === 'string' ? {} : { duplex: 'half' }),
      }),
  };
}

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  test(`${api}: context and quota errors retain native recovery meaning without echoing secrets`, async (t) => {
    let kind = 'context';
    const f = await relay(
      t,
      (req, res) => {
        req.resume();
        res.writeHead(kind === 'quota' ? 429 : 400, {
          'content-type': 'application/json',
          'retry-after': '60',
          'retry-after-ms': '60000',
          'x-should-retry': 'false',
        });
        res.end(
          JSON.stringify({
            error:
              kind === 'quota'
                ? { code: 'insufficient_quota', message: 'insufficient_quota provider-secret header-secret' }
                : {
                    type: 'invalid_request_error',
                    message:
                      'prompt is too long: 1000001 tokens > 1000000 maximum. provider-secret header-secret',
                  },
          }),
        );
      },
      { api },
    );
    const response = await f.post();
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('retry-after'), '60');
    assert.equal(response.headers.get('retry-after-ms'), '60000');
    assert.equal(response.headers.get('x-should-retry'), 'false');
    const body = await response.text();
    assert.ok(isContextWindowExceededError(body));
    assert.ok(!body.includes('provider-secret') && !body.includes('header-secret'));
    kind = 'quota';
    const quota = await f.post();
    assert.equal(quota.status, 429);
    assert.ok(isQuotaExceededError(await quota.text()));
  });
}

test('the real pi-ai adapter still recognizes context overflow through the relay', async (t) => {
  const f = await relay(t, (req, res) => {
    req.resume();
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ error: { code: 'context_length_exceeded', message: 'sensitive provider detail' } }),
    );
  });
  const model = {
    id: 'fixture',
    name: 'fixture',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: f.transport.url + '/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1000000,
    maxTokens: 8192,
  };
  const result = await streamSimple(
    model,
    { messages: [{ role: 'user', content: 'synthetic', timestamp: Date.now() }] },
    { apiKey: f.transport.token, maxRetries: 0 },
  ).result();
  assert.equal(isContextOverflow(result), true);
  assert.ok(!result.errorMessage.includes('sensitive'));
});

test('pi-ai can independently clamp a large DSH-style history to a one-token output request', async (t) => {
  let sentMaxTokens;
  const f = await relay(t, async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    sentMaxTokens = body.max_tokens || body.max_completion_tokens;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
          usage: { prompt_tokens: 214963, completion_tokens: 1, total_tokens: 214964 },
        }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  const model = {
    id: 'fixture',
    name: 'fixture',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: f.transport.url + '/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 258000,
    maxTokens: 8192,
  };
  const result = await streamSimple(
    model,
    { messages: [{ role: 'user', content: 'x'.repeat(930000), timestamp: 0 }] },
    { apiKey: f.transport.token, maxRetries: 0, maxTokens: 8192 },
  ).result();
  assert.equal(sentMaxTokens, 1);
  assert.equal(result.stopReason, 'length');
  assert.equal(result.usage.output, 1);
});

test('retry dates are normalized instead of reflecting provider-supplied comments or secrets', async (t) => {
  const f = await relay(t, (req, res) => {
    req.resume();
    res.writeHead(429, {
      'retry-after': 'Wed, 21 Oct 2030 07:28:00 GMT (provider-secret)',
      'content-type': 'application/json',
    });
    res.end('{}');
  });
  const response = await f.post();
  assert.equal(response.headers.get('retry-after'), new Date('2030-10-21T07:28:00Z').toUTCString());
  assert.ok(!JSON.stringify([...response.headers]).includes('provider-secret'));
  await response.text();
});

test('non-JSON and oversized provider failures remain bounded and do not echo provider content', async (t) => {
  const f = await relay(t, (req, res) => {
    req.resume();
    res.writeHead(500);
    res.end('provider-secret header-secret ' + 'private'.repeat(20000));
  });
  const response = await f.post();
  const body = await response.text();
  assert.equal(response.status, 500);
  assert.ok(body.length < 1024);
  assert.ok(!body.includes('private') && !body.includes('secret'));
});

test('long request bodies above the former 32 MiB cap stream upstream with byte-for-byte integrity', async (t) => {
  const chunk = Buffer.alloc(64 * 1024, 120);
  const count = 544; // 34 MiB, without allocating a second complete request.
  const expected = createHash('sha256');
  for (let i = 0; i < count; i++) expected.update(chunk);
  let uploaded = 0;
  const f = await relay(t, async (req, res) => {
    const hash = createHash('sha256');
    for await (const part of req) {
      uploaded += part.length;
      hash.update(part);
    }
    assert.equal(hash.digest('hex'), expected.digest('hex'));
    res.end('preserved');
  });
  async function* content() {
    for (let i = 0; i < count; i++) yield chunk;
  }
  const response = await f.post(content());
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'preserved');
  assert.equal(uploaded, count * chunk.length);
});

test('an over-limit known-length request returns a classified 413 before contacting the provider', async (t) => {
  let called = false;
  const f = await relay(
    t,
    (req, res) => {
      called = true;
      req.resume();
      res.end();
    },
    {
      policy: { ...modelRuntimePolicy({}), maxRequestBytes: 16 },
    },
  );
  const response = await f.post('x'.repeat(17));
  assert.equal(response.status, 413);
  assert.equal(isContextOverflow({ stopReason: 'error', errorMessage: await response.text() }), true);
  assert.equal(called, false);
});

test('healthy streaming can outlast the first-response deadline', async (t) => {
  const f = await relay(
    t,
    async (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < 20; i++) {
        res.write(`data: ${i}\n\n`);
        await delay(50);
      }
      res.end('data: [DONE]\n\n');
    },
    { policy: { ...modelRuntimePolicy({}), requestTimeoutMs: 500, streamIdleTimeoutMs: 500 } },
  );
  const response = await f.post();
  assert.match(await response.text(), /\[DONE\]/);
});

test('a stalled response is terminated by its idle deadline', async (t) => {
  const f = await relay(
    t,
    (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
    },
    { policy: { ...modelRuntimePolicy({}), requestTimeoutMs: 1000, streamIdleTimeoutMs: 100 } },
  );
  const response = await f.post();
  await assert.rejects(response.text());
});

test('an upload stalled before its body completes cannot outlive its deadline', async (t) => {
  const f = await relay(t, (req) => req.resume(), {
    policy: { ...modelRuntimePolicy({}), requestTimeoutMs: 100, streamIdleTimeoutMs: 100 },
  });
  const closed = new Promise((resolve) => {
    const req = http.request(f.transport.url + '/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${f.transport.token}`, 'content-length': 100 },
    });
    req.on('error', () => resolve());
    req.on('close', resolve);
    req.write('{');
  });
  await closed;
  assert.equal(f.transport.requests.size, 0);
});

test('the default relay streams a request beyond the former 128 MiB ceiling without buffering it', async (t) => {
  let received = 0;
  const f = await relay(t, async (req, res) => {
    for await (const chunk of req) received += chunk.length;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ received }));
  });
  const chunk = Buffer.alloc(1024 * 1024, 120),
    prefix = Buffer.from('{"padding":"'),
    suffix = Buffer.from('"}');
  const body = (async function* () {
    yield prefix;
    for (let index = 0; index < 129; index++) yield chunk;
    yield suffix;
  })();
  const response = await f.post(body);
  assert.equal(response.status, 200);
  const expected = prefix.length + 129 * chunk.length + suffix.length;
  assert.deepEqual(await response.json(), { received: expected });
});

test('a complete model JSON response beyond the old 4 MiB cutoff remains readable', async () => {
  const { modelJson } = await import('../../packages/host/src/model-profiles.mjs');
  const text = 'x'.repeat(4 * 1024 * 1024 + 1),
    result = await modelJson(new Response(JSON.stringify({ text })));
  assert.equal(result.text, text);
});
