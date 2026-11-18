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
} from './context.mjs';

export const lifecycleMethods = {
  publicState() {
    return {
      ...this.state,
      bound: !!this.host.state.wechat.credentials,
      enabled: this.enabled,
      screenshot: this.host.state.wechat.screenshot,
      account: this.host.state.wechat.account || null,
      localFiles: this.host.state.wechat.localFiles === true,
      loginId: this.loginContext && !this.loginContext.finished ? this.loginContext.id : null,
    };
  },

  connectionChanged(status, error = null) {
    this.connectionState = { status, error };
    // The previous account can keep polling while its replacement QR is open.
    // Connection updates must not overwrite that QR or its verification prompt.
    if (this.loginContext && this.currentLogin(this.loginContext) && !this.loginContext.finished) return;
    this.state.status = status;
    this.state.error = error;
  },

  async disconnect(stopTasks = true, { keepLogin = false, keepIntent = false } = {}) {
    if (stopTasks) this.host.channelMessages?.cancel('wechat-clawbot');
    const revision = (this.connectionRevision = (this.connectionRevision || 0) + 1);
    this.inputEpoch++;
    this.inputAbort?.abort();
    if (!keepLogin) this.cancelLogin();
    this.abort?.abort();
    if (stopTasks && !keepIntent) this.host.state.wechat.autoConnect = false;
    await this.host.remoteAccess?.close();
    if (revision !== this.connectionRevision) return;
    if (stopTasks) {
      for (const task of this.host.state.tasks.filter(
        (t) => t.source === 'wechat' && !terminal.has(t.status),
      ))
        await this.host.stopTask(task.id);
      await this.host.persist();
    }
    if (revision !== this.connectionRevision) return;
    this.connectionChanged(this.host.state.wechat.credentials ? 'disconnected' : 'unbound');
    this.host.changed();
  },

  async remove() {
    await this.disconnect();
    await this.loginCommit.catch(() => {});
    this.host.state.wechat = {
      screenshot: true,
      seen: [],
      accountId: randomUUID(),
      localFiles: false,
    };
    this.credentials = null;
    this.seen.clear();
    await this.host.persist();
    this.connectionChanged('unbound');
    this.host.changed();
  },
};
