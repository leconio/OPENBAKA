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

export const messagesMethods = {
  async receive(
    text,
    route,
    media = [],
    signal,
    epoch = this.inputEpoch,
    preparedReceipt,
    admitted = () => {},
  ) {
    if (!this.enabled || signal?.aborted || epoch !== this.inputEpoch) return;
    const account = this.host.state.wechat;
    route = { ...route, accountId: route.accountId || account.accountId };
    await this.openRoute(route);
    if (!this.enabled || signal?.aborted || epoch !== this.inputEpoch || this.host.state.wechat !== account)
      return;
    if (['/help', tr('common.help')].includes(text))
      return this.sendText(
        route,
        tr('host.sendMessageOperate') + '\n' + tr('common.sendCorrectionsAssistant'),
      );
    if (['/status', tr('common.taskStatus')].includes(text)) {
      const tasks = this.host.state.tasks.filter((t) => t.source === 'wechat');
      const active = tasks.find(
        (t) => !terminal.has(t.status) && (!t.origin?.accountId || t.origin.accountId === account.accountId),
      );
      return this.sendText(route, chatTaskStatus(active, this.host));
    }
    if (['/stop', tr('common.stopTask')].includes(text)) {
      this.host.channelMessages?.cancel('wechat-clawbot');
      this.inputAbort?.abort();
      for (const task of this.host.state.tasks.filter(
        (t) =>
          t.source === 'wechat' &&
          !terminal.has(t.status) &&
          (!t.origin?.accountId || t.origin.accountId === account.accountId),
      ))
        await this.host.stopTask(task.id);
      return this.sendText(route, tr('common.stopRequestedCompleted'));
    }
    if (['/new', tr('common.newConversation')].includes(text)) {
      if (
        this.host.state.tasks.some(
          (t) =>
            t.source === 'wechat' &&
            !terminal.has(t.status) &&
            (!t.origin?.accountId || t.origin.accountId === account.accountId),
        )
      )
        return this.sendText(route, tr('common.finishCurrentOperation'));
      this.host.state.wechat.sessionId = null;
      await this.host.persist();
      return this.sendText(route, tr('common.newConversationReady'));
    }
    if (['/view', '重发手机链接'].includes(text) && this.host.activeTask?.source === 'wechat') {
      await this.openRoute(route);
      const task = this.host.activeTask;
      const serial =
        this.host.pendingAnswer?.device ||
        (task.devices?.deviceIds?.length === 1 ? task.devices.deviceIds[0] : null);
      if (serial) {
        try {
          await this.host.remoteAccess.openAndSend(task, serial, task.question || '', { replace: true });
        } catch {
          return this.sendText(route, tr('host.remoteAccessUnavailable'));
        }
        return;
      }
    }
    if (['/continue', '继续任务', '已完成，继续任务', '处理好了，继续'].includes(text)) {
      await this.openRoute(route);
      const task = this.host.activeTask;
      if (task?.source === 'wechat' && this.host.manual && task.status === 'waiting_human') {
        try {
          await this.host.continueTask(task.id);
        } catch {
          return this.sendText(route, tr('host.taskCannotContinue'));
        }
        return this.sendText(route, tr('host.assistantContinuingOriginal'));
      }
      return this.sendText(route, tr('host.taskConversationWaiting'));
    }
    let inputSignal;
    let attachments = [];
    try {
      const inputAbort = new AbortController();
      this.inputAbort = inputAbort;
      inputSignal = AbortSignal.any([
        ...(signal ? [signal] : []),
        inputAbort.signal,
        this.host.channelMessages.signal('wechat-clawbot'),
      ]);
      const receipt = await (preparedReceipt ||
        this.host.channelMessages.acknowledge({
          prompt: text,
          source: 'wechat',
          channelId: 'wechat-clawbot',
          route,
          sessionId: account.sessionId,
          signal: inputSignal,
        }));
      inputSignal.throwIfAborted();
      if (!this.enabled || epoch !== this.inputEpoch || this.host.state.wechat !== account) return;
      await this.openRoute(route);
      const received = await receiveChannelInput(
        this.host.channelMessages,
        {
          prompt: text,
          source: 'wechat',
          channelId: 'wechat-clawbot',
          route,
          sessionId: this.host.state.wechat.sessionId,
          receipt,
          signal: inputSignal,
        },
        media,
        async (value) => {
          if (value.task) this.host.state.wechat.sessionId = value.task.sessionId;
          await this.host.persist();
          admitted();
        },
      );
      attachments = received.attachments;
      if (received.mode === 'network-answer') return this.sendText(route, received.response);
      const task = received.task;
      this.host.state.wechat.sessionId = task.sessionId;
      await this.host.persist();
    } catch (error) {
      attachments.push(...(error.unreleasedAttachments || []));
      if (inputSignal?.aborted || signal?.aborted || error.name === 'AbortError') return;
      this.host.log('wechat', cleanError(error));
      return this.sendText(route, chatReceiveFailure(error));
    } finally {
      await this.host
        .releaseAttachments?.(attachments)
        .catch((error) => this.host.log('wechat', cleanError(error)));
    }
  },

  assertSend(route) {
    if (!this.credentials || this.connectionStatus === 'disconnected' || this.connectionStatus === 'unbound')
      throw Object.assign(new Error(tr('host.wechatDisconnected')), { submissionStatus: 'not-submitted' });
    if (
      (route.accountId && route.accountId !== this.host.state.wechat.accountId) ||
      String(route.userId) !== String(this.credentials.userId)
    )
      throw Object.assign(new Error(tr('host.originalReplyDestination')), {
        submissionStatus: 'not-submitted',
      });
    return this.credentials;
  },

  async sendText(route, text) {
    let attempted = false,
      submitted = false;
    try {
      route = await this.openRoute(route);
      for (const part of upstream.splitWeixinText(text)) {
        const credentials = this.assertSend(route);
        attempted = true;
        await this.api.sendText({
          baseUrl: credentials.baseUrl,
          token: credentials.token,
          toUserId: route.userId,
          contextToken: route.contextToken,
          text: part,
        });
        submitted = true;
      }
    } catch (error) {
      if (!attempted || (submitted && error?.submissionStatus === 'not-submitted'))
        throw Object.assign(new Error(error?.message || String(error)), {
          submissionStatus: submitted ? 'unknown' : 'not-submitted',
        });
      throw error;
    }
    this.state.lastSent = now();
    this.host.changed();
  },

  async openRoute(route) {
    const value = typeof route === 'string' ? JSON.parse(await this.host.vault.open(route)) : route;
    if (value?.accountId && value.accountId !== this.host.state.wechat.accountId)
      throw new Error(tr('host.originalReplyDestination'));
    if (this.credentials && String(value.userId) !== String(this.credentials.userId))
      throw new Error(tr('host.originalReplyDestination'));
    return value;
  },

  async deliver(task, { sendText = this.sendText.bind(this), onTextSettled = () => {} } = {}) {
    const settleText = () => {
      const notify = onTextSettled;
      onTextSettled = () => {};
      notify();
    };
    if (!task.route) return;
    if (task.delivery === 'sending') throw new Error(tr('host.sendingResult'));
    task.delivery = 'sending';
    this.host.changed();
    task.deliveryParts ||= {
      text: { status: 'pending' },
      image: {
        status: this.host.state.wechat.screenshot && task.screenshots?.length ? 'pending' : 'skipped',
      },
    };
    let part = task.deliveryParts.text;
    let attempted = false;
    try {
      if (part.status !== 'submitted') {
        part.status = 'sending';
        const route = await this.openRoute(task.route);
        await this.host.persist();
        attempted = true;
        await sendText(route, chatTaskResult(task));
        part.status = 'submitted';
        part.time = now();
        await this.host.persist();
      }
      settleText();
      part = task.deliveryParts.image;
      attempted = false;
      if (part.status !== 'submitted' && part.status !== 'skipped') {
        part.status = 'sending';
        const stored = task.screenshots.at(-1);
        const image = stored && this.host.readScreenshot ? await this.host.readScreenshot(stored) : stored;
        if (!image) throw new Error(tr('common.screenSave'));
        const route = await this.openRoute(task.route);
        await this.host.persist();
        const credentials = this.assertSend(route);
        attempted = true;
        await this.api.sendImage({
          baseUrl: credentials.baseUrl,
          token: credentials.token,
          toUserId: route.userId,
          contextToken: route.contextToken,
          file: {
            bytes: Buffer.from(image.data, 'base64'),
            fileName: 'phone-result.png',
            mimeType: image.mimeType,
          },
        });
        part.status = 'submitted';
        part.time = now();
        await this.host.persist();
      }
      for (const entry of task.outputFiles || []) {
        attempted = false;
        const key = `file:${entry.id}`;
        part = task.deliveryParts[key] ||= { status: 'pending' };
        if (part.status === 'submitted') continue;
        part.status = 'sending';
        const file = await this.host.attachments.materialize(task, entry.id);
        const route = await this.openRoute(task.route);
        await this.host.persist();
        const credentials = this.assertSend(route);
        attempted = true;
        await (file.kind === 'image' ? this.api.sendImage : this.api.sendFile)({
          baseUrl: credentials.baseUrl,
          token: credentials.token,
          toUserId: route.userId,
          contextToken: route.contextToken,
          file,
        });
        part.status = 'submitted';
        part.time = now();
        await this.host.persist();
      }
      task.delivery = 'submitted';
      task.deliveryError = null;
    } catch (error) {
      part.status = deliveryFailure(error, attempted);
      part.error = cleanError(error);
      task.delivery = task.deliveryParts.text.status === 'submitted' ? 'partial' : part.status;
      task.deliveryError = cleanError(error);
    }
    settleText();
    await this.host.persist();
    this.host.changed();
  },
};
