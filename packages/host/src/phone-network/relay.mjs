import { randomBytes, createInterface, delay, tr, phoneNetworkPackage, activity } from './context.mjs';

function mappedPort(mappings, remote) {
  for (const line of mappings.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.at(-2) === remote) return parts.at(-1);
  }
}

export const relayMethods = {
  async start(serial, options = {}) {
    const phone = this.connectedPhone(serial);
    if (!phone) throw Error(tr('common.connectAuthorizePhone'));
    const target = { ...phone, originConnection: this.host.device.connection(serial) };
    return this.serialOperation(this.sessionKey(phone), () => this.startSession(target, options));
  },

  async startSession(target, options = {}) {
    this.assertControl(target.serial, options);
    const configuration = this.configuration();
    if (configuration.route === 'native') throw Error(tr('host.selectSharedNetwork'));
    const phone = this.preferredPhone(target);
    if (!phone) throw Error(tr('common.connectAuthorizePhone'));
    const session = this.createSession(target, configuration, options.owner);
    const previous = this.sessions.get(session.key);
    if (previous) await this.stopSession(previous);
    this.assertControl(target.serial, options);
    this.sessions.set(session.key, session);
    this.host.changed();
    return this.activate(session, phone, options);
  },

  async activate(session, phone, options = {}) {
    const { signal } = options;
    const runtime = this.runtime();
    try {
      this.checkStartup(session, options);
      if (!runtime) throw Error(tr('common.networkSharingComponents'));
      const target = await this.phoneTarget(phone, signal);
      const { serial, connection } = target;
      this.checkStartup(session, options);
      await this.host.device.startControl(serial);
      this.checkStartup(session, options);
      const existing = await this.host.device
        .getAppInfo(serial, phoneNetworkPackage, signal)
        .catch(() => null);
      this.checkStartup(session, options);
      const digest = this.apkDigest(runtime.apk);
      const key = phone.identity || serial;
      if (!existing?.installed || this.installed.get(key) !== digest) {
        await this.host.device.adb(['install', '-r', runtime.apk], {
          serial,
          connection,
          signal,
          timeout: 90000,
        });
        this.checkStartup(session, options);
        this.installed.set(key, digest);
      }
      await this.launchRelay(session, runtime.executable, options);
      this.checkStartup(session, options);
      await this.bindTarget(session, target, options);
      this.checkStartup(session, options);
    } catch (error) {
      session.error = String(error.message).replaceAll(session.token, '[redacted]');
      session.phase = 'error';
      session.wanted = false;
      await Promise.all([
        this.dispose(session),
        ...(session.androidStarted ? [this.stopSessionAndroid(session).catch(() => {})] : []),
      ]);
      if (signal?.aborted && this.sessions.get(session.key) === session) this.sessions.delete(session.key);
      this.host.changed();
      if (signal?.aborted) signal.throwIfAborted();
      throw Error(session.error);
    }
    return this.snapshot();
  },

  async launchRelay(session, executable, { signal } = {}) {
    const child = this.spawnRelay(executable, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    session.child = child;
    child.stderr.on('data', () => {}); // Diagnostics are status codes, never configuration or addresses.
    child.stdin.on('error', () => {});
    const lines = createInterface({ input: child.stdout });
    session.lines = lines;
    await new Promise((resolve, reject) => {
      let ready = false;
      const finish = (error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        error ? reject(error) : resolve();
      };
      const abort = () => finish(signal.reason);
      const timer = setTimeout(() => finish(Error(tr('host.networkSharingService'))), 15000);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      child.once('error', (error) => {
        finish(error);
      });
      child.once('exit', () => {
        if (!ready) finish(Error(tr('host.networkSharingServiceStart')));
        else if (session.wanted && !this.closing) {
          session.phase = 'error';
          session.error = tr('host.networkSharingServiceStopped');
          session.wanted = false;
          // Serialize with replacement/start. A late exit from the old relay
          // must never stop the new Android session on the same phone.
          void this.serialOperation(session.key, async () => {
            await this.dispose(session);
            if (this.sessions.get(session.key) !== session) return;
            await this.stopSessionAndroid(session).catch(() => {
              session.error = tr('host.stopNetworkSharing');
            });
            this.host.changed();
          });
          this.host.changed();
        }
      });
      lines.on('line', (line) => {
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        if (event.event === 'ready' && !ready) {
          if (!Number.isInteger(event.port) || event.port < 1 || event.port > 65535) return;
          ready = true;
          session.port = event.port;
          finish();
        } else if (session.wanted) {
          if (event.event === 'connected' && event.connection >= (session.connectionId || 0)) {
            session.connectionId = event.connection;
            session.phase = 'connected';
          }
          if (event.event === 'disconnected' && event.connection === session.connectionId)
            session.phase = 'reconnecting';
          if (event.event === 'stats') {
            session.up = event.up;
            session.down = event.down;
            session.udpReplies = event.udpReplies;
            if (event.udpReplies > 0) session.udp = 'verified';
          }
          this.host.changed();
        }
      });
      child.stdin.write(JSON.stringify({ token: session.token, proxy: session.proxy }) + '\n');
    });
  },

  async bind(session, phone, options = {}) {
    this.checkStartup(session, options);
    const target = await this.phoneTarget(phone, options.signal);
    return this.bindTarget(session, target, options);
  },

  async bindTarget(session, target, options) {
    this.checkStartup(session, options);
    const { serial, connection } = target;
    const { signal } = options;
    const previous = session.binding;
    const switching = previous && (previous.serial !== serial || previous.connection !== connection);
    const socket = switching ? 'kakabaka.network.' + randomBytes(8).toString('hex') : session.socket;
    session.error = null;
    session.phase = 'preparing';
    this.host.changed();
    await this.host.device.startControl(serial);
    this.checkStartup(session, options);
    if (!session.androidStarted) await this.stopAndroid(serial, signal, connection);
    if (switching) await this.removeMapping(previous, target);
    this.checkStartup(session, options);
    const remote = `localabstract:${socket}`,
      local = `tcp:${session.port}`;
    const mappings = await this.host.device.adb(['reverse', '--list'], {
      serial,
      connection,
      signal,
      timeout: 5000,
    });
    this.checkStartup(session, options);
    const existing = mappedPort(mappings, remote);
    if (existing && existing !== local) throw Error(tr('host.networkTunnelOccupied'));
    session.socket = socket;
    session.binding = { ...target, remote, local, identity: session.identity };
    if (!existing)
      await this.host.device.adb(['reverse', '--no-rebind', remote, local], {
        serial,
        connection,
        signal,
        timeout: 8000,
      });
    this.checkStartup(session, options);
    session.phase = session.connectionId ? 'reconnecting' : 'waiting_permission';
    this.host.changed();
    session.androidStarted = true;
    await this.host.device.shell(
      [
        'am',
        'start',
        '-W',
        '-n',
        activity,
        '--es',
        'socket',
        session.socket,
        '--es',
        'token',
        session.token,
        '--es',
        'route',
        session.proxy?.type || 'direct',
      ],
      { serial, connection, signal, timeout: 12000 },
    );
    this.checkStartup(session, options);
  },

  async dispose(session) {
    session.child?.stdin.end();
    if (session.child && session.child.exitCode === null) {
      const child = session.child;
      const stopped = new Promise((resolve) => child.once('exit', resolve));
      await Promise.race([stopped, delay(2000)]);
      if (child.exitCode === null) child.kill();
    }
    session.lines?.close();
    await this.removeMapping(session.binding);
  },

  async removeMapping(binding, alternate) {
    if (!binding) return;
    const { serial, connection, remote, local, identity } = binding;
    const remove = async (target) => {
      const adbOptions = { serial: target.serial, connection: target.connection, timeout: 5000 };
      const mappings = await this.host.device.adb(['reverse', '--list'], adbOptions);
      if (mappedPort(mappings, remote) === local)
        await this.host.device.adb(['reverse', '--remove', remote], adbOptions);
    };
    try {
      await remove({ serial, connection });
    } catch {
      // The Android daemon also exposes its reverse listeners to an authorized
      // connection to the same phone. Remove the exact old socket and port.
      try {
        const available = this.preferredPhone({ serial, identity, binding });
        const target = alternate || (available && (await this.phoneTarget(available)));
        if (target) await remove(target);
      } catch {}
    }
  },

  async stopAndroid(serial, signal, connection) {
    await this.host.device.shell(
      [
        'am',
        'broadcast',
        '--receiver-foreground',
        '-n',
        phoneNetworkPackage + '/.feature.network.DesktopControlReceiver',
        '-a',
        'com.kakabaka.android.STOP_NETWORK',
      ],
      { serial, connection, signal, timeout: 8000 },
    );
  },

  async stopSessionAndroid(session) {
    const binding = session.binding;
    if (binding && this.host.device.connection(binding.serial) === binding.connection)
      return this.stopAndroid(binding.serial, undefined, binding.connection);
    const phone = this.preferredPhone(session);
    if (phone) {
      const { serial, connection } = await this.phoneTarget(phone);
      await this.stopAndroid(serial, undefined, connection);
    }
  },

  stop(serial) {
    const session = this.sessionFor(serial);
    const phone = this.connectedPhone(serial);
    const key = session?.key || (phone && this.sessionKey(phone));
    if (!key) return this.snapshot();
    return this.serialOperation(key, () => {
      const current = this.sessionFor(serial);
      return current?.key === key ? this.stopSession(current) : this.snapshot();
    });
  },

  async stopSession(session) {
    session.wanted = false;
    session.phase = 'stopping';
    this.host.changed();
    // Shut the exit immediately, even if the Android stop broadcast is slow.
    await Promise.all([this.dispose(session), this.stopSessionAndroid(session).catch(() => {})]);
    this.sessions.delete(session.key);
    this.host.changed();
    return this.snapshot();
  },

  async reconcile(devices) {
    for (const session of this.sessions.values()) {
      if (!session.wanted || this.operations.has(session.key) || this.closing) continue;
      const phone = this.preferredPhone(session, devices);
      if (!phone) {
        if (session.phase !== 'reconnecting') {
          session.phase = 'reconnecting';
          this.host.changed();
        }
        if (session.wirelessService) {
          void this.serialOperation(session.key, () => this.recoverWireless(session)).catch(() => {});
        }
        continue;
      }
      const changed = !this.matchesConfiguration(session);
      if (!changed) {
        try {
          this.assertControl(session.serial, undefined, session);
        } catch {
          continue;
        }
      }
      if (
        changed ||
        !session.child ||
        session.phase === 'error' ||
        session.binding?.serial !== phone.serial ||
        session.binding?.connection !== this.host.device.connection(phone.serial)
      ) {
        void this.serialOperation(session.key, async () => {
          if (this.sessions.get(session.key) !== session || !session.wanted) return;
          if (!this.matchesConfiguration(session)) return this.replaceConfiguration(session, phone);
          this.assertControl(session.serial, undefined, session);
          if (!session.child) return this.activate(session, phone);
          await this.bind(session, phone);
          await this.rememberWirelessService(session, devices).catch(() => {});
        }).catch((error) => {
          if (this.sessions.get(session.key) !== session) return;
          session.error = String(error.message).replaceAll(session.token, '[redacted]');
          session.phase = 'error';
          this.host.changed();
        });
      } else if (!session.wirelessService)
        void this.rememberWirelessService(session, devices).catch(() => {});
    }
  },

  async replaceConfiguration(previous, phone, options = {}) {
    if (!previous.wanted || this.sessions.get(previous.key) !== previous) return this.snapshot();
    options.signal?.throwIfAborted();
    // Close the old exit before validating/activating its replacement. A failed
    // update must never keep forwarding through the previous connection choice.
    await this.stopSession(previous);
    options.signal?.throwIfAborted();
    const configuration = this.configuration();
    if (configuration.route === 'native') return this.snapshot();
    const session = this.createSession(previous, configuration, options.owner || previous.startupOwner);
    session.phase = 'reconnecting';
    this.sessions.set(session.key, session);
    this.host.changed();
    if (!phone) return this.snapshot();
    try {
      this.assertControl(session.serial, options, session);
    } catch (error) {
      session.phase = 'error';
      session.error = error.message;
      this.host.changed();
      throw error;
    }
    return this.activate(session, phone, options);
  },

  async reconfigure() {
    const results = await Promise.allSettled(
      this.sessionsToReconfigure().map((session) =>
        this.serialOperation(session.key, () => {
          const current = this.sessions.get(session.key);
          if (!current?.wanted || this.matchesConfiguration(current)) return this.snapshot();
          return this.replaceConfiguration(current, this.preferredPhone(current));
        }),
      ),
    );
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length)
      throw new AggregateError(
        failures.map((result) => result.reason),
        tr('host.networkSettingsSaved'),
      );
    return this.snapshot();
  },

  async close() {
    this.closing = true;
    await Promise.allSettled([...this.operations.values()]);
    await Promise.allSettled([...this.sessions.values()].map((session) => this.stopSession(session)));
  },
};
