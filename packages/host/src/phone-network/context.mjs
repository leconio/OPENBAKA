import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { t as tr } from '../../../i18n/src/index.mjs';
import { needsPhoneNetwork, phoneShowsOffline, defaultPhoneNetwork } from '../phone-network-detection.mjs';

export const phoneNetworkPackage = 'io.github.leconio.openbaka.android';
export const phoneNetworkApk = 'openbaka-android.apk';
const networkComponent = `${phoneNetworkPackage}/com.kakabaka.android.feature.network`;
const activity = `${networkComponent}.DesktopConnectActivity`;
export const stopReceiver = `${networkComponent}.DesktopControlReceiver`;
export const stopAction = `${phoneNetworkPackage}.STOP_NETWORK`;

export function phoneNetworkRoute(value = 'direct') {
  if (!['native', 'direct', 'app-proxy'].includes(value)) throw Error(tr('host.chooseComputerNetwork'));
  return value;
}

export function phoneNetworkUDP(route, proxy) {
  if (route === 'direct') return 'available';
  return proxy?.type === 'http' ? 'unsupported' : proxy?.type === 'socks5' ? 'unverified' : 'unavailable';
}

export {
  fs,
  path,
  spawn,
  randomBytes,
  randomUUID,
  createHash,
  createInterface,
  delay,
  tr,
  needsPhoneNetwork,
  phoneShowsOffline,
  defaultPhoneNetwork,
  activity,
};
