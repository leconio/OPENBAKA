import { terminalStatuses } from './task-status.mjs';

// A queued foreground message is not an admitted execution job. Older jobs
// without coordination metadata remain visible, including scheduled scripts.
export function isExecutionTask(task) {
  if (!task) return false;
  if (task.scheduled || task.coordination?.action === 'execute' || task.coordination?.force === 'execute')
    return true;
  if (task.executionMode === 'conversation' || task.coordination?.action === 'answer') return false;
  return !!task.startedAt || !task.coordination;
}

export function activityStatus(task, manualTaskId) {
  if (
    terminalStatuses.has(task.status) ||
    ['stopping', 'waiting_input', 'waiting_confirmation'].includes(task.status)
  )
    return task.status;
  if (task.waitingForUnlock) return 'waiting_input';
  if (task.id === manualTaskId) return 'waiting_human';
  return task.status;
}

export function needsTaskAttention(task, manualTaskId) {
  return ['waiting_input', 'waiting_human', 'waiting_confirmation', 'waiting_device'].includes(
    activityStatus(task, manualTaskId),
  );
}

export function activitySummary(tasks, { manualTaskId } = {}) {
  const summary = { total: 0, unfinished: 0, running: 0, queued: 0, attention: 0, stopping: 0, ended: 0 };
  for (const task of tasks) {
    if (!isExecutionTask(task) || task.archived) continue;
    summary.total++;
    const status = activityStatus(task, manualTaskId);
    if (terminalStatuses.has(status)) {
      summary.ended++;
      continue;
    }
    summary.unfinished++;
    if (status === 'queued') summary.queued++;
    else if (status === 'stopping') summary.stopping++;
    else if (needsTaskAttention(task, manualTaskId)) summary.attention++;
    else summary.running++;
  }
  return summary;
}

const timestamp = (value) => Date.parse(value) || 0;
export function activityEvent(task) {
  const last = task.steps?.at(-1);
  if (terminalStatuses.has(task.status))
    return { text: task.error || task.result || '', time: task.endedAt || last?.time || task.createdAt };
  if (task.question)
    return {
      text: task.question,
      time: task.intervention?.createdAt || last?.time || task.startedAt || task.createdAt,
    };
  return {
    text: last?.summary || '',
    name: last?.name,
    time: last?.time || task.startedAt || task.createdAt,
  };
}

export function taskActivity(tasks, { manualTaskId } = {}) {
  const entries = tasks.filter(isExecutionTask).filter((task) => !task.archived);
  const positions = new Map(entries.map((task, index) => [task, index]));
  const rank = (task) =>
    terminalStatuses.has(task.status)
      ? 3
      : needsTaskAttention(task, manualTaskId)
        ? 0
        : task.status === 'queued'
          ? 2
          : 1;
  return entries.slice().sort((a, b) => {
    const difference = rank(a) - rank(b);
    if (difference) return difference;
    // The host dispatches the last eligible queued entry first, including moves.
    if (a.status === 'queued' && b.status === 'queued') return positions.get(b) - positions.get(a);
    return timestamp(activityEvent(b).time) - timestamp(activityEvent(a).time);
  });
}
