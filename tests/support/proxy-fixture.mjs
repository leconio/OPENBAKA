import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';

const target = 'kaka-proxy.test';
const loopback = '127.0.0.1';

async function readBytes(socket, size) {
  for (;;) {
    const chunk = socket.read(size);
    if (chunk?.length === size) return chunk;
    if (socket.readableEnded || socket.destroyed) throw Error('Incomplete SOCKS5 handshake');
    await once(socket, 'readable');
  }
}

export async function proxyFixture() {
  const servers = [],
    sockets = new Set();
  const routes = { http: [], socks5: [] },
    requests = [];
  async function listen(server) {
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
    });
    server.listen(0, loopback);
    await once(server, 'listening');
    servers.push(server);
    return server.address().port;
  }
  const originPort = await listen(
    http.createServer(async (request, response) => {
      for await (const _ of request) {
        /* Drain the generation body before responding. */
      }
      requests.push({ method: request.method, path: request.url });
      if (!request.url.startsWith('/')) return response.writeHead(502).end();
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          request.method === 'POST'
            ? { choices: [{ message: { role: 'assistant', content: 'proxy fixture reply' } }] }
            : { data: [{ id: 'proxy-fixture' }] },
        ),
      );
    }),
  );
  const origin = `http://${target}:${originPort}`;
  const address = `${target}:${originPort}`;
  const forward = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://wrong.test');
    if (url.host !== address) {
      response.writeHead(502).end();
      return;
    }
    routes.http.push(url.pathname);
    const upstream = http.request(
      {
        host: loopback,
        port: originPort,
        path: url.pathname + url.search,
        method: request.method,
        headers: request.headers,
        agent: false,
      },
      (reply) => {
        response.writeHead(reply.statusCode, reply.headers);
        reply.pipe(response);
      },
    );
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  const httpPort = await listen(forward);
  const socksPort = await listen(
    net.createServer((client) => {
      const tunnel = async () => {
        const greeting = await readBytes(client, 2);
        if (greeting[0] !== 5 || !(await readBytes(client, greeting[1])).includes(0))
          throw Error('SOCKS5 greeting');
        client.write(Buffer.from([5, 0]));
        const header = await readBytes(client, 5);
        if (header[0] !== 5 || header[1] !== 1 || header[3] !== 3)
          throw Error('Expected SOCKS5 domain CONNECT');
        const host = (await readBytes(client, header[4])).toString();
        const port = (await readBytes(client, 2)).readUInt16BE(0);
        if (host !== target || port !== originPort) throw Error('Unexpected SOCKS5 destination');
        routes.socks5.push(`${host}:${port}`);
        const upstream = net.connect(originPort, loopback);
        client.on('close', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        await once(upstream, 'connect');
        client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        client.pipe(upstream).pipe(client);
      };
      tunnel().catch(() => client.destroy());
    }),
  );
  return {
    origin,
    local: `http://${loopback}:${originPort}`,
    routes,
    requests,
    config: {
      http: { type: 'http', host: loopback, port: httpPort },
      socks5: { type: 'socks5', host: loopback, port: socksPort },
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    },
  };
}
