import { randomUUID } from 'node:crypto';
import { now, cleanError } from '../storage.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';
import { networkReply, networkRequestCode } from './network-confirmation.mjs';
import { chatActionRequest, inputRequestChanged } from './task-messages.mjs';
import { terminalStatuses as ended } from '../../../shared/src/task-status.mjs';
import { taskReceipt } from '../task-receipts.mjs';
import { conversationHandoff, isStopRequest } from '../conversation-context.mjs';
import { inputPending } from './input.mjs';

const pendingUpdate = (entry, host) =>
  (entry.channel || entry.frontend) &&
  entry.status === 'queued' &&
  entry.receipt?.mode !== 'answer' &&
  !inputPending(entry) &&
  !host.dialogue.isPublishing?.(entry) &&
  !['pending', 'canceled'].includes(entry.coordination?.phase);

// Ordinary messages steer. Only an explicit request for a later, independent
// task changes dispatch mode; "also" or "另外" alone can still be a correction.
export function channelMessageIntent(text) {
  const queued = String(text).match(
    /^(?:\/(?:queue|task)\s+|(?:新任务|另一个任务|另外一个任务|排队任务|下一项任务|new task)\s*[:：]\s*|(?:等|做完|完成)(?:当前|这个|这项)?(?:任务|操作)?(?:做完)?(?:后|以后|了)\s*再[，,:：\s]*)([\s\S]+)$/i,
  );
  return { queued: !!queued, text: queued ? queued[1].trim() : String(text).trim() };
}

