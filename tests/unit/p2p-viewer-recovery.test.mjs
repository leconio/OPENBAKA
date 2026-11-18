import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { build } from 'esbuild';

// Execute the shipping controller with synthetic DOM/RTC dependencies. These
// tests exercise asynchronous recovery policy, not device or browser acceptance.
const compiled = await build({
  entryPoints: ['apps/p2p-web/controller.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  target: 'es2022',
  platform: 'neutral',
});
const drain = async () => {
  for (let i = 0; i < 6; i++) await new Promise(setImmediate);
};
function viewer({ healthPending = false, hash = '#key=synthetic-review-key', prefix = '' } = {}) {
  const sockets = [],
    sent = [],
    requests = [];
  const storageWrites = [];
  let now = 1800000000000;
  let releaseHealth;
  const health = new Promise((resolve) => {
    releaseHealth = resolve;
  });
  if (!healthPending) releaseHealth();
  class FakeSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      sockets.push(this);
    }
    send(value) {
      sent.push(JSON.parse(value));
    }
    close() {
      this.readyState = 3;
    }
  }
  class FakePeer {
    constructor() {
      this.connectionState = this.iceConnectionState = this.iceGatheringState = 'new';
    }
    addTransceiver() {}
    createDataChannel() {
      return { readyState: 'connecting', bufferedAmount: 0, close() {}, send() {} };
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0\r\n' };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    getReceivers() {
      return [];
    }
    async getStats() {
      return new Map();
    }
    close() {
      this.connectionState = 'closed';
    }
  }
  const location = {
    pathname: prefix + '/s/abcdefghijklmnopqrstuvwx',
    hash,
    search: '',
    protocol: 'https:',
    host: 'example.invalid',
  };
  const sandbox = {
    URLSearchParams,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    console,
    crypto: webcrypto,
    location,
    navigator: { userAgent: 'synthetic unit environment', language: 'zh-CN' },
    history: {
      replaceState() {
        location.hash = '';
      },
    },
    sessionStorage: { setItem: (...args) => storageWrites.push(args) },
    localStorage: { setItem: (...args) => storageWrites.push(args) },
    AbortController,
    document: {
      title: '',
      documentElement: { lang: '' },
      body: { classList: { toggle() {}, remove() {} } },
      fullscreenElement: null,
      hidden: false,
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
    WebSocket: FakeSocket,
    RTCPeerConnection: FakePeer,
    btoa: (value) => Buffer.from(String(value), 'binary').toString('base64'),
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/health') await health;
      return {
        ok: true,
        status: 200,
        json: async () =>
          url === '/api/health'
            ? { ok: true }
            : {
                ticket: 'synthetic-guest-ticket',
                deviceName: 'Synthetic phone',
                expiresAt: now + 900000,
                control: false,
              },
      };
    },
  };
  sandbox.window = sandbox;
  const module = { exports: {} };
  sandbox.module = module;
  sandbox.exports = module.exports;
  vm.runInNewContext(compiled.outputFiles[0].text, sandbox, { filename: 'shipping-p2p-viewer.js' });
  const { createController } = module.exports;
  const controller = createController();
  controller.start();
  return {
    controller,
    store: controller.store,
    sockets,
    sent,
    requests,
    storageWrites,
    sandbox,
    advance: (ms) => {
      now += ms;
    },
    notify: async (data) => {
      await sockets.at(-1).onmessage({ data: JSON.stringify(data) });
      await drain();
    },
    offers: () => sent.filter((m) => m.type === 'offer').length,
  };
}

test('the unified p2p path is used for authentication and WebSocket signaling', async () => {
  const state = viewer({ prefix: '/p2p' });
  await drain();
  assert.equal(state.requests[0].url, '/p2p/api/rooms/abcdefghijklmnopqrstuvwx/join');
  assert.equal(state.sockets[0].url, 'wss://example.invalid/p2p/api/rooms/abcdefghijklmnopqrstuvwx/signal');
  const restored = viewer({ prefix: '/p2p', hash: '' });
  await drain();
  assert.equal(restored.requests[0].url, '/p2p/api/rooms/abcdefghijklmnopqrstuvwx/join');
  assert.deepEqual(JSON.parse(restored.requests[0].options.body), { password: null });
  assert.equal(restored.requests[0].options.credentials, 'omit');
  assert.equal(restored.sockets.length, 1);
});

test('an unresponsive health check cannot block joining and the page stores no credentials', async () => {
  const state = viewer({ healthPending: true });
  await drain();
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(state.storageWrites, []);
  assert.equal(state.store.getState().viewerVisible, true);
  const restored = viewer({ healthPending: true, hash: '' });
  await drain();
  assert.equal(restored.sockets.length, 1, 'refresh should request a new credential from the broker');
});

test('a different network gets a new-link message and the current viewer is closed', async () => {
  const state = viewer();
  await drain();
  state.sockets[0].onclose({ code: 4410 });
  assert.deepEqual(state.storageWrites, []);
  assert.equal(state.store.getState().viewerVisible, false);
  assert.match(state.store.getState().join.intro, /首次观看的网络|original viewing network/);
});

test('three mapping progress notifications each receive a new offer', async () => {
  const state = viewer();
  await drain();
  await state.notify({ type: 'ready', peer: true });
  for (let n = 0; n < 3; n++) await state.notify({ type: 'restart' });
  assert.equal(state.offers(), 4);
  assert.notEqual(state.store.getState().connection.message, '直连未建立');
});

test('mapping recovery can resume after failure attempts are exhausted', async () => {
  const state = viewer();
  await drain();
  await state.notify({ type: 'ready', peer: true });
  for (let n = 0; n < 3; n++) {
    const pc = state.sandbox.__p2p.pc;
    pc.iceConnectionState = 'failed';
    pc.oniceconnectionstatechange();
    await drain();
  }
  assert.equal(state.offers(), 3);
  assert.equal(state.store.getState().connection.message, '直连未建立');
  await state.notify({ type: 'restart' });
  assert.equal(state.offers(), 4);
});

test('mapping notifications remain bounded by a recovery window and manual retry starts a fresh window', async () => {
  const state = viewer();
  await drain();
  await state.notify({ type: 'ready', peer: true });
  await state.notify({ type: 'restart' });
  state.advance(61000);
  await state.notify({ type: 'restart' });
  assert.equal(state.offers(), 2);
  assert.equal(state.store.getState().connection.message, '直连未建立');
  state.controller.manualReconnect();
  await drain();
  await state.notify({ type: 'restart' });
  assert.equal(state.offers(), 4);
});

test('a healthy peer ignores mapping progress instead of replacing its media connection', async () => {
  const state = viewer();
  await drain();
  await state.notify({ type: 'ready', peer: true });
  const pc = state.sandbox.__p2p.pc;
  pc.connectionState = 'connected';
  await state.notify({ type: 'restart' });
  assert.equal(state.offers(), 1);
  assert.equal(state.sandbox.__p2p.pc, pc);
});
