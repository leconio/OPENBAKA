import { randomUUID } from 'node:crypto';
import { t as tr } from '../../i18n/src/index.mjs';

export function validateUnlockPassword(kind, password) {
  if (
    kind === 'pin'
      ? !/^\d{4,16}$/.test(password)
      : kind !== 'password' || !/^[\x20-\x7e]{4,64}$/.test(password)
  )
    throw Error(kind === 'pin' ? tr('common.enter416') : tr('common.enter464'));
}

// Passwords stay in the native host. Neither snapshots nor model tools expose them.
export class PhoneUnlocks {
  constructor({ device, vault, devices = () => [], read, write }) {
    Object.assign(this, { device, vault, devices, read, write });
    this.pending = new Map();
    this.blocked = new Set();
    this.credentialAttempts = new Map();
    this.confirming = new Set();
  }
  async update(change) {
    const writing = (this.writing || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const current = this.read();
        const next = await change(current);
        if (next !== current) await this.write(next);
      });
    this.writing = writing;
    await writing;
  }
  snapshot() {
    return Object.fromEntries(
      this.devices()
        .filter((device) => this.read()[device.identity])
        .map((device) => [
          device.serial,
          {
            mode: 'automatic',
            kind: this.read()[device.identity].kind,
            hasPassword: !!this.read()[device.identity].encryptedPassword,
            blocked: !!this.read()[device.identity].blocked || this.blocked.has(device.identity),
          },
        ]),
    );
  }
  async save({ serial, mode, kind, password = '' }) {
    const identity = await this.device.identity(serial);
    const userId =
      mode === 'manual' ? null : this.device.credentialUser ? await this.device.credentialUser(serial) : 0;
    if (mode !== 'manual' && !Number.isInteger(userId)) throw Error(tr('common.verifyPhonesIdentity'));
    let replacement;
    if (mode !== 'manual') {
      if (mode !== 'automatic' || !['pin', 'password'].includes(kind))
        throw Error(tr('host.chooseUnlockMethod'));
      if (password) {
        validateUnlockPassword(kind, password);
        replacement = await this.vault.seal(password);
      }
    }
    await this.update((entries) => {
      const next = { ...entries };
      if (mode === 'manual') {
        delete next[identity];
        return next;
      }
      const previous = entries[identity];
      let encryptedPassword = replacement;
      if (
        !encryptedPassword &&
        previous?.kind === kind &&
        (previous.userId ?? 0) === userId &&
        previous.encryptedPassword &&
        !previous.blocked &&
        !this.blocked.has(identity)
      )
        encryptedPassword = previous.encryptedPassword;
      if (!encryptedPassword) throw Error(tr('common.enterPhonesScreenLock'));
      next[identity] = { kind, encryptedPassword, userId, revision: randomUUID(), blocked: false };
      return next;
    });
    this.blocked.delete(identity);
    return this.snapshot();
  }
  async confirmCredential(serial, { signal, expectedIdentity, canInput = () => true } = {}) {
    if (!this.device.authenticateCredential) return { handled: false, status: 'unavailable' };
    const identity = await this.device.identity(serial, signal);
    signal?.throwIfAborted();
    if (!identity || (expectedIdentity && identity !== expectedIdentity))
      return { handled: false, status: 'device_changed' };
    const entry = this.read()[identity];
    if (!entry?.encryptedPassword) return { handled: false, status: 'missing_saved_credential' };
    if (entry.blocked || this.blocked.has(identity))
      return { handled: false, status: 'saved_credential_rejected' };
    if (this.confirming.has(identity)) return { handled: true, status: 'in_progress' };
    const userId = this.device.credentialUser ? await this.device.credentialUser(serial, signal) : 0;
    if (userId !== (entry.userId ?? 0)) return { handled: false, status: 'credential_user_changed' };
    const check = () => !signal?.aborted && canInput() && this.read()[identity]?.revision === entry.revision;
    if (this.confirming.has(identity)) return { handled: true, status: 'in_progress' };
    this.confirming.add(identity);
    try {
      const password = await this.vault.open(entry.encryptedPassword);
      validateUnlockPassword(entry.kind, password);
      if (!check()) return { handled: false, status: 'canceled' };
      const key = identity + ':' + entry.revision;
      const result = await this.device.authenticateCredential(serial, password, {
        signal,
        identity,
        userId,
        canInput: check,
        canAttempt: (fingerprint) => this.credentialAttempts.get(key) !== fingerprint,
        onAttempt: (fingerprint) => this.credentialAttempts.set(key, fingerprint),
      });
      signal?.throwIfAborted();
      if (result.status === 'prompt_closed') this.credentialAttempts.delete(key);
      if (result.status === 'rejected')
        await this.update((current) => {
          if (current[identity]?.revision !== entry.revision) return current;
          this.blocked.add(identity);
          return { ...current, [identity]: { ...entry, blocked: true } };
        });
      return result;
    } finally {
      this.confirming.delete(identity);
    }
  }
  async prepare(serial, status, signal, preview, expectedIdentity) {
    if (status.locked !== true || status.screenOff !== true || !Object.keys(this.read()).length)
      return status;
    const identity = await this.device.identity(serial, signal).catch(() => null);
    signal?.throwIfAborted();
    if (
      !identity ||
      (preview && preview.identity !== identity) ||
      (expectedIdentity && expectedIdentity !== identity)
    )
      return status;
    if (this.pending.has(identity)) return this.pending.get(identity);
    const entry = this.read()[identity];
    if (!entry?.encryptedPassword || entry.blocked || this.blocked.has(identity)) return status;
    const userId = this.device.credentialUser ? await this.device.credentialUser(serial, signal) : 0;
    signal?.throwIfAborted();
    if (userId !== (entry.userId ?? 0)) return status;
    if (preview && (entry.kind !== preview.kind || !preview.canInput())) return status;
    const attempt = (async () => {
      let submitted = false;
      try {
        const password = await this.vault.open(entry.encryptedPassword);
        validateUnlockPassword(entry.kind, password);
        signal?.throwIfAborted();
        return await this.device.unlock(serial, password, {
          signal,
          identity,
          userId,
          canInput: () =>
            !signal?.aborted &&
            this.read()[identity]?.revision === entry.revision &&
            (!preview || preview.canInput()),
          onInput: () => {
            submitted = true;
            preview?.onInput();
          },
          ...(preview && {
            visibleOnly: true,
            kind: entry.kind,
          }),
        });
      } catch {
        signal?.throwIfAborted();
        // Only an actual credential submission can pause a password. Connection,
        // vault and preparation failures must not disable a valid saved password.
        if (submitted)
          await this.update((current) => {
            if (current[identity]?.revision !== entry.revision) return current;
            this.blocked.add(identity);
            return { ...current, [identity]: { ...entry, blocked: true } };
          });
        return this.device.status(serial, { signal, lightweight: !!preview });
      }
    })().finally(() => this.pending.delete(identity));
    this.pending.set(identity, attempt);
    return attempt;
  }
}
