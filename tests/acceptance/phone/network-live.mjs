import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { DeviceManager } from '../../../packages/host/src/device.mjs';
import { MobileClient } from '../../../packages/host/src/mobile.mjs';
import { PhoneMirror } from '../../../packages/host/src/mirror.mjs';
import { PhoneNetwork } from '../../../packages/host/src/phone-network.mjs';
import { defaultPhoneNetwork } from '../../../packages/host/src/phone-network-detection.mjs';
import { phoneNetworkFixture, controlOriginFixture } from '../../support/phone-network-fixture.mjs';
import { hash, readBuildManifest } from '../../../scripts/lib/layout.mjs';

const serial = 'SERIAL';
const out = path.resolve(process.env.KAKA_TEST_OUT || 'artifacts/qa/phone-network-live');
await fs.mkdir(out, { recursive: true });
const settings = {
  adbPath: process.env.KAKA_ADB_PATH,
  scrcpyPath: process.env.KAKA_SCRCPY_PATH,
  phoneNetworkRoute: 'direct',
};
assert.ok(
  settings.adbPath && path.isAbsolute(settings.adbPath),
  'Set KAKA_ADB_PATH to the existing authorized ADB executable',
);
assert.ok(
  settings.scrcpyPath && path.isAbsolute(settings.scrcpyPath),
  'Set KAKA_SCRCPY_PATH to the existing scrcpy executable',
);
const device = new DeviceManager({
  root: process.cwd(),
  dataDir: path.join(out, 'data'),
  config: () => settings,
  log() {},
});
const mobile = new MobileClient({
  dataDir: path.join(out, 'mobile'),
  adbPath: () => settings.adbPath,
  log() {},
});
let lastPhase;
const ownedSockets = new Set();
const host = {
  root: process.cwd(),
  state: { settings },
  device,
  devices: [],
  changed() {
    for (const session of network.sessions.values()) ownedSockets.add(session.socket);
    const current = network.sessions.get(serial)?.phase;
    if (current !== lastPhase) {
      console.log('Network state:', current || 'off');
      lastPhase = current;
    }
  },
  networkProxy: null,
};
const relayErrors = [];
const network = new PhoneNetwork(host, {
  spawnRelay(...args) {
    const child = spawn(...args);
    child.stderr.on('data', (data) => relayErrors.push(data.toString()));
    return child;
  },
});
const fixture = await phoneNetworkFixture();
const controlOrigin = await controlOriginFixture(process.env.KAKA_TEST_FIXTURE_NODE || process.execPath);
const controlRouting = {};
const checks = [],
  runs = [],
  skipped = [];
const cleanup = {};
// Global ADB/USB fault injection is separate from VPN acceptance. It can
// interrupt every control/reverse connection and is never part of the default run.
const disruptAdb = process.env.KAKA_TEST_ADB_RECONNECT === '1';
const check = (label, condition) => {
  assert.ok(condition, label);
  checks.push(label);
  console.log(label);
};
const shell = (args) => device.shell(args, { serial, timeout: 15000 });
const baseline = {
  wifi: (await shell(['settings', 'get', 'global', 'wifi_on'])).trim(),
  airplane: (await shell(['settings', 'get', 'global', 'airplane_mode_on'])).trim(),
  mobileData: (await shell(['settings', 'get', 'global', 'mobile_data'])).trim(),
  sim: (await shell(['getprop', 'gsm.sim.state'])).trim(),
  night: (await shell(['cmd', 'uimode', 'night'])).match(/Night mode:\s*(\w+)/)?.[1] || 'no',
  font: (await shell(['settings', 'get', 'system', 'font_scale'])).trim(),
};
await fs.writeFile(path.join(out, 'radio-baseline.json'), JSON.stringify(baseline, null, 2));
let succeeded = false;
let controlReverse;
const debuggingConfig = async () => ({
  tcpip: (await shell(['getprop', 'service.adb.tcp.port'])).trim(),
  tls: (await shell(['getprop', 'service.adb.tls.port'])).trim(),
  wireless: (await shell(['settings', 'get', 'global', 'adb_wifi_enabled'])).trim(),
});
const adbBaseline = await debuggingConfig();
const reverseEntries = async () =>
  (await device.adb(['reverse', '--list'], { serial }))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
