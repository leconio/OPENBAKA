import { useEffect, useMemo, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore, type DialogState } from '../state/ui.js';
import { deviceName, ended, sourceLabel, statusLabel, taskPhoneIds } from '../lib/helpers.js';
import { errorDetail, problemMessage } from '../lib/feedback.js';
import { phoneNetworkRouteLabel, phoneNetworkStatus, udpDescription } from '../lib/phone-network.js';
import { time } from '../lib/format.js';
import { imageURL } from './phone-panel.js';
import { Button } from './button.js';
import { Dialog } from './dialog.js';

function close() {
  useUiStore.getState().setUi({ dialog: null });
}

function closeLabel() {
  return tr('desktop.closeDialog');
}

function FaultDetails({ error }: { error: unknown }) {
  const detail = errorDetail(error);
  if (!detail) return null;
  return (
    <details className="fault-details">
      <summary>{tr('common.troubleshootingDetails')}</summary>
      <pre>{detail}</pre>
    </details>
  );
}

function useTask(taskId: string) {
  return useHostStore((state) => state.snapshot?.tasks?.find((task: any) => task.id === taskId));
}

function ContextImageDialog({ dialog }: { dialog: Extract<DialogState, { type: 'contextImage' }> }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [error, setError] = useState('');
  const attachment = dialog.variant === 'attachment';
  const screen = dialog.screen;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.attachedScreen2')}
      type="contextImage"
      wide={!attachment}
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          {dialog.taskId ? (
            <Button
              label={tr('desktop.saveScreen')}
              icon="download"
              data-testid="saveContext"
              onClick={() =>
                void host
                  .invoke('app.saveImage', {
                    taskId: dialog.taskId,
                    context: true,
                    updateId: dialog.updateId,
                  })
                  .catch((reason) => setError(problemMessage(reason, 'general')))
              }
            />
          ) : null}
          <Button label={tr('common.close')} data-testid="closeModal" onClick={close} />
        </>
      }
    >
      {attachment ? null : (
        <p>
          {deviceName(snapshot, screen.serial)} · {time(screen.capturedAt, true)}
        </p>
      )}
      <div className="image-viewer">
        <img
          src={imageURL(screen)}
          alt={attachment ? tr('desktop.attachedPhoneScreen') : tr('desktop.phoneScreenAttached')}
        />
      </div>
    </Dialog>
  );
}

function ExportDialog({ dialog }: { dialog: Extract<DialogState, { type: 'export' }> }) {
  const host = useHost();
  const task = useTask(dialog.taskId);
  const [images, setImages] = useState(false);
  const [error, setError] = useState('');
  if (!task) return null;
  const count =
    (task.screenshots?.length || 0) +
    (task.contextScreen ? 1 : 0) +
    (task.updates || []).filter((update: any) => update.contextScreen).length;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.exportExchange')}
      type="export"
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button label={tr('common.cancel')} data-testid="closeModal" onClick={close} />
          <Button
            label={tr('desktop.export')}
            icon="download"
            variant="primary"
            data-testid="doExport"
            onClick={() =>
              void (async () => {
                try {
                  const result = await host.invoke('app.exportTask', {
                    id: dialog.taskId,
                    screenshots: images,
                  });
                  if (!result.canceled) {
                    close();
                    host.toast(tr('desktop.exchangeExported'));
                  }
                } catch (reason) {
                  setError(problemMessage(reason, 'general'));
                }
              })()
            }
          />
        </>
      }
    >
      <p>
        {task.title}
        <br />
        {tr('desktop.includesMessageReply')}
      </p>
      <label className="check-line">
        <input
          id="export-images"
          type="checkbox"
          aria-label={tr('desktop.includeScreenshots3')}
          checked={images}
          onChange={(event) => setImages(event.target.checked)}
        />
        {tr('desktop.includeScreenshots2', { p0: '', p1: count }).trimStart()}
      </label>
    </Dialog>
  );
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

