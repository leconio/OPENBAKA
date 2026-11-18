import { t as tr } from '../../i18n/src/index.mjs';
import { validPackage } from './app-info.mjs';

const detailsAction = 'android.settings.APPLICATION_DETAILS_SETTINGS';
const specialActions = new Map([
  ['android.permission.SYSTEM_ALERT_WINDOW', 'android.settings.action.MANAGE_OVERLAY_PERMISSION'],
  ['android.permission.WRITE_SETTINGS', 'android.settings.action.MANAGE_WRITE_SETTINGS'],
  ['android.permission.MANAGE_EXTERNAL_STORAGE', 'android.settings.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION'],
  ['android.permission.SCHEDULE_EXACT_ALARM', 'android.settings.REQUEST_SCHEDULE_EXACT_ALARM'],
  ['android.permission.PACKAGE_USAGE_STATS', 'android.settings.USAGE_ACCESS_SETTINGS'],
  ['android.permission.REQUEST_INSTALL_PACKAGES', 'android.settings.MANAGE_UNKNOWN_APP_SOURCES'],
]);
const specialPermissions = new Set([
  ...specialActions.keys(),
  'android.permission.MANAGE_MEDIA',
  'android.permission.ACCESS_NOTIFICATION_POLICY',
]);
export const permissionName = (value) =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.]{1,239}$/.test(value);

export function permissionLabel(name) {
  return (
    new Map([
      ['android.permission.CAMERA', tr('host.camera')],
      ['android.permission.RECORD_AUDIO', tr('host.microphone')],
      ['android.permission.POST_NOTIFICATIONS', tr('host.notifications')],
      ['android.permission.ACCESS_COARSE_LOCATION', tr('host.approximateLocation')],
      ['android.permission.ACCESS_FINE_LOCATION', tr('host.preciseLocation')],
      ['android.permission.ACCESS_BACKGROUND_LOCATION', tr('host.backgroundLocation')],
      ['android.permission.READ_MEDIA_VISUAL_USER_SELECTED', tr('host.selectedPhotosVideos')],
      ['android.permission.READ_MEDIA_IMAGES', tr('host.photos')],
      ['android.permission.READ_MEDIA_VIDEO', tr('host.videos')],
      ['android.permission.READ_CONTACTS', tr('host.contacts')],
      ['android.permission.SYSTEM_ALERT_WINDOW', tr('host.displayApps')],
    ]).get(name) || name
  );
}

export function parseAppPermissions(raw, packageName, userId) {
  const lines = raw.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trimStart().startsWith('Package [' + packageName + '] ('));
  if (first < 0) throw Error(tr('host.verifyAppsPermissions'));
  const indent = lines[first].search(/\S/);
  const requested = new Set();
  const grants = new Map();
  let user = null;
  let installed = false;
  let section = '';
  let sectionIndent = 0;
  for (const line of lines.slice(first + 1)) {
    const depth = line.search(/\S/);
    if (depth < 0) continue;
    if (depth <= indent) break;
    const value = line.trim();
    const profile = value.match(/^User (\d+):\s*(.*)$/);
    if (profile && depth === indent + 2) {
      user = Number(profile[1]);
      if (user === userId) installed = /\binstalled=true\b/.test(profile[2]);
      section = '';
    }
    if (depth <= sectionIndent) section = '';
    if (/^(?:requested|install|runtime) permissions:$/.test(value)) {
      section = value;
      sectionIndent = depth;
      continue;
    }
    if (section === 'requested permissions:' && user === null && permissionName(value)) requested.add(value);
    const runtime = section === 'runtime permissions:' && user === userId;
    const install = section === 'install permissions:' && (user === null || user === userId);
    if (!runtime && !install) continue;
    const grant = value.match(/^([\w.]+): granted=(true|false)(?:, flags=\[(.*?)\])?/);
    if (!grant || !permissionName(grant[1])) continue;
    const flags = new Set((grant[3] || '').trim().split('|'));
    grants.set(grant[1], {
      kind: runtime ? 'runtime' : 'install_time',
      state: grant[2] === 'false' ? 'not_granted' : flags.has('ONE_TIME') ? 'one_time' : 'granted',
    });
  }
  if (!installed) throw Error(tr('host.verifyAppsPermissions'));
  return [...new Set([...requested, ...grants.keys()])].map((name) => ({
    name,
    label: permissionLabel(name),
    requested: requested.has(name),
    ...(specialPermissions.has(name)
      ? { kind: 'special', state: 'unknown' }
      : grants.get(name) || { kind: 'unknown', state: 'unknown' }),
  }));
}

export async function readAppPermissions(device, serial, packageName, userId, signal) {
  if (!validPackage(packageName)) throw Error(tr('host.invalidAppPackage'));
  const raw = await device.shell(['dumpsys', 'package', packageName], { serial, signal, timeout: 8000 });
  return parseAppPermissions(raw, packageName, userId);
}

export async function openAppActivity(device, serial, userId, action, uri, handler, signal) {
  const result = await device.shell(
    ['am', 'start', '-W', '--user', String(userId), '-a', action, '-d', uri, '-p', handler],
    { serial, signal, timeout: 15000 },
  );
  if (!/Status:\s*ok\b/i.test(result) || /Error:|Exception|unable to resolve|Permission Denial/i.test(result))
    throw Error(tr('host.cannotOpenSettings'));
}

export async function openPermissionSettings(device, serial, userId, packageName, permission, signal) {
  const action = specialActions.get(permission) || detailsAction;
  const args = [device, serial, userId];
  const target = ['package:' + packageName, 'com.android.settings', signal];
  try {
    await openAppActivity(...args, action, ...target);
    return action === detailsAction ? 'app_details' : 'special_access';
  } catch (error) {
    if (action === detailsAction) throw error;
    signal.throwIfAborted();
    await openAppActivity(...args, detailsAction, ...target);
    return 'app_details';
  }
}
