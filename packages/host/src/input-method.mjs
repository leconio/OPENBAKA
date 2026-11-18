import { t as tr } from '../../i18n/src/index.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
const automationIme = /^(?:com\.android\.adbkeyboard|io\.appium\.settings)\//i;

export class InputMethodGuard {
  constructor({ dataDir, shell, log = () => {} }) {
    this.file = path.join(dataDir, 'input-methods.json');
    this.shell = shell;
    this.log = log;
    this.pending = new Map();
    this.issues = new Map();
    this.writes = Promise.resolve();
    this.chains = new Map();
  }
  async read(serial) {
    return (
      await this.shell(['settings', 'get', 'secure', 'default_input_method'], { serial, timeout: 5000 })
    ).trim();
  }
  async save() {
    const content = JSON.stringify(Object.fromEntries(this.pending));
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.writeFile(this.file, content, { mode: 0o600 });
      });
    return this.writes;
  }
  async recover() {
    const saved = await fs
      .readFile(this.file, 'utf8')
      .then(JSON.parse)
      .catch(() => ({}));
    for (const [serial, ime] of Object.entries(saved))
      if (typeof ime === 'string' && /^[\w.$]+\/[\w.$]+$/.test(ime)) this.pending.set(serial, ime);
    for (const serial of this.pending.keys()) await this.restore(serial);
  }
  async restore(serial) {
    const original = this.pending.get(serial);
    if (!original) return true;
    try {
      const current = await this.read(serial);
      if (current !== original && automationIme.test(current))
        await this.shell(['ime', 'set', original], { serial, timeout: 5000 });
      // A different user-selected keyboard is deliberately preserved.
      this.pending.delete(serial);
      this.issues.delete(serial);
      await this.save();
      return true;
    } catch {
      this.issues.set(serial, tr('host.restoreKeyboardTyping'));
      this.log('device', tr('host.automationKeyboardRecovery'));
      return false;
    }
  }
  type(serial, action) {
    const work = (this.chains.get(serial) || Promise.resolve())
      .catch(() => {})
      .then(() => this.performType(serial, action));
    this.chains.set(
      serial,
      work.catch(() => {}),
    );
    return work;
  }
  async performType(serial, action) {
    const original = await this.read(serial).catch(() => null);
    if (original && original !== 'null' && !automationIme.test(original)) {
      this.pending.set(serial, original);
      await this.save();
    }
    try {
      return await action();
    } finally {
      await this.restore(serial);
    }
  }
  async restoreAll() {
    await Promise.allSettled([...this.chains.values()]);
    for (const serial of [...this.pending.keys()]) await this.restore(serial);
  }
}
