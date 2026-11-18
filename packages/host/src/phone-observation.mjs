export const phoneObservationModes = ['accessibility', 'image', 'manual'];
export const normalizePhoneObservationMode = (mode) =>
  phoneObservationModes.includes(mode) ? mode : 'image';

export const validObservationPackage = (value) =>
  typeof value === 'string' &&
  value.length <= 240 &&
  /^(?:android|[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+)$/.test(value);

export const phoneAppModes = (value) =>
  Object.fromEntries(
    Object.entries(value && typeof value === 'object' ? value : {}).filter(
      ([pkg, mode]) => validObservationPackage(pkg) && mode === 'image',
    ),
  );

export function focusedPhoneWindow(output) {
  const match = /^\s*mCurrentFocus=Window\{([a-f\d]+)\s+u(\d+)\s+([^\r\n}]+)\}/im.exec(output);
  if (!match) return null;
  const [, id, user, title] = match;
  const component = title.match(/^([\w.]+)\/[\w.$]+$/)?.[1];
  const activity = /^\s*mFocusedApp=ActivityRecord\{[^\r\n}]*\bu(\d+)\s+([\w.]+)\/[\w.$]+/m.exec(output);
  const packageName = validObservationPackage(component)
    ? component
    : activity?.[1] === user
      ? activity[2]
      : null;
  const systemUi = /^(?:NotificationShade|StatusBar|NavigationBar\d*|Keyguard|Bouncer)$/.test(title);
  return {
    key: `${id}:${user}:${title}:${packageName || ''}`,
    ...(component && { window: title }),
    locked: /^(?:Keyguard|Bouncer)$/.test(title),
    packageName: systemUi ? 'com.android.systemui' : packageName,
  };
}

export async function readPhoneFocus(device, serial, signal) {
  const connection = device.connection?.(serial);
  const output = await device.adb(
    ['shell', "dumpsys -t 3 window | grep -E 'mCurrentFocus=|mFocusedApp=' || true"],
    {
      serial,
      connection,
      signal,
      timeout: 4500,
    },
  );
  return device.connection?.(serial) === connection ? focusedPhoneWindow(output) : null;
}

export async function phoneObservation(settings, device, serial, signal) {
  const mode = normalizePhoneObservationMode(settings.phoneObservationMode);
  if (mode !== 'manual') return { mode };
  const apps = settings.phoneAppModes || {};
  if (!Object.keys(apps).length) return { mode: 'accessibility' };
  const focus = await readPhoneFocus(device, serial, signal).catch(() => null);
  signal?.throwIfAborted();
  return {
    mode: phoneObservationForPackage(settings, focus?.packageName),
    focus,
  };
}

export function phoneObservationForPackage(settings, packageName) {
  const mode = normalizePhoneObservationMode(settings.phoneObservationMode);
  return mode === 'image' || (mode === 'manual' && settings.phoneAppModes?.[packageName] === 'image')
    ? 'image'
    : 'accessibility';
}
