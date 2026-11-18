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

export const queueMethods = {
  eligible(task) {
    return (
      !this.closed &&
      !this.host.closing &&
      !task.queueEditing &&
      !task.scheduled &&
      !!task.model?.baseUrl &&
      MODEL_APIS.includes(task.model.api)
    );
  },

  prepare(task, update = null, { force } = {}) {
    if (!this.eligible(task)) return false;
    const owner = update || task;
    force ||= owner.coordination?.force;
    if (!owner.receipt || owner.receipt.mode === 'answer') return false;
    owner.coordination = { revision: randomUUID(), phase: 'pending', ...(force ? { force } : {}) };
    this.seen.delete(owner.receipt);
    if (update) {
      update.frontend = true;
      update.status = 'queued';
    }
    return true;
  },

  blocked(task) {
    if (inputPending(task) || task.updates?.some(inputPending)) return true;
    if (this.isPublishing(task) || task.updates?.some((update) => this.isPublishing(update))) return true;
    if (task.coordination?.phase === 'pending') return true;
    if (task.updates?.some((update) => update.coordination?.phase === 'pending')) return true;
    for (const other of [...this.host.state.tasks].reverse()) {
      if (other === task) return false;
      if (conversationKey(other) !== conversationKey(task)) continue;
      if (['canceled', 'interrupted'].includes(other.status)) continue;
      if (
        ((other.coordination?.phase === 'pending' || this.isPublishing(other) || inputPending(other)) &&
          !terminalStatuses.has(other.status)) ||
        other.updates?.some(
          (entry) =>
            this.isPublishing(entry) ||
            ((entry.channel || entry.frontend) &&
              entry.status === 'queued' &&
              entry.coordination?.phase !== 'canceled'),
        ) ||
        this.host.channelMessages?.finishing.has(other.id)
      )
        return true;
    }
    return false;
  },

  isPublishing(owner) {
    return this.publishing.has(owner);
  },

  requestTimeout(model) {
    return this.timeoutMs ?? modelRuntimePolicy(model).requestTimeoutMs;
  },

  respond(task, update = null) {
    const receipt = update?.receipt || task.receipt;
    if (!receipt) return Promise.resolve();
    if (this.seen.has(receipt)) return this.seen.get(receipt);
    if (update && isStopRequest(update.text)) {
      update.coordination ||= { revision: randomUUID(), phase: 'pending' };
      const work = this.stop(task, update).catch((error) => this.host.log('conversation', error));
      this.seen.set(receipt, work);
      return work;
    }
    if (!this.eligible(task)) return Promise.resolve();
    const key = conversationKey(task);
    let lane = this.pending.get(key);
    if (!lane) {
      lane = { queue: [], active: null };
      this.pending.set(key, lane);
    }
    const owner = update || task;
    const entry = {
      task,
      update,
      receipt,
      key,
      revision: owner.coordination?.revision,
      memoryScope: memoryScope(task, this.host.state),
      text: update?.text || task.prompt,
      controller: new AbortController(),
    };
    entry.work = new Promise((resolve) => {
      entry.resolve = resolve;
    });
    this.seen.set(receipt, entry.work);
    lane.queue.push(entry);
    this.drain();
    return entry.work;
  },

  drain() {
    if (this.closed) return;
    for (const [key, lane] of this.pending) {
      if (lane.active || !lane.queue.length) continue;
      const entry = (lane.active = lane.queue.shift());
      this.active++;
      void this.run(entry)
        .catch((error) => this.host.log('conversation', error))
        .finally(() => {
          lane.active = null;
          this.active--;
          entry.resolve();
          if (!lane.queue.length && this.pending.get(key) === lane) this.pending.delete(key);
          this.drain();
          if (!this.closed) void this.host.pump?.();
        });
    }
  },

  check(entry) {
    const { host } = this,
      { task, update, key, receipt, controller, revision } = entry;
    controller.signal.throwIfAborted();
    const owner = update || task;
    const continued = revision && update && ['completed', 'failed'].includes(task.status);
    if (
      host.closing ||
      this.closed ||
      conversationKey(task) !== key ||
      memoryScope(task, host.state) !== entry.memoryScope ||
      !host.state.tasks.includes(task) ||
      (terminalStatuses.has(task.status) &&
        !continued &&
        !(entry.completedHere && task.status === 'completed') &&
        !(entry.failedHere && task.status === 'failed')) ||
      task.status === 'stopping' ||
      (update ? !task.updates?.includes(update) : task.receipt !== receipt) ||
      (revision && (owner.coordination?.revision !== revision || owner.coordination?.phase === 'canceled')) ||
      update?.status === 'canceled' ||
      (update?.text || task.prompt) !== entry.text
    )
      throw Error('Conversation decision no longer owns this message');
    if (task.source && task.source !== 'desktop') host.channels.assertActive(task);
    host.dataSharing?.assert(task.model, task.decisionModel);
  },
};
