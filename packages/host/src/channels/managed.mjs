import {
  createHash,
  randomUUID,
  fs,
  path,
  tr,
  now,
  cleanError,
  channelDescription,
  validateCredentials,
  createTransport,
  chatTaskStatus,
  chatTaskResult,
  chatReceiveFailure,
  terminal,
  deliveryFailure,
  queueChannelInput,
  receiveChannelInput,
  conversationKey,
  emptyRecord,
} from './managed/context.mjs';
import { accountMethods } from './managed/account.mjs';
import { messagesMethods } from './managed/messages.mjs';

export class ManagedChannel {
  constructor(host, definition, { transportFactory = createTransport, platform = process.platform } = {}) {
    Object.assign(this, { host, definition, id: definition.id, transportFactory, platform });
    host.state.channelAccounts ||= {};
    host.state.channelAccounts[this.id] ||= emptyRecord();
    this.state = { status: this.record.sealed ? 'disconnected' : 'unbound', error: null, qr: null };
    this.pending = new Map();
    this.seen = new Set(this.record.seen || []);
    this.incoming = Promise.resolve();
    this.receipts = new Map();
    this.receiveEpochs = new Map();
    this.configurationRevision = 0;
    this.connectionRevision = 0;
    this.inputControllers = new Map();
  }
  get record() {
    return this.host.state.channelAccounts[this.id];
  }
  get available() {
    return !this.definition.platform || this.definition.platform === this.platform;
  }
  get enabled() {
    return this.state.status === 'connected' && !this.abort?.signal.aborted;
  }
}

for (const [name, method] of Object.entries({
  ...accountMethods,
  ...messagesMethods,
}))
  Object.defineProperty(ManagedChannel.prototype, name, {
    value: method,
    writable: true,
    configurable: true,
  });
