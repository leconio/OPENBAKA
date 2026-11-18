import { t as tr } from '../../../../../packages/i18n/src/index.mjs';

// Status, source and phone labels are shared by the imperative shell and the
// React pages. Keep the mapping here so both renderers agree.
export function statusLabels() {
  const labels: Record<string, string> = {
    completed: tr('common.completed'),
    failed: tr('desktop.failed'),
    canceled: tr('common.stopped'),
    interrupted: tr('desktop.previousRunInterrupted'),
    queued: tr('desktop.waiting'),
    starting: tr('desktop.working'),
    running: tr('desktop.running2'),
    stopping: tr('common.stopping'),
    waiting_input: tr('desktop.waitingAnswer'),
    waiting_human: tr('desktop.needsUsePhone'),
    waiting_confirmation: tr('desktop.needsConfirmation'),
    ready: tr('desktop.ready'),
    stopped: tr('desktop.stopped'),
    connected: tr('common.connected'),
    disconnected: tr('desktop.disconnected'),
    unbound: tr('desktop.notLinked'),
    connecting: tr('desktop.connecting'),
    reconnecting: tr('desktop.reconnecting'),
    waiting_callback: tr('desktop.waitingCallback'),
    generating: tr('desktop.generating'),
    waiting_scan: tr('common.waitingScan'),
    waiting_confirm: tr('desktop.scannedWaitingConfirmation'),
    expired: tr('common.qrCodeExpired'),
    need_verifycode: tr('desktop.verificationRequired'),
    verify_code_blocked: tr('desktop.verificationBlocked'),
    pending: tr('desktop.pendingDelivery'),
    sending: tr('desktop.sendingResult'),
    submitted: tr('desktop.submittedWechat'),
    partial: tr('desktop.partiallySubmitted'),
    unknown: tr('desktop.outcomeUnconfirmed'),
  };
  Object.assign(labels, {
    waiting_device: tr('desktop.waitingPhone'),
    selecting_devices: tr('desktop.working'),
  });
  return labels;
}

export const sourceLabelFor = (state: any, task: any) =>
  !task?.source || task.source === 'desktop'
    ? tr('desktop.desktop2')
    : task.source === 'wechat'
      ? tr('common.wechat')
      : (state?.channels || []).find(
          (channel: any) => channel.id === task.channelId || channel.id === task.source,
        )?.name || tr('common.channels');

export function deviceNameFor(state: any, serial = state?.serial) {
  const phones = state?.devices || [];
  const index = phones.findIndex((item: any) => item.serial === serial);
  const phone = phones[index];
  const alias = state?.settings?.aliases?.[serial];
  if (alias) return alias;
  if (
    phone?.model &&
    phone.model !== serial &&
    phones.filter((item: any) => item.model === phone.model).length === 1
  )
    return phone.model;
  return index >= 0 ? tr('common.phone', { p0: index + 1 }) : tr('common.phones');
}

export function toolLabelFor(name: string) {
  return (
    (
      {
        select_phones: tr('common.choosePhone'),
        request_input: tr('desktop.needsConfirmation'),
        skill_read: tr('desktop.readSkill'),
        request_takeover: tr('desktop.waitManualControl'),
        request_confirmation: tr('desktop.requestActionApproval'),
        mobile_list_elements_on_screen: tr('desktop.inspectScreen'),
        mobile_take_screenshot: tr('desktop.viewPhoneScreen'),
        mobile_click_on_screen_at_coordinates: tr('desktop.tapTarget'),
        mobile_swipe_on_screen: tr('desktop.swipeScreen'),
        mobile_launch_app: tr('desktop.openApp'),
        mobile_install_local_apk: tr('desktop.installApk'),
        mobile_install_play_app: tr('desktop.installGooglePlay'),
        mobile_read_app_permissions: tr('desktop.readAppPermissions'),
        mobile_review_app_permission: tr('desktop.reviewAppPermissions'),
        mobile_type_keys: tr('desktop.enterText'),
        mobile_press_button: tr('desktop.phoneNavigation'),
        mobile_get_screen_size: tr('desktop.readScreenSize'),
        mobile_list_apps: tr('desktop.readAppList'),
        mobile_open_url: tr('desktop.openLink'),
        mobile_get_foreground_app: tr('desktop.checkCurrentApp'),
        mobile_get_orientation: tr('desktop.checkOrientation'),
        mobile_list_available_devices: tr('desktop.checkPhoneConnection'),
        mobile_double_tap_on_screen: tr('desktop.doubleTapTarget'),
        mobile_long_press_on_screen_at_coordinates: tr('desktop.longPressTarget'),
      } as Record<string, string>
    )[name] || tr('desktop.phoneAction')
  );
}
