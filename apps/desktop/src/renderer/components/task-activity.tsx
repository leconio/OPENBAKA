import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { terminalStatuses } from '../../../../../packages/shared/src/task-status.mjs';
import {
  activityEvent,
  activityStatus,
  activitySummary,
  needsTaskAttention,
} from '../../../../../packages/shared/src/task-activity.mjs';
import { useHost } from '../host/context.js';
import { useActivityStore } from '../state/activity.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { deviceNameFor, sourceLabelFor, statusLabels, toolLabelFor } from '../ui/labels.js';
import { time } from '../lib/format.js';
import { Button } from './button.js';

const activeTask = (snapshot: any) =>
  (snapshot?.tasks || []).find(
    (task: any) => !terminalStatuses.has(task.status) && !['queued', 'waiting_device'].includes(task.status),
  );

export const manualTaskIdFor = (snapshot: any) =>
  snapshot?.manual ? snapshot.manual.taskId || activeTask(snapshot)?.id : undefined;

const taskPhoneIds = (task: any) =>
  task?.devices?.deviceIds?.length ? task.devices.deviceIds : task?.serial ? [task.serial] : [];

const phoneNames = (snapshot: any, task: any) =>
  taskPhoneIds(task)
    .map((id: string) => deviceNameFor(snapshot, id))
    .join(' / ');

const shortTitle = (value: string, limit: number) => {
  let result = '',
    length = 0;
  for (const character of String(value || '')) {
    if (length++ === limit) return result + '…';
    result += character;
  }
  return result;
};

function activityLabel(task: any, manualTaskId: string | undefined, labels: Record<string, string>) {
  const status = activityStatus(task, manualTaskId);
  return status === 'completed'
    ? tr('desktop.activity.finished')
    : status === 'queued'
      ? tr('desktop.activity.queued')
      : status === 'waiting_human'
        ? tr('desktop.activity.waitingHuman')
        : labels[status] || tr('common.working');
}

export function ActivityRow({
  task,
  snapshot,
  manualTaskId,
  labels,
}: {
  task: any;
  snapshot: any;
  manualTaskId: string | undefined;
  labels: Record<string, string>;
}) {
  const host = useHost();
  const busyAction = useActivityStore((state) => state.busy[task.id]);
  const status = activityStatus(task, manualTaskId);
  const ended = terminalStatuses.has(task.status);
  const attention = needsTaskAttention(task, manualTaskId);
  const event = activityEvent(task);
  const local = task.executionMode === 'local' || task.scheduled?.target === 'local';
  const target = phoneNames(snapshot, task) || (local ? tr('desktop.activity.computer') : '');
  const source = task.scheduled ? tr('common.scheduledTasks') : sourceLabelFor(snapshot, task);
  const busy = !!busyAction || task.status === 'stopping' || snapshot.hostDisconnected;
  const progress = typeof event.text === 'string' ? event.text.trim().slice(0, 300) : '';
  const canContinue = !ended && status === 'waiting_human';
  const title = String(task.prompt || task.title || '');
  const prefix = 'activity-' + task.id;
  const detail = progress || (event.name ? toolLabelFor(event.name) : '');
  const describedBy = [
    `${prefix}-status`,
    `${prefix}-meta`,
    detail ? `${prefix}-progress` : '',
    `${prefix}-time`,
  ]
    .filter(Boolean)
    .join(' ');
  const open = () => void host.openActivityTask(task.id);
  const resume = () => void host.continueActivityTask(task.id, task.intervention?.id || '');
  const stop = () => void host.stopActivityTask(task.id);
  return (
    <li className={`activity-row${attention ? ' needs-attention' : ''}`} data-activity-id={task.id}>
      <button
        type="button"
        className="activity-open"
        data-testid="activity:open"
        data-id={task.id}
        aria-label={tr('desktop.activity.openTask', { p0: shortTitle(title, 120) })}
        aria-describedby={describedBy}
        onClick={open}
      >
        <span className="activity-row-heading">
          <span className={`status-dot ${status}`} />
          <strong title={shortTitle(title, 300)}>{title}</strong>
        </span>
        <span className="activity-row-details">
          <span className="activity-meta" id={`${prefix}-meta`}>
            {source}
            {target ? ' · ' + target : ''}
          </span>
          <span className="activity-status" id={`${prefix}-status`}>
            {activityLabel(task, manualTaskId, labels)}
          </span>
        </span>
        {detail ? (
          <span className="activity-progress" id={`${prefix}-progress`}>
            {detail}
          </span>
        ) : null}
        <span className="activity-time" id={`${prefix}-time`}>
          {tr(ended && task.endedAt ? 'desktop.activity.endedAt' : 'desktop.activity.lastRecord')} ·{' '}
          {time(event.time, true)}
        </span>
      </button>
      {attention || canContinue || !ended ? (
        <div className="activity-row-actions">
          {attention ? (
            <Button
              icon="arrow"
              label={tr('desktop.activity.handle')}
              className="quiet small"
              data-testid="activity:open"
              data-id={task.id}
              onClick={open}
            />
          ) : null}
          {canContinue ? (
            <Button
              icon="play"
              label={tr('desktop.letAiContinue')}
              className="small"
              data-testid="continue"
              data-id={task.id}
              data-intervention={task.intervention?.id || ''}
              disabled={busy}
              onClick={resume}
            />
          ) : null}
          {!ended ? (
            <Button
              icon={task.status === 'queued' ? 'close' : 'stop'}
              label={
                task.status === 'stopping'
                  ? tr('common.stopping')
                  : task.status === 'queued'
                    ? tr('common.cancel')
                    : tr('common.stop')
              }
              className="quiet small activity-stop"
              data-testid="activity:stop"
              data-id={task.id}
              disabled={busy}
              onClick={stop}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ActivityNav() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const current = useUiStore((state) => state.page === 'activity');
  const { unfinished, attention } = activitySummary(snapshot.tasks, {
    manualTaskId: manualTaskIdFor(snapshot),
  });
  const label = tr('desktop.activity.title');
  const title = [
    label,
    unfinished ? tr('desktop.activity.activeCount', { p0: unfinished }) : '',
    attention ? tr('desktop.activity.attentionCount', { p0: attention }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Button
      icon="pulse"
      label={label}
      variant={current ? 'active' : ''}
      className={`activity-nav${attention ? ' needs-attention' : ''}`}
      data-testid="nav:activity"
      aria-current={current ? 'page' : undefined}
      aria-label={title}
      title={title}
      onClick={() => void host.navigate('activity').catch((error) => host.reportError(error))}
    >
      {unfinished ? (
        <span className="activity-count" aria-hidden="true">
          <span className="activity-count-full">{unfinished}</span>
          <span className="activity-count-short">{unfinished > 99 ? '99+' : unfinished}</span>
        </span>
      ) : null}
    </Button>
  );
}
