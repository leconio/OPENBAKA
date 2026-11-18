import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ScreenshotStore } from '../../packages/host/src/screenshots.mjs';
import { StateStore } from '../../packages/host/src/storage.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

async function fixture(t) {
  const root = path.resolve('.kaka/screenshot-tests');
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'case-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const screen = {
    serial: 'synthetic-phone',
    mimeType: 'image/png',
    capturedAt: '2026-01-01T00:00:00Z',
    data: Buffer.from('Synthetic screenshot bytes. Not private data.'.repeat(200)).toString('base64'),
  };
  return { directory, screen };
}

test('screenshots are lossless sidecars while both state files and history carry references', async (t) => {
  const f = await fixture(t),
    store = new StateStore(f.directory);
  const task = {
    id: 'task',
    status: 'completed',
    screenshots: [f.screen],
    contextScreen: f.screen,
    updates: [{ id: 'update', contextScreen: f.screen }],
  };
  await store.save({ tasks: [task], schedules: [], settings: {} });
  const text = await fs.readFile(store.file, 'utf8');
  assert.ok(!text.includes(f.screen.data));
  assert.ok(!(await fs.readFile(store.previous, 'utf8')).includes(f.screen.data));
  const loaded = await new StateStore(f.directory).load();
  const reference = loaded.tasks[0].screenshots[0];
  assert.equal(reference.data, undefined);
  assert.equal((await store.images.read(reference)).data, f.screen.data);
  assert.equal((await fs.readdir(store.images.root)).length, 1);
  assert.equal(JSON.parse(text).schemaVersion, 4);
});

test('legacy inline screenshot data migrates without changing bytes and backup recovery keeps images readable', async (t) => {
  const f = await fixture(t),
    store = new StateStore(f.directory);
  await fs.writeFile(store.file, JSON.stringify({ schemaVersion: 3, tasks: [{ screenshots: [f.screen] }] }));
  const state = await store.load();
  await store.save(state, { replaceBackup: true });
  await fs.writeFile(store.file, '{corrupted');
  const recovered = new StateStore(f.directory),
    value = await recovered.load();
  assert.equal(recovered.recovery.status, 'restored');
  assert.equal((await recovered.images.read(value.tasks[0].screenshots[0])).data, f.screen.data);
});

test('hot history payload remains small with 100 tasks and 800 large screenshots', async (t) => {
  const f = await fixture(t),
    images = new ScreenshotStore(f.directory);
  const screen = { ...f.screen, data: Buffer.alloc(96 * 1024, 65).toString('base64') };
  const state = {
    tasks: Array.from({ length: 100 }, (_, id) => ({
      id,
      screenshots: Array.from({ length: 8 }, () => screen),
      updates: [],
    })),
  };
  const projected = images.state(state);
  assert.ok(Buffer.byteLength(JSON.stringify(state)) > 100 * 1024 * 1024);
  assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 200 * 1024);
  assert.equal(projected.tasks[99].screenshots[7].data, undefined);
  await images.flush();
  assert.equal((await images.read(projected.tasks[0].screenshots[0])).data, screen.data);
});

test('stored screenshot corruption and path traversal are rejected', async (t) => {
  const f = await fixture(t),
    images = new ScreenshotStore(f.directory);
  const reference = images.reference(f.screen);
  await images.flush();
  await fs.writeFile(path.join(images.root, reference.imageId), 'tampered');
  await assert.rejects(images.read(reference), /changed/);
  await assert.rejects(images.read('../state.json'), /Invalid/);
});

test('expiry removes old terminal screenshots and backup copies while preserving scheduled input images', async (t) => {
  const f = await fixture(t);
  const host = new AppHost({ root: process.cwd(), dataDir: f.directory, vault: {} });
  host.state = {
    settings: { screenshotDays: 7 },
    tasks: [{ id: 'old', status: 'completed', screenshots: [f.screen] }],
    schedules: [{ execution: { contextScreen: f.screen } }],
  };
  host.changed = () => {};
  await host.persist();
  await host.pruneScreenshots();
  assert.deepEqual(host.state.tasks[0].screenshots, []);
  assert.equal(host.state.tasks[0].expiredScreenshots, 1);
  const saved = JSON.parse(await fs.readFile(host.store.previous, 'utf8'));
  assert.deepEqual(saved.tasks[0].screenshots, []);
  assert.equal((await host.images.read(host.images.reference(f.screen))).data, f.screen.data);
  host.state.schedules = [];
  await host.store.save(host.state, { replaceBackup: true });
  await host.pruneScreenshots();
  assert.deepEqual(await fs.readdir(host.images.root), []);
});

test('failed expiry persistence retains screenshots and a failed setting change restores the old retention', async (t) => {
  const f = await fixture(t);
  const host = new AppHost({ root: process.cwd(), dataDir: f.directory, vault: {} });
  const screenshots = [f.screen];
  host.state = {
    settings: { screenshotDays: 7, language: 'zh-CN' },
    tasks: [{ status: 'completed', screenshots }],
    schedules: [],
  };
  host.store.save = async () => {
    throw Error('synthetic disk failure');
  };
  await assert.rejects(host.pruneScreenshots(), /disk failure/);
  assert.equal(host.state.tasks[0].screenshots, screenshots);
  assert.equal(host.state.tasks[0].expiredScreenshots, undefined);
  await assert.rejects(host.command('settings.save', { screenshotDays: 1 }), /disk failure/);
  assert.equal(host.state.settings.screenshotDays, 7);
  assert.equal(host.state.tasks[0].screenshots, screenshots);
});

test('orphaned screenshot staging files are removed while active writes and unrelated names are retained', async (t) => {
  const f = await fixture(t),
    images = new ScreenshotStore(f.directory);
  await images.initialize();
  const orphan = path.join(images.root, 'a'.repeat(64) + '.' + randomUUID() + '.tmp');
  const active = path.join(images.root, 'b'.repeat(64) + '.' + randomUUID() + '.tmp');
  const unrelated = path.join(images.root, 'unrelated-owner-note.txt');
  for (const file of [orphan, active, unrelated]) await fs.writeFile(file, 'synthetic');
  images.activeTemps.add(active);
  await images.prune([{}]);
  await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
  await fs.access(active);
  await fs.access(unrelated);
  images.activeTemps.delete(active);
  await images.prune([{}]);
  await assert.rejects(fs.stat(active), { code: 'ENOENT' });
  await fs.access(unrelated);
});

test('IPC preserves JPEG or WebP metadata for an image referenced only by a saved schedule', async (t) => {
  const f = await fixture(t),
    host = new AppHost({ root: process.cwd(), dataDir: f.directory, vault: {} });
  const screen = { ...f.screen, mimeType: 'image/webp' };
  host.state = { tasks: [], schedules: [{ execution: { contextScreen: screen } }] };
  await host.persist();
  const reference = host.images.reference(screen),
    image = await host.command('screen.read', { id: reference.imageId });
  assert.equal(image.mimeType, 'image/webp');
  assert.equal(image.data, screen.data);
});
