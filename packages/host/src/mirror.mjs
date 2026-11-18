import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { createConnection } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { t as tr } from '../../i18n/src/index.mjs';
import { mirrorInputMessage, writeMirrorInput } from './mirror-input.mjs';

const exec = promisify(execFile);
const maxPacketBytes = 4 * 1024 * 1024;
const maxFrameBytes = 6 * 1024 * 1024;
const sessionFlag = 1n << 63n;
const configFlag = 1n << 62n;
const keyFlag = 1n << 61n;
const displayOff = Buffer.from([10, 0]); // scrcpy SET_DISPLAY_POWER(false)

function socketReader(socket) {
  const chunks = socket[Symbol.asyncIterator]();
  let buffered = Buffer.alloc(0);
  return async (length) => {
    while (buffered.length < length) {
      const { done, value } = await chunks.next();
      if (done) throw Error('Mirror socket ended');
      buffered = buffered.length ? Buffer.concat([buffered, value]) : value;
    }
    const result = buffered.subarray(0, length);
    buffered = buffered.subarray(length);
    return result;
  };
}

async function openScrcpySocket(port, signal) {
  const until = Date.now() + 6000;
  while (Date.now() < until) {
    signal.throwIfAborted();
    const socket = createConnection({ host: '127.0.0.1', port, signal });
    const read = socketReader(socket);
    socket.setTimeout(700, () => socket.destroy(Error('Mirror handshake timed out')));
    try {
      if ((await read(1))[0] !== 0) throw Error('Unexpected scrcpy handshake');
      socket.setTimeout(0);
      return { socket, read };
    } catch {
      socket.destroy();
      await delay(120, undefined, { signal });
    }
  }
  throw Error('Mirror could not connect');
}

function openControlSocket(port, signal) {
  const socket = createConnection({ host: '127.0.0.1', port, signal });
  socket.on('error', () => {});
  socket.resume();
  return socket;
}

function wakeWithDisplayOff() {
  // scrcpy v5 key events carry action, keycode, repeat count and meta state.
  const down = Buffer.alloc(14);
  down.writeUInt32BE(224, 2); // KEYCODE_WAKEUP
  const up = Buffer.from(down);
  up[1] = 1;
  return Buffer.concat([displayOff, down, up, displayOff]);
}

async function withScrcpyServer(device, serial, signal, video, run) {
  const command = device.scrcpyPath();
  const options = { serial, timeout: 7000 };
  const scid = randomBytes(4);
  scid[0] &= 127;
  const tag = scid.toString('hex');
  const jar = '/data/local/tmp/kakabaka-mirror-' + tag + '.jar';
  let child, first, control, forward, uploaded;
  try {
    signal.throwIfAborted();
    const { stdout } = await exec(command, ['--version'], { windowsHide: true, timeout: 3500, signal });
    const version = stdout.match(/\bscrcpy\s+(5\.\d+\.\d+)\b/)?.[1];
    if (!version) throw Error('Unsupported scrcpy protocol');
    const server =
      process.env.SCRCPY_SERVER_PATH ||
      (path.isAbsolute(command) ? path.join(path.dirname(command), 'scrcpy-server') : null);
    if (!server) throw Error('Mirror server unavailable');
    await access(server);
    signal.throwIfAborted();
    uploaded = true;
    await device.adb(['push', server, jar], options);
    signal.throwIfAborted();
    const port = Number(
      (await device.adb(['forward', 'tcp:0', 'localabstract:scrcpy_' + tag], options)).trim(),
    );
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid mirror port');
    forward = 'tcp:' + port;
    signal.throwIfAborted();
    child = spawn(
      device.adbPath(),
      [
        '-s',
        serial,
        'shell',
        'CLASSPATH=' + jar,
        'app_process',
        '/',
        'com.genymobile.scrcpy.Server',
        version,
        'scid=' + tag,
        'tunnel_forward=true',
        'audio=false',
        'control=true',
        'clipboard_autosync=false',
        'power_on=false',
        'cleanup=false',
        'video=' + video,
        'keep_active=' + video,
        'video_codec=h264',
        // The renderer configures WebCodecs from the actual SPS. Let Android
        // select a supported profile; forcing baseline breaks MuMu encoders.
        'video_codec_options=i-frame-interval:float=1',
        'max_size=1280',
        'max_fps=60',
        'video_bit_rate=4000000',
        'send_device_meta=false',
        'send_dummy_byte=true',
        'send_frame_meta=true',
        'send_stream_meta=true',
        'log_level=warn',
      ],
      { windowsHide: true, stdio: 'ignore', signal },
    );
    child.on('error', () => {});
    first = await openScrcpySocket(port, signal);
    if (video) {
      // The server sends the video codec header after both sockets connect.
      control = openControlSocket(port, signal);
      first.socket.setTimeout(5000, () => first.socket.destroy(Error('Video header timed out')));
      if ((await first.read(4)).toString('ascii') !== 'h264') throw Error('Unexpected video codec');
      first.socket.setTimeout(0);
    } else control = first.socket;
    return await run(control, first.read);
  } finally {
    first?.socket.destroy();
    if (control !== first?.socket) control?.destroy();
    child?.kill();
    if (forward) await device.adb(['forward', '--remove', forward], options).catch(() => {});
    if (uploaded) await device.adb(['shell', 'rm', '-f', jar], options).catch(() => {});
  }
}

