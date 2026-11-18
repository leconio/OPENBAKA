import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { projectRoot as root } from '../lib/layout.mjs';
import path from 'node:path';
import { WebSocket } from 'ws';
const cfg = process.env.P2P_TEST_BROKER
  ? { broker: process.env.P2P_TEST_BROKER, apiKey: process.env.P2P_TEST_HOST_KEY }
  : JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/host-config.json'), 'utf8'));
const results = [];
let grant;
const sockets = [];
async function api(endpoint, body, key, headers = {}) {
  const r = await fetch(cfg.broker + endpoint, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: 'Bearer ' + key } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, value: await r.json() };
}
function record(name) {
  results.push({ name, passed: true });
  console.log('PASS ' + name);
}
async function connect(ticket) {
  const ws = new WebSocket(cfg.broker.replace(/^http/, 'ws') + `/api/rooms/${grant.id}/signal`, [
    'kaka-p2p',
    'ticket.' + ticket,
  ]);
  sockets.push(ws);
  ws.messages = [];
  ws.closed = new Promise((resolve) => ws.addEventListener('close', (e) => resolve(e)));
  ws.addEventListener('message', (e) => ws.messages.push(JSON.parse(e.data)));
  await Promise.race([
    new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    }),
    new Promise((_, reject) => setTimeout(() => reject(Error('WebSocket open timeout')), 10000)),
  ]);
  return ws;
}
async function message(ws, type) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const i = ws.messages.findIndex((x) => x.type === type);
    if (i >= 0) return ws.messages.splice(i, 1)[0];
    await new Promise((r) => setTimeout(r, 25));
  }
  throw Error('Missing WebSocket message: ' + type);
}
try {
  assert.equal((await api('/api/rooms', { deviceName: '协议验收', minutes: 1 })).status, 401);
  record('create requires host authorization');
  const created = await api(
    '/api/rooms',
    { deviceName: '协议验收', minutes: 1, control: false, oneTimeLinks: true },
    cfg.apiKey,
  );
  assert.equal(created.status, 200);
  grant = created.value;
  record('authorized SQLite room creation');
  const invitation = new URL(grant.url);
  const invitationKey = new URLSearchParams(invitation.hash.slice(1)).get('key');
  assert.equal(invitationKey, grant.password);
  assert.equal(invitation.search, '');
  assert.ok(invitationKey.length >= 32);
  record('expiring invitation carries its access key in the fragment');
  const metadata = await api('/api/rooms/' + grant.id);
  assert.equal(metadata.status, 200);
  assert.equal(metadata.value.password, undefined);
  assert.equal(metadata.value.hostTicket, undefined);
  assert.deepEqual(metadata.value, { active: true });
  record('public metadata excludes device details, control permissions and expiry');
  const wrong = await api(`/api/rooms/${grant.id}/join`, { password: 'incorrect-password' });
  assert.equal(wrong.status, 401);
  record('wrong password rejected');
  const cross = await api(`/api/rooms/${grant.id}/join`, { password: grant.password }, undefined, {
    origin: 'https://unrelated.invalid',
  });
  assert.equal(cross.status, 403);
  record('cross-origin join rejected');
  const joined = await api(`/api/rooms/${grant.id}/join`, { password: invitationKey });
  assert.equal(joined.status, 200);
  assert.equal(joined.value.control, false);
  record('password grants read-only ticket');
  const resume = await api('/api/rooms/' + grant.id, null, joined.value.ticket);
  assert.equal(resume.status, 200);
  assert.equal(resume.value.deviceName, grant.deviceName);
  assert.equal(resume.value.expiresAt, grant.expiresAt);
  assert.equal(resume.value.control, false);
  assert.equal((await api('/api/rooms/' + grant.id, null, joined.value.ticket + 'invalid')).status, 401);
  assert.equal((await api('/api/rooms/' + grant.id, null, grant.hostTicket)).status, 401);
  record('room resume validates the existing guest ticket and preserves read-only permissions');
  let host = await connect(grant.hostTicket);
  assert.equal((await message(host, 'ready')).role, 'host');
  let guest = await connect(joined.value.ticket);
  assert.equal((await message(guest, 'ready')).peer, true);
  await message(host, 'peer-joined');
  record('real broker WebSocket pairing');
  const originalHost = host;
  host = await connect(grant.hostTicket);
  assert.equal((await message(host, 'ready')).peer, true);
  assert.equal((await originalHost.closed).code, 1000);
  await message(guest, 'peer-joined');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(
    guest.messages.some((m) => m.type === 'peer-left'),
    false,
  );
  host.send(JSON.stringify({ type: 'ping' }));
  await message(host, 'pong');
  record('same host ticket replaces a stale socket without false peer-left');
  const originalGuest = guest;
  guest = await connect(joined.value.ticket);
  assert.equal((await message(guest, 'ready')).peer, true);
  assert.equal((await originalGuest.closed).code, 4411);
  await message(host, 'peer-joined');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(
    host.messages.some((m) => m.type === 'peer-left'),
    false,
  );
  record('same guest ticket reconnects without occupying a second viewer slot');
  const other = await api(`/api/rooms/${grant.id}/join`, { password: grant.password });
  const duplicate = await connect(other.value.ticket);
  assert.equal((await guest.closed).code, 4411);
  guest = duplicate;
  await message(guest, 'ready');
  await message(host, 'peer-joined');
  guest.send(JSON.stringify({ type: 'ping' }));
  await message(guest, 'pong');
  record('a new page from the same IP replaces the previous viewer');
  guest.send(
    JSON.stringify({
      type: 'viewer-status',
      status: {
        platform: 'iOS',
        pc: 'connecting',
        ice: 'checking',
        videoReady: 0,
        framesDecoded: 0,
        password: 'fixture-not-a-real-secret',
        touch: { x: 1 },
        localCandidates: [{ type: 'srflx', protocol: 'udp', address: '203.0.113.10', port: 32100 }],
      },
    }),
  );
  const diagnostic = await message(host, 'viewer-status');
  assert.equal(diagnostic.status.platform, 'iOS');
  assert.equal(diagnostic.status.password, undefined);
  assert.equal(diagnostic.status.touch, undefined);
  assert.equal((await api(`/api/rooms/${grant.id}/diagnostics`)).status, 401);
  const ownerDiagnostic = await api(`/api/rooms/${grant.id}/diagnostics`, null, cfg.apiKey);
  assert.equal(ownerDiagnostic.status, 200);
  assert.equal(ownerDiagnostic.value.viewer.ice, 'checking');
  record('owner-only connection diagnostics strip secret and phone-control fields');

  guest.send(
    JSON.stringify({
      type: 'offer',
      generation: 'fixture-generation',
      sdp: 'v=0\r\ns=protocol-validation\r\n',
    }),
  );
  const offered = await message(host, 'offer');
  assert.match(offered.sdp, /protocol-validation/);
  assert.equal(offered.generation, 'fixture-generation');
  record('SDP signaling preserves the negotiation generation');
  const tcpPlan = {
    name: 'ipv6-ipv4-natmap-tcp',
    ipv6Available: false,
    ipv4Mapped: false,
    ipv4Unstable: true,
  };
  host.send(
    JSON.stringify({
      type: 'answer',
      generation: 'fixture-generation',
      sdp: 'v=0\r\ns=tcp-policy\r\n',
      tcpPlan: { ...tcpPlan, private: 'discard' },
    }),
  );
  const answered = await message(guest, 'answer');
  assert.deepEqual(answered.tcpPlan, tcpPlan);
  assert.equal(answered.generation, 'fixture-generation');
  record('host answer preserves the validated IPv6-first TCP fallback plan');
  guest.send(
    JSON.stringify({
      type: 'ice',
      candidate: {
        candidate: 'candidate:1 1 udp 100 192.0.2.1 1234 typ relay',
        sdpMid: '0',
        sdpMLineIndex: 0,
      },
    }),
  );
  assert.equal((await guest.closed).code, 1008);
  record('relay candidate rejected');
  await message(host, 'peer-left');
  const guest2 = await connect(joined.value.ticket);
  await message(guest2, 'ready');
  await message(host, 'peer-joined');
  guest2.send(JSON.stringify({ type: 'touch', x: 0.5, y: 0.5 }));
  assert.equal((await guest2.closed).code, 1008);
  record('cloud rejects phone-control payload');
  await message(host, 'peer-left');
  const guest3 = await connect(joined.value.ticket);
  await message(guest3, 'ready');
  await message(host, 'peer-joined');
  const room = '/api/rooms/' + grant.id;
  const consume = { guestNonce: offered.guestNonce };
  assert.match(offered.guestNonce, /^[A-Za-z0-9_-]{24}$/);
  assert.equal((await api(room + '/consume', consume, joined.value.ticket)).status, 403);
  assert.equal((await api(room + '/consume', { guestNonce: 'z'.repeat(24) }, grant.hostTicket)).status, 409);
  assert.equal((await api(room + '/join', { password: invitationKey })).status, 200);
  assert.equal((await api(room + '/join', {})).status, 401);
  record('opening, signaling, and failed connections leave the invitation reusable');
  const committed = await Promise.all([
    api(room + '/consume', consume, grant.hostTicket),
    api(room + '/consume', consume, grant.hostTicket),
  ]);
  assert.ok(committed.every((reply) => reply.status === 200 && reply.value.consumed === true));
  const allowed = await api(room + '/join', {});
  assert.equal(allowed.status, 200);
  assert.equal(allowed.value.expiresAt, grant.expiresAt);
  assert.equal((await api(room + '/join', { password: invitationKey })).status, 200);
  record('first media confirmation lets the original network reopen without browser storage');
  assert.equal((await api(room, null, joined.value.ticket)).status, 200);
  guest3.send(JSON.stringify({ type: 'ping' }));
  await message(guest3, 'pong');
  const restored = await connect(allowed.value.ticket);
  await message(restored, 'ready');
  assert.equal((await guest3.closed).code, 4411);
  record('the original viewer keeps streaming and can reconnect with its session ticket');
  assert.equal((await api(`/api/rooms/${grant.id}/revoke`, {}, grant.hostTicket)).status, 200);
  assert.equal((await host.closed).code, 4001);
  assert.equal((await restored.closed).code, 4001);
  record('revoke closes existing host and guest connections');
  assert.equal((await api(`/api/rooms/${grant.id}/join`, { password: grant.password })).status, 410);
  record('revoked room refuses new joins');
  assert.equal((await api('/api/rooms/' + grant.id, null, joined.value.ticket)).status, 410);
  record('revoked room refuses the saved guest ticket');
} finally {
  for (const ws of sockets)
    try {
      ws.close();
    } catch {}
  if (grant) await api(`/api/rooms/${grant.id}/revoke`, {}, grant.hostTicket).catch(() => {});
  await fs.writeFile(
    path.resolve(root, process.env.P2P_TEST_OUT || 'artifacts/p2p-evidence/broker-integration.json'),
    JSON.stringify({ at: new Date().toISOString(), worker: cfg.broker, results }, null, 2),
  );
}
