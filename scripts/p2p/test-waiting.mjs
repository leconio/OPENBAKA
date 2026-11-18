import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { projectRoot as root } from '../lib/layout.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const cfg = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/host-config.json'), 'utf8'));
const response = await fetch(cfg.broker + '/api/rooms', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + cfg.apiKey, 'Content-Type': 'application/json' },
  body: JSON.stringify({ minutes: 1, deviceName: '等待分享者', control: true, oneTimeLinks: true }),
});
if (!response.ok) throw Error('Waiting-state cloud room creation failed');
const grant = await response.json();
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.P2P_CHROMIUM || process.env.P2P_CHROMIUM || 'chromium',
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(grant.url, { waitUntil: 'networkidle' });
  const join = async () => {
    if (await page.locator('#join').isVisible()) await page.locator('#join').click();
    await page.waitForFunction(
      () => document.querySelector('#connection').textContent.includes('等待分享者'),
      undefined,
      { timeout: 15000 },
    );
  };
  await join();
  await page.locator('#disconnect').click();
  await page.locator('#join').waitFor({ state: 'visible' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await join();
  if (
    !(await page.locator('#video-placeholder').isVisible()) ||
    (await page.locator('#screen').evaluate((video) => video.srcObject !== null))
  )
    throw Error('Video state was not cleared on rejoin');
  if (await page.locator('#controls').isVisible()) throw Error('Controls are visible without a host');
  await page.screenshot({
    path: path.join(root, 'artifacts/p2p-evidence/ui/desktop-rejoin-waiting.png'),
    fullPage: true,
  });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.screenshot({
    path: path.join(root, 'artifacts/p2p-evidence/ui/mobile-rejoin-waiting.png'),
    fullPage: true,
  });
  const result = {
    at: new Date().toISOString(),
    passed: true,
    scope:
      'Actual Worker room with no host: same browser window joins, disconnects and rejoins; proves waiting UI reset, not media connectivity',
  };
  await fs.writeFile(
    path.join(root, 'artifacts/p2p-evidence/waiting-integration.json'),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await fetch(cfg.broker + '/api/rooms/' + grant.id + '/revoke', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + grant.hostTicket },
  });
}