export class PhoneMirror {
  constructor(device, emit, inspect) {
    this.device = device;
    this.emit = emit;
    this.inspect = inspect;
    this.credentialEntry = new Set();
  }

  start(serial, id) {
    const previous = this.stop();
    const controller = new AbortController();
    const session = { serial, id, controller, connection: this.device.connection?.(serial) };
    this.session = session;
    session.done = previous
      .then(() => this.run(session))
      .catch(() => {
        if (!controller.signal.aborted && this.session === session) this.emit({ id, serial, type: 'ended' });
      })
      .finally(() => {
        if (this.session === session) this.session = null;
      });
  }

  async stop(id) {
    const session = this.session;
    if (!session || (id && id !== session.id)) return;
    await this.releaseInput(session).catch(() => {});
    session.controller.abort();
    await session.done;
  }

  async frame(serial, signal, after = 0) {
    const session = this.session;
    const deadline = Date.now() + (session?.packets ? 450 : 3600);
    while (this.session === session && session && !session.controller.signal.aborted) {
      signal?.throwIfAborted();
      if (
        session.serial !== serial ||
        session.connection !== this.device.connection(serial) ||
        this.credentialEntry.has(serial)
      )
        break;
      if (session.packets && session.lastPacket > after && Date.now() - session.lastPacket <= 1200) {
        return {
          width: session.width,
          height: session.height,
          packets: session.packets.slice(),
          at: session.lastPacket,
        };
      }
      if (Date.now() >= deadline) break;
      await delay(40, undefined, { signal });
    }
    return null;
  }

  input(serial, input) {
    const session = this.session;
    const valid = () =>
      session &&
      this.session === session &&
      session.serial === serial &&
      session.id === input.id &&
      !session.controller.signal.aborted &&
      session.width === input.width &&
      session.height === input.height;
    if (!valid()) return Promise.reject(Error(tr('common.phoneOrientationChanged')));
    const operation = (session.inputTail || Promise.resolve()).then(async () => {
      if (!valid()) throw Error(tr('common.phoneOrientationChanged'));
      const packet = mirrorInputMessage(input, session.width, session.height);
      if (input.type === 'touch') {
        if (typeof input.gesture !== 'string' || !input.gesture || input.gesture.length > 100)
          throw Error('Invalid mirror gesture');
        if (input.action === 'down') {
          if (session.touch) throw Error('A mirror gesture is already active');
          session.touch = input;
        } else {
          // A cancelled gesture can finish arriving after rotation or handoff.
          if (!session.touch || session.touch.gesture !== input.gesture) return false;
          session.touch = input.action === 'up' || input.action === 'cancel' ? null : input;
        }
      }
      await writeMirrorInput(session, packet);
      return true;
    });
    session.inputTail = operation.catch(() => {});
    return operation;
  }

  releaseInput(session = this.session) {
    if (!session) return Promise.resolve();
    const operation = (session.inputTail || Promise.resolve()).then(async () => {
      const point = session.touch;
      session.touch = null;
      if (point && session.control?.writable && !session.controller.signal.aborted)
        await writeMirrorInput(
          session,
          mirrorInputMessage({ ...point, action: 'cancel' }, session.width, session.height),
        );
    });
    session.inputTail = operation.catch(() => {});
    return operation;
  }

