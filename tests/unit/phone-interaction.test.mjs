import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { PhonePointer } from '../../apps/desktop/src/renderer/lib/phone/input.ts';
import { PhoneVideo } from '../../apps/desktop/src/renderer/lib/phone/mirror.ts';
import { mirrorInputMessage } from '../../packages/host/src/mirror-input.mjs';
import { PhoneMirror } from '../../packages/host/src/mirror.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

const touch = { type: 'touch', action: 'down', gesture: 'gesture-1', x: 0.25, y: 0.75 };
function fixture() {
  const packets = [];
  const mirror = new PhoneMirror({}, () => {});
  mirror.session = {
    serial: 'A',
    id: 'view-1',
    width: 576,
    height: 1280,
    controller: new AbortController(),
    done: Promise.resolve(),
    control: {
      writable: true,
      write: (packet, done) => {
        packets.push(packet);
        done();
      },
    },
  };
  const input = (args = {}) =>
    mirror.input('A', { id: 'view-1', width: 576, height: 1280, ...touch, ...args });
  return { mirror, packets, input };
}

test('touch packets use scrcpy video coordinates and preserve press, move and release', () => {
  const down = mirrorInputMessage(touch, 576, 1280);
  assert.equal(down.toString('hex'), '0200fffffffffffffffe00000090000003c002400500ffff0000000000000000');
  for (const [action, code, pressure] of [
    ['move', 2, 65535],
    ['up', 1, 0],
    ['cancel', 3, 0],
  ]) {
    const packet = mirrorInputMessage({ ...touch, action, x: 1, y: 1 }, 1280, 576);
    assert.equal(packet[1], code);
    assert.equal(packet.readUInt32BE(10), 1279);
    assert.equal(packet.readUInt32BE(14), 575);
    assert.equal(packet.readUInt16BE(22), pressure);
  }
});

test('scroll fixed-point values and navigation keys match the control protocol', () => {
  const scroll = mirrorInputMessage({ type: 'scroll', x: 0.5, y: 0.5, dx: -1.5, dy: 100 }, 576, 1280);
  assert.equal(scroll.length, 21);
  assert.equal(scroll[0], 3);
  assert.equal(scroll.readUInt32BE(1), 288);
  assert.equal(scroll.readUInt32BE(5), 640);
  assert.equal(scroll.readInt16BE(13), -3072);
  assert.equal(scroll.readInt16BE(15), 32767);
  assert.equal(scroll.readUInt32BE(17), 0);
  for (const [button, key] of [
    ['HOME', 3],
    ['BACK', 4],
    ['APP_SWITCH', 187],
  ]) {
    const packet = mirrorInputMessage({ type: 'key', button });
    assert.equal(packet.length, 28);
    assert.equal(packet.readUInt32BE(2), key);
    assert.equal(packet[15], 1);
    assert.equal(packet.readUInt32BE(16), key);
  }
  for (const args of [
    { ...touch, x: NaN },
    { ...touch, y: -0.1 },
    { ...touch, action: 'toString' },
    { type: 'key', button: 'POWER' },
    { type: 'key', button: 'constructor' },
    { type: 'scroll', x: 0, y: 0, dx: Infinity, dy: 0 },
  ])
    assert.throws(() => mirrorInputMessage(args, 576, 1280));
});

test('a live gesture rejects stale view, device and orientation before input', async () => {
  const { mirror, packets, input } = fixture();
  for (const args of [{ id: 'old-view' }, { width: 1280, height: 576 }]) await assert.rejects(input(args));
  await assert.rejects(mirror.input('B', { ...touch, id: 'view-1', width: 576, height: 1280 }));
  assert.equal(packets.length, 0);
  await input();
  await assert.rejects(input({ gesture: 'second-down' }));
  assert.equal(await input({ action: 'move', gesture: 'old-gesture' }), false);
  await input({ action: 'move', x: 0.8 });
  await input({ action: 'up', x: 0.8 });
  assert.deepEqual(
    packets.map((packet) => packet[1]),
    [0, 2, 1],
  );
  assert.equal(mirror.session.touch, null);
});

