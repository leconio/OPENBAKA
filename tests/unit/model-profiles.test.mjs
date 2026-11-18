import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ModelProfiles,
  publicModel,
  modelBase,
  endpointFor,
  modelFingerprint,
} from '../../packages/host/src/model-profiles.mjs';
import { ModelTransport } from '../../packages/host/src/model-transport.mjs';
import { publicTask } from '../../packages/host/src/storage.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
function vault() {
  const values = new Map();
  return {
    seal: async (value) => {
      const id = 'cipher-' + values.size;
      values.set(id, value);
      return id;
    },
    open: async (id) => {
      assert.ok(values.has(id));
      return values.get(id);
    },
  };
}
async function service(callback) {
  const calls = [],
    server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      calls.push({ path: req.url, headers: req.headers, body });
      try {
        await callback(req, res, body);
      } catch (error) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: { message: error.message } }));
      }
    });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    calls,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
const json = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const profile = (baseUrl, api = 'openai-completions') => ({
  name: 'Test profile',
  baseUrl,
  api,
  model: 'matrix-model',
  vision: true,
  key: 'test-provider-key',
  headers: [
    { name: 'X-Gateway-Token', value: 'test-header-secret' },
    { name: 'X-Tenant', value: 'engineering' },
  ],
});

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  test(`${api}: discovery and probe send the configured key, multiple headers, native path and tool schema`, async () => {
    const upstream = await service((req, res, body) => {
      if (req.method === 'GET')
        return json(res, {
          data: [
            {
              id: 'matrix-model',
              input_modalities: ['text', 'image'],
              capabilities: { tool_calling: { supported: true } },
              context_window: 65536,
            },
          ],
        });
      const code = JSON.stringify(body).match(/[0-9a-f]{8}-[0-9a-f-]{27}/)?.[0];
      assert.ok(code);
      if (api === 'anthropic-messages')
        return json(res, {
          content: [{ type: 'tool_use', name: 'kaka_connection_check', input: { code } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      if (api === 'openai-responses')
        return json(res, {
          output: [
            { type: 'function_call', name: 'kaka_connection_check', arguments: JSON.stringify({ code }) },
          ],
          usage: { total_tokens: 2 },
        });
      json(res, {
        choices: [
          {
            message: {
              tool_calls: [
                { function: { name: 'kaka_connection_check', arguments: JSON.stringify({ code }) } },
              ],
            },
          },
        ],
        usage: { total_tokens: 2 },
      });
    });
    try {
      const profiles = new ModelProfiles({ vault: vault(), read: () => [] }),
        draft = profile(upstream.url + '/gateway/v1', api);
      const discovered = await profiles.discover({ ...draft, model: '' });
      assert.deepEqual(discovered.models[0], {
        id: 'matrix-model',
        name: 'matrix-model',
        vision: true,
        contextWindow: 65536,
      });
      const result = await profiles.probe(draft);
      assert.equal(result.verified, true);
      for (const call of upstream.calls) {
        assert.equal(call.headers['x-gateway-token'], 'test-header-secret');
        assert.equal(call.headers['x-tenant'], 'engineering');
        if (api === 'anthropic-messages') {
          assert.equal(call.headers['x-api-key'], 'test-provider-key');
          assert.equal(call.headers['anthropic-version'], '2023-06-01');
        } else assert.equal(call.headers.authorization, 'Bearer test-provider-key');
      }
      assert.equal(upstream.calls[0].path, '/gateway/v1/models');
      assert.equal(
        upstream.calls[1].path,
        api === 'anthropic-messages'
          ? '/gateway/v1/messages'
          : api === 'openai-responses'
            ? '/gateway/v1/responses'
            : '/gateway/v1/chat/completions',
      );
      if (api === 'openai-responses') {
        assert.equal(upstream.calls[1].body.store, false);
        assert.equal(upstream.calls[1].body.tools[0].type, 'function');
      }
      if (api === 'anthropic-messages')
        assert.equal(upstream.calls[1].body.tools[0].input_schema.type, 'object');
    } finally {
      await upstream.close();
    }
  });
}
test('custom authentication overrides generated auth, and disabled headers are not sent', async () => {
  const p = new ModelProfiles({ vault: vault(), read: () => [] });
  const upstream = await service((req, res) => json(res, { data: [] }));
  try {
    await p.discover({
      ...profile(upstream.url + '/v1'),
      headers: [
        { name: 'Authorization', value: 'Bearer gateway-key' },
        { name: 'X-Disabled', value: 'must-not-leave', enabled: false },
      ],
    });
    assert.equal(upstream.calls[0].headers.authorization, 'Bearer gateway-key');
    assert.equal(upstream.calls[0].headers['x-disabled'], undefined);
  } finally {
    await upstream.close();
  }
});
test('header values and API keys are encrypted, retained independently, removable and absent from task snapshots', async () => {
  const v = vault();
  let stored = [];
  const p = new ModelProfiles({ vault: v, read: () => stored });
  const draft = profile('http://localhost:11434/v1'),
    resolved = await p.resolve(draft);
  stored = [await p.store(draft, resolved)];
  assert.ok(!JSON.stringify(stored).includes('test-provider-key'));
  assert.ok(!JSON.stringify(stored).includes('test-header-secret'));
  const visible = publicModel(stored[0], true);
  assert.equal(visible.hasKey, true);
  assert.equal(visible.headers[0].hasValue, true);
  assert.equal(visible.encryptedKey, undefined);
  assert.equal(visible.headers[0].encryptedValue, undefined);
  const edit = { ...visible, key: '', headers: visible.headers.map((h) => ({ ...h, value: '' })) };
  const again = await p.resolve(edit);
  assert.equal(again.key, 'test-provider-key');
  assert.equal(again.headers['x-gateway-token'], 'test-header-secret');
  const changed = await p.resolve({
    ...edit,
    headers: [{ ...edit.headers[0], name: 'X-New-Name' }],
    clearKey: true,
  });
  assert.equal(changed.key, '');
  assert.equal(changed.headers['x-new-name'], 'test-header-secret');
  assert.equal(changed.headers['x-tenant'], undefined);
  const task = publicTask({ id: 'task', model: stored[0] });
  assert.ok(!JSON.stringify(task).includes('encrypted'));
  assert.ok(!JSON.stringify(task).includes('test-header-secret'));
});
test('invalid header names, duplicates, control characters and limits fail before a request', async () => {
  const p = new ModelProfiles({ vault: vault(), read: () => [] }),
    draft = profile('http://localhost/v1');
  for (const headers of [
    [{ name: 'bad name', value: 'x' }],
    [{ name: 'HOST', value: 'x' }],
    [
      { name: 'X-A', value: 'one' },
      { name: 'x-a', value: 'two' },
    ],
    [{ name: 'X-A', value: 'secret\r\nInjected: yes' }],
    Array.from({ length: 21 }, (_, i) => ({ name: 'X-' + i, value: 'x' })),
  ])
    await assert.rejects(p.resolve({ ...draft, headers }));
  await assert.rejects(p.resolve({ ...draft, baseUrl: 'https://key:secret@example.test/v1' }));
  await assert.rejects(p.resolve({ ...draft, baseUrl: 'https://example.test/v1?api_key=secret' }));
});
test('endpoint normalization preserves gateway prefixes and native Anthropic root semantics', () => {
  assert.equal(
    modelBase('https://gateway.test/prefix/v1/chat/completions'),
    'https://gateway.test/prefix/v1',
  );
  assert.equal(
    endpointFor({ api: 'anthropic-messages', baseUrl: 'https://gateway.test/claude/v1' }),
    'https://gateway.test/claude/v1/messages',
  );
  assert.equal(
    endpointFor({ api: 'openai-responses', baseUrl: 'https://gateway.test/openai/v1/' }),
    'https://gateway.test/openai/v1/responses',
  );
});
test('model metadata with IDs alone remains unknown rather than inferred from its name', async () => {
  const upstream = await service((req, res) => json(res, { data: [{ id: 'gpt-vision-tools-name-only' }] }));
  try {
    const p = new ModelProfiles({ vault: vault(), read: () => [] });
    const result = await p.discover(profile(upstream.url + '/v1'));
    assert.equal(result.models[0].vision, null);
    assert.equal(result.models[0].contextWindow, null);
  } finally {
    await upstream.close();
  }
});
test('error responses do not echo upstream credentials, and redirects never receive them', async () => {
  const upstream = await service((req, res) =>
    json(res, { error: { message: 'echo test-provider-key test-header-secret' } }, 401),
  );
  try {
    const p = new ModelProfiles({ vault: vault(), read: () => [] });
    await assert.rejects(
      p.probe(profile(upstream.url + '/v1')),
      (error) =>
        !error.message.includes('test-provider-key') &&
        !error.message.includes('test-header-secret') &&
        error.message.includes('401'),
    );
  } finally {
    await upstream.close();
  }
  const destination = await service((req, res) => json(res, { data: [] })),
    redirect = await service((req, res) => {
      res.writeHead(302, { location: destination.url + '/models' });
      res.end();
    });
  try {
    const p = new ModelProfiles({ vault: vault(), read: () => [] });
    await assert.rejects(p.discover(profile(redirect.url + '/v1')));
    assert.equal(destination.calls.length, 0);
  } finally {
    await redirect.close();
    await destination.close();
  }
});
for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  test(`${api}: native relay authenticates locally, preserves streaming bytes and injects real credentials only upstream`, async () => {
    const upstream = await service((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"piece":1}\n\n');
      setTimeout(() => res.end('data: [DONE]\n\n'), 10);
    });
    const model = { ...profile(upstream.url + '/v1', api) },
      transport = await new ModelTransport({
        model,
        key: 'test-provider-key',
        headers: { 'x-custom': 'test-header-secret' },
      }).start();
    try {
      const route =
        api === 'anthropic-messages'
          ? '/v1/messages?beta=true'
          : api === 'openai-responses'
            ? '/v1/responses'
            : '/v1/chat/completions';
      const blocked = await fetch(transport.url + route, { method: 'POST', body: '{}' });
      assert.equal(blocked.status, 401);
      assert.equal(upstream.calls.length, 0);
      const response = await fetch(transport.url + route, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + transport.token, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'matrix-model', stream: true }),
      });
      assert.equal(await response.text(), 'data: {"piece":1}\n\ndata: [DONE]\n\n');
      assert.equal(upstream.calls[0].headers['x-custom'], 'test-header-secret');
      assert.equal(upstream.calls[0].path, route);
      assert.ok(!JSON.stringify(upstream.calls[0]).includes(transport.token));
      if (api === 'anthropic-messages')
        assert.equal(upstream.calls[0].headers['x-api-key'], 'test-provider-key');
      else assert.equal(upstream.calls[0].headers.authorization, 'Bearer test-provider-key');
    } finally {
      await transport.close();
      await upstream.close();
    }
  });
}
test('changing protocol, headers or key changes runtime identity; profile label alone does not', () => {
  const base = {
    model: { name: 'one', api: 'openai-completions', baseUrl: 'http://localhost/v1', model: 'test' },
    key: 'one',
    headers: { 'x-a': 'a' },
  };
  assert.equal(
    modelFingerprint(base),
    modelFingerprint({ ...base, model: { ...base.model, name: 'renamed' } }),
  );
  for (const changed of [
    { ...base, key: 'two' },
    { ...base, headers: { 'x-a': 'b' } },
    { ...base, model: { ...base.model, api: 'openai-responses' } },
  ])
    assert.notEqual(modelFingerprint(base), modelFingerprint(changed));
});
test('model save rolls back credentials and default choice when persistence fails', async () => {
  const host = new AppHost({ root: '.', dataDir: '.kaka/model-unit', vault: vault() });
  host.state = { models: [], selectedModel: null };
  host.changed = () => {};
  host.persist = async () => {
    throw Error('disk unavailable');
  };
  await assert.rejects(host.saveModel({ ...profile('http://localhost/v1'), makeDefault: true }));
  assert.deepEqual(host.state.models, []);
  assert.equal(host.state.selectedModel, null);
});

