import { AppHost } from './app-host.mjs';
import { createHostProxy } from './network-proxy.mjs';
import { randomUUID } from 'node:crypto';
const pending = new Map();
const frames = new Map();
async function decodePhoneFrame({ width, height, packets }, signal) {
  if (!process.connected) return null;
  const id = randomUUID();
  const { promise, resolve } = Promise.withResolvers();
  const abort = () => resolve(null);
  const timer = setTimeout(abort, 2100);
  frames.set(id, resolve);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    process.send(
      {
        type: 'phoneFrame',
        id,
        frame: {
          width,
          height,
          packets: packets.map(({ bytes, key, timestamp }) => ({
            key,
            timestamp,
            bytes: bytes.toString('base64'),
          })),
        },
      },
      (error) => {
        if (error) abort();
      },
    );
    return await promise;
  } finally {
    clearTimeout(timer);
    frames.delete(id);
    signal?.removeEventListener('abort', abort);
  }
}
const vaultRequest = (operation, value) =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    pending.set(id, { resolve, reject });
    process.send({ type: 'vault', id, operation, value });
  });
const host = new AppHost({
  root: process.env.KAKA_ROOT,
  dataDir: process.env.KAKA_DATA_DIR,
  decodePhoneFrame,
  vault: { seal: (value) => vaultRequest('seal', value), open: (value) => vaultRequest('open', value) },
  applyNetworkProxy: createHostProxy(),
});
host.on('state', (state) => process.send?.({ type: 'state', state }));
host.on('mirror', (frame) => {
  if (!process.connected) return;
  // Development can fork standalone Node from Electron, which use different V8 serializers.
  const wire = frame.type === 'packet' ? { ...frame, bytes: frame.bytes.toString('base64') } : frame;
  process.send?.({ type: 'mirror', frame: wire }, () => {});
});
host.on('taskEnded', (task) => process.send?.({ type: 'taskEnded', task }));
host.on('scheduleAttention', (notice) => {
  if (process.connected) process.send?.({ type: 'scheduleAttention', notice }, () => {});
});
process.on('message', async (message) => {
  if (message.type === 'phoneFrameResult') {
    frames.get(message.id)?.(message.data || null);
    return;
  }
  if (message.type === 'vaultResult') {
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request?.reject(new Error(message.error));
    else request?.resolve(message.value);
    return;
  }
  if (message.type === 'command') {
    try {
      const value =
        message.method === 'close'
          ? await host.close(message.args)
          : await host.command(message.method, message.args);
      const reply = { type: 'result', id: message.id, value };
      if (message.method === 'close' && value !== false) process.send(reply, () => process.exit(0));
      else process.send?.(reply);
    } catch (error) {
      process.send?.({ type: 'result', id: message.id, error: String(error.message).slice(0, 1800) });
    }
  }
});
await host.initialize();
process.send?.({ type: 'ready', state: host.snapshot() });
if (!host.store.blocked && host.state.settings.autoStart) host.startServices().catch(() => {});
process.on('disconnect', () => host.close().finally(() => process.exit(0)));
