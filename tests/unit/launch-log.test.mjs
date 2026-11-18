import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { createLaunchLog } from '../../packages/host/src/launch-log.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

test('launch output redacts split credentials and paths, rotates at a bound and supports clearing', async (t) => {
  const root = path.resolve('.kaka/launch-log-tests');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'log-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const log = createLaunchLog(directory, { maxBytes: 200 });
  const write = (value) =>
    new Promise((resolve, reject) => log.write(value, (error) => (error ? reject(error) : resolve())));
  await write('Authorization: Bear');
  await write('er synthetic-secret\n');
  await write('open "C:\\Users\\Synthetic Owner\\private.txt" EACCES\n');
  const first = await fs.readFile(path.join(directory, 'host-launch.log'), 'utf8');
  assert.ok(!first.includes('synthetic-secret'));
  assert.ok(!first.includes('Synthetic Owner'));
  for (let i = 0; i < 50; i++) await write(`Synthetic startup event ${i}\n`);
  const files = await fs.readdir(directory);
  assert.ok(files.length <= 3);
  for (const name of files) assert.ok((await fs.stat(path.join(directory, name))).size <= 200);
  await log.clear();
  assert.deepEqual(await fs.readdir(directory), []);
  await write('Still usable after clear\n');
  log.end();
  await finished(log);
  assert.match(await fs.readFile(path.join(directory, 'host-launch.log'), 'utf8'), /Still usable/);
});

test('an upgrade cannot retain oversized legacy rotation files', async (t) => {
  const root = path.resolve('.kaka/launch-log-tests');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'legacy-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const suffix of ['', '.1', '.2'])
    await fs.writeFile(path.join(directory, 'host-launch.log' + suffix), 'legacy-raw-data'.repeat(1000));
  const log = createLaunchLog(directory, { maxBytes: 128 });
  log.end('New bounded event\n');
  await finished(log);
  for (const name of await fs.readdir(directory)) {
    assert.ok((await fs.stat(path.join(directory, name))).size <= 128);
    assert.ok(!(await fs.readFile(path.join(directory, name), 'utf8')).includes('legacy-raw-data'));
  }
});

test('startup log pruning tolerates the main process rotating between listing and stat', async (t) => {
  const root = path.resolve('.kaka/launch-log-tests');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'race-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'host-launch.log');
  await fs.writeFile(file, 'synthetic');
  const lstat = fs.lstat;
  let rotated = false;
  fs.lstat = async (target) => {
    if (target === file && !rotated) {
      rotated = true;
      await fs.unlink(file);
    }
    return lstat(target);
  };
  t.after(() => {
    fs.lstat = lstat;
  });
  const host = new AppHost({ root: process.cwd(), dataDir: directory, vault: {} });
  host.state = { settings: { logDays: 14 } };
  await host.pruneLogs();
  assert.equal(rotated, true);
});
