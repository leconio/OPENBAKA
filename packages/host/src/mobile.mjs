import { t as tr } from '../../i18n/src/index.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { isFastRef } from './android-reader.mjs';
import { AndroidAutomation } from './android-automation.mjs';
import { correctScreenshotGeometry, correctScreenSize } from './android-screenshot-geometry.mjs';
import { bundledMobilecliPath, mobileRuntimeEnvironment } from './runtime-environment.mjs';
import { androidPageState } from './android-page-state.mjs';
import {
  androidObservationMetadata,
  hierarchyFingerprint,
  observationElements,
} from './android-observation.mjs';
import { DOUBLE_TAP, TAP, phonePageChanged, pointTools, unknownPhoneAction } from './phone-touch.mjs';
const require = createRequire(import.meta.url);

function screenDigest(value) {
  const bytes = value.content?.find((part) => part.type === 'image')?.data;
  return !value.isError && bytes ? createHash('sha256').update(bytes).digest('hex') : null;
}

function tapPage(value) {
  if (value.isError) return null;
  const elements = observationElements(value);
  const health = value.structuredContent?.pageState?.kind || androidPageState(elements).kind;
  if (health === 'transition' || health === 'unknown') return null;
  const snapshot = value.structuredContent?.uiSnapshot;
  const fast = snapshot?.backend === 'android-rpc';
  const digest = fast
    ? value[androidObservationMetadata]?.fingerprint
    : hierarchyFingerprint(elements.map(({ ref, ...element }) => element));
  return { elements, health, digest, fast };
}

const numberCoordinate = (value) => (typeof value === 'string' && value.trim() ? Number(value) : value);

export const READ_TOOLS = new Set([
  'mobile_list_available_devices',
  'mobile_get_screen_size',
  'mobile_get_orientation',
  'mobile_list_apps',
  'mobile_get_foreground_app',
  'mobile_take_screenshot',
  'mobile_list_elements_on_screen',
]);
export const ACTION_TOOLS = new Set([
  'mobile_launch_app',
  'mobile_click_on_screen_at_coordinates',
  'mobile_double_tap_on_screen',
  'mobile_long_press_on_screen_at_coordinates',
  'mobile_swipe_on_screen',
  'mobile_type_keys',
  'mobile_press_button',
  'mobile_open_url',
]);
export const ALLOWED_TOOLS = new Set([...READ_TOOLS, ...ACTION_TOOLS]);

const androidAutomationTools = new Set([
  ...pointTools,
  'mobile_list_apps',
  'mobile_get_foreground_app',
  'mobile_list_elements_on_screen',
  'mobile_take_screenshot',
  'mobile_swipe_on_screen',
  'mobile_type_keys',
  'mobile_press_button',
]);

