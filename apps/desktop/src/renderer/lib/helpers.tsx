import { t as tr, getLocale } from '../../../../../packages/i18n/src/index.mjs';

export const ended = (task: any) => ['completed', 'failed', 'canceled', 'interrupted'].includes(task?.status);

export function deviceName(snapshot: any, serial: string) {
  const aliases = snapshot.settings?.aliases || {};
  if (aliases[serial]) return aliases[serial];
  const devices = snapshot.devices || [];
  const index = devices.findIndex((device: any) => device.serial === serial);
  const phone = devices[index];
  if (
    phone?.model &&
    phone.model !== serial &&
    devices.filter((device: any) => device.model === phone.model).length === 1
  )
    return phone.model;
  return index >= 0 ? tr('common.phone', { p0: index + 1 }) : tr('common.phones');
}

export function sourceLabel(snapshot: any, task: any) {
  if (!task?.source || task.source === 'desktop') return tr('desktop.desktop2');
  if (task.source === 'wechat') return tr('common.wechat');
  return (
    snapshot.channels?.find((channel: any) => channel.id === task.channelId || channel.id === task.source)
      ?.name || tr('common.channels')
  );
}

export function taskPhoneIds(task: any): string[] {
  return task?.devices?.deviceIds?.length ? task.devices.deviceIds : task?.serial ? [task.serial] : [];
}

export function taskPhones(snapshot: any, task: any) {
  const ids = taskPhoneIds(task);
  return ids.length > 1
    ? tr('desktop.phones', { p0: ids.length })
    : ids.length
      ? deviceName(snapshot, ids[0])
      : '';
}

export function formatDate(value?: string) {
  return value ? new Date(value).toLocaleDateString(getLocale()) : '—';
}

export function formatTime(value?: string, full = false) {
  return value
    ? new Date(value).toLocaleString(
        getLocale(),
        full ? { hour12: false } : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false },
      )
    : tr('desktop.noRecords');
}

const statusKeys: Record<string, string> = {
  completed: 'common.completed',
  failed: 'desktop.failed',
  canceled: 'common.stopped',
  interrupted: 'desktop.previousRunInterrupted',
  queued: 'desktop.waiting',
  starting: 'desktop.working',
  running: 'desktop.running2',
  stopping: 'common.stopping',
  waiting_input: 'desktop.waitingAnswer',
  waiting_human: 'desktop.needsUsePhone',
  waiting_confirmation: 'desktop.needsConfirmation',
  ready: 'desktop.ready',
  stopped: 'desktop.stopped',
  connected: 'common.connected',
  disconnected: 'desktop.disconnected',
  unbound: 'desktop.notLinked',
  connecting: 'desktop.connecting',
  reconnecting: 'desktop.reconnecting',
  waiting_callback: 'desktop.waitingCallback',
  generating: 'desktop.generating',
  waiting_scan: 'common.waitingScan',
  waiting_confirm: 'desktop.scannedWaitingConfirmation',
  expired: 'common.qrCodeExpired',
  need_verifycode: 'desktop.verificationRequired',
  verify_code_blocked: 'desktop.verificationBlocked',
  pending: 'desktop.pendingDelivery',
  sending: 'desktop.sendingResult',
  submitted: 'desktop.submittedWechat',
  partial: 'desktop.partiallySubmitted',
  unknown: 'desktop.outcomeUnconfirmed',
  waiting_device: 'desktop.waitingPhone',
  selecting_devices: 'desktop.working',
};

export function statusLabel(status: string) {
  const key = statusKeys[status];
  return key ? tr(key) : status;
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`pill ${status}`}>
      <span className={`status-dot ${status}`} />
      {statusLabel(status)}
    </span>
  );
}
