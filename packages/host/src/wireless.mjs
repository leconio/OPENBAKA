import { t as tr } from '../../i18n/src/index.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import QRCode from 'qrcode';

export function endpoint(host, port) {
  host = String(host || '').replace(/^\[|\]$/g, '');
  const validHost =
    isIP(host) ||
    (!/^[\d.]+$/.test(host) && /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(host));
  if (!validHost || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535)
    throw new Error(tr('host.invalidWirelessAddress'));
  return `${host.includes(':') ? `[${host}]` : host}:${Number(port)}`;
}
export function parseMdnsServices(raw) {
  const result = new Map();
  for (const line of String(raw).split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/),
      match = parts[1]?.match(/^(_adb-tls-(?:pairing|connect)\._tcp)(?:\.local\.?)?$/);
    if (!match || parts.length !== 3) continue;
    const address = parts[2].match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    if (!address) continue;
    const host = address[1] || address[2],
      port = Number(address[3]);
    if (host === '0.0.0.0' || host === '::') continue;
    try {
      const serial = endpoint(host, port);
      const value = { name: parts[0].replace(/\.$/, ''), type: match[1], host, port, address: serial };
      result.set(`${value.type}/${serial}/${value.name}`, value);
    } catch {}
  }
  return [...result.values()];
}

export function findWirelessPhone(phones, address, services = []) {
  const ready = phones.filter((phone) => phone.state === 'device');
  const direct = ready.find((phone) => phone.serial === address);
  if (direct) return direct;
  const normalize = (value) => value.replace(/(?:\.local)?\.?$/i, '').toLowerCase();
  const aliases = new Set(
    services
      .filter((service) => service.type === '_adb-tls-connect._tcp' && service.address === address)
      .map((service) => normalize(service.name + '.' + service.type)),
  );
  const matches = ready.filter((phone) => aliases.has(normalize(phone.serial)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function isWirelessSerial(serial) {
  return (
    typeof serial === 'string' &&
    (serial.includes(':') || /\._adb(?:-tls-connect)?\._tcp(?:\.local)?\.?$/i.test(serial))
  );
}

/** Temporary pairing material lives here, never in Store or diagnostic logs. */
export class WirelessPairing {
  constructor({
    device,
    changed = () => {},
    connected = async () => {},
    ttlMs = 120000,
    connectWaitMs = 15000,
    intervalMs = 1500,
    encode = QRCode.toDataURL,
  }) {
    Object.assign(this, { device, changed, connected, ttlMs, connectWaitMs, intervalMs, encode });
  }
  publicState() {
    const s = this.session;
    return s
      ? {
          id: s.id,
          status: s.status,
          qr: s.qr,
          expiresAt: s.expiresAt,
          paired: s.paired,
          host: s.paired ? s.host : null,
          serial: s.serial || null,
          error: s.error || null,
        }
      : { status: 'idle' };
  }
  async start(id = randomUUID()) {
    this.cancel();
    const s = {
      id,
      name: `kaka-${randomBytes(8).toString('hex')}`,
      password: randomBytes(16).toString('hex'),
      status: 'waiting_scan',
      paired: false,
      expiresAt: Date.now() + this.ttlMs,
      abort: new AbortController(),
      attempts: new Set(),
    };
    this.session = s;
    let qr;
    try {
      qr = await this.encode(`WIFI:T:ADB;S:${s.name};P:${s.password};;`, { width: 260, margin: 2 });
    } catch {
      this.fail(s, tr('host.generateQrCode'));
      return this.publicState();
    }
    if (this.session !== s || s.abort.signal.aborted) {
      s.qr = null;
      return this.publicState();
    }
    s.qr = qr;
    s.expiry = setTimeout(
      () => {
        if (this.session === s && s.status === 'waiting_scan') this.cancel('expired', s.id);
      },
      Math.max(0, s.expiresAt - Date.now()),
    );
    s.expiry.unref?.();
    this.poll(s);
    this.changed();
    return this.publicState();
  }
  poll(s) {
    s.poll = setInterval(() => this.tick().catch(() => {}), this.intervalMs);
    s.poll.unref?.();
    void this.tick().catch(() => {});
  }
  waitForConnection(s) {
    s.status = 'paired';
    const signal = s.abort.signal;
    s.expiry = setTimeout(() => {
      if (!signal.aborted && s.status === 'paired') this.fail(s, tr('host.pairedConnectionAddress'));
    }, this.connectWaitMs);
    s.expiry.unref?.();
    this.changed();
  }
  retry(id) {
    const s = this.session;
    if (!s || s.id !== id || !s.paired || s.status !== 'failed') return this.publicState();
    s.abort = new AbortController();
    s.error = null;
    this.waitForConnection(s);
    this.poll(s);
    return this.publicState();
  }
  async tick() {
    const s = this.session;
    if (!s) return;
    const signal = s.abort.signal;
    if (s.busy === signal || signal.aborted || s.status === 'connected') return;
    if (s.status === 'waiting_scan' && Date.now() >= s.expiresAt) return this.cancel('expired', s.id);
    s.busy = signal;
    try {
      const services = await this.device.discoverWireless(signal);
      if (signal.aborted || this.session !== s) return;
      if (!s.paired) {
        const service = services.find((d) => d.type === '_adb-tls-pairing._tcp' && d.name === s.name);
        if (!service || s.attempts.has(service.address)) return;
        s.attempts.add(service.address);
        s.status = 'pairing';
        s.qr = null;
        s.expiresAt = null;
        clearTimeout(s.expiry);
        this.changed();
        await this.device.pair({
          host: service.host,
          port: service.port,
          code: s.password,
          qr: true,
          signal,
        });
        s.paired = true;
        s.host = service.host;
        s.password = null;
        if (signal.aborted || this.session !== s) return;
        this.waitForConnection(s);
      }
      const targets = services.filter((d) => d.type === '_adb-tls-connect._tcp' && d.host === s.host);
      const target = targets[0];
      if (!target || targets.some((d) => d.address !== target.address) || signal.aborted) return;
      clearTimeout(s.expiry);
      s.status = 'connecting';
      this.changed();
      const devices = await this.device.connect({ host: target.host, port: target.port, signal });
      if (signal.aborted || this.session !== s) return;
      const phone = findWirelessPhone(devices, target.address, targets);
      if (!phone) throw Error(tr('common.wirelessConnectionFailed'));
      s.status = 'connected';
      s.serial = phone.serial;
      clearInterval(s.poll);
      clearTimeout(s.expiry);
      this.changed();
      await this.connected().catch(() => {});
    } catch {
      if (!signal.aborted)
        this.fail(s, s.paired ? tr('common.pairedConnectionFailed') : tr('host.pairingIncompleteGenerate'));
    } finally {
      if (s.busy === signal) s.busy = null;
    }
  }
  fail(s, error) {
    if (this.session !== s || s.abort.signal.aborted) return;
    s.error = error;
    this.cancel('failed', s.id);
  }
  cancel(status = 'canceled', id) {
    const s = this.session;
    if (!s || (id && s.id !== id)) return;
    clearTimeout(s.expiry);
    clearInterval(s.poll);
    s.abort.abort();
    if (s.status !== 'connected') s.status = status;
    s.password = null;
    s.qr = null;
    this.changed();
  }
}
