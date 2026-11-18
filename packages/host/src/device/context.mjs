import { t as tr } from '../../../i18n/src/index.mjs';
import { parseDeviceCredentialPrompt, deviceCredentialPackages } from '../android-credential-prompt.mjs';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { endpoint, isWirelessSerial, parseMdnsServices } from '../wireless.mjs';
import { InputMethodGuard } from '../input-method.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { SETTINGS_PAGES, validateShortcut } from '../android-shortcuts.mjs';
import { queryAdbForwards } from '../adb-forward.mjs';
import { validPackage } from '../app-info.mjs';
import { primaryDisplayPower } from '../display-power.mjs';

const execute = promisify(execFile);
const SCREEN_RETRY_MS = 10000;
const hierarchyParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  processEntities: false,
});
export const quoteAndroid = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
// SDL initializes macOS app state even for a windowless clipboard controller.
// Keep scrcpy out of the Dock while retaining its optional preview window.
export const scrcpyEnvironment = (adbPath) => ({
  ...process.env,
  ADB: adbPath,
  ...(process.platform === 'darwin' ? { SDL_MAC_BACKGROUND_APP: '1' } : {}),
});

function credentialKind(output) {
  const hierarchy = output.match(/<hierarchy\b[^>]*>[\s\S]*?<\/hierarchy>/)?.[0];
  if (!hierarchy) return null;
  const pending = [hierarchyParser.parse(hierarchy).hierarchy?.node];
  while (pending.length) {
    const node = pending.pop();
    if (Array.isArray(node)) {
      pending.push(...node);
    } else if (node && typeof node === 'object') {
      if (node.focused === 'true' && node.password === 'true' && node.enabled === 'true') {
        const field =
          /^(com\.android\.(?:systemui|keyguard)):id\/(pinEntry|pin_entry|passwordEntry|password_entry)$/.exec(
            node['resource-id'],
          );
        if (field && field[1] === node.package) return field[2].startsWith('pin') ? 'pin' : 'password';
      }
      pending.push(node.node);
    }
  }
  return null;
}

export {
  tr,
  parseDeviceCredentialPrompt,
  deviceCredentialPackages,
  execFile,
  spawn,
  fs,
  fsp,
  path,
  promisify,
  delay,
  endpoint,
  isWirelessSerial,
  parseMdnsServices,
  InputMethodGuard,
  createHash,
  randomUUID,
  XMLParser,
  SETTINGS_PAGES,
  validateShortcut,
  queryAdbForwards,
  validPackage,
  primaryDisplayPower,
  execute,
  SCREEN_RETRY_MS,
  hierarchyParser,
  credentialKind,
};
