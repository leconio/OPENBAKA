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

export const controlMethods = {
  async startControl(serial) {
    if (!serial) throw new Error(tr('host.selectExecutionDevice'));
    let pending = this.startingControls.get(serial);
    if (!pending) {
      pending = this._startControl(serial)
        .catch(async () => {
          // scrcpy manages screen power. Phone tools can still use ADB.
          const state = await this.adb(['get-state'], { serial, timeout: 5000 }).catch(() => '');
          if (state.trim() !== 'device') throw new Error(tr('host.deviceDisconnectedAuthorized'));
          this.log?.('scrcpy', tr('host.turnPhoneScreen'));
          return this.status(serial, { lightweight: true });
        })
        .finally(() => this.startingControls.delete(serial));
      this.startingControls.set(serial, pending);
    }
    return pending;
  },

  async _startControl(serial) {
    const current = this.controls.get(serial);
    if (current?.exitCode === null && current.signalCode === null) return this.status(serial);
    this.screenControlAttempts.set(serial, performance.now());
    await fsp.mkdir(path.join(this.dataDir, 'logs'), { recursive: true });
    // Clear a previous adb display override before scrcpy applies its physical
    // display power mode. An adb power-off override can reject touch injection.
    await this.shell(['cmd', 'display', 'power-reset', '0'], { serial, timeout: 8000 }).catch(() => {});
    await this.shell(['input', 'keyevent', 'KEYCODE_WAKEUP'], { serial, timeout: 8000 });
    const args = ['-s', serial, '--turn-screen-off', '--stay-awake', '--power-off-on-close', '--no-audio'];
    args.push('--no-video', '--no-window');
    const child = spawn(this.scrcpyPath(), args, {
      windowsHide: true,
      env: scrcpyEnvironment(this.adbPath()),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.controls.set(serial, child);
    const stream = fs.createWriteStream(
      path.join(this.dataDir, 'logs', `scrcpy-${serial.replace(/[^a-zA-Z0-9.-]/g, '_')}.log`),
      { flags: 'a' },
    );
    child.stdout.pipe(stream, { end: false });
    child.stderr.pipe(stream, { end: false });
    let startError;
    child.once('error', (e) => {
      startError = e;
    });
    child.once('close', () => {
      stream.end();
      if (this.controls.get(serial) === child) this.controls.delete(serial);
    });
    await delay(1200);
    if (startError) throw startError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(tr('host.scrcpyStartCheck'));
    return this.status(serial);
  },

  openPreview(serial) {
    const current = this.previews.get(serial);
    if (current?.child.exitCode === null && current.child.signalCode === null && !current.child.killed)
      return current.ready;
    const child = spawn(
      this.scrcpyPath(),
      ['-s', serial, '--no-audio', '--no-control', '--no-power-on', '--window-title', `OPENBAKA · ${serial}`],
      { windowsHide: false, env: scrcpyEnvironment(this.adbPath()), stdio: 'ignore' },
    );
    let launchError;
    child.on('error', (e) => {
      launchError = e;
    });
    const session = {
      child,
      ready: delay(700).then(() => {
        if (launchError) throw launchError;
        if (child.exitCode !== null || child.signalCode !== null || child.killed)
          throw new Error(tr('host.separateMirrorStart'));
      }),
      closed: new Promise((resolve) => child.once('close', resolve)),
    };
    this.previews.set(serial, session);
    void session.closed.then(() => {
      if (this.previews.get(serial) === session) this.previews.delete(serial);
    });
    return session.ready;
  },

  async stopPreviews() {
    await Promise.all(
      [...this.previews.values()].map(async ({ child, closed }) => {
        if (child.exitCode === null && child.signalCode === null && !child.killed) child.kill();
        await Promise.race([closed, delay(3000, undefined, { ref: false })]);
      }),
    );
  },

  async sleepDisplay(serial, { bestEffort = false } = {}) {
    if (!serial) return;
    const status = await this.status(serial, { lightweight: true });
    if (status.screenOff === true) return status;
    if (
      bestEffort &&
      (status.screenOff !== false ||
        performance.now() - (this.screenControlAttempts.get(serial) ?? -Infinity) < SCREEN_RETRY_MS)
    )
      return status;
    const child = this.controls.get(serial);
    if (child?.exitCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await Promise.race([exited, delay(2500)]);
      if (this.controls.get(serial) === child) this.controls.delete(serial);
    }
    try {
      const restored = await this.startControl(serial);
      if (bestEffort || restored.screenOff === true) return restored;
      throw new Error(tr('host.turnPhoneScreenCheck'));
    } catch (error) {
      if (!bestEffort) {
        // System sleep may lock the phone. Use it only for explicit sleep or
        // shutdown, never as a fallback in the middle of an Agent task.
        await this.shell(['input', 'keyevent', 'KEYCODE_SLEEP'], { serial, timeout: 8000 }).catch(() => {});
        const sleeping = await this.status(serial, { lightweight: true });
        if (sleeping.screenOff === true) return sleeping;
      }
      throw error;
    }
  },

  async stopControl(onlySerial) {
    await Promise.allSettled([...this.startingControls.values()]);
    for (const serial of new Set([...this.controls.keys(), ...this.screenControlAttempts.keys()])) {
      if (onlySerial && onlySerial !== serial) continue;
      const child = this.controls.get(serial);
      if (child) await this.sleepDisplay(serial).catch(() => {});
      const current = this.controls.get(serial) || child;
      if (current?.exitCode === null) {
        const exited = new Promise((r) => current.once('exit', r));
        current.kill();
        await Promise.race([exited, delay(3000)]);
      }
      this.controls.delete(serial);
      this.screenControlAttempts.delete(serial);
      const status = await this.status(serial).catch(() => ({}));
      if (status.screenOff !== true)
        await this.shell(['input', 'keyevent', 'KEYCODE_SLEEP'], { serial, timeout: 8000 }).catch(() => {});
    }
  },

  async screenshot(serial, signal) {
    const bytes = await this.adb(['exec-out', 'screencap', '-p'], { serial, binary: true, signal });
    if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      throw new Error(tr('host.phoneReturnValid'));
    return {
      data: bytes.toString('base64'),
      mimeType: 'image/png',
      capturedAt: new Date().toISOString(),
      serial,
    };
  },
};
