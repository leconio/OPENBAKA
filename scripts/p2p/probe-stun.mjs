import dgram from 'node:dgram';
import net from 'node:net';
import dns from 'node:dns/promises';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
const hosts = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['stun.miwifi.com:3478', 'stun.chat.bilibili.com:3478', 'stun.qq.com:3478'];
function request() {
  const b = Buffer.alloc(20);
  b.writeUInt16BE(1);
  b.writeUInt32BE(0x2112a442, 4);
  randomBytes(12).copy(b, 8);
  return b;
}
function parse(b, query) {
  if (b.length < 20 || b.readUInt16BE(0) !== 0x101 || !b.subarray(8, 20).equals(query.subarray(8, 20)))
    throw Error('Invalid STUN binding response');
  for (let i = 20; i + 4 <= b.length; ) {
    const t = b.readUInt16BE(i),
      n = b.readUInt16BE(i + 2);
    if ((t === 0x20 || t === 1) && n >= 8 && b[i + 5] === 1) {
      const cookie = t === 0x20 ? 0x2112a442 : 0;
      return {
        address: [0, 1, 2, 3].map((j) => b[i + 8 + j] ^ ((cookie >>> (24 - 8 * j)) & 255)).join('.'),
        port: b.readUInt16BE(i + 6) ^ (cookie >>> 16),
      };
    }
    i += 4 + Math.ceil(n / 4) * 4;
  }
  throw Error('No IPv4 mapped address');
}
async function probe(host, protocol) {
  const [name, portText] = host.split(':');
  const port = Number(portText || 3478),
    started = Date.now(),
    query = request();
  let socket;
  try {
    const resolved = await dns.lookup(name, { family: 4 });
    const mapped = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Timeout')), 3500);
      const done = (e, b) => {
        clearTimeout(timer);
        if (e) return reject(e);
        try {
          resolve(parse(b, query));
        } catch (error) {
          reject(error);
        }
      };
      if (protocol === 'udp') {
        socket = dgram.createSocket('udp4');
        socket.on('error', (e) => done(e));
        socket.on('message', (b) => done(null, b));
        socket.send(query, port, resolved.address);
      } else {
        socket = net.connect({ host: resolved.address, port });
        let pending = Buffer.alloc(0);
        socket.on('connect', () => socket.write(query));
        socket.on('error', (e) => done(e));
        socket.on('data', (b) => {
          pending = Buffer.concat([pending, b]);
          if (pending.length >= 20 && pending.length >= 20 + pending.readUInt16BE(2)) done(null, pending);
        });
      }
    });
    return { host, protocol, serverIP: resolved.address, ok: true, mapped, ms: Date.now() - started };
  } catch (e) {
    return { host, protocol, ok: false, error: e.message, ms: Date.now() - started };
  } finally {
    if (socket) {
      if (protocol === 'udp') socket.close();
      else socket.destroy();
    }
  }
}
const results = await Promise.all(hosts.flatMap((h) => ['udp', 'tcp'].map((p) => probe(h, p))));
await fs.mkdir('artifacts/p2p-evidence', { recursive: true });
const now = new Date().toISOString();
const report = JSON.stringify({ at: now, results }, null, 2);
await fs.writeFile('artifacts/p2p-evidence/stun-probe-' + now.replaceAll(/[:.]/g, '-') + '.json', report);
await fs.writeFile('artifacts/p2p-evidence/stun-probe.json', report);
console.log(
  JSON.stringify(
    results.map(({ mapped, ...x }) => ({ ...x, ...(mapped ? { mappedPort: mapped.port } : {}) })),
    null,
    2,
  ),
);
