import {
  tr,
  parseDeviceCredentialPrompt,
  deviceCredentialPackages,
  execFile,
  spawn,
  fs,
  fsp,
  path,
  promisify,
  delay,
  endpoint,
  isWirelessSerial,
  parseMdnsServices,
  InputMethodGuard,
  createHash,
  randomUUID,
  XMLParser,
  SETTINGS_PAGES,
  validateShortcut,
  queryAdbForwards,
  validPackage,
  primaryDisplayPower,
  execute,
  SCREEN_RETRY_MS,
  hierarchyParser,
  quoteAndroid,
  scrcpyEnvironment,
  credentialKind,
} from './context.mjs';

export const credentialMethods = {
  async credentialField(serial, signal) {
    try {
      const hierarchy = await this.adb(['shell', '-tt', 'uiautomator', 'dump', '/dev/tty'], {
        serial,
        signal,
        timeout: 5000,
      });
      return credentialKind(hierarchy);
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  },

  async credentialPrompt(serial, signal) {
    const [elements, windows, owners] = await Promise.all([
      this.credentialReader?.(serial, signal) || null,
      this.shell(['dumpsys', 'window'], { serial, signal, timeout: 7000 }),
      this.credentialOwners(serial, signal),
    ]);
    signal?.throwIfAborted();
    // A valid Android RPC snapshot can also mean that no credential prompt is
    // visible. Do not open a second UiAutomation connection in that case.
    if (Array.isArray(elements)) return parseDeviceCredentialPrompt(elements, windows, owners);
    const xml = await this.adb(['shell', '-tt', 'uiautomator', 'dump', '/dev/tty'], {
      serial,
      signal,
      timeout: 7000,
    });
    return parseDeviceCredentialPrompt(xml, windows, owners);
  },

  async credentialOwners(serial, signal) {
    const user = await this.credentialUser(serial, signal);
    if (user === null) return {};
    const values = await Promise.all(
      deviceCredentialPackages.map((owner) =>
        this.shell(['cmd', 'package', 'list', 'packages', '-s', '-U', '--user', String(user), owner], {
          serial,
          signal,
          timeout: 5000,
        }),
      ),
    );
    const owners = {};
    for (const value of values)
      for (const match of value.matchAll(/^package:(\S+)\s+uid:(\d+)/gm))
        if (deviceCredentialPackages.includes(match[1])) owners[match[1]] = Number(match[2]);
    return owners;
  },

  async credentialUser(serial, signal) {
    const value = (await this.shell(['am', 'get-current-user'], { serial, signal, timeout: 5000 })).trim();
    return /^\d+$/.test(value) ? Number(value) : null;
  },

  async authenticateCredential(
    serial,
    password,
    {
      signal,
      identity,
      userId = 0,
      canInput = () => true,
      canAttempt = () => true,
      onAttempt = () => {},
    } = {},
  ) {
    let prompt = await this.credentialPrompt(serial, signal);
    if (!prompt) return { handled: false, status: 'not_device_credential' };
    if (prompt.userId !== userId) return { handled: false, status: 'credential_user_changed' };
    const current = async (expected) => {
      signal?.throwIfAborted();
      if (!canInput()) return false;
      if (identity && (await this.identity(serial, signal)) !== identity) return false;
      const fresh = await this.credentialPrompt(serial, signal);
      return (
        fresh?.fingerprint === expected.fingerprint &&
        fresh.userId === userId &&
        (!expected.field?.focused || fresh.field?.focused) &&
        canInput()
      );
    };
    if (!(await current(prompt))) return { handled: false, status: 'page_changed' };
    if (prompt.kind === 'chooser') {
      await this.shell(['input', 'tap', String(prompt.chooser.x), String(prompt.chooser.y)], {
        serial,
        signal,
      });
      await delay(250, undefined, { signal });
      prompt = await this.credentialPrompt(serial, signal);
      if (prompt?.kind !== 'entry') return { handled: false, status: 'credential_field_pending' };
    }
    if (!canAttempt(prompt.fingerprint)) return { handled: true, status: 'already_submitted' };
    if (!prompt.field.focused) {
      if (!(await current(prompt))) return { handled: false, status: 'page_changed' };
      await this.shell(['input', 'tap', String(prompt.field.x), String(prompt.field.y)], { serial, signal });
      prompt = await this.credentialPrompt(serial, signal);
      if (!prompt?.field?.focused) return { handled: false, status: 'field_not_focused' };
    }
    if (!(await current(prompt))) return { handled: false, status: 'page_changed' };
    const status = await this.status(serial, { signal, lightweight: true });
    if (status.screenOff !== true || !canInput()) return { handled: false, status: 'screen_not_private' };
    const content = password
      .split(/(%)/)
      .filter(Boolean)
      .map((part) => 'input text ' + quoteAndroid(part.replaceAll(' ', '%s')));
    const guard = 'dumpsys window | grep -F ' + quoteAndroid(prompt.focusSignature) + ' >/dev/null || exit 3';
    onAttempt(prompt.fingerprint);
    await this.privateShell(
      serial,
      [
        guard,
        'input keyevent KEYCODE_MOVE_END',
        guard,
        'input keyevent ' + Array(64).fill('KEYCODE_DEL').join(' '),
        ...content.flatMap((line) => [guard, line]),
      ].join('\n'),
      signal,
    );
    await delay(250, undefined, { signal });
    let fresh = await this.credentialPrompt(serial, signal);
    if (!canInput()) return { handled: true, status: 'canceled', submitted: true };
    if (!fresh) return { handled: true, status: 'prompt_closed', submitted: true };
    if (fresh.fingerprint !== prompt.fingerprint)
      return { handled: true, status: 'page_changed', submitted: true };
    if (fresh.rejected) return { handled: true, status: 'rejected', submitted: true };
    if (!(await current(fresh))) return { handled: true, status: 'page_changed', submitted: true };
    const submit = fresh.confirm
      ? 'input tap ' + fresh.confirm.x + ' ' + fresh.confirm.y
      : fresh.field.focused
        ? 'input keyevent KEYCODE_ENTER'
        : null;
    if (submit) await this.privateShell(serial, guard + '\n' + submit, signal);
    await delay(450, undefined, { signal });
    fresh = await this.credentialPrompt(serial, signal);
    if (!canInput()) return { handled: true, status: 'canceled', submitted: true };
    return {
      handled: true,
      status: !fresh ? 'prompt_closed' : fresh.rejected ? 'rejected' : 'unverified',
      submitted: true,
    };
  },

  async privateShell(serial, script, signal) {
    // Keep lock credentials out of the desktop process list and error strings.
    await new Promise((resolve, reject) => {
      const child = spawn(this.adbPath(), ['-s', serial, 'shell'], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        ...(signal ? { signal } : {}),
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(Error(tr('host.automaticUnlockFinish')));
      }, 10000);
      child.once('error', () => {
        clearTimeout(timer);
        reject(Error(tr('host.automaticUnlockFinish')));
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        code === 0 ? resolve() : reject(Error(tr('host.automaticUnlockFinish')));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(script + '\n');
    });
  },

  async unlock(
    serial,
    password,
    { signal, identity, userId, visibleOnly, kind, canInput = () => true, onInput } = {},
  ) {
    const readStatus = () => this.status(serial, { signal, lightweight: !!visibleOnly });
    let status = await readStatus();
    if (status.locked === false) return status;
    if (status.locked !== true || status.screenOff !== true) {
      if (visibleOnly) return status;
      throw Error(tr('host.confirmPhoneLocked'));
    }
    signal?.throwIfAborted();
    if (!visibleOnly) {
      await this.shell(['wm', 'dismiss-keyguard'], { serial, signal });
      await delay(200, undefined, { signal });
      status = await readStatus();
      if (status.locked === false) return status;
      if (status.locked !== true || status.screenOff !== true) throw Error(tr('host.confirmPhoneLocked'));
    }
    if (visibleOnly) {
      if ((await this.credentialField(serial, signal)) !== kind) return status;
      status = await readStatus();
      if (status.locked !== true || status.screenOff !== true) return status;
    }
    if (identity && (await this.identity(serial, signal)) !== identity)
      throw Error(tr('common.verifyPhonesIdentity'));
    if (!canInput()) return status;
    if (userId !== undefined && (await this.credentialUser(serial, signal)) !== userId) return status;
    signal?.throwIfAborted();
    // Android input translates %s into a space. Split literal % characters so
    // a password containing "%s" is never silently changed.
    const text = password
      .split(/(%)/)
      .filter(Boolean)
      .map((part) => 'input text ' + quoteAndroid(part.replaceAll(' ', '%s')));
    onInput?.();
    await this.privateShell(
      serial,
      [
        ...(userId !== undefined
          ? ['[ "$(am get-current-user)" = ' + quoteAndroid(userId) + ' ] || exit 3']
          : []),
        'input keyevent KEYCODE_MOVE_END',
        'input keyevent ' + Array(64).fill('KEYCODE_DEL').join(' '),
        ...text,
      ].join('\n'),
      signal,
    );
    await delay(300, undefined, { signal });
    status = await readStatus();
    // PIN auto-confirm can already have unlocked the phone. Never send Enter
    // into the foreground application after a successful automatic unlock.
    let confirm = status.locked === true && status.screenOff === true;
    if (confirm && visibleOnly) {
      const field = await this.credentialField(serial, signal);
      status = await readStatus();
      confirm = field === kind && status.locked === true && status.screenOff === true;
    }
    if (confirm && canInput()) {
      await this.shell(['input', 'keyevent', 'KEYCODE_ENTER'], { serial, signal });
      await delay(650, undefined, { signal });
    }
    status = await readStatus();
    if (status.locked !== false || status.screenOff !== true) throw Error(tr('host.automaticUnlockFinish'));
    return status;
  },
};
