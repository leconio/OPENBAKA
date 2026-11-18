import { t as tr } from '../../i18n/src/index.mjs';
import { validObservationPackage } from './phone-observation.mjs';

export const validPackage = (value) =>
  typeof value === 'string' &&
  value.length <= 240 &&
  /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value);
export function validateAppQuery(args) {
  if (
    !args ||
    Object.keys(args).some((k) => !['device', 'packageName', 'name'].includes(k)) ||
    (!args.packageName && !args.name) ||
    (args.packageName !== undefined && !validPackage(args.packageName)) ||
    (args.name !== undefined &&
      (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 160))
  )
    throw Error(tr('host.providePackageName'));
}
export function parseAppList(result) {
  const invalid = () => Error(tr('host.readAppNames'));
  if (result.isError) throw invalid();
  const text = (result.content || [])
    .filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
  if (text.length > 2 * 1024 * 1024) throw invalid();
  if (result.structuredContent?.apps !== undefined || /^\s*[\[{]/.test(text)) {
    let payload;
    try {
      payload = result.structuredContent?.apps ?? JSON.parse(text);
    } catch {
      throw invalid();
    }
    const apps = Array.isArray(payload) ? payload : payload?.apps;
    if (!Array.isArray(apps) || apps.length > 5000) throw invalid();
    return apps.map((app) => {
      const packageName = app?.packageName || app?.package || app?.bundleId || app?.id;
      if (typeof packageName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,239}$/.test(packageName))
        throw invalid();
      const name = app.name || app.label || app.appName;
      return { name: typeof name === 'string' ? name.slice(0, 240) : packageName, packageName };
    });
  }
  const marker = 'Found these apps on device: ';
  if (!text.startsWith(marker)) throw invalid();
  const body = text.slice(marker.length).trim();
  if (!body) return [];
  const rows = [
    ...body.matchAll(/(?:^|, )(.+?) \(([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+)\)(?=, |$)/g),
  ];
  // Do not infer an absent app from a partially parsed inventory.
  if (!rows.length || rows.map((r) => `${r[1]} (${r[2]})`).join(', ') !== body || rows.length > 5000)
    throw invalid();
  return rows.map((r) => ({ name: r[1].slice(0, 240), packageName: r[2] }));
}
export class AppInfo {
  constructor({ device, inventory, ttlMs = 15000 }) {
    Object.assign(this, { device, inventory, ttlMs });
    this.cache = new Map();
  }
  async list(serial, signal, force = false) {
    const connection = this.device.connection(serial),
      previous = this.cache.get(serial);
    if (!force && connection && previous?.connection === connection && Date.now() - previous.at < this.ttlMs)
      return previous.rows;
    const rows = parseAppList(await this.inventory(serial, signal));
    signal?.throwIfAborted();
    if (this.device.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
    if (connection) this.cache.set(serial, { connection, at: Date.now(), rows });
    return rows;
  }
  async installed(serial) {
    const connection = this.device.connection(serial);
    const user = await this.device.credentialUser(serial);
    if (user === null) throw Error(tr('host.readAppNames'));
    const [raw, labels] = await Promise.all([
      this.device.shell(['cmd', 'package', 'list', 'packages', '--user', String(user)], {
        serial,
        timeout: 8000,
      }),
      this.list(serial, AbortSignal.timeout(8000), true).catch(() => []),
    ]);
    if (this.device.connection(serial) !== connection) throw Error(tr('host.phoneConnectionChanged'));
    const rows = raw
      .trim()
      .split(/\r?\n/)
      .map((row) => row.trim());
    const packages = rows.map((row) => row.slice('package:'.length));
    if (rows.some((row, index) => !row.startsWith('package:') || !validObservationPackage(packages[index])))
      throw Error(tr('host.readAppNames'));
    const names = new Map(labels.map(({ packageName, name }) => [packageName, name]));
    return [...new Set(packages)].map((packageName) => ({
      packageName,
      name: names.get(packageName) || packageName,
    }));
  }
  async get(serial, args, signal) {
    validateAppQuery(args);
    signal?.throwIfAborted();
    let selected;
    if (args.name && !args.packageName) {
      const name = args.name.trim().normalize('NFKC').toLowerCase();
      let rows = await this.list(serial, signal);
      let matches = rows.filter((r) => r.name.normalize('NFKC').toLowerCase() === name);
      if (!matches.length) {
        rows = await this.list(serial, signal, true);
        matches = rows.filter((r) => r.name.normalize('NFKC').toLowerCase() === name);
      }
      const unique = [...new Map(matches.map((r) => [r.packageName, r])).values()];
      if (unique.length !== 1)
        return {
          matched: false,
          reason: unique.length ? 'ambiguous_name' : 'name_not_found',
          candidates: unique.slice(0, 10),
          truncated: unique.length > 10,
        };
      selected = unique[0];
    } else {
      selected = { packageName: args.packageName, name: null };
      // Inventory is optional for a precise package query; native status remains fresh.
      try {
        selected.name =
          (await this.list(serial, signal)).find((r) => r.packageName === args.packageName)?.name || null;
      } catch {
        signal?.throwIfAborted();
      }
    }
    const info = await this.device.getAppInfo(serial, selected.packageName, signal);
    signal?.throwIfAborted();
    return { ...info, name: info.installed ? selected.name : null, matched: true };
  }
}
