import { useLayoutEffect, useRef } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { currentConversationTask } from '../../../../../packages/shared/src/conversations.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useWorkbenchStore } from '../state/workbench.js';
import { deviceName, ended, taskPhoneIds } from '../lib/helpers.js';
import { time } from '../lib/format.js';
import { Button } from './button.js';
import { Icon } from './icon.js';
import { errorDetail, problemMessage } from '../lib/feedback.js';

function activeTask(snapshot: any) {
  return snapshot?.tasks?.find(
    (task: any) => !ended(task) && !['queued', 'waiting_device'].includes(task.status),
  );
}

function previewPhoneIds(snapshot: any) {
  if (!snapshot) return [];
  const bound = snapshot.manual && activeTask(snapshot) ? taskPhoneIds(activeTask(snapshot)) : null;
  return (snapshot.devices || [])
    .filter((phone: any) => phone.state === 'device' && (!bound || bound.includes(phone.serial)))
    .map((phone: any) => phone.serial);
}

function viewedSerial(snapshot: any, ids = previewPhoneIds(snapshot), preferredSerial?: string | null) {
  const preferred = snapshot?.manual ? snapshot.serial : preferredSerial || snapshot?.serial;
  return ids.includes(preferred) ? preferred : ids[0] || null;
}

const freshFrame = (screen: any) => Date.now() - Date.parse(screen.capturedAt) < 15000;

export function imageURL(screen: any) {
  return screen?.data
    ? `data:${screen.mimeType};base64,${screen.data}`
    : `kaka-image://screen/${screen?.imageId}`;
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

function PhonePageStatus({
  connected,
  paused,
  error,
}: {
  connected: boolean;
  paused: boolean;
  error: string;
}) {
  const host = useHost();
  const title = !connected
    ? tr('desktop.connectPhoneView')
    : error
      ? tr('desktop.phonePreviewUnavailable')
      : paused
        ? tr('desktop.previewPaused')
        : tr('desktop.phoneScreenYet');

  return (
    <div className={`phone-page-status${error ? ' preview-error' : ''}`}>
      <div className="phone-page-status-icon">
        <Icon name="phone" />
      </div>
      <div className="phone-page-status-copy" role={error ? 'alert' : 'status'}>
        <h2>{title}</h2>
        {error ? <p>{problemMessage(error, 'preview')}</p> : null}
      </div>
      {!connected ? (
        <Button
          variant="primary"
          label={tr('common.connectPhone')}
          icon="plus"
          data-testid="connectPhone"
          onClick={() => host.openConnection('usb')}
        />
      ) : error || paused ? (
        <Button
          variant="primary"
          label={tr(error ? 'desktop.tryReconnecting' : 'desktop.resumeUpdates')}
          icon={error ? 'refresh' : 'play'}
          data-testid={error ? 'preview' : 'resumePreview'}
          onClick={() => void host.phoneTogglePreview()}
        />
      ) : null}
      {error ? <FaultDetails error={error} id="preview-error" /> : null}
    </div>
  );
}

function ToolButton({
  action,
  label,
  icon,
  className,
  disabled,
  onClick,
  title,
  attrs,
}: {
  action: string;
  label: string;
  icon: string;
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  attrs?: Record<string, string | number | undefined>;
}) {
  return (
    <button
      type="button"
      className={className || 'icon-button ghost'}
      data-testid={action}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      onClick={onClick}
      {...attrs}
    >
      <Icon name={icon} />
    </button>
  );
}

export function StopButton({
  task,
  className = 'composer-stop',
  manual,
}: {
  task: any;
  className?: string;
  manual: boolean;
}) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const turnControls = useWorkbenchStore((state) => state.turnControls);
  if (!task) return null;
  const stopping = task.status === 'stopping' || turnControls.get(task.id) === 'stop';
  const action = manual && task.id === activeTask(snapshot)?.id ? 'stopManual' : 'stop';
  const label = stopping
    ? tr('common.stopping')
    : ['submitting', 'queued', 'waiting_device'].includes(task.status)
      ? tr('desktop.cancel')
      : tr('common.stop');
  return (
    <button
      type="button"
      className={className}
      data-testid={action}
      data-id={task.id}
      aria-label={label}
      title={label}
      disabled={stopping || turnControls.has(task.id) || !!snapshot?.hostDisconnected}
      onClick={() => void host.stopTurn(task.id, { manual: action === 'stopManual' })}
    >
      <Icon name="stop" />
    </button>
  );
}

