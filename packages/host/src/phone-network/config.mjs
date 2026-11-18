import {
  fs,
  path,
  randomBytes,
  tr,
  phoneNetworkApk,
  phoneNetworkRoute,
  phoneNetworkUDP,
} from './context.mjs';
import { findWirelessPhone } from '../wireless.mjs';

export const configMethods = {
  runtime() {
    const name = process.platform === 'win32' ? 'kaka-network.exe' : 'kaka-network';
    const roots = [
      process.env.KAKA_NETWORK_RUNTIME,
      path.join(this.host.root, 'runtime', 'network'),
      path.join(this.host.root, '.cache', 'runtime', `${process.platform}-${process.arch}`, 'network'),
    ].filter(Boolean);
    const directory = roots.find(
      (root) => fs.existsSync(path.join(root, name)) && fs.existsSync(path.join(root, phoneNetworkApk)),
    );
    return directory
      ? { executable: path.join(directory, name), apk: path.join(directory, phoneNetworkApk) }
      : null;
  },

  snapshot() {
    const route = this.host.state?.settings.phoneNetworkRoute || 'direct';
    return {
      available: !!this.runtime(),
      udp: phoneNetworkUDP(route, this.host.networkProxy),
      sessions: [...this.sessions.values()].map(
        ({ serial, identity, binding, wanted, phase, error, udp, up, down, udpReplies }) => ({
          serial,
          identity,
          transport: binding?.transport ?? null,
          transportSerial: binding?.serial ?? null,
          wanted,
          phase,
          error,
          udp,
          up,
          down,
          udpReplies,
        }),
      ),
    };
  },

  async phoneTarget(phone, signal) {
    const { serial, transport, identity } = phone;
    const connection = this.host.device.connection(serial);
    if (identity && (await this.host.device.identity(serial, signal, connection)) !== identity)
      throw Error(tr('host.deviceIdentityChanged'));
    if (this.host.device.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
    return { serial, transport, connection };
  },

  connectedPhone(serial) {
    return this.host.devices.find((phone) => phone.serial === serial && phone.state === 'device');
  },

  sessionKey(phone) {
    return phone.identity ? 'device:' + phone.identity : phone.serial;
  },

  preferredPhone(target, devices = this.host.devices) {
    const candidates = devices.filter((phone) => {
      if (phone.state !== 'device' || !['USB', 'Wi-Fi'].includes(phone.transport)) return false;
      if (target.identity) return phone.identity === target.identity;
      if (phone.serial !== target.serial) return false;
      if (phone.transport === 'USB') return true;
      const connection = this.host.device.connection(phone.serial);
      return connection && connection === target.originConnection;
    });
    return (
      candidates.find((phone) => phone.transport === 'USB') ||
      candidates.find((phone) => phone.serial === target.binding?.serial) ||
      candidates[0]
    );
  },

  async rememberWirelessService(session, devices) {
    if (!session.identity || session.wirelessService || session.discoveringWireless) return;
    const wireless = devices.filter((phone) => phone.state === 'device' && phone.transport === 'Wi-Fi');
    if (!wireless.some((phone) => phone.identity === session.identity)) return;
    session.discoveringWireless = true;
    try {
      const services = await this.host.device.discoverWireless();
      const service = services.find(
        (service) =>
          service.type === '_adb-tls-connect._tcp' &&
          findWirelessPhone(wireless, service.address, [service])?.identity === session.identity,
      );
      if (service) {
        session.wirelessService = service.name;
        this.wirelessServices.set(session.identity, service.name);
      }
    } finally {
      session.discoveringWireless = false;
    }
  },

  async recoverWireless(session) {
    if (!session.wirelessService) return;
    const services = await this.host.device.discoverWireless();
    const candidates = services.filter(
      (service) => service.type === '_adb-tls-connect._tcp' && service.name === session.wirelessService,
    );
    if (
      !session.wanted ||
      this.closing ||
      this.sessions.get(session.key) !== session ||
      !this.matchesConfiguration(session)
    )
      return;
    if (candidates.length !== 1) return;
    const address = candidates[0].address;
    // Passing the mDNS service to ADB uses its paired TLS transport, even
    // when the previous numeric endpoint is still shown as offline.
    const service = candidates[0].name + '.' + candidates[0].type;
    const result = await this.host.device.adb(['connect', service], { timeout: 5000 }).catch(() => '');
    if (
      !/^(?:already )?connected to /.test(result) &&
      session.wanted &&
      !this.closing &&
      this.matchesConfiguration(session)
    )
      await this.host.device.adb(['connect', address], { timeout: 5000 });
  },

  sessionFor(serial) {
    const phone = this.connectedPhone(serial);
    if (phone) return this.sessions.get(this.sessionKey(phone));
    return [...this.sessions.values()].find(
      (session) => session.serial === serial || session.binding?.serial === serial,
    );
  },

  serialOperation(key, operation) {
    const previous = this.operations.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.operations.set(key, next);
    next
      .finally(() => {
        if (this.operations.get(key) === next) this.operations.delete(key);
      })
      .catch(() => {});
    return next;
  },

  configuration(route = this.host.state.settings.phoneNetworkRoute, upstream = this.host.networkProxy) {
    route = phoneNetworkRoute(route);
    const proxy = route === 'app-proxy' ? upstream : null;
    if (route === 'app-proxy' && !proxy) throw Error(tr('common.configureAppProxy'));
    return { route, proxy: proxy ? { ...proxy } : null };
  },

  matchesConfiguration(session, configuration = this.configuration()) {
    return (
      session.route === configuration.route &&
      JSON.stringify(session.proxy) === JSON.stringify(configuration.proxy)
    );
  },

  assertTask(task, signal) {
    signal?.throwIfAborted();
    if (this.closing) throw Error(tr('host.appClosing'));
    if (
      task &&
      (this.host.activeTask !== task ||
        ['stopping', 'canceled', 'completed', 'failed', 'interrupted'].includes(task.status))
    )
      throw Error(tr('host.taskStoppedFurther'));
  },

  assertControl(serial, { task, signal } = {}, session = this.sessionFor(serial)) {
    this.assertTask(task, signal);
    if (this.host.remoteAccess?.blocksLocalInput) throw Error(tr('common.phoneControlledRemotely'));
    if (task && this.host.manual) throw Error(tr('host.userHasControl'));
    const active = this.host.activeTask;
    if (!active || this.host.manual || active === task) return;
    const bound = active.devices?.deviceIds || [active.serial];
    const identity = session?.identity || this.connectedPhone(serial)?.identity;
    const taskIdentities = this.host.taskPhoneIdentities?.get(active);
    if (
      bound.some((id) => {
        if (!id) return false;
        if (id === serial || id === session?.binding?.serial) return true;
        return (
          identity && (this.connectedPhone(id)?.identity === identity || taskIdentities?.get(id) === identity)
        );
      })
    )
      throw Error(tr('common.takeControlPhone'));
  },

  assertReconfigureAllowed(route, proxy) {
    const configuration = this.configuration(route, proxy);
    if (configuration.route === 'native') return;
    for (const serial of this.reconfigurationSerials(configuration)) this.assertControl(serial);
  },

  reconfigurationSerials(configuration = this.configuration()) {
    return this.sessionsToReconfigure(configuration).flatMap((session) => {
      const identity = session.identity;
      const aliases = this.host.devices
        .filter((phone) => identity && phone.identity === identity)
        .map((phone) => phone.serial);
      return [...new Set([session.serial, ...aliases])];
    });
  },

  sessionsToReconfigure(configuration = this.configuration()) {
    return [...this.sessions.values()].filter(
      (session) => session.wanted && !this.matchesConfiguration(session, configuration),
    );
  },

  createSession({ serial, identity, originConnection, wirelessService }, { route, proxy }, owner) {
    return {
      serial,
      identity,
      key: this.sessionKey({ serial, identity }),
      originConnection,
      wirelessService: wirelessService || this.wirelessServices.get(identity),
      wanted: true,
      phase: 'preparing',
      error: null,
      udp: phoneNetworkUDP(route, proxy),
      route,
      proxy,
      socket: 'kakabaka.network.' + randomBytes(8).toString('hex'),
      token: randomBytes(32).toString('hex'),
      up: 0,
      down: 0,
      udpReplies: 0,
      startupOwner: owner,
    };
  },

  checkStartup(session, options) {
    this.assertControl(session.serial, options, session);
    if (!session.wanted || this.sessions.get(session.key) !== session)
      throw Error(tr('host.networkSharingHas'));
    if (!this.matchesConfiguration(session)) throw Error(tr('host.networkSettingsChanged'));
  },
};
