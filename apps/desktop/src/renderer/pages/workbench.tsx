import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { t as tr, has as trHas } from '../../../../../packages/i18n/src/index.mjs';
import {
  conversationId,
  conversationTurns,
  currentConversationTask,
} from '../../../../../packages/shared/src/conversations.mjs';
import { scheduleIntent } from '../lib/schedule-intent.js';
import { errorDetail, problemMessage, type ProblemArea } from '../lib/feedback.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { nearLatest, readingPositions, useWorkbenchStore, type SkillSelection } from '../state/workbench.js';
import { deviceName, ended, sourceLabel, taskPhoneIds, taskPhones, statusLabel } from '../lib/helpers.js';
import { formatAnswerBlocks, time } from '../lib/format.js';
import { Icon } from '../components/icon.js';
import { ContinueButton, PhonePanel, StopButton, imageURL } from '../components/phone-panel.js';

const automaticSkill: SkillSelection = { mode: 'auto' };

function activeTask(snapshot: any) {
  return snapshot?.tasks?.find(
    (task: any) => !ended(task) && !['queued', 'waiting_device'].includes(task.status),
  );
}

function onlinePhones(snapshot: any) {
  return (snapshot?.devices || []).filter(
    (device: any) =>
      device.state === 'device' && !snapshot.settings?.excludedDevices?.includes(device.serial),
  );
}

function waitingInput(snapshot: any, currentTask: any) {
  const turn = activeTask(snapshot);
  return currentTask &&
    turn?.status === 'waiting_input' &&
    conversationId(turn) === conversationId(currentTask)
    ? turn
    : null;
}

function canSteer(snapshot: any, task: any, behavior = snapshot?.settings?.followUpBehavior) {
  return (
    behavior !== 'queue' &&
    !!task &&
    ((task.id === activeTask(snapshot)?.id &&
      ((task.status === 'running' &&
        (task.acceptingUpdates === true || ['preparing', 'starting'].includes(task.updatePhase))) ||
        ['starting', 'selecting_devices', 'waiting_human', 'waiting_confirmation', 'waiting_device'].includes(
          task.status,
        ))) ||
      (!!task.coordination && ['queued', 'waiting_device'].includes(task.status)))
  );
}

function composerModel(
  snapshot: any,
  task: any,
  reply: any,
  behavior = snapshot?.settings?.followUpBehavior,
) {
  if (reply) return reply.model;
  if (canSteer(snapshot, task, behavior)) return task.model;
  return snapshot?.models?.find((model: any) => model.id === snapshot.selectedModel);
}

function handingOff(snapshot: any, task: any) {
  return (
    task &&
    task.id === activeTask(snapshot)?.id &&
    task.status !== 'stopping' &&
    (task.status === 'waiting_human' || snapshot.manual)
  );
}

function availableDraftSkill(snapshot: any, selection: SkillSelection): SkillSelection {
  return selection.mode !== 'selected' ||
    snapshot?.skills?.items?.some((item: any) => item.id === selection.id && item.enabled)
    ? selection
    : automaticSkill;
}

function apkForDraft(snapshot: any, sessionId: string) {
  return snapshot?.draftApks?.[sessionId];
}

function draftScheduleIntent(snapshot: any, task: any, reply: any, steering: boolean, store: any) {
  const intent =
    !reply && !steering && !store.attachedScreen && !apkForDraft(snapshot, store.composerSession)
      ? scheduleIntent(store.draft)
      : null;
  return intent === 'list' || !intent || !intent.prompt.trim() || /签到|check[ -]?in/i.test(intent.prompt)
    ? intent
    : null;
}

function sendBlocked(snapshot: any, task: any, reply: any, steering: boolean, store: any) {
  const behavior = snapshot?.settings?.followUpBehavior;
  const model = composerModel(snapshot, task, reply, behavior);
  if (draftScheduleIntent(snapshot, task, reply, steering, store))
    return !!store.sending || store.composing || !!snapshot?.hostDisconnected;
  return (
    !!store.sending ||
    store.composing ||
    !!snapshot?.hostDisconnected ||
    task?.status === 'stopping' ||
    store.turnControls.has(task?.id) ||
    !store.draft.trim() ||
    !model ||
    store.attachedScreen?.expired === true ||
    (!!store.attachedScreen && model.vision === false)
  );
}

const sendModifier = (platform: string) => (platform === 'darwin' ? '⌘' : 'Ctrl');

function sendShortcutHint(snapshot: any, task: any, store: any, platform: string) {
  const mode = snapshot?.settings?.sendMode;
  const primary =
    mode === 'modifier' || (mode === 'multiline' && store.draft.includes('\n'))
      ? tr('desktop.enterSend', { p0: sendModifier(platform) })
      : tr('desktop.enterSendShift');
  return canSteer(snapshot, task, 'steer')
    ? `${primary} · ${tr('desktop.shiftEnter', {
        p0: sendModifier(platform),
        p1: snapshot.settings.followUpBehavior === 'queue' ? tr('desktop.steer') : tr('desktop.queue'),
      })}`
    : primary;
}

function queuedFollowUps(snapshot: any, task: any, store: any) {
  if (!task) return [];
  const queued = [...(snapshot.tasks || [])]
    .reverse()
    .filter(
      (turn: any) =>
        conversationId(turn) === conversationId(task) &&
        turn.status === 'queued' &&
        (task.id === activeTask(snapshot)?.id ||
          turn.id !== task.id ||
          turn.queueEditing ||
          store.queuedEdits.has(turn.id)),
    );
  const pending = store.sending && store.sending.sessionId === store.composerSession ? store.sending : null;
  if (pending && !pending.turnId && !snapshot.tasks.some((turn: any) => turn.id === pending.id))
    queued.push({ id: pending.id, prompt: pending.text });
  return queued;
}

function deliveryLabel(snapshot: any, task: any) {
  const name = sourceLabel(snapshot, task);
  switch (task.delivery) {
    case 'submitted':
      return tr('desktop.handedDelivery', { p0: name });
    case 'failed':
      return tr('desktop.resultMessageWasnt');
    case 'partial':
      return tr('desktop.resultsHaveSent');
    case 'unknown':
      return tr('desktop.resultMessageHave');
    default:
      return '';
  }
}

function skillDisplayItems(snapshot: any) {
  return (snapshot?.skills?.items || []).map((item: any) =>
    item.builtin
      ? {
          ...item,
          ...(() => {
            const base =
              'shared.skills.' +
              item.id.replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase());
            return trHas(base + '.title')
              ? { title: tr(base + '.title'), description: tr(base + '.description') }
              : {};
          })(),
        }
      : item,
  );
}

