import { t as tr } from '../../i18n/src/index.mjs';
import { parseDeviceCredentialPrompt, deviceCredentialPackages } from './android-credential-prompt.mjs';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { endpoint, isWirelessSerial, parseMdnsServices } from './wireless.mjs';
import { InputMethodGuard } from './input-method.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { SETTINGS_PAGES, validateShortcut } from './android-shortcuts.mjs';
import { queryAdbForwards } from './adb-forward.mjs';
import { validPackage } from './app-info.mjs';
import { primaryDisplayPower } from './display-power.mjs';
import {
  execute,
  SCREEN_RETRY_MS,
  hierarchyParser,
  quoteAndroid,
  scrcpyEnvironment,
  credentialKind,
} from './device/context.mjs';
export { quoteAndroid, scrcpyEnvironment };
import { adbMethods } from './device/adb.mjs';
import { credentialMethods } from './device/credential.mjs';
import { controlMethods } from './device/control.mjs';
import { wirelessMethods } from './device/wireless.mjs';
export class DeviceManager {
  constructor({ root, dataDir, config, log }) {
    this.root = root;
    this.dataDir = dataDir;
    this.config = config;
    this.log = log;
    this.controls = new Map();
    this.previews = new Map();
    this.connections = new Map();
    this.startingControls = new Map();
    this.screenControlAttempts = new Map();
    this.androidVersions = new Map();
    this.deviceInfo = new Map();
    this.input = new InputMethodGuard({
      dataDir: dataDir || '.',
      shell: (...args) => this.shell(...args),
      log,
    });
  }

  // Installation may bind a serial-less device to this exact ADB transport.
  // Never reuse this weaker, session-only identity for saved unlock credentials.
}

for (const [name, method] of Object.entries({
  ...adbMethods,
  ...credentialMethods,
  ...controlMethods,
  ...wirelessMethods,
}))
  Object.defineProperty(DeviceManager.prototype, name, { value: method, writable: true, configurable: true });
