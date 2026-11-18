import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const validId = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Image bytes live once on disk; hot state, IPC and history contain references.
export class ScreenshotStore {
  constructor(directory) {
    this.root = path.join(directory, 'screenshots');
    this.pending = new Map();
    this.references = new WeakMap();
    this.activeTemps = new Set();
  }
  reference(screen) {
    if (!screen || !screen.data) return screen;
    if (this.references.has(screen)) return this.references.get(screen);
    if (typeof screen.data !== 'string') throw Error('Invalid screenshot size');
    const bytes = Buffer.from(screen.data, 'base64');
    const imageId = digest(bytes);
    const { data, ...metadata } = screen;
    const reference = { ...metadata, imageId };
    this.pending.set(imageId, { data, mimeType: screen.mimeType });
    this.references.set(screen, reference);
    return reference;
  }
  task(task) {
    return {
      ...task,
      screenshots: (task.screenshots || []).map((screen) => this.reference(screen)),
      contextScreen: this.reference(task.contextScreen),
      updates: (task.updates || []).map((update) => ({
        ...update,
        contextScreen: this.reference(update.contextScreen),
      })),
    };
  }
  state(state) {
    return {
      ...state,
      tasks: (state.tasks || []).map((task) => this.task(task)),
      schedules: (state.schedules || []).map((item) =>
        item.execution?.contextScreen
          ? {
              ...item,
              execution: { ...item.execution, contextScreen: this.reference(item.execution.contextScreen) },
            }
          : item,
      ),
    };
  }
  compact(task) {
    task.screenshots = (task.screenshots || []).map((screen) => this.reference(screen));
    if (task.contextScreen) task.contextScreen = this.reference(task.contextScreen);
    for (const update of task.updates || [])
      if (update.contextScreen) update.contextScreen = this.reference(update.contextScreen);
  }
  ids(state) {
    const ids = new Set();
    const add = (screen) => {
      if (validId(screen?.imageId)) ids.add(screen.imageId);
    };
    for (const task of state.tasks || []) {
      for (const screen of task.screenshots || []) add(screen);
      add(task.contextScreen);
      for (const update of task.updates || []) add(update.contextScreen);
    }
    for (const item of state.schedules || []) add(item.execution?.contextScreen);
    return ids;
  }
  async initialize() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Invalid screenshot directory');
  }
  async flush(entries = new Map(this.pending)) {
    if (!entries.size) return;
    await this.initialize();
    for (const [id, image] of entries) {
      const file = path.join(this.root, id);
      const bytes = Buffer.from(image.data, 'base64');
      const temp = path.join(this.root, id + '.' + randomUUID() + '.tmp');
      this.activeTemps.add(temp);
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
        for (let attempt = 0; ; attempt++) {
          try {
            await fs.rename(temp, file);
            break;
          } catch (error) {
            if (
              process.platform !== 'win32' ||
              attempt === 5 ||
              !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)
            )
              throw error;
            await delay(25 * 2 ** attempt);
          }
        }
      } finally {
        await fs.unlink(temp).catch(() => {});
        this.activeTemps.delete(temp);
      }
      if (this.pending.get(id) === image) this.pending.delete(id);
    }
  }
  async read(screen) {
    if (screen?.data) return screen;
    const id = typeof screen === 'string' ? screen : screen?.imageId;
    if (!validId(id)) throw Error('Invalid screenshot reference');
    const pending = this.pending.get(id);
    let bytes;
    if (pending) bytes = Buffer.from(pending.data, 'base64');
    else {
      await this.initialize();
      const file = path.join(this.root, id);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Invalid screenshot file');
      bytes = await fs.readFile(file);
    }
    if (digest(bytes) !== id) throw Error('Screenshot content changed');
    const mimeType = typeof screen === 'object' ? screen.mimeType : pending?.mimeType;
    return {
      ...(typeof screen === 'object' ? screen : {}),
      imageId: id,
      mimeType: ['image/png', 'image/jpeg', 'image/webp'].includes(mimeType) ? mimeType : 'image/png',
      data: bytes.toString('base64'),
    };
  }
  async prune(states) {
    const ids = new Set(states.flatMap((state) => [...this.ids(state)]));
    await this.initialize();
    for (const name of await fs.readdir(this.root)) {
      const file = path.join(this.root, name);
      const orphanTemp =
        /^[a-f0-9]{64}\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/.test(name) &&
        !this.activeTemps.has(file);
      if (!orphanTemp && (!validId(name) || ids.has(name) || this.pending.has(name))) continue;
      const stat = await fs.lstat(file);
      if (stat.isFile() && !stat.isSymbolicLink()) await fs.unlink(file);
    }
  }
}