test('closing a live view releases a held finger before destroying its control connection', async () => {
  const { mirror, packets, input } = fixture();
  await input();
  await input({ action: 'move', x: 0.8 });
  await mirror.stop('another-view');
  assert.equal(packets.length, 2);
  await mirror.stop('view-1');
  assert.deepEqual(
    packets.map((packet) => packet[1]),
    [0, 2, 3],
  );
  assert.equal(packets[2].readUInt32BE(10), 461);
  assert.equal(mirror.session.touch, null);
  await assert.rejects(input());
});

test('a rotated stream cancels a held finger and publishes format without an ADB size query', async () => {
  const { mirror, packets, input } = fixture();
  const events = [];
  mirror.emit = (event) => events.push(event);
  await input();
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(1n << 63n);
  header.writeUInt32BE(1280, 4);
  header.writeUInt32BE(576, 8);
  const reads = [header];
  await assert.rejects(
    mirror.stream(mirror.session, async () => {
      if (reads.length) return reads.shift();
      throw Error('end of fixture');
    }),
    /end of fixture/,
  );
  assert.deepEqual(
    packets.map((packet) => packet[1]),
    [0, 3],
  );
  assert.equal(packets[1].readUInt16BE(18), 1280);
  assert.deepEqual(events[0], {
    id: 'view-1',
    serial: 'A',
    type: 'format',
    width: 1280,
    height: 576,
    inputWidth: 1280,
    inputHeight: 576,
  });
  await assert.rejects(input({ action: 'move' }));
});

function clock() {
  const frames = new Map();
  let id = 0;
  return {
    request: (run) => {
      frames.set(++id, run);
      return id;
    },
    cancel: (id) => frames.delete(id),
    flush: () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((run) => run(0));
    },
    frames,
  };
}

test('slow input coalesces intermediate moves and sends the final position before release', async () => {
  const timing = clock();
  const sent = [];
  let finishMove;
  const pointer = new PhonePointer(
    async (action, point) => {
      sent.push({ action, ...point });
      if (action === 'move' && !finishMove)
        await new Promise((resolve) => {
          finishMove = resolve;
        });
    },
    assert.fail,
    timing,
  );
  pointer.down({ x: 0.1, y: 0.5 });
  await turn();
  pointer.move({ x: 0.2, y: 0.5 });
  timing.flush();
  await turn();
  for (let i = 3; i <= 9; i++) {
    pointer.move({ x: i / 10, y: 0.5 });
    timing.flush();
  }
  assert.equal(sent.length, 2);
  finishMove();
  await turn();
  timing.flush();
  await turn();
  await pointer.up({ x: 0.95, y: 0.5 });
  assert.deepEqual(
    sent.map((input) => [input.action, input.x]),
    [
      ['down', 0.1],
      ['move', 0.2],
      ['move', 0.9],
      ['move', 0.95],
      ['up', 0.95],
    ],
  );
  assert.equal(timing.frames.size, 0);
});

test('pointer cancellation drops scheduled moves; a failed input is cancelled without replay', async () => {
  const timing = clock();
  const sent = [];
  const errors = [];
  const pointer = new PhonePointer(
    async (action) => {
      sent.push(action);
    },
    (error) => errors.push(error),
    timing,
  );
  pointer.down({ x: 0.1, y: 0.5 });
  await turn();
  pointer.move({ x: 0.2, y: 0.5 });
  await pointer.cancel();
  timing.flush();
  assert.deepEqual(sent, ['down', 'cancel']);
  const broken = new PhonePointer(
    async (action) => {
      sent.push(action);
      if (action === 'move') throw Error('disconnected');
    },
    (error) => errors.push(error),
    timing,
  );
  broken.down({ x: 0, y: 0 });
  await turn();
  broken.move({ x: 0.5, y: 0.5 });
  timing.flush();
  await turn();
  await broken.up({ x: 1, y: 1 });
  assert.deepEqual(sent.slice(2), ['down', 'move', 'cancel']);
  assert.equal(errors.length, 1);
});

