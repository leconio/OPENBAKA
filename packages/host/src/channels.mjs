import { t as tr } from '../../i18n/src/index.mjs';
import { WechatChannel } from './wechat.mjs';
import { CHANNELS } from './channels/catalog.mjs';
import { ManagedChannel } from './channels/managed.mjs';

// Channel adapters submit tasks to the host. They never own a DSH runtime,
// device connection or independent execution queue.
export class Channels {
  constructor(host) {
    this.adapters = new Map([['wechat-clawbot', new WechatChannel(host)]]);
    this.host = host;
    for (const definition of CHANNELS) {
      if (host.distribution?.disabledChannels?.includes(definition.id)) continue;
      const available = host.distribution?.disabledQrLogins?.includes(definition.id)
        ? { ...definition, qrLogin: false }
        : definition;
      this.adapters.set(definition.id, new ManagedChannel(host, available));
    }
  }
  get(id) {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new Error(tr('common.channelFound'));
    return adapter;
  }
  snapshot() {
    return [...this.adapters].map(([id, adapter]) => ({
      id,
      type: id,
      name: id === 'wechat-clawbot' ? tr('host.wechatClawbot') : id,
      ...adapter.publicState(),
    }));
  }
  forTask(task) {
    return this.get(task.channelId || (task.source === 'wechat' ? 'wechat-clawbot' : task.source));
  }
  assertActive(task) {
    const adapter = this.forTask(task);
    if (task.source === 'wechat') {
      if (
        !adapter.enabled ||
        (task.origin?.accountId && task.origin.accountId !== this.host.state.wechat.accountId)
      )
        throw new Error(tr('host.wechatPhoneTasks'));
    } else if (
      !adapter.enabled ||
      !adapter.record.peers[task.origin?.conversationId] ||
      (task.origin?.accountId && task.origin.accountId !== adapter.record.accountId)
    ) {
      throw new Error(tr('host.channelTasksConversation'));
    }
    return adapter;
  }
  async command(method, args) {
    if (method === 'channels.list') return this.snapshot();
    const channel = this.get(args.channelId);
    if (args.channelId === 'wechat-clawbot') throw new Error(tr('host.useWechatClawbot'));
    switch (method) {
      case 'channels.configure':
        return channel.configure(args.credentials);
      case 'channels.saveAndConnect':
        return channel.configure(args.credentials, {
          connectAfterSave: true,
          confirmed: args.confirmed === true,
        });
      case 'channels.localFiles':
        return this.setLocalAccess(args.channelId, args.enabled);
      case 'channels.connect':
        return channel.connect();
      case 'channels.login':
        return channel.login();
      case 'channels.cancelLogin':
        return channel.cancelLogin();
      case 'channels.disconnect':
        return channel.disconnect();
      case 'channels.remove':
        return channel.remove();
      case 'channels.screenshot':
        channel.record.screenshot = !!args.enabled;
        await this.host.persist();
        this.host.changed();
        return channel.publicState();
      case 'channels.approve':
        return channel.approve(args.peerId, args.allowed);
      case 'channels.resend': {
        const task = this.host.state.tasks.find((t) => t.id === args.id && t.channelId === args.channelId);
        if (!task?.route) throw new Error(tr('host.taskHasReply'));
        if (
          (task.delivery === 'unknown' ||
            Object.values(task.deliveryParts || {}).some((part) => part.status === 'unknown')) &&
          !args.confirmed
        )
          throw new Error(tr('host.resultAlreadyHave'));
        return channel.deliver(task);
      }
      default:
        throw new Error(tr('host.unsupportedAction', { p0: method }));
    }
  }
  async disconnectAll() {
    for (const adapter of this.adapters.values()) await adapter.disconnect(false);
  }
  assertLocalAccess(task) {
    if (!task.source || task.source === 'desktop') return;
    return this.assertActive(task);
  }
  async setLocalAccess(id, enabled) {
    if (typeof enabled !== 'boolean') throw new Error(tr('common.invalidAction'));
    const adapter = this.get(id);
    const record = id === 'wechat-clawbot' ? this.host.state.wechat : adapter.record;
    if (enabled && !(id === 'wechat-clawbot' ? record.credentials : record.sealed))
      throw new Error(tr('common.connectAccountFirst'));
    const previous = record.localFiles;
    record.localFiles = enabled;
    if (previous !== enabled) this.host.appExperience?.invalidateChannel(id);
    try {
      await this.host.persist();
    } catch (error) {
      record.localFiles = previous;
      throw error;
    }
    this.host.changed();
    return adapter.publicState();
  }
  async restore() {
    return Promise.all(
      [...this.adapters].map(async ([id, adapter]) => {
        try {
          return await adapter.restore();
        } catch (error) {
          this.host.log(id === 'wechat-clawbot' ? 'wechat' : id, adapter.error?.(error) || error);
          return adapter.publicState();
        }
      }),
    );
  }
}
