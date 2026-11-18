import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { projectRoot as root } from '../lib/layout.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const runtime = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8'));
const local = 'http://' + runtime.listen;
async function owner() {
  return fetch(local + '/api/state', { headers: { 'X-Kaka-Admin': runtime.adminToken } }).then((r) =>
    r.json(),
  );
}
const state = await owner();
if (!state.share) throw Error('Create a real phone sharing session before browser acceptance.');
const out = path.join(root, 'artifacts/p2p-evidence/ui');
await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.P2P_CHROMIUM || 'chromium',
});
const errors = [],
  checks = [];
let context;
try {
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(state.share.url, { waitUntil: 'networkidle', timeout: 30000 });
  await page.screenshot({ path: path.join(out, 'desktop-password.png'), fullPage: true });
  await page.evaluate(() => {
    window.__presentedFrames = 0;
    const v = document.querySelector('#screen');
    const tick = () =>
      v.requestVideoFrameCallback(() => {
        window.__presentedFrames++;
        tick();
      });
    tick();
  });
  await page.waitForFunction(() => window.__p2p?.pc?.connectionState === 'connected', undefined, {
    timeout: 35000,
  });
  checks.push({ name: 'real browser to Pion peer connection', passed: true });
  await page.waitForFunction(
    async () => {
      const pc = window.__p2p?.pc;
      if (!pc) return false;
      const stats = await pc.getStats();
      let frames = 0;
      stats.forEach((x) => {
        if (x.type === 'inbound-rtp' && x.kind === 'video') frames += x.framesDecoded || 0;
      });
      return frames > 0;
    },
    undefined,
    { timeout: 25000 },
  );
  checks.push({ name: 'real S25 H.264 frames decoded in browser', passed: true });
  await page.waitForFunction(
    () => {
      const v = document.querySelector('#screen');
      return (
        v.readyState >= 2 &&
        !v.paused &&
        v.videoWidth > 0 &&
        document.querySelector('#video-placeholder').hidden
      );
    },
    undefined,
    { timeout: 12000 },
  );
  await page.waitForFunction(() => window.__presentedFrames > 0, undefined, { timeout: 12000 });
  checks.push({ name: 'video frame presented by the browser media element', passed: true });
  const result = await page.evaluate(async () => {
    const report = await window.__p2p.pc.getStats();
    const values = [];
    report.forEach((x) => {
      if (
        [
          'transport',
          'candidate-pair',
          'local-candidate',
          'remote-candidate',
          'inbound-rtp',
          'data-channel',
        ].includes(x.type)
      )
        values.push(x);
    });
    return {
      connection: window.__p2p.pc.connectionState,
      dimensions: window.__p2p.dimensions,
      stats: values,
    };
  });
  const transport = result.stats.find((x) => x.type === 'transport' && x.selectedCandidatePairId);
  const pair = result.stats.find((x) => x.id === transport?.selectedCandidatePairId);
  const localCandidate = result.stats.find((x) => x.id === pair?.localCandidateId);
  const remoteCandidate = result.stats.find((x) => x.id === pair?.remoteCandidateId);
  if (localCandidate?.candidateType === 'relay' || remoteCandidate?.candidateType === 'relay')
    throw Error('Relay candidate selected');
  checks.push({
    name: 'selected candidate pair contains no relay',
    passed: true,
    protocol: localCandidate?.protocol,
    localType: localCandidate?.candidateType,
    remoteType: remoteCandidate?.candidateType,
  });
  await page.screenshot({ path: path.join(out, 'desktop-connected.png'), fullPage: true });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'mobile-connected.png'), fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (overflow) throw Error('Mobile horizontal overflow');
  checks.push({ name: '393px mobile layout has no horizontal overflow', passed: true });
  await page.evaluate(() => window.__p2p.dc.close());
  await page.locator('#reconnect').waitFor({ state: 'visible' });
  if (await page.locator('#controls').isVisible())
    throw Error('Controls remain active after DataChannel closes');
  if ((await page.locator('#connection').textContent()).includes('可以操作'))
    throw Error('Closed DataChannel advertised as controllable');
  const targets = await page.evaluate(() =>
    ['#reconnect', 'summary'].map((selector) => ({
      selector,
      height: document.querySelector(selector).getBoundingClientRect().height,
    })),
  );
  if (targets.some((x) => x.height < 44)) throw Error('Recovery or details target below 44px');
  checks.push({
    name: 'closed control channel suspends operations and exposes 44px recovery/details targets',
    passed: true,
    targets,
  });
  await page.screenshot({ path: path.join(out, 'mobile-recovery.png'), fullPage: true });
  await page.locator('#reconnect').click();
  await page.waitForFunction(
    () =>
      window.__p2p?.pc?.connectionState === 'connected' &&
      window.__p2p?.dc?.readyState === 'open' &&
      document.querySelector('#video-placeholder').hidden,
    undefined,
    { timeout: 30000 },
  );
  checks.push({ name: 'manual peer rebuild restores real video and control readiness', passed: true });
  await page.evaluate(() => {
    window.__previousPeer = window.__p2p.pc;
    window.__p2p.pc.close();
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(
    () =>
      window.__p2p.pc !== window.__previousPeer &&
      window.__p2p.pc.connectionState === 'connected' &&
      window.__p2p.dc.readyState === 'open' &&
      document.querySelector('#video-placeholder').hidden,
    undefined,
    { timeout: 30000 },
  );
  checks.push({
    name: 'closed peer rebuilds real UDP video/control after browser online event',
    passed: true,
    scope: 'actual peer closure plus dispatched online event; not a physical Wi-Fi switch',
  });
  const before = (await owner()).share.controls;
  await page.locator('[data-key="back"]').click();
  let after = before;
  for (let i = 0; i < 30 && after <= before; i++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    after = (await owner()).share.controls;
  }
  if (after <= before) throw Error('DataChannel operation did not reach native phone control');
  checks.push({
    name: 'browser DataChannel navigation reaches scrcpy control',
    passed: true,
    acceptedControls: after - before,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#disconnect').click();
  await page.waitForTimeout(500);
  await page.locator('#join').waitFor({ state: 'visible' });
  checks.push({ name: 'disconnect offers password-free reconnection', passed: true });
  await page.screenshot({ path: path.join(out, 'desktop-disconnected.png'), fullPage: true });
  await page.goto(runtime.url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(out, 'owner-sharing.png') });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto(state.share.url, { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(out, 'mobile-password.png') });
  if (errors.length) throw Error('Browser exceptions: ' + errors.join('; '));
  await fs.writeFile(
    path.join(root, 'artifacts/p2p-evidence/browser-integration.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks,
        errors,
        networkScope:
          'Windows browser and host on the same machine; public Cloudflare signaling, no cross-ISP acceptance implied',
        result,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks, errors, screenshots: out }, null, 2));
} catch (error) {
  if (context) {
    const page = context.pages()[0];
    if (page) {
      await page.screenshot({ path: path.join(out, 'failure.png'), timeout: 5000 }).catch(() => {});
      console.log(
        JSON.stringify(
          await page
            .evaluate(async () => {
              const v = document.querySelector('#screen');
              const stats = [];
              if (window.__p2p?.pc)
                (await window.__p2p.pc.getStats()).forEach((x) => {
                  if (x.type === 'inbound-rtp')
                    stats.push({
                      framesDecoded: x.framesDecoded,
                      framesDropped: x.framesDropped,
                      framesReceived: x.framesReceived,
                      jitter: x.jitter,
                      jitterBufferDelay: x.jitterBufferDelay,
                      jitterBufferEmittedCount: x.jitterBufferEmittedCount,
                    });
                });
              return {
                stats,
                trace: window.__p2p?.trace,
                tracks: v?.srcObject?.getTracks().map((t) => ({
                  kind: t.kind,
                  readyState: t.readyState,
                  muted: t.muted,
                  enabled: t.enabled,
                })),
                receivers: window.__p2p?.pc
                  ?.getReceivers()
                  .map((r) => ({ id: r.track.id, ready: r.track.readyState, muted: r.track.muted })),
                uiStatus: document.querySelector('#connection')?.textContent,
                sessionStatus: document.querySelector('#session-status')?.textContent,
                error: document.querySelector('#error')?.textContent,
                title: document.title,
                video: {
                  paused: v?.paused,
                  readyState: v?.readyState,
                  width: v?.videoWidth,
                  height: v?.videoHeight,
                  currentTime: v?.currentTime,
                  error: v?.error?.message,
                  placeholder: document.querySelector('#video-placeholder')?.hidden,
                },
              };
            })
            .catch(() => ({ pageUnavailable: true })),
        ),
      );
    }
  }
  throw error;
} finally {
  await browser.close();
}
