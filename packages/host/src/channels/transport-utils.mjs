import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { packageDirectory } from '../dependencies.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';

export async function upstream(file) {
  const root = packageDirectory('@xmanrui/dsh-im');
  if (!root) throw new Error(tr('host.channels.messagingComponentMissing'));
  return import(pathToFileURL(path.join(root, 'src/channels', file)).href);
}
export function chunks(text, size = 1800) {
  const points = Array.from(String(text));
  return Array.from({ length: Math.ceil(points.length / size) }, (_, index) =>
    points.slice(index * size, (index + 1) * size).join(''),
  );
}
export async function timeout(promise, signal, milliseconds = 25000) {
  let timer, abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason || new Error(tr('common.connectionCanceled')));
    timer = setTimeout(() => reject(new Error(tr('host.channels.channelConnectionTimed'))), milliseconds);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([promise, interrupted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
export function poll(callback, context, milliseconds = 1000) {
  let stopped = false,
    failures = 0;
  const task = (async () => {
    while (!stopped && !context.signal.aborted) {
      try {
        await callback();
        failures = 0;
      } catch (error) {
        if (stopped || context.signal.aborted) break;
        if (
          ++failures >= 5 ||
          /unauthor|forbidden|invalid.*token|401|403|M_UNKNOWN_TOKEN/i.test(
            String(error.code) + error.message,
          )
        ) {
          context.status('failed', { error });
          break;
        }
        context.status('reconnecting', { error });
      }
      try {
        await delay(failures ? Math.min(1000 * 2 ** failures, 15000) : milliseconds, undefined, {
          signal: context.signal,
        });
      } catch {
        break;
      }
    }
  })();
  return async () => {
    stopped = true;
    await task.catch(() => {});
  };
}
export const peerLabel = (platform, id) => `${platform} · …${String(id).slice(-6)}`;
