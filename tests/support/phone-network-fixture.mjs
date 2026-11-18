import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import { once } from 'node:events';
import os from 'node:os';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Keep the LAN test origin outside the App/embedded runtime. On Windows its
// inbound firewall policy is independent of the loopback VPN relay/proxy path.
export async function controlOriginFixture(executable = process.execPath) {
  const child = fork(fileURLToPath(new URL('./phone-network-control-origin.mjs', import.meta.url)), [], {
    execPath: executable,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  child.stderr.on('data', () => {});
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const close = async () => {
    if (child.connected) child.send({ type: 'close' });
    const timer = setTimeout(() => child.kill(), 3000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('LAN control origin did not start')), 10000);
      const finish = (error, value) => {
        clearTimeout(timer);
        error ? reject(error) : resolve(value);
      };
      child.once('message', (value) => finish(null, value));
      child.once('error', (error) => finish(error));
      child.once('exit', () => finish(Error('LAN control origin exited before ready')));
    });
    if (ready.type !== 'ready' || !Number.isInteger(ready.port)) throw Error('Invalid LAN control origin');
    return { port: ready.port, nodeVersion: ready.node, executable, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function phoneNetworkFixture() {
  const sockets = new Set(),
    datagrams = new Set(),
    servers = [];
  const routes = { http: [], socks5: [], udp: [] };
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => entry.family === 'IPv4' && !entry.internal);
  const host = addresses[0]?.address;
  if (!host) throw Error('An IPv4 host address is required for the device probe');
  const track = (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    return socket;
  };
  const listen = async (server, address = '127.0.0.1') => {
    server.on('connection', track);
    server.listen(0, address);
    await once(server, 'listening');
    servers.push(server);
    return server.address().port;
  };
  const originPort = await listen(
    http.createServer((request, response) => {
      const nonce = request.url.split('/probe/')[1] || '';
      response.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
      response.end('KAKA_NETWORK_ACCEPTANCE ' + nonce);
    }),
    '0.0.0.0',
  );
  const echo = dgram.createSocket('udp4');
  datagrams.add(echo);
  echo.on('message', (packet, remote) => echo.send(packet, remote.port, remote.address));
  echo.bind(0, '0.0.0.0');
  await once(echo, 'listening');
  const proxy = http.createServer((_request, response) => response.writeHead(405).end());
  proxy.on('connect', (request, client, head) => {
    routes.http.push(request.url);
    const destination = new URL('http://' + request.url);
    const remote = track(
      net.connect(Number(destination.port) || 80, destination.hostname.replace(/^\[|\]$/g, '')),
    );
    client.on('close', () => remote.destroy());
    remote.on('error', () => client.destroy());
    remote.once('connect', () => {
      client.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote).pipe(client);
    });
  });
  const httpPort = await listen(proxy);
  const read = (socket) => {
    const iterator = socket.iterator({ destroyOnReturn: false });
    let pending = Buffer.alloc(0);
    return {
      async bytes(size) {
        while (pending.length < size) {
          const chunk = await iterator.next();
          if (chunk.done) throw Error('Incomplete SOCKS5 frame');
          pending = Buffer.concat([pending, chunk.value]);
        }
        const result = pending.subarray(0, size);
        pending = pending.subarray(size);
        return result;
      },
      async release() {
        await iterator.return();
        if (pending.length) socket.unshift(pending);
      },
    };
  };
  async function address(reader) {
    const type = (await reader.bytes(1))[0];
    let data;
    if (type === 1) data = await reader.bytes(4);
    else if (type === 4) data = await reader.bytes(16);
    else if (type === 3) data = await reader.bytes((await reader.bytes(1))[0]);
    else throw Error('Invalid SOCKS5 address');
    const port = (await reader.bytes(2)).readUInt16BE();
    const name =
      type === 1
        ? [...data].join('.')
        : type === 4
          ? [...Array(8)].map((_, i) => data.readUInt16BE(i * 2).toString(16)).join(':')
          : data.toString();
    return { type, data, name, port };
  }
  const socksPort = await listen(
    net.createServer((client) => {
      const run = async () => {
        client.setTimeout(15000, () => client.destroy());
        const reader = read(client);
        const greeting = await reader.bytes(2);
        if (greeting[0] !== 5 || !(await reader.bytes(greeting[1])).includes(0))
          throw Error('Invalid SOCKS5 greeting');
        client.write(Buffer.from([5, 0]));
        const header = await reader.bytes(3);
        const target = await address(reader);
        if (header[0] !== 5 || header[2] !== 0) throw Error('Invalid SOCKS5 request');
        client.setTimeout(0);
        if (header[1] === 1) {
          routes.socks5.push(`${target.name}:${target.port}`);
          const remote = track(net.connect(target.port, target.name));
          client.on('close', () => remote.destroy());
          remote.on('error', () => client.destroy());
          await once(remote, 'connect');
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          await reader.release();
          client.pipe(remote).pipe(client);
          return;
        }
        if (header[1] !== 3) throw Error('Unsupported SOCKS5 command');
        const relay = dgram.createSocket('udp4');
        datagrams.add(relay);
        relay.bind(0, '127.0.0.1');
        await once(relay, 'listening');
        const reply = Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]);
        reply.writeUInt16BE(relay.address().port, 8);
        client.write(reply);
        relay.on('message', (packet, source) => {
          const forward = async () => {
            if (packet.length < 4 || packet[2] !== 0) return;
            let offset = 3;
            const destination = await address({
              async bytes(n) {
                const value = packet.subarray(offset, offset + n);
                offset += n;
                if (value.length !== n) throw Error('Truncated UDP frame');
                return value;
              },
            });
            routes.udp.push(`${destination.name}:${destination.port}`);
            const outbound = dgram.createSocket(destination.type === 4 ? 'udp6' : 'udp4');
            datagrams.add(outbound);
            const timer = setTimeout(() => {
              outbound.close();
              datagrams.delete(outbound);
            }, 2000);
            outbound.on('error', () => {});
            outbound.once('message', (answer) => {
              relay.send(Buffer.concat([packet.subarray(0, offset), answer]), source.port, source.address);
              clearTimeout(timer);
              outbound.close();
              datagrams.delete(outbound);
            });
            outbound.send(packet.subarray(offset), destination.port, destination.name);
          };
          forward().catch(() => {});
        });
        client.once('close', () => {
          if (datagrams.delete(relay)) relay.close();
        });
        await reader.release();
        client.resume();
      };
      run().catch(() => client.destroy());
    }),
  );
  return {
    host,
    tcpPort: originPort,
    udpPort: echo.address().port,
    routes,
    proxies: {
      http: { type: 'http', host: '127.0.0.1', port: httpPort },
      socks5: { type: 'socks5', host: '127.0.0.1', port: socksPort },
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      for (const socket of datagrams) socket.close();
      datagrams.clear();
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };
}
