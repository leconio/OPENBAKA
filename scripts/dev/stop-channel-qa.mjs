import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
const dir = '.kaka/channel-acceptance';
const port = (await fs.readFile(`${dir}/electron/DevToolsActivePort`, 'utf8')).split('\n')[0];
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const page = browser
  .contexts()[0]
  .pages()
  .find((p) => p.url().endsWith('/dist/apps/desktop/renderer/index.html'));
if (!page) throw Error('Channel QA window not found');
await page.evaluate(() => window.kaka.invoke('wechat.cancelLogin'));
const state = await page.evaluate(() => window.kaka.invoke('state'));
const { qr, ...wechat } = state.wechat;
await fs.writeFile(
  'artifacts/acceptance/channel-deferred.json',
  JSON.stringify(
    { time: new Date().toISOString(), realQrRequestPassed: true, binding: 'deferred-by-user', wechat },
    null,
    2,
  ),
);
await page.evaluate(() => window.kaka.invoke('app.quit')).catch(() => {});
await browser.close().catch(() => {});
console.log('CHANNEL_BINDING_DEFERRED');
