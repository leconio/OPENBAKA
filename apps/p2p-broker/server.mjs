import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP, SocketAddress } from 'node:net';
import { WebSocketServer } from 'ws';
import { equal, openRooms, random, roomKey, signing, verifier } from './rooms.mjs';
import { createSignals } from './signals.mjs';

const noStore = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const errors = {
  hostUnauthorized: [401, '宿主未授权'],
  passwordLength: [400, '密码长度需要为 8–128 位'],
  shareEnded: [410, '分享已结束或不存在'],
  invitationUsed: [410, '该链接已绑定到首次观看的网络'],
  guestTicketInvalid: [401, '访问凭证已失效'],
  originNotAllowed: [403, '来源不允许'],
  tooManyAttempts: [429, '尝试过多，请稍后重试'],
  wrongPassword: [401, '访问密码不正确'],
  forbidden: [403, '权限不足'],
  unsupported: [405, '请求不支持'],
  notFound: [404, '地址不存在'],
  requestFailed: [400, '请求失败'],
  updateHost: [426, '请更新镜像宿主'],
  oversized: [413, '请求过大'],
};

function json(response, status, value) {
  response.writeHead(status, { ...noStore, 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function reject(response, error) {
  const [status, message] = errors[error];
  return json(response, status, { error: message, code: 'share.error.' + error });
}

function readAddress(raw) {
  if (typeof raw !== 'string' || raw.includes('%')) return '';
  const family = isIP(raw);
  if (family !== 6) return family === 4 ? raw : '';
  return new SocketAddress({ address: raw, family: 'ipv6' }).address.replace(/^::ffff:/, '');
}

function clientAddress(request, proxied) {
  const peer = readAddress(request.socket.remoteAddress);
  if (!proxied) return peer;
  if (peer !== '127.0.0.1' && peer !== '::1') return '';
  return readAddress(request.headers['x-kaka-client-ip']);
}

async function readBody(request) {
  if (Number(request.headers['content-length']) > 8192) throw Error('oversized');
  const parts = [];
  let size = 0;
  // Keep the response socket available when refusing a streaming oversized body.
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    size += part.length;
    if (size > 8192) throw Error('oversized');
    parts.push(part);
  }
  const input = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('requestFailed');
  return input;
}

function limit(max, capacity = 4096) {
  let window = 0;
  const counts = new Map();
  return (key) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== window) {
      counts.clear();
      window = now;
    }
    const count = counts.get(key);
    if (count === undefined && counts.size >= capacity) return false;
    if (count >= max) return false;
    counts.set(key, (count || 0) + 1);
    return true;
  };
}

