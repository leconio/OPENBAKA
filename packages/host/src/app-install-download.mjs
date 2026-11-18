import { t as tr } from '../../i18n/src/index.mjs';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import os from 'node:os';
import { apkDigest, selectApk } from './apk.mjs';

export class InstallDownloads {
  constructor({ root, request }) {
    this.root = root && path.resolve(root);
    this.temporaryRoot = !root;
    this.request = request;
    this.entries = new Map();
    this.busy = new Set();
  }
  initialize() {
    return (this.initializing ||= (async () => {
      if (!this.root) this.root = await fs.mkdtemp(path.join(os.tmpdir(), 'kakabaka-downloads-'));
      else await fs.mkdir(this.root, { recursive: true });
      const stat = await fs.lstat(this.root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error(tr('host.downloadDirectoryInvalid'));
      for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name))
          await this.removeDirectory(path.join(this.root, entry.name));
      }
    })().catch((error) => {
      this.initializing = null;
      throw error;
    }));
  }
  async removeDirectory(directory) {
    const resolved = path.resolve(directory);
    if (
      path.dirname(resolved) !== path.resolve(this.root) ||
      !/^[a-f0-9-]{36}$/.test(path.basename(resolved))
    )
      throw Error(tr('host.downloadCleanupEscaped'));
    const stat = await fs.lstat(resolved).catch(() => null);
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return;
    await fs.rm(path.join(resolved, 'download.apk'), { force: true });
    await fs.rmdir(resolved).catch((error) => {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    });
  }
  async release(task) {
    const entry = this.entries.get(task);
    if (!entry) return;
    entry.cleanup ||= this.removeDirectory(entry.directory).catch((error) => {
      entry.cleanup = null;
      throw error;
    });
    await entry.cleanup;
    if (this.entries.get(task) === entry) this.entries.delete(task);
  }
  async close() {
    const results = await Promise.allSettled([...this.entries.keys()].map((task) => this.release(task)));
    if (this.temporaryRoot && this.root) await fs.rmdir(this.root).catch(() => {});
    const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, tr('host.downloadCleanupFailed'));
  }
  async run(task, url, signal, run) {
    if (this.busy.has(task)) throw Error(tr('host.apkPreparing'));
    this.busy.add(task);
    try {
      await this.initialize();
      let entry = this.entries.get(task);
      if (entry && entry.url !== url.href) {
        await this.release(task);
        entry = null;
      }
      if (entry) {
        const stat = await fs.lstat(entry.source.file).catch(() => null);
        if (
          !stat?.isFile() ||
          stat.isSymbolicLink() ||
          stat.size !== entry.source.size ||
          (await apkDigest(entry.source.file, signal)) !== entry.source.sha256
        ) {
          await this.release(task);
          throw Object.assign(Error(tr('host.retainedApkChanged')), { code: 'APK_CHANGED' });
        }
      } else {
        const { response, url: final } = await this.request(url, signal);
        const directory = path.join(this.root, randomUUID());
        await fs.mkdir(directory, { mode: 0o700 });
        const file = path.join(directory, 'download.apk');
        entry = { url: url.href, directory, source: null };
        this.entries.set(task, entry);
        try {
          await pipeline(response, createWriteStream(file, { flags: 'wx', mode: 0o600 }), {
            signal,
          });
          signal.throwIfAborted();
          entry.source = await selectApk(file);
          entry.source.name =
            decodeURIComponent(path.posix.basename(final.pathname))
              .replace(/[^\p{L}\p{N}._-]/gu, '_')
              .slice(-160) || 'download.apk';
          entry.source.origin = final.origin + final.pathname;
          entry.source.sha256 = await apkDigest(file, signal);
        } finally {
          response.destroy();
        }
      }
      const result = await run(entry.source);
      // Retain exact bytes only while the caller needs more identity information.
      if (result?.status !== 'identity_required') await this.release(task);
      return result;
    } catch (error) {
      await this.release(task);
      throw error;
    } finally {
      this.busy.delete(task);
    }
  }
}
