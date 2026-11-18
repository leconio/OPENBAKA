import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { test } from 'node:test';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { createHostProxy, normalizeNetworkProxy } from '../../packages/host/src/network-proxy.mjs';
import { ModelProfiles } from '../../packages/host/src/model-profiles.mjs';
import { ModelTransport } from '../../packages/host/src/model-transport.mjs';
import { proxyFixture } from '../support/proxy-fixture.mjs';

test('proxy settings accept default, hostname and IPv6 and reject malformed or credential-bearing addresses', () => {
  const setting = { type: 'http', host: ' Proxy.Example ', port: 8080 };
  assert.equal(normalizeNetworkProxy(null), null);
  assert.deepEqual(normalizeNetworkProxy(setting), { ...setting, host: 'proxy.example' });
  assert.deepEqual(normalizeNetworkProxy({ ...setting, type: 'socks5', host: '::1' }), {
    type: 'socks5',
    host: '[::1]',
    port: 8080,
  });
  for (const host of [
    '',
    'bad host',
    'http://proxy.example',
    'user:secret@proxy.example',
    'proxy.example:80',
    'a/b',
  ])
    assert.throws(() => normalizeNetworkProxy({ ...setting, host }));
  for (const port of [0, 65536, 2.5, '8080'])
    assert.throws(() => normalizeNetworkProxy({ ...setting, port }));
  assert.throws(() => normalizeNetworkProxy({ ...setting, type: 'https' }));
});

test(
  'model discovery and generation and native HTTP use the saved route, while loopback stays direct',
  { timeout: 25000 },
  async (t) => {
    const fixture = await proxyFixture();
    const setProxy = createHostProxy();
    new Headers();
    const defaults = { dispatcher: getGlobalDispatcher(), http: http.globalAgent, https: https.globalAgent };
    const direct = new Agent({
      connect: {
        lookup: (_host, options, done) => {
          if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]);
          else done(null, '127.0.0.1', 4);
        },
      },
    });
    setGlobalDispatcher(direct);
    const model = { baseUrl: `${fixture.origin}/v1`, model: 'proxy-fixture' };
    const profiles = new ModelProfiles({ vault: {}, read: () => [] });
    const relay = await new ModelTransport({ model, key: '', headers: {} }).start();
    t.after(async () => {
      setProxy(null);
      setGlobalDispatcher(defaults.dispatcher);
      await relay.close();
      await fixture.close();
      await direct.destroy();
    });

    for (const type of ['http', 'socks5']) {
      setProxy(fixture.config[type]);
      const { models } = await profiles.discover(model);
      assert.deepEqual(
        models.map((item) => item.id),
        ['proxy-fixture'],
      );
      const response = await fetch(`${relay.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${relay.token}` },
        body: '{}',
        signal: AbortSignal.timeout(5000),
      });
      assert.equal((await response.json()).choices[0].message.content, 'proxy fixture reply');
      const raw = await new Promise((resolve, reject) => {
        http
          .get(`${fixture.origin}/node-http`, { signal: AbortSignal.timeout(5000) }, (reply) => {
            reply.resume();
            resolve(reply.statusCode);
          })
          .on('error', reject);
      });
      assert.equal(raw, 200);
      const tunneled = fixture.routes[type].length;
      assert.ok(tunneled >= 2);
      await (await fetch(`${fixture.local}/loopback`, { signal: AbortSignal.timeout(5000) })).text();
      assert.equal(fixture.routes[type].length, tunneled);
    }
    assert.deepEqual(fixture.routes.http, ['/v1/models', '/v1/chat/completions', '/node-http']);
    assert.deepEqual(
      fixture.requests.map(({ path }) => path),
      [
        '/v1/models',
        '/v1/chat/completions',
        '/node-http',
        '/loopback',
        '/v1/models',
        '/v1/chat/completions',
        '/node-http',
        '/loopback',
      ],
    );

    // The origin responds directly, but a rejected manual route must fail the request.
    setProxy({ ...fixture.config.http, port: Number(new URL(fixture.local).port) });
    const before = fixture.requests.length;
    await assert.rejects(() => profiles.discover(model));
    assert.equal(fixture.requests.length, before + 1);
    assert.equal(fixture.requests.at(-1).path, `${fixture.origin}/v1/models`);
    setProxy(null);
    assert.equal(getGlobalDispatcher(), direct);
    assert.equal(http.globalAgent, defaults.http);
    assert.equal(https.globalAgent, defaults.https);
    assert.equal((await profiles.discover(model)).models[0].id, 'proxy-fixture');
  },
);
