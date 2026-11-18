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
} from './context.mjs';

export const accountMethods = {
  publicState() {
    const fields = this.definition.fields.map((field) => ({
      ...field,
      label: tr(field.label),
      value: field.secret ? '' : this.record.display?.[field.id] || '',
      hasValue: !!this.record.present?.[field.id],
    }));
    return {
      ...channelDescription(this.definition, this.platform),
      ...this.state,
      fields,
      bound: !!this.record.sealed,
      enabled: this.enabled,
      screenshot: !!this.record.screenshot,
      localFiles: true,
      account: this.record.account || null,
      pendingPeers: [...this.pending.values()],
      peers: Object.entries(this.record.peers || {}).map(([id, value]) => ({ id, label: value.label })),
    };
  },

  error(error, credentials = this.credentials) {
    let message = cleanError(error);
    for (const field of this.definition.fields)
      if (field.secret && credentials?.[field.id])
        message = message.replaceAll(credentials[field.id], '[redacted]');
    return message;
  },

  async configure(input, { loginController, connectAfterSave = false, confirmed = false } = {}) {
    const revision = ++this.configurationRevision;
    if (!this.available) throw new Error(tr('host.channels.channelAvailableMacos'));
    const previous = this.record.sealed ? JSON.parse(await this.host.vault.open(this.record.sealed)) : {};
    const credentials = validateCredentials(this.definition, input, previous);
    const sealed = await this.host.vault.seal(JSON.stringify(credentials));
    if (revision !== this.configurationRevision || loginController?.signal.aborted)
      throw new Error(tr('common.connectionCanceled'));
    if (
      connectAfterSave &&
      !confirmed &&
      (Object.keys(this.record.peers || {}).length || this.tasks().some((task) => !terminal.has(task.status)))
    )
      return { confirmationRequired: true };
    await this.disconnect(true, !!loginController);
    if (revision !== this.configurationRevision || loginController?.signal.aborted)
      throw new Error(tr('common.connectionCanceled'));
    const old = this.record;
    this.host.state.channelAccounts[this.id] = {
      ...emptyRecord(),
      sealed,
      display: Object.fromEntries(
        this.definition.fields.filter((f) => !f.secret).map((f) => [f.id, credentials[f.id] || '']),
      ),
      present: Object.fromEntries(this.definition.fields.map((f) => [f.id, !!credentials[f.id]])),
    };
    try {
      await this.host.persist();
    } catch (error) {
      if (revision === this.configurationRevision) this.host.state.channelAccounts[this.id] = old;
      throw error;
    }
    if (revision !== this.configurationRevision) throw new Error(tr('common.connectionCanceled'));
    this.pending.clear();
    this.seen.clear();
    this.state = { status: 'disconnected', error: null, qr: null };
    this.host.changed();
    if (connectAfterSave) return this.connect({ reportFailure: true });
    return this.publicState();
  },

  async restore() {
    if (!this.available || !this.record.sealed || !(this.record.autoConnect ?? this.record.enabled))
      return this.publicState();
    return this.connect();
  },

  async connect({ keepLogin = false, reportFailure = false } = {}) {
    if (!this.available) throw new Error(tr('host.channels.channelAvailableMacos'));
    let revision;
    const record = this.record;
    try {
      const stopped = this.disconnect(false, keepLogin);
      revision = this.connectionRevision;
      await stopped;
    } catch (error) {
      if (!reportFailure) throw error;
      if (revision === this.connectionRevision && record === this.record) {
        this.state = { status: 'failed', error: this.error(error), qr: null };
        this.host.changed();
      }
      return this.publicState();
    }
    if (revision !== this.connectionRevision || record !== this.record || this.host.closing)
      return this.publicState();
    const controller = new AbortController();
    this.abort = controller;
    this.state = { status: 'connecting', error: null, qr: null };
    this.host.changed();
    const current = () =>
      revision === this.connectionRevision &&
      record === this.record &&
      this.abort === controller &&
      !controller.signal.aborted;
    let transport, credentials;
    const callbacks = {
      signal: controller.signal,
      dataDir: path.join(this.host.dataDir, 'channels', this.id, record.accountId),
      accountId: record.accountId,
      vault: this.host.vault,
      receive: (message) => {
        if (!current()) return Promise.resolve();
        if (message.text?.trim() === '/stop')
          return this.receive(message).catch((e) => {
            if (current()) this.host.log(this.id, this.error(e));
          });
        const key = conversationKey(this.id, message.peerId, message.senderId);
        const epoch = this.receiveEpochs.get(key) || 0;
        const receipt = this.receiptFor(message, controller.signal);
        queueChannelInput(this, (admitted) =>
          current() && epoch === (this.receiveEpochs.get(key) || 0)
            ? this.receive(message, receipt, admitted)
            : undefined,
        ).catch((e) => {
          if (current()) this.host.log(this.id, this.error(e));
        });
        // Polling adapters must be able to receive the next message while a
        // previous attachment is downloading. Processing remains FIFO above.
        return Promise.resolve(receipt);
      },
      status: (status, detail = {}) => {
        if (!current()) return;
        this.state.status = status;
        if (detail.error) this.state.error = this.error(detail.error);
        if (status === 'connected') {
          this.state.error = null;
          this.state.qr = null;
        }
        if (detail.account) {
          this.record.account = String(detail.account).slice(0, 100);
          this.host.persist().catch((e) => this.host.log(this.id, this.error(e)));
        }
        if (detail.callbackUrl) this.state.callbackUrl = detail.callbackUrl;
        this.host.changed();
      },
      qr: (qr) => {
        if (current()) {
          this.state.qr = qr;
          this.state.status = 'waiting_scan';
          this.host.changed();
        }
      },
      logger: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
    };
    try {
      if (!record.sealed) {
        if (!['whatsapp', 'imessage'].includes(this.id))
          throw new Error(tr('host.channels.saveBotCredentials'));
        const sealed = await this.host.vault.seal('{}');
        if (!current()) return this.publicState();
        record.sealed = sealed;
      }
      credentials = JSON.parse(await this.host.vault.open(record.sealed));
      if (!current()) return this.publicState();
      this.credentials = credentials;
      record.autoConnect = true;
      await this.host.persist();
      if (!current()) return this.publicState();
      transport = await this.transportFactory(this.id, credentials, callbacks);
      if (!current()) {
        await transport.stop?.();
        return this.publicState();
      }
      this.transport = transport;
      await transport.start();
      if (!current()) return this.publicState();
      return this.publicState();
    } catch (error) {
      if (!current()) return this.publicState();
      const detail = this.error(error, credentials);
      await transport?.stop?.().catch(() => {});
      if (!current()) return this.publicState();
      this.transport = null;
      this.credentials = null;
      this.state.status = 'failed';
      this.state.error = detail;
      this.host.changed();
      if (reportFailure) return this.publicState();
      throw new Error(this.state.error);
    }
  },

  async login() {
    if (!['qq', 'wecom', 'whatsapp'].includes(this.id))
      throw new Error(tr('host.channels.enterBotCredentials'));
    this.cancelLogin();
    const controller = new AbortController();
    const stopped = this.disconnect(true, true);
    this.loginAbort = controller;
    const current = () => this.loginAbort === controller && !controller.signal.aborted;
    this.state.status = 'generating';
    this.state.error = null;
    this.host.changed();
    this.loginTask = (async () => {
      await stopped;
      if (!current()) return;
      let credentials;
      const oldAccount = this.record.accountId;
      if (this.id === 'whatsapp') credentials = {};
      else {
        const { beginQrLogin } = await import('../qr-login.mjs');
        if (!current()) return;
        credentials = await beginQrLogin(this.id, {
          signal: controller.signal,
          qr: (qr) => {
            if (!current()) return;
            this.state.qr = qr;
            this.state.status = 'waiting_scan';
            this.host.changed();
          },
        });
      }
      if (!current()) return;
      await this.configure(credentials, { loginController: controller });
      if (!current()) return;
      if (this.id === 'whatsapp') await this.removeCache(oldAccount);
      if (!current()) return;
      this.state.qr = null;
      await this.connect({ keepLogin: true });
    })()
      .catch((error) => {
        if (current()) {
          this.state.status = 'failed';
          this.state.error = this.error(error);
          this.state.qr = null;
          this.host.changed();
        }
      })
      .finally(() => {
        if (this.loginAbort === controller) this.loginAbort = null;
      });
    return this.publicState();
  },

  cancelLogin() {
    const controller = this.loginAbort;
    this.loginAbort = null;
    controller?.abort();
    if (controller) {
      this.abort?.abort();
      this.state.status = this.record.sealed ? 'disconnected' : 'unbound';
    }
    this.state.qr = null;
    this.host.changed();
  },

  async approve(id, allowed) {
    if (typeof id !== 'string') throw new Error(tr('host.channels.conversationPermissionFound'));
    if (allowed) {
      const peer = this.pending.get(id);
      if (!peer) throw new Error(tr('host.channels.sendMessageChannel'));
      this.record.peers[id] = { label: peer.label };
    } else {
      this.inputControllers.get(id)?.abort();
      delete this.record.peers[id];
      delete this.record.sessions[id];
      await this.stopTasks(id);
    }
    this.pending.delete(id);
    await this.host.persist();
    this.host.changed();
    return this.publicState();
  },

  async disconnect(stopTasks = true, keepLogin = false) {
    if (stopTasks) this.host.channelMessages?.cancel(this.id);
    const revision = ++this.connectionRevision;
    if (!keepLogin) this.cancelLogin();
    this.abort?.abort();
    if (stopTasks) this.record.autoConnect = false;
    for (const controller of this.inputControllers.values()) controller.abort();
    const transport = this.transport,
      credentials = this.credentials;
    const tasks = stopTasks
      ? this.tasks()
          .filter((task) => !terminal.has(task.status))
          .map((task) => task.id)
      : [];
    this.transport = null;
    this.credentials = null;
    this.state.status = this.record.sealed ? 'disconnected' : 'unbound';
    this.state.qr = null;
    this.host.changed();
    await transport?.stop?.().catch((error) => this.host.log(this.id, this.error(error, credentials)));
    for (const id of tasks) await this.host.stopTask(id);
    if (revision !== this.connectionRevision) return;
    await this.host.persist();
    if (revision === this.connectionRevision) this.host.changed();
  },

  async removeCache(accountId) {
    const directory = path.resolve(this.host.dataDir, 'channels', this.id, accountId);
    const root = path.resolve(this.host.dataDir, 'channels', this.id) + path.sep;
    if (!directory.startsWith(root)) throw new Error(tr('host.channels.invalidChannelData'));
    await fs.rm(directory, { recursive: true, force: true });
  },

  async remove() {
    this.configurationRevision++;
    const accountId = this.record.accountId;
    await this.disconnect();
    // This is only this account's generated linked-device cache, never source.
    await this.removeCache(accountId);
    this.host.state.channelAccounts[this.id] = emptyRecord();
    this.pending.clear();
    this.seen.clear();
    this.state = { status: 'unbound', qr: null, error: null };
    await this.host.persist();
    this.host.changed();
    return this.publicState();
  },
};
