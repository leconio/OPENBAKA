import net from 'node:net';

// Read-only ADB smart-socket service. Never starts/kills the ADB server or
// selects a device. This avoids forking adb.exe for every binding check.
export function localAdbEndpoint(env = process.env) {
  let host = env.ANDROID_ADB_SERVER_ADDRESS || '127.0.0.1';
  let port = Number(env.ANDROID_ADB_SERVER_PORT || 5037);
  if (env.ADB_SERVER_SOCKET) {
    const match = env.ADB_SERVER_SOCKET.match(/^tcp:(localhost|127\.0\.0\.1):(\d+)$/);
    if (!match) return null;
    [, host, port] = match;
    port = Number(port);
  }
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    return null;
  return { host: host === 'localhost' ? '127.0.0.1' : host, port };
}

export async function queryAdbForwards({ signal, endpoint = localAdbEndpoint(), timeoutMs = 600 } = {}) {
  signal?.throwIfAborted();
  if (!endpoint || !['127.0.0.1', '::1'].includes(endpoint.host)) throw Error('adb-endpoint');
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let buffer = Buffer.alloc(0),
      done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    const abort = () => finish(signal.reason || Error('aborted'));
    const timer = setTimeout(() => finish(Error('adb-forward-timeout')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => {
      const service = 'host:list-forward';
      socket.write(Buffer.byteLength(service).toString(16).padStart(4, '0') + service);
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 131080) return finish(Error('adb-forward-limit'));
      if (buffer.length < 8) return;
      const status = buffer.subarray(0, 4).toString('ascii');
      const lengthText = buffer.subarray(4, 8).toString('ascii');
      if (!['OKAY', 'FAIL'].includes(status) || !/^[0-9a-f]{4}$/i.test(lengthText))
        return finish(Error('adb-forward-format'));
      const length = parseInt(lengthText, 16);
      if (buffer.length < length + 8) return;
      if (status !== 'OKAY') return finish(Error('adb-forward-rejected'));
      finish(null, buffer.subarray(8, 8 + length).toString('utf8'));
    });
    socket.once('error', () => finish(Error('adb-forward-unavailable')));
    socket.once('end', () => {
      if (!done) finish(Error('adb-forward-truncated'));
    });
  });
}