export function createBroker({
  origin,
  signingKey,
  hostKey = '',
  stun = [],
  tcpStun = '',
  build = 'development',
  database = ':memory:',
  assets,
  proxied = false,
}) {
  const address = new URL(origin);
  const base = address.origin + '/p2p';
  const rooms = openRooms(database);
  const tickets = signing(signingKey);
  const signals = createSignals(rooms);
  const createPerAddress = limit(6);
  const createTotal = limit(120, 1);
  const joinPerAddress = limit(60);
  const signalPerAddress = limit(120);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 75000,
    perMessageDeflate: false,
    handleProtocols: (protocols) => protocols.has('kaka-p2p') && 'kaka-p2p',
  });
  const owner = (request) => hostKey && equal(request.headers.authorization || '', 'Bearer ' + hostKey);
  const bearer = (request) => (request.headers.authorization || '').replace(/^Bearer /i, '');
  const allowedOrigin = (request) => !request.headers.origin || request.headers.origin === address.origin;
  const metadata = (row) => ({
    deviceName: row.device,
    expiresAt: row.expires,
    control: Boolean(row.control),
  });
  const guestTicket = (row, nonce) => ({
    ...metadata(row),
    ticket: tickets.issue({ room: row.id, role: 'guest', exp: row.expires, nonce }),
  });
  const active = (row, nonce) => !row.guest || row.guest === nonce;

  async function route(request, response) {
    if (request.headers.host !== address.host) return reject(response, 'notFound');
    const url = new URL(request.url, address.origin);
    const prefix = url.pathname === '/p2p' || url.pathname.startsWith('/p2p/') ? '/p2p' : '';
    if (url.pathname === '/p2p') {
      response.writeHead(308, { ...noStore, location: base + '/' + url.search });
      return response.end();
    }
    const pathname = url.pathname.slice(prefix.length);
    const get = request.method === 'GET';
    const post = request.method === 'POST';
    if (get && pathname === '/api/health')
      return json(response, 200, {
        service: 'kakabaka-p2p-broker',
        protocolVersion: 2,
        transport: 'direct-only',
        oneTimeLinks: true,
        invitationPolicy: 'first-video-ip',
        temporaryRooms: true,
        build,
        stun,
        tcpStun,
      });

    const client = clientAddress(request, proxied);
    const temporary = pathname === '/api/temporary-rooms';
    if (post && (temporary || pathname === '/api/rooms')) {
      if (!temporary && !owner(request)) return reject(response, 'hostUnauthorized');
      if (!client || !allowedOrigin(request)) return reject(response, 'originNotAllowed');
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || ''))
        return reject(response, 'unsupported');
      if (temporary && (!createPerAddress(client) || !createTotal('all')))
        return reject(response, 'tooManyAttempts');
      const input = await readBody(request);
      if (input.oneTimeLinks !== true) return reject(response, 'updateHost');
      const password = (!temporary && input.password) || random(24);
      if (typeof password !== 'string' || password.length < 8 || password.length > 128)
        return reject(response, 'passwordLength');
      const id = random(18);
      const salt = random(16);
      const deviceName = String(input.deviceName || 'Android 手机').slice(0, 80);
      const control = input.control === true;
      const minutes = temporary ? 15 : Math.max(1, Math.min(60, Number(input.minutes) || 15));
      const expiresAt = Date.now() + minutes * 60000;
      rooms.create(id, deviceName, salt, await verifier(password, salt), expiresAt, control);
      const hostTicket = tickets.issue({ room: id, role: 'host', exp: expiresAt, nonce: random(18) });
      return json(response, 200, {
        id,
        url: address.origin + prefix + '/s/' + id + '#key=' + encodeURIComponent(password),
        password,
        expiresAt,
        hostTicket,
        deviceName,
        control,
        oneTime: true,
      });
    }

    const match = pathname.match(
      /^\/api\/rooms\/([A-Za-z0-9_-]{24})(?:\/(join|consume|revoke|diagnostics))?$/,
    );
    if (match) {
      const [, id, op] = match;
      if (get && op === 'diagnostics') {
        if (!owner(request)) return reject(response, 'hostUnauthorized');
        return json(response, 200, signals.diagnostics(id));
      }
      const row = rooms.active(id);
      if (!row) return reject(response, 'shareEnded');
      const nonce = client && tickets.viewer(id, client);
      if (!client || !allowedOrigin(request)) return reject(response, 'originNotAllowed');
      if (get && !op) {
        if (!active(row, nonce)) return reject(response, 'invitationUsed');
        if (!request.headers.authorization) return json(response, 200, { active: true });
        const ticket = tickets.read(bearer(request));
        if (ticket?.role !== 'guest' || ticket.room !== id || ticket.nonce !== nonce)
          return reject(response, 'guestTicketInvalid');
        return json(response, 200, metadata(row));
      }
      if (post && op === 'join') {
        if (!active(row, nonce)) return reject(response, 'invitationUsed');
        if (!joinPerAddress(client)) return reject(response, 'tooManyAttempts');
        const { password } = await readBody(request);
        if (password == null) {
          const current = rooms.active(id);
          if (!current) return reject(response, 'shareEnded');
          if (!current.guest) return json(response, 401, { code: 'share.open.incomplete' });
          if (!active(current, nonce)) return reject(response, 'invitationUsed');
          return json(response, 200, guestTicket(current, nonce));
        }
        if (row.locked_until > Date.now() && !row.guest) return reject(response, 'tooManyAttempts');
        const matches =
          typeof password === 'string' &&
          password.length <= 128 &&
          equal(await verifier(password, row.salt), row.verifier);
        // The media-start report may bind the room while the password is being verified.
        const current = rooms.active(id);
        if (!current) return reject(response, 'shareEnded');
        if (!active(current, nonce)) return reject(response, 'invitationUsed');
        if (!matches) {
          rooms.fail(id);
          return reject(response, 'wrongPassword');
        }
        rooms.reset(id);
        return json(response, 200, guestTicket(current, nonce));
      }
      if (post && (op === 'revoke' || op === 'consume')) {
        const ticket = tickets.read(bearer(request));
        if (ticket?.role !== 'host' || ticket.room !== id) return reject(response, 'forbidden');
        if (op === 'revoke') {
          rooms.remove(id);
          signals.end(id);
          return json(response, 200, { revoked: true });
        }
        const { guestNonce } = await readBody(request);
        if (typeof guestNonce !== 'string' || !roomKey.test(guestNonce))
          return reject(response, 'requestFailed');
        const bound = rooms.consume(id, guestNonce);
        if (bound === 'ended') return reject(response, 'shareEnded');
        if (bound === 'wrong') return json(response, 409, { error: '无法绑定观看端' });
        signals.bound(id, guestNonce);
        return json(response, 200, { consumed: true });
      }
      return reject(response, 'unsupported');
    }
    if (!get || !assets) return reject(response, 'notFound');
    const asset = pathname === '/' || /^\/s\/[A-Za-z0-9_-]{24}$/.test(pathname) ? '/index.html' : pathname;
    if (!assets.has(asset)) return reject(response, 'notFound');
    const [type, data] = assets.get(asset);
    response.writeHead(200, {
      ...noStore,
      'content-type': type,
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      'content-security-policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' " +
        address.origin.replace(/^http/, 'ws') +
        "; media-src 'self' blob:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    response.end(data);
  }

  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (request, response) => {
      route(request, response).catch((error) => {
        if (!response.headersSent)
          reject(response, error.message === 'oversized' ? 'oversized' : 'requestFailed');
      });
    },
  );
  server.on('upgrade', (request, socket, head) => {
    const id = request.url?.match(/^\/(?:p2p\/)?api\/rooms\/([A-Za-z0-9_-]{24})\/signal$/)?.[1];
    const client = clientAddress(request, proxied);
    const protocols = (request.headers['sec-websocket-protocol'] || '').split(',').map((item) => item.trim());
    const ticket = tickets.read(
      bearer(request) || (protocols.find((item) => item.startsWith('ticket.')) || '').slice(7),
    );
    if (
      !id ||
      !client ||
      !ticket ||
      ticket.room !== id ||
      request.headers.host !== address.host ||
      !allowedOrigin(request) ||
      !signalPerAddress(client)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const row = rooms.active(id);
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => {});
      if (!row) return ws.close(4001, '分享已结束');
      if (
        ticket.role === 'guest' &&
        (!active(row, tickets.viewer(id, client)) || ticket.nonce !== tickets.viewer(id, client))
      )
        return ws.close(4410, '链接已绑定到其他网络');
      signals.attach(ws, ticket);
    });
  });
  const sweep = setInterval(() => {
    signals.sweep();
    rooms.expire();
  }, 1000).unref();
  const checkpoint = setInterval(() => rooms.checkpoint(), 60_000).unref();
  server.once('close', () => {
    clearInterval(sweep);
    clearInterval(checkpoint);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    rooms.close();
  });
  return server;
}

export function loadAssets(directory) {
  return new Map(
    Object.entries({ 'index.html': 'text/html', 'app.js': 'text/javascript', 'styles.css': 'text/css' }).map(
      ([name, type]) => ['/' + name, [type + '; charset=utf-8', readFileSync(directory + '/' + name)]],
    ),
  );
}
