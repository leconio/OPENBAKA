import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DataSharing } from '../../packages/host/src/data-sharing.mjs';
import { ModelTransport } from '../../packages/host/src/model-transport.mjs';
import { Channels } from '../../packages/host/src/channels.mjs';
import { storeProfile, storeManifest, validateStoreProfile } from '../../scripts/lib/windows-store.mjs';
import { privacyHtml } from '../../packages/shared/src/privacy-policy.mjs';
import { ModelProfiles } from '../../packages/host/src/model-profiles.mjs';
import { DecisionModel } from '../../packages/host/src/decision-model.mjs';
import { generateDialogue } from '../../packages/host/src/conversation-agent.mjs';

function fixture() {
  const model = {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'synthetic-cloud',
    encryptedKey: 'never-project-this',
  };
  const host = {
    distribution: {
      edition: 'microsoft-store',
      privacyRevision: '2026-11-08',
      disabledChannels: ['whatsapp'],
    },
    state: {
      dataSharing: { grants: {} },
      decisionModel: { enabled: false },
      channelAccounts: {},
      wechat: {},
    },
    selectedModel: () => model,
    persist: async () => {},
    changed() {},
  };
  return { host, model, sharing: new DataSharing(host) };
}

test('Store consent covers exact model destinations and excludes keys', async () => {
  const { host, model, sharing } = fixture();
  assert.throws(() => sharing.assert(model), /确认/);
  const first = sharing.snapshot();
  assert.equal(first.accepted, false);
  assert.ok(!JSON.stringify(first).includes(model.encryptedKey));
  await sharing.accept(first.token);
  assert.doesNotThrow(() => sharing.assert({ ...model, api: 'openai-completions' }));
  model.model = 'different-cloud';
  assert.equal(sharing.snapshot().accepted, false);
  await assert.rejects(sharing.accept(first.token), /变化/);
  await sharing.accept(sharing.snapshot().token);
  host.state.decisionModel = { enabled: true, endpoint: 'https://example.invalid/choose', model: 'decision' };
  assert.equal(sharing.snapshot().accepted, false);
  assert.throws(() => sharing.assert(model, host.state.decisionModel), /确认/);
});

test('Store rejects remote HTTP before using a model key and permits loopback HTTP', async () => {
  const { host, model, sharing } = fixture();
  const profiles = new ModelProfiles({
    vault: { open: async () => assert.fail('The insecure endpoint must be rejected before reading a key') },
    read: () => [{ ...model, id: 'review-model' }],
    storeEdition: true,
  });
  await assert.rejects(
    profiles.resolve({ id: 'review-model', baseUrl: 'http://example.invalid/v1' }),
    /HTTPS/,
  );
  assert.equal((await profiles.resolve({ id: 'review-model', clearKey: true })).model.baseUrl, model.baseUrl);
  const decision = new DecisionModel({ storeEdition: true, vault: {} });
  await assert.rejects(
    decision.prepare({ enabled: true, provider: 'custom', endpoint: 'http://example.invalid', model: 'x' }),
    /HTTPS/,
  );
  host.state.decisionModel = { enabled: true, endpoint: 'http://localhost.example.invalid', model: 'x' };
  assert.throws(() => sharing.description(), /HTTPS/);
});

test('Store foreground coordination does not retry or delegate a provider-filtered response', async (t) => {
  let requests = 0;
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests++;
    assert.match(JSON.parse(body).messages[0].content, /Microsoft Store edition/);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'content_filter', message: { content: null } }] }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  await assert.rejects(
    generateDialogue({
      resolved: {
        model: {
          api: 'openai-completions',
          model: 'fixture',
          baseUrl: `http://127.0.0.1:${upstream.address().port}`,
        },
      },
      context: { allowedActions: ['answer', 'execute'] },
      storeEdition: true,
    }),
    { code: 'STORE_MODEL_FILTERED' },
  );
  assert.equal(requests, 1);
});

test('failed or pending consent persistence never grants a request', async () => {
  const { host, model, sharing } = fixture();
  let complete;
  host.persist = () =>
    new Promise((resolve) => {
      complete = resolve;
    });
  const accepting = sharing.accept(sharing.snapshot().token);
  assert.throws(() => sharing.assert(model), /确认/);
  complete();
  await accepting;
  host.persist = async () => {};
  await sharing.revoke();
});

