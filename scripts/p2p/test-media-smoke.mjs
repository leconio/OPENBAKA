import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { projectRoot as root } from '../lib/layout.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const runtime = JSON.parse(
  (await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8')).replace(/^\uFEFF/, ''),
);
const owner = async () => {
  const response = await fetch('http://' + runtime.listen + '/api/state', {
    headers: { 'X-Kaka-Admin': runtime.adminToken },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error('Owner state unavailable');
  return response.json();
};
const state = await owner();
if (!state.share || state.share.connectionState) throw Error('Use a fresh unoccupied test share');
const deadline = setTimeout(() => {
  console.error('Real media smoke exceeded 42 seconds');
  process.exit(1);
}, 42000);
deadline.unref();
const browser = await chromium.launch({
  headless: true,
  timeout: 8000,
  executablePath: process.env.P2P_CHROMIUM || process.env.P2P_CHROMIUM || 'chromium',
});
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
  page.setDefaultTimeout(7000);
  await page.goto(state.share.url, { waitUntil: 'domcontentloaded', timeout: 12000 });
  await page.evaluate(() => {
    const video = document.querySelector('#screen');
    window.__presented = 0;
    const tick = () =>
      video.requestVideoFrameCallback(() => {
        window.__presented++;
        tick();
      });
    tick();
  });
  await page.waitForFunction(
    () =>
      window.__p2p?.pc?.connectionState === 'connected' &&
      window.__p2p?.dc?.readyState === 'open' &&
      window.__presented > 0 &&
      !document.querySelector('#screen').paused &&
      document.querySelector('#video-placeholder').hidden,
    undefined,
    { timeout: 16000 },
  );
  const result = await page.evaluate(async () => {
    const stats = await window.__p2p.pc.getStats();
    let pair, video;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId);
      if (s.type === 'inbound-rtp' && s.kind === 'video') video = s;
    });
    return {
      protocol: stats.get(pair?.localCandidateId)?.protocol,
      localType: stats.get(pair?.localCandidateId)?.candidateType,
      remoteType: stats.get(pair?.remoteCandidateId)?.candidateType,
      framesDecoded: video?.framesDecoded,
      bytesReceived: video?.bytesReceived,
      framesPresented: window.__presented,
      dc: window.__p2p.dc.readyState,
    };
  });
  if (
    !result.protocol ||
    result.localType === 'relay' ||
    result.remoteType === 'relay' ||
    !result.framesDecoded ||
    !result.framesPresented
  )
    throw Error('Expected direct real video playback');
  console.log(JSON.stringify({ verifiedPlayback: true, ...result }));
  await page.locator('[data-key="back"]').click();
  let accepted = 0;
  for (let i = 0; i < 8 && !accepted; i++) {
    await new Promise((r) => setTimeout(r, 150));
    accepted = (await owner()).share.controls - state.share.controls;
  }
  if (!accepted) throw Error('No native navigation command received');
  await page.locator('#disconnect').click();
  await page.locator('#join-panel').waitFor({ state: 'visible' });
  const receipt = {
    at: new Date().toISOString(),
    scope: 'Actual S25 and headless Chromium on the same Windows host; not iPhone or WAN acceptance',
    ...result,
    acceptedControls: accepted,
  };
  await fs.writeFile(
    path.join(root, 'artifacts/p2p-evidence/media-smoke.json'),
    JSON.stringify(receipt, null, 2),
  );
  console.log(JSON.stringify(receipt));
} finally {
  await browser.close();
  clearTimeout(deadline);
}