test('saved verification stamps survive label edits and expire when request credentials change', async () => {
  const host = new AppHost({ root: '.', dataDir: '.kaka/model-unit', vault: vault() });
  host.state = { models: [], selectedModel: null };
  host.changed = () => {};
  host.persist = async () => {};
  host.snapshot = () => host.state;
  const draft = profile('http://localhost/v1');
  const resolved = await host.modelProfiles.resolve(draft);
  host.modelChecks.set('proof', {
    fingerprint: modelFingerprint(resolved),
    at: new Date().toISOString(),
    verified: true,
  });
  await host.saveModel({ ...draft, checkToken: 'proof' });
  assert.ok(host.state.models[0].lastCheck?.at);
  const visible = publicModel(host.state.models[0], true);
  await host.saveModel({ ...visible, name: 'Renamed' });
  assert.ok(host.state.models[0].lastCheck?.at);
  await host.saveModel({ ...visible, key: 'changed-key', checkToken: 'proof' });
  assert.equal(host.state.models[0].lastCheck, undefined);
});

test('Anthropic discovery follows authenticated pagination and preserves supplied metadata', async () => {
  const upstream = await service((req, res) =>
    json(
      res,
      req.url.includes('after_id=first')
        ? { data: [{ id: 'second' }], has_more: false }
        : {
            data: [{ id: 'first', capabilities: { image_input: { supported: true } } }],
            has_more: true,
            last_id: 'first',
          },
    ),
  );
  try {
    const p = new ModelProfiles({ vault: vault(), read: () => [] });
    const result = await p.discover(profile(upstream.url + '/v1', 'anthropic-messages'));
    assert.deepEqual(
      result.models.map((model) => model.id),
      ['first', 'second'],
    );
    assert.equal(result.models[0].vision, true);
    assert.equal(result.models[1].vision, null);
    assert.ok(upstream.calls.every((call) => call.headers['x-api-key'] === 'test-provider-key'));
  } finally {
    await upstream.close();
  }
});

test('zero token budgets and invalid API keys fail validation rather than silently choosing defaults', async () => {
  const p = new ModelProfiles({ vault: vault(), read: () => [] }),
    draft = profile('http://localhost/v1');
  for (const invalid of [
    { contextWindow: 0 },
    { maxTokens: 0 },
    { contextWindow: 8192, maxTokens: 8192 },
    { key: 'key with space' },
    { key: '密钥' },
  ])
    await assert.rejects(p.resolve({ ...draft, ...invalid }));
  assert.deepEqual(publicTask({ id: 'legacy', model: null }).model, {});
});