  async turnScreenOff(serial, signal = AbortSignal.timeout(20000)) {
    const options = { serial, signal, timeout: 5000 };
    const readWakefulness = async () => {
      const power = await this.device.shell(['dumpsys', 'power'], options).catch(() => '');
      return power.match(/^\s*mWakefulness=(\w+)\b/m)?.[1];
    };
    const power = await readWakefulness();
    const wake = /^(?:Asleep|Dozing|Dreaming)$/.test(power);
    const turnOff = async (control) => {
      signal.throwIfAborted();
      const message = wake ? wakeWithDisplayOff() : displayOff;
      await new Promise((resolve, reject) =>
        control.write(message, (error) => (error ? reject(error) : resolve())),
      );
      for (let attempt = 0; attempt < 5; attempt++) {
        await delay(wake ? 250 : 100, undefined, { signal });
        const status = await this.device.status(serial, { lightweight: true, signal });
        if (status.screenOff === true && (!wake || (await readWakefulness()) === 'Awake')) return status;
      }
      throw Error(tr('host.turnPhoneScreenCheck'));
    };
    const session = this.session;
    if (session?.serial === serial && session.control?.writable && !session.controller.signal.aborted)
      return turnOff(session.control);
    return withScrcpyServer(this.device, serial, signal, false, turnOff);
  }

  async run(session) {
    const {
      serial,
      controller: { signal },
    } = session;
    await withScrcpyServer(this.device, serial, signal, true, async (control, read) => {
      session.control = control;
      // Android may be logically asleep while its physical panel is already off.
      // Wake its compositor over this same connection, retaining panel-off mode.
      // Ordinary viewing is not blocked when the panel status is unavailable.
      const preparing = this.turnScreenOff(serial, signal).catch(() => {});
      const lifetime = new AbortController();
      const inspecting = AbortSignal.any([signal, lifetime.signal]);
      const inspection = this.inspect
        ? setInterval(() => this.inspect(serial, inspecting).catch(() => {}), 1500)
        : null;
      try {
        await this.stream(session, read);
      } finally {
        clearInterval(inspection);
        lifetime.abort();
        await this.releaseInput(session).catch(() => {});
        await preparing;
      }
    });
  }

  async stream(session, read) {
    const {
      serial,
      id,
      controller: { signal },
    } = session;
    let config = null;
    let needsKey = false;
    while (!signal.aborted) {
      const header = await read(12);
      const flags = header.readBigUInt64BE(0);
      if (flags & sessionFlag) {
        const width = header.readUInt32BE(4);
        const height = header.readUInt32BE(8);
        if (width < 1 || height < 1 || width > 16384 || height > 16384)
          throw Error('Invalid mirror dimensions');
        session.width = width;
        session.height = height;
        session.packets = null;
        await this.releaseInput(session);
        if (!signal.aborted)
          this.emit({
            id,
            serial,
            type: 'format',
            width,
            height,
            inputWidth: width,
            inputHeight: height,
          });
        config = null;
        continue;
      }
      const size = header.readUInt32BE(8);
      if (!size || size > maxPacketBytes) throw Error('Invalid mirror packet size');
      const packet = await read(size);
      if (flags & configFlag) {
        config = packet;
        continue;
      }
      const key = Boolean(flags & keyFlag);
      if (this.credentialEntry.has(serial)) {
        needsKey = true;
        session.packets = null;
        continue;
      }
      if (needsKey && !key) continue;
      needsKey = false;
      if (!signal.aborted) {
        const frame = {
          id,
          serial,
          type: 'packet',
          key,
          timestamp: Number(flags & (keyFlag - 1n)),
          bytes: key && config ? Buffer.concat([config, packet]) : packet,
        };
        if (key) {
          session.packets = [];
          session.packetBytes = 0;
        }
        if (session.packets) {
          session.packetBytes += frame.bytes.length;
          if (session.packetBytes > maxFrameBytes || session.packets.length === 120) session.packets = null;
          else {
            session.packets.push(frame);
            session.lastPacket = Date.now();
          }
        }
        this.emit(frame);
      }
    }
  }
}
