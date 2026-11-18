import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { InstallDownloads } from '../../packages/host/src/app-install-download.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-download-unit-'));
  let requests = 0;
  const cache = new InstallDownloads({
    root,
    request: async (url) => {
      requests++;
      const response = Readable.from(Buffer.from('verified APK fixture bytes'));
      response.headers = { 'content-length': '26' };
      return { response, url };
    },
  });
  await cache.initialize();
  t.after(async () => {
    await cache.close();
    await fs.rmdir(root);
  });
  return {
    root,
    cache,
    task: {},
    url: new URL('https://publisher.example.test/app.apk'),
    signal: new AbortController().signal,
    requests: () => requests,
  };
}

test('identity clarification retains one exact APK and resumes without another HTTP request', async (t) => {
  const f = await fixture(t);
  let first;
  await f.cache.run(f.task, f.url, f.signal, async (source) => {
    first = { ...source };
    return { status: 'identity_required' };
  });
  assert.ok(await fs.stat(first.file));
  await f.cache.run(f.task, f.url, f.signal, async (source) => {
    assert.equal(source.sha256, first.sha256);
    assert.equal(source.file, first.file);
    return { status: 'declined' };
  });
  assert.equal(f.requests(), 1);
  assert.equal(await fs.stat(first.file).catch(() => null), null);
});

test('tampering with a retained APK prevents approval or installation and does not silently redownload', async (t) => {
  const f = await fixture(t);
  let file;
  await f.cache.run(f.task, f.url, f.signal, async (source) => {
    file = source.file;
    return { status: 'identity_required' };
  });
  await fs.writeFile(file, 'modified APK bytes');
  let invoked = false;
  await assert.rejects(
    f.cache.run(f.task, f.url, f.signal, async () => {
      invoked = true;
    }),
    { code: 'APK_CHANGED' },
  );
  assert.equal(invoked, false);
  assert.equal(f.requests(), 1);
  assert.equal(await fs.stat(file).catch(() => null), null);
});

test('stopping a clarification releases its owned APK and preserves unrelated files', async (t) => {
  const f = await fixture(t),
    unrelated = path.join(f.root, 'user-file.txt');
  let file;
  await fs.writeFile(unrelated, 'preserve');
  await f.cache.run(f.task, f.url, f.signal, async (source) => {
    file = source.file;
    return { status: 'identity_required' };
  });
  await f.cache.release(f.task);
  assert.equal(await fs.stat(file).catch(() => null), null);
  assert.equal(await fs.readFile(unrelated, 'utf8'), 'preserve');
  await fs.unlink(unrelated);
});

test('a callback failure removes the downloaded file before exposing another source', async (t) => {
  const f = await fixture(t);
  let file;
  await assert.rejects(
    f.cache.run(f.task, f.url, f.signal, async (source) => {
      file = source.file;
      throw Error('inspection failed');
    }),
    /inspection failed/,
  );
  assert.equal(await fs.stat(file).catch(() => null), null);
  assert.equal(f.cache.entries.size, 0);
});

test('owned download cleanup refuses paths outside the configured root', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.cache.removeDirectory(path.dirname(f.root)), /不属于/);
});

test('a transient initialization failure can be retried without restarting the App', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-init-retry-'));
  t.after(async () => {
    assert.equal(path.dirname(root), os.tmpdir());
    await fs.rm(root, { recursive: true, force: true });
  });
  const directory = path.join(root, 'downloads');
  await fs.writeFile(directory, 'temporary conflict');
  const cache = new InstallDownloads({
    root: directory,
    request: () => {
      throw Error('not needed');
    },
  });
  await assert.rejects(cache.initialize());
  await fs.unlink(directory);
  await cache.initialize();
  assert.equal((await fs.stat(directory)).isDirectory(), true);
  await cache.close();
});

test('cleanup retries a failed owned entry and closes every other entry before reporting failure', async (t) => {
  const f = await fixture(t),
    second = {};
  for (const task of [f.task, second])
    await f.cache.run(task, f.url, f.signal, async () => ({ status: 'identity_required' }));
  const original = f.cache.removeDirectory.bind(f.cache),
    first = f.cache.entries.get(f.task).directory;
  let failed = false;
  f.cache.removeDirectory = async (directory) => {
    if (directory === first && !failed) {
      failed = true;
      throw Error('temporary file lock');
    }
    return original(directory);
  };
  await assert.rejects(f.cache.close(), AggregateError);
  assert.equal(f.cache.entries.has(second), false);
  assert.equal(f.cache.entries.has(f.task), true);
  await f.cache.close();
  assert.equal(f.cache.entries.size, 0);
});
