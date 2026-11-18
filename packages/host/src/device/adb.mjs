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

export const adbMethods = {
  adbPath() {
    return (
      this.config().adbPath ||
      [
        path.join(this.root, 'runtime', 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'),
        process.env.KAKA_ADB_PATH || '',
      ].find((p) => fs.existsSync(p)) ||
      'adb'
    );
  },

  scrcpyPath() {
    return (
      this.config().scrcpyPath ||
      [
        path.join(this.root, 'runtime', 'scrcpy', process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy'),
        process.env.KAKA_SCRCPY_PATH || '',
      ].find((p) => fs.existsSync(p)) ||
      'scrcpy'
    );
  },

  async adb(
    args,
    { serial, connection, signal, timeout = 30000, binary = false, maxBuffer = 32 * 1024 * 1024 } = {},
  ) {
    if (connection && this.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
    const target = connection?.transportId ? ['-t', connection.transportId] : serial ? ['-s', serial] : [];
    const result = await execute(this.adbPath(), [...target, ...args], {
      windowsHide: true,
      encoding: binary ? 'buffer' : 'utf8',
      maxBuffer,
      timeout,
      ...(signal ? { signal } : {}),
    });
    return result.stdout;
  },

  async shell(args, options) {
    return this.adb(['shell', args.map(quoteAndroid).join(' ')], options);
  },

  async forwardList(signal) {
    try {
      return await queryAdbForwards({ signal });
    } catch (error) {
      signal?.throwIfAborted();
      return this.adb(['forward', '--list'], { signal, timeout: 5000 });
    }
  },

  async list() {
    const raw = await this.adb(['devices', '-l']);
    const connections = new Map();
    const devices = raw
      .split(/\r?\n/)
      .slice(1)
      .filter((line) => line.trim() && !line.startsWith('*'))
      .map((line) => {
        const [serial, state, ...fields] = line.trim().split(/\s+/);
        const info = Object.fromEntries(
          fields.map((field) => {
            const separator = field.indexOf(':');
            return [field.slice(0, separator), field.slice(separator + 1)];
          }),
        );
        if (state === 'device') {
          const transportId = info.transport_id || null;
          const current = this.connections.get(serial);
          connections.set(
            serial,
            current?.transportId === transportId ? current : { transportId, nonce: randomUUID() },
          );
        }
        return {
          serial,
          state,
          model: info.model?.replaceAll('_', ' ') || serial,
          transport: isWirelessSerial(serial) ? 'Wi-Fi' : 'USB',
        };
      });
    // ADB reconnects invalidate observations. Either scrcpy process can come
    // and go while the underlying transport stays the same.
    for (const [serial, previous] of this.connections) {
      if (connections.get(serial) !== previous) {
        this.androidVersions.delete(serial);
        this.deviceInfo.delete(serial);
      }
    }
    this.connections = connections;
    return Promise.all(
      devices.map(async (device) => ({
        ...device,
        identity: device.state === 'device' ? await this.identity(device.serial).catch(() => null) : null,
      })),
    );
  },

  connection(serial) {
    return this.connections.get(serial);
  },

  async identity(serial, signal, connection) {
    const hardware = (
      await this.shell(['getprop', 'ro.serialno'], { serial, connection, signal, timeout: 8000 })
    ).trim();
    if (!hardware || /^(unknown|null|0+)$/i.test(hardware))
      throw Object.assign(Error(tr('common.verifyPhonesIdentity')), {
        code: 'DEVICE_IDENTITY_UNAVAILABLE',
        retryable: false,
      });
    return createHash('sha256').update(hardware).digest('hex');
  },

  async setupIdentity(serial, signal) {
    try {
      return await this.identity(serial, signal);
    } catch (error) {
      if (error.code !== 'DEVICE_IDENTITY_UNAVAILABLE') throw error;
    }
    signal?.throwIfAborted();
    const connection = this.connection(serial);
    if (!connection?.nonce)
      throw Object.assign(Error(tr('common.verifyPhonesIdentity')), {
        code: 'DEVICE_IDENTITY_UNAVAILABLE',
        retryable: false,
      });
    const id = (
      await this.shell(['settings', '--user', '0', 'get', 'secure', 'android_id'], {
        serial,
        signal,
        timeout: 8000,
      })
    ).trim();
    if (!/^[a-f0-9]{16}$/i.test(id) || /^0+$/.test(id) || this.connection(serial) !== connection)
      throw Object.assign(Error(tr('host.phoneConnectionChanged')), {
        code: 'DEVICE_CONNECTION_CHANGED',
        retryable: false,
      });
    return (
      'session:' +
      createHash('sha256')
        .update(JSON.stringify([connection.nonce, id]))
        .digest('hex')
    );
  },

  async getDeviceInfo(serial, signal) {
    signal?.throwIfAborted();
    const connection = this.connection(serial);
    const cached = this.deviceInfo.get(serial);
    if (connection && cached?.connection === connection) return cached.promise;
    const promise = (async () => {
      const properties = [
        'ro.product.manufacturer',
        'ro.product.model',
        'ro.build.version.release',
        'ro.build.version.sdk',
        'ro.product.cpu.abilist',
        'persist.sys.locale',
        'ro.build.version.oneui',
      ];
      const raw = await this.adb(['shell', properties.map((property) => `getprop ${property}`).join('\n')], {
        serial,
        signal,
        timeout: 8000,
      });
      if (this.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
      const values = raw
        .replaceAll('\r', '')
        .split('\n')
        .map((line) => line.trim());
      if (!values[2] || !/^\d+$/.test(values[3] || '')) throw Error(tr('host.cannotReadPhone'));
      return {
        manufacturer: values[0],
        model: values[1],
        androidVersion: values[2],
        apiLevel: Number(values[3]),
        abis: values[4]?.split(',').filter(Boolean) || [],
        locale: values[5] || null,
        ...(values[6] ? { oneUiBuild: values[6] } : {}),
        source: 'Android system properties',
      };
    })();
    if (connection) this.deviceInfo.set(serial, { connection, promise });
    try {
      return await promise;
    } catch (error) {
      if (this.deviceInfo.get(serial)?.promise === promise) this.deviceInfo.delete(serial);
      throw error;
    }
  },

  async getAppInfo(serial, packageName, signal, user = 'current') {
    if (!validPackage(packageName)) throw Error(tr('host.invalidAppPackage'));
    signal?.throwIfAborted();
    const connection = this.connection(serial);
    const results = await Promise.allSettled([
      this.shell(['cmd', 'package', 'list', 'packages', '--user', String(user), packageName], {
        serial,
        signal,
        timeout: 8000,
      }),
      this.shell(['dumpsys', 'package', packageName], { serial, signal, timeout: 8000 }),
    ]);
    signal?.throwIfAborted();
    if (this.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
    if (results[0].status !== 'fulfilled') throw Error(tr('host.readAppInformation'));
    const packages = results[0].value.trim().split(/\r?\n/).filter(Boolean);
    if (packages.some((row) => !row.startsWith('package:') || !validPackage(row.slice(8))))
      throw Error(tr('host.readAppInformation'));
    if (!packages.includes('package:' + packageName))
      return {
        packageName,
        installed: false,
        versionName: null,
        versionCode: null,
        source: 'Android PackageManager (current user)',
      };
    if (results[1].status !== 'fulfilled') throw Error(tr('host.readAppInformation'));
    const raw = results[1].value;
    const versionName =
      raw
        .match(/^\s*versionName=(.+)$/m)?.[1]
        .trim()
        .slice(0, 240) || null;
    const versionCode = raw.match(/^\s*versionCode=(\d+)\b/m)?.[1] || null;
    if (!versionName && !versionCode) throw Error(tr('host.appInformationChanged'));
    return {
      packageName,
      installed: true,
      versionName,
      versionCode,
      source: 'Android PackageManager (current user)',
    };
  },

  async openSettings(serial, args) {
    validateShortcut('mobile_open_settings', args);
    const result = await this.shell(
      ['am', 'start', '-W', '-a', SETTINGS_PAGES[args.section], '-f', '0x14000000'],
      { serial, timeout: 15000 },
    );
    if (/Error:|Exception|unable to resolve|Permission Denial/i.test(result) || !/Status:\s*ok/i.test(result))
      throw Error(tr('host.cannotOpenSettings'));
    return { section: args.section, opened: true };
  },

  async status(serial, { lightweight = false, signal } = {}) {
    if (!serial) return { locked: null, screenOff: null };
    const connection = this.connection(serial);
    const options = { serial, signal, timeout: 10000 };
    if (lightweight) {
      try {
        // One ADB round-trip; both safety signals remain live. Filter on the
        // phone so full compositor/window dumps do not cross the USB link.
        const state = await this.adb(
          [
            'shell',
            "dumpsys window policy | grep -E 'showing=|inputRestricted='; dumpsys SurfaceFlinger | grep -Ei '^[[:space:]]*(Display [0-9]+|Virtual Display)|powerMode='",
          ],
          options,
        );
        const status = this.parseStatus(serial, state, state, this.androidVersions.get(serial) || null);
        if (status.locked !== null && status.screenOff !== null) return status;
      } catch {
        signal?.throwIfAborted();
      }
      return this.status(serial, { signal });
    }
    const [policy, compositor, version] = await Promise.allSettled([
      this.shell(['dumpsys', 'window', 'policy'], options),
      this.shell(['dumpsys', 'SurfaceFlinger'], options),
      this.androidVersions.has(serial)
        ? Promise.resolve(this.androidVersions.get(serial))
        : this.shell(['getprop', 'ro.build.version.release'], options),
    ]);
    signal?.throwIfAborted();
    const p = policy.status === 'fulfilled' ? policy.value : '';
    const c = compositor.status === 'fulfilled' ? compositor.value : '';
    const android = version.status === 'fulfilled' ? version.value.trim() : null;
    if (android && connection && this.connection(serial) === connection)
      this.androidVersions.set(serial, android);
    return this.parseStatus(serial, p, c, android);
  },

  parseStatus(serial, p, c, android) {
    const mode = primaryDisplayPower(c);
    const screenOff = mode === 'OFF' ? true : /^(?:ON|NORMAL|DOZE|DOZE_SUSPEND)$/.test(mode) ? false : null;
    const showing = p.match(/\bshowing=(true|false)\b/)?.[1];
    const restricted = p.match(/\binputRestricted=(true|false)\b/)?.[1];
    return {
      locked: showing && showing === restricted ? showing === 'true' : null,
      screenOff,
      android,
      controlConnected: this.controls.get(serial)?.exitCode === null,
    };
  },

  async inspect(serial) {
    const results = await Promise.allSettled([
      this.status(serial),
      this.shell(['wm', 'size'], { serial, timeout: 6000 }),
      this.shell(['getprop', 'ro.build.version.sdk'], { serial, timeout: 6000 }),
      this.input.read(serial),
      this.shell(['dumpsys', 'display'], { serial, timeout: 6000 }),
    ]);
    const text = (i) => (results[i].status === 'fulfilled' ? String(results[i].value) : '');
    const sizes = [...text(1).matchAll(/(\d+)x(\d+)/g)],
      size = sizes.at(-1);
    const ids = [...new Set([...text(4).matchAll(/mDisplayId=(\d+)/g)].map((m) => Number(m[1])))];
    return {
      serial,
      checkedAt: new Date().toISOString(),
      status: results[0].status === 'fulfilled' ? results[0].value : {},
      apiLevel: Number(text(2).trim()) || null,
      size: size ? { width: Number(size[1]), height: Number(size[2]) } : null,
      inputMethod: text(3).trim() || null,
      displays: ids,
      primaryDisplayOnly: true,
      checks: [
        { name: tr('host.deviceStatus'), ok: results[0].status === 'fulfilled' },
        { name: tr('host.screenSize'), ok: !!size },
        { name: tr('host.keyboardDetection'), ok: !!text(3) },
      ],
    };
  },

  async disconnect(serial) {
    if (!isWirelessSerial(serial)) throw new Error(tr('host.usbDeviceDisconnect'));
    return this.adb(['disconnect', serial]);
  },
};
