// Navigation-only Android Settings intents. No caller-defined intent, extras,
// shell, URL scheme or permission-setting command can enter this map.
export const SETTINGS_PAGES = Object.freeze({
  general: 'android.settings.SETTINGS',
  device_info: 'android.settings.DEVICE_INFO_SETTINGS',
  wifi: 'android.settings.WIFI_SETTINGS',
  bluetooth: 'android.settings.BLUETOOTH_SETTINGS',
  apps: 'android.settings.APPLICATION_SETTINGS',
  display: 'android.settings.DISPLAY_SETTINGS',
  storage: 'android.settings.INTERNAL_STORAGE_SETTINGS',
});
export const HOST_ACTION_TOOLS = new Set(['mobile_open_settings', 'mobile_fill_saved_password']);
export const HOST_READ_TOOLS = new Set([
  'mobile_get_device_info',
  'mobile_get_app_info',
  'mobile_wait_for_element',
]);
export function validateShortcut(name, args) {
  if (name === 'mobile_fill_saved_password') {
    if (Object.keys(args).some((key) => !['device', 'observe'].includes(key))) throw Error('shortcut');
  } else if (name === 'mobile_open_settings') {
    if (
      typeof args.section !== 'string' ||
      !Object.hasOwn(SETTINGS_PAGES, args.section) ||
      Object.keys(args).some((key) => !['section', 'device', 'observe'].includes(key))
    )
      throw Error('shortcut');
  } else if (name === 'mobile_get_device_info') {
    if (Object.keys(args).some((key) => key !== 'device')) throw Error('shortcut');
  }
}