function skillChip(snapshot: any, selection: SkillSelection, onAuto: () => void) {
  if (selection.mode === 'auto') return null;
  const title =
    selection.mode === 'none'
      ? tr('desktop.skills.skipWorkflowsTime')
      : skillDisplayItems(snapshot).find((item: any) => item.id === selection.id)?.title ||
        tr('desktop.skills.workflowUnavailable');
  return (
    <div className="attachment-row skill-chip">
      <button
        type="button"
        className="attachment-chip"
        data-testid="skill:picker"
        title={title}
        onClick={() => useUiStore.getState().setUi({ skillPicker: true })}
      >
        <Icon name="book" />
        <span>{title}</span>
      </button>
      <button
        type="button"
        className="icon-button ghost"
        data-testid="skill:auto"
        aria-label={tr('desktop.skills.chooseWorkflowsAutomatically')}
        title={tr('desktop.skills.chooseWorkflowsAutomatically')}
        onClick={onAuto}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

function FaultDetails({ error, id }: { error: unknown; id?: string }) {
  const detail = errorDetail(error);
  if (!detail) return null;
  return (
    <details className="fault-details" data-detail={id}>
      <summary>{tr('common.troubleshootingDetails')}</summary>
      <pre>{detail}</pre>
    </details>
  );
}

function ReplyLoading({ label }: { label: string }) {
  return (
    <div className="reply-loading" role="status">
      <span aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </div>
  );
}

function ActionButton({
  action,
  label,
  icon,
  className = '',
  disabled,
  onClick,
  title,
  children,
  attrs,
}: {
  action: string;
  label?: string;
  icon?: string;
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  children?: ReactNode;
  attrs?: Record<string, string | number | undefined>;
}) {
  return (
    <button
      type="button"
      className={className}
      data-testid={action}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={label}
      {...attrs}
    >
      {icon ? <Icon name={icon} /> : null}
      {label ? <span>{label}</span> : null}
      {children}
    </button>
  );
}

function IconButton({
  action,
  label,
  icon,
  disabled,
  onClick,
  attrs,
}: {
  action: string;
  label: string;
  icon: string;
  disabled?: boolean;
  onClick?: () => void;
  attrs?: Record<string, string | number | undefined>;
}) {
  return (
    <button
      type="button"
      className="icon-button ghost"
      data-testid={action}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      {...attrs}
    >
      <Icon name={icon} />
    </button>
  );
}

function QueuedEditor({ turn, disabled }: { turn: any; disabled: boolean }) {
  const host = useHost();
  const stored = useWorkbenchStore((state) => state.queuedEdits.get(turn.id));
  const text = stored ?? turn.prompt;
  const composing = useRef(false);
  const [compositionText, setCompositionText] = useState<string | null>(null);
  const value = compositionText ?? text;
  return (
    <li className="queued-message is-editing" data-queued-id={turn.id}>
      <textarea
        id={`queued-edit-${turn.id}`}
        data-id={turn.id}
        aria-label={tr('desktop.editQueuedMessage')}
        rows={2}
        value={value}
        autoFocus
        onCompositionStart={() => {
          composing.current = true;
          setCompositionText(text);
        }}
        onCompositionUpdate={(event) => setCompositionText(event.currentTarget.value)}
        onCompositionEnd={(event) => {
          composing.current = false;
          setCompositionText(null);
          host.setQueuedEdit(turn.id, event.currentTarget.value);
        }}
        onChange={(event) => {
          if (composing.current || (event.nativeEvent as InputEvent).isComposing) {
            setCompositionText(event.target.value);
            return;
          }
          host.setQueuedEdit(turn.id, event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const mac = host.platform === 'darwin';
          const modified = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
          if (event.key !== 'Escape' && !(event.key === 'Enter' && modified)) return;
          event.preventDefault();
          void host
            .queuedAction(event.key === 'Escape' ? 'queued:cancel' : 'queued:save', turn.id)
            .catch((error) => host.reportError(error));
        }}
      />
      <div className="queued-edit-actions">
        <button
          type="button"
          className="quiet small"
          data-testid="queued:cancel"
          data-id={turn.id}
          disabled={disabled}
          onClick={() => void host.queuedAction('queued:cancel', turn.id)}
        >
          <span>{tr('common.cancel')}</span>
        </button>
        <button
          type="button"
          className="primary small"
          data-testid="queued:save"
          data-id={turn.id}
          disabled={disabled || !value.trim()}
          onClick={() => void host.queuedAction('queued:save', turn.id)}
        >
          <span>{tr('common.save')}</span>
        </button>
      </div>
    </li>
  );
}

function PendingMessage({ message }: { message: any }) {
  return (
    <div className="message user" data-message-id={`pending-${message.id}`}>
      <div className="user-message">
        {message.text}
        {message.screen ? (
          <div className="context-image">
            <img src={imageURL(message.screen)} alt={tr('desktop.attachedScreen')} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AppExperience({ task, snapshot }: { task: any; snapshot: any }) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const activity = task.appExperience;
  if (!activity) return null;
  const record = task.appExperienceRecord;
  const sourceId = activity.sourceTaskId;
  const change = async (action: 'disable' | 'enable' | 'forget') => {
    if (
      action === 'forget' &&
      !(await host.confirm(
        tr('desktop.experienceForget'),
        tr('desktop.experienceForgetDetail', { p0: record.title }),
        tr('common.delete'),
        true,
      ))
    )
      return;
    setBusy(true);
    try {
      await host.invoke('appExperience.manage', { id: record.id, action });
      await host.refresh();
    } catch (error) {
      host.reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const heading =
    activity.status === 'learned'
      ? 'desktop.experienceLearned'
      : activity.status === 'reused'
        ? 'desktop.experienceReused'
        : 'desktop.experienceFallback';
  return (
    <details className="steps" data-detail={`experience-${task.id}`} data-testid="app-experience">
      <summary>
        <Icon name="history" />
        <span>{tr(heading, { p0: activity.title })}</span>
        <Icon name="chevron" />
      </summary>
      <div className="step-list">
        <p className="muted">
          {activity.packageName} · {tr('desktop.experienceVerified', { p0: time(activity.verifiedAt) })}
          {!record
            ? ` · ${tr('desktop.experienceRemoved')}`
            : !record.enabled
              ? ` · ${tr('desktop.experienceDisabled')}`
              : ''}
        </p>
        <div className="actions wrap">
          {sourceId !== task.id && snapshot.tasks.some((row: any) => row.id === sourceId) ? (
            <button
              type="button"
              className="quiet small"
              onClick={() => void host.openActivityTask(sourceId)}
            >
              {tr('desktop.experienceSource')}
            </button>
          ) : null}
          {record ? (
            <>
              {record.scope === 'shared' ? (
                <button
                  type="button"
                  className="quiet small"
                  disabled={busy}
                  onClick={() =>
                    void host.useExample(
                      tr('desktop.experienceCorrectDraft', {
                        p0: record.packageName,
                        p1: record.title,
                        p2: record.id,
                      }),
                    )
                  }
                >
                  {tr('desktop.experienceCorrect')}
                </button>
              ) : null}
              <button
                type="button"
                className="quiet small"
                disabled={busy}
                onClick={() => void change(record.enabled ? 'disable' : 'enable')}
              >
                {tr(record.enabled ? 'desktop.experienceDisable' : 'desktop.experienceEnable')}
              </button>
              <button
                type="button"
                className="quiet small"
                disabled={busy}
                onClick={() => void change('forget')}
              >
                {tr('common.delete')}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </details>
  );
}

function TaskReceipt({ receipt, id }: { receipt: any; id: string }) {
  if (receipt?.hidden) return null;
  const text = receipt?.reply?.text;
  if (!text) return null;
  return (
    <article className="message task-receipt" data-message-id={id}>
      <p className="muted" role="status">
        {String(text)
          .split('\n')
          .map((line: string, index: number) => (
            <span key={index}>
              {index ? <br /> : null}
              {line}
            </span>
          ))}
      </p>
    </article>
  );
}

function Attachments({ task, output = false }: { task: any; output?: boolean }) {
  const host = useHost();
  const files = output ? task.outputFiles || [] : [...(task.attachments || []), ...(task.mediaFiles || [])];
  if (!files.length) return null;
  return (
    <div className="task-attachments">
      {files.map((file: any) => (
        <button
          type="button"
          className="attachment-chip"
          data-testid="attachmentPreview"
          data-id={task.id}
          data-attachment={file.id}
          key={file.id}
          onClick={() => void host.openAttachment(task.id, file.id)}
        >
          <Icon name={file.kind === 'image' ? 'eye' : 'download'} />
          <span>{file.name}</span>
        </button>
      ))}
    </div>
  );
}

function ContextButton({ screen, taskId, updateId }: { screen: any; taskId: string; updateId?: string }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  return (
    <button
      type="button"
      className="context-image"
      data-testid="viewContext"
      data-id={taskId}
      data-update={updateId}
      aria-label={tr('desktop.viewAttachedScreen')}
      onClick={() => host.viewContext(taskId, updateId)}
    >
      <img src={imageURL(screen)} alt={tr('desktop.phoneScreenAttached')} />
      <span>
        {deviceName(snapshot, screen.serial)} · {time(screen.capturedAt)}
      </span>
    </button>
  );
}

function AppSetup({ task, snapshot, store }: { task: any; snapshot: any; store: any }) {
  const host = useHost();
  const { installation, uninstallation, permissions } = task.appSetup || {};
  if (!installation && !uninstallation && !permissions) return null;
  const installStatus: Record<string, string> = {
    installed: tr('desktop.installed'),
    already_installed: tr('desktop.alreadyInstalled'),
    unverified: tr('desktop.installationUnverified'),
    declined: tr('desktop.installationCanceled'),
    failed: tr('desktop.installationFailed'),
  };
  const permissionStatus: Record<string, string> = {
    granted: tr('desktop.granted'),
    one_time: tr('desktop.allowedTime'),
    not_granted: tr('desktop.notAuthorized'),
    unknown: tr('desktop.unverified'),
  };
  const current = currentConversationTask(snapshot.tasks, store.currentId);
  const canReview =
    ended(task) &&
    !!snapshot.skills?.items?.find(
      (item: any) => item.builtin && item.slug === 'install-app' && item.enabled,
    ) &&
    !waitingInput(snapshot, current) &&
    !canSteer(snapshot, current) &&
    !handingOff(snapshot, current) &&
    !store.sending;
  return (
    <details className="steps" data-detail={`app-setup-${task.id}`}>
      <summary>
        <Icon name="shield" />
        <span>
          {tr('desktop.installationPermissions')}
          {installation ? ' · ' + (installStatus[installation.status] || '') : ''}
        </span>
        <Icon name="chevron" />
      </summary>
      <div className="step-list">
        {installation ? (
          <p>
            {installation.name || installation.packageName || ''}{' '}
            {installation.versionName || installation.versionCode || ''}
          </p>
        ) : null}
        {uninstallation ? (
          <p>
            {uninstallation.name || uninstallation.packageName} ·{' '}
            {uninstallation.status === 'uninstalled' ? tr('desktop.uninstalled') : tr('desktop.unverified')}
          </p>
        ) : null}
        {permissions?.permissions?.length ? (
          <dl className="facts">
            {permissions.permissions.map((item: any) => {
              const canSet =
                canReview &&
                item.requested &&
                ((item.kind === 'runtime' && item.state === 'not_granted') || item.kind === 'special');
              return (
                <div key={item.name} style={{ display: 'contents' }}>
                  <dt title={item.name}>{item.label || item.name}</dt>
                  <dd>
                    {permissionStatus[item.state] || tr('desktop.unverified')}{' '}
                    {canSet ? (
                      <button
                        type="button"
                        className="quiet small"
                        data-testid="reviewAppPermission"
                        data-permission={item.name}
                        onClick={() => void host.reviewAppPermission(task.id, item.name)}
                      >
                        <span>{tr('desktop.setPermission')}</span>
                      </button>
                    ) : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : null}
      </div>
    </details>
  );
}

function AnswerBody({ text }: { text: string }) {
  return (
    <div className="answer-body">
      {formatAnswerBlocks(text).map(({ type, html }, index) => (
        <div
          key={index}
          className={type === 'table' ? 'answer-table' : undefined}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ))}
    </div>
  );
}

function TranscriptTurn({ task, snapshot, store }: { task: any; snapshot: any; store: any }) {
  const host = useHost();
  const waiting = !ended(task);
  const stopping = task.status === 'stopping' || store.turnControls.get(task.id) === 'stop';
  const failure = task.status === 'canceled' ? '' : task.error;
  const answer = task.replyPreview?.trim() ? task.replyPreview : task.result;
  const current = currentConversationTask(snapshot.tasks, store.currentId);
  const needsAnswer =
    waiting &&
    !stopping &&
    (['waiting_input', 'waiting_human', 'waiting_confirmation'].includes(task.status) ||
      task.waitingForUnlock) &&
    !!task.question;
  const manual = snapshot.manual && activeTask(snapshot)?.id === task.id;
  const confirmationPhone =
    task.status === 'waiting_confirmation'
      ? task.confirmationDevice
        ? deviceName(snapshot, task.confirmationDevice)
        : taskPhones(snapshot, task)
      : '';
  const connectionNeeded = task.status === 'waiting_device' && !onlinePhones(snapshot).length;
  const connectionHelp = snapshot.devices?.some((phone: any) => phone.state === 'unauthorized')
    ? tr('desktop.unlockPhoneTap')
    : snapshot.devices?.some((phone: any) => phone.state === 'device')
      ? tr('desktop.openManagePhones')
      : tr('desktop.plugDataCable');
  const working = ['starting', 'selecting_devices', 'running'].includes(task.status) && !manual && !stopping;
  const waitText =
    task.status === 'canceled'
      ? tr('common.stopped')
      : stopping
        ? tr('common.stopping')
        : task.status === 'queued'
          ? tr('desktop.waiting2')
          : waiting && !working && !needsAnswer && !manual && !connectionNeeded
            ? statusLabel(task.status)
            : '';
  const outgoing = store.sending && store.sending.sessionId === store.composerSession ? store.sending : null;
  const pendingUpdate =
    outgoing &&
    outgoing.turnId === task.id &&
    !task.updates?.some((update: any) => update.requestId === outgoing.id) ? (
      <PendingMessage message={outgoing} />
    ) : null;
  const questionActions = task.waitingForUnlock ? (
    <button
      type="button"
      className="primary small"
      data-testid="manageDevice"
      data-serial={task.waitingForUnlock}
      onClick={() => host.manageDevice(task.waitingForUnlock)}
    >
      <span>{tr('desktop.setScreenLock')}</span>
    </button>
  ) : task.status === 'waiting_confirmation' ? (
    <>
      <button
        type="button"
        className="primary small"
        data-testid="confirmYes"
        data-confirmation={task.phoneNetworkRequest?.id || task.appInstallConfirmation?.id || ''}
        onClick={() =>
          void host.confirmTask(
            task.id,
            true,
            task.phoneNetworkRequest?.id || task.appInstallConfirmation?.id || '',
          )
        }
      >
        <Icon name="check" />
        <span>
          {task.phoneNetworkRequest
            ? tr('common.enableNetworkSharing')
            : task.appInstallConfirmation
              ? tr('desktop.confirmInstall')
              : tr('desktop.allowOnce')}
        </span>
      </button>
      <button
        type="button"
        className="small"
        data-testid="confirmNo"
        data-confirmation={task.phoneNetworkRequest?.id || task.appInstallConfirmation?.id || ''}
        onClick={() =>
          void host.confirmTask(
            task.id,
            false,
            task.phoneNetworkRequest?.id || task.appInstallConfirmation?.id || '',
          )
        }
      >
        <Icon name="close" />
        <span>
          {task.phoneNetworkRequest
            ? tr('common.notNow')
            : task.appInstallConfirmation
              ? tr('common.cancel')
              : tr('desktop.deny')}
        </span>
      </button>
    </>
  ) : task.status === 'waiting_human' && !manual && !store.phoneOpen ? (
    <button type="button" className="small" data-testid="takeover" onClick={() => void host.takeover(false)}>
      <Icon name="hand" />
      <span>{tr('desktop.controlPhoneMyself')}</span>
    </button>
  ) : null;
  const actions = waiting ? null : (
    <div className="result-actions">
      {task.result ? (
        <IconButton
          action="copyResult"
          label={tr('desktop.copyResult')}
          icon="copy"
          onClick={() => void host.copyResult(task.id)}
        />
      ) : null}
      {['canceled', 'failed', 'interrupted'].includes(task.status) ? (
        <IconButton
          action="retry"
          label={tr('desktop.editResend')}
          icon="refresh"
          onClick={() => void host.retryTask(task.id)}
        />
      ) : null}
      <details className="menu reply-menu" data-detail={`reply-menu-${task.id}`}>
        <summary aria-label={tr('desktop.messageActions2')} title={tr('desktop.messageActions2')}>
          <Icon name="more" />
        </summary>
        <div className="menu-content">
          <button type="button" data-testid="export" onClick={() => host.openExport(task.id)}>
            <Icon name="download" />
            <span>{tr('desktop.exportExchange')}</span>
          </button>
        </div>
      </details>
      {task.source && task.source !== 'desktop' && deliveryLabel(snapshot, task) ? (
        <button
          type="button"
          className="quiet small"
          data-testid="delivery"
          onClick={() => host.openDelivery(task.id)}
        >
          <Icon name="chat" />
          <span>{deliveryLabel(snapshot, task)}</span>
        </button>
      ) : null}
    </div>
  );
  const steps = task.steps || [];
  const screenshots = task.screenshots || [];
  const updates = task.updates || [];
  const progress = (
    <details className="steps" data-detail={`steps-${task.id}`}>
      <summary>
        <Icon name="history" />
        <span>
          {tr('desktop.viewActivity', {
            p0: steps.length ? tr('desktop.steps', { p0: steps.length }) : '',
          })}
        </span>
        <Icon name="chevron" />
      </summary>
      <div className="step-list">
        {steps.length ? (
          steps.map((step: any, index: number) => (
            <div className="step" key={index}>
              <div className="step-head">
                <span className={`status-dot ${step.status}`} />
                <span>{toolLabel(step.name)}</span>
                <time>{time(step.time)}</time>
              </div>
              {step.summary ? (
                <details>
                  <summary>{tr('desktop.viewDetails')}</summary>
                  <pre>{step.summary}</pre>
                </details>
              ) : null}
            </div>
          ))
        ) : (
          <p className="muted">{tr('desktop.stepsYet')}</p>
        )}
      </div>
    </details>
  );
  return (
    <>
      <div className="message user" data-message-id={`user-${task.id}`}>
        <div className="user-message">
          {task.prompt}
          {task.contextScreen ? <ContextButton screen={task.contextScreen} taskId={task.id} /> : null}
          <Attachments task={task} />
        </div>
      </div>
      <TaskReceipt receipt={task.receipt} id={`receipt-${task.id}`} />
      {updates.map((update: any) => (
        <div className="message user" data-message-id={`update-${task.id}-${update.id}`} key={update.id}>
          <div className="user-message">
            {['unknown', 'rejected', 'read', 'sending'].includes(update.status) ? (
              <div className="update-meta">
                {update.status === 'unknown'
                  ? tr('desktop.sendingStatusUncertain')
                  : update.status === 'rejected'
                    ? tr('desktop.updateWasntSent')
                    : update.status === 'sending'
                      ? tr('common.sending')
                      : tr('desktop.readAssistant')}
              </div>
            ) : null}
            {update.text}
            {update.contextScreen ? (
              <ContextButton screen={update.contextScreen} taskId={task.id} updateId={update.id} />
            ) : null}
          </div>
        </div>
      ))}
      {updates.map((update: any) => (
        <TaskReceipt
          receipt={update.receipt}
          id={`receipt-${task.id}-${update.id}`}
          key={`receipt-${update.id}`}
        />
      ))}
      {pendingUpdate}
      <article
        className="message assistant"
        data-message-id={`assistant-${task.id}`}
        aria-label={tr('desktop.assistantReply')}
        data-task={task.id}
      >
        {task.source && task.source !== 'desktop' ? (
          <div className="assistant-label">
            <span className="source-label">{tr('desktop.from', { p0: sourceLabel(snapshot, task) })}</span>
          </div>
        ) : null}
        {answer ? (
          <AnswerBody text={answer} />
        ) : working ? (
          <ReplyLoading label={tr('desktop.waitingReply')} />
        ) : null}
        {connectionNeeded ? (
          <section className="question">
            <p>{connectionHelp}</p>
            <div className="actions">
              {snapshot.devices?.some((phone: any) => phone.state === 'device') ? (
                <button
                  type="button"
                  className="primary small"
                  data-testid="nav:devices"
                  onClick={() => void host.navigate('devices')}
                >
                  <Icon name="devices" />
                  <span>{tr('desktop.viewPhoneList')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="primary small"
                  data-testid="connectPhone"
                  onClick={() => host.openConnection('usb')}
                >
                  <Icon name="plus" />
                  <span>{tr('common.connectPhone')}</span>
                </button>
              )}
            </div>
          </section>
        ) : null}
        {needsAnswer || (manual && !store.phoneOpen && !stopping) ? (
          <section className="question">
            {task.status === 'waiting_human' ? <strong>{tr('desktop.taskWaitingForHelp')}</strong> : null}
            {task.status === 'waiting_confirmation' ? (
              <>
                <strong>{tr('desktop.actionAwaitingConfirmation')}</strong>
                {confirmationPhone ? (
                  <p className="muted">{tr('common.phone2', { p0: confirmationPhone })}</p>
                ) : null}
              </>
            ) : null}
            {task.question ? (
              <p id={`question-${task.id}`}>{task.question}</p>
            ) : (
              <p>{tr('desktop.controllingPhone')}</p>
            )}
            {task.intervention?.status === 'waiting' && task.intervention.notification !== 'local' ? (
              <p className="muted" role="status">
                {tr(
                  ['unknown', 'failed'].includes(task.intervention.notification)
                    ? 'desktop.helpDeliveryUnknown'
                    : ['pending', 'sending'].includes(task.intervention.notification)
                      ? 'desktop.helpSending'
                      : 'desktop.helpSent',
                )}
                {task.intervention.link !== 'none'
                  ? ' · ' +
                    tr(
                      task.intervention.link === 'preparing'
                        ? 'desktop.helpLinkPreparing'
                        : task.intervention.link === 'sent'
                          ? 'desktop.helpLinkSent'
                          : task.intervention.link === 'expired'
                            ? 'desktop.helpLinkExpired'
                            : 'desktop.helpLinkFailed',
                    )
                  : ''}
              </p>
            ) : null}
            {task.intervention && ['failed', 'unavailable', 'expired'].includes(task.intervention.link) ? (
              <button
                type="button"
                className="small"
                data-testid="resendHelpLink"
                data-id={task.id}
                data-intervention={task.intervention.id}
                onClick={() => void host.resendHelpLink(task.id, task.intervention.id)}
              >
                <Icon name="refresh" />
                <span>{tr('desktop.resendHelpLink')}</span>
              </button>
            ) : null}
            {task.appInstallConfirmation ? (
              <>
                <p>
                  {task.appInstallConfirmation.fileName} · {task.appInstallConfirmation.packageName} ·{' '}
                  {task.appInstallConfirmation.versionName || task.appInstallConfirmation.versionCode}
                </p>
                {task.appInstallConfirmation.origin ? (
                  <p className="mono">{task.appInstallConfirmation.origin}</p>
                ) : null}
                <details>
                  <summary>{tr('desktop.viewApkVerification')}</summary>
                  <p className="mono">
                    {tr('desktop.fileSha256')}
                    <br />
                    {task.appInstallConfirmation.sha256}
                  </p>
                  <p className="mono">
                    {tr('desktop.signingCertificateSha')}
                    <br />
                    {(task.appInstallConfirmation.signers || []).join('\n')}
                  </p>
                </details>
              </>
            ) : null}
            {questionActions ? <div className="actions wrap">{questionActions}</div> : null}
          </section>
        ) : null}
        {waitText ? (
          <p className="muted task-wait" role="status">
            {waitText}
          </p>
        ) : null}
        {failure ? (
          <div className="reply-problem">
            <p>{problemMessage(failure, 'task' as ProblemArea, task.actionCount > 0)}</p>
            <FaultDetails error={failure} id={`task-error-${task.id}`} />
          </div>
        ) : null}
        {task.continuationError ? (
          <div className="reply-problem" role="status">
            <p>
              {tr(
                task.continuationRecovery === 'interrupted'
                  ? 'host.continuationInterrupted'
                  : 'host.continuationPending',
              )}
            </p>
            <FaultDetails error={task.continuationError} id={`continuation-error-${task.id}`} />
          </div>
        ) : null}
        {screenshots.length ? (
          <details className="evidence" data-detail={`evidence-${task.id}`}>
            <summary>
              <Icon name="eye" />
              <span>{tr('desktop.screenshots', { p0: screenshots.length })}</span>
              <Icon name="chevron" />
            </summary>
            <div className="filmstrip">
              {screenshots.slice(-4).map((screen: any, index: number) => (
                <button
                  type="button"
                  data-testid="image"
                  data-index={Math.max(0, screenshots.length - 4) + index}
                  aria-label={tr('desktop.viewScreenshot', { p0: time(screen.capturedAt) })}
                  key={screen.capturedAt || index}
                  onClick={() => host.openScreenshot(task.id, Math.max(0, screenshots.length - 4) + index)}
                >
                  <img src={imageURL(screen)} alt={tr('desktop.phoneScreenshot', { p0: task.title })} />
                  <span>{time(screen.capturedAt)}</span>
                </button>
              ))}
            </div>
          </details>
        ) : null}
        {task.expiredScreenshots ? <p className="muted">{tr('desktop.historyScreenshotsRemoved')}</p> : null}
        <AppSetup task={task} snapshot={snapshot} store={store} />
        <AppExperience task={task} snapshot={snapshot} />
        {steps.length ? progress : null}
        <Attachments task={task} output />
        {actions}
      </article>
    </>
  );
}

const toolLabels: Record<string, string> = {
  select_phones: 'common.choosePhone',
  request_input: 'desktop.needsConfirmation',
  skill_read: 'desktop.readSkill',
  request_takeover: 'desktop.waitManualControl',
  request_confirmation: 'desktop.requestActionApproval',
  mobile_list_elements_on_screen: 'desktop.inspectScreen',
  mobile_take_screenshot: 'desktop.viewPhoneScreen',
  mobile_click_on_screen_at_coordinates: 'desktop.tapTarget',
  mobile_swipe_on_screen: 'desktop.swipeScreen',
  mobile_launch_app: 'desktop.openApp',
  mobile_install_local_apk: 'desktop.installApk',
  mobile_install_play_app: 'desktop.installGooglePlay',
  mobile_read_app_permissions: 'desktop.readAppPermissions',
  mobile_review_app_permission: 'desktop.reviewAppPermissions',
  mobile_type_keys: 'desktop.enterText',
  mobile_press_button: 'desktop.phoneNavigation',
  mobile_get_screen_size: 'desktop.readScreenSize',
  mobile_list_apps: 'desktop.readAppList',
  mobile_open_url: 'desktop.openLink',
  mobile_get_foreground_app: 'desktop.checkCurrentApp',
  mobile_get_orientation: 'desktop.checkOrientation',
  mobile_list_available_devices: 'desktop.checkPhoneConnection',
  mobile_double_tap_on_screen: 'desktop.doubleTapTarget',
  mobile_long_press_on_screen_at_coordinates: 'desktop.longPressTarget',
};

function toolLabel(name: string) {
  const key = toolLabels[name];
  return key ? tr(key) : tr('desktop.phoneAction');
}

function Composer({
  snapshot,
  store,
  task,
  reply,
  steering,
  pending,
  handoff,
  model,
  messagesRef,
  setLatestHidden,
}: {
  snapshot: any;
  store: any;
  task: any;
  reply: any;
  steering: boolean;
  pending: any;
  handoff: boolean;
  model: any;
  messagesRef: RefObject<HTMLDivElement | null>;
  setLatestHidden: (hidden: boolean) => void;
}) {
  const host = useHost();
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const queued = queuedFollowUps(snapshot, task, store);
  const current = task;
  const draft = store.draft;
  const sessionId = store.composerSession;
  const apk = apkForDraft(snapshot, sessionId);
  const attachedScreen = store.attachedScreen;
  const attachmentExpired = attachedScreen?.expired === true;
  const canAttachApk = !pending && !steering && !reply && !handoff;
  const canChooseApk =
    canAttachApk &&
    !!snapshot.skills?.items?.find(
      (item: any) => item.builtin && item.slug === 'install-app' && item.enabled,
    );
  const modelUnavailable = !model;
  const note = modelUnavailable
    ? 'chooseModelPhone'
    : attachedScreen && model?.vision === false
      ? 'removeAttachedScreen'
      : '';
  const failed = [...store.failedSends.values()].filter(
    (message: any) =>
      message.sessionId === sessionId && message.id !== store.sending?.id && draft.trim() !== message.text,
  );
  const stopTurn =
    reply ||
    (task && !ended(task)
      ? task
      : pending && !pending.turnId
        ? { id: pending.id, status: 'submitting' }
        : null);
  const resumeVisible = handoff && !pending && !draft.trim() && !store.composing;
  const sendHidden =
    resumeVisible ||
    (!!stopTurn && (!!pending || (!draft.trim() && !store.composing) || current?.status === 'stopping'));
  const sendDisabled = sendBlocked(snapshot, current, reply, steering, store);
  const selection = () => {
    const editor = draftRef.current;
    return editor
      ? ([editor.selectionStart, editor.selectionEnd, editor.selectionDirection] as [
          number,
          number,
          'forward' | 'backward' | 'none' | null,
        ])
      : undefined;
  };
  useLayoutEffect(() => {
    const editor = draftRef.current;
    if (!editor) return;
    if (!store.composing && editor.value !== draft) editor.value = draft;
    editor.style.height = 'auto';
    editor.style.height = `${Math.min(120, Math.max(40, editor.scrollHeight))}px`;
  }, [draft, sessionId, store.composing]);
  return (
    <div className="composer-wrap">
      {task || pending ? (
        <button
          type="button"
          className="jump-latest"
          data-testid="latest"
          aria-label={tr('desktop.jumpLatestMessage')}
          title={tr('desktop.jumpLatestMessage')}
          hidden={store.latestHidden}
          onClick={() => {
            const messages = messagesRef.current;
            if (!messages) return;
            messages.scrollTop = messages.scrollHeight;
            messages.focus({ preventScroll: true });
            readingPositions.set(sessionId || '', {
              top: messages.scrollTop,
              follow: true,
            });
            setLatestHidden(true);
          }}
        >
          <Icon name="down" />
        </button>
      ) : null}
      {queued.length || failed.length ? (
        <ul
          className="composer-queue"
          data-scroll="queued-messages"
          aria-label={tr('desktop.queuedMessages')}
        >
          {queued.map((turn: any, index: number) => {
            const known = snapshot.tasks.some((entry: any) => entry.id === turn.id);
            const disabled =
              store.queuedBusy.has(turn.id) ||
              store.turnControls.has(turn.id) ||
              snapshot.hostDisconnected ||
              !known;
            const editing = turn.queueEditing || store.queuedEdits.has(turn.id);
            const editable = !disabled && !turn.scheduled;
            const steer = !disabled && canSteer(snapshot, current, 'steer') && !turn.apk && !turn.scheduled;
            if (editing) return <QueuedEditor turn={turn} disabled={disabled} key={turn.id} />;
            return (
              <li className="queued-message" data-queued-id={turn.id} key={turn.id}>
                <p className="queued-message-text" title={turn.prompt}>
                  {turn.prompt}
                </p>
                <div className="queued-message-actions">
                  <button
                    type="button"
                    className="queued-steer"
                    data-testid="queued:steer"
                    data-id={turn.id}
                    title={tr('desktop.steerCurrentTask')}
                    disabled={!steer}
                    onClick={() => void host.queuedAction('queued:steer', turn.id)}
                  >
                    <Icon name="steer" />
                    <span>{tr('desktop.steer')}</span>
                  </button>
                  <IconButton
                    action="queued:remove"
                    label={tr('desktop.deleteQueuedMessage')}
                    icon="trash"
                    disabled={disabled}
                    onClick={() => void host.queuedAction('queued:remove', turn.id)}
                    attrs={{ 'data-id': turn.id }}
                  />
                  <details className="menu queued-menu" data-detail={`queued-menu-${turn.id}`}>
                    <summary
                      aria-label={tr('desktop.messageActions')}
                      aria-disabled={disabled ? 'true' : undefined}
                      tabIndex={disabled ? -1 : undefined}
                    >
                      <Icon name="more" />
                    </summary>
                    <div className="menu-content">
                      <button
                        type="button"
                        data-testid="queued:edit"
                        data-id={turn.id}
                        disabled={!editable}
                        onClick={() => void host.queuedAction('queued:edit', turn.id)}
                      >
                        <Icon name="edit" />
                        <span>{tr('common.edit')}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="queued:up"
                        data-id={turn.id}
                        disabled={disabled || index === 0}
                        onClick={() => void host.queuedAction('queued:up', turn.id)}
                      >
                        <Icon name="up" />
                        <span>{tr('desktop.moveUp')}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="queued:down"
                        data-id={turn.id}
                        disabled={disabled || index === queued.length - 1}
                        onClick={() => void host.queuedAction('queued:down', turn.id)}
                      >
                        <Icon name="down" />
                        <span>{tr('desktop.moveDown')}</span>
                      </button>
                    </div>
                  </details>
                </div>
              </li>
            );
          })}
          {failed.map((message: any) => (
            <li
              className="queued-message queued-message-failed"
              data-failed-message={message.id}
              key={message.id}
            >
              <div className="queued-message-text">
                <span className="queued-message-status">{tr('desktop.sendingStatusUncertain')}</span>
                {message.text}
              </div>
              <div className="queued-message-actions">
                <IconButton
                  action="failed:copy"
                  label={tr('desktop.copy')}
                  icon="copy"
                  onClick={() => void host.copyFailed(message.id)}
                  attrs={{ 'data-id': message.id }}
                />
                <IconButton
                  action="failed:remove"
                  label={tr('desktop.cancel')}
                  icon="trash"
                  onClick={() => host.removeFailed(message.id)}
                  attrs={{ 'data-id': message.id }}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="composer">
        {!pending && !steering && !reply
          ? skillChip(snapshot, store.skillSelection, () => void host.selectSkill({ mode: 'auto' }, false))
          : null}
        {apk ? (
          <div className="attachment-row">
            <span className="attachment-chip">
              <Icon name="apps" />
              <span>{apk.name}</span>
            </span>
            <IconButton
              action="removeApk"
              label={tr('desktop.removeApk')}
              icon="close"
              onClick={() => void host.removeApk()}
            />
          </div>
        ) : null}
        {pending ? null : attachmentExpired ? (
          <div className="attachment-row wrap">
            <span className="muted" id="expired-attachment">
              {tr('desktop.imageExpired')}
            </span>
            {model?.vision !== false ? (
              <button
                type="button"
                className="quiet small"
                data-testid="attachScreen"
                onClick={() => void host.attachScreen()}
              >
                <Icon name="refresh" />
                <span>{tr('desktop.captureAgain')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="quiet small"
              data-testid="removeAttachment"
              onClick={() => void host.removeAttachment()}
            >
              <Icon name="close" />
              <span>{tr('desktop.removeScreen')}</span>
            </button>
          </div>
        ) : attachedScreen ? (
          <div className="attachment-row">
            <button
              type="button"
              className="attachment-chip"
              data-testid="previewAttachment"
              onClick={() => host.previewAttachment()}
            >
              <img src={imageURL(attachedScreen)} alt={tr('desktop.attachedScreen')} />
              <span>{tr('desktop.screen', { p0: deviceName(snapshot, attachedScreen.serial) })}</span>
            </button>
            <IconButton
              action="removeAttachment"
              label={tr('desktop.removeScreen')}
              icon="close"
              onClick={() => void host.removeAttachment()}
            />
          </div>
        ) : null}
        <textarea
          id="draft"
          key={sessionId}
          ref={draftRef}
          defaultValue={draft}
          aria-label={reply ? tr('desktop.yourAnswer') : tr('desktop.message2')}
          aria-describedby={`draft-limit${attachmentExpired && !pending ? ' expired-attachment' : ''}${note ? ' composer-reason' : ''}${reply ? ` question-${reply.id}` : ''}`}
          placeholder={
            pending && !task
              ? tr('common.sending')
              : reply
                ? tr('desktop.typeAnswer')
                : task
                  ? tr('desktop.continueConversation')
                  : tr('desktop.describeWantPhone')
          }
          rows={1}
          readOnly={!!pending && !task}
          onChange={(event) => {
            if ((event.nativeEvent as InputEvent).isComposing) return;
            host.updateDraft(event.currentTarget.value);
          }}
          onCompositionStart={(event) => host.beginDraftComposition(event.currentTarget)}
          onCompositionEnd={(event) => host.endDraftComposition(event.currentTarget.value)}
          onKeyDown={(event) => {
            const editor = event.currentTarget;
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
            const mac = host.platform === 'darwin';
            const modified = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
            if (event.shiftKey && modified && !event.altKey && canSteer(snapshot, current, 'steer')) {
              event.preventDefault();
              if (!event.repeat)
                void host
                  .sendMessage({ alternate: true, selection: selection() })
                  .catch((error) => host.reportError(error, 'send'));
              return;
            }
            if (event.shiftKey || event.altKey) return;
            const mode = snapshot.settings?.sendMode;
            const plain =
              !event.metaKey &&
              !event.ctrlKey &&
              mode !== 'modifier' &&
              (mode !== 'multiline' || !draft.includes('\n'));
            if (modified || plain) {
              event.preventDefault();
              if (!event.repeat)
                void host
                  .sendMessage({ alternate: false, selection: selection() })
                  .catch((error) => host.reportError(error, 'send'));
            }
          }}
        />
        <div className="composer-bottom">
          <div className="composer-options">
            {!pending && !attachmentExpired && model && model.vision !== false ? (
              <IconButton
                action="attachScreen"
                label={tr('desktop.useCurrentPhone')}
                icon="plus"
                onClick={() => void host.attachScreen()}
              />
            ) : null}
            {!pending && !steering && !reply && snapshot.skills?.items?.some((item: any) => item.enabled) ? (
              <IconButton
                action="skill:picker"
                label={tr('common.chooseWorkflow')}
                icon="book"
                onClick={() => useUiStore.getState().setUi({ skillPicker: true })}
              />
            ) : null}
            {canChooseApk ? (
              <IconButton
                action="chooseApk"
                label={tr('desktop.chooseApk')}
                icon="download"
                onClick={() => void host.chooseApk()}
              />
            ) : null}
          </div>
          <div className="composer-actions">
            {stopTurn ? <StopButton task={stopTurn} manual={!!snapshot.manual} /> : null}
            <button
              type="button"
              id="send-task"
              className="send-button"
              data-testid="send"
              aria-label={reply ? tr('desktop.sendAnswer') : tr('desktop.sendMessage')}
              title={sendShortcutHint(snapshot, current, store, host.platform)}
              hidden={sendHidden}
              disabled={sendDisabled}
              onClick={() =>
                void host
                  .sendMessage({ alternate: false, selection: selection() })
                  .catch((error) => host.reportError(error, 'send'))
              }
            >
              <Icon name="send" />
            </button>
            {handoff ? (
              <ContinueButton
                task={task}
                className="primary small composer-continue"
                hidden={!resumeVisible}
              />
            ) : null}
          </div>
        </div>
      </div>
      <div className="composer-note" hidden={!note}>
        <span>
          <span id="draft-limit" className="draft-limit" role="status" hidden />
          <span className="composer-reason" id="composer-reason">
            {note === 'chooseModelPhone' ? (
              <button
                type="button"
                className="link"
                data-testid="settings:models"
                onClick={() => void host.navigate('settings', 'models')}
              >
                <span>{tr('desktop.chooseModelPhone')}</span>
              </button>
            ) : note === 'removeAttachedScreen' ? (
              tr('desktop.removeAttachedScreen')
            ) : null}
          </span>
        </span>
        <span id="draft-count" hidden />
      </div>
    </div>
  );
}

export function WorkbenchPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const currentId = useWorkbenchStore((state) => state.currentId);
  const draft = useWorkbenchStore((state) => state.draft);
  const skillSelection = useWorkbenchStore((state) => state.skillSelection);
  const attachedScreen = useWorkbenchStore((state) => state.attachedScreen);
  const sending = useWorkbenchStore((state) => state.sending);
  const composerSession = useWorkbenchStore((state) => state.composerSession);
  const phoneOpen = useWorkbenchStore((state) => state.phoneOpen);
  const modelChecking = useWorkbenchStore((state) => state.modelChecking);
  const failedSends = useWorkbenchStore((state) => state.failedSends);
  const queuedEdits = useWorkbenchStore((state) => state.queuedEdits);
  const queuedBusy = useWorkbenchStore((state) => state.queuedBusy);
  const turnControls = useWorkbenchStore((state) => state.turnControls);
  const composing = useWorkbenchStore((state) => state.composing);
  const latestHidden = useWorkbenchStore((state) => state.latestHidden);
  const setLatestHidden = useWorkbenchStore((state) => state.setLatestHidden);
  const messagesRef = useRef<HTMLDivElement>(null);
  const store = {
    currentId,
    draft,
    skillSelection: availableDraftSkill(snapshot, skillSelection),
    attachedScreen,
    sending,
    composerSession,
    phoneOpen,
    modelChecking,
    failedSends,
    queuedEdits,
    queuedBusy,
    turnControls,
    composing,
    latestHidden,
  };
  if (!snapshot) return null;
  const current = currentConversationTask(snapshot.tasks, currentId);
  const pending = sending && sending.sessionId === composerSession ? sending : null;
  const reply = waitingInput(snapshot, current);
  const steering = canSteer(snapshot, current);
  const model = composerModel(snapshot, current, reply);
  const selected = snapshot.models?.find((entry: any) => entry.id === snapshot.selectedModel) || null;
  const handoff = handingOff(snapshot, current);
  const hasTranscript = !!current || !!pending;
  const conversationKey = conversationId(current) || '';
  const turns = conversationTurns(snapshot.tasks, current);
  const visibleTurns = turns.filter(
    (turn) => !queuedFollowUps(snapshot, current, store).some((entry: any) => entry.id === turn.id),
  );
  const pendingEntry =
    pending && !pending.turnId && !snapshot.tasks.some((turn: any) => turn.id === pending.id)
      ? pending
      : null;

  useLayoutEffect(() => {
    const messages = messagesRef.current;
    if (!messages) return;
    const saved = readingPositions.get(conversationKey);
    if (saved && !saved.follow) messages.scrollTop = saved.top;
    else messages.scrollTop = messages.scrollHeight;
    readingPositions.set(conversationKey, {
      top: messages.scrollTop,
      follow: nearLatest(messages),
    });
    setLatestHidden(nearLatest(messages));
  }, [conversationKey, snapshot.tasks, pendingEntry?.id, pendingEntry?.text]);

  const scrollHandler = () => {
    const messages = messagesRef.current;
    if (!messages) return;
    readingPositions.set(conversationKey, {
      top: messages.scrollTop,
      follow: nearLatest(messages),
    });
    setLatestHidden(nearLatest(messages));
  };

  return (
    <div className={`workspace${phoneOpen ? ' with-phone' : ''}`}>
      <section
        className={`conversation${hasTranscript ? '' : ' is-empty'}`}
        aria-label={tr('desktop.conversation2')}
      >
        {hasTranscript ? (
          <>
            <div
              className="messages"
              data-conversation={conversationKey}
              tabIndex={0}
              aria-label={tr('desktop.conversationMessages')}
              ref={messagesRef}
              onScroll={scrollHandler}
            >
              <div className="transcript">
                {visibleTurns.map((turn: any) => (
                  <div data-turn-id={turn.id} key={turn.id}>
                    <TranscriptTurn task={turn} snapshot={snapshot} store={store} />
                  </div>
                ))}
                {pendingEntry ? (
                  <div data-turn-id={pendingEntry.id} key={pendingEntry.id}>
                    <PendingMessage message={pendingEntry} />
                    <article className="message assistant">
                      {turnControls.get(pendingEntry.id) === 'stop' ? (
                        <p className="muted task-wait" role="status">
                          {tr('common.stopping')}
                        </p>
                      ) : (
                        <ReplyLoading label={tr('common.sending')} />
                      )}
                    </article>
                  </div>
                ) : null}
              </div>
            </div>
            <Composer
              snapshot={snapshot}
              store={store}
              task={current}
              reply={reply}
              steering={steering}
              pending={pending}
              handoff={handoff}
              model={model}
              messagesRef={messagesRef}
              setLatestHidden={setLatestHidden}
            />
          </>
        ) : (
          <div className="welcome-layout">
            <div className="welcome">
              <h1>{tr('desktop.whatShouldYour')}</h1>
            </div>
            <Composer
              snapshot={snapshot}
              store={store}
              task={current}
              reply={reply}
              steering={steering}
              pending={pending}
              handoff={handoff}
              model={model}
              messagesRef={messagesRef}
              setLatestHidden={setLatestHidden}
            />
            {(!onlinePhones(snapshot).length && !phoneOpen) || (selected && !selected.lastCheck?.at) ? (
              <div className="readiness actions wrap" aria-label={tr('desktop.connectionStatus')}>
                {!onlinePhones(snapshot).length && !phoneOpen ? (
                  <button
                    type="button"
                    className="quiet small"
                    data-testid="connectPhone"
                    onClick={() => host.openConnection('usb')}
                  >
                    <Icon name="phone" />
                    <span>{tr('common.connectPhone')}</span>
                  </button>
                ) : null}
                {selected && !selected.lastCheck?.at ? (
                  <button
                    type="button"
                    className="quiet small"
                    data-testid="checkReadyModel"
                    title={tr('desktop.modelCheckUsage')}
                    disabled={modelChecking || !!snapshot.hostDisconnected}
                    onClick={() => void host.checkReadyModel()}
                  >
                    <Icon name="refresh" />
                    <span>{modelChecking ? tr('desktop.checkingModel') : tr('desktop.checkModel')}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="suggestions" aria-label={tr('desktop.exampleMessages')}>
              {[
                [tr('desktop.checkSystemVersion'), tr('desktop.openSettingsCheck'), 'phone'],
                [tr('desktop.organizeDos'), tr('desktop.openNotesOrganize'), 'edit'],
                [tr('desktop.findAppsPhone'), tr('desktop.tellMapApps'), 'apps'],
              ].map(([title, prompt, icon]) => (
                <button
                  type="button"
                  className="suggestion"
                  data-testid="example"
                  data-prompt={prompt}
                  key={title}
                  onClick={() => void host.useExample(prompt)}
                >
                  <Icon name={icon} />
                  <span>{title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
      {phoneOpen ? <PhonePanel /> : null}
    </div>
  );
}
