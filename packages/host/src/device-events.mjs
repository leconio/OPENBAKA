import { createHash } from 'node:crypto';
import { deviceEvents } from '../../shared/src/device-events.mjs';
import { primaryDisplayPower } from './display-power.mjs';

export function batterySignals(output) {
  const powered = [...output.matchAll(/^\s*(?:AC|USB|Wireless|Dock) powered:\s*(true|false)\s*$/gim)];
  const status = Number(output.match(/^\s*status:\s*(\d+)\s*$/m)?.[1]);
  const level = Number(output.match(/^\s*level:\s*(\d+)\s*$/m)?.[1]);
  const scale = Number(output.match(/^\s*scale:\s*(\d+)\s*$/m)?.[1] || 100);
  return {
    powered: powered.length ? powered.some(([, value]) => value.toLowerCase() === 'true') : null,
    charging: [2, 3, 4, 5].includes(status) ? status === 2 : null,
    level: scale > 0 && level >= 0 && level <= scale ? (100 * level) / scale : null,
  };
}

export function foregroundPackage(output, user) {
  const rows = [
    ...output.matchAll(
      /^\s*(?:ResumedActivity|topResumedActivity|mTopResumedActivity|mResumedActivity)\s*[:=]\s*ActivityRecord\{[^\r\n}]*\bu(\d+)\s+([\w.]+)\//gm,
    ),
  ];
  return rows.find(([, id]) => id === user)?.[2] || null;
}

export function notificationSignals(output, user, packages) {
  const keys = new Map([...packages].map((pkg) => [pkg, new Set()]));
  for (const row of output.trim().split(/\r?\n/).filter(Boolean)) {
    const key = row.trim();
    const match = key.match(/^(-?\d+)\|([\w.]+)\|/);
    if (!match) return null;
    if (match[1] === user && keys.has(match[2]))
      keys.get(match[2]).add(createHash('sha256').update(key).digest('base64url'));
  }
  return keys;
}

const switchState = (output) => (output === '0' ? false : output === '1' ? true : null);
function wifiState(output) {
  if (/^Wifi is connected(?:\s|$)/im.test(output)) return true;
  if (/^Wifi is (?:not connected|disabled)\b/im.test(output)) return false;
  return null;
}

// Probe only the fields required by the enabled rules on this serial.
export async function readDeviceSignals(device, serial, fields, packages = new Set()) {
  const connection = device.connection(serial);
  const read = (args) =>
    device
      .shell(args, { serial, timeout: 4000 })
      .then((value) => value.trim())
      .catch(() => null);
  const filtered = (command) =>
    device
      .adb(['shell', command], { serial, timeout: 4000 })
      .then((value) => value.trim())
      .catch(() => null);
  const result = {};
  const jobs = [];
  if (['powered', 'charging', 'level'].some((field) => fields.has(field)))
    jobs.push(
      read(['dumpsys', '-t', '3', 'battery']).then((value) => {
        if (value !== null) Object.assign(result, batterySignals(value));
      }),
    );
  if (fields.has('screenOn'))
    jobs.push(
      filtered(
        "dumpsys -t 3 SurfaceFlinger | grep -Ei '^[[:space:]]*(Display [0-9]+|Virtual Display)|powerMode='",
      ).then((value) => {
        const mode = primaryDisplayPower(value || '');
        result.screenOn = /^(?:OFF|ON|NORMAL)$/.test(mode) ? mode !== 'OFF' : null;
      }),
    );
  if (fields.has('locked') || fields.has('foreground'))
    jobs.push(
      filtered("dumpsys -t 3 window policy | grep -E 'showing=|inputRestricted='").then((value) => {
        const showing = value?.match(/\bshowing=(true|false)\b/)?.[1];
        const restricted = value?.match(/\binputRestricted=(true|false)\b/)?.[1];
        result.locked = showing && restricted ? showing === 'true' && restricted === 'true' : null;
      }),
    );
  if (fields.has('wifi'))
    jobs.push(read(['cmd', 'wifi', 'status']).then((value) => (result.wifi = wifiState(value || ''))));
  if (fields.has('bluetooth'))
    jobs.push(
      read(['settings', 'get', 'global', 'bluetooth_on']).then(
        (value) => (result.bluetooth = switchState(value)),
      ),
    );
  if (fields.has('airplane'))
    jobs.push(
      read(['settings', 'get', 'global', 'airplane_mode_on']).then(
        (value) => (result.airplane = switchState(value)),
      ),
    );
  if (fields.has('foreground') || fields.has('notifications')) {
    const user = read(['am', 'get-current-user']);
    if (fields.has('foreground'))
      jobs.push(
        Promise.all([user, filtered("dumpsys -t 3 activity activities | grep -E 'ResumedActivity'")]).then(
          ([id, value]) => {
            if (/^\d+$/.test(id) && value) result.foreground = foregroundPackage(value, id);
          },
        ),
      );
    if (fields.has('notifications'))
      jobs.push(
        Promise.all([user, read(['cmd', 'notification', 'list'])]).then(([id, value]) => {
          if (/^\d+$/.test(id) && value !== null)
            result.notifications = notificationSignals(value, id, packages);
        }),
      );
  }
  await Promise.all(jobs);
  if (device.connection(serial) !== connection) return {};
  if (result.locked !== false) result.foreground = null;
  return result;
}

export function observeDeviceEvent(event, signals) {
  const definition = deviceEvents[event.kind];
  const current = signals[definition.field];
  if (current == null) return null;
  if (definition.field === 'notifications') return current.get(event.packageName) || null;
  if (definition.parameter === 'app') return current === event.packageName;
  if (definition.parameter === 'threshold') return current >= event.threshold;
  return current;
}

export function eventOccurred(event, previous, current) {
  if (previous == null || current == null) return false;
  if (event.kind === 'app-notification') {
    for (const key of current) if (!previous.has(key)) return true;
    return false;
  }
  return previous !== current && current === deviceEvents[event.kind].to;
}