test('direct input retains manual ownership and stopping guards without slow phone queries', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/interaction-unit', vault: {} });
  const { mirror, packets } = fixture();
  host.mirror = mirror;
  host.state = { serial: 'A', settings: {}, tasks: [] };
  host.manual = true;
  host.mobile.call = async () => assert.fail('A live move must not invoke Mobile MCP');
  host.device.status = async () => assert.fail('A live move must not query ADB');
  host.changed = () => assert.fail('A live move must not rerender the whole application');
  const args = { ...touch, serial: 'A', id: 'view-1', width: 576, height: 1280 };
  await host.manualInput(args);
  assert.equal(packets.length, 1);
  assert.equal(host.manualPhoneCalls, 0);
  host.manual = false;
  await assert.rejects(host.manualInput({ ...args, action: 'move' }));
  host.manual = true;
  host.activeTask = { status: 'stopping' };
  await assert.rejects(host.manualInput({ ...args, action: 'move' }));
  host.activeTask = null;
  await assert.rejects(host.manualInput({ ...args, serial: 'B', action: 'move' }));
  assert.equal(packets.length, 1);
});

test('returning control to the agent releases the held touch before resuming', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/interaction-unit', vault: {} });
  const { mirror, packets, input } = fixture();
  await input();
  host.mirror = mirror;
  host.state = { serial: 'A', settings: {}, tasks: [] };
  host.manual = true;
  host.device.input.restoreAll = async () => {};
  host.device.sleepDisplay = async () => ({ screenOff: true, locked: false });
  host.changed = () => {};
  host.pump = () => assert.equal(packets.at(-1)[1], 3);
  await host.continueTask();
  assert.equal(host.manual, false);
  assert.deepEqual(
    packets.map((packet) => packet[1]),
    [0, 3],
  );
});

test('decoded bursts present only the newest frame; ordinary packet bursts do not reset the stream', () => {
  const timing = clock();
  const drawn = [],
    decoders = [];
  const original = Object.fromEntries(
    ['document', 'requestAnimationFrame', 'cancelAnimationFrame', 'VideoDecoder', 'EncodedVideoChunk'].map(
      (key) => [key, globalThis[key]],
    ),
  );
  try {
    globalThis.document = {
      createElement: () => ({
        setAttribute: () => {},
        getContext: () => ({ drawImage: (picture) => drawn.push(picture.number) }),
      }),
    };
    globalThis.requestAnimationFrame = timing.request;
    globalThis.cancelAnimationFrame = timing.cancel;
    globalThis.EncodedVideoChunk = class {
      constructor(chunk) {
        Object.assign(this, chunk);
      }
    };
    globalThis.VideoDecoder = class {
      decodeQueueSize = 0;
      state = 'unconfigured';
      constructor(callbacks) {
        this.callbacks = callbacks;
        decoders.push(this);
      }
      configure(config) {
        this.state = 'configured';
        this.config = config;
      }
      decode() {}
      close() {
        this.state = 'closed';
      }
    };
    let presented = 0;
    const video = new PhoneVideo('A', () => presented++, assert.fail);
    const event = (frame) => video.receive({ id: video.id, serial: 'A', ...frame });
    event({ type: 'format', width: 576, height: 1280 });
    const key = {
      type: 'packet',
      key: true,
      timestamp: 0,
      bytes: new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0, 0x1f]),
    };
    event(key);
    const decoder = decoders[0];
    decoder.decodeQueueSize = 8;
    event({ ...key, key: false });
    assert.equal(decoder.state, 'configured');
    const pictures = Array.from({ length: 6 }, (_, number) => ({
      number,
      displayWidth: 576,
      displayHeight: 1280,
      close() {
        this.closed = true;
      },
    }));
    pictures.forEach((picture) => decoder.callbacks.output(picture));
    assert.ok(pictures.slice(0, -1).every((picture) => picture.closed));
    assert.equal(timing.frames.size, 1);
    timing.flush();
    assert.deepEqual(drawn, [5]);
    assert.equal(presented, 1);
    assert.ok(pictures.every((picture) => picture.closed));
    const late = { ...pictures[0], closed: false };
    decoder.callbacks.output(late);
    video.close();
    timing.flush();
    assert.equal(late.closed, true);
    assert.equal(decoder.state, 'closed');
    assert.deepEqual(drawn, [5]);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});
