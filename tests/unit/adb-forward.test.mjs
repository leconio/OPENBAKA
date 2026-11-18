import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { localAdbEndpoint, queryAdbForwards } from '../../packages/host/src/adb-forward.mjs';

async function server(t, callback) {
  const listener = net.createServer((socket) => {
    socket.once('error', () => {});
    callback(socket);
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  return { host: '127.0.0.1', port: listener.address().port };
}

test('the read-only ADB endpoint honors explicit local configuration and declines remote servers', () => {
  assert.deepEqual(localAdbEndpoint({}), { host: '127.0.0.1', port: 5037 });
  assert.deepEqual(localAdbEndpoint({ ADB_SERVER_SOCKET: 'tcp:localhost:5038' }), {
    host: '127.0.0.1',
    port: 5038,
  });
  for (const value of [
    { ANDROID_ADB_SERVER_ADDRESS: 'example.org' },
    { ADB_SERVER_SOCKET: 'tcp:remote:5037' },
    { ANDROID_ADB_SERVER_PORT: 'bad' },
    { ANDROID_ADB_SERVER_PORT: '0' },
  ])
    assert.equal(localAdbEndpoint(value), null);
});

test('ADB forward queries send the documented read-only service and decode fragmented replies', async (t) => {
  const expected = 'A tcp:123 localabstract:mobilecli-server\n';
  const endpoint = await server(t, (socket) =>
    socket.once('data', (data) => {
      assert.equal(data.toString(), '0011host:list-forward');
      const frame = 'OKAY' + Buffer.byteLength(expected).toString(16).padStart(4, '0') + expected;
      socket.write(frame.slice(0, 5));
      setTimeout(() => socket.end(frame.slice(5)), 5);
    }),
  );
  assert.equal(await queryAdbForwards({ endpoint }), expected);
});

test('ADB failures never expose their response text', async (t) => {
  const endpoint = await server(t, (socket) =>
    socket.once('data', () => socket.end('FAIL0015private-daemon-detail')),
  );
  await assert.rejects(
    queryAdbForwards({ endpoint }),
    (error) => !error.message.includes('private-daemon-detail'),
  );
});

test('malformed and truncated ADB frames are rejected', async (t) => {
  for (const frame of ['NOPE0000', 'OKAYxxxx', 'OKAY0010short']) {
    const endpoint = await server(t, (socket) => socket.once('data', () => socket.end(frame)));
    await assert.rejects(queryAdbForwards({ endpoint }));
  }
});

test('an empty ADB mapping is a valid response', async (t) => {
  const endpoint = await server(t, (socket) => socket.once('data', () => socket.end('OKAY0000')));
  assert.equal(await queryAdbForwards({ endpoint }), '');
});

test('ADB reads have a bounded timeout and support cancellation', async (t) => {
  const endpoint = await server(t, (socket) => {
    socket.resume();
  });
  await assert.rejects(queryAdbForwards({ endpoint, timeoutMs: 15 }));
  const controller = new AbortController();
  const pending = queryAdbForwards({ endpoint, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending);
});