function DeliveryDialog({ dialog }: { dialog: Extract<DialogState, { type: 'delivery' }> }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const task = useTask(dialog.taskId);
  const [error, setError] = useState('');
  if (!task || !snapshot) return null;
  const resendable = ['failed', 'partial', 'unknown'].includes(task.delivery);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.resultMessage')}
      type="delivery"
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button label={tr('common.close')} data-testid="closeModal" onClick={close} />
          {resendable ? (
            <Button
              label={tr('desktop.sendResultAgain')}
              icon="send"
              variant="primary"
              data-testid="resend"
              data-id={task.id}
              onClick={() =>
                void (async () => {
                  try {
                    if (
                      (task.delivery === 'unknown' ||
                        Object.values(task.deliveryParts || {}).some(
                          (part: any) => part.status === 'unknown',
                        )) &&
                      !(await host.confirm(
                        tr('desktop.checkResend'),
                        tr('desktop.resultHaveSent'),
                        tr('desktop.confirmResend'),
                      ))
                    )
                      return;
                    await host.invoke(task.source === 'wechat' ? 'wechat.resend' : 'channels.resend', {
                      id: task.id,
                      channelId: task.channelId,
                      confirmed: true,
                    });
                    close();
                  } catch (reason) {
                    setError(problemMessage(reason, 'general'));
                  }
                })()
              }
            />
          ) : null}
        </>
      }
    >
      <dl className="facts">
        <dt>{tr('desktop.phoneAction')}</dt>
        <dd>{statusLabel(task.status)}</dd>
        <dt>{tr('desktop.resultMessage')}</dt>
        <dd>{deliveryLabel(snapshot, task)}</dd>
      </dl>
      {task.deliveryError ? <FaultDetails error={task.deliveryError} /> : null}
    </Dialog>
  );
}

function AttachmentDialog({ dialog }: { dialog: Extract<DialogState, { type: 'attachment' }> }) {
  const host = useHost();
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const attachment = await host.invoke('task.attachment', {
          id: dialog.taskId,
          attachmentId: dialog.attachmentId,
        });
        if (live) setResult(attachment);
      } catch (reason) {
        if (!live) return;
        const fallback = useHostStore
          .getState()
          .snapshot?.tasks?.find((task: any) => task.id === dialog.taskId)
          ?.attachments?.find((file: any) => file.id === dialog.attachmentId)?.name;
        setResult({ name: fallback || tr('desktop.attachment'), error: reason });
      }
    })();
    return () => {
      live = false;
    };
  }, [dialog.taskId, dialog.attachmentId, host]);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={result?.name || tr('desktop.attachment')}
      type="attachment"
      wide
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button
            label={tr('desktop.saveOriginalFile')}
            icon="download"
            variant="primary"
            data-testid="saveAttachment"
            data-id={dialog.taskId}
            data-attachment={dialog.attachmentId}
            onClick={() =>
              void host
                .invoke('app.saveAttachment', {
                  id: dialog.taskId,
                  attachmentId: dialog.attachmentId,
                })
                .catch((reason) => setError(problemMessage(reason, 'general')))
            }
          />
          <Button label={tr('common.close')} data-testid="closeModal" onClick={close} />
        </>
      }
    >
      {result?.error ? (
        <>
          <p>{problemMessage(result.error, 'file')}</p>
          <FaultDetails error={result.error} />
        </>
      ) : result?.image ? (
        <img
          className="attachment-preview"
          src={`data:${result.image.mimeType};base64,${result.image.data}`}
          alt={result.name}
        />
      ) : result ? (
        <pre className="attachment-text">
          {result.content?.map((part: any) => part.text || '').join('\n') || ''}
        </pre>
      ) : null}
    </Dialog>
  );
}

