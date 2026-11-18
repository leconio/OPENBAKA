import { delay, tr, needsPhoneNetwork, phoneShowsOffline, defaultPhoneNetwork } from './context.mjs';

export const taskMethods = {
  async offerIfNeeded(task, name, args, observation) {
    const serial = args.device;
    if (!serial || this.host.state?.settings?.phoneNetworkRoute === 'native' || !this.runtime()) return false;
    const device = this.connectedPhone(serial);
    if (!device) return false;
    const screenOffline = phoneShowsOffline(observation);
    if (!screenOffline && !needsPhoneNetwork(task, name, args)) return false;
    const existing = this.sessionFor(serial);
    const phone = this.preferredPhone(
      existing || { ...device, originConnection: this.host.device.connection(serial) },
    );
    if (!phone) return false;
    const signal = this.host.taskAbort?.signal;
    if (existing?.wanted) {
      if (
        existing.phase === 'connected' &&
        this.matchesConfiguration(existing) &&
        existing.binding?.serial === phone.serial &&
        existing.binding.connection === this.host.device.connection(phone.serial)
      )
        return false;
      await this.connectForTask(task, name, serial, (options) =>
        this.serialOperation(existing.key, async () => {
          const current = this.sessions.get(existing.key);
          if (!current?.wanted) throw Error(tr('host.networkSharingHas'));
          this.assertControl(serial, options);
          const available = this.preferredPhone(current);
          if (!available) throw Error(tr('common.connectAuthorizePhone'));
          if (!this.matchesConfiguration(current))
            return this.replaceConfiguration(current, available, options);
          if (!current.child) {
            current.startupOwner = options.owner;
            return this.activate(current, available, options);
          }
          return this.bind(current, available, options);
        }),
      );
      return true;
    }
    if (task.phoneNetworkDecisions?.[serial]) return false;
    const dump = await this.host.device
      .shell(['dumpsys', 'connectivity'], { serial, signal, timeout: 5000 })
      .catch(() => '');
    signal?.throwIfAborted();
    if (this.host.state?.settings?.phoneNetworkRoute === 'native') return false;
    if (!screenOffline && defaultPhoneNetwork(dump) !== 'offline') return false;
    task.phoneNetworkDecisions ||= {};
    task.phoneNetworkDecisions[serial] = 'allowed';
    signal?.throwIfAborted();
    // An automatic suggestion follows the explicitly saved connection choice.
    // Default is direct; a saved App proxy remains the user's selected route.
    await this.connectForTask(task, name, serial, (options) => this.start(serial, options));
    return true;
  },

  async connectForTask(task, name, serial, start) {
    const signal = this.host.taskAbort?.signal;
    const owner = {};
    try {
      await this.host.phoneReady?.(task, name);
      this.assertControl(serial, { task, signal });
      await start({ task, signal, owner });
      signal?.throwIfAborted();
      if (task.source && task.source !== 'desktop' && this.sessionFor(serial)?.phase !== 'connected') {
        const instruction = tr('host.tapOkPhones');
        if (task.source === 'wechat') {
          try {
            await this.host.remoteAccess.openAndSend(task, serial, instruction);
          } catch {
            await this.host.channels
              .forTask(task)
              .sendText(task.route, instruction + '\n' + tr('host.remotePhoneAccessUnavailable'))
              .catch(() => {});
          }
        } else
          await this.host.channels
            .forTask(task)
            .sendText(task.route, instruction)
            .catch(() => {});
      }
      const until = Date.now() + (task.source && task.source !== 'desktop' ? 300000 : 60000);
      while (this.sessionFor(serial)?.phase !== 'connected') {
        signal?.throwIfAborted();
        const session = this.sessionFor(serial);
        if (!session?.wanted || session.phase === 'error' || Date.now() > until)
          throw Error(tr('host.networkSharingConnected'));
        await delay(250, undefined, { signal });
      }
      this.assertTask(task, signal);
      const connected = this.sessionFor(serial);
      if (connected.startupOwner === owner) delete connected.startupOwner;
      await this.host.persist();
      signal?.throwIfAborted();
      if (task.source && task.source !== 'desktop')
        await this.host.channels
          .forTask(task)
          .sendText(task.route, tr('host.phoneNetworkSharing'))
          .catch(() => {});
    } catch (error) {
      const session = this.sessionFor(serial);
      if (session?.startupOwner === owner) await this.stop(serial);
      throw error;
    }
  },
};
