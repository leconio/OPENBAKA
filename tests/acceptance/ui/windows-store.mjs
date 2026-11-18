import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright-core';

const out = path.resolve(process.env.KAKA_UI_OUT || 'artifacts/qa/windows-store/ui');
const dataDir = path.resolve(`.kaka/windows-store-ui-${process.pid}`);
await fs.mkdir(out, { recursive: true });
await fs.mkdir(dataDir, { recursive: true });
const draft = '用于验收的演示文字，不包含真实会话。';
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language: 'zh-CN',
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      notifications: false,
      adbPath: path.join(dataDir, 'no-phone-access'),
    },
    models: [
      {
        id: 'synthetic',
        name: 'Synthetic QA model',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'synthetic-qa-cloud',
        api: 'openai-completions',
        vision: true,
        tools: true,
      },
    ],
    selectedModel: 'synthetic',
    draft,
    tasks: [],
    sessions: [],
    onboardingDone: true,
    wechat: { autoConnect: false, enabled: false },
  }),
);
const packaged = process.env.KAKA_UI_EXE;
const env = { ...process.env, KAKA_DATA_DIR: dataDir };
if (packaged) delete env.KAKA_NODE;
else env.KAKA_NODE = process.execPath;
const app = await electron.launch({
  ...(packaged ? { executablePath: path.resolve(packaged), args: [] } : { args: ['.'] }),
  env,
  timeout: 40000,
});
const checks = [],
  captures = [],
  errors = [];
