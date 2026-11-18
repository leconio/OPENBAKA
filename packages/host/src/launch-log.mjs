import fs from 'node:fs/promises';
import path from 'node:path';
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { cleanError, redactDiagnosticPaths } from './storage.mjs';

const names = ['host-launch.log', 'host-launch.log.1', 'host-launch.log.2'];
export async function clearLaunchLogs(directory) {
  for (const name of names)
    await fs.unlink(path.join(directory, name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
}
export function createLaunchLog(directory, { maxBytes = 512 * 1024 } = {}) {
  const file = path.join(directory, names[0]);
  const decoder = new StringDecoder('utf8');
  let tail = '',
    discarding = false,
    chain = Promise.resolve(),
    legacyChecked = false;
  const serialize = (action) => {
    const next = chain.catch(() => {}).then(action);
    chain = next;
    return next;
  };
  const append = async (line) => {
    const text = redactDiagnosticPaths(cleanError(line));
    const bytes = Buffer.from(text + '\n').subarray(0, maxBytes);
    await fs.mkdir(directory, { recursive: true });
    // Old oversized logs must not survive as oversized rotation files.
    if (!legacyChecked)
      for (const name of names) {
        const old = path.join(directory, name);
        const info = await fs.lstat(old).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (info && (!info.isFile() || info.isSymbolicLink())) throw Error('Invalid launch log file');
        if (info?.size > maxBytes)
          await fs.unlink(old).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
          });
      }
    legacyChecked = true;
    const stat = await fs.lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw Error('Invalid launch log file');
    if (stat && stat.size + bytes.length > maxBytes) {
      await fs.unlink(path.join(directory, names[2])).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      for (let i = 1; i >= 0; i--)
        await fs.rename(path.join(directory, names[i]), path.join(directory, names[i + 1])).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
    }
    await fs.appendFile(file, bytes, { mode: 0o600 });
  };
  const consume = async (text, flush = false) => {
    if (discarding) {
      const newline = text.indexOf('\n');
      if (newline < 0) return;
      text = text.slice(newline + 1);
      discarding = false;
    }
    tail += text;
    while (tail.includes('\n') || tail.length > 8192 || (flush && tail)) {
      const newline = tail.indexOf('\n');
      const length = newline >= 0 ? newline : Math.min(tail.length, 8192);
      const line = tail.slice(0, length);
      tail = tail.slice(length + (newline >= 0 ? 1 : 0));
      await append(line);
      if (newline < 0 && !flush) {
        tail = '';
        discarding = true;
        break;
      }
    }
  };
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      const text = decoder.write(chunk);
      serialize(() => consume(text)).then(() => callback(), callback);
    },
    final(callback) {
      serialize(() => consume(decoder.end(), true)).then(() => callback(), callback);
    },
  });
  stream.clear = () =>
    serialize(async () => {
      discarding ||= !!tail;
      tail = '';
      await clearLaunchLogs(directory);
    });
  return stream;
}