export function ContinueButton({
  task,
  className = 'primary small',
  hidden,
}: {
  task: any;
  className?: string;
  hidden?: boolean;
}) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const turnControls = useWorkbenchStore((state) => state.turnControls);
  if (!task) return null;
  const busy = turnControls.get(task.id);
  return (
    <button
      type="button"
      className={className}
      data-testid="continue"
      data-id={task.id}
      data-intervention={task.intervention?.id || ''}
      hidden={hidden}
      disabled={!!busy || task.status === 'stopping' || !!snapshot?.hostDisconnected}
      onClick={() => void host.continueTurn(task.id, task.intervention?.id)}
    >
      <Icon name="play" />
      <span>{busy === 'continue' ? tr('desktop.resuming') : tr('desktop.letAiContinue')}</span>
    </button>
  );
}

export function PhonePanel({ fullPage = false }: { fullPage?: boolean }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const previewSerial = useWorkbenchStore((state) => state.previewSerial);
  const previewFrame = useWorkbenchStore((state) => state.previewFrame);
  const previewPaused = useWorkbenchStore((state) => state.previewPaused);
  const previewStarting = useWorkbenchStore((state) => state.previewStarting);
  const previewError = useWorkbenchStore((state) => state.previewError);
  const previewing = useWorkbenchStore((state) => state.previewing);
  const videoState = useWorkbenchStore((state) => state.video);
  const turnControls = useWorkbenchStore((state) => state.turnControls);
  const currentId = useWorkbenchStore((state) => state.currentId);
  const imageRef = useRef<HTMLImageElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const current = currentConversationTask(snapshot?.tasks || [], currentId);

  useLayoutEffect(() => {
    host.phoneMediaMounted({ image: imageRef.current, surface: surfaceRef.current });
  });

  if (!snapshot) return null;
  const ids = previewPhoneIds(snapshot);
  const serial = viewedSerial(snapshot, ids, previewSerial);
  const video = videoState && videoState.serial === serial && videoState.hasPicture ? videoState : null;
  const screen = previewFrame?.serial === serial ? previewFrame : null;
  const hasPicture = !!(video || screen);
  const pageError = serial ? previewError : '';
  const manualTask = snapshot.manual ? activeTask(snapshot) : null;
  const handoffInComposer = manualTask && current?.id === manualTask.id;
  const fresh = screen && freshFrame(screen);
  const manualAvailable =
    serial && (!activeTask(snapshot) || taskPhoneIds(activeTask(snapshot)).includes(serial));
  const streaming = video?.running && !previewPaused;
  const remote = snapshot.remoteAccess?.serial === serial && snapshot.remoteAccess.mode === 'control';
  const canOperate = !remote && !previewPaused && !previewStarting && (streaming ? video?.hasPicture : fresh);
  const agentOwned =
    !!serial &&
    !snapshot.manual &&
    !!activeTask(snapshot) &&
    taskPhoneIds(activeTask(snapshot)).includes(serial);
  const unavailable = canOperate ? undefined : true;
  const mode = remote
    ? tr('desktop.controlledRemotely')
    : snapshot.manual
      ? tr('desktop.controllingPhone')
      : tr('desktop.viewOnly');
  const previewLabel = previewStarting
    ? tr('desktop.connectingScreen')
    : previewError
      ? tr('desktop.tryReconnecting')
      : previewing && !previewPaused
        ? tr('desktop.pauseUpdates')
        : tr('desktop.resumeUpdates');
  const phoneOptions =
    ids.length > 1 ? (
      <select
        id="phone-device"
        aria-label={tr('desktop.phonePreview2')}
        value={serial || ''}
        onChange={(event) => void host.setPhoneDevice(event.target.value)}
      >
        {ids.map((id: string) => (
          <option value={id} key={id}>
            {deviceName(snapshot, id)}
          </option>
        ))}
      </select>
    ) : null;
  const picture = video ? (
    <div
      key="live"
      id="phone-live-surface"
      ref={surfaceRef}
      onPointerDown={(event) => host.phonePointerDown(event.nativeEvent)}
    />
  ) : screen ? (
    <img
      id="phone-image"
      ref={imageRef}
      src={imageURL(screen)}
      alt={tr('desktop.capturedAt', {
        p0: deviceName(snapshot, screen.serial),
        p1: time(screen.capturedAt, true),
      })}
      data-captured-at={screen.capturedAt}
      className={snapshot.manual && fresh && !previewPaused && !previewStarting ? 'manual-cursor' : ''}
      draggable={false}
      onPointerDown={(event) => host.phonePointerDown(event.nativeEvent)}
      onLoad={() => host.phoneMediaMounted({ image: imageRef.current })}
    />
  ) : (
    <div className="phone-placeholder">
      <Icon name="phone" />
      <h3>
        {!ids.length
          ? tr('desktop.connectPhoneView')
          : previewStarting
            ? tr('desktop.connectingScreen')
            : tr('desktop.phoneScreenYet')}
      </h3>
      {!ids.length ? (
        <button
          type="button"
          className="small"
          data-testid="connectPhone"
          onClick={() => host.openConnection('usb')}
        >
          <Icon name="plus" />
          <span>{tr('common.connectPhone')}</span>
        </button>
      ) : null}
    </div>
  );
  const caption = screen ? (
    <div className={`phone-caption${fullPage ? ' visually-hidden' : ''}`}>
      {`${fresh && !previewPaused ? tr('desktop.recentScreen') : tr('desktop.earlierScreen')} · ${time(screen.capturedAt)}`}
    </div>
  ) : null;

  return (
    <aside
      id="phone-pane"
      className={`phone-pane${fullPage ? ' phone-control-page' : ''}`}
      aria-label={tr('desktop.phonePreview')}
    >
      {fullPage ? null : (
        <>
          <div className="phone-meta">
            <h2>{tr('desktop.phonePreview')}</h2>
            <ToolButton
              action="phone"
              label={tr('desktop.closePhonePreview')}
              icon="close"
              onClick={() => host.togglePhone()}
            />
          </div>
          <div className="preview-selector">
            {phoneOptions}
            <div className="preview-status">
              <span className="preview-mode" role="status">
                {serial ? mode : ''}
              </span>
              <span className="preview-mode">
                {streaming
                  ? tr('desktop.liveVideo')
                  : screen && !previewPaused
                    ? tr('desktop.stillImageRefresh')
                    : ''}
              </span>
            </div>
          </div>
          <div className="preview-actions" role="group" aria-label={tr('desktop.mirrorControls')}>
            {!previewError ? (
              <ToolButton
                action="preview"
                label={previewLabel}
                icon={previewing && !previewPaused ? 'pause' : 'play'}
                disabled={!serial || previewStarting}
                onClick={() => void host.phoneTogglePreview()}
              />
            ) : null}
            {!previewError ? (
              <ToolButton
                action={streaming ? 'restartPreview' : 'capture'}
                label={streaming ? tr('desktop.reconnectLiveView') : tr('desktop.refreshScreen')}
                icon="refresh"
                disabled={!serial || previewStarting}
                onClick={() => void (streaming ? host.phoneRestartPreview() : host.phoneCapture())}
              />
            ) : null}
            <ToolButton
              action="sleep"
              label={tr('desktop.turnPhoneScreen')}
              icon="moon"
              disabled={!serial}
              onClick={() => void host.phoneSleep()}
            />
            <ToolButton
              action="scrcpy"
              label={tr('desktop.viewNewWindow')}
              icon="expand"
              disabled={!serial}
              onClick={() => void host.phoneScrcpy()}
            />
            <ToolButton
              action="saveScreen"
              label={tr('desktop.saveScreen')}
              icon="download"
              disabled={!video && !screen}
              onClick={() => void host.phoneSaveScreen()}
            />
            <ToolButton
              action="phone-network:open"
              label={tr('desktop.phoneNetworkSharing')}
              icon="network"
              disabled={!serial}
              onClick={() => host.openPhoneNetwork(serial || '')}
            />
            {snapshot.manual ? (
              <>
                <ToolButton
                  action="phoneText"
                  label={tr('desktop.enterTextPhone')}
                  icon="keyboard"
                  disabled={unavailable}
                  onClick={() => serial && host.openPhoneText(serial)}
                />
                <ToolButton
                  action="phoneApps"
                  label={tr('desktop.openPhoneApp')}
                  icon="apps"
                  disabled={unavailable}
                  onClick={() => serial && host.openPhoneApps(serial)}
                />
                <ToolButton
                  action="wake"
                  label={tr('desktop.turnScreen30')}
                  icon="eye"
                  onClick={() => void host.phoneWake()}
                />
              </>
            ) : manualAvailable ? (
              <ToolButton
                action="takeover"
                label={tr('desktop.controlPhoneMyself')}
                icon="hand"
                onClick={() => void host.takeover(fullPage)}
              />
            ) : null}
          </div>
        </>
      )}
      {!fullPage && snapshot.manual && !handoffInComposer ? (
        <div className="preview-handoff">
          {remote ? (
            <button
              type="button"
              className="small"
              data-testid="takeover"
              onClick={() => void host.takeover(fullPage)}
            >
              <Icon name="hand" />
              <span>{tr('desktop.takeOverHere')}</span>
            </button>
          ) : null}
          {manualTask ? (
            <ContinueButton task={manualTask} className="primary small" />
          ) : (
            <button
              type="button"
              className="primary small"
              data-testid="continue"
              disabled={turnControls.has('')}
              onClick={() => void host.continueTurn('', undefined)}
            >
              <Icon name="play" />
              <span>{tr('desktop.returnViewing')}</span>
            </button>
          )}
          {manualTask ? <StopButton task={manualTask} manual /> : null}
        </div>
      ) : null}
      {!fullPage && previewError ? (
        <div className="preview-error">
          <p role="alert">{problemMessage(previewError, 'preview')}</p>
          <button
            type="button"
            className="small"
            data-testid="preview"
            aria-label={tr('desktop.tryReconnecting')}
            onClick={() => void host.phoneTogglePreview()}
          >
            <Icon name="refresh" />
            <span>{tr('desktop.tryReconnecting')}</span>
          </button>
          <FaultDetails error={previewError} id="preview-error" />
        </div>
      ) : null}
      {!fullPage || hasPicture ? (
        <div className="phone-stage-area">
          <div className="phone-device-frame">
            <div
              className={`phone-frame${snapshot.manual ? ' manual' : ''}${fullPage && agentOwned ? ' agent-owned' : ''}`}
              aria-busy={previewStarting ? 'true' : undefined}
            >
              {picture}
              {fullPage && agentOwned && !pageError ? (
                <div className="phone-agent-overlay" role="status">
                  {tr('desktop.operating')}
                </div>
              ) : null}
              {previewPaused && hasPicture ? (
                <div className="preview-paused">
                  {tr(fullPage && pageError ? 'desktop.earlierScreen' : 'desktop.previewPaused')}
                </div>
              ) : null}
            </div>
            {snapshot.manual || fullPage ? (
              <div className="manual-controls" role="group" aria-label={tr('desktop.phoneNavigation')}>
                <ToolButton
                  action="phoneBack"
                  label={tr('desktop.back')}
                  icon="back"
                  disabled={!snapshot.manual || unavailable}
                  onClick={() => void host.phoneManualButton('BACK')}
                />
                <ToolButton
                  action="phoneHome"
                  label={tr('desktop.home')}
                  icon="home"
                  disabled={!snapshot.manual || unavailable}
                  onClick={() => void host.phoneManualButton('HOME')}
                />
                <ToolButton
                  action="phoneRecent"
                  label={tr('desktop.recentApps')}
                  icon="recent"
                  disabled={!snapshot.manual || unavailable}
                  onClick={() => void host.phoneManualButton('APP_SWITCH')}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {fullPage && !hasPicture && serial && previewStarting && !pageError ? (
        <div className="phone-page-connecting" role="status">
          <span className="phone-page-spinner" aria-hidden="true" />
          {tr('desktop.connectingScreen')}
        </div>
      ) : fullPage && (!hasPicture || pageError) ? (
        <PhonePageStatus connected={!!serial} paused={previewPaused} error={pageError} />
      ) : null}
      {caption}
    </aside>
  );
}
