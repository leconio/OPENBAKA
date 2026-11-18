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

export const deliveryMethods = {
  async publish(entry, reply) {
    const { host } = this,
      { task, update, receipt } = entry;
    this.check(entry);
    receipt.reply = reply;
    try {
      await host.persist().catch((error) => {
        if (entry.revision) {
          host.queuePaused = true;
          host.queueNeedsReview = true;
          host.service = { status: 'failed', error: tr('common.saveConversationCheck') };
          error.code = 'CONVERSATION_PERSIST_FAILED';
        }
        throw error;
      });
      this.check(entry);
    } catch (error) {
      if (receipt.reply === reply) delete receipt.reply;
      throw error;
    }
    this.publishing.delete(update || task);
    host.changed();
    if (entry.revision) host.routeConversationWork?.(task, update);
    if (task.source && task.source !== 'desktop') this.queueDelivery(entry, reply);
  },

  queueDelivery(entry, reply) {
    const previous = this.deliveryLanes.get(entry.key) || Promise.resolve();
    const delivery = { entry, work: null };
    delivery.work = previous
      .catch(() => {})
      .then(() => this.deliver(entry, reply))
      .catch((error) => this.host.log('conversation', error))
      .finally(() => {
        this.deliveries.delete(delivery);
        if (this.deliveryLanes.get(entry.key) === delivery.work) this.deliveryLanes.delete(entry.key);
      });
    this.deliveries.add(delivery);
    this.deliveryLanes.set(entry.key, delivery.work);
  },

  async deliver(entry, reply) {
    const { host } = this,
      { task, update } = entry;
    const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(this.sendTimeoutMs)]);
    let attempted = false;
    try {
      this.check(entry);
      reply.delivery = 'sending';
      if (!update && (entry.completedHere || entry.failedHere)) {
        task.delivery = 'sending';
        task.deliveryParts = {
          text: { status: 'sending', time: reply.createdAt },
          image: { status: 'skipped' },
        };
      }
      await host.persist();
      this.check(entry);
      signal.throwIfAborted();
      attempted = true;
      await abortableWait(() => host.channels.forTask(task).sendText(task.route, reply.text), signal);
      reply.delivery = 'sent';
    } catch (error) {
      // A timed-out send may have reached the provider. Never retry it or let
      // its eventual acknowledgement overwrite the recorded uncertainty.
      reply.delivery =
        !attempted && entry.controller.signal.aborted ? 'canceled' : deliveryFailure(error, attempted);
    }
    if (!update && (entry.completedHere || entry.failedHere)) {
      task.delivery =
        reply.delivery === 'sent' ? 'submitted' : reply.delivery === 'unknown' ? 'unknown' : 'failed';
      task.deliveryParts = {
        text: { status: task.delivery, time: reply.createdAt },
        image: { status: 'skipped' },
      };
    }
    await host.persist();
    host.changed();
  },

  async run(entry) {
    const { host } = this,
      { task, update, receipt, controller, revision } = entry;
    const timeout = this.requestTimeout(task.model);
    const storeEdition = host.dataSharing?.required === true;
    const signal = AbortSignal.any([
      controller.signal,
      ...(timeout > 0 ? [AbortSignal.timeout(timeout)] : []),
      ...(storeEdition ? [host.dataSharing.signal] : []),
    ]);
    const started = performance.now();
    let committed = false;
    try {
      this.check(entry);
      await delay(this.debounceMs, undefined, { signal });
      this.check(entry);
      const resolved = await abortableWait(() => host.modelProfiles.resolve(task.model), signal);
      this.check(entry);
      let context = dialogueContext(task, update, host);
      if (
        !update &&
        !task.scheduled &&
        !task.apk &&
        !task.contextScreen &&
        !task.attachments?.length &&
        task.skillContext?.mode !== 'selected' &&
        context.allowedActions.includes('execute') &&
        host.appExperience
      ) {
        context.appExperiences = await abortableWait(
          () => host.appExperience.candidates(entry.memoryScope, context.message),
          AbortSignal.any([signal, AbortSignal.timeout(this.memoryTimeoutMs)]),
        ).catch(() => []);
        this.check(entry);
      }
      if (host.memory?.search) {
        try {
          const memories = await abortableWait(
            () =>
              host.memory.search(entry.memoryScope, context.message, { includePreferences: true, limit: 4 }),
            AbortSignal.any([signal, AbortSignal.timeout(this.memoryTimeoutMs)]),
          );
          context.memories = memories.map(({ key, kind, content, tags, updatedAt }) => ({
            key,
            kind,
            content,
            tags,
            updatedAt,
          }));
        } catch {
          context.memoryUnavailable = true;
        }
        this.check(entry);
      }
      const refresh = () => ({
        ...dialogueContext(task, update, host),
        memories: context.memories,
        memoryUnavailable: context.memoryUnavailable,
        appExperiences: context.appExperiences,
      });
      context = refresh();
      let response;
      for (;;) {
        response = await abortableWait(
          () =>
            this.generate({
              resolved,
              context,
              signal,
              ...(storeEdition
                ? {
                    storeEdition,
                    beforeRequest: () => host.dataSharing.assert(task.model, task.decisionModel),
                  }
                : {}),
            }),
          signal,
        );
        this.check(entry);
        signal.throwIfAborted();
        const latest = refresh();
        // An instruction to resume a specific human request cannot approve a
        // replacement request that appeared while the model was responding.
        if (response.action === 'resume' && context.task.intervention?.id !== latest.task.intervention?.id)
          throw Error('The human request changed while its continuation was being classified');
        if (!update || lifecycle(context) === lifecycle(latest)) break;
        context = latest;
      }
      const action = response.action || 'acknowledge';
      if (!response.text?.trim() || !context.allowedActions.includes(action))
        throw Error('Invalid conversation decision');
      if (revision && host.applyConversationDecision) {
        this.publishing.add(update || task);
        entry.completedHere = !update && action === 'answer';
        await host.applyConversationDecision(
          task,
          update,
          {
            action,
            text: response.text,
            ...(['resume', 'send_link'].includes(action) ? { resumeId: context.task.intervention?.id } : {}),
            ...(!update &&
            action === 'execute' &&
            context.appExperiences?.some(({ id }) => id === response.appExperienceId)
              ? { appExperienceId: response.appExperienceId }
              : {}),
          },
          () => this.check(entry),
        );
        committed = true;
      }
      const reply = {
        text: response.text,
        action,
        createdAt: new Date().toISOString(),
        elapsedMs: Math.round(performance.now() - started),
        usage: response.usage,
        requestCount: response.requestCount || 1,
      };
      if (!update && entry.completedHere) {
        task.result = reply.text;
        receipt.hidden = true;
      }
      await this.publish(entry, reply);
      if (!update && entry.completedHere) {
        host.emit?.('taskEnded', task);
        host.pump?.();
      }
    } catch (error) {
      if (!controller.signal.aborted && !host.closing) {
        host.log('conversation', error);
        if (!committed && error.code !== 'CONVERSATION_PERSIST_FAILED') {
          try {
            this.check(entry);
            const owner = update || task;
            const filtered = error.code === 'STORE_MODEL_FILTERED';
            if (revision && host.applyConversationDecision && !filtered) {
              this.publishing.add(owner);
              // Foreground coordination is an optimization, not an execution
              // permission gate. The worker receives the original message and
              // decides whether it calls for an answer or further work.
              await host.applyConversationDecision(
                task,
                update,
                { action: update ? 'steer' : 'execute', fallback: true },
                () => this.check(entry),
              );
              committed = true;
              await this.publish(entry, {
                action: 'delegated',
                text: tr(
                  host.manual && host.activeTask === task
                    ? 'host.conversationPausedUnavailable'
                    : 'host.conversationUnavailable',
                ),
                createdAt: new Date().toISOString(),
              });
              host.pump?.();
              return;
            }
            const text = tr(
              filtered
                ? 'host.storeModelFiltered'
                : revision
                  ? 'host.conversationUnavailable'
                  : 'host.conversationSavedReplyUnavailable',
            );
            if (update && revision) update.status = 'rejected';
            else if (!update && revision) {
              entry.failedHere = true;
              task.status = 'failed';
              task.executionMode = 'conversation';
              task.error = text;
              task.endedAt = new Date().toISOString();
              receipt.hidden = true;
            }
            await this.publish(entry, { action: 'unavailable', text, createdAt: new Date().toISOString() });
            if (!update && revision) host.emit?.('taskEnded', task);
            host.pump?.();
          } catch (failure) {
            host.log('conversation', failure);
          }
        }
      }
    } finally {
      this.publishing.delete(update || task);
    }
  },
};
