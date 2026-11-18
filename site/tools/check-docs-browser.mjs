import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';

const origin = process.env.KAKA_SITE_URL || 'http://127.0.0.1:4180';
const out = path.resolve(process.env.KAKA_DOCS_QA_OUT || '.impeccable/review/docs');
await fs.mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const receipt = {
  browser: 'Google Chrome',
  version: browser.version(),
  captures: [],
  checks: [],
  errors: [],
};
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  deviceScaleFactor: 1,
  reducedMotion: 'reduce',
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
page.on('pageerror', (error) => receipt.errors.push(error.message));
const check = (label, condition) => {
  assert.ok(condition, label);
  receipt.checks.push(label);
};
async function visit(route) {
  const response = await page.goto(origin + route);
  assert.equal(response.status(), 200, route);
  await page.locator('.docs-search:not([hidden])').waitFor({ state: 'attached' });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
}
async function capture(name, fullPage = true) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const file = path.join(out, name);
  await page.screenshot({ path: file, fullPage });
  receipt.captures.push({
    name,
    route: new URL(page.url()).pathname,
    viewport: page.viewportSize(),
    fullPage,
  });
}
const overflow = () =>
  page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
try {
  await visit('/zh/docs/quickstart/');
  check('Chinese quickstart contains one h1', (await page.locator('h1').count()) === 1);
  check(
    'Current chapter is marked in the navigation',
    (await page.locator('.docs-nav-links [aria-current="page"]').getAttribute('href')) ===
      '/zh/docs/quickstart/',
  );
  await capture('desktop.png');
  await capture('delivery-desktop.png', false);
  await page.keyboard.press('Control+k');
  check(
    'Ctrl+K focuses documentation search',
    await page.locator('#docs-query').evaluate((node) => node === document.activeElement),
  );
  await page.locator('#docs-query').fill('下载');
  check(
    'Full-text search finds the web guide',
    (await page.locator('#docs-results a[href="/zh/docs/web/"]').count()) === 1,
  );
  check(
    'Search announces the result count',
    (await page.locator('#docs-search-status').textContent()).includes('找到'),
  );
  check(
    'Search excerpts show readable labels without internal Markdown links',
    !/\[[^\]]+\]\(|\/(?:zh\/)?docs\//.test(await page.locator('#docs-results').textContent()),
  );
  await capture('search-results.png', false);
  await page.keyboard.press('ArrowDown');
  check(
    'ArrowDown moves from search to a result',
    await page
      .locator('#docs-results a')
      .first()
      .evaluate((node) => node === document.activeElement),
  );
  await page.locator('#docs-query').fill('no-matching-kakabaka-page-9381');
  check(
    'Empty search gives a recovery hint',
    (await page.locator('#docs-search-status').textContent()).includes('没有找到'),
  );
  await capture('search-empty.png', false);
  await page.locator('#docs-query').fill('');
  const firstPrompt = await page.locator('.docs-example blockquote').first().textContent();
  await page.locator('.docs-copy').first().click();
  await page.waitForFunction(() => document.querySelector('.docs-copy').textContent !== '复制指令');
  check(
    'Prompt copy succeeds in real Chrome clipboard',
    (await page.locator('.docs-copy').first().textContent()) === '已复制',
  );
  check(
    'Copied text matches the displayed prompt',
    (await page.evaluate(() => navigator.clipboard.readText())) === firstPrompt.trim(),
  );
  await visit('/zh/docs/web/');
  await capture('web-desktop.png');
  await page.setViewportSize({ width: 1280, height: 900 });
  check('Web guide fits a 1280px desktop', (await overflow()).content <= 1280);
  await capture('desktop-1280.png', false);
  await page.setViewportSize({ width: 390, height: 844 });
  await visit('/zh/docs/quickstart/');
  check(
    'Mobile chapter navigation starts collapsed',
    !(await page.locator('.docs-navigation').evaluate((node) => node.open)),
  );
  await capture('mobile.png');
  await capture('delivery-mobile.png', false);
  await page.locator('.docs-navigation summary').click();
  check(
    'Native mobile navigation opens',
    await page.locator('.docs-navigation').evaluate((node) => node.open),
  );
  await capture('mobile-menu.png', false);
  await page.locator('#docs-query').fill('网页');
  check('Mobile search produces usable links', (await page.locator('#docs-results a').count()) > 0);
  await page.locator('#docs-query').fill('');
  await page.locator('.docs-navigation summary').click();
  await page.setViewportSize({ width: 375, height: 812 });
  await visit('/zh/docs/web/');
  await capture('web-mobile-375.png');
  const expectedEnglish = new URL(await page.locator('.language').getAttribute('href'), origin).pathname;
  check('Language switch keeps the chapter', expectedEnglish === '/docs/web/');
  await page.locator('.language').click();
  await page.locator('.docs-search:not([hidden])').waitFor({ state: 'attached' });
  check(
    'English chapter has the matching title',
    (await page.locator('h1').textContent()) === 'Web search and downloads',
  );
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture('en-dark-desktop.png');
  await page.locator('#docs-query').fill('download');
  check(
    'English search finds the web guide',
    (await page.locator('#docs-results a[href="/docs/web/"]').count()) === 1,
  );
  await page.locator('#docs-query').fill('');
  await page.setViewportSize({ width: 390, height: 844 });
  await capture('en-dark-mobile.png');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await visit('/zh/docs/quickstart/');
  await page.keyboard.press('Tab');
  check(
    'Keyboard skip link is the first focus target',
    await page.locator('.skip').evaluate((node) => node === document.activeElement),
  );
  await capture('keyboard-focus.png', false);
  await page.setViewportSize({ width: 390, height: 844 });
  await visit('/zh/docs/channels/');
  await capture('capabilities-mobile.png');
  await visit('/docs/channels/');
  await capture('capabilities-en-mobile.png');
  const table = page.locator('.docs-table-scroll');
  check(
    'Mobile capabilities table keeps readable columns in a contained scroller',
    await table.evaluate((node) => node.scrollWidth > node.clientWidth),
  );
  await table.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  check(
    'The final comparison column can be reached by scrolling',
    await table.evaluate((node) => node.scrollLeft > 0),
  );
  await capture('capabilities-en-mobile-scrolled.png');
  const sitemap = await fs.readFile('site/dist/sitemap.xml', 'utf8');
  const routes = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]).pathname);
  await page.setViewportSize({ width: 375, height: 812 });
  for (const route of routes) {
    await page.goto(origin + route);
    const size = await overflow();
    assert.ok(size.content <= size.width, `${route}: horizontal overflow ${size.content}/${size.width}`);
  }
  receipt.checkedRoutesAt375 = routes.length;
  check('All generated routes fit 375px without page overflow', routes.length >= 48);
  const noJS = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  const plain = await noJS.newPage();
  await plain.goto(origin + '/zh/docs/quickstart/');
  check(
    'Documentation is readable without JavaScript',
    (await plain.locator('h1').textContent()) === '完成第一个任务',
  );
  check(
    'Nonfunctional enhancement controls remain hidden without JavaScript',
    !(await plain.locator('.docs-search').isVisible()) &&
      !(await plain.locator('.docs-copy').first().isVisible()),
  );
  await noJS.close();
  assert.deepEqual(receipt.errors, []);
  receipt.checkedAt = new Date().toISOString();
  receipt.passed = true;
} catch (error) {
  receipt.passed = false;
  receipt.error = error.stack;
  throw error;
} finally {
  const files = [
    'site/src/docs.mjs',
    'site/src/docs.css',
    'site/src/docs-client.js',
    'site/tools/build.mjs',
    'site/tools/check.mjs',
    'site/tools/serve.mjs',
  ];
  receipt.sources = await Promise.all(
    files.map(async (file) => ({
      file,
      sha256: createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex'),
    })),
  );
  await fs.writeFile(path.join(out, 'browser-receipt.json'), JSON.stringify(receipt, null, 2));
  await browser.close();
  console.log(
    JSON.stringify({
      passed: receipt.passed,
      checks: receipt.checks.length,
      routes: receipt.checkedRoutesAt375,
      captures: receipt.captures.length,
      out,
    }),
  );
}
