import { randomUUID } from 'node:crypto';

// A pause belongs to one task and one request, independently of a model turn,
// channel delivery or the lifetime of a remote-viewing link. Never store links
// or credentials here: this record is also visible in desktop snapshots.
export function beginIntervention(task, { kind, question, device, reason } = {}) {
  const intervention = {
    id: randomUUID(),
    kind,
    question,
    device: device || null,
    reason: reason || null,
    status: 'waiting',
    createdAt: new Date().toISOString(),
    notification: task.source && task.source !== 'desktop' ? 'pending' : 'local',
    link: 'none',
  };
  task.intervention = intervention;
  return intervention;
}

export function resumableIntervention(task, host) {
  const intervention = task.intervention;
  const pending = host.pendingAnswer;
  return host.activeTask === task &&
    host.manual &&
    task.status === 'waiting_human' &&
    intervention?.status === 'waiting' &&
    !host.taskAbort?.signal.aborted &&
    !pending?.confirmationId &&
    (!pending || (pending.taskId === task.id && !pending.answered))
    ? intervention.id
    : null;
}
