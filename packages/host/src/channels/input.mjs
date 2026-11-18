import { randomUUID } from 'node:crypto';
import { now, cleanError } from '../storage.mjs';
import { terminalStatuses } from '../../../shared/src/task-status.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';
import { networkReply } from './network-confirmation.mjs';
import { inputRequestChanged } from './task-messages.mjs';

export const inputPending = (owner) => owner?.inputPreparation?.status === 'pending';

// Preserve admission order, without serializing slow media preparation behind it.
export function queueChannelInput(channel, run) {
  let release;
  const admitted = new Promise((resolve) => (release = resolve));
  const work = (channel.admitting || Promise.resolve())
    .catch(() => {})
    .then(() => run(release))
    .finally(release);
  channel.admitting = admitted;
  channel.incoming = Promise.allSettled([channel.incoming, work]).then(() => {});
  return work;
}

export async function receiveChannelInput(messages, input, media, onAdmitted = async () => {}) {
  const host = messages.host;
  if (media.length && networkReply(input.prompt)) {
    const result = await messages.submit({ ...input, attachments: media });
    await onAdmitted(result);
    return { ...result, attachments: [] };
  }
  const preparation = media.length ? { id: randomUUID(), status: 'pending', count: media.length } : null;
  const received = await messages.submit({
    ...input,
    ...(preparation ? { inputPreparation: preparation } : {}),
  });
  const task = host.state.tasks.find((entry) => entry.id === received.task?.id) || received.task;
  const owner = received.update || task;
  if (!preparation || received.mode === 'network-answer') {
    await onAdmitted(received);
    return { ...received, attachments: [] };
  }
  const canceled = () =>
    ['stopping', 'canceled', 'interrupted'].includes(task.status) || owner.status === 'canceled';
  const current = () => {
    input.signal?.throwIfAborted();
    if (canceled()) throw new DOMException(tr('host.taskStopped'), 'AbortError');
    if (
      host.closing ||
      owner.inputPreparation !== preparation ||
      (received.update && !task.updates?.includes(owner))
    )
      throw Error(tr('host.taskStopped'));
    host.channels.assertActive(task);
    if (received.answerGate && messages.textQuestion(task) !== received.answerGate)
      throw inputRequestChanged();
  };
  let files = [],
    attached = false;
  try {
    await onAdmitted(received);
    files = await host.attachments.receive(media, input.signal);
    current();
    owner.attachments ||= [];
    owner.attachments.push(...files);
    if (owner !== task) task.attachments.push(...files);
    attached = true;
    preparation.status = 'ready';
    await host.persist();
    current();
    if (received.answerGate)
      await host.answerTask(task.id, owner.text, files, null, {
        expectedPending: received.answerGate,
        update: owner,
      });
    host.changed();
    if (received.update && terminalStatuses.has(task.status)) await messages.finish(task);
    else host.routeConversationWork(task, received.update);
    return {
      ...received,
      mode: received.mode === 'answer-pending' ? 'answer' : received.mode,
      attachments: files,
    };
  } catch (error) {
    const stopped = input.signal?.aborted || canceled();
    if (attached) {
      owner.attachments = owner.attachments.filter((file) => !files.includes(file));
      if (owner !== task) task.attachments = task.attachments.filter((file) => !files.includes(file));
    }
    preparation.status = stopped ? 'canceled' : 'failed';
    preparation.error = cleanError(error);
    if (received.update) {
      owner.status = stopped ? 'canceled' : 'rejected';
      if (owner.coordination) owner.coordination.phase = 'canceled';
    } else if (!terminalStatuses.has(task.status)) {
      task.status = stopped ? 'canceled' : 'failed';
      task.error = cleanError(error);
      task.endedAt = now();
      host.dialogue.cancel(task);
    }
    const failure =
      stopped && error.name !== 'AbortError' ? new DOMException(tr('host.taskStopped'), 'AbortError') : error;
    failure.unreleasedAttachments = [...files, ...(error.unreleasedAttachments || [])];
    await host.persist().catch((saveError) => host.log('storage', saveError));
    host.changed();
    void host.pump();
    throw failure;
  }
}

export function recoverPendingInputs(task) {
  for (const owner of [task, ...(task.updates || [])]) {
    if (!inputPending(owner)) continue;
    owner.inputPreparation.status = 'canceled';
    if (owner !== task) {
      owner.status = 'canceled';
      if (owner.coordination) owner.coordination.phase = 'canceled';
    }
  }
  // Restart does not replay historical operations. Preserve the text/files and
  // expose non-submitted updates as interrupted instead of silently blocking
  // every later message in the conversation.
  for (const update of task.updates || []) {
    if (update.status !== 'queued' || !(update.channel || update.frontend || update.coordination)) continue;
    update.status = 'interrupted';
    update.error = tr('host.continuationInterrupted');
    if (update.coordination) update.coordination.phase = 'canceled';
    task.continuationError = update.error;
    task.continuationRecovery = 'interrupted';
  }
}