function ImageDialog({ dialog }: { dialog: Extract<DialogState, { type: 'image' }> }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const task = useTask(dialog.taskId);
  const screen = task?.screenshots?.[dialog.index];
  const [zoom, setZoom] = useState(1);
  const [fitHeight, setFitHeight] = useState(true);
  const [error, setError] = useState('');
  if (!task || !screen) return null;
  const scale = (next: number) => {
    setZoom(Math.max(0.25, Math.min(4, Math.round(next * 100) / 100)));
    setFitHeight(true);
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.phoneScreenshot2')}
      type="image"
      wide
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button
            label={tr('desktop.zoomOut')}
            data-testid="imageSmaller"
            onClick={() => scale(zoom - 0.25)}
          />
          <Button label={tr('desktop.zoomIn')} data-testid="imageLarger" onClick={() => scale(zoom + 0.25)} />
          <Button label={tr('desktop.fitWindow')} data-testid="imageFit" onClick={() => scale(1)} />
          <Button
            label="100%"
            data-testid="image100"
            onClick={() => {
              setZoom(1);
              setFitHeight(false);
            }}
          />
          <Button
            label={tr('desktop.save')}
            icon="download"
            data-testid="saveImage"
            onClick={() =>
              void host
                .invoke('app.saveImage', { taskId: dialog.taskId, index: dialog.index })
                .catch((reason) => setError(problemMessage(reason, 'general')))
            }
          />
        </>
      }
    >
      <p>
        {tr('desktop.earlierScreenshot', {
          p0: deviceName(snapshot, screen.serial || task.serial),
          p1: time(screen.capturedAt, true),
        })}
      </p>
      <div className="image-viewer">
        <img
          id="viewer-image"
          src={imageURL(screen)}
          alt={tr('desktop.screenshotFor', { p0: task.title })}
          style={{
            maxHeight: fitHeight ? `${58 * zoom}vh` : 'none',
            maxWidth: `${100 * zoom}%`,
          }}
        />
      </div>
    </Dialog>
  );
}

function PhoneTextDialog({ dialog }: { dialog: Extract<DialogState, { type: 'phoneText' }> }) {
  const host = useHost();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.enterTextPhone')}
      type="phoneText"
      closeLabel={closeLabel()}
      initialFocus="#phone-text"
      error={error}
      footer={
        <>
          <Button label={tr('common.cancel')} data-testid="closeModal" onClick={close} />
          <Button
            label={tr('desktop.enterPhone')}
            icon="keyboard"
            variant="primary"
            data-testid="doPhoneText"
            onClick={() =>
              void host
                .submitPhoneText(dialog.serial, value)
                .catch((reason) => setError(problemMessage(reason, 'general')))
            }
          />
        </>
      }
    >
      <p>{tr('desktop.selectTextField')}</p>
      <div className="field">
        <label htmlFor="phone-text">{tr('desktop.textEnter')}</label>
        <textarea
          id="phone-text"
          rows={4}
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
    </Dialog>
  );
}

function PhoneAppsDialog({ dialog }: { dialog: Extract<DialogState, { type: 'phoneApps' }> }) {
  const host = useHost();
  const [apps, setApps] = useState<{ name: string; packageName: string }[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    try {
      const result = await host.invoke('screen.apps', { serial: dialog.serial });
      setApps(Array.isArray(result) ? result : []);
      setError('');
    } catch (reason) {
      setError(problemMessage(reason, 'general'));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // The app list belongs to the phone that was open when the dialog started.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialog.serial]);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      apps.filter(
        (app) =>
          !needle ||
          app.name.toLowerCase().includes(needle) ||
          app.packageName.toLowerCase().includes(needle),
      ),
    [apps, needle],
  );
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.openPhoneApp')}
      type="phoneApps"
      closeLabel={closeLabel()}
      initialFocus="#app-search"
      error={error}
      footer={
        <>
          <Button
            label={tr('desktop.refreshApps')}
            icon="refresh"
            data-testid="phoneApps"
            data-serial={dialog.serial}
            disabled={loading}
            onClick={() => void load()}
          />
          <Button label={tr('common.cancel')} data-testid="closeModal" onClick={close} />
        </>
      }
    >
      <div className="field">
        <label htmlFor="app-search">{tr('desktop.searchApps')}</label>
        <input
          id="app-search"
          placeholder={tr('desktop.namePackage')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <p className="muted" role="status" hidden={!loading}>
        {tr('desktop.readingPhoneApps')}
      </p>
      <div id="app-list" aria-busy={loading}>
        {shown.map((app) => (
          <div
            className="row app-choice"
            data-name={app.name}
            data-package={app.packageName}
            key={app.packageName}
          >
            <span>{app.name}</span>
            <Button
              label={tr('desktop.open')}
              aria-label={tr('desktop.openNamedApp', { p0: app.name })}
              className="small"
              data-testid="launchPhoneApp"
              data-package={app.packageName}
              data-serial={dialog.serial}
              onClick={() =>
                void host
                  .launchPhoneApp(dialog.serial, app.packageName)
                  .catch((reason) => setError(problemMessage(reason, 'general')))
              }
            />
          </div>
        ))}
        <p
          id="app-search-empty"
          className="muted"
          role="status"
          hidden={loading || !!error || shown.length > 0}
        >
          {tr('desktop.appsFound')}
        </p>
      </div>
    </Dialog>
  );
}

