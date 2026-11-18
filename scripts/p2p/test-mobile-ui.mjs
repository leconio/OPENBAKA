import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { projectRoot as root } from '../lib/layout.mjs';

const { chromium } = createRequire(import.meta.url)('playwright-core');
const out = path.resolve(root, process.env.P2P_UI_OUT || 'artifacts/p2p-evidence/ui-unlock-modal');
await fs.mkdir(out, { recursive: true });
const mobile = { width: 393, height: 852 };
const desktop = { width: 1280, height: 900 };
const browser = await chromium.launch({
  headless: true,
  ...(process.env.P2P_CHROMIUM ? { executablePath: process.env.P2P_CHROMIUM } : { channel: 'chrome' }),
});
const checks = [],
  errors = [];
function check(name, value) {
  if (!value) throw Error(name);
  checks.push(name);
}
const read = (file) => fs.readFile(path.join(root, file), 'utf8');
const save = (page, name) => page.screenshot({ path: path.join(out, name + '.png'), fullPage: true });
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const respond = (route, value) => route.fulfill({ json: value });
const assetType = (file) =>
  file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';

async function testViewer() {
  const page = await browser.newPage({ viewport: mobile, hasTouch: true });
  page.on('pageerror', (e) => errors.push(e.message));
  const files = Object.fromEntries(
    await Promise.all(
      ['index.html', 'app.js', 'styles.css'].map(async (name) => [
        name,
        await read('apps/p2p-web/dist/' + name),
      ]),
    ),
  );
  const shareUrl = 'https://p2p-ui.invalid/s/abcdefghijklmnopqrstuvwx#key=fixture-access';
  const accessCode = 'fixture-access';
  const ticket = 'fixture-only';
  let control = true,
    allowedNetwork = true,
    expiresAt = Date.now() + 600000;
  const requests = [];
  await page.route('https://p2p-ui.invalid/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    requests.push({ path: url.pathname, body: req.postData() });
    if (url.pathname === '/api/health') return respond(route, { stun: ['stun:stun.invalid:3478'] });
    if (url.pathname.startsWith('/api/rooms/')) {
      if (expiresAt <= Date.now())
        return route.fulfill({ status: 410, json: { error: '分享已结束或不存在' } });
      if (!url.pathname.startsWith('/api/rooms/abcdefghijklmnopqrstuvwx/'))
        return route.fulfill({ status: 401, json: { code: 'share.open.incomplete' } });
      if (!allowedNetwork)
        return route.fulfill({ status: 410, json: { code: 'share.error.invitationUsed' } });
      const info = { control, deviceName: 'Galaxy S25', expiresAt };
      return respond(route, url.pathname.endsWith('/join') ? { ...info, ticket } : info);
    }
    const assetPath = url.pathname.replace(/^\/p2p\//, '/').slice(1);
    const name = files[assetPath] ? assetPath : 'index.html';
    return route.fulfill({ body: files[name], contentType: assetType(name) });
  });
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const screen = document.querySelector('#screen');
      if (screen) screen.autoplay = false;
    });
    const nativePlay = HTMLMediaElement.prototype.play;
    let rejectFirstPlay = true;
    HTMLMediaElement.prototype.play = function () {
      if (this.id === 'screen' && rejectFirstPlay) {
        rejectFirstPlay = false;
        return Promise.reject(new DOMException('Fixture autoplay rejection', 'NotAllowedError'));
      }
      return nativePlay.call(this);
    };
    const fixture = (window.__fixture = { peer: null, dc: null, signal: [], sent: [], hostPresent: true });
    class Peer {
      constructor() {
        fixture.peer = this;
        this.connectionState = 'new';
        this.iceConnectionState = 'new';
        this.iceGatheringState = 'complete';
      }
      addTransceiver() {}
      createDataChannel() {
        return (fixture.dc = {
          readyState: 'connecting',
          bufferedAmount: 0,
          send(text) {
            fixture.sent.push(JSON.parse(text));
          },
          close() {
            this.readyState = 'closed';
            this.onclose?.();
          },
        });
      }
      createOffer() {
        return Promise.resolve({ type: 'offer', sdp: 'fixture' });
      }
      setLocalDescription() {
        return Promise.resolve();
      }
      async setRemoteDescription() {
        this.connectionState = 'connecting';
        this.iceConnectionState = 'checking';
        const canvas = document.createElement('canvas');
        canvas.width = 590;
        canvas.height = 1280;
        const ctx = canvas.getContext('2d');
        const draw = () => {
          if (this.connectionState === 'closed') return;
          ctx.fillStyle = '#313943';
          ctx.fillRect(0, 0, 590, 1280);
          ctx.fillStyle = '#f5f5f5';
          ctx.textAlign = 'center';
          ctx.font = '500 76px sans-serif';
          ctx.fillText('12:46', 295, 255);
          ctx.fillStyle = '#d6d9de';
          ctx.font = '24px sans-serif';
          ctx.fillText('界面测试画面', 295, 310);
          ctx.fillStyle = '#d6d9de';
          ctx.fillRect(216, 1248, 158, 4);
          requestAnimationFrame(draw);
        };
        draw();
        const track = canvas.captureStream(10).getVideoTracks()[0];
        this.track = track;
        this.ontrack?.({ track, receiver: {} });
        await new Promise((resolve) => setTimeout(resolve, 60));
        fixture.earlyStatus = document.querySelector('#connection').textContent;
        fixture.earlyPlayVisible = !document.querySelector('#play-video').hidden;
        this.connectionState = 'connected';
        this.iceConnectionState = 'connected';
        fixture.dc.readyState = 'open';
        this.onconnectionstatechange?.();
        fixture.dc.onopen?.();
      }
      addIceCandidate() {
        return Promise.resolve();
      }
      getReceivers() {
        return this.track ? [{ track: this.track }] : [];
      }
      getStats() {
        return Promise.resolve(new Map());
      }
      close() {
        this.connectionState = 'closed';
        this.track?.stop();
      }
    }
    class Socket {
      static OPEN = 1;
      constructor() {
        fixture.signalAttempts = (fixture.signalAttempts || 0) + 1;
        this.readyState = 1;
        setTimeout(() => {
          if (fixture.signalClose) {
            this.readyState = 3;
            this.onclose?.({ code: fixture.signalClose });
            return;
          }
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'ready', peer: fixture.hostPresent }) });
        }, 20);
      }
      send(text) {
        const data = JSON.parse(text);
        fixture.signal.push(data);
        if (data.type === 'offer')
          setTimeout(
            () =>
              this.onmessage?.({
                data: JSON.stringify({ type: 'answer', generation: data.generation, sdp: 'fixture' }),
              }),
            10,
          );
      }
      close() {
        this.readyState = 3;
      }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: Peer });
    Object.defineProperty(window, 'WebSocket', { value: Socket });
  });
  const join = async () => {
    if (await page.locator('#join').isVisible()) await page.locator('#join').click();
    else if (!(await page.locator('#viewer').isVisible())) await page.goto(shareUrl);
  };
  const phoneStatus = (data) =>
    page.evaluate((data) => {
      window.__fixture.dc.onmessage({ data: JSON.stringify({ type: 'device-status', ...data }) });
    }, data);
  const status = page.locator('#connection');
  const screen = page.locator('#screen');
  const stage = page.locator('.stage');
  const unlock = page.locator('#unlock-toggle');
  const dialog = page.getByRole('dialog', { name: '唤醒解锁' });
  const feedback = page.locator('#unlock-feedback');
  const fullscreen = page.locator('#fullscreen');
  const secret = page.locator('#unlock-password');
  const settleLayout = () => page.waitForTimeout(150);
  const menuAction = async (id) => {
    await page.locator('#more-toggle').click();
    await page.locator('#' + id).click();
  };
  const testTextEntry = async (name, keyboard = false) => {
    await settleLayout();
    const before = await stage.boundingBox();
    await page.locator('#text-toggle').click();
    await settleLayout();
    check(`${name} exposes text entry`, await page.locator('#phone-text').isVisible());
    check(
      `${name} keeps the entire phone above the input row`,
      await page.evaluate(() => {
        const stage = document.querySelector('.stage').getBoundingClientRect();
        const form = document.querySelector('#text-form').getBoundingClientRect();
        return stage.bottom <= form.top + 1 && form.bottom <= innerHeight && stage.height > 80;
      }),
    );
    await page.locator('#phone-text').fill('输入验证 · ' + name);
    await page.locator('#text-form button[type="submit"]').click();
    check(
      `${name} sends text over the control channel`,
      await page.evaluate((name) => {
        const message = window.__fixture.sent.at(-1);
        return message.type === 'text' && message.text === '输入验证 · ' + name;
      }, name),
    );
    if (keyboard) {
      // Emulate a visual-viewport-only keyboard resize. This is not a physical keyboard test.
      await page.evaluate(() => {
        const viewport = window.visualViewport;
        Object.defineProperty(viewport, 'height', { configurable: true, value: innerHeight - 280 });
        Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 0 });
        viewport.dispatchEvent(new Event('resize'));
      });
      await settleLayout();
      check(
        `${name} fits a simulated visual viewport keyboard`,
        await page.evaluate(() => {
          const form = document.querySelector('#text-form').getBoundingClientRect();
          const stage = document.querySelector('.stage').getBoundingClientRect();
          return form.bottom <= visualViewport.height && stage.bottom <= form.top + 1 && stage.height > 80;
        }),
      );
      await save(page, 'h5-mobile-text-keyboard-simulation');
      await page.evaluate(() => {
        delete window.visualViewport.height;
        delete window.visualViewport.offsetTop;
        window.visualViewport.dispatchEvent(new Event('resize'));
      });
      await settleLayout();
    }
    await save(page, 'h5-text-' + name);
    await page.locator('#text-close').click();
    await settleLayout();
    const after = await stage.boundingBox();
    check(
      `${name} restores the full phone size after closing text`,
      !(await page.locator('#text-form').isVisible()) &&
        (await page.locator('#controls').isVisible()) &&
        Math.abs(before.height - after.height) <= 2 &&
        Math.abs(before.width - after.width) <= 2,
    );
  };
  await page.goto('https://p2p-ui.invalid/');
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [667, 375],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    check(`H5 join page fits ${width}x${height}`, await noOverflow(page));
  }
  await page.setViewportSize(mobile);
  await page.goto(shareUrl, { waitUntil: 'networkidle' });
  await save(page, 'h5-mobile-join');
  await join();
  await page.locator('#play-video').waitFor({ state: 'visible' });
  check(
    'autoplay rejection stays hidden before direct connection',
    await page.evaluate(
      () => window.__fixture.earlyStatus.startsWith('正在连接') && !window.__fixture.earlyPlayVisible,
    ),
  );
  check(
    'video stays laid out while playback waits',
    await screen.evaluate((v) => v.getBoundingClientRect().height > 0),
  );
  check(
    'waiting has one status and one playback action',
    (await page.locator('#viewer [role="status"]:visible').count()) === 1,
  );
  await save(page, 'h5-mobile-playback');
  await page.locator('#play-video').click();
  await page.locator('#controls').waitFor({ state: 'visible' });
  check('unlock is hidden before host authorization', !(await unlock.isVisible()));
  await phoneStatus({ state: 'checking', canUnlock: true });
  check(
    'preparation suspends controls',
    !(await page.locator('#controls').isVisible()) && (await unlock.isDisabled()),
  );
  await phoneStatus({ state: 'unlocked', canUnlock: true, locked: false });
  check(
    'unlock has one direct icon and no inline field',
    (await page.locator('.viewer-actions #unlock-toggle').isVisible()) && !(await secret.isVisible()),
  );
  check(
    'Android navigation is docked to the mirror at mobile size',
    await page.evaluate(() => {
      const stage = document.querySelector('.stage').getBoundingClientRect();
      const dock = document.querySelector('#toolbar').getBoundingClientRect();
      return (
        Math.abs(stage.bottom - dock.top) <= 1 &&
        Math.abs(stage.width - dock.width) <= 1 &&
        [...document.querySelectorAll('[data-key]')].every((key) => key.getBoundingClientRect().height >= 44)
      );
    }),
  );
  const bounds = await screen.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.25, { steps: 9 });
  await page.mouse.up();
  check(
    'the mirror sends one touch start and end with normalized coordinates',
    await page.evaluate(() => {
      const events = window.__fixture.sent.filter(({ type }) => type === 'touch');
      return (
        events.filter(({ action }) => action === 'down').length === 1 &&
        events.filter(({ action }) => action === 'up').length === 1 &&
        events[0].y > 0.7 &&
        events.at(-1).y < 0.3
      );
    }),
  );
  await save(page, 'h5-mobile-viewer');
  await testTextEntry('mobile');
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [375, 667],
    [390, 844],
    [412, 915],
    [667, 375],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(120);
    const layout = await page.evaluate(() => {
      const stage = document.querySelector('.stage').getBoundingClientRect();
      const screen = document.querySelector('#screen').getBoundingClientRect();
      const toolbar = document.querySelector('#toolbar').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        stageWidth: stage.width,
        stageHeight: stage.height,
        screenWidth: screen.width,
        screenHeight: screen.height,
        stageBottom: stage.bottom,
        toolbarTop: toolbar.top,
        toolbarWidth: toolbar.width,
      };
    });
    check(
      `H5 viewer fits ${width}x${height}`,
      !layout.overflow &&
        layout.stageWidth > 80 &&
        layout.stageHeight > 80 &&
        Math.abs(layout.stageWidth - layout.screenWidth) <= 2 &&
        Math.abs(layout.stageHeight - layout.screenHeight) <= 2 &&
        Math.abs(layout.stageBottom - layout.toolbarTop) <= 2 &&
        Math.abs(layout.stageWidth - layout.toolbarWidth) <= 2,
    );
    const box = await stage.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const touch = await page.evaluate(() =>
      window.__fixture.sent.filter(({ type }) => type === 'touch').at(-1),
    );
    check(
      `H5 viewer touch maps at ${width}x${height}`,
      Math.abs(touch.x - 0.5) < 0.03 && Math.abs(touch.y - 0.5) < 0.03,
    );
  }
  await page.setViewportSize(mobile);
  await page.waitForTimeout(120);
  const sentBeforePause = await page.evaluate(() => window.__fixture.sent.length);
  await screen.evaluate((video) => video.pause());
  await status.filter({ hasText: '画面已暂停' }).waitFor();
  await page.locator('[data-key="home"]').evaluate((button) => button.click());
  check(
    'a paused picture stops control messages even if an old button is activated',
    !(await page.locator('#controls').isVisible()) &&
      (await page.evaluate(() => window.__fixture.sent.length)) === sentBeforePause,
  );
  await page.locator('#play-video').click();
  await page.locator('#controls').waitFor({ state: 'visible' });
  await page.locator('#text-toggle').click();
  await page.locator('#phone-text').fill('重连后继续');
  await page.evaluate(() => {
    const peer = window.__fixture.peer;
    peer.connectionState = peer.iceConnectionState = 'failed';
    peer.onconnectionstatechange();
  });
  await page.locator('#controls').waitFor({ state: 'visible' });
  await page.locator('#text-toggle').click();
  check(
    'a new peer in the same share retains ordinary text',
    (await page.locator('#phone-text').inputValue()) === '重连后继续',
  );
  await page.locator('#text-toggle').click();
  await phoneStatus({ state: 'unlocked', canUnlock: true, locked: false });
  await page.evaluate(() => {
    let decoded = 20;
    let received = 20;
    const fixture = window.__fixture;
    fixture.decodeMode = 'static';
    fixture.samples = 0;
    fixture.peer.getStats = async () => {
      fixture.samples++;
      if (fixture.decodeMode === 'stalled') received++;
      if (fixture.decodeMode === 'recovered') decoded = ++received;
      return new Map([
        ['video', { type: 'inbound-rtp', kind: 'video', framesReceived: received, framesDecoded: decoded }],
      ]);
    };
  });
  await page.waitForFunction(() => window.__fixture.samples >= 4);
  check('static frames do not disable phone controls', await page.locator('#controls').isVisible());
  await page.evaluate(() => {
    window.__fixture.decodeMode = 'stalled';
  });
  await status.filter({ hasText: '画面暂时停滞' }).waitFor({ timeout: 7000 });
  check(
    'receiving frames without decoding suspends controls',
    !(await page.locator('#controls').isVisible()),
  );
  await page.evaluate(() => {
    window.__fixture.decodeMode = 'recovered';
  });
  await page.locator('#controls').waitFor({ state: 'visible' });
  check('frame decode resumes without reconnecting', (await status.textContent()).startsWith('已直连'));
  const normalStage = await stage.boundingBox();
  await unlock.click();
  check(
    'normal viewing opens a modal without resizing the stage',
    (await dialog.isVisible()) && JSON.stringify(await stage.boundingBox()) === JSON.stringify(normalStage),
  );
  await page.locator('#unlock-cancel').click();
  await page.setViewportSize(desktop);
  await save(page, 'h5-desktop-viewer');
  await fullscreen.click();
  await page.waitForFunction(() => document.fullscreenElement?.id === 'viewer');
  check('native fullscreen includes the controller', await page.locator('[data-key="back"]').isVisible());
  await page.locator('[data-key="back"]').click();
  check(
    'native fullscreen can send a control',
    await page.evaluate(() =>
      window.__fixture.sent.some((data) => data.type === 'key' && data.key === 'back'),
    ),
  );
  await testTextEntry('native-fullscreen');
  await menuAction('details-toggle');
  check(
    'native fullscreen retains connection details on demand',
    await page.locator('#connection-details').isVisible(),
  );
  await page.locator('#connection-details summary').click();
  await unlock.click();
  check(
    'native fullscreen opens the password modal above the viewer',
    (await dialog.isVisible()) && (await fullscreen.getAttribute('aria-pressed')) === 'true',
  );
  const videoBounds = await screen.boundingBox();
  const controlsSent = await page.evaluate(() => window.__fixture.sent.length);
  await page.mouse.click(videoBounds.x + 8, videoBounds.y + 8);
  check(
    'modal backdrop blocks phone input',
    (await dialog.isVisible()) && (await page.evaluate(() => window.__fixture.sent.length)) === controlsSent,
  );
  await save(page, 'h5-desktop-unlock');
  await page.locator('#unlock-cancel').click();
  await page.waitForFunction(() => document.activeElement?.id === 'unlock-toggle');
  check(
    'cancel returns focus without leaving native fullscreen',
    (await fullscreen.getAttribute('aria-pressed')) === 'true',
  );
  await fullscreen.click();
  await page.waitForFunction(() => !document.fullscreenElement);

  await page.setViewportSize(mobile);
  await page.evaluate(() => {
    document.querySelector('#viewer').requestFullscreen = () =>
      Promise.reject(new DOMException('Fixture browser has no fullscreen', 'NotSupportedError'));
  });
  await fullscreen.click();
  check(
    'viewport fallback expands the controller',
    (await page.locator('#viewer.expanded').isVisible()) && (await noOverflow(page)),
  );
  check(
    'fallback fills the viewport',
    await page.locator('#viewer').evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top === 0 && rect.left === 0 && rect.width === innerWidth && rect.height === innerHeight;
    }),
  );
  await testTextEntry('mobile-fullscreen', true);
  await save(page, 'h5-mobile-fullscreen');
  const expandedStage = await stage.boundingBox();
  await unlock.click();
  check(
    'expanded viewport opens the modal without moving the phone image',
    (await dialog.isVisible()) &&
      (await fullscreen.getAttribute('aria-pressed')) === 'true' &&
      JSON.stringify(await stage.boundingBox()) === JSON.stringify(expandedStage),
  );
  await save(page, 'h5-mobile-unlock');
  await page.setViewportSize({ width: 320, height: 440 });
  check(
    'fullscreen unlock fits a narrow and short viewport',
    (await noOverflow(page)) &&
      (await dialog.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
      })),
  );
  await page.setViewportSize(mobile);
  await secret.fill('24681357');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  check(
    'Escape clears the modal without leaving the expanded viewer',
    (await secret.inputValue()) === '' && (await fullscreen.getAttribute('aria-pressed')) === 'true',
  );
  await unlock.click();
  await page.locator('#unlock-submit').click();
  check(
    'blank password requests wake only',
    await page.evaluate(() => {
      const last = window.__fixture.sent.at(-1);
      return last.type === 'device-unlock' && last.password === '';
    }),
  );
  await phoneStatus({ state: 'locked', canUnlock: true, locked: true });
  check('wake-only result appears inside the modal', (await feedback.textContent()).includes('手机已唤醒'));
  await secret.fill('24681357');
  await page.locator('#unlock-submit').click();
  check(
    'password cleared during pending unlock',
    (await secret.inputValue()) === '' && (await secret.isDisabled()),
  );
  check(
    'pending wake status stays inside the modal',
    (await feedback.textContent()).includes('正在唤醒') && !(await status.textContent()).includes('唤醒'),
  );
  check(
    'unlock password goes over the control channel only',
    (await page.evaluate(() => {
      const encoded = btoa('24681357');
      return (
        window.__fixture.sent.at(-1).password === encoded &&
        !JSON.stringify(window.__fixture.signal).includes(encoded) &&
        !JSON.stringify({ ...sessionStorage, ...localStorage }).includes('24681357') &&
        !location.href.includes('24681357')
      );
    })) &&
      requests.every(
        (req) =>
          !req.body?.includes('24681357') && !req.body?.includes(Buffer.from('24681357').toString('base64')),
      ),
  );
  await phoneStatus({ state: 'retry', canUnlock: true, locked: true });
  check(
    'failed attempt gives one retry message in the modal',
    (await feedback.textContent()).includes('解锁未完成') &&
      !(await status.textContent()).includes('解锁未完成') &&
      (await secret.isEnabled()),
  );
  await secret.fill('24681357');
  await page.locator('#unlock-submit').click();
  await phoneStatus({ state: 'unlocked', canUnlock: true, locked: false });
  check(
    'verified unlock closes the modal and restores navigation',
    !(await dialog.isVisible()) && (await page.locator('#controls').isVisible()),
  );

  await unlock.click();
  await secret.fill('24681357');
  await page.evaluate(() => {
    const peer = window.__fixture.peer;
    peer.connectionState = 'disconnected';
    peer.iceConnectionState = 'disconnected';
    peer.onconnectionstatechange();
  });
  check(
    'transient peer failure keeps the last picture and suspends controls',
    !(await page.locator('#controls').isVisible()) && !(await page.locator('#video-placeholder').isVisible()),
  );
  check(
    'losing the direct connection dismisses the modal and clears the password',
    !(await dialog.isVisible()) && (await secret.inputValue()) === '',
  );
  await page.evaluate(() => {
    const peer = window.__fixture.peer;
    peer.connectionState = peer.iceConnectionState = 'connected';
    peer.oniceconnectionstatechange();
    peer.onconnectionstatechange();
  });
  await page.locator('#controls').waitFor({ state: 'visible' });
  check(
    'same-peer recovery reattaches the live receiver',
    await screen.evaluate(
      (v) => !v.paused && v.srcObject.getVideoTracks()[0] === window.__fixture.peer.track,
    ),
  );
  const ownership = (state) =>
    page.evaluate((state) => {
      window.__fixture.dc.onmessage({
        data: JSON.stringify({ type: 'control-state', managed: true, ...state }),
      });
    }, state);
  await ownership({ mode: 'view', lease: '' });
  check(
    'managed sessions begin as viewers',
    (await page.locator('#take-control').isVisible()) && !(await page.locator('#controls').isVisible()),
  );
  await save(page, 'h5-managed-view');
  await page.locator('#take-control').click();
  check(
    'takeover asks the Host and keeps phone input disabled until its grant',
    (await page.evaluate(() => window.__fixture.sent.at(-1).action)) === 'takeover' &&
      !(await page.locator('#controls').isVisible()),
  );
  await ownership({ mode: 'control', lease: 'synthetic-current-lease' });
  await page.locator('#controls').waitFor({ state: 'visible' });
  await page.locator('[data-key="home"]').click();
  check(
    'managed phone operations carry the current input lease',
    (await page.evaluate(() => window.__fixture.sent.at(-1).lease)) === 'synthetic-current-lease',
  );
  check(
    'managed controls fit without clipping the phone header',
    await page.locator('.viewer-head').evaluate((header) => header.getBoundingClientRect().top >= 0),
  );
  for (const viewport of [{ width: 320, height: 568 }, { width: 667, height: 375 }, mobile]) {
    await page.setViewportSize(viewport);
    await settleLayout();
    check(
      `managed controls leave the phone unobstructed at ${viewport.width}x${viewport.height}`,
      (await noOverflow(page)) &&
        (await page.evaluate(() => {
          const stage = document.querySelector('.stage').getBoundingClientRect();
          const ownership = document.querySelector('#ownership').getBoundingClientRect();
          const button = document.querySelector('#continue-agent').getBoundingClientRect();
          return (
            ownership.bottom <= stage.top &&
            button.height >= 44 &&
            document.elementFromPoint(stage.x + stage.width * 0.3, stage.y + stage.height * 0.95)?.id ===
              'screen'
          );
        })),
    );
    if (viewport.width === 667) await save(page, 'h5-managed-landscape');
  }
  const cdp = await page.context().newCDPSession(page);
  const phone = await screen.boundingBox();
  const touchPoint = { x: phone.x + phone.width * 0.3, y: phone.y + phone.height * 0.95 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  check(
    'touching the formerly covered phone area operates the phone without handing over control',
    await page.evaluate(() => {
      const message = window.__fixture.sent.at(-1);
      return (
        message.type === 'touch' && message.action === 'up' && message.lease === 'synthetic-current-lease'
      );
    }),
  );
  const countBeforeMenu = await page.evaluate(() => window.__fixture.sent.length);
  await page.locator('#more-toggle').click();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  check(
    'dismissing More on the phone does not send an accidental phone touch',
    await page.evaluate(
      (count) => !document.querySelector('#viewer-menu').open && window.__fixture.sent.length === count,
      countBeforeMenu,
    ),
  );
  for (const locale of ['en', 'zh-CN']) {
    await page.locator('#more-toggle').click();
    await page.locator('#viewer-menu [data-lang-toggle]').click();
    check(
      `the mobile menu switches to ${locale}`,
      await page.evaluate(
        (locale) => document.documentElement.lang === locale && !document.querySelector('#viewer-menu').open,
        locale,
      ),
    );
  }
  await save(page, 'h5-managed-control');
  await page.locator('#continue-agent').click();
  check(
    'completion disables input before waiting for the Host',
    (await page.evaluate(() => window.__fixture.sent.at(-1).action)) === 'continue' &&
      !(await page.locator('#controls').isVisible()),
  );
  await ownership({ mode: 'view', lease: '', message: '助手继续执行，仍可查看画面。' });
  check(
    'continuing the Agent retains the live view without phone controls',
    (await page.locator('#take-control').isVisible()) &&
      !(await page.locator('#controls').isVisible()) &&
      (await screen.evaluate((video) => !video.paused)) &&
      (await noOverflow(page)),
  );
  await page.keyboard.press('Escape');
  check('Escape exits in-page fullscreen', (await fullscreen.getAttribute('aria-pressed')) === 'false');
  await page.evaluate(() => {
    const peer = window.__fixture.peer;
    peer.connectionState = 'disconnected';
    peer.iceConnectionState = 'checking';
    peer.onconnectionstatechange();
    peer.getStats = async () =>
      new Map([['fake', { type: 'local-candidate', candidateType: 'srflx', address: '1.1.1.1' }]]);
    const now = Date.now;
    Date.now = () => now() + 6000;
  });
  await page.waitForFunction(() => !document.querySelector('#network-help').hidden);
  check('network hint is tucked behind details', !(await page.locator('#network-help').isVisible()));
  await menuAction('details-toggle');
  check('network hint is available on demand', await page.locator('#network-help').isVisible());
  await fullscreen.click();
  await menuAction('disconnect');
  check(
    'disconnect exits fullscreen and offers reconnection without a password',
    (await page.locator('#join').isVisible()) &&
      (await page.evaluate(() => !document.body.classList.contains('viewer-expanded'))),
  );
  control = false;
  await join();
  await page.waitForFunction(() => document.querySelector('#video-placeholder').hidden);
  await phoneStatus({ state: 'unlocked', canUnlock: true, locked: false });
  check(
    'view-only share excludes actions even with capability message',
    !(await unlock.isVisible()) && !(await page.locator('#controls').isVisible()),
  );
  await menuAction('disconnect');
  await page.evaluate(() => {
    window.__fixture.signalClose = 4409;
    window.__fixture.signalAttempts = 0;
  });
  await join();
  await page.locator('#title').filter({ hasText: '已有访客正在使用' }).waitFor();
  await page.waitForTimeout(3200);
  check(
    'an occupied share explains the conflict and does not retry in the background',
    (await page.locator('#join').isVisible()) &&
      (await page.evaluate(() => window.__fixture.signalAttempts)) === 1,
  );
  await page.evaluate(() => {
    window.__fixture.signalClose = 0;
    window.__fixture.hostPresent = false;
  });
  expiresAt = Date.now() + 8000;
  await join();
  await page.waitForFunction(() => document.querySelector('#connection').textContent === '等待分享者连接');
  check(
    'rejoin while owner is offline clears the previous stream',
    await screen.evaluate((v) => v.srcObject === null),
  );
  await page
    .locator('#title')
    .filter({ hasText: '分享已过期' })
    .waitFor({ state: 'visible', timeout: 11000 });
  check('share expires without a peer connection', !(await page.locator('#join').isVisible()));

  expiresAt = Date.now() + 600000;
  const roomRequests = () => requests.filter((request) => request.path.startsWith('/api/rooms/'));
  const joins = () => requests.filter((request) => request.path.endsWith('/join')).length;
  const waitForConnection = () => page.waitForFunction(() => window.__fixture.dc?.readyState === 'open');
  const waitForInvalidLink = () => page.locator('#title').filter({ hasText: '无法打开分享' }).waitFor();
  await page.goto('about:blank');
  await page.goto(shareUrl);
  await waitForConnection();
  const joinCount = joins();
  check(
    'the viewer keeps the ticket and key out of browser storage',
    await page.evaluate(
      ({ accessCode, ticket }) =>
        !Object.values(sessionStorage).includes(ticket) &&
        !document.cookie &&
        !JSON.stringify({ ...sessionStorage, ...localStorage }).includes(accessCode) &&
        !location.hash &&
        !document.querySelector('#password'),
      { accessCode, ticket },
    ),
  );
  await page.reload();
  await waitForConnection();
  check(
    'reload obtains a new ticket from the network-bound share without submitting the password',
    joins() === joinCount + 1 &&
      JSON.parse(roomRequests().at(-1).body).password === null &&
      !(await page.locator('#join').isVisible()),
  );

  await page.goto('https://p2p-ui.invalid/s/zyxwvutsrqponmlkjihgfedc');
  await waitForInvalidLink();
  check('an incomplete link cannot reuse another room ticket', !(await page.locator('#viewer').isVisible()));
  await page.goto(shareUrl);
  await waitForConnection();
  await menuAction('disconnect');
  await page.reload();
  await waitForConnection();
  check(
    'disconnect can reconnect within the same expiring share',
    JSON.parse(roomRequests().at(-1).body).password === null,
  );

  await join();
  await waitForConnection();
  allowedNetwork = false;
  await page.reload();
  await waitForInvalidLink();
  const rejected = roomRequests().at(-1);
  check(
    'a different network requests a new link without a password form',
    JSON.parse(rejected.body).password === null &&
      !(await page.locator('#join').isVisible()) &&
      (await page.evaluate((value) => !Object.values(sessionStorage).includes(value), ticket)),
  );

  allowedNetwork = true;
  await join();
  await waitForConnection();
  expiresAt = Date.now();
  await page.reload();
  await page.locator('#intro').filter({ hasText: '链接已失效' }).waitFor();
  check(
    'reloading an ended share does not reopen the viewer',
    JSON.parse(roomRequests().at(-1).body).password === null &&
      !(await page.locator('#join').isVisible()) &&
      !(await page.locator('#viewer').isVisible()) &&
      (await page.evaluate((value) => !Object.values(sessionStorage).includes(value), ticket)),
  );
  await page.close();
}

