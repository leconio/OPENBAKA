import net from 'node:net';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
const host = process.argv[2] || process.env.P2P_STUN_HOST;
if (!host) throw Error('Pass the STUN host as the first argument or set P2P_STUN_HOST');
const port = Number(process.argv[3] || 3478);
const socket = net.connect({ host, port });
let buffered = Buffer.alloc(0),
  waiting = [];
socket.on('data', (chunk) => {
  buffered = Buffer.concat([buffered, chunk]);
  while (buffered.length >= 20 && buffered.length >= 20 + buffered.readUInt16BE(2)) {
    const n = 20 + buffered.readUInt16BE(2),
      packet = buffered.subarray(0, n);
    buffered = buffered.subarray(n);
    const i = waiting.findIndex((x) => packet.subarray(8, 20).equals(x.id));
    if (i >= 0) {
      const item = waiting.splice(i, 1)[0];
      clearTimeout(item.timer);
      item.resolve(packet);
    }
  }
});
function query(type, attributes = Buffer.alloc(0), timeout = 1800) {
  const id = randomBytes(12),
    message = Buffer.alloc(20 + attributes.length);
  message.writeUInt16BE(type);
  message.writeUInt16BE(attributes.length, 2);
  message.writeUInt32BE(0x2112a442, 4);
  id.copy(message, 8);
  attributes.copy(message, 20);
  return new Promise((resolve, reject) => {
    const item = {
      id,
      resolve,
      reject,
      timer: setTimeout(() => {
        waiting = waiting.filter((x) => x !== item);
        resolve(null);
      }, timeout),
    };
    waiting.push(item);
    socket.write(message);
  });
}
try {
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
    setTimeout(() => reject(Error('Connect timeout')), 3000).unref();
  });
  const before = await query(1);
  if (!before || before.readUInt16BE(0) !== 0x101) throw Error('Binding before Allocate failed');
  const attributes = Buffer.from([0, 0x19, 0, 4, 17, 0, 0, 0]);
  const allocation = await query(3, attributes);
  if (allocation?.readUInt16BE(0) === 0x103) throw Error('TURN allocation unexpectedly succeeded');
  const after = await query(1);
  if (!after || after.readUInt16BE(0) !== 0x101) throw Error('Binding after rejected Allocate failed');
  const report = {
    at: new Date().toISOString(),
    host,
    port,
    bindingBefore: true,
    allocateResult: allocation ? 'error response' : 'no allocation response',
    bindingAfter: true,
    turnAllocationSucceeded: false,
  };
  await fs.writeFile('artifacts/p2p-evidence/stun-only.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  socket.destroy();
  for (const item of waiting) clearTimeout(item.timer);
}