let page;
const check = (name, value) => {
  assert.ok(value, name);
  checks.push(name);
};
try {
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('[data-testid="nav:settings"]');
  await app.evaluate(({ shell, dialog, clipboard }) => {
    globalThis.storeExternal = [];
    clipboard.writeText = (value) => {
      globalThis.storeCopied = value;
    };
    shell.openExternal = async (url) => {
      globalThis.storeExternal.push(url);
    };
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  const invoke = (method, args = {}) => page.evaluate(([m, a]) => window.kaka.invoke(m, a), [method, args]);
  const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
  const state = await invoke('state');
  check(
    'immutable Store edition and assigned identity are loaded',
    state.distribution.edition === 'microsoft-store' && state.distribution.storeId === '000000000000',
  );
  check(
    'public support contact matches the configured identity',
    state.distribution.supportEmail === 'support@example.com',
  );
  check('new install has no data sharing consent', !state.dataSharing.accepted);
  check(
    'WhatsApp is absent from host capabilities',
    !state.channels.some((channel) => channel.id === 'whatsapp'),
  );
  await page.locator('#draft').fill(draft);
  await click('send');
  await page.waitForSelector('.privacy-services');
  check(
    'first send discloses the configured destination',
    (await page.locator('.privacy-services').innerText()).includes('127.0.0.1:11434'),
  );
  check('task is not submitted before consent', (await invoke('state')).tasks.length === 0);
  await click('closeModal');
  check('declining consent keeps the draft', (await page.locator('#draft').inputValue()) === draft);
  await click('send');
  await page.waitForSelector('.privacy-services');
  await page.keyboard.press('Escape');
  await page.locator('.privacy-services').waitFor({ state: 'detached' });
  check(
    'Escape declines consent without consuming the draft',
    (await page.locator('#draft').inputValue()) === draft,
  );
  await click('nav:settings');
  await click('settings:data');
  for (const language of ['zh-CN', 'en'])
    for (const theme of ['light', 'dark']) {
      await invoke('settings.save', { language, theme });
      for (const [width, height] of [
        [1440, 900],
        [1080, 720],
        [860, 640],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
          [width, height],
        );
        await click('reviewDataSharing');
        await page.waitForSelector('.privacy-services');
        check(
          `${language} ${theme} ${width}: consent is readable without horizontal clipping`,
          await page.evaluate(() => {
            const modal = document.querySelector('[role="dialog"]');
            return (
              document.documentElement.scrollWidth <= innerWidth &&
              modal.scrollWidth <= modal.clientWidth + 1 &&
              [...modal.querySelectorAll('button')].every(
                (b) => b.getBoundingClientRect().right <= innerWidth,
              )
            );
          }),
        );
        const file = path.join(out, `${language}-${theme}-${width}-consent.png`);
        await page.screenshot({ path: file });
        captures.push(file);
        await click('closeModal');
      }
    }
  for (const theme of ['light', 'dark']) {
    await invoke('settings.save', { language: 'en', theme, textScale: 200 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 640));
    await click('reviewDataSharing');
    await page.waitForSelector('.privacy-services');
    check(
      `200 percent text ${theme}: consent does not overflow horizontally`,
      await page.evaluate(() => {
        const box = document.querySelector('[role="dialog"]');
        return box.scrollWidth <= box.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
      }),
    );
    check(
      `200 percent text ${theme}: close and decision buttons remain visible`,
      await page.evaluate(() =>
        [...document.querySelectorAll('[role="dialog"] button')].every((button) => {
          const r = button.getBoundingClientRect();
          return (
            r.width >= 24 &&
            r.height >= 24 &&
            r.left >= 0 &&
            r.right <= innerWidth &&
            r.top >= 0 &&
            r.bottom <= innerHeight
          );
        }),
      ),
    );
    const file = path.join(out, `en-${theme}-860-200percent-consent.png`);
    await page.screenshot({ path: file });
    captures.push(file);
    await click('closeModal');
  }
  await invoke('settings.save', { language: 'zh-CN', theme: 'light', textScale: 100 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await click('reviewDataSharing');
  await click('acceptDataSharing');
  await page.waitForFunction(async () => (await window.kaka.invoke('state')).dataSharing.accepted);
  check(
    'explicit consent is persisted',
    Object.keys(JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8')).dataSharing.grants)
      .length === 1,
  );
  await click('revokeDataSharing');
  await click('modalYes');
  await page.waitForFunction(async () => !(await window.kaka.invoke('state')).dataSharing.accepted);
  check(
    'revocation removes all saved grants',
    Object.keys(JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8')).dataSharing.grants)
      .length === 0,
  );
  await click('privacyPolicy');
  check(
    'embedded policy contains the correct contact and cloud warning',
    (await page.locator('.privacy-policy').innerText()).includes('support@example.com') &&
      (await page.locator('.privacy-policy').innerText()).includes('Ollama'),
  );
  const policyShot = path.join(out, 'zh-CN-light-1440-privacy.png');
  await page.screenshot({ path: policyShot });
  captures.push(policyShot);
  await click('closeModal');
  await click('reportAI');
  check('report input starts empty', (await page.locator('#ai-report').inputValue()) === '');
  const report = 'Synthetic QA report. No real user data or conversation.';
  await page.locator('#ai-report').fill(report);
  const version = await app.evaluate(({ app }) => app.getVersion());
  await click('reportAICopy');
  check(
    'report can be copied without a mail client',
    (await app.evaluate(() => globalThis.storeCopied)) === `OPENBAKA ${version}\n\n${report}`,
  );
  const reportShot = path.join(out, 'zh-CN-light-1440-report.png');
  await page.screenshot({ path: reportShot });
  captures.push(reportShot);
  await click('reportAIMail');
  const urls = await app.evaluate(() => globalThis.storeExternal);
  check(
    'report only opens an email draft to the approved public address',
    urls.length === 1 && urls[0].startsWith('mailto:support@example.com?'),
  );
  const body = new URL(urls[0]).searchParams.get('body');
  check(
    'email contains only entered report and version',
    body === `OPENBAKA ${version}\n\n${report}` && !body.includes(draft),
  );
  await click('settings:about');
  await click('checkUpdates');
  const finalUrls = await app.evaluate(() => globalThis.storeExternal);
  check(
    'Store update button uses the assigned Store product',
    finalUrls.at(-1) === 'ms-windows-store://pdp/?ProductId=000000000000',
  );
  check('no real model task was sent during UI acceptance', (await invoke('state')).tasks.length === 0);
  check('no renderer exceptions', errors.length === 0);
  const build = JSON.parse(await fs.readFile('dist/build-manifest.json', 'utf8'));
  await fs.writeFile(
    path.join(out, 'report.json'),
    JSON.stringify(
      {
        syntheticData: true,
        phoneUsed: false,
        emailSent: false,
        externalUrlsIntercepted: true,
        packagedExecutable: packaged ? path.resolve(packaged) : null,
        sourceSnapshotId: build.sourceSnapshotId,
        checks,
        captures,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks: checks.length, captures: captures.length, out }, null, 2));
} catch (error) {
  if (page) await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app.close();
}
