import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { publicModel } from './model-profiles.mjs';
import { t as tr } from '../../i18n/src/index.mjs';
import { deviceEvents } from '../../shared/src/device-events.mjs';
import { ScreenshotStore } from './screenshots.mjs';

async function writeAtomically(file, text, beforeCommit) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
    for (let attempt = 0; ; attempt++) {
      try {
        beforeCommit?.();
        await fs.rename(tmp, file);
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
    await fs.unlink(tmp).catch(() => {});
  }
}

export class Store {
  constructor(directory, filename = 'state.json') {
    this.directory = directory;
    this.file = path.join(directory, filename);
    this.chain = Promise.resolve();
  }
  async load() {
    await fs.mkdir(this.directory, { recursive: true });
    try {
      return JSON.parse(await fs.readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        await fs.copyFile(this.file, this.file + '.unreadable-' + Date.now());
      }
      return null;
    }
  }
  save(value, { beforeCommit } = {}) {
    const text = JSON.stringify(value, null, 2);
    this.chain = this.chain.catch(() => {}).then(() => writeAtomically(this.file, text, beforeCommit));
    return this.chain;
  }
}

const stateVersion = 4;
const record = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function validEventSchedule(item) {
  if (item.event == null) return true;
  const event = item.event;
  if (!record(event) || !Object.hasOwn(deviceEvents, event.kind)) return false;
  if (!Number.isInteger(event.waitMinutes) || event.waitMinutes < 1 || event.waitMinutes > 120) return false;
  const { parameter } = deviceEvents[event.kind];
  if (parameter === 'app' && (typeof event.packageName !== 'string' || !event.packageName)) return false;
  if (
    parameter === 'threshold' &&
    (!Number.isInteger(event.threshold) || event.threshold < 1 || event.threshold > 100)
  )
    return false;
  return (
    item.next == null ||
    (Number.isFinite(item.next.at) &&
      Number.isFinite(item.next.end) &&
      item.next.end > item.next.at &&
      item.next.trigger?.kind === event.kind)
  );
}

function parseState(text) {
  const state = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (!record(state)) throw new TypeError('Invalid state');
  const version = state.schemaVersion ?? 0;
  if (Number.isInteger(version) && version > stateVersion) return { newer: true };
  if (
    ![0, 1, 2, 3, stateVersion].includes(version) ||
    [
      'settings',
      'wechat',
      'channelAccounts',
      'remoteAccessConfig',
      'deviceUnlocks',
      'draftSkill',
      'decisionModel',
      'dataSharing',
    ].some((key) => state[key] != null && !record(state[key])) ||
    ['tasks', 'models', 'sessions', 'schedules'].some(
      (key) => state[key] != null && (!Array.isArray(state[key]) || !state[key].every(record)),
    ) ||
    (state.selectedDevices != null &&
      (!Array.isArray(state.selectedDevices) ||
        !state.selectedDevices.every((item) => typeof item === 'string'))) ||
    (state.draft != null && typeof state.draft !== 'string') ||
    state.schedules?.some(
      (item) =>
        !validEventSchedule(item) ||
        (item.target != null && !['phone', 'local'].includes(item.target)) ||
        (item.target === 'local' &&
          (item.kind !== 'task' ||
            item.event != null ||
            !record(item.script) ||
            typeof item.script.path !== 'string' ||
            !/^[a-f0-9]{64}$/.test(item.script.sha256))),
    ) ||
    state.tasks?.some((task) =>
      ['screenshots', 'attachments', 'mediaFiles', 'outputFiles', 'updates'].some(
        (key) => task[key] != null && (!Array.isArray(task[key]) || !task[key].every(record)),
      ),
    )
  )
    throw new TypeError('Invalid state');
  // Unversioned builds did not require every task to have a screenshot array.
  for (const task of state.tasks || []) task.screenshots ??= [];
  return { state };
}