test('consent write failure rolls back and revoke stays blocked on write failure', async () => {
  const { host, model, sharing } = fixture();
  host.persist = async () => {
    throw Error('synthetic disk failure');
  };
  await assert.rejects(sharing.accept(sharing.snapshot().token), /disk failure/);
  assert.throws(() => sharing.assert(model), /确认/);
  host.persist = async () => {};
  await sharing.accept(sharing.snapshot().token);
  let stopped;
  host.activeTask = { id: 'synthetic-task', model };
  host.stopTask = async (id) => {
    stopped = id;
  };
  host.persist = async () => {
    throw Error('synthetic disk failure');
  };
  await assert.rejects(sharing.revoke(), /disk failure/);
  assert.equal(stopped, 'synthetic-task');
  assert.throws(() => sharing.assert(model), /确认/);
});

test('revocation racing with a consent write cannot restore access', async () => {
  const { host, model, sharing } = fixture();
  let finish;
  let writes = 0;
  host.persist = () =>
    ++writes === 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve();
  const accepting = sharing.accept(sharing.snapshot().token);
  await sharing.revoke();
  finish();
  await accepting;
  assert.throws(() => sharing.assert(model), /确认/);
});

test('real model request relay blocks all payloads before upstream when consent is absent or revoked', async (t) => {
  const { model, sharing } = fixture();
  let received = 0;
  const upstream = http.createServer((req, res) => {
    received++;
    req.resume();
    res.setHeader('content-type', 'application/json');
    res.end('{}');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  model.baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  const relay = await new ModelTransport({
    model,
    key: 'synthetic-key',
    headers: {},
    beforeRequest: () => sharing.assert(model),
  }).start();
  t.after(async () => {
    await relay.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });
  const post = () =>
    fetch(relay.url + '/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${relay.token}` },
      body: '{"messages":[{"content":"synthetic private task"}]}',
    });
  assert.equal((await post()).status, 403);
  assert.equal(received, 0);
  await sharing.accept(sharing.snapshot().token);
  assert.equal((await post()).status, 200);
  assert.equal(received, 1);
  await sharing.revoke();
  assert.equal((await post()).status, 403);
  assert.equal(received, 1);
});

test('Store channels cannot be listed, restored or invoked as WhatsApp', async () => {
  const { host } = fixture();
  const channels = new Channels(host);
  assert.ok(!channels.adapters.has('whatsapp'));
  assert.throws(() => channels.get('whatsapp'), /不存在/);
  await assert.rejects(channels.command('channels.login', { channelId: 'whatsapp' }), /不存在/);
  host.distribution = { edition: 'direct' };
  assert.ok(new Channels(host).adapters.has('whatsapp'));
});

test('packaged channels keep manual QQ credentials and block the QR login command', async () => {
  const { host } = fixture();
  host.distribution = { edition: 'direct', disabledChannels: ['whatsapp'], disabledQrLogins: ['qq'] };
  const channels = new Channels(host);
  const qq = channels.get('qq').publicState();
  assert.equal(qq.qrLogin, false);
  assert.deepEqual(
    qq.fields.map(({ id }) => id),
    ['appId', 'appSecret'],
  );
  await assert.rejects(channels.command('channels.login', { channelId: 'qq' }));
  assert.equal(channels.adapters.has('whatsapp'), false);
});

test('manifest uses the configured Partner Center identity and privacy supports Store text or an actual HTTPS URL', async () => {
  const template = await storeProfile();
  const manifest = storeManifest(template, '0.4.1');
  assert.match(manifest, /Name="Example\.OPENBAKA"/);
  assert.match(manifest, /Publisher="CN=00000000-0000-0000-0000-000000000000"/);
  assert.match(manifest, /Version="0\.4\.1\.0"/);
  assert.match(manifest, /TrustLevel="mediumIL"/);
  assert.doesNotMatch(manifest, /allowElevation|unvirtualizedResources|runFullTrustAdmin/);
  assert.throws(() => storeManifest(template, '0.4.1.2'));
  assert.throws(() => validateStoreProfile(template, { submission: true }), /Partner Center/);
  const profile = {
    ...template,
    storeId: '9TESTSTOREAB',
    identityName: 'Fixture.Openbaka',
    publisher: 'CN=12345678-1234-1234-1234-1234567890AB',
    supportEmail: 'store@example.test',
  };
  assert.doesNotThrow(() =>
    validateStoreProfile(
      { ...profile, privacyPolicyMode: 'store-text', privacyPolicyUrl: null },
      { submission: true },
    ),
  );
  assert.throws(
    () =>
      validateStoreProfile(
        { ...profile, privacyPolicyMode: 'url', privacyPolicyUrl: null },
        { submission: true },
      ),
    /HTTPS/,
  );
  assert.throws(
    () =>
      validateStoreProfile(
        { ...profile, privacyPolicyMode: 'url', privacyPolicyUrl: 'http://example.invalid/privacy' },
        { submission: true },
      ),
    /HTTPS/,
  );
  const html = privacyHtml(profile);
  assert.ok(html.includes('store@example.test'));
  assert.ok(html.includes('Ollama'));
});