function TargetsDialog({ dialog }: { dialog: Extract<DialogState, { type: 'targets' }> }) {
  const snapshot = useHostStore((state) => state.snapshot);
  const task = useTask(dialog.taskId);
  if (!snapshot) return null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.phonesUsed')}
      type="targets"
      closeLabel={closeLabel()}
      footer={
        <Button label={tr('common.close')} variant="primary" data-testid="closeModal" onClick={close} />
      }
    >
      {taskPhoneIds(task).map((serial) => (
        <div className="row" key={serial}>
          <span>{deviceName(snapshot, serial)}</span>
        </div>
      ))}
    </Dialog>
  );
}

function TaskDevicesDialog() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [error, setError] = useState('');
  if (!snapshot) return null;
  const selected: string[] = snapshot.selectedDevices || [];
  const frozen = (snapshot.tasks || []).some((task: any) => !ended(task));
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('common.choosePhone')}
      type="taskDevices"
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button
            label={tr('desktop.goPhones')}
            data-testid="taskDevicesGo"
            onClick={() => {
              close();
              void host.navigate('devices');
            }}
          />
          <Button
            label={tr('desktop.done')}
            icon="check"
            variant="primary"
            data-testid="closeModal"
            onClick={close}
          />
        </>
      }
    >
      {snapshot.devices?.length ? (
        <>
          <p>{tr('desktop.chooseOnePhones')}</p>
          {snapshot.devices.map((device: any) => {
            const chosen = selected.includes(device.serial);
            return (
              <div className="row" key={device.serial}>
                <div className="row-main">
                  <strong>{deviceName(snapshot, device.serial)}</strong>
                  <p className="mono">
                    {device.serial} ·{' '}
                    {device.state === 'device' ? tr('desktop.online') : tr('desktop.notAuthorized')}
                  </p>
                </div>
                <Button
                  label={chosen ? tr('desktop.removePhone') : tr('desktop.addPhone')}
                  icon={chosen ? 'check' : 'plus'}
                  className={chosen ? 'small selected' : 'small'}
                  data-testid="toggleTaskDevice"
                  data-serial={device.serial}
                  disabled={device.state !== 'device' || frozen}
                  onClick={() =>
                    void (async () => {
                      try {
                        await host.invoke('device.toggle', { serial: device.serial });
                        await host.refresh();
                      } catch (reason) {
                        setError(problemMessage(reason, 'general'));
                      }
                    })()
                  }
                />
              </div>
            );
          })}
        </>
      ) : (
        <p>{tr('desktop.connectPhonePhones')}</p>
      )}
    </Dialog>
  );
}

