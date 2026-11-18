import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const compiled = await build({
  entryPoints: ['apps/p2p-web/direct-tcp.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
});
const { OrderedTCPRoutes, activeTCP, remoteDescription, withoutCandidates } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64')
);
const candidate = (ip, protocol = 'tcp', kind = 'passive', type = 'host') => ({
  candidate: `candidate:1 1 ${protocol} 200 ${ip} 443 typ ${type} tcptype ${kind}`,
  sdpMid: '0',
  sdpMLineIndex: 0,
});
test('IPv6 gets a real head start even when IPv4 arrives first', () => {
  const routes = new OrderedTCPRoutes(),
    four = candidate('198.51.100.1'),
    six = candidate('2001:db8::1');
  assert.deepEqual(routes.receive(four), []);
  assert.deepEqual(routes.receive(six), [six]);
  assert.deepEqual(routes.receive({ candidate: '' }), []);
  assert.equal(routes.phase, 'ipv6');
  assert.deepEqual(routes.fallback(), [four, { candidate: '' }]);
  assert.equal(routes.phase, 'ipv4');
  assert.deepEqual(routes.fallback(), []);
});
test('a host with no IPv6 does not make the viewer wait through an IPv6 timeout', () => {
  const routes = new OrderedTCPRoutes(),
    four = candidate('198.51.100.1');
  assert.deepEqual(routes.fallback(), []);
  assert.deepEqual(routes.receive(four), [four]);
  assert.deepEqual(routes.receive({ candidate: '' }), [{ candidate: '' }]);
});
test('end of gathering skips absent IPv6 and preserves queued IPv4', () => {
  const routes = new OrderedTCPRoutes(),
    four = candidate('198.51.100.1');
  routes.receive(four);
  assert.deepEqual(routes.receive({ candidate: '' }), [four, { candidate: '' }]);
  assert.equal(routes.phase, 'ipv4');
  assert.deepEqual(routes.receive(four), []);
});
test('only passive TCP destinations and active viewer candidates are accepted', () => {
  const routes = new OrderedTCPRoutes();
  routes.fallback();
  for (const value of [
    candidate('198.51.100.1', 'udp'),
    candidate('198.51.100.1', 'tcp', 'active'),
    candidate('198.51.100.1', 'tcp', 'passive', 'relay'),
    candidate('not-an-ip'),
  ])
    assert.deepEqual(routes.receive(value), []);
  assert.equal(activeTCP(candidate('192.168.1.20', 'tcp', 'active').candidate), true);
  assert.equal(activeTCP(candidate('phone.local', 'tcp', 'active').candidate), true);
  assert.equal(activeTCP(candidate('192.168.1.20').candidate), false);
  assert.equal(activeTCP(candidate('192.168.1.20', 'udp', 'active').candidate), false);
});
test('inline SDP candidates cannot bypass the transport/family selection', () => {
  const four = candidate('198.51.100.1'),
    six = candidate('2001:db8::1');
  const sdp = `v=0\r\na=group:BUNDLE v d\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=${four.candidate}\r\na=${candidate('198.51.100.1', 'udp').candidate}\r\na=end-of-candidates\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:d\r\na=${six.candidate}\r\n`;
  const parsed = remoteDescription(sdp);
  assert.ok(!parsed.sdp.includes('a=candidate:'));
  assert.ok(!withoutCandidates(sdp).includes('end-of-candidates'));
  assert.ok(parsed.sdp.includes('a=mid:d'));
  assert.deepEqual(
    parsed.candidates.map((c) => [c.sdpMid, c.sdpMLineIndex]),
    [
      ['v', 0],
      ['v', 0],
      ['d', 1],
    ],
  );
  const routes = new OrderedTCPRoutes();
  assert.deepEqual(
    parsed.candidates.flatMap((c) => routes.receive(c)).map((c) => c.candidate),
    [six.candidate],
  );
  assert.deepEqual(
    routes.fallback().map((c) => c.candidate),
    [four.candidate],
  );
});