const reverseBaseline = await reverseEntries();
const controlProbe = async (address, port) => {
  const nonce = randomUUID();
  assert.match(address, /^[\d.]+$/);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  // Keep stdin open while ADB establishes the reverse stream. Immediate EOF
  // can close netcat before its request is forwarded and race mapping cleanup.
  const command = `{ printf 'GET /probe/${nonce} HTTP/1.0\\r\\nHost: ${address}\\r\\n\\r\\n'; sleep 1; } | toybox nc -q 2 -w 5 -W 5 ${address} ${port}`;
  const response = await shell(['sh', '-c', command]);
  assert.ok(
    response.includes('KAKA_NETWORK_ACCEPTANCE ' + nonce),
    'Actual shell control TCP returned its own nonce',
  );
};
const waitConnected = async (timeout = 90000) => {
  const until = Date.now() + timeout;
  while (network.sessions.get(serial)?.phase !== 'connected') {
    if (Date.now() > until) throw Error('Timed out waiting for Android VPN permission/connection');
    await delay(500);
  }
  await delay(1000);
};
const probe = async (name, udp, internet = false) => {
  const nonce = randomUUID();
  const output = await device.shell(
    [
      'am',
      'instrument',
      '-w',
      '-e',
      'host',
      fixture.host,
      '-e',
      'tcpPort',
      String(fixture.tcpPort),
      '-e',
      'udpPort',
      String(fixture.udpPort),
      '-e',
      'nonce',
      nonce,
      '-e',
      'expectUDP',
      String(udp),
      '-e',
      'internet',
      String(internet),
      'io.github.leconio.openbaka.android.networkprobe/com.kakabaka.android.NetworkAcceptance',
    ],
    { serial, timeout: 70000 },
  );
  const text = output.match(/INSTRUMENTATION_RESULT: network=(.*)/)?.[1];
  const result = text ? JSON.parse(text) : { passed: false, output };
  runs.push({ name, ...result });
  await fs.writeFile(path.join(out, 'probe-runs.json'), JSON.stringify(runs, null, 2));
  check(name, result.passed);
};
try {
  host.devices = await device.list();
  check(
    'S25 is connected through USB',
    host.devices.some(
      (phone) => phone.serial === serial && phone.state === 'device' && phone.transport === 'USB',
    ),
  );
  await device.startControl(serial);
  if (process.env.KAKA_TEST_UNLOCK_HELPER) {
    await promisify(execFile)(
      path.resolve('node_modules/electron/dist/electron.exe'),
      [path.resolve(process.env.KAKA_TEST_UNLOCK_HELPER)],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, timeout: 20000 },
    );
  }
  check(
    'phone is unlocked for the initial VPN permission request',
    (await device.status(serial)).locked === false,
  );
  check('physical phone display is off before acceptance', (await device.status(serial)).screenOff === true);
  await device.adb(
    ['install', '-r', path.resolve('.cache/runtime/win32-x64/network/openbaka-network-probe.apk')],
    { serial, timeout: 60000 },
  );
  const controlPort = controlOrigin.port;
  await device.adb(['reverse', '--no-rebind', `tcp:${controlPort}`, `tcp:${controlOrigin.port}`], { serial });
  assert.ok(Number.isInteger(controlPort) && controlPort > 0 && controlPort < 65536);
  controlReverse = `tcp:${controlPort}`;
  await controlProbe('127.0.0.1', controlPort);
  if (baseline.wifi === '1') {
    settings.phoneNetworkRoute = 'app-proxy';
    host.networkProxy = fixture.proxies.http;
    await network.start(serial);
    await waitConnected();
    const target = `${fixture.host}:${fixture.tcpPort}`;
    const count = () => fixture.routes.http.filter((value) => value === target).length;
    const before = count();
    await probe('business app traffic still traverses the selected VPN HTTP proxy', false);
    check('business traffic is not exempted with control traffic', count() > before);
    const afterBusiness = count();
    const controlTarget = `${fixture.host}:${controlOrigin.port}`;
    await controlProbe(fixture.host, controlOrigin.port);
    await controlProbe('127.0.0.1', controlPort);
    controlRouting.businessProxyRequests = afterBusiness - before;
    controlRouting.controlProxyRequests = fixture.routes.http.filter(
      (value) => value === controlTarget,
    ).length;
    check(
      'shell/ADB control TCP and existing reverse bypass the VPN proxy',
      controlRouting.controlProxyRequests === 0,
    );
    await network.stop(serial);
    await controlProbe('127.0.0.1', controlPort);
    check(
      'stopping the VPN preserves the pre-existing control reverse',
      (await reverseEntries()).some((line) => line.includes(controlReverse)),
    );
    settings.phoneNetworkRoute = 'direct';
    fixture.routes.http.length = 0;
  } else {
    skipped.push(
      'Shell control TCP bypass requires an already connected Wi-Fi LAN; no wireless setting was enabled for the test.',
    );
  }
  await shell(['svc', 'wifi', 'disable']);
  await shell(['svc', 'data', 'disable']);
  await shell(['cmd', 'connectivity', 'airplane-mode', 'enable']);
  await delay(1500);
  check('Wi-Fi is off', (await shell(['settings', 'get', 'global', 'wifi_on'])).trim() === '0');
  check(
    'cellular radios are disabled',
    (await shell(['settings', 'get', 'global', 'airplane_mode_on'])).trim() === '1',
  );
  check(
    'phone has no default network before sharing',
    defaultPhoneNetwork(await shell(['dumpsys', 'connectivity'])) === 'offline',
  );
  // Deliberately configure an unusable App proxy. The default phone route must ignore it.
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const originalAdb = device.adb.bind(device),
    originalShell = device.shell.bind(device);
  let canceledActivity = false;
  const cancelStartup = new AbortController();
  device.adb = async (args, options) => {
    const result = await originalAdb(args, options);
    if (args[0] === 'reverse' && args[1] === '--no-rebind') {
      entered.resolve();
      await release.promise;
    }
    return result;
  };
  device.shell = async (args, options) => {
    if (args[0] === 'am' && args[1] === 'start') canceledActivity = true;
    return originalShell(args, options);
  };
  try {
    const starting = network.start(serial, { signal: cancelStartup.signal });
    const canceled = starting.then(
      () => false,
      (error) => error.name === 'AbortError',
    );
    await Promise.race([
      entered.promise,
      starting.then(() => {
        throw Error('Startup missed the cancellation gate');
      }),
    ]);
    cancelStartup.abort();
    release.resolve();
    check(
      'cancellation after real ADB reverse setup prevents the VPN activity and removes the session',
      (await canceled) && !canceledActivity && !network.sessions.has(serial),
    );
    const afterCanceledMappings = await originalAdb(['reverse', '--list'], { serial });
    check(
      'canceled startup removes its owned ADB reverse mapping',
      [...ownedSockets].every((socket) => !afterCanceledMappings.includes(socket)),
    );
  } finally {
    release.resolve();
    device.adb = originalAdb;
    device.shell = originalShell;
  }
  host.networkProxy = { type: 'http', host: '127.0.0.1', port: 1 };
  await network.start(serial);
  console.log('Waiting for VPN permission if this is the first connection.');
  await waitConnected();
  await probe('USB direct: native TCP, UDP, DNS and HTTPS work with Wi-Fi/cellular off', true, true);
  check('direct mode bypasses the App proxy', fixture.routes.http.length === 0);
  await shell([
    'am',
    'start',
    '-W',
    '-n',
    'io.github.leconio.openbaka.android/com.kakabaka.android.MainActivity',
  ]);
  await delay(1000);
  const screen = await device.screenshot(serial);
  await fs.writeFile(path.join(out, 'android-connected.png'), Buffer.from(screen.data, 'base64'));
  settings.phoneNetworkRoute = 'app-proxy';
  host.networkProxy = fixture.proxies.http;
  await network.reconfigure();
  await waitConnected();
  await probe('HTTP upstream: TCP and DNS/HTTPS work, generic UDP is blocked', false, true);
  check(
    'HTTP CONNECT traversed the configured proxy',
    fixture.routes.http.some((target) => target.endsWith(':' + fixture.tcpPort)),
  );
  await shell(['cmd', 'uimode', 'night', 'yes']);
  await shell(['settings', 'put', 'system', 'font_scale', '1.3']);
  await shell([
    'am',
    'start',
    '-W',
    '-n',
    'io.github.leconio.openbaka.android/com.kakabaka.android.MainActivity',
  ]);
  await delay(1400);
  // Reuse the App's observation path. A second `uiautomator dump` process
  // conflicts with MobileCLI's existing Android automation service on S25.
  const observedUI = await mobile.call('mobile_list_elements_on_screen', { device: serial });
  const nativeUI =
    observedUI.content
      ?.filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n') || '';
  check('the Android UI follows the changed proxy route', /App (?:代理|proxy)/i.test(nativeUI));
  const darkScreen = await device.screenshot(serial);
  await fs.writeFile(
    path.join(out, 'android-http-dark-large-font.png'),
    Buffer.from(darkScreen.data, 'base64'),
  );
  await shell(['cmd', 'uimode', 'night', baseline.night]);
  await shell(
    baseline.font === 'null'
      ? ['settings', 'delete', 'system', 'font_scale']
      : ['settings', 'put', 'system', 'font_scale', baseline.font],
  );
  host.networkProxy = fixture.proxies.socks5;
  await network.reconfigure();
  await waitConnected();
  await probe('SOCKS5 upstream: TCP and UDP traverse the proxy', true);
  check(
    'SOCKS5 UDP association forwarded a datagram',
    fixture.routes.udp.some((target) => target.endsWith(':' + fixture.udpPort)),
  );
  await delay(1100);
  check('UDP verification requires a received datagram', network.snapshot().sessions[0].udp === 'verified');
  if (disruptAdb) {
    await device.adb(['reconnect'], { serial, timeout: 8000 });
    await delay(1500);
    const reconnectUntil = Date.now() + 30000;
    do {
      host.devices = await device.list();
      if (host.devices.some((phone) => phone.serial === serial && phone.state === 'device')) break;
      await delay(500);
    } while (Date.now() < reconnectUntil);
    await device.startControl(serial);
    await network.reconcile(host.devices);
    await Promise.all(network.operations.values());
    await waitConnected();
    await probe('reverse tunnel reconnect restores phone networking', true);
    const beforeHttp = fixture.routes.http.length;
    await device.adb(['reconnect'], { serial, timeout: 8000 });
    host.devices = [];
    await network.reconcile([]);
    host.networkProxy = fixture.proxies.http;
    await network.reconfigure();
    check(
      'offline exit changes replace the old relay with a pending HTTP configuration',
      !network.sessions.get(serial).child && network.sessions.get(serial).proxy.type === 'http',
    );
    const returnUntil = Date.now() + 30000;
    do {
      host.devices = await device.list();
      if (host.devices.some((phone) => phone.serial === serial && phone.state === 'device')) break;
      await delay(500);
    } while (Date.now() < returnUntil);
    await device.startControl(serial);
    await network.reconcile(host.devices);
    await Promise.all(network.operations.values());
    await waitConnected();
    await probe(
      'changing the exit while ADB is disconnected reconnects through HTTP with generic UDP blocked',
      false,
      true,
    );
    check(
      'the reconnected phone traverses the newly selected HTTP proxy',
      fixture.routes.http.length > beforeHttp,
    );
  } else {
    skipped.push(
      'Shared ADB reconnect/USB reset deliberately excluded from VPN acceptance; opt in only for a separate platform fault test.',
    );
  }
  await network.stop(serial);
  await delay(1000);
  check(
    'stopping removes the Android default VPN',
    defaultPhoneNetwork(await shell(['dumpsys', 'connectivity'])) === 'offline',
  );
  const reverseEntriesAfterStop = await reverseEntries();
  check(
    'only owned reverse mappings are removed',
    [...ownedSockets].every((socket) => !reverseEntriesAfterStop.join('\n').includes(socket)),
  );
  await controlProbe('127.0.0.1', controlPort);
  check(
    'normal reverse connections survive every VPN route and stop',
    reverseBaseline.every((line) => reverseEntriesAfterStop.includes(line)),
  );
  check(
    'TCP/IP and wireless ADB configuration is unchanged',
    JSON.stringify(await debuggingConfig()) === JSON.stringify(adbBaseline),
  );
  check('physical phone display stays off', (await device.status(serial)).screenOff === true);
  succeeded = true;
} finally {
  await network.close();
  await mobile.close();
  if (controlReverse) await device.adb(['reverse', '--remove', controlReverse], { serial }).catch(() => {});
  await shell(['cmd', 'uimode', 'night', baseline.night]).catch(() => {});
  await shell(
    baseline.font === 'null'
      ? ['settings', 'delete', 'system', 'font_scale']
      : ['settings', 'put', 'system', 'font_scale', baseline.font],
  ).catch(() => {});
  await fs.writeFile(
    path.join(out, 'relay-errors.log'),
    relayErrors.join('').replaceAll(/[a-f0-9]{64}/g, '[redacted]'),
  );
  await shell([
    'cmd',
    'connectivity',
    'airplane-mode',
    baseline.airplane === '1' ? 'enable' : 'disable',
  ]).catch(() => {});
  await shell(['svc', 'data', baseline.mobileData === '1' ? 'enable' : 'disable']).catch(() => {});
  await shell(['svc', 'wifi', baseline.wifi === '1' ? 'enable' : 'disable']).catch(() => {});
  await device.stopControl(serial);
  try {
    const display = await new PhoneMirror(device, () => {}).turnScreenOff(serial);
    cleanup.physicalDisplayOff = display.screenOff === true;
    cleanup.radioSettingsRestored =
      (await shell(['settings', 'get', 'global', 'wifi_on'])).trim() === baseline.wifi &&
      (await shell(['settings', 'get', 'global', 'airplane_mode_on'])).trim() === baseline.airplane &&
      (await shell(['settings', 'get', 'global', 'mobile_data'])).trim() === baseline.mobileData;
    cleanup.debuggingConfigPreserved =
      JSON.stringify(await debuggingConfig()) === JSON.stringify(adbBaseline);
  } catch (error) {
    cleanup.error = error.message;
  }
  if (!cleanup.physicalDisplayOff || !cleanup.radioSettingsRestored || !cleanup.debuggingConfigPreserved) {
    succeeded = false;
    process.exitCode = 1;
  }
  await fixture.close();
  await controlOrigin.close();
  const manifest = await readBuildManifest();
  const runtime = network.runtime();
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        passed: succeeded,
        serial,
        sourceSnapshotId: manifest.sourceSnapshotId,
        apkSha256: hash(await fs.readFile(runtime.apk)),
        relaySha256: hash(await fs.readFile(runtime.executable)),
        baseline,
        checks,
        runs,
        skipped,
        adbDisruptionRequested: disruptAdb,
        adbBaseline,
        cleanup,
        controlRouting,
        harnessRuntime: { node: process.versions.node, electron: process.versions.electron || null },
        controlOriginRuntime: { node: controlOrigin.nodeVersion, executable: controlOrigin.executable },
        proxyRoutes: fixture.routes,
        finishedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