function PhoneNetworkDialog({ dialog }: { dialog: Extract<DialogState, { type: 'phoneNetwork' }> }) {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [error, setError] = useState('');
  if (!snapshot) return null;
  const serial = dialog.serial;
  const route = snapshot.settings?.phoneNetworkRoute || 'direct';
  const native = route === 'native';
  const network = snapshot.phoneNetwork;
  const phone = snapshot.devices?.find((entry: any) => entry.serial === serial && entry.state === 'device');
  const session = network?.sessions?.find((entry: any) =>
    phone?.identity && entry.identity
      ? entry.identity === phone.identity
      : entry.serial === serial || entry.transportSerial === serial,
  );
  const current = (snapshot.tasks || []).find(
    (task: any) => !ended(task) && !['queued', 'waiting_device'].includes(task.status),
  );
  const samePhone = (id: string) =>
    id === serial ||
    id === session?.serial ||
    id === session?.transportSerial ||
    (!!phone?.identity &&
      snapshot.devices?.some((device: any) => device.serial === id && device.identity === phone.identity));
  const agentOwnsPhone = !!current && !snapshot.manual && taskPhoneIds(current).some(samePhone);
  const remoteOwnsPhone =
    snapshot.remoteAccess?.mode === 'control' && samePhone(snapshot.remoteAccess.serial);
  const wanted = !!session?.wanted;
  let status =
    !native && !network?.available
      ? tr('common.networkSharingComponents')
      : !native && !wanted && !phone
        ? tr('desktop.connectPhoneForSharing')
        : !native && !wanted && remoteOwnsPhone
          ? tr('common.phoneControlledRemotely')
          : !native && !wanted && agentOwnsPhone
            ? tr('common.takeControlPhone')
            : phoneNetworkStatus(session);
  if (session?.udp === 'verified') status += ' · ' + tr('desktop.udpResponseReceived');
  const disabled =
    ['preparing', 'stopping'].includes(session?.phase) ||
    (!wanted && (!network?.available || !phone || agentOwnsPhone || remoteOwnsPhone));
  async function toggle() {
    try {
      if (wanted) {
        await host.invoke('phone.network.stop', { serial });
        return;
      }
      await host.invoke('phone.network.start', { serial });
    } catch (reason) {
      setError(problemMessage(reason, 'general'));
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={tr('desktop.phoneNetworkSharing')}
      type="phoneNetwork"
      closeLabel={closeLabel()}
      error={error}
      footer={
        <>
          <Button
            label={tr('desktop.networkSharingSettings')}
            icon="settings"
            data-testid="phone-network:settings"
            onClick={() => {
              close();
              void host.navigate('settings', 'network');
            }}
          />
          <Button label={tr('common.close')} data-testid="closeModal" onClick={close} />
        </>
      }
    >
      {!native && <p>{tr('desktop.useComputersNetwork')}</p>}
      <p>
        {deviceName(snapshot, serial)} · {phoneNetworkRouteLabel(route)}
      </p>
      {route === 'app-proxy' && <p className="muted">{tr('desktop.phoneNetworkProxyHelp')}</p>}
      <p className="muted">{udpDescription(route, snapshot.settings?.networkProxy?.type)}</p>
      {(!native || session) && (
        <p
          id="phone-network-status"
          role="status"
          className={session?.phase === 'error' ? 'error' : undefined}
        >
          {status}
        </p>
      )}
      {(!native || wanted) && (
        <>
          <div className="actions">
            <button
              id="phone-network-action"
              type="button"
              className="btn primary"
              data-serial={serial}
              data-testid={wanted ? 'phone-network:stop' : 'phone-network:start'}
              disabled={disabled}
              onClick={() => void toggle()}
            >
              {wanted ? tr('desktop.stopSharing') : tr('desktop.startSharing')}
            </button>
          </div>
          <p className="muted phone-network-footnote">{tr('desktop.oneVpnRun')}</p>
        </>
      )}
    </Dialog>
  );
}

export function DialogOverlays() {
  const dialog = useUiStore((state) => state.dialog);
  if (!dialog) return null;
  switch (dialog.type) {
    case 'contextImage':
      return (
        <ContextImageDialog key={`context:${dialog.taskId || ''}:${dialog.updateId || ''}`} dialog={dialog} />
      );
    case 'export':
      return <ExportDialog key={`export:${dialog.taskId}`} dialog={dialog} />;
    case 'delivery':
      return <DeliveryDialog key={`delivery:${dialog.taskId}`} dialog={dialog} />;
    case 'attachment':
      return <AttachmentDialog key={`attachment:${dialog.taskId}:${dialog.attachmentId}`} dialog={dialog} />;
    case 'image':
      return <ImageDialog key={`image:${dialog.taskId}:${dialog.index}`} dialog={dialog} />;
    case 'phoneApps':
      return <PhoneAppsDialog key={`phoneApps:${dialog.serial}`} dialog={dialog} />;
    case 'phoneText':
      return <PhoneTextDialog key={`phoneText:${dialog.serial || ''}`} dialog={dialog} />;
    case 'targets':
      return <TargetsDialog key={`targets:${dialog.taskId}`} dialog={dialog} />;
    case 'taskDevices':
      return <TaskDevicesDialog key="taskDevices" />;
    case 'phoneNetwork':
      return <PhoneNetworkDialog key={`phoneNetwork:${dialog.serial}`} dialog={dialog} />;
    default:
      return null;
  }
}
