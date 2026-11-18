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

export const loginMethods = {
  async login() {
    this.connectionState ||= { status: this.state.status, error: this.state.error };
    this.loginAbort?.abort();
    this.loginAbort = new AbortController();
    const controller = this.loginAbort;
    const context = {
      id: randomUUID(),
      revision: ++this.loginRevision,
      signal: controller.signal,
      qrcode: null,
      baseUrl: upstream.WEIXIN_QR_BASE_URL,
    };
    this.loginContext = context;
    this.state = { status: 'generating', error: null, qr: null };
    this.host.changed();
    try {
      const data = await this.api.beginLogin({ signal: controller.signal });
      this.assertLogin(context);
      context.qrcode = data.qrcode;
      context.baseUrl = data.baseUrl || upstream.WEIXIN_QR_BASE_URL;
      const qr = await QRCode.toDataURL(data.qrcodeUrl, { width: 280, margin: 2 });
      this.assertLogin(context);
      this.state = { status: 'waiting_scan', qr, error: null };
      this.host.changed();
      this.loginTask = this.pollLogin(controller.signal, undefined, context).catch((error) => {
        if (this.currentLogin(context)) {
          this.state.error = cleanError(error);
          this.state.status = 'failed';
          this.host.changed();
        }
      });
      return this.publicState();
    } catch (error) {
      if (this.currentLogin(context)) {
        this.state.status = 'failed';
        this.state.error = cleanError(error);
        this.host.changed();
      }
      throw error;
    }
  },

  currentLogin(context) {
    return (
      !context.signal.aborted &&
      context.revision === this.loginRevision &&
      (!this.loginContext || this.loginContext === context)
    );
  },

  assertLogin(context) {
    context.signal.throwIfAborted();
    if (!this.currentLogin(context))
      throw Object.assign(new Error(tr('common.connectionCanceled')), { name: 'AbortError' });
  },

  async commitLogin(context, credentials) {
    const sealed = await this.host.vault.seal(JSON.stringify(credentials));
    this.assertLogin(context);
    const commit = this.loginCommit
      .catch(() => {})
      .then(async () => {
        this.assertLogin(context);
        const previous = { ...this.host.state.wechat };
        const previousSeen = this.seen;
        // Stop the previous account without canceling this new login request.
        await this.disconnect(true, { keepLogin: true, keepIntent: true });
        this.assertLogin(context);
        const next = {
          credentials: sealed,
          accountId: randomUUID(),
          account: String(credentials.userId).slice(0, 5) + '…',
          autoConnect: true,
          screenshot: previous.screenshot ?? true,
          localFiles: false,
          sessionId: null,
          seen: [],
        };
        this.host.state.wechat = next;
        this.seen = new Set();
        this.credentials = null;
        try {
          await this.host.persist();
          this.assertLogin(context);
        } catch (error) {
          if (this.host.state.wechat === next) {
            this.host.state.wechat = previous;
            this.seen = previousSeen;
            // A canceled commit must not reappear on a later settings save/restart.
            await this.host.persist();
          }
          throw error;
        }
        this.state.qr = null;
        context.finished = true;
        await this.connect({ keepLogin: true });
      });
    this.loginCommit = commit;
    return commit;
  },

  async pollLogin(
    signal,
    verifyCode,
    context = this.loginContext || {
      revision: this.loginRevision,
      signal,
      qrcode: this.qrcode,
      baseUrl: this.qrBase,
    },
  ) {
    this.assertLogin(context);
    while (!signal.aborted) {
      const result = await this.api.pollLogin({
        qrcode: context.qrcode,
        baseUrl: context.baseUrl,
        ...(verifyCode ? { verifyCode } : {}),
        signal,
      });
      this.assertLogin(context);
      verifyCode = undefined;
      if (result.status === 'confirmed') {
        const credentials = {
          baseUrl: result.baseurl || result.baseUrl || context.baseUrl,
          token: result.bot_token || result.botToken,
          userId: result.ilink_user_id || result.userId,
          botId: result.ilink_bot_id || result.botId,
        };
        if (!credentials.token || !credentials.userId)
          throw new Error(tr('host.wechatAuthorizationResponse'));
        await this.commitLogin(context, credentials);
        return;
      }
      if (['expired', 'verify_code_blocked'].includes(result.status)) {
        this.state.status = result.status;
        this.host.changed();
        return;
      }
      if (result.redirect_host) {
        const redirect = new URL(
          result.redirect_host.startsWith('http') ? result.redirect_host : `https://${result.redirect_host}`,
        );
        if (!redirect.hostname.endsWith('.weixin.qq.com'))
          throw new Error(tr('host.wechatReturnedUnsupported'));
        context.baseUrl = redirect.href;
      }
      this.state.status =
        result.status === 'need_verifycode'
          ? 'need_verifycode'
          : result.status === 'scaned'
            ? 'waiting_confirm'
            : 'waiting_scan';
      this.host.changed();
      if (result.status === 'need_verifycode') return;
      await delay(500, undefined, { signal });
    }
  },

  async verify(code, loginId) {
    const context = this.loginContext;
    if (!context || loginId !== context.id || this.state.status !== 'need_verifycode')
      throw new Error(tr('common.connectionCanceled'));
    this.assertLogin(context);
    this.state.status = 'waiting_confirm';
    return this.pollLogin(context.signal, code, context);
  },

  cancelLogin() {
    this.loginRevision++;
    this.loginAbort?.abort();
    this.loginContext = null;
    this.state.qr = null;
    this.state.status =
      this.connectionState?.status ||
      (this.credentials && this.abort && !this.abort.signal.aborted
        ? 'connected'
        : this.host.state.wechat.credentials
          ? 'disconnected'
          : 'unbound');
    this.state.error = this.connectionState?.error || null;
    this.host.changed();
  },

  async restore() {
    const saved = this.host.state.wechat;
    if (!saved.credentials || !(saved.autoConnect ?? saved.enabled)) return this.publicState();
    return this.connect();
  },

  async connect({ keepLogin = false } = {}) {
    const stopped = this.disconnect(false, { keepLogin });
    const revision = this.connectionRevision;
    if (!this.host.state.wechat.credentials) throw new Error(tr('host.scanLinkWechat'));
    await stopped;
    if (revision !== this.connectionRevision) return this.publicState();
    const controller = new AbortController();
    this.abort = controller;
    const current = () => this.abort === controller && !controller.signal.aborted;
    this.connectionChanged('connecting');
    this.host.changed();
    try {
      const credentials = JSON.parse(await this.host.vault.open(this.host.state.wechat.credentials));
      controller.signal.throwIfAborted();
      this.credentials = credentials;
      this.host.state.wechat.autoConnect = true;
      await this.host.persist();
      controller.signal.throwIfAborted();
      await this.api.notifyStart({
        baseUrl: credentials.baseUrl,
        token: credentials.token,
        signal: controller.signal,
      });
      controller.signal.throwIfAborted();
      if (!current()) return this.publicState();
      this.connectionChanged('connected');
      this.host.changed();
      this.loop(controller.signal).catch((error) => {
        if (!current()) return;
        this.connectionChanged('failed', cleanError(error));
        this.host.changed();
      });
      return this.publicState();
    } catch (error) {
      if (!current()) return this.publicState();
      this.connectionChanged('failed', cleanError(error));
      this.host.changed();
      throw error;
    }
  },

  async loop(signal) {
    while (!signal.aborted) {
      try {
        const result = await this.api.getUpdates({
          baseUrl: this.credentials.baseUrl,
          token: this.credentials.token,
          getUpdatesBuf: this.host.state.wechat.cursor || '',
          signal,
        });
        signal.throwIfAborted();
        if (result.ret && result.ret !== 0)
          throw new Error(tr('host.wechatConnectionReturned', { p0: result.ret }));
        this.connectionChanged('connected');
        if (result.get_updates_buf) this.host.state.wechat.cursor = result.get_updates_buf;
        for (const message of result.msgs || []) {
          const id = String(upstream.weixinMessageId(message) || '');
          if (!id || this.seen.has(id) || String(message.from_user_id) !== String(this.credentials.userId))
            continue;
          this.seen.add(id);
          this.host.state.wechat.seen = [...this.seen].slice(-2000);
          this.seen = new Set(this.host.state.wechat.seen);
          const route = {
            userId: message.from_user_id,
            contextToken: message.context_token,
            accountId: this.host.state.wechat.accountId,
          };
          const text = upstream.extractWeixinText(message)?.trim();
          const boundedFetch = async (url, options) => {
            const response = await fetch(url, options);
            return new Proxy(response, {
              get(target, key) {
                if (key === 'arrayBuffer')
                  return async () =>
                    attachmentBytes({ stream: target.body }, ATTACHMENT_MAX_BYTES + 16, options?.signal);
                const value = Reflect.get(target, key, target);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            });
          };
          const media = [
            ...upstream.extractWeixinImages(message),
            ...upstream.extractWeixinFiles(message, { fetchImpl: boundedFetch }),
          ];
          for (const item of message.item_list || [])
            for (const [key, name] of [
              ['voice_item', 'voice.ogg'],
              ['video_item', 'video.mp4'],
            ])
              if (item[key]?.media)
                media.push(
                  ...upstream.extractWeixinFiles(
                    { item_list: [{ file_item: { ...item[key], file_name: name } }] },
                    { fetchImpl: boundedFetch },
                  ),
                );
          if (!text && !media.length) continue;
          this.state.lastReceived = now();
          await this.host.persist();
          signal.throwIfAborted();
          const content = text || tr('common.reviewAttachedFiles');
          if (['/stop', tr('common.stopTask')].includes(content)) {
            this.inputEpoch++;
            this.inputAbort?.abort();
            await this.receive(content, route, [], signal);
          } else {
            const epoch = this.inputEpoch;
            const command = [
              '/help',
              '/status',
              '/new',
              '/view',
              '/continue',
              '重发手机链接',
              '继续任务',
              '已完成，继续任务',
              '处理好了，继续',
              tr('common.help'),
              tr('common.taskStatus'),
              tr('common.newConversation'),
            ].includes(content);
            const receipt =
              !command && this.enabled
                ? this.host.channelMessages
                    .acknowledge({
                      prompt: content,
                      source: 'wechat',
                      channelId: 'wechat-clawbot',
                      route,
                      sessionId: this.host.state.wechat.sessionId,
                      signal,
                    })
                    .catch((error) => {
                      if (!signal.aborted) this.host.log('wechat', cleanError(error));
                    })
                : Promise.resolve();
            queueChannelInput(this, (admitted) => {
              if (signal.aborted || epoch !== this.inputEpoch) return;
              return this.receive(content, route, media, signal, epoch, receipt, admitted);
            }).catch((error) => {
              if (!signal.aborted) this.host.log('wechat', cleanError(error));
            });
          }
        }
        await this.host.persist();
        signal.throwIfAborted();
        this.host.changed();
      } catch (error) {
        if (signal.aborted) return;
        this.connectionChanged('reconnecting', cleanError(error));
        this.host.changed();
        if (/stale|unauth|401|403|-14/.test(String(error.code) + error.message))
          throw new Error(tr('host.wechatAuthorizationExpired'));
        await delay(2500, undefined, { signal });
      }
    }
  },
};
