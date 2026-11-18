import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { forwardMatches } from './android-reader.mjs';

const serverClass = 'com.mobilenext.mobilecli.DeviceServer';
const serverSocket = 'localabstract:mobilecli-server';
const commandTimeout = 3000;

// MobileCLI 1.0.22 passes this timeout to the on-device process. A per-host
// value lets us recognize a process we started without stopping a reused server.
export class AndroidAutomation {
  constructor(device, { report }) {
    this.device = device;
    this.report = report;
    this.idleMs = randomInt(600_000, 900_000);
    this.devices = new Map();
  }

  async ownedProcess(serial, connection) {
    const invocation = `app_process / ${serverClass} --idle-timeout-ms=${this.idleMs}`;
    const options = { serial, connection, timeout: commandTimeout };
    const filter = `($2 == 2000 || $2 == 0) && $3 == "app_process" && $4 == "/" && $5 == "${serverClass}"`;
    const command = `rows=$(ps -A -o PID,UID,ARGS) || exit 1
printf '%s\\n' "$rows" | awk '${filter} && $6 == "--idle-timeout-ms=${this.idleMs}" { print $1 }'`;
    const output = await this.device.adb(['shell', command], options);
    const pid = output.trim();
    if (!/^\d+$/.test(pid)) return null;
    const start = await this.device.adb(
      [
        'shell',
        `
[ "$(tr '\\000' ' ' < /proc/${pid}/cmdline 2>/dev/null)" = '${invocation} ' ] || exit 0
awk '{ print $22 }' /proc/${pid}/stat 2>/dev/null || true`,
      ],
      options,
    );
    return /^\d+$/.test(start.trim()) ? { pid, start: start.trim(), invocation } : null;
  }

  async before(serial, signal) {
    signal?.throwIfAborted();
    const connection = this.device.connection(serial);
    if (!connection) return;
    const known = this.devices.get(serial);
    if (known?.connection === connection) return;
    this.devices.delete(serial);
    let previousPorts = null;
    try {
      const forwards = await this.device.forwardList(signal);
      previousPorts = new Set(
        forwards.split(/\r?\n/).flatMap((line) => {
          const [owner, local, target] = line.trim().split(/\s+/);
          return owner === serial && target === serverSocket && /^tcp:\d+$/.test(local)
            ? [Number(local.slice(4))]
            : [];
        }),
      );
    } catch (error) {
      signal?.throwIfAborted();
      this.report(error);
    }
    signal?.throwIfAborted();
    if (this.device.connection(serial) !== connection) return;
    this.devices.set(serial, { connection, previousPorts });
    return true;
  }

  async release(onlySerial) {
    const records = onlySerial
      ? [...this.devices].filter(([serial]) => serial === onlySerial)
      : [...this.devices];
    await Promise.all(
      records.map(async ([serial, record]) => {
        try {
          if (this.device.connection(serial) === record.connection) await this.stop(serial, record);
          this.devices.delete(serial);
        } catch (error) {
          this.report(error);
        }
      }),
    );
  }

  get active() {
    return this.devices.size > 0;
  }

  async stop(serial, { connection, previousPorts }) {
    const options = { serial, connection, timeout: commandTimeout };
    const process = await this.ownedProcess(serial, connection);
    if (!process) return;
    const forwards = previousPorts
      ? await this.device.forwardList().catch((error) => {
          this.report(error);
          return '';
        })
      : '';
    const { pid, start, invocation } = process;
    const isSameProcess = `[ "$(awk '{ print $22 }' /proc/${pid}/stat 2>/dev/null)" = '${start}' ]`;
    const didStop = await this.device.adb(
      [
        'shell',
        `
[ "$(tr '\\000' ' ' < /proc/${pid}/cmdline 2>/dev/null)" = '${invocation} ' ] || exit 0
${isSameProcess} || exit 0
kill -TERM ${pid} && echo stopped`,
      ],
      options,
    );
    if (!didStop.trim()) return;
    const deadline = Date.now() + commandTimeout;
    while ((await this.device.adb(['shell', `${isSameProcess} && echo running; true`], options)).trim()) {
      if (Date.now() >= deadline) throw Error('Android automation process did not exit');
      await delay(50);
    }
    const ports = forwards.split(/\r?\n/).flatMap((line) => {
      const port = Number(line.trim().split(/\s+/)[1]?.replace(/^tcp:/, ''));
      return !previousPorts.has(port) && forwardMatches(line, serial, port) ? [port] : [];
    });
    // MobileCLI creates one forward to its process. Leave ambiguous mappings
    // in place if another client also added a forward during this operation.
    const [port] = ports;
    if (ports.length === 1 && forwardMatches(await this.device.forwardList(), serial, port))
      await this.device.adb(['forward', '--remove', `tcp:${port}`], options);
  }
}