async function testOwner() {
  const page = await browser.newPage({ viewport: desktop });
  page.on('pageerror', (e) => errors.push(e.message));
  const assets = Object.fromEntries(
    await Promise.all(
      ['owner.html', 'owner.css', 'owner.js', 'owner-i18n.js'].map(async (name) => [
        name,
        await read('packages/p2p-host/' + name),
      ]),
    ),
  );
  const serial = 'FIXTURE-NOT-A-REAL-PHONE';
  let unlock = {},
    statusFailure = false,
    share = null,
    credentialRequests = 0,
    tested = 0,
    lastShareBody;
  await page.route('http://owner-ui.invalid/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.pathname === '/api/state' && statusFailure) {
      statusFailure = false;
      return route.fulfill({ status: 503, body: 'not JSON' });
    }
    if (url.pathname === '/api/state')
      return respond(route, {
        directOnly: true,
        unlockAvailable: true,
        devices: [{ serial, name: 'Galaxy S25', unlock }],
        share,
      });
    if (url.pathname === '/api/device-unlock') {
      const payload = req.postDataJSON();
      if (payload.serial !== serial) throw Error('Fixture escaped');
      credentialRequests++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      unlock = payload.mode === 'manual' ? {} : { configured: true, kind: payload.kind };
      return respond(route, { unlock });
    }
    if (url.pathname === '/api/device-unlock/test') {
      if (share) throw Error('Test fixture should have no active share');
      tested++;
      return respond(route, { state: 'unlocked', message: '手机已解锁' });
    }
    if (url.pathname === '/api/network-settings')
      return respond(route, { firewall: 'ready', ipv4: 'optional' });
    if (url.pathname === '/api/share') {
      lastShareBody = req.postDataJSON();
      share = {
        serial,
        url: 'https://p2p-ui.invalid/s/fixture',
        password: 'example-only',
        expiresAt: Date.now() + 600000,
        state: '等待访客连接',
        control: lastShareBody.control,
        viewerUnlock: lastShareBody.viewerUnlock,
      };
      return respond(route, {});
    }
    if (url.pathname === '/api/end') {
      share = null;
      return respond(route, {});
    }
    const file = ['/', '/settings'].includes(url.pathname) ? 'owner.html' : url.pathname.slice(1);
    return route.fulfill({ body: assets[file], contentType: assetType(file) });
  });
  await page.goto('http://owner-ui.invalid/?lang=zh-CN#token=fixture-only', { waitUntil: 'networkidle' });
  statusFailure = true;
  await page.locator('#error').filter({ hasText: '本机服务暂时没有返回有效状态，请重试。' }).waitFor();
  await page.locator('#error').waitFor({ state: 'hidden' });
  check('a successful owner poll clears a transient connection error', true);
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [667, 375],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    check(`owner share page fits ${width}x${height}`, await noOverflow(page));
  }
  await page.setViewportSize(desktop);
  const permission = page.locator('#allow-unlock');
  check('viewer unlock is opt-in for each share', !(await permission.isChecked()));
  await permission.check();
  await page.locator('#control').uncheck();
  check(
    'turning off control also removes unlock permission',
    !(await permission.isVisible()) && !(await permission.isChecked()),
  );
  await page.locator('#control').check();
  await permission.check();
  await page.locator('#start').click();
  await page.locator('#sharing').waitFor({ state: 'visible' });
  check(
    'owner share creation passes explicit unlock permission',
    lastShareBody.viewerUnlock && lastShareBody.control,
  );
  await page.locator('#end').click();
  await page.locator('#create').waitFor({ state: 'visible' });
  check('unlock permission resets after the share', !(await permission.isChecked()));
  check(
    'ending a share announces completion and returns keyboard focus',
    (await page.locator('#share-feedback').textContent()) === '分享已结束。' &&
      (await page.locator('#start').evaluate((button) => button === document.activeElement)),
  );
  await page.locator('#settings-tab').click();
  await page.locator('#unlock-form').waitFor({ state: 'visible' });
  check('settings page stays authorized through navigation', new URL(page.url()).pathname === '/settings');
  await page.locator('#network-check').click();
  await page.locator('#network-results').waitFor({ state: 'visible' });
  check(
    'settings reports the two separate network checks',
    (await page.locator('#firewall-state').textContent()) === '已配置' &&
      (await page.locator('#ipv4-state').textContent()) === '未配置',
  );
  await save(page, 'owner-desktop-settings');
  const password = page.locator('#unlock-secret');
  await password.fill('24681357');
  const response = page.waitForResponse((r) => r.url().endsWith('/api/device-unlock'));
  await page.locator('#unlock-save').click();
  check(
    'owner secret is cleared and save is disabled during submission',
    (await password.inputValue()) === '' && (await page.locator('#unlock-save').isDisabled()),
  );
  await response;
  await page.locator('#unlock-test').click();
  await page.locator('#unlock-state').filter({ hasText: '锁屏后可测试密码' }).waitFor();
  check('owner test works without a share and distinguishes already unlocked', tested === 1);
  await page.setViewportSize(mobile);
  await save(page, 'owner-mobile-settings');
  check('owner settings fits mobile', await noOverflow(page));
  for (const [width, height] of [
    [320, 568],
    [360, 640],
    [667, 375],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(100);
    check(`owner settings fits ${width}x${height}`, await noOverflow(page));
  }
  await page.setViewportSize(mobile);
  unlock = { ...unlock, blocked: true };
  await page.locator('#unlock-state').filter({ hasText: '已暂停' }).waitFor();
  check(
    'owner lockout requires password reentry and stops testing',
    (await password.getAttribute('required')) !== null && (await page.locator('#unlock-test').isDisabled()),
  );
  await page.locator('#unlock-remove').click();
  await page.locator('#unlock-state').filter({ hasText: '并删除锁屏密码' }).waitFor();
  check('owner can remove the saved fixture credential', credentialRequests === 2);
  await page.close();
}

try {
  await testViewer();
  await testOwner();
  check('no browser script errors', errors.length === 0);
  const receipt = {
    at: new Date().toISOString(),
    scope:
      'Chromium UI fixtures, real browser fullscreen, simulated mobile fallback, synthetic video and mock phone/signaling. No physical Safari or secure PIN acceptance.',
    checks,
    errors,
  };
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  await browser.close();
}
