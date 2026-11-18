import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createBroker } from '../../apps/p2p-broker/server.mjs';

const origin = 'https://mirror.test';
const first = '192.0.2.2';
const second = '192.0.2.3';
const hostKey = 'synthetic-only-host-key';
const signingKey = 'synthetic-only-signing-key';

async function listen(t, options = {}) {
  const server = createBroker({ origin, hostKey, signingKey, proxied: true, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const close = () => {
    for (const socket of sockets) socket.terminate();
    return new Promise((resolve) => server.close(resolve));
  };
  const sockets = [];
  t.after(close);
  return {
    close,
    async api(route, { body, ip = first, auth, headers } = {}) {
      return new Promise((resolve, reject) => {
        const req = request(
          base + route,
          {
            method: body === undefined ? 'GET' : 'POST',
            headers: {
              host: 'mirror.test',
              'x-kaka-client-ip': ip,
              'content-type': 'application/json',
              ...(auth && { authorization: 'Bearer ' + auth }),
              ...headers,
            },
          },
          async (response) => {
            const chunks = [];
            for await (const chunk of response) chunks.push(chunk);
            resolve({
              status: response.statusCode,
              headers: response.headers,
              value: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null,
            });
          },
        );
        req.once('error', reject);
        req.end(body === undefined ? undefined : JSON.stringify(body));
      });
    },
    async signal(id, ticket, ip = first) {
      const socket = new WebSocket(
        base.replace('http', 'ws') + '/p2p/api/rooms/' + id + '/signal',
        ['kaka-p2p', 'ticket.' + ticket],
        {
          headers: { host: 'mirror.test', origin, 'x-kaka-client-ip': ip },
        },
      );
      sockets.push(socket);
      const messages = [];
      const closed = once(socket, 'close');
      socket.on('message', (data) => messages.push(JSON.parse(data)));
      await once(socket, 'open');
      return {
        socket,
        closed,
        send: (value) => socket.send(JSON.stringify(value)),
        async take(type) {
          for (let attempt = 0; attempt < 100; attempt++) {
            const index = messages.findIndex((item) => item.type === type);
            if (index !== -1) return messages.splice(index, 1)[0];
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          throw Error('No signal: ' + type);
        },
      };
    },
  };
}

test('first video binds the viewer IP, same network can resume without storage, and another IP cannot signal', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'kaka-broker-'));
  const options = { database: path.join(directory, 'rooms.sqlite') };
  const broker = await listen(t, options);
  const { api, signal } = broker;
  let restarted;
  try {
    const created = await api('/p2p/api/temporary-rooms', { body: { oneTimeLinks: true, control: true } });
    assert.equal(created.status, 200);
    const { id, url, password, hostTicket, expiresAt } = created.value;
    assert.equal(new URL(url).hash, '#key=' + password);
    assert.equal(created.headers['set-cookie'], undefined);
    const room = '/p2p/api/rooms/' + id;
    const join = (ip, key) => api(room + '/join', { body: { password: key }, ip });
    const consume = (nonce, auth = hostTicket) =>
      api(room + '/consume', { body: { guestNonce: nonce }, auth });
    const viewer = (await join(first, password)).value;
    const stranger = (await join(second, password)).value;
    assert.equal((await join(first, null)).status, 401);
    assert.equal((await api(room, { auth: viewer.ticket, ip: second })).status, 401);
    assert.equal((await (await signal(id, viewer.ticket, second)).closed)[0], 4410);
    const owner = await signal(id, hostTicket, '192.0.2.8');
    await owner.take('ready');
    const guest = await signal(id, viewer.ticket, '::ffff:192.0.2.2');
    assert.equal((await guest.take('ready')).peer, true);
    guest.send({
      type: 'offer',
      generation: 'fixture-generation',
      sdp: 'v=0\r\n',
      guestNonce: 'z'.repeat(24),
    });
    const { guestNonce } = await owner.take('offer');
    assert.notEqual(guestNonce, 'z'.repeat(24));
    assert.equal((await consume(guestNonce, viewer.ticket)).status, 403);
    assert.equal((await consume('z'.repeat(24))).status, 409);
    assert.equal((await join(second, password)).status, 200);
    const confirmations = await Promise.all([consume(guestNonce), consume(guestNonce)]);
    assert.ok(confirmations.every(({ status, value }) => status === 200 && value.consumed));
    assert.equal((await join(second, password)).value.code, 'share.error.invitationUsed');
    assert.equal((await join(second, null)).status, 410);
    assert.equal((await (await signal(id, stranger.ticket, second)).closed)[0], 4410);
    assert.equal((await (await signal(id, viewer.ticket, second)).closed)[0], 4410);
    guest.send({ type: 'ping' });
    await guest.take('pong');
    const reopened = await join(first, null);
    assert.equal(reopened.value.expiresAt, expiresAt);
    const tab = await signal(id, reopened.value.ticket);
    assert.equal((await guest.closed)[0], 4411);
    await tab.take('ready');
    tab.send({ type: 'offer', sdp: 'v=0\r\n' });
    assert.equal((await owner.take('offer')).guestNonce, guestNonce);

    await broker.close();
    restarted = await listen(t, options);
    assert.equal((await restarted.api(room + '/join', { body: {}, ip: first })).status, 200);
    assert.equal((await restarted.api(room + '/join', { body: { password }, ip: second })).status, 410);
    const active = await restarted.signal(id, reopened.value.ticket);
    await active.take('ready');
    assert.equal((await restarted.api(room + '/revoke', { body: {}, auth: hostTicket })).status, 200);
    assert.equal((await active.closed)[0], 4001);
    assert.equal(
      (await restarted.api(room + '/join', { body: {}, ip: first })).value.code,
      'share.error.shareEnded',
    );
  } finally {
    await broker.close();
    await restarted?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('the public broker uses its socket address and enforces origin, room creation limits, and the host key', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { api } = await listen(t, { proxied: false });
  const make = { body: { oneTimeLinks: true } };
  const create = '/p2p/api/temporary-rooms';
  assert.equal((await api('/p2p/api/health')).value.invitationPolicy, 'first-video-ip');
  assert.equal((await api(create, { ...make, headers: { host: 'other.test' } })).status, 404);
  assert.equal((await api(create, { ...make, headers: { origin: 'https://other.test' } })).status, 403);
  assert.equal((await api('/p2p/api/rooms', make)).status, 401);
  assert.equal((await api('/p2p/api/rooms', { auth: hostKey, body: {} })).status, 426);
  for (let index = 0; index < 6; index++) {
    const { status } = await api(create, { ...make, ip: '198.51.100.' + index });
    assert.equal(status, 200);
  }
  assert.equal((await api(create, { ...make, ip: '203.0.113.7' })).status, 429);
});
