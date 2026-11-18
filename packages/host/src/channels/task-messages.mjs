import { t as tr } from '../../../i18n/src/index.mjs';
import { networkRequestCode } from './network-confirmation.mjs';
import { terminalStatuses } from '../../../shared/src/task-status.mjs';
import { cleanError } from '../storage.mjs';
import { redactPrivate } from '../memory-privacy.mjs';

const failureReason = (error) => {
  const detail = cleanError(redactPrivate(String(error || '').trim()));
  return /\b(?:MCP|RPC)\b|MobileCLI/i.test(detail) ? tr('host.operationServiceInterrupted') : detail;
};

const continuationNotice = (task) =>
  task.continuationError
    ? tr(
        task.continuationRecovery === 'interrupted'
          ? 'host.continuationInterrupted'
          : 'host.continuationPending',
      )
    : '';

export function chatActionRequest(task) {
  const code = networkRequestCode(task.phoneNetworkRequest);
  if (task.phoneNetworkRequest && code)
    return [
      task.phoneNetworkRequest.name ? tr('common.phone2', { p0: task.phoneNetworkRequest.name }) : '',
      task.question,
      tr('host.channels.replyEnableNetwork', { p0: code }),
    ]
      .filter(Boolean)
      .join('\n');
  const next =
    task.status === 'waiting_input'
      ? tr('host.channels.replyMessage')
      : task.status === 'waiting_human' && task.intervention?.link === 'preparing'
        ? ''
        : tr('host.channels.openKakabakaComputer');
  return [task.status === 'waiting_human' ? tr('host.interventionWaiting') : '', task.question, next]
    .filter(Boolean)
    .join('\n');
}

export function queuedTaskBlocker(task, host) {
  if (task?.status !== 'queued' || !host) return null;
  if (host.queuePaused) return tr('host.channels.taskBlockedQueuePaused');
  const active = host.activeTask;
  if (host.manual && !active) return tr('host.channels.taskBlockedManual');
  if (active && active !== task) {
    if (active.status === 'waiting_device') return tr('host.channels.taskBlockedPreviousDevice');
    if (['waiting_human', 'waiting_input', 'waiting_confirmation'].includes(active.status))
      return tr('host.channels.taskBlockedPreviousInput');
  }
  return null;
}

export function chatTaskStatus(task, host) {
  if (!task) return tr('common.conversationHasMessage');
  if (terminalStatuses.has(task.status)) return chatTaskResult(task);
  if (task.status === 'waiting_device') return tr('host.channels.computerOpenKakabaka');
  if (task.status === 'queued') return queuedTaskBlocker(task, host) || tr('host.channels.taskStartPrevious');
  if (task.question) return chatActionRequest(task);
  if (task.status === 'stopping') return tr('common.stopping');
  return tr('common.working');
}

export function chatTaskResult(task) {
  if (task.status === 'canceled') return tr('common.stopped');
  if (task.status === 'failed' || task.status === 'interrupted') {
    const next = tr('host.channels.turnFinishOpen');
    const rawError = String(task.error || '').trim();
    const error = failureReason(rawError);
    const rawResult = redactPrivate(String(task.result || '').trim());
    const result = rawError ? rawResult.replaceAll(rawError, error) : rawResult;
    return [
      result,
      error && !result.includes(error) ? tr('host.taskFailureReason', { p0: error }) : '',
      continuationNotice(task),
      next,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [task.result || tr('host.channels.turnHasEnded'), continuationNotice(task)]
    .filter(Boolean)
    .join('\n\n');
}

export function chatReceiveFailure(error) {
  if (error?.code === 'INPUT_REQUEST_CHANGED') return tr('host.answerRequestChanged');
  if (String(error?.message || error).includes(tr('common.configureModelFirst')))
    return tr('host.channels.openSettingsModels');
  return tr('host.channels.messageReceiptUncertain');
}

export function inputRequestChanged() {
  return Object.assign(new Error(tr('host.answerRequestChanged')), { code: 'INPUT_REQUEST_CHANGED' });
}
