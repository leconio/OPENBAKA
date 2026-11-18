import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { projectRoot as root } from '../lib/layout.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const runtime = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8'));
const cfg = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/host-config.json'), 'utf8'));
const local = 'http://' + runtime.listen,
  headers = { 'X-Kaka-Admin': runtime.adminToken, 'Content-Type': 'application/json' };
const owner = () => fetch(local + '/api/state', { headers }).then((r) => r.json());
await fetch(local + '/api/end', { method: 'POST', headers });
const response = await fetch(local + '/api/share', {
  method: 'POST',
  headers,
  body: JSON.stringify({ serial: 'SERIAL', deviceName: 'Galaxy S25', minutes: 1, control: false }),
});
if (!response.ok) throw Error('Read-only expiry fixture could not start');
const state = await owner(),
  share = state.share,
  checks = [];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.P2P_CHROMIUM || process.env.P2P_CHROMIUM || 'chromium',
});
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });
  page.setDefaultTimeout(12000);
  await page.goto(share.url, { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => window.__p2p?.dc?.readyState === 'open' && document.querySelector('#video-placeholder').hidden,
    undefined,
    { timeout: 25000 },
  );
  if (
    (await page.locator('#controls').isVisible()) ||
    !(await page.locator('#connection').textContent()).includes('仅查看')
  )
    throw Error('Read-only controls were exposed');
  checks.push({ name: 'real read-only video hides controls and reports view-only', passed: true });
  await page.screenshot({
    path: path.join(root, 'artifacts/p2p-evidence/ui/mobile-readonly.png'),
    fullPage: true,
  });
  const before = (await owner()).share.controls;
  await page.evaluate(() => window.__p2p.dc.send(JSON.stringify({ type: 'key', key: 'back' })));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  if ((await owner()).share.controls !== before)
    throw Error('Native host accepted control in read-only share');
  checks.push({
    name: 'native read-only permission rejects direct DataChannel control payload',
    passed: true,
  });
  console.log('Read-only stream and native permission passed; waiting for the real one-minute deadline.');
  const remaining = Math.max(0, share.expiresAt - Date.now());
  await page.waitForFunction(
    () =>
      document.querySelector('#viewer').hidden &&
      /结束|过期/.test(document.querySelector('#title').textContent),
    undefined,
    { timeout: remaining + 12000 },
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: path.join(root, 'artifacts/p2p-evidence/ui/desktop-expired.png'),
    fullPage: true,
  });
  for (let i = 0; i < 30 && (await owner()).share; i++)
    await new Promise((resolve) => setTimeout(resolve, 250));
  if ((await owner()).share) throw Error('Native deadline did not clean up the share');
  const denied = await fetch(share.url.replace('/s/', '/api/rooms/'));
  if (denied.status !== 410) throw Error('Expired room still joins');
  checks.push({ name: 'real deadline ends browser/native session and cloud returns 410', passed: true });
  const dump = execFileSync(cfg.adbPath, ['-s', 'SERIAL', 'shell', 'dumpsys', 'SurfaceFlinger'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  let physical = false,
    found = false;
  for (const line of dump.split('\n')) {
    const text = line.trim();
    if (text.startsWith('Virtual Display ')) physical = false;
    if (/^Display \d+$/.test(text)) physical = true;
    if (physical && text.startsWith('powerMode=')) {
      found = true;
      if (text !== 'powerMode=OFF') throw Error('Physical display is not off');
    }
  }
  if (!found) throw Error('Physical display section was not found');
  checks.push({ name: 'physical S25 screen remains off after expiry cleanup', passed: true });
  await fs.writeFile(
    path.join(root, 'artifacts/p2p-evidence/expiry-integration.json'),
    JSON.stringify({ at: new Date().toISOString(), checks }, null, 2),
  );
  console.log(JSON.stringify({ checks }, null, 2));
} finally {
  await browser.close();
  await fetch(local + '/api/end', { method: 'POST', headers }).catch(() => {});
}
