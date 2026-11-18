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

export const messagesMethods = {
  tasks(conversationId) {
    return this.host.state.tasks.filter(
      (task) =>
        task.channelId === this.id && (!conversationId || task.origin?.conversationId === conversationId),
    );
  },

  async stopTasks(conversationId) {
    this.host.channelMessages?.cancel(this.id, conversationId);
    for (const task of this.tasks(conversationId).filter((t) => !terminal.has(t.status)))
      await this.host.stopTask(task.id);
  },

  receiptFor(message, signal) {
    if (
      !message ||
      typeof message.id !== 'string' ||
      !message.peerId ||
      !message.senderId ||
      (!message.text?.trim() && !message.attachments?.length) ||
      this.seen.has(message.id) ||
      ['/help', '/status', '/stop', '/new'].includes(message.text?.trim())
    )
      return;
    const key = conversationKey(this.id, message.peerId, message.senderId);
    if (!this.enabled || !this.record.peers[key]) return;
    const receiptKey = JSON.stringify([this.record.accountId, message.id]);
    if (!this.receipts.has(receiptKey)) {
      const receipt = this.host.channelMessages
        .acknowledge({
          prompt: message.text?.trim() || tr('common.reviewAttachedFiles'),
          source: this.id,
          channelId: this.id,
          conversationId: key,
          route: { ...message.route, accountId: this.record.accountId, conversationId: key },
          sessionId: this.record.sessions[key] || null,
          signal,
        })
        .catch((error) => {
          if (!signal?.aborted) this.host.log(this.id, this.error(error));
        });
      this.receipts.set(receiptKey, receipt);
      if (this.receipts.size > 2000) this.receipts.delete(this.receipts.keys().next().value);
    }
    return this.receipts.get(receiptKey);
  },

  async receive(message, preparedReceipt, admitted = () => {}) {
    if (
      !message ||
      typeof message.id !== 'string' ||
      !message.peerId ||
      !message.senderId ||
      (!message.text?.trim() && !message.attachments?.length)
    )
      return;
    if (this.abort?.signal.aborted || this.seen.has(message.id)) return;
    // Start feedback before marking this provider event seen; heavy message
    // preparation stays serialized on a separate lane.
    preparedReceipt ||= this.receiptFor(message, this.abort?.signal);
    this.seen.add(message.id);
    this.record.seen = [...this.seen].slice(-2000);
    this.seen = new Set(this.record.seen);
    const key = conversationKey(this.id, message.peerId, message.senderId);
    if (!this.record.peers[key]) {
      if (!this.pending.has(key)) {
        if (this.pending.size >= 20) this.pending.delete(this.pending.keys().next().value);
        this.pending.set(key, {
          id: key,
          label: String(message.label || tr('host.channels.newConversation'))
            .replace(/[\x00-\x1f]/g, '')
            .slice(0, 100),
          group: !!message.group,
        });
        this.host.changed();
      }
      await this.host.persist();
      return;
    }
    const route = { ...message.route, accountId: this.record.accountId, conversationId: key };
    const text = message.text?.trim() || tr('common.reviewAttachedFiles');
    this.state.lastReceived = now();
    await this.host.persist();
    if (!this.enabled || !this.record.peers[key] || route.accountId !== this.record.accountId) return;
    if (text === '/help')
      return this.sendText(
        route,
        tr('host.channels.sendTextMessage') + '\n' + tr('common.sendCorrectionsAssistant'),
      );
    if (text === '/status') {
      const task = this.tasks(key).find((t) => !terminal.has(t.status));
      return this.sendText(route, chatTaskStatus(task, this.host));
    }
    if (text === '/stop') {
      this.receiveEpochs.set(key, (this.receiveEpochs.get(key) || 0) + 1);
      this.inputControllers.get(key)?.abort();
      await this.stopTasks(key);
      return this.sendText(route, tr('common.stopRequestedCompleted'));
    }
    if (text === '/new') {
      if (this.tasks(key).some((t) => !terminal.has(t.status)))
        return this.sendText(route, tr('common.finishCurrentOperation'));
      this.host.channelMessages.cancel(this.id, key);
      delete this.record.sessions[key];
      await this.host.persist();
      return this.sendText(route, tr('common.newConversationReady'));
    }
    const inputController = new AbortController();
    this.inputControllers.set(key, inputController);
    let attachments = [];
    try {
      const signal = this.abort
        ? AbortSignal.any([
            this.abort.signal,
            inputController.signal,
            this.host.channelMessages.signal(this.id, key),
          ])
        : AbortSignal.any([inputController.signal, this.host.channelMessages.signal(this.id, key)]);
      const receipt = await preparedReceipt;
      signal.throwIfAborted();
      if (!this.enabled || !this.record.peers[key] || route.accountId !== this.record.accountId)
        throw new Error(tr('host.channels.incomingMessagesConversation'));
      const received = await receiveChannelInput(
        this.host.channelMessages,
        {
          prompt: text,
          source: this.id,
          channelId: this.id,
          conversationId: key,
          route,
          sessionId: this.record.sessions[key] || null,
          receipt,
          signal,
        },
        message.attachments || [],
        async (value) => {
          if (value.task) this.record.sessions[key] = value.task.sessionId;
          await this.host.persist();
          admitted();
        },
      );
      attachments = received.attachments;
      if (received.mode === 'network-answer') {
        await this.sendText(route, received.response);
        return;
      }
      const task = received.task;
      this.record.sessions[key] = task.sessionId;
      await this.host.persist();
    } catch (error) {
      attachments.push(...(error.unreleasedAttachments || []));
      if (!inputController.signal.aborted && !this.abort?.signal.aborted && error.name !== 'AbortError') {
        this.host.log(this.id, this.error(error));
        await this.sendText(route, chatReceiveFailure(error));
      }
    } finally {
      if (this.inputControllers.get(key) === inputController) this.inputControllers.delete(key);
      await this.host
        .releaseAttachments?.(attachments)
        .catch((error) => this.host.log(this.id, this.error(error)));
    }
  },

  async openRoute(route) {
    const value = typeof route === 'string' ? JSON.parse(await this.host.vault.open(route)) : route;
    if (!value || value.accountId !== this.record.accountId || !this.record.peers[value.conversationId])
      throw Object.assign(new Error(tr('host.channels.channelAccountConversation')), {
        submissionStatus: 'not-submitted',
      });
    if (!this.transport || this.state.status !== 'connected')
      throw Object.assign(new Error(tr('host.channels.channelConnected')), {
        submissionStatus: 'not-submitted',
      });
    return value;
  },

  async sendText(route, text) {
    const value = await this.openRoute(route);
    return this.transport.sendText(value, text);
  },

  async sendChoices(route, text, choices) {
    const value = await this.openRoute(route);
    if (this.transport.sendChoices) return this.transport.sendChoices(value, text, choices);
    return this.transport.sendText(value, text);
  },

  async deliver(task, { sendText = this.sendText.bind(this), onTextSettled = () => {} } = {}) {
    const settleText = () => {
      const notify = onTextSettled;
      onTextSettled = () => {};
      notify();
    };
    if (task.channelId !== this.id || !terminal.has(task.status))
      throw new Error(tr('host.channels.availableReplyDestination'));
    if (task.delivery === 'sending') throw new Error(tr('common.resultSentSubmit'));
    task.deliveryParts ||= { text: { status: 'pending' } };
    let part = task.deliveryParts.text;
    let attempted = false;
    task.delivery = 'sending';
    this.host.changed();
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
      const files = [...(task.outputFiles || [])];
      if (this.record.screenshot && task.screenshots?.length)
        files.push({
          id: 'screenshot',
          name: 'phone-result.png',
          mimeType: task.screenshots.at(-1).mimeType,
          screenshot: task.screenshots.at(-1),
        });
      for (const entry of files) {
        attempted = false;
        const key = `file:${entry.id}`;
        part = task.deliveryParts[key] ||= { status: 'pending' };
        if (part.status === 'submitted' || part.status === 'skipped') continue;
        if (!this.transport.sendFile) {
          part.status = 'failed';
          throw new Error(tr('host.channels.channelSupportAttachment'));
        }
        part.status = 'sending';
        const screenshot =
          entry.screenshot && this.host.readScreenshot
            ? await this.host.readScreenshot(entry.screenshot)
            : entry.screenshot;
        const file = entry.screenshot
          ? {
              bytes: Buffer.from(screenshot.data, 'base64'),
              fileName: entry.name,
              mimeType: entry.mimeType,
              kind: 'image',
            }
          : await this.host.attachments.materialize(task, entry.id);
        const route = await this.openRoute(task.route);
        await this.host.persist();
        attempted = true;
        await this.transport.sendFile(route, file);
        part.status = 'submitted';
        part.time = now();
        await this.host.persist();
      }
      task.delivery = 'submitted';
      task.deliveryError = null;
    } catch (error) {
      part.status = deliveryFailure(error, attempted);
      part.error = this.error(error);
      task.delivery = task.deliveryParts.text.status === 'submitted' ? 'partial' : part.status;
      task.deliveryError = part.error;
    }
    settleText();
    await this.host.persist();
    this.host.changed();
    return { delivery: task.delivery };
  },
};
