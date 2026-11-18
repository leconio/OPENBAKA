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

export const wirelessMethods = {
  async pair({ host, port, code, qr = false, signal }) {
    this.validateAddress(host, port);
    if (!(qr ? /^[a-f0-9]{32}$/ : /^\d{6}$/).test(code))
      throw new Error(tr('host.invalidPairingInformation'));
    signal?.throwIfAborted();
    // Pairing data is passed through stdin rather than command arguments or logs.
    await new Promise((resolve, reject) => {
      const child = spawn(this.adbPath(), ['pair', endpoint(host, port)], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(signal ? { signal } : {}),
      });
      let output = '';
      child.stdout.on('data', (b) => (output += b));
      child.stderr.on('data', (b) => (output += b));
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(tr('host.pairingTimedRefresh')));
      }, 20000);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('exit', (status) => {
        clearTimeout(timer);
        status === 0 && /Successfully paired/.test(output)
          ? resolve()
          : reject(new Error(tr('common.pairingFailedCheck')));
      });
      child.stdin.end(code + '\n');
    });
    return { paired: true };
  },

  validateAddress(host, port) {
    endpoint(host, port);
  },

  async connect({ host, port, signal }) {
    const result = await this.adb(['connect', endpoint(host, port)], { signal });
    if (!/connected to|already connected/.test(result))
      throw new Error(tr('common.wirelessConnectionFailed'));
    return this.list();
  },

  async discoverWireless(signal) {
    try {
      return parseMdnsServices(await this.adb(['mdns', 'services'], { signal, timeout: 8000 }));
    } catch {
      throw new Error(tr('host.discoverWirelessPhones'));
    }
  },
};
