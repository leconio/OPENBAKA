import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import {
  normalizeHierarchy,
  hierarchyFingerprint,
  formatObservation,
  redactRawHierarchy,
  androidObservationMetadata,
} from './android-observation.mjs';
import { androidPageState } from './android-page-state.mjs';
import { androidTapPoint } from './android-tap-point.mjs';
import { phonePageChanged } from './phone-touch.mjs';

const require = createRequire(import.meta.url);
const TARGET = 'localabstract:mobilecli-server';
export const isFastRef = (ref) => typeof ref === 'string' && /^@k[0-9a-f]+_\d+$/.test(ref);
export const forwardMatches = (text, serial, port) =>
  text.split(/\r?\n/).some((line) => {
    const [owner, local, remote] = line.trim().split(/\s+/);
    return owner === serial && local === `tcp:${port}` && remote === TARGET;
  });

// Read-only adapter to MobileCLI 1.0.22's existing device server. It cannot
// dispatch gestures, install agents, change accessibility settings or launch
// a server. Native MCP still owns every phone action and server lifecycle.
export class AndroidReader {
  constructor({ device, enabled = () => true, request, compatible, quietMs = 50, settleMs = 600 }) {
    Object.assign(this, { device, enabled, quietMs, settleMs });
    this.request = request || ((...args) => this.rpc(...args));
    this.compatible = compatible || (() => this.supportedVersion());
    this.sessions = new Map();
    this.seen = new Set();
    this.dirty = new Set();
    this.backoff = new Map();
    this.state = 'idle';
  }
  async supportedVersion() {
    if (this.versionSupported !== undefined) return this.versionSupported;
    try {
      const entry = path.dirname(require.resolve('@mobilenext/mobile-mcp/package.json'));
      const { Mobilecli } = require(path.join(entry, 'lib/mobilecli.js'));
      const metadata = JSON.parse(
        await fs.readFile(path.join(path.dirname(Mobilecli.getMobilecliPath()), 'package.json'), 'utf8'),
      );
      this.versionSupported = metadata.version === '1.0.22';
    } catch {
      this.versionSupported = false;
    }
    return this.versionSupported;
  }
  noteUpstream(name, serial) {
    if (!serial) return;
    this.seen.add(serial);
    if (name === 'mobile_list_elements_on_screen') {
      const session = this.sessions.get(serial);
      if (session) session.snapshot = null;
    }
  }
  markDirty(serial) {
    if (serial) this.dirty.add(serial);
  }
  async mapping(serial, port) {
    return forwardMatches(await this.forwardList(), serial, port);
  }
  async forwardList() {
    return this.device.forwardList
      ? this.device.forwardList()
      : this.device.adb(['forward', '--list'], { timeout: 5000 });
  }
  async rpc(port, method, params, signal) {
    // No caller-supplied method, destination or URL is ever accepted here.
    if (
      !['device.version', 'device.dump.ui'].includes(method) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      throw Error('read-rpc');
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 'kaka-read', method, params }),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error('read-response');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.jsonrpc !== '2.0' || body.id !== 'kaka-read' || body.error || !Object.hasOwn(body, 'result'))
      throw Error('read-response');
    return { value: body.result, bytes };
  }
  async session(serial, signal) {
    const connection = this.device.connection(serial);
    if (!this.enabled() || !this.seen.has(serial) || !connection || !(await this.compatible())) return null;
    const serverAddress = process.env.ANDROID_ADB_SERVER_ADDRESS;
    const serverSocket = process.env.ADB_SERVER_SOCKET;
    if (
      (serverAddress && !['localhost', '127.0.0.1', '::1'].includes(serverAddress)) ||
      (serverSocket && !/^tcp:(localhost|127\.0\.0\.1):\d+$/.test(serverSocket))
    )
      return null;
    const blocked = this.backoff.get(serial);
    if (blocked?.connection === connection && blocked.until > Date.now()) return null;
    let session = this.sessions.get(serial);
    if (session?.connection !== connection) {
      await this.closeSession(serial);
      session = null;
    }
    if (session) return session;
    const forwards = await this.forwardList();
    if (
      !forwards.split(/\r?\n/).some((line) => {
        const [owner, , remote] = line.trim().split(/\s+/);
        return owner === serial && remote === TARGET;
      })
    )
      return null;
    signal?.throwIfAborted();
    const port = Number(
      (await this.device.adb(['forward', 'tcp:0', TARGET], { serial, timeout: 5000 })).trim(),
    );
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('read-forward');
    session = { port, connection, nonce: randomBytes(5).toString('hex'), sequence: 0, snapshot: null };
    this.sessions.set(serial, session);
    if (!(await this.mapping(serial, port))) throw Error('read-binding');
    const version = await this.request(port, 'device.version', undefined, signal);
    if (!/^[a-f0-9]{64}$/.test(version.value?.dexSha256 || '')) throw Error('read-version');
    this.state = 'ready';
    return session;
  }
  async capture(serial, session, full, signal, timing, includeLayout = false) {
    const before = performance.now();
    if (this.device.connection(serial) !== session.connection || !(await this.mapping(serial, session.port)))
      throw Error('read-binding');
    timing.bindingMs = (timing.bindingMs || 0) + performance.now() - before;
    const start = performance.now();
    const raw = await this.request(session.port, 'device.dump.ui', { waitUntilIdle: 0, full }, signal);
    const normalized = normalizeHierarchy(raw.value, { includeLayout });
    timing.fetchMs += performance.now() - start;
    timing.readSnapshots++;
    timing.rawBytes += raw.bytes;
    const after = performance.now();
    if (this.device.connection(serial) !== session.connection || !(await this.mapping(serial, session.port)))
      throw Error('read-binding');
    timing.bindingMs += performance.now() - after;
    return { ...normalized, raw: raw.value, fingerprint: hierarchyFingerprint(normalized.elements) };
  }
  async read(serial, format = 'text', { signal } = {}) {
    const timing = { backend: 'android-rpc', fetchMs: 0, settleMs: 0, readSnapshots: 0, rawBytes: 0 };
    try {
      const session = await this.session(serial, signal);
      if (!session) return null;
      if (!(await this.mapping(serial, session.port))) throw Error('read-binding');
      const started = performance.now();
      let current = await this.capture(serial, session, format === 'raw', signal, timing);
      let settled =
        androidPageState(current.elements).kind !== 'transition' &&
        !this.dirty.has(serial) &&
        session.snapshot?.fingerprint === current.fingerprint;
      for (
        let attempt = 0;
        !settled &&
        attempt < (androidPageState(current.elements).kind === 'transition' ? 8 : 4) &&
        performance.now() - started < this.settleMs;
        attempt++
      ) {
        const pause = performance.now();
        await delay(this.quietMs, undefined, { signal });
        timing.settleMs += performance.now() - pause;
        const next = await this.capture(serial, session, format === 'raw', signal, timing);
        settled =
          androidPageState(next.elements).kind !== 'transition' && current.fingerprint === next.fingerprint;
        current = next;
      }
      // A forward rebound to another phone is never allowed to return UI data.
      if (
        this.device.connection(serial) !== session.connection ||
        !(await this.mapping(serial, session.port))
      )
        throw Error('read-binding');
      signal?.throwIfAborted();
      if (settled) this.dirty.delete(serial);
      const { raw, ...normalized } = current;
      const snapshot = {
        ...normalized,
        prefix: `@k${session.nonce}${(++session.sequence).toString(16)}`,
        settled,
        capturedAt: new Date().toISOString(),
      };
      session.snapshot = format === 'raw' ? null : snapshot;
      const text =
        format === 'raw' ? JSON.stringify(redactRawHierarchy(raw)) : formatObservation(snapshot, format);
      timing.outputBytes = Buffer.byteLength(text);
      timing.omittedNodes = current.omitted;
      return {
        result: {
          [androidObservationMetadata]: { fingerprint: snapshot.fingerprint },
          content: [{ type: 'text', text }],
          structuredContent: {
            uiSnapshot: { backend: 'android-rpc', settled, prefix: snapshot.prefix },
            pageState: androidPageState(current.elements),
          },
        },
        timing,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      this.backoff.set(serial, { connection: this.device.connection(serial), until: Date.now() + 30000 });
      await this.closeSession(serial);
      this.state = 'fallback';
      return null;
    }
  }
  observedSnapshot(serial, prefix) {
    const session = this.sessions.get(serial);
    if (!prefix || session?.snapshot?.prefix !== prefix) return null;
    return session.connection === this.device.connection(serial) ? session.snapshot : null;
  }

  async resolve(serial, ref, { signal, display, vary = false, random, stablePage } = {}) {
    const session = this.sessions.get(serial);
    const snapshot = session?.snapshot;
    const stale = phonePageChanged;
    if (
      !snapshot ||
      !isFastRef(ref) ||
      !ref.startsWith(snapshot.prefix + '_') ||
      this.device.connection(serial) !== session.connection
    )
      throw stale();
    const index = Number(ref.slice(snapshot.prefix.length + 1)) - 1;
    const element = snapshot.elements[index];
    if (!element || !element.enabled || !(await this.mapping(serial, session.port))) throw stale();
    const timing = { fetchMs: 0, readSnapshots: 0, rawBytes: 0 };
    const current = await this.capture(serial, session, false, signal, timing);
    if (
      current.fingerprint !== snapshot.fingerprint ||
      (stablePage && stablePage !== current.fingerprint) ||
      !(await this.mapping(serial, session.port))
    )
      throw stale();
    signal?.throwIfAborted();
    if (display) {
      // The regular dump omits the keyboard. Use the full window list to check
      // that the target is still inside a visible part of its window.
      const full = await this.capture(serial, session, true, signal, timing, true);
      const same = (candidate) =>
        candidate.type === element.type &&
        candidate.package === element.package &&
        candidate.identifier === element.identifier &&
        candidate.text === element.text &&
        candidate.label === element.label &&
        candidate.enabled &&
        candidate.clickable === element.clickable &&
        candidate.longClickable === element.longClickable &&
        candidate.editable === element.editable &&
        candidate.checkable === element.checkable &&
        candidate.checked === element.checked &&
        Object.keys(element.rect).every((key) => candidate.rect[key] === element.rect[key]);
      const matches = full.elements.flatMap((candidate, i) => (same(candidate) ? [i] : []));
      if (matches.length !== 1) throw stale();
      const point = androidTapPoint(full, matches[0], display, { vary, random });
      if (!point) throw stale();
      signal?.throwIfAborted();
      return point;
    }
    const { x, y, width, height } = element.rect;
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  }
  async preflight(serial, { signal } = {}) {
    const session = await this.session(serial, signal);
    if (!session) return null;
    const timing = { fetchMs: 0, readSnapshots: 0, rawBytes: 0 };
    const current = await this.capture(serial, session, false, signal, timing);
    return {
      digest: current.fingerprint,
      health: androidPageState(current.elements).kind,
    };
  }
  async closeSession(serial) {
    const session = this.sessions.get(serial);
    this.sessions.delete(serial);
    if (session && (await this.mapping(serial, session.port).catch(() => false)))
      await this.device
        .adb(['forward', '--remove', `tcp:${session.port}`], { serial, timeout: 5000 })
        .catch(() => {});
  }
  async close() {
    for (const serial of [...this.sessions.keys()]) await this.closeSession(serial);
    this.seen.clear();
    this.dirty.clear();
    this.backoff.clear();
    this.state = 'idle';
  }
}