export class MobileClient {
  constructor({ dataDir, device, adbPath, log, onScreenshot, fastReader, touch }) {
    Object.assign(this, { dataDir, adbPath, log, onScreenshot, fastReader, touch });
    this.state = 'stopped';
    this.lastUpstream = new Map();
    if (device) {
      this.androidAutomation = new AndroidAutomation(device, {
        report: (error) => this.log?.('mobile', tr('host.phoneDaemonCleanup', { p0: error.message })),
      });
      // A phone can be reached by multiple desktop profiles. Give this Host's
      // MCP a fresh daemon so its device process inherits this Host's timeout.
      this.cliHomeSuffix = '-' + this.androidAutomation.idleMs;
    }
  }
  mobilecliHome() {
    const local = path.resolve(this.dataDir, 'mobilecli' + (this.cliHomeSuffix || ''));
    const maxSocketLength = process.platform === 'darwin' ? 103 : 107;
    const fitsSocket = (directory) =>
      Buffer.byteLength(path.join(directory, 'daemon.sock')) <= maxSocketLength;
    if (fitsSocket(local)) return local;
    // Keep profiles separate when their full paths do not fit an AF_UNIX socket.
    const key = process.platform === 'win32' ? local.toLowerCase() : local;
    const profile = createHash('sha256').update(key).digest('hex').slice(0, 16);
    const directory = 'kaka-mc-' + profile;
    const temporary = path.resolve(os.tmpdir(), directory);
    return fitsSocket(temporary) ? temporary : path.resolve(os.homedir(), directory);
  }
  async start() {
    if (this.client) return this.tools;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async _start() {
    this.state = 'starting';
    const entry = path.join(
      path.dirname(require.resolve('@mobilenext/mobile-mcp/package.json')),
      'lib',
      'index.js',
    );
    this.transport = new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      stderr: 'pipe',
      env: mobileRuntimeEnvironment({
        adbPath: this.adbPath(),
        cliHome: this.mobilecliHome(),
        androidIdleMs: this.androidAutomation?.idleMs,
      }),
    });
    // Upstream stderr can echo typed text and UI hierarchy. Drain it without
    // copying phone content into the default diagnostic log.
    this.transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'KakaHost', version: '0.1.0' }, { capabilities: {} });
    try {
      await client.connect(this.transport);
      this.tools = (await client.listTools()).tools.filter((t) => ALLOWED_TOOLS.has(t.name));
      this.client = client;
      this.state = 'ready';
      return this.tools;
    } catch (error) {
      this.state = 'failed';
      await client.close().catch(() => {});
      throw error;
    }
  }
  call(
    name,
    args,
    {
      signal: taskSignal,
      around,
      onTiming,
      phoneAction,
      resolvePoint,
      visualPage,
      releaseAutomation = false,
      recordScreenshots = true,
    } = {},
  ) {
    if (!ALLOWED_TOOLS.has(name)) return Promise.reject(new Error(tr('host.phoneToolUnavailable')));
    const { device } = args;
    const state = phoneAction && this.touch?.state(phoneAction.task, device, phoneAction.ownership);
    const action = ACTION_TOOLS.has(name);
    const signal =
      state && action && taskSignal
        ? AbortSignal.any([taskSignal, state.pending.signal])
        : taskSignal || (action && state ? state.pending.signal : undefined);
    const queuedAt = performance.now();
    const run = async () => {
      const timing = { queueMs: performance.now() - queuedAt, connectMs: 0 };
      try {
        signal?.throwIfAborted();
        const connectingAt = performance.now();
        await this.start();
        timing.connectMs = performance.now() - connectingAt;
        // Cancellation after dispatch does not cancel an Android gesture. Wait
        // for the real reply, then stop before dispatching the next command.
        signal?.throwIfAborted();
        const dispatch = async () => {
          const started = performance.now();
          const point = pointTools.has(name);
          const observes = name === 'mobile_list_elements_on_screen' || name === 'mobile_take_screenshot';
          const readDisplay = () => this.touch.display(device, state.connection, signal);
          const plannedPoint =
            point && (args.ref !== undefined || (args.x !== undefined && args.y !== undefined));
          let display,
            sent = false,
            exact = false;
          let frame;
          const guard = () => {
            signal?.throwIfAborted();
            phoneAction?.check();
            if (state && this.touch.device.connection(device) !== state.connection) throw phonePageChanged();
          };
          const upstream = (tool, input) =>
            this.client.callTool({ name: tool, arguments: input }, undefined, {
              timeout: 90000,
            });
          const remember = async (value) => {
            if (!observes || !display || value.isError) return value;
            const current = await readDisplay().catch(() => null);
            guard();
            if (current?.key !== display.key) throw phonePageChanged();
            if (name === 'mobile_take_screenshot') {
              const digest = screenDigest(value);
              if (digest)
                state.frame = { display, digest, kind: 'image', arguments: args, at: this.touch.clock() };
            } else if (args.format !== 'raw') {
              const page = tapPage(value);
              if (page?.digest)
                state.frame = {
                  display,
                  digest: page.digest,
                  fast: page.fast,
                  health: page.health,
                  kind: 'tree',
                  at: this.touch.clock(),
                };
            }
            if (state.frame) {
              state.requiresObservation = false;
              state.uncertain = false;
            }
            return value;
          };
          const send = async (tool, input) => {
            guard();
            if (phoneAction?.beforeDispatch) {
              await phoneAction.beforeDispatch();
              guard();
            }
            if (action) {
              this.fastReader?.markDirty(device);
              sent = true;
            }
            timing.backend = 'mcp';
            return upstream(tool, input);
          };
          try {
            guard();
            frame = state?.frame;
            if (action && state?.uncertain && !resolvePoint) return unknownPhoneAction();
            if (state && (plannedPoint || observes)) {
              if (observes) state.frame = null;
              display = await readDisplay().catch((error) => {
                guard();
                if (plannedPoint) throw error;
                return null;
              });
            }
            if (state?.requiresObservation && plannedPoint && !resolvePoint) throw phonePageChanged();
            if (display && plannedPoint && frame && frame.display.key !== display.key)
              throw phonePageChanged();
            let stablePage;
            if (state && action && state.lastAction) {
              let { due, stableMs, quiet } = this.touch.timing(state, name, display, frame?.digest);
              const waitingAt = this.touch.clock();
              if (plannedPoint && stableMs) {
                const probe = async () => {
                  guard();
                  if (visualPage) return visualPage();
                  if (state.frame?.kind === 'image')
                    return screenDigest(await this.readTapImage(state.frame, signal));
                  return (await this.readTapPage(device, signal, state.frame?.fast))?.digest;
                };
                const observed = !visualPage && frame?.at >= state.lastAction.at ? frame : null;
                const stable = await this.touch.stable(probe, stableMs, signal, observed);
                stablePage = stable.key;
                due = Math.max(due, stable.since + stableMs + quiet);
              }
              await this.touch.pause(due - this.touch.clock(), signal);
              timing.actionWaitMs = this.touch.clock() - waitingAt;
              guard();
            }
            if (name === 'mobile_list_elements_on_screen' && this.fastReader) {
              // Direct reads keep the device service alive; periodically touch
              // the owning CLI daemon as well so its idle timer cannot stop it.
              if (
                this.lastUpstream.has(args.device) &&
                performance.now() - this.lastUpstream.get(args.device) > 60000
              ) {
                await this.client.callTool(
                  { name: 'mobile_get_foreground_app', arguments: { device: args.device } },
                  undefined,
                  { timeout: 90000 },
                );
                this.lastUpstream.set(args.device, performance.now());
                timing.keepAliveRequests = 1;
              }
              const fast = await this.fastReader.read(args.device, args.format, { signal });
              if (fast) {
                Object.assign(timing, fast.timing);
                return await remember(fast.result);
              }
              signal?.throwIfAborted();
            }
            let actualArgs = args;
            const wantsExact = display?.system || state?.frame?.health === 'blocked';
            if (resolvePoint) {
              const { ref, ...rest } = args;
              actualArgs = { ...rest, ...(await resolvePoint()) };
            } else if (isFastRef(args.ref)) {
              if (!this.fastReader || !point) throw phonePageChanged();
              const validatingAt = performance.now();
              const coordinates = await this.fastReader.resolve(device, args.ref, {
                signal,
                display: wantsExact ? undefined : display,
                vary: name === TAP,
                stablePage,
                random: this.touch?.random,
              });
              timing.refValidationMs = performance.now() - validatingAt;
              const { ref, ...rest } = args;
              actualArgs = { ...rest, ...coordinates };
            }
            if (display && plannedPoint && !actualArgs.ref)
              actualArgs = {
                ...actualArgs,
                x: numberCoordinate(actualArgs.x),
                y: numberCoordinate(actualArgs.y),
              };
            if (display && plannedPoint) {
              const verified = await this.verifyTap(
                state,
                display,
                args,
                actualArgs,
                resolvePoint,
                stablePage,
                signal,
              );
              ({ actual: actualArgs, exact } = verified);
            }
            const recheck = async () => {
              const current = await readDisplay();
              if (current.key !== display.key) throw phonePageChanged();
            };
            const result =
              display && plannedPoint && [TAP, DOUBLE_TAP].includes(name) && !exact
                ? await this.touch.runTap({
                    name,
                    args: actualArgs,
                    run: send,
                    recheck,
                    guard,
                    signal,
                    timing,
                  })
                : await send(name, actualArgs);
            this.lastUpstream.set(args.device, performance.now());
            this.fastReader?.noteUpstream(name, args.device);
            if (name === 'mobile_get_screen_size') {
              let orientation;
              try {
                orientation = await this.client.callTool(
                  { name: 'mobile_get_orientation', arguments: { device: args.device } },
                  undefined,
                  { timeout: 8000, signal },
                );
              } catch {
                signal?.throwIfAborted();
              }
              return correctScreenSize(result, orientation);
            }
            if (sent && state && point && result.isError) {
              state.uncertain = true;
              return unknownPhoneAction();
            }
            if (sent && state && point) state.uncertain = false;
            if (phoneAction?.beforeDispatch) {
              const reported = result.structuredContent?.action?.outcome;
              const outcome =
                sent && !result.isError && (reported === undefined || reported === 'confirmed')
                  ? 'confirmed'
                  : 'unknown';
              return { ...result, structuredContent: { ...result.structuredContent, action: { outcome } } };
            }
            return await remember(
              name === 'mobile_take_screenshot' ? correctScreenshotGeometry(result) : result,
            );
          } catch (error) {
            if (sent && state && point && !taskSignal?.aborted) {
              state.uncertain = true;
              return unknownPhoneAction();
            }
            throw error;
          } finally {
            if (sent && state)
              state.lastAction = { at: this.touch.clock(), display, name, page: frame?.digest };
            timing.toolMs = performance.now() - started;
          }
        };
        const guardedAt = performance.now();
        let value;
        try {
          value = around ? await around(dispatch) : await dispatch();
        } finally {
          if (around) timing.inputGuardMs = Math.max(0, performance.now() - guardedAt - (timing.toolMs || 0));
        }
        if (recordScreenshots) {
          for (const item of value.content || [])
            if (item.type === 'image')
              this.onScreenshot?.({
                data: item.data,
                mimeType: item.mimeType,
                capturedAt: new Date().toISOString(),
                serial: args.device,
              });
        }
        if (value[androidObservationMetadata]) delete value[androidObservationMetadata];
        return value;
      } finally {
        onTiming?.(timing);
      }
    };
    return this.exclusive(async () => {
      const tracked =
        device && androidAutomationTools.has(name) && (await this.androidAutomation?.before(device, signal));
      try {
        return await run();
      } finally {
        if (releaseAutomation && tracked) await this.releaseAndroidAutomation(device);
      }
    });
  }
  async readTapPage(device, signal, fast = true) {
    const direct =
      fast &&
      this.fastReader?.preflight &&
      (await this.fastReader.preflight(device, { signal }).catch((error) => {
        signal?.throwIfAborted();
        if (error.code === 'PHONE_PAGE_CHANGED') throw error;
        return null;
      }));
    if (direct) return direct.health === 'transition' || direct.health === 'unknown' ? null : direct;
    const value = await this.client.callTool(
      { name: 'mobile_list_elements_on_screen', arguments: { device } },
      undefined,
      { timeout: 4500, signal },
    );
    return tapPage(value);
  }

  async readTapImage(frame, signal) {
    return this.client.callTool({ name: 'mobile_take_screenshot', arguments: frame.arguments }, undefined, {
      timeout: 4500,
      signal,
    });
  }

  async verifyTap(state, display, original, args, resolvePoint, stablePage, signal) {
    const { device } = args;
    const frame = state.frame;
    let actual = args;
    let exact = display.system || frame?.health === 'blocked';
    if (!resolvePoint && !isFastRef(original.ref)) {
      if (frame?.kind === 'image' && !original.ref) {
        const digest = screenDigest(await this.readTapImage(frame, signal));
        if (!digest || digest !== frame.digest || (stablePage && digest !== stablePage))
          throw phonePageChanged();
      } else if (frame?.kind === 'tree') {
        const fresh = await this.readTapPage(device, signal, frame.fast);
        if (!fresh || frame.digest !== fresh.digest || (stablePage && frame.digest !== stablePage))
          throw phonePageChanged();
        if (original.ref) {
          const element = fresh.elements?.find((item) => item.ref === original.ref && item.enabled);
          if (!element) throw phonePageChanged();
          const { ref, ...rest } = args;
          const { x, y, width, height } = element.rect;
          if (width < 1 || height < 1) throw phonePageChanged();
          actual = {
            ...rest,
            x: Math.min(x + width - 1, Math.round(x + width / 2)),
            y: Math.min(y + height - 1, Math.round(y + height / 2)),
          };
        }
        exact ||= fresh.health === 'blocked';
      } else {
        const fresh = await this.readTapPage(device, signal);
        if (!fresh || original.ref || (stablePage && fresh.digest !== stablePage)) throw phonePageChanged();
        exact ||= fresh.health === 'blocked';
      }
    }
    if (
      ![actual.x, actual.y].every(Number.isFinite) ||
      actual.x < 0 ||
      actual.y < 0 ||
      actual.x >= display.width ||
      actual.y >= display.height
    )
      throw phonePageChanged();
    const freshDisplay = await this.touch.display(device, state.connection, signal);
    if (freshDisplay.key !== display.key) throw phonePageChanged();
    return { actual, exact };
  }
  exclusive(run) {
    const result = (this.chain || Promise.resolve()).catch(() => {}).then(run);
    this.chain = result.catch(() => {});
    return result;
  }
  releaseAutomation() {
    return this.exclusive(() => this.releaseAndroidAutomation());
  }
  async releaseAndroidAutomation(serial) {
    if (!this.androidAutomation?.active) return;
    try {
      if (serial) {
        this.lastUpstream.delete(serial);
        await this.fastReader?.closeSession(serial);
      } else {
        this.lastUpstream.clear();
        await this.fastReader?.close();
      }
    } catch (error) {
      this.log?.('mobile', error);
    }
    await this.androidAutomation.release(serial);
  }
  async close() {
    await this.releaseAutomation();
    const client = this.client;
    this.client = null;
    this.state = 'stopped';
    await this.fastReader?.close();
    this.lastUpstream.clear();
    await client?.close();
    // The upstream daemon shutdown scans every DeviceServer on devices it
    // touched. Let the desktop daemon idle out once our own server is gone.
    if (this.androidAutomation) return;
    const cliHome = this.mobilecliHome();
    const pid = await fs
      .readFile(path.join(cliHome, 'daemon.pid'), 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (pid?.pid) {
      await promisify(execFile)(bundledMobilecliPath(), ['daemon', 'stop'], {
        windowsHide: true,
        timeout: 10000,
        env: mobileRuntimeEnvironment({ adbPath: this.adbPath(), cliHome }),
      }).catch((error) => this.log('mobile', tr('host.phoneDaemonCleanup', { p0: error.message })));
    }
  }
}