export class ChannelMessages {
  constructor(host) {
    this.host = host;
    this.saving = new Map();
    this.finishing = new Map();
    this.controllers = new Map();
    this.failedContinuations = new WeakMap();
    this.answerTargets = new WeakMap();
    this.admissions = 0;
  }
  noteAdmission() {
    this.admissions++;
  }
  recoveryTrigger(task) {
    let channel = null;
    try {
      if (task.source && task.source !== 'desktop') channel = this.host.channels?.forTask(task);
    } catch {
      // Readiness inspection must not throw before forward() can record a
      // failure for an old or unavailable channel adapter.
    }
    const model = this.host.state.models?.find((entry) => entry.id === this.host.state.selectedModel);
    return JSON.stringify([
      this.admissions,
      this.host.state.selectedModel,
      model?.model,
      model?.baseUrl,
      this.host.service?.status,
      this.host.queuePaused,
      this.host.queueNeedsReview,
      channel?.connectionStatus || channel?.state?.status,
      channel?.enabled,
      channel?.record?.accountId,
    ]);
  }
  recoverContinuations() {
    if (this.host.closing) return;
    for (const task of [...this.host.state.tasks].reverse()) {
      if (
        !['completed', 'failed'].includes(task.status) ||
        this.finishing.has(task.id) ||
        !task.updates?.some((entry) => pendingUpdate(entry, this.host))
      )
        continue;
      try {
        if (this.failedContinuations.get(task) === this.recoveryTrigger(task)) continue;
        void this.finish(task).catch((error) => this.host.log('channels', error));
      } catch (error) {
        this.host.log('channels', error);
      }
    }
  }
  signal(channelId, conversationId) {
    const key = JSON.stringify([channelId, conversationId || null]);
    if (!this.controllers.has(key)) this.controllers.set(key, new AbortController());
    return this.controllers.get(key).signal;
  }
  cancelTask(task) {
    if (inputPending(task)) task.inputPreparation.status = 'canceled';
    for (const update of task.updates || [])
      if ((update.channel || update.frontend) && update.status === 'queued') {
        update.status = 'canceled';
        if (inputPending(update)) update.inputPreparation.status = 'canceled';
        if (update.coordination) update.coordination.phase = 'canceled';
      }
    this.host.dialogue.cancel(task);
  }
  cancel(channelId, conversationId) {
    for (const task of this.host.state?.tasks || [])
      if (task.channelId === channelId && (!conversationId || task.origin?.conversationId === conversationId))
        this.cancelTask(task);
    for (const [key, controller] of this.controllers) {
      const [channel, conversation] = JSON.parse(key);
      if (channel !== channelId || (conversationId && conversation !== conversationId)) continue;
      controller.abort();
      this.controllers.delete(key);
    }
  }
  owns(task, input) {
    return (
      task?.source === input.source &&
      task.channelId === input.channelId &&
      (task.origin?.accountId || null) === (input.route?.accountId || null) &&
      (task.origin?.conversationId || null) === (input.conversationId || null) &&
      (!input.sessionId || task.sessionId === input.sessionId)
    );
  }
  ready(task = this.host.activeTask) {
    return (
      !this.host.closing &&
      !this.host.manual &&
      !this.host.taskAbort?.signal.aborted &&
      task?.status === 'running' &&
      task.acceptingUpdates === true
    );
  }
  target(input) {
    const active = this.host.activeTask;
    if (active && this.owns(active, input) && !ended.has(active.status)) return active;
    return (
      this.host.state.tasks.find(
        (task) =>
          this.owns(task, input) &&
          (task.coordination || inputPending(task)) &&
          ['queued', 'waiting_device'].includes(task.status),
      ) || active
    );
  }
  textQuestion(task) {
    const pending = this.host.pendingAnswer;
    return task === this.host.activeTask &&
      task?.status === 'waiting_input' &&
      pending?.taskId === task.id &&
      pending.status === 'waiting_input' &&
      !pending.answered
      ? pending
      : null;
  }
  async acknowledge(input) {
    const intent = channelMessageIntent(input.prompt);
    if (!intent.text || (!intent.queued && networkReply(intent.text))) return;
    input.signal?.throwIfAborted();
    this.host.channels.assertActive({
      source: input.source,
      channelId: input.channelId,
      origin: { accountId: input.route?.accountId, conversationId: input.conversationId },
    });
    const task = this.target(input);
    const same = task && this.owns(task, input) && !ended.has(task.status) && !intent.queued;
    const answerGate = same && !isStopRequest(intent.text) && this.textQuestion(task);
    const mode = same
      ? answerGate
        ? 'answer'
        : 'steer'
      : intent.queued ||
          task ||
          this.host.queuePaused ||
          this.host.manual ||
          this.host.state.tasks.some((entry) => ['queued', 'waiting_device'].includes(entry.status))
        ? 'queued'
        : 'new';
    const receipt = taskReceipt(mode);
    this.answerTargets.set(receipt, answerGate || null);
    return receipt;
  }
  async submit(input) {
    const signals = [this.signal(input.channelId, input.conversationId), input.signal].filter(Boolean);
    input = { ...input, signal: AbortSignal.any(signals) };
    input.signal.throwIfAborted();
    const host = this.host,
      intent = channelMessageIntent(input.prompt),
      task = this.target(input);
    if (!intent.text) throw Error(tr('common.enterMessageBetween'));
    host.channels.assertActive({
      source: input.source,
      channelId: input.channelId,
      origin: { conversationId: input.conversationId, accountId: input.route?.accountId },
    });
    const networkAnswer = !intent.queued && networkReply(intent.text);
    if (networkAnswer) return this.answerNetwork(input, networkAnswer);
    const same = task && this.owns(task, input) && !ended.has(task.status) && !intent.queued;
    const acknowledgedAnswer = this.answerTargets.get(input.receipt);
    const answerGate =
      !intent.queued && !isStopRequest(intent.text)
        ? acknowledgedAnswer === undefined
          ? same && this.textQuestion(task)
          : acknowledgedAnswer
        : null;
    const verifyAnswer = () => {
      if (answerGate && (!same || this.textQuestion(task) !== answerGate)) throw inputRequestChanged();
    };
    verifyAnswer();
    if (!same) {
      const next = await host.enqueue({ ...input, prompt: intent.text, forceExecution: intent.queued });
      return { task: next, mode: intent.queued ? 'queued' : 'new' };
    }
    const taskStopped = () =>
      ['stopping', 'canceled'].includes(task.status) ||
      (host.activeTask === task && host.taskAbort?.signal.aborted);
    if (taskStopped()) throw Error(tr('common.serviceStoppingTry'));
    const mode = answerGate ? 'answer' : 'steer';
    const update = {
      id: randomUUID(),
      requestId: randomUUID(),
      text: intent.text,
      createdAt: now(),
      status: 'queued',
      channel: true,
      receipt: input.receipt?.mode === mode ? input.receipt : taskReceipt(mode),
      attachments: input.attachments || [],
      ...(input.inputPreparation ? { inputPreparation: input.inputPreparation } : {}),
    };
    const route = await host.vault.seal(JSON.stringify(input.route));
    // Sealing is asynchronous: a stop or replacement must win before any
    // update is attached to its old task or a new task is accidentally created.
    input.signal.throwIfAborted();
    if (host.closing || taskStopped()) throw Error(tr('common.serviceStoppingTry'));
    verifyAnswer();
    if ((host.activeTask !== task && !task.coordination && !inputPending(task)) || ended.has(task.status)) {
      const next = await host.enqueue(input);
      return { task: next, mode: 'new' };
    }
    host.channels.assertActive(task);
    const previousRoute = task.route;
    task.route = route;
    task.updates ||= [];
    task.attachments ||= [];
    task.updates.push(update);
    if (!answerGate) {
      host.dialogue.prepare(task, update);
      task.attachments.push(...update.attachments);
    }
    try {
      const saving = host.persist();
      this.saving.set(update.id, saving);
      await saving;
    } catch (error) {
      task.updates = task.updates.filter((entry) => entry !== update);
      if (!answerGate)
        task.attachments = task.attachments.filter((file) => !update.attachments.includes(file));
      if (task.route === route) task.route = previousRoute;
      throw error;
    } finally {
      this.saving.delete(update.id);
    }
    this.noteAdmission();
    const preparingAnswer = answerGate && inputPending(update);
    if (answerGate) {
      try {
        input.signal.throwIfAborted();
        verifyAnswer();
        if (!preparingAnswer)
          await host.answerTask(task.id, update.text, update.attachments, null, {
            expectedPending: answerGate,
            update,
          });
      } catch (error) {
        if (update.status === 'queued') update.status = taskStopped() ? 'canceled' : 'rejected';
        if (preparingAnswer) {
          update.inputPreparation.status = update.status === 'canceled' ? 'canceled' : 'failed';
          update.inputPreparation.error = cleanError(error);
        }
        await host.persist().catch((failure) => host.log('storage', failure));
        host.changed();
        throw error;
      }
    }
    host.changed();
    void host.dialogue.respond(task, update);
    this.schedule();
    if (ended.has(task.status)) await this.finish(task);
    return {
      task,
      update,
      mode: preparingAnswer ? 'answer-pending' : mode,
      ...(preparingAnswer ? { answerGate } : {}),
    };
  }
  async answerNetwork(input, answer) {
    const host = this.host,
      task = host.activeTask,
      pending = host.pendingAnswer;
    const stale = () => ({
      task,
      mode: 'network-answer',
      response: tr('host.channels.networkSharingConfirmation'),
    });
    const matches = () =>
      task &&
      this.owns(task, input) &&
      host.activeTask === task &&
      task.status === 'waiting_confirmation' &&
      host.pendingAnswer === pending &&
      pending?.taskId === task.id &&
      pending.confirmationId === task.phoneNetworkRequest?.id &&
      !pending.answered &&
      !host.taskAbort?.signal.aborted;
    if (!matches() || pending.answering) return stale();
    if (answer.invalid || input.attachments?.length)
      return { task, mode: 'network-answer', response: chatActionRequest(task) };
    if (answer.code !== networkRequestCode(task.phoneNetworkRequest)) return stale();
    pending.answering = true;
    let update,
      previousRoute,
      nextRoute,
      committed = false;
    try {
      const channel = host.channels.forTask(task);
      await channel.openRoute(task.route);
      input.signal.throwIfAborted();
      if (!matches()) return stale();
      nextRoute = await host.vault.seal(JSON.stringify(input.route));
      input.signal.throwIfAborted();
      if (!matches()) return stale();
      host.channels.assertActive(task);
      previousRoute = task.route;
      task.route = nextRoute;
      update = {
        id: randomUUID(),
        text: input.prompt,
        createdAt: now(),
        status: 'answered',
        channel: true,
        attachments: [],
      };
      task.updates ||= [];
      task.updates.push(update);
      await host.persist();
      input.signal.throwIfAborted();
      if (!matches()) return stale();
      pending.answered = true;
      committed = true;
      pending.resolve(answer.allow);
      host.changed();
      return {
        task,
        mode: 'network-answer',
        response: answer.allow
          ? tr('host.channels.networkSharingApproved')
          : tr('host.channels.networkSharingStay'),
      };
    } finally {
      pending.answering = false;
      if (!committed && update) {
        task.updates = task.updates.filter((item) => item !== update);
        if (task.route === nextRoute) task.route = previousRoute;
      }
    }
  }
  schedule() {
    if (this.scheduled || this.host.closing) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.flush().catch((error) => this.host.log('channels', error));
    });
  }
  flush() {
    this.recoverContinuations();
    if (this.flushing) return this.flushing;
    this.flushing = this.drain().finally(() => {
      this.flushing = null;
      if (
        this.ready() &&
        this.host.activeTask.updates?.some(
          (update) => pendingUpdate(update, this.host) && !this.saving.has(update.id),
        )
      )
        this.schedule();
    });
    return this.flushing;
  }
  async drain() {
    while (this.ready()) {
      const host = this.host,
        task = host.activeTask,
        update = task.updates?.find((entry) => pendingUpdate(entry, host) && !this.saving.has(entry.id));
      if (!update) return;
      try {
        if (task.source && task.source !== 'desktop') host.channels.assertActive(task);
        await host.dispatchTaskUpdate(task, update, { clearDraft: false });
      } catch (error) {
        if (error.code === 'TASK_FINISHING') {
          // A temporary manual/input pause does not close DSH's inbox.
          // Only a still-running task can have rejected an update because the
          // actual runtime turn closed after our preflight check.
          if (this.ready(task)) task.acceptingUpdates = false;
          return;
        }
        // Uncertain native inbox submissions must never become a second task.
        update.status = 'unknown';
        await host.persist();
        host.log('channels', error);
        if (task.source && task.source !== 'desktop')
          await host.channels
            .forTask(task)
            .sendText(task.route, tr('common.updateSubmissionUnconfirmed'))
            .catch(() => {});
      }
    }
  }
  finish(task) {
    if (this.finishing.has(task.id)) return this.finishing.get(task.id);
    const trigger = this.recoveryTrigger(task);
    const finishing = this.forward(task)
      .then(() => {
        this.failedContinuations.delete(task);
        delete task.continuationError;
        delete task.continuationRecovery;
      })
      .catch(async (error) => {
        // Keep custody of accepted corrections. Retry once when admission,
        // model/service readiness or channel connectivity changes, never in a
        // tight pump loop and never by dropping the original messages.
        this.failedContinuations.set(task, trigger);
        task.continuationError = cleanError(error);
        task.continuationRecovery = 'waiting';
        await this.host.persist().catch((failure) => this.host.log('storage', failure));
        this.host.changed();
        throw error;
      })
      .finally(() => {
        this.finishing.delete(task.id);
        if (!this.host.closing) void this.host.pump();
      });
    this.finishing.set(task.id, finishing);
    return finishing;
  }
  async forward(task) {
    await this.flushing;
    await Promise.allSettled((task.updates || []).map((entry) => this.saving.get(entry.id)));
    const pending = (task.updates || []).filter(
      (entry) => pendingUpdate(entry, this.host) && !this.saving.has(entry.id),
    );
    if (!pending.length) return;
    if (task.status === 'canceled' || task.status === 'interrupted' || this.host.closing) {
      for (const entry of pending) entry.status = 'canceled';
      return;
    }
    const host = this.host,
      signal = this.signal(task.channelId, task.origin?.conversationId),
      groups = [];
    let group = [],
      size = 0;
    for (const entry of pending) {
      if (group.length && size + entry.text.length + 2 > 10000) {
        groups.push(group);
        group = [];
        size = 0;
      }
      size += entry.text.length + (group.length ? 2 : 0);
      group.push(entry);
    }
    if (group.length) groups.push(group);
    // The turn closed before these messages could enter DSH's native inbox.
    // Move them together into bounded follow-ups, keeping every original file and
    // avoiding duplicate user bubbles on the completed turn.
    let anchor = task;
    for (const entries of groups) {
      const previous = task.updates,
        previousAttachments = task.attachments;
      task.updates = previous.filter((entry) => !entries.includes(entry));
      const files = new Set(entries.flatMap((entry) => entry.attachments || []));
      task.attachments = (task.attachments || []).filter((file) => !files.has(file));
      let committed = false;
      try {
        signal.throwIfAborted();
        const next = await host.enqueue(
          {
            prompt: entries.map((entry) => entry.text).join('\n\n'),
            requestId: entries[0].requestId,
            source: task.source,
            channelId: task.channelId,
            conversationId: task.origin?.conversationId || null,
            route: task.route ? JSON.parse(await host.vault.open(task.route)) : null,
            sessionId: task.sessionId,
            attachments: entries.flatMap((entry) => entry.attachments || []),
            receipt: entries.at(-1).receipt,
            signal,
          },
          { acceptedContinuation: true },
        );
        committed = true;
        const raw = host.state.tasks.find((entry) => entry.id === next.id);
        raw.conversationHandoff = conversationHandoff(raw, null, host);
        raw.createdAt = entries[0].createdAt;
        // Continue this task before the explicitly queued independent jobs.
        host.state.tasks = host.state.tasks.filter((entry) => entry !== raw);
        host.state.tasks.splice(host.state.tasks.indexOf(anchor), 0, raw);
        anchor = raw;
        await host.persist();
      } catch (error) {
        if (!committed) {
          if (signal.aborted) for (const entry of entries) entry.status = 'canceled';
          task.updates = previous;
          task.attachments = previousAttachments;
        }
        throw error;
      }
    }
  }
}