export class StateStore extends Store {
  constructor(directory) {
    super(directory);
    this.previous = this.file + '.previous';
    this.lastValid = null;
    this.recovery = null;
    this.images = new ScreenshotStore(directory);
    this.backupText = null;
  }
  async read(file) {
    const text = await fs.readFile(file, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (text === null) return null;
    try {
      return { text, ...parseState(text) };
    } catch {
      return { text, state: null };
    }
  }
  async load() {
    await fs.mkdir(this.directory, { recursive: true });
    const active = await this.read(this.file);
    if (active?.state) {
      this.lastValid = active.text;
      this.backupText = (await this.read(this.previous))?.text || active.text;
      return active.state;
    }
    if (active?.newer) {
      this.recovery = { status: 'newer' };
      return null;
    }
    const previous = await this.read(this.previous);
    if (!active && !previous) return null;
    let preserved;
    if (active) {
      preserved = `state.json.unreadable-${Date.now()}-${randomUUID()}`;
      await writeAtomically(path.join(this.directory, preserved), active.text);
    }
    if (previous?.state) {
      await writeAtomically(this.file, previous.text);
      this.lastValid = previous.text;
      this.backupText = previous.text;
      this.recovery = { status: 'restored', preserved };
      return previous.state;
    }
    this.recovery = { status: 'blocked', preserved };
    return null;
  }
  get blocked() {
    return ['blocked', 'newer'].includes(this.recovery?.status);
  }
  save(value, { replaceBackup = false } = {}) {
    if (this.blocked) return Promise.reject(new Error(tr('host.restoreLocalData')));
    const prepared = this.images.state(value);
    const images = new Map(this.images.pending);
    const text = JSON.stringify({ ...prepared, schemaVersion: stateVersion }, null, 2);
    this.chain = this.chain
      .catch(() => {})
      .then(async () => {
        await this.images.flush(images);
        if (text === this.lastValid && !replaceBackup) return;
        this.backupText = replaceBackup ? text : (this.lastValid ?? text);
        await writeAtomically(this.previous, this.backupText);
        await writeAtomically(this.file, text);
        this.lastValid = text;
      });
    return this.chain;
  }
  async restore(file) {
    if (this.recovery?.status !== 'blocked') throw new Error(tr('common.localDataRestore'));
    const source = file ? await this.read(file) : { state: {}, text: '{}' };
    if (!source?.state) throw new Error(tr('host.backupCannotRead'));
    await writeAtomically(this.file, source.text);
  }
}

export function cleanError(error) {
  return String(error?.message || error)
    .replace(/\/bot\d+:[A-Za-z0-9_-]+/g, '/bot[redacted]')
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']+/gi, '$1?[redacted]')
    .replace(/(Bearer\s+)[^\s"']+/gi, '$1[redacted]')
    .replace(
      /((?:api[_-]?key|bot[_-]?token|access[_-]?token|app[_-]?secret|client[_-]?secret|corp[_-]?secret|secret|aes[_-]?key|context[_-]?token|authorization|qrcode|verify[_-]?code|ticket)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi,
      '$1[redacted]',
    )
    .slice(0, 1600);
}

export function redactDiagnosticPaths(value) {
  if (typeof value === 'string') {
    return value
      .replace(/(["'])(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/(?!\/))(?:(?!\1)[^\r\n])+\1/g, '[local path]')
      .replace(
        /(^|[\t (=])(?:file:\/\/|[A-Za-z]:[\\/]|\\\\|\/(?!\/))[^\r\n]+?(?=\s+E[A-Z]{2,}\b|["\r\n]|$)/gm,
        '$1[local path]',
      );
  }
  if (Array.isArray(value)) return value.map(redactDiagnosticPaths);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactDiagnosticPaths(entry)]),
    );
  }
  return value;
}

export function safeName(value) {
  return String(value)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .slice(0, 80);
}
export function publicTask(task) {
  const { route, model, skillContext, decisionModel, scheduled, ...value } = task;
  return {
    ...value,
    ...(scheduled
      ? {
          scheduled: {
            scheduleId: scheduled.scheduleId,
            app: scheduled.app,
            ...(scheduled.target === 'local' ? { target: 'local' } : {}),
          },
        }
      : {}),
    model: publicModel(model),
    skillSelection: skillContext
      ? {
          mode: skillContext.mode,
          ...(skillContext.mode === 'selected'
            ? { id: skillContext.catalog[0]?.id, title: skillContext.catalog[0]?.title }
            : {}),
        }
      : { mode: 'auto' },
  };
}
export const now = () => new Date().toISOString();
