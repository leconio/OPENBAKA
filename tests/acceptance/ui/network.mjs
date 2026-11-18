import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { hash, readBuildManifest } from '../../../scripts/lib/layout.mjs';
import { setLocale, t } from '../../../packages/i18n/src/index.mjs';
import { proxyFixture } from '../../support/proxy-fixture.mjs';

const language = process.argv[2] || 'zh-CN';
assert.ok(['zh-CN', 'en'].includes(language));
setLocale(language);
const out = path.resolve(process.env.KAKA_UI_OUT || `artifacts/qa/network/${language}`);
await fs.mkdir(out, { recursive: true });
await fs.mkdir('.kaka', { recursive: true });
const dataDir = await fs.mkdtemp(path.resolve(`.kaka/ui-network-${language}-`));
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    onboardingDone: true,
    settings: {
      language,
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dataDir, 'no-device-access.exe'),
    },
  }),
);
const manifest = await readBuildManifest();
const fixture = await proxyFixture();
const checks = [],
  captures = [],
  errors = [];
const check = (label, condition) => {
  assert.ok(condition, label);
  checks.push(label);
};
let app, page;
const start = async () => {
  app = await electron.launch({
    executablePath: path.resolve('node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  });
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell');
};
const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
const press = (action) => page.locator(`[data-testid="${action}"]`).first().press('Enter');
const invoke = (method, args) =>
  page.evaluate(([name, params]) => window.kaka.invoke(name, params), [method, args]);
const waitSaved = async (mode) => {
  await page.waitForFunction(async (type) => {
    const state = await window.kaka.invoke('state');
    return (state.settings.networkProxy?.type || 'default') === type;
  }, mode);
  await page.locator('[data-testid="saveNetwork"][aria-busy]').waitFor({ state: 'hidden' });
};
const mode = () => page.getByLabel(t('desktop.proxyMode'));
const address = () => page.getByLabel(t('desktop.proxyAddress'));
const port = () => page.getByLabel(t('desktop.proxyPort'));
const saveProxy = async (config) => {
  await mode().selectOption(config.type);
  await address().fill(config.host);
  await port().fill(String(config.port));
  await press('saveNetwork');
  await waitSaved(config.type);
};
const discover = (baseUrl) => invoke('model.list', { model: { baseUrl: `${baseUrl}/v1` } });
const capture = async (name, width, height) => {
  await app.evaluate(
    ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
    [width, height],
  );
  await page.waitForFunction(
    ([w, h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1,
    [width, height],
  );
  check(
    `form fits ${width}x${height}`,
    await page.locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  // State refreshes may replace the settings rows after a save. Sample the live
  // document so a detached locator cannot produce empty styles and zero sizes.
  const layout = await (
    await page.waitForFunction(() => {
      const select = document.querySelector('#setting-proxy-type');
      const help = select?.closest('.setting-row').querySelector('p');
      if (!select?.isConnected || !help?.clientHeight) return null;
      const css = getComputedStyle(select);
      const lineHeight = parseFloat(getComputedStyle(help).lineHeight);
      if (!Number.isFinite(lineHeight) || !lineHeight) return null;
      return {
        helpLines: Math.round(help.clientHeight / lineHeight),
        arrow: css.backgroundImage,
        arrowPosition: css.backgroundPosition,
        endPadding: parseFloat(css.paddingInlineEnd),
      };
    })
  ).jsonValue();
  check(
    `network help wraps cleanly at ${width}x${height}`,
    layout.helpLines <= (language === 'zh-CN' ? 1 : 2),
  );
  check(
    `proxy chevron is inset at ${width}x${height}`,
    layout.arrow !== 'none' && /10px/.test(layout.arrowPosition) && layout.endPadding >= 30,
  );
  await page.locator('#toast.visible').waitFor({ state: 'hidden', timeout: 7000 });
  const file = path.join(out, `${name}.png`);
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const image = await page.screenshot({ path: file, animations: 'disabled', scale: 'css' });
  captures.push({ file, ...viewport, sha256: hash(image) });
};

try {
  await start();
  await click('nav:settings');
  await click('settings:network');
  await page.getByRole('heading', { name: t('desktop.network'), exact: true }).waitFor();
  check(
    'existing profile starts on the default network',
    (await mode().inputValue()) === 'default' && !(await address().isVisible()),
  );
  await capture('network-default-light', 1080, 720);
  await mode().selectOption('http');
  await mode().focus();
  await page.keyboard.press('Tab');
  check(
    'proxy address follows mode in keyboard order',
    await address().evaluate((el) => el === document.activeElement),
  );
  await address().fill(fixture.config.http.host);
  await port().fill('65536');
  await press('saveNetwork');
  await page
    .locator('#network-save-status')
    .filter({ hasText: t('host.enterProxyPort') })
    .waitFor();
  check(
    'invalid port preserves draft and committed default',
    (await port().inputValue()) === '65536' && (await invoke('state')).settings.networkProxy === null,
  );
  check(
    'invalid keyboard save restores focus to port',
    await port().evaluate((el) => el === document.activeElement),
  );
  await click('settings:general');
  await page.locator('#setting-close').waitFor();
  check('leaving an incomplete form does not open a dialog', !(await page.getByRole('dialog').count()));
  await click('settings:network');
  check(
    'invalid values are restored as a draft',
    (await address().inputValue()) === fixture.config.http.host &&
      (await port().inputValue()) === '65536' &&
      (await invoke('state')).settings.networkProxy === null,
  );
  await press('discardSettings');
  check(
    'discard restores default mode',
    (await mode().inputValue()) === 'default' && !(await port().isVisible()),
  );
  check(
    'keyboard discard restores focus to proxy mode',
    await mode().evaluate((el) => el === document.activeElement),
  );

  await mode().selectOption('http');
  await address().fill('http://invalid-host-for-the-proxy-field');
  await port().fill('3128');
  await click('settings:general');
  await page.locator('#setting-close').waitFor();
  check(
    'host validation failure allows navigation without changing the proxy',
    !(await page.getByRole('dialog').count()) && (await invoke('state')).settings.networkProxy === null,
  );
  await click('settings:network');
  check(
    'host validation failure keeps the form exactly as typed',
    (await address().inputValue()) === 'http://invalid-host-for-the-proxy-field' &&
      (await port().inputValue()) === '3128',
  );

  await saveProxy(fixture.config.http);
  check(
    'HTTP profile saved',
    (await invoke('state')).settings.networkProxy.port === fixture.config.http.port,
  );
  check(
    'successful keyboard save restores focus to proxy mode',
    await mode().evaluate((el) => el === document.activeElement),
  );
  await mode().selectOption('socks5');
  await address().fill(fixture.config.socks5.host);
  await port().fill(String(fixture.config.socks5.port));
  await click('settings:general');
  await page.locator('#setting-close').waitFor();
  check(
    'leaving a complete form saves the proxy before navigation finishes',
    (await invoke('state')).settings.networkProxy.type === 'socks5' &&
      !(await page.getByRole('dialog').count()),
  );
  await click('settings:network');
  await saveProxy(fixture.config.http);
  check(
    'model discovery traverses the HTTP proxy',
    (await discover(fixture.origin)).models[0].id === 'proxy-fixture' &&
      fixture.routes.http.includes('/v1/models'),
  );
  await capture('network-http-light', 1440, 900);

  await saveProxy(fixture.config.socks5);
  check(
    'SOCKS5 profile saved',
    (await invoke('state')).settings.networkProxy.port === fixture.config.socks5.port,
  );
  check(
    'model discovery traverses the SOCKS5 proxy',
    (await discover(fixture.origin)).models[0].id === 'proxy-fixture' && fixture.routes.socks5.length === 1,
  );
  await invoke('settings.save', { theme: 'dark' });
  await page.waitForSelector('body[data-theme="dark"]');
  await capture('network-socks5-dark', 860, 640);

  await app.close();
  app = undefined;
  await start();
  await click('nav:settings');
  await click('settings:network');
  check(
    'proxy address and port restored after restart',
    (await mode().inputValue()) === 'socks5' &&
      (await address().inputValue()) === fixture.config.socks5.host &&
      (await port().inputValue()) === String(fixture.config.socks5.port),
  );
  const connections = fixture.routes.socks5.length;
  check(
    'restarted host routes via the saved proxy',
    (await discover(fixture.origin)).models[0].id === 'proxy-fixture' &&
      fixture.routes.socks5.length === connections + 1,
  );
  check(
    'local model discovery bypasses the proxy',
    (await discover(fixture.local)).models[0].id === 'proxy-fixture' &&
      fixture.routes.socks5.length === connections + 1,
  );
  await mode().selectOption('default');
  await click('saveNetwork');
  await waitSaved('default');
  check(
    'default network persisted',
    JSON.parse(await fs.readFile(path.join(dataDir, 'network.json'), 'utf8')) === null,
  );
  check('no renderer exceptions', errors.length === 0);
  for (const { file, sha256 } of [...manifest.sources, ...manifest.files])
    assert.equal(hash(await fs.readFile(file)), sha256, `Source or build changed: ${file}`);
  const receipt = {
    language,
    sourceSnapshotId: manifest.sourceSnapshotId,
    checks,
    captures,
    routes: fixture.routes,
    errors,
  };
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(`Network UI passed (${language}): ${checks.length} checks, ${captures.length} captures.`);
} finally {
  await app?.close();
  await fixture.close();
}
