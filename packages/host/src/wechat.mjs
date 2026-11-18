import {
  tr,
  createRequire,
  pathToFileURL,
  path,
  QRCode,
  delay,
  cleanError,
  now,
  chatTaskStatus,
  chatTaskResult,
  chatReceiveFailure,
  attachmentBytes,
  ATTACHMENT_MAX_BYTES,
  randomUUID,
  terminal,
  deliveryFailure,
  queueChannelInput,
  receiveChannelInput,
  require,
  directory,
  upstream,
} from './wechat/context.mjs';
import { loginMethods } from './wechat/login.mjs';
import { messagesMethods } from './wechat/messages.mjs';
import { lifecycleMethods } from './wechat/lifecycle.mjs';

export class WechatChannel {
  constructor(host) {
    this.host = host;
    this.api = upstream.createWeixinApi();
    this.state = {
      status: host.state.wechat.credentials ? 'disconnected' : 'unbound',
      qr: null,
      error: null,
    };
    this.seen = new Set(host.state.wechat.seen || []);
    this.incoming = Promise.resolve();
    this.inputEpoch = 0;
    this.loginRevision = 0;
    this.loginCommit = Promise.resolve();
    host.state.wechat.accountId ||= randomUUID();
  }

  get connectionStatus() {
    return this.connectionState?.status || this.state.status;
  }

  get enabled() {
    return this.connectionStatus === 'connected' && !this.abort?.signal.aborted;
  }
}

for (const [name, method] of Object.entries({
  ...loginMethods,
  ...messagesMethods,
  ...lifecycleMethods,
}))
  Object.defineProperty(WechatChannel.prototype, name, { value: method, writable: true, configurable: true });
