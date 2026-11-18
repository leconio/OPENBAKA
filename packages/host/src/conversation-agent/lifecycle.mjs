import {
  randomUUID,
  delay,
  MODEL_APIS,
  endpointFor,
  modelCompatibility,
  modelFetch,
  modelJson,
  outboundHeaders,
  mediaResponse,
  redactPrivate,
  memoryScope,
  terminalStatuses,
  tr,
  conversationKey,
  isStopRequest,
  abortableWait,
  inputPending,
  resumableIntervention,
  deliveryFailure,
  modelRuntimePolicy,
  queuedTaskBlocker,
  clip,
  dialogueContext,
  lifecycle,
  parseDialogueJson,
  generateDialogue,
} from './context.mjs';

export const lifecycleMethods = {
  async stop(task, update) {
    const { host } = this;
    if (
      !host.state.tasks.includes(task) ||
      !task.updates?.includes(update) ||
      terminalStatuses.has(task.status)
    )
      return;
    if (task.source && task.source !== 'desktop') host.channels.assertActive(task);
    update.status = 'responded';
    update.coordination.phase = 'ready';
    update.coordination.action = 'stop';
    const reply = (update.receipt.reply = {
      text: tr('host.conversationStopping'),
      action: 'stop',
      createdAt: new Date().toISOString(),
    });
    const stopping = host.stopTask(task.id);
    if (terminalStatuses.has(task.status)) {
      await stopping;
      reply.text = tr('common.stopped');
    }
    await host.persist().catch((error) => host.log('conversation', error));
    host.changed();
    if (task.source && task.source !== 'desktop') {
      try {
        host.channels.assertActive(task);
        await abortableWait(
          () => host.channels.forTask(task).sendText(task.route, reply.text),
          AbortSignal.timeout(this.sendTimeoutMs),
        );
        reply.delivery = 'sent';
      } catch {
        reply.delivery = 'unknown';
      }
    }
    await stopping;
    await host.persist();
  },

  backgroundEnded(task, { persisted = true } = {}) {
    if (this.closed || this.host.closing) return;
    if (['canceled', 'interrupted'].includes(task.status)) this.cancel(task);
    if (!task.source || task.source === 'desktop' || this.endDeliveries.has(task)) return;
    const key = conversationKey(task),
      previous = this.deliveryLanes.get(key) || Promise.resolve();
    const { promise: textSettled, resolve } = Promise.withResolvers();
    const controller = new AbortController();
    const delivery = { entry: { task, controller }, work: null };
    // Keep terminal text in the same conversation order as foreground replies.
    // Large result files continue separately, so they cannot hold up a reply to
    // the next user message or a correction to the next task.
    const completed = previous
      .catch(() => {})
      .then(async () => {
        try {
          controller.signal.throwIfAborted();
          this.host.channels.assertActive(task);
          const channel = this.host.channels.forTask(task);
          if (!persisted) {
            // The task has actually ended, but no durable delivery ledger can be
            // written. Send one factual recovery notice instead of staying silent
            // or asserting that the result was safely recorded.
            task.delivery = 'unknown';
            await abortableWait(
              () => channel.sendText(task.route, tr('host.taskEndSaveFailed')),
              AbortSignal.any([controller.signal, AbortSignal.timeout(this.sendTimeoutMs)]),
            );
            return;
          }
          await channel.deliver(task, {
            sendText: (route, text) =>
              abortableWait(
                () => channel.sendText(route, text),
                AbortSignal.any([controller.signal, AbortSignal.timeout(this.sendTimeoutMs)]),
              ),
            onTextSettled: resolve,
          });
        } catch (error) {
          this.host.log(task.source, error);
          if (!task.delivery || task.delivery === 'pending') {
            task.delivery = 'failed';
            await this.host.persist().catch((failure) => this.host.log('storage', failure));
            this.host.changed();
          }
        } finally {
          resolve();
        }
      });
    this.endDeliveries.set(task, completed);
    delivery.work = previous
      .catch(() => {})
      .then(() => textSettled)
      .finally(() => {
        this.deliveries.delete(delivery);
        if (this.deliveryLanes.get(key) === delivery.work) this.deliveryLanes.delete(key);
      });
    this.deliveries.add(delivery);
    this.deliveryLanes.set(key, delivery.work);
  },

  cancel(task) {
    for (const delivery of this.deliveries)
      if (delivery.entry.task === task) delivery.entry.controller.abort();
    for (const lane of this.pending.values())
      for (const entry of [...lane.queue, ...(lane.active ? [lane.active] : [])])
        if (entry.task === task) {
          entry.controller.abort();
          const coordination = (entry.update || task).coordination;
          if (coordination?.phase === 'pending') coordination.phase = 'canceled';
        }
  },

  async idle({ deliveries = true } = {}) {
    while (this.pending.size || (deliveries && this.deliveries.size))
      await Promise.all([
        ...[...this.pending.values()]
          .flatMap((lane) => [...lane.queue, ...(lane.active ? [lane.active] : [])])
          .map((entry) => entry.work),
        ...(deliveries ? [...this.deliveries].map((entry) => entry.work) : []),
      ]);
  },

  close() {
    this.closed = true;
    const work = [...this.deliveries].map((entry) => entry.work);
    for (const delivery of this.deliveries) delivery.entry.controller.abort();
    for (const lane of this.pending.values()) {
      lane.active?.controller.abort();
      if (lane.active) work.push(lane.active.work);
      for (const entry of lane.queue) {
        entry.controller.abort();
        entry.resolve();
      }
      lane.queue = [];
    }
    this.pending.clear();
    return Promise.allSettled(work);
  },
};
