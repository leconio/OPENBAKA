import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { t as tr } from '../../i18n/src/index.mjs';

export const TAP = 'mobile_click_on_screen_at_coordinates';
export const DOUBLE_TAP = 'mobile_double_tap_on_screen';
export const LONG_PRESS = 'mobile_long_press_on_screen_at_coordinates';
export const pointTools = new Set([TAP, DOUBLE_TAP, LONG_PRESS]);

const navigation = new Set([
  'mobile_launch_app',
  'mobile_open_url',
  'mobile_open_settings',
  'mobile_press_button',
]);

export function phonePageChanged() {
  return Object.assign(Error(tr('host.phonePageChanged')), { code: 'PHONE_PAGE_CHANGED' });
}

export function unknownPhoneAction() {
  return {
    isError: true,
    content: [{ type: 'text', text: tr('host.phoneActionOutcomeUnknown') }],
    structuredContent: { action: { outcome: 'unknown' } },
  };
}

export function parseTouchDisplay(output) {
  const primary = output.split(/^\s*Display: mDisplayId=/m).find((value) => /^0(?:\s|$)/.test(value));
  if (!primary) return null;
  const focus = primary.match(/^\s*mCurrentFocus=Window\{([^\r\n}]+)\}/m)?.[1];
  const size =
    primary.match(/\bcur=(\d+)x(\d+)\b/) ??
    primary.match(/\boverrideConfig=\{[^\r\n]*?\bmBounds=Rect\(0, 0 - (\d+), (\d+)\)/);
  const rotation =
    primary.match(/\bmDisplayRotation=ROTATION_(0|90|180|270)\b/)?.[1] ??
    primary.match(/^\s*mRotation=([0-3])\b/m)?.[1];
  if (!focus || !size || rotation === undefined) return null;
  const density = Number(
    primary.match(/\boverrideConfig=\{[^\r\n]*?\b(\d+)dpi\b/)?.[1] ??
      primary.match(/\binit=\d+x\d+\s+(\d+)dpi\b/)?.[1],
  );
  const [, width, height] = size.map(Number);
  if (width < 1 || height < 1) return null;
  const insets = new Map();
  for (const [, l, t, r, b] of primary.matchAll(
    /(?:mType|type)=(?:statusBars|navigationBars|ime|captionBar|displayCutout)\b[^\r\n]*?(?:mFrame|frame)=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\][^\r\n]*?(?:mVisible|visible)=true\b/g,
  )) {
    if (+r > +l && +b > +t) insets.set(`${l},${t},${r},${b}`, { left: +l, top: +t, right: +r, bottom: +b });
  }
  const application = primary.match(/^\s*mFocusedApp=(\S[^\r\n]+)/m)?.[1] || '';
  const visibleInsets = [...insets.values()];
  const key = JSON.stringify([
    focus,
    application,
    rotation,
    width,
    height,
    density,
    [...insets.keys()].sort(),
  ]);
  const system =
    /(?:Keyguard|NotificationShade|BiometricPrompt|permissioncontroller|packageinstaller|intentresolver|com\.android\.systemui)/i.test(
      focus,
    );
  return { key, width, height, density, insets: visibleInsets, system };
}

export class PhoneTouch {
  constructor(device, { clock = () => performance.now(), wait = delay, random = Math.random } = {}) {
    Object.assign(this, { device, clock, wait, random });
    this.tasks = new WeakMap();
  }

  state(task, serial, ownership) {
    const connection = this.device.connection(serial);
    if (!connection) return null;
    let devices = this.tasks.get(task);
    if (!devices) this.tasks.set(task, (devices = new Map()));
    let state = devices.get(serial);
    if (state?.connection !== connection || state.ownership !== ownership) {
      state = {
        connection,
        ownership,
        requiresObservation: !!state || ownership > 0,
        pending: new AbortController(),
      };
      devices.set(serial, state);
    }
    return state;
  }

  async display(serial, connection, signal) {
    const output = await this.device.adb(
      [
        'shell',
        "dumpsys -t 2 window displays | grep -E 'Display: mDisplayId=|init=|overrideConfig=|mCurrentFocus=|mFocusedApp=|mRotation=|(mType|type)=(statusBars|navigationBars|ime|captionBar|displayCutout)'",
      ],
      { serial, connection, signal, timeout: 3500 },
    );
    signal.throwIfAborted();
    if (this.device.connection(serial) !== connection) throw phonePageChanged();
    const display = parseTouchDisplay(output);
    if (!display) throw phonePageChanged();
    return display;
  }

  between(min, max) {
    return Math.round(min + (max - min) * ((this.random() + this.random()) / 2));
  }

  timing(state, name, display, currentPage) {
    const previous = state.lastAction;
    if (!previous) return { due: this.clock(), stableMs: 0 };
    const swiped = previous.name === 'mobile_swipe_on_screen';
    const changed =
      navigation.has(previous.name) ||
      (previous.display && display && display.key !== previous.display.key) ||
      (previous.page && currentPage && previous.page !== currentPage);
    const stability = swiped ? 350 : changed ? 250 : 0;
    const quiet = swiped ? this.between(200, 350) : changed ? this.between(120, 250) : this.between(220, 350);
    return { due: previous.at + stability + quiet, stableMs: pointTools.has(name) ? stability : 0, quiet };
  }

  noteNativeNavigation(task, serial, ownership, name) {
    const state = this.state(task, serial, ownership);
    if (!state) return;
    state.lastAction = { name, at: this.clock(), page: state.frame?.digest };
  }

  async runTap({ name, args, run, recheck, guard, signal, timing }) {
    const hold = (duration) => run(LONG_PRESS, { ...args, duration });
    const report = (result) =>
      result.isError
        ? result
        : {
            ...result,
            content: [
              { type: 'text', text: tr(name === TAP ? 'host.phoneTapSent' : 'host.phoneDoubleTapSent') },
            ],
          };
    const duration = this.between(55, 90);
    timing.touchHoldMs = duration;
    const first = await hold(duration);
    if (name === TAP || first.isError) return report(first);
    const up = this.clock();
    try {
      const gap = this.between(90, 120);
      await recheck();
      await this.pause(gap - (this.clock() - up), signal);
      guard();
      // A slow preflight must not turn a double tap into a late second click.
      if (this.clock() - up > 175) throw phonePageChanged();
      timing.doubleTapGapMs = this.clock() - up;
      return report(await hold(this.between(55, 90)));
    } catch (error) {
      if (signal.aborted) throw error;
      return unknownPhoneAction();
    }
  }

  async pause(ms, signal) {
    signal.throwIfAborted();
    if (ms > 0) await this.wait(ms, undefined, { signal });
    signal.throwIfAborted();
  }

  async stable(probe, stableMs, signal, observed) {
    const deadline = this.clock() + 2000;
    let previous = observed?.digest,
      since = observed?.at ?? this.clock();
    for (;;) {
      const current = await probe();
      const at = this.clock();
      if (current && previous === current && at - since >= stableMs) return { key: current, since };
      if (!current || previous !== current) since = at;
      previous = current;
      if (this.clock() >= deadline) throw phonePageChanged();
      await this.pause(60, signal);
    }
  }

  interrupt(task) {
    for (const state of this.tasks.get(task)?.values() || []) {
      state.frame = null;
      state.requiresObservation = true;
      state.pending.abort(Error(tr('host.phoneChangedDuringManual')));
      state.pending = new AbortController();
    }
  }

  invalidate(task, serial) {
    const state = this.tasks.get(task)?.get(serial);
    if (state) {
      state.frame = null;
      state.requiresObservation = true;
    }
  }
}
