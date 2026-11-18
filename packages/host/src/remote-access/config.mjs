import {
  fs,
  path,
  spawn,
  randomUUID,
  delay,
  tr,
  abortableWait,
  remoteAccessTool,
  existing,
} from './context.mjs';
const stunFor = (broker) => broker.hostname + ':3478';

export const configMethods = {
  async configuration() {
    if (this.host.state?.settings?.mirrorLinksEnabled === false) return null;
    // Remote links need an explicitly configured broker. This source release
    // ships no shared signaling service.
    const stored = this.host.state?.remoteAccessConfig;
    const local = await this.localConfiguration();
    if (stored?.enabled === true) {
      return this.validateConfiguration({
        ...this.transportConfiguration(local || {}),
        ...(stored.tcpSTUN ? { tcpSTUN: stored.tcpSTUN } : {}),
        ...(stored.udpSTUN ? { udpSTUN: stored.udpSTUN } : {}),
        broker: stored.broker,
        apiKey: stored.key ? await this.host.vault.open(stored.key) : undefined,
      });
    }
    return local ? this.validateConfiguration(local) : null;
  },

  async localConfiguration() {
    const root = this.host.root;
    const source = path.basename(root) === 'dist' ? path.dirname(root) : root;
    const file = await existing([
      this.env.KAKA_P2P_CONFIG,
      path.join(this.host.dataDir, 'p2p/host-config.json'),
      path.join(source, '.kaka/p2p/host-config.json'),
    ]);
    if (!file) return null;
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
      return value;
    } catch {
      throw Error(tr('host.remoteAccessConfiguration'));
    }
  },

  transportConfiguration(cfg) {
    const profile = {};
    for (const key of ['tcpSTUN', 'httpKeepalive', 'scrcpyServerPath']) {
      if (cfg[key] === undefined) continue;
      if (typeof cfg[key] !== 'string' || !cfg[key] || /[\r\n\0]/.test(cfg[key]))
        throw Error(tr('host.remoteAccessConfiguration'));
      profile[key] = cfg[key];
    }
    for (const key of ['tcpFallbacks', 'udpSTUN']) {
      if (cfg[key] === undefined) continue;
      if (
        !Array.isArray(cfg[key]) ||
        cfg[key].length > 16 ||
        cfg[key].some((v) => typeof v !== 'string' || !v || v.length > 255 || /[\r\n\0]/.test(v))
      )
        throw Error(tr('host.remoteAccessConfiguration'));
      profile[key] = [...cfg[key]];
    }
    if (cfg.tcpBindPort !== undefined) {
      if (!Number.isInteger(cfg.tcpBindPort) || cfg.tcpBindPort < 0 || cfg.tcpBindPort > 65535)
        throw Error(tr('host.remoteAccessConfiguration'));
      profile.tcpBindPort = cfg.tcpBindPort;
    }
    return profile;
  },

  validateConfiguration(cfg) {
    try {
      const url = new URL(cfg.broker);
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.pathname.replace(/\/+$/, '') !== '/p2p' ||
        url.search ||
        url.hash
      )
        throw Error();
      const profile = this.transportConfiguration(cfg);
      const broker = url.origin + '/p2p';
      const stun = profile.tcpSTUN || stunFor(url);
      if (cfg.apiKey === undefined || cfg.apiKey === null) {
        // The broker's rate-limited temporary-room API needs no shared secret.
        return {
          ...profile,
          broker,
          temporaryRooms: true,
          tcpSTUN: stun,
          udpSTUN: profile.udpSTUN || [stun],
        };
      }
      if (
        typeof cfg.apiKey !== 'string' ||
        !cfg.apiKey.trim() ||
        cfg.apiKey.length > 4096 ||
        /[\r\n]/.test(cfg.apiKey)
      )
        throw Error();
      return {
        ...profile,
        broker,
        tcpSTUN: stun,
        udpSTUN: profile.udpSTUN || [stun],
        apiKey: cfg.apiKey.trim(),
      };
    } catch {
      throw Error(tr('host.remoteAccessConfiguration'));
    }
  },

  async components(cfg = {}) {
    const root = this.host.root;
    const source = path.basename(root) === 'dist' ? path.dirname(root) : root;
    const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
    const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
    const exe = process.platform === 'win32' ? '.exe' : '';
    const binary = await existing([
      this.env.KAKA_P2P_BINARY,
      path.join(root, 'runtime/p2p', 'kaka-p2p' + exe),
      path.join(source, '.cache/runtime', `${process.platform}-${process.arch}`, 'p2p', 'kaka-p2p' + exe),
      path.join(source, 'artifacts/p2p-host', `${platform}-${arch}`, 'kaka-p2p' + exe),
    ]);
    const scrcpy = this.host.device.scrcpyPath();
    const server = await existing([
      path.join(root, 'runtime/scrcpy/scrcpy-server'),
      path.isAbsolute(scrcpy) ? path.join(path.dirname(scrcpy), 'scrcpy-server') : '',
      cfg.scrcpyServerPath,
    ]);
    return { binary, server };
  },

  async refreshConfiguration() {
    const generation = (this.statusGeneration || 0) + 1;
    this.statusGeneration = generation;
    const { readiness } = await this.configurationStatus();
    if (generation !== this.statusGeneration) return this.readiness;
    this.readiness = readiness;
    this.host.changed();
    return readiness;
  },

  async configurationStatus() {
    let cfg = null,
      invalid = false;
    try {
      cfg = await this.configuration();
    } catch {
      invalid = true;
    }
    const components = await this.components(cfg || {});
    const readiness = {
      ready: Boolean(cfg && !cfg.temporaryRooms && components.binary && components.server),
      configured: Boolean(cfg),
      components: Boolean(components.binary && components.server),
      invalid,
      broker: cfg?.broker || '',
      stun: cfg?.tcpSTUN || '',
      stunCustom: Boolean(this.host.state?.remoteAccessConfig?.tcpSTUN),
      enabled: this.host.state?.settings?.mirrorLinksEnabled !== false,
      service: 'unchecked',
    };
    return { config: cfg, binary: components.binary, readiness };
  },

  saveConfiguration(input) {
    return this.queueConfiguration(async () => {
      let next;
      if (input.clear === true) next = { enabled: false };
      else {
        const stun = typeof input.stun === 'string' ? input.stun.trim() : '';
        const cfg = this.validateConfiguration({
          broker: input.broker,
          apiKey: input.apiKey,
          ...(stun ? { tcpSTUN: stun } : {}),
        });
        const transport = stun ? { tcpSTUN: cfg.tcpSTUN, udpSTUN: cfg.udpSTUN } : {};
        let key;
        if (cfg.apiKey) key = await this.host.vault.seal(cfg.apiKey);
        else if (input.apiKey === undefined) {
          const saved = this.host.state.remoteAccessConfig;
          if (saved?.enabled === true) {
            if (saved.broker === cfg.broker) key = saved.key;
          } else {
            const local = await this.localConfiguration();
            if (local?.apiKey) {
              const source = this.validateConfiguration(local);
              if (source.broker === cfg.broker) key = await this.host.vault.seal(source.apiKey);
            }
          }
        }
        next = key
          ? { enabled: true, broker: cfg.broker, key, ...transport }
          : { enabled: true, broker: cfg.broker, temporaryRooms: true, ...transport };
      }
      const previous = this.host.state.remoteAccessConfig;
      this.host.state.remoteAccessConfig = next;
      try {
        await this.host.persist();
      } catch (error) {
        this.host.state.remoteAccessConfig = previous;
        throw error;
      }
      await this.close();
      return this.refreshConfiguration();
    });
  },

  setEnabled(enabled) {
    return this.queueConfiguration(async () => {
      const settings = this.host.state.settings;
      if ((settings.mirrorLinksEnabled !== false) !== enabled) {
        const previous = settings.mirrorLinksEnabled;
        settings.mirrorLinksEnabled = enabled;
        try {
          await this.host.persist();
        } catch (error) {
          settings.mirrorLinksEnabled = previous;
          throw error;
        }
        if (!enabled) {
          const current = this.current;
          await this.close();
          if (current)
            await this.host.interventionLinkUnavailable?.(
              current.task,
              current.interventionId,
              'unavailable',
            );
        }
      }
      return this.checkNetwork();
    });
  },

  queueConfiguration(operation) {
    this.configuring = (this.configuring || Promise.resolve()).catch(() => {}).then(operation);
    return this.configuring;
  },

  snapshot() {
    return this.current
      ? {
          serial: this.current.serial,
          mode: this.mode,
          expiresAt: this.current.invite.expiresAt,
          taskId: this.controlled?.task?.id || null,
        }
      : null;
  },
};
