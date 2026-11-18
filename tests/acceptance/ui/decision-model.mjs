import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { _electron as electron } from 'playwright-core';

// Real renderer + IPC + OS vault. All provider replies and credentials are
// fictional. No phone, cloud provider or installed desktop data is accessed.
const root = process.cwd(),
  out = path.resolve(process.env.KAKA_DECISION_OUT || 'artifacts/decision-model/ui');
const dataDir = path.resolve('.kaka/decision-ui-' + randomUUID().slice(0, 8));
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const calls = [],
  checks = [],
  captures = [],
  errors = [];
let fail = false;
const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  const body = JSON.parse(raw);
  calls.push({ body, url: req.url, authorization: req.headers.authorization });
  res.setHeader('content-type', 'application/json');
  if (fail) {
    res.writeHead(401);
    res.end('{"error":"fixture-ui-key"}');
    return;
  }
  const value = {
    answers: {
      target: {
        type: 'choice',
        choice: 'comments',
        probabilities: { comments: 0.99, share: 0.005, none: 0.005 },
      },
    },
  };
  res.end(JSON.stringify(req.url === '/cf' ? { success: true, result: value } : value));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}`;
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language: 'zh-CN',
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      adbPath: path.join(dataDir, 'no-phone.exe'),
    },
    onboardingDone: true,
    tasks: [],
    sessions: [],
    models: [
      {
        id: 'fixture',
        name: 'Main model',
        baseUrl: 'http://127.0.0.1:1/v1',
        model: 'fixture-main',
        vision: false,
      },
    ],
    selectedModel: 'fixture',
  }),
);
const sourceFiles = [
  'dist/apps/desktop/renderer/app.js',
  'apps/desktop/src/renderer/pages/decision.tsx',
  'apps/desktop/src/renderer/features/models/decision.css',
  'apps/desktop/src/renderer/index.html',
  'packages/host/src/app-host.mjs',
  'packages/host/src/decision-model.mjs',
  'packages/host/src/storage.mjs',
];
const source = Object.fromEntries(
  await Promise.all(
    sourceFiles.map(async (f) => [
      f,
      createHash('sha256')
        .update(await fs.readFile(f))
        .digest('hex'),
    ]),
  ),
);
let app, page;
const check = (label, value) => {
  assert.ok(value, label);
  checks.push(label);
};
const invoke = (method, args = {}) =>
  page.evaluate(({ method, args }) => window.kaka.invoke(method, args), { method, args });
const click = (action) => page.locator(`[data-testid="${action}"]`).first().click();
const waitState = (fn) => page.waitForFunction(fn);
const launch = async () => {
  app = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: ['.'],
    env: { ...process.env, KAKA_DATA_DIR: dataDir, KAKA_NODE: process.execPath },
    timeout: 40000,
  });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('[data-testid="nav:settings"]').waitFor();
  await click('nav:settings');
  await click('settings:models');
  await page.locator('[data-detail="decision-config"] > summary').click();
  await page.locator('#decision-enabled').waitFor();
};
const capture = async (name, focus = '.decision-settings') => {
  const file = path.join(out, name + '.png');
  await page.waitForTimeout(120);
  await page.locator(focus).scrollIntoViewIfNeeded();
  await page.screenshot({ path: file });
  const layout = await page.evaluate(() => {
    const nodes = [
      ...document.querySelectorAll(
        '.decision-settings input,.decision-settings select,.decision-settings button',
      ),
    ].filter((node) => node.getClientRects().length);
    const zone = document.querySelector('.settings-content') || document.querySelector('.decision-settings');
    return {
      width: innerWidth,
      height: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth,
      controlsVisible: nodes.every((e) => {
        const b = e.getBoundingClientRect();
        return b.width > 0 && b.right <= innerWidth + 1;
      }),
      color: getComputedStyle(zone).color,
      background: getComputedStyle(document.body).backgroundColor,
      introSize: getComputedStyle(document.querySelector('.decision-intro')).fontSize,
    };
  });
  check(name + ': no horizontal overflow', !layout.overflow && layout.controlsVisible);
  captures.push({
    name,
    file,
    ...layout,
    sha256: createHash('sha256')
      .update(await fs.readFile(file))
      .digest('hex'),
  });
};
try {
  await launch();
  check('default off', !(await page.locator('#decision-enabled').isChecked()));
  check('collapsed configuration', (await page.locator('#decision-fields').count()) === 0);
  const copy = await page.locator('.decision-settings').innerText();
  check(
    'purpose and benefits and tradeoffs explained while off',
    ['Clef', 'Jev', '优势', '局限', '不保证'].every((t) => copy.includes(t)),
  );
  await capture('zh-off-light');
  await page.locator('[data-detail="decision-config"] > summary').click();
  check(
    'the decision section collapses without leaving an empty card',
    !(await page.locator('.decision-settings').isVisible()),
  );
  await capture('zh-collapsed-light', '[data-detail="decision-config"]');
  await page.locator('[data-detail="decision-config"] > summary').click();
  await page.locator('#decision-enabled').check();
  await page.locator('#decision-endpoint').waitFor();
  check(
    'fieldset has accessible name without duplicate heading',
    (await page.getByRole('group', { name: '决策模型配置' }).count()) === 1 &&
      (await page.locator('#decision-fields legend').count()) === 0,
  );
  check(
    'configuration starts blank',
    (await page.locator('#decision-endpoint').inputValue()) === '' &&
      (await page.locator('#decision-model').inputValue()) === '' &&
      (await page.locator('#decision-key').inputValue()) === '',
  );
  await click('decision:save');
  await page.locator('#decision-status.error').waitFor();
  check('empty save rejected without enabling', !(await invoke('state')).decisionModel.enabled);
  check(
    'four compatible services available',
    (await page.locator('#decision-provider option').count()) === 4,
  );
  await page.locator('#decision-provider').selectOption('cloudflare');
  check(
    'CF example distinguishes direct API',
    (await page.locator('#decision-endpoint').getAttribute('placeholder')).includes('api.cloudflare.com'),
  );
  await page.locator('#decision-endpoint').fill(endpoint + '/cf');
  await page.locator('#decision-model').fill('clef');
  await page.locator('#decision-key').fill('fixture-ui-key');
  await click('decision:test');
  await page.locator('#decision-status').filter({ hasText: '检查通过' }).waitFor({ timeout: 7000 });
  check('connection test leaves saved config off', !(await invoke('state')).decisionModel.enabled);
  check(
    'CF protocol uses synthetic typed request',
    calls.at(-1).body.questions.target.type === 'choice' && calls.at(-1).body.state.goal === 'Open comments',
  );
  await click('settings:general');
  await page.locator('#setting-close').waitFor();
  let state = await invoke('state');
  check(
    'saved on and key redacted',
    state.decisionModel.enabled &&
      state.decisionModel.hasKey &&
      !JSON.stringify(state).includes('fixture-ui-key') &&
      !JSON.stringify(state).includes('encryptedKey'),
  );
  await click('settings:models');
  await page.locator('[data-detail="decision-config"] > summary').click();
  await page.locator('#decision-key').waitFor();
  check(
    'password not returned to form after save',
    (await page.locator('#decision-key').inputValue()) === '',
  );
  await capture('zh-on-controls-light', '[data-testid="decision:save"]');
  const persisted = await fs.readFile(path.join(dataDir, 'state.json'), 'utf8');
  check(
    'OS vault encrypted at rest',
    !persisted.includes('fixture-ui-key') && !!JSON.parse(persisted).decisionModel.encryptedKey,
  );
  await page.locator('#decision-key').fill('');
  fail = true;
  await click('decision:test');
  await page.locator('#decision-status.error').waitFor();
  check(
    'server credential echo not displayed',
    !(await page.locator('#decision-status').innerText()).includes('fixture-ui-key'),
  );
  check(
    'friendly error omits IPC wrapper',
    !(await page.locator('#decision-status').innerText()).includes('Error invoking remote method'),
  );
  await capture('zh-on-error-light');
  fail = false;
  await click('decision:reset');
  await app.close();
  app = null;
  await launch();
  check('on state survives restart', await page.locator('#decision-enabled').isChecked());
  await click('decision:test');
  await page.locator('#decision-status').filter({ hasText: '检查通过' }).waitFor({ timeout: 7000 });
  check('retained key works after restart', calls.at(-1).authorization === 'Bearer fixture-ui-key');
  await page.locator('#decision-endpoint').fill(endpoint + '/changed');
  await click('decision:save');
  await waitState(() => document.getElementById('decision-status')?.textContent.includes('配置已保存'));
  check('destination change clears retained key', !(await invoke('state')).decisionModel.hasKey);
  await page.locator('#decision-enabled').uncheck();
  await page.locator('#decision-fields').waitFor({ state: 'detached' });
  check('switch off persists', !(await invoke('state')).decisionModel.enabled);
  for (const lang of ['zh-CN', 'en'])
    for (const theme of ['light', 'dark']) {
      await invoke('settings.save', { language: lang, theme });
      await page.waitForFunction(
        ({ theme, lang }) => document.body.dataset.theme === theme && document.documentElement.lang === lang,
        { theme, lang },
      );
      for (const [w, h] of [
        [1440, 900],
        [1080, 720],
        [860, 640],
      ]) {
        await app.evaluate(
          ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
          [w, h],
        );
        if (!(await page.locator('#decision-enabled').isChecked()))
          await page.locator('#decision-enabled').check();
        await page.locator('#decision-fields').waitFor();
        await capture(`${lang}-${theme}-${w}`);
      }
    }
  await invoke('settings.save', { textScale: 200 });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '200');
  await capture('en-dark-860-text-200');
  await invoke('settings.save', { textScale: 100 });
  await page.waitForFunction(() => document.documentElement.dataset.textScale === '100');
  await capture('en-on-controls-dark', '[data-testid="decision:save"]');
  check(
    'English explanation translated',
    (await page.locator('.decision-settings').innerText()).includes('Tradeoffs'),
  );
  await page.locator('#decision-enabled').focus();
  await page.keyboard.press('Space');
  await page.locator('#decision-fields').waitFor({ state: 'detached' });
  check('keyboard toggles configuration', !(await page.locator('#decision-enabled').isChecked()));
  check('no renderer errors', errors.length === 0);
  for (const [file, hash] of Object.entries(source))
    check(
      'source unchanged: ' + file,
      createHash('sha256')
        .update(await fs.readFile(file))
        .digest('hex') === hash,
    );
  await fs.writeFile(
    path.join(out, 'receipt.json'),
    JSON.stringify(
      {
        success: true,
        checks,
        captures,
        errors,
        source,
        providerCalls: calls.length,
        fixtureOnly: true,
        dataDir,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ success: true, checks: checks.length, captures: captures.length, fixtureOnly: true }),
  );
} catch (e) {
  await fs.writeFile(
    path.join(out, 'failure-' + Date.now() + '.json'),
    JSON.stringify(
      {
        error: e.stack,
        checks,
        captures,
        errors,
        status: await page
          ?.locator('#decision-status')
          .innerText()
          .catch(() => 'unavailable'),
        calls: calls.map((c) => ({ url: c.url, body: c.body })),
      },
      null,
      2,
    ),
  );
  throw e;
} finally {
  if (app) await app.close();
  server.closeAllConnections();
  server.close();
}
