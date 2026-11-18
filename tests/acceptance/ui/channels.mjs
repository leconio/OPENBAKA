import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { _electron as electron } from 'playwright-core';
import QRCode from 'qrcode';
import { AttachmentStore } from '../../../packages/host/src/attachments.mjs';
import { readBuildManifest, hash } from '../../../scripts/lib/layout.mjs';
import { setLocale, t as tr } from '../../../packages/i18n/src/index.mjs';
import { openTask } from './helpers/open-task.mjs';

const language = process.argv[2] || 'zh-CN';
setLocale(language);
const root = process.cwd(),
  dataDir = path.resolve(`.kaka/channel-ui-${language}-${process.pid}`),
  out = path.resolve(process.env.KAKA_UI_OUT || `artifacts/qa/channels-user-owned/${language}`);
await fs.mkdir(dataDir, { recursive: true });
await fs.mkdir(out, { recursive: true });
const manifest = await readBuildManifest(),
  media = new AttachmentStore(dataDir);
const icon = await fs.readFile('dist/apps/desktop/resources/icon.png');
const attachments = await media.receive([
  { name: 'synthetic-reference.png', mimeType: 'image/png', data: icon },
  { name: 'synthetic-notes.txt', data: Buffer.from('Synthetic QA attachment. No customer content.') },
]);
const task = {
  id: 'synthetic-media-task',
  sessionId: 'synthetic-media-session',
  title: 'Synthetic image and file task',
  prompt: 'Synthetic QA data: review the attached image and notes.',
  source: 'telegram',
  channelId: 'telegram',
  origin: { kind: 'channel', channelId: 'telegram', conversationId: 'synthetic-owner' },
  status: 'completed',
  result: 'Synthetic result: the reference image and notes were received.',
  createdAt: new Date().toISOString(),
  endedAt: new Date().toISOString(),
  devices: { deviceIds: [] },
  steps: [],
  screenshots: [],
  updates: [],
  attachments,
  outputFiles: [],
  model: { vision: true },
  delivery: 'submitted',
};
await fs.writeFile(
  path.join(dataDir, 'state.json'),
  JSON.stringify({
    settings: {
      language,
      theme: 'light',
      autoStart: false,
      closeBehavior: 'quit',
      closeChosen: true,
      notifications: false,
      adbPath: path.join(dataDir, 'no-device-access.exe'),
    },
    models: [
      {
        id: 'fixture',
        name: 'Synthetic model',
        api: 'openai-completions',
        model: 'fixture',
        baseUrl: 'http://127.0.0.1:9/v1',
        vision: true,
        tools: true,
      },
    ],
    selectedModel: 'fixture',
    tasks: [
      task,
      {
        ...task,
        id: 'interrupted-delivery',
        sessionId: 'interrupted-delivery',
        title: 'Interrupted channel result',
        attachments: [],
        delivery: 'sending',
        deliveryParts: { text: { status: 'submitted' }, 'file:fixture': { status: 'sending' } },
      },
    ],
    sessions: [],
    onboardingDone: true,
  }),
);
const app = await electron.launch({
  executablePath: process.env.KAKA_ELECTRON_EXE || path.join(root, 'node_modules/electron/dist/electron.exe'),
  args: ['.'],
  env: { ...process.env, KAKA_NODE: process.execPath, KAKA_DATA_DIR: dataDir },
  timeout: 40000,
});
const checks = [],
  captures = [],
  errors = [];
const check = (name, condition) => {
  assert.ok(condition, name);
  checks.push(name);
};
let page,
  stage = 'boot';
try {
  page = await app.firstWindow();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.nav > [data-testid="nav:channels"]');
  const invoke = (method, args = {}) =>
    page.evaluate(([method, args]) => window.kaka.invoke(method, args), [method, args]);
  const click = async (action) => {
    const target = page.locator(`[data-testid="${action}"]`).first();
    if (!(await target.isVisible()) && action.startsWith('channel:'))
      await page.locator('.channel-config > summary').click();
    await target.click();
    await page.waitForTimeout(80);
  };
  const openConfig = async () => {
    const section = page.locator('.channel-config');
    if (!(await section.evaluate((node) => node.open))) await section.locator('summary').click();
  };
  const snapshot = () => invoke('state');
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const original = ipcMain._invokeHandlers.get('command');
    const connections = new Set();
    const patch = (state) => ({
      ...state,
      channels: state.channels.map((channel) =>
        connections.has(channel.id) ? { ...channel, status: 'connected', enabled: true } : channel,
      ),
    });
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    const send = contents.send.bind(contents);
    contents.send = (channel, ...args) =>
      send(channel, ...(channel === 'state' ? [patch(args[0]), ...args.slice(1)] : args));
    globalThis.endChannelSaveFixture = () => {
      ipcMain.removeHandler('command');
      ipcMain.handle('command', original);
      contents.send = send;
    };
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args = {}) => {
      if (method === 'state') return patch(await original(event, method, args));
      if (method !== 'channels.saveAndConnect') return original(event, method, args);
      await original(event, 'channels.configure', args);
      connections.add(args.channelId);
      const next = patch(await original(event, 'state', {}));
      BrowserWindow.getAllWindows()[0].webContents.send('state', next);
      return next.channels.find((channel) => channel.id === args.channelId);
    });
  });
  const shot = async (name) => {
    const file = path.join(out, `${name}.png`);
    await page.screenshot({ path: file });
    captures.push(file);
  };
  const noOverflow = () =>
    page
      .locator('.channel-page')
      .evaluate(
        (surface) =>
          surface.scrollWidth <= surface.clientWidth + 1 &&
          [...surface.querySelectorAll('input,.channel-row,.channel-peer')].every(
            (element) => element.getBoundingClientRect().right <= innerWidth + 1,
          ),
      );
  await click('nav:channels');
  const initial = await snapshot();
  check('twelve channels registered', initial.channels.length === 12);
  check('twelve reachable channel rows', (await page.locator('.channel-row').count()) === 12);
  await shot('channels-light');
  for (const item of initial.channels.filter((entry) => entry.id !== 'wechat-clawbot')) {
    stage = item.id;
    await click('nav:channels');
    await click(`nav:channel:${item.id}`);
    check(
      `${item.id}: independent detail page`,
      (await page.locator('.page h1').textContent()) === item.name,
    );
    check(`${item.id}: no horizontal overflow`, await noOverflow());
    if (item.available === false) {
      check(
        'Windows iMessage is explicitly unavailable',
        (await page.locator('.page').textContent()).includes(tr('desktop.channels.openKakabakaMac')),
      );
      check(
        'Windows iMessage has no connect action',
        (await page.locator('[data-testid="channel:connect"]').count()) === 0,
      );
      continue;
    }
    if (!item.fields.length) {
      check(
        `${item.id}: QR connection available`,
        (await page.locator('[data-testid="channel:login"]').count()) === 1,
      );
      continue;
    }
    const detail = page.locator('.channel-config');
    if (!(await detail.evaluate((node) => node.open))) await detail.locator('summary').click();
    if (item.id === 'wecom-app') {
      await click('channel:save');
      check(
        'empty credentials remain unbound',
        !(await snapshot()).channels.find((entry) => entry.id === item.id).bound,
      );
      check(
        'required validation focuses the visible missing field',
        await page
          .locator('#channel-corpId')
          .evaluate(
            (input) =>
              document.activeElement === input &&
              !input.validity.valid &&
              input.getBoundingClientRect().top >= 0,
          ),
      );
      await shot('wecom-app-required-light');
    }
    const credentials = {};
    for (const field of item.fields) {
      if (field.optional) continue;
      let value = field.secret ? `synthetic-user-secret-${item.id}-${field.id}` : `synthetic-${field.id}`;
      if (field.id === 'token' && item.id === 'telegram')
        value = '123456789:synthetic_user_fixture_bot_token';
      if (item.id === 'slack')
        value = field.id === 'botToken' ? 'xoxb-synthetic-user-token' : 'xapp-synthetic-user-token';
      if (field.id === 'homeserver') value = 'https://matrix.example.invalid';
      if (field.id === 'agentId') value = '100001';
      if (field.id === 'encodingAESKey') value = 'A'.repeat(43);
      credentials[field.id] = value;
      await page.locator(`#channel-${field.id}`).fill(value);
    }
    await click('channel:save');
    await page.getByText(tr('desktop.channels.accountConnectedChoose'), { exact: true }).waitFor();
    await openConfig();
    const saved = (await snapshot()).channels.find((entry) => entry.id === item.id);
    check(`${item.id}: real host saved user configuration`, saved.bound);
    check(`${item.id}: Save and connect reaches the transport without a second click`, saved.enabled);
    const disk = await fs.readFile(path.join(dataDir, 'state.json'), 'utf8');
    for (const field of item.fields.filter((entry) => entry.secret)) {
      check(`${item.id}/${field.id}: persisted ciphertext`, !disk.includes(credentials[field.id]));
      check(
        `${item.id}/${field.id}: not returned by snapshot`,
        !JSON.stringify(saved).includes(credentials[field.id]),
      );
      check(
        `${item.id}/${field.id}: masked and cleared after save`,
        (await page.locator(`#channel-${field.id}`).getAttribute('type')) === 'password' &&
          (await page.locator(`#channel-${field.id}`).inputValue()) === '',
      );
    }
    if (item.id === 'wecom-app') await shot('wecom-app-credentials');
  }
  await app.evaluate(() => {
    globalThis.endChannelSaveFixture();
    delete globalThis.endChannelSaveFixture;
  });
  const qr = await QRCode.toDataURL('synthetic-qa-qr-no-platform-login');
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, { qr }) => {
      const original = ipcMain._invokeHandlers.get('command'),
        overlays = new Map();
      const wechat = { logins: 0, cancels: 0, holdNext: false, release: null };
      const patch = (state) => ({
        ...state,
        wechat: { ...state.wechat, ...overlays.get('wechat-clawbot') },
        service: { ...state.service, status: 'ready' },
        channels: state.channels.map((item) => ({ ...item, ...overlays.get(item.id) })),
      });
      globalThis.channelLayoutFixture = { overlays, patch, original, wechat };
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const send = contents.send.bind(contents);
      contents.send = (channel, ...args) =>
        send(channel, ...(channel === 'state' ? [patch(args[0]), ...args.slice(1)] : args));
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args = {}) => {
        if (method === 'state') return patch(await original(event, method, args));
        if (method === 'wechat.login' || method === 'wechat.cancelLogin') {
          const starting = method === 'wechat.login';
          if (starting) {
            wechat.logins++;
            if (wechat.holdNext) {
              wechat.holdNext = false;
              await new Promise((resolve) => {
                wechat.release = resolve;
              });
              throw new Error('Synthetic canceled QR response');
            }
          } else {
            wechat.cancels++;
          }
          overlays.set(
            'wechat-clawbot',
            starting
              ? {
                  status: 'waiting_scan',
                  bound: false,
                  enabled: false,
                  qr,
                  error: null,
                  loginId: `fixture-${wechat.logins}`,
                }
              : { status: 'idle', bound: false, enabled: false, qr: null, error: null, loginId: null },
          );
          const next = patch(await original(event, 'state', {}));
          BrowserWindow.getAllWindows()[0].webContents.send('state', next);
          return next.wechat;
        }
        if (
          !method.startsWith('channels.') ||
          ['channels.configure', 'channels.saveAndConnect', 'channels.list'].includes(method)
        )
          return original(event, method, args);
        const value = overlays.get(args.channelId) || {};
        if (method === 'channels.login')
          Object.assign(value, { status: 'waiting_scan', qr, account: 'Synthetic QA bot' });
        if (method === 'channels.connect')
          Object.assign(value, {
            status: 'connected',
            qr: null,
            bound: true,
            enabled: true,
            account: 'Synthetic QA bot',
            pendingPeers: [{ id: 'synthetic-owner', label: 'Synthetic owner', group: false }],
            peers: [],
          });
        if (method === 'channels.approve') {
          if (args.allowed) {
            value.peers = value.pendingPeers;
            value.pendingPeers = [];
          } else value.peers = [];
        }
        if (method === 'channels.screenshot') value.screenshot = !!args.enabled;
        if (method === 'channels.disconnect')
          Object.assign(value, { status: 'disconnected', enabled: false, qr: null });
        overlays.set(args.channelId, value);
        const next = patch(await original(event, 'state', {}));
        BrowserWindow.getAllWindows()[0].webContents.send('state', next);
        return next.channels.find((entry) => entry.id === args.channelId);
      });
    },
    { qr },
  );
  await click('nav:channels');
  await click('nav:channel:telegram');
  await app.evaluate(
    ({ BrowserWindow }, base) => {
      const fixture = globalThis.channelLayoutFixture;
      fixture.overlays.set('telegram', {
        status: 'connected',
        bound: true,
        enabled: true,
        pendingPeers: [{ id: 'synthetic-owner', label: 'Synthetic owner', group: false }],
        peers: [],
      });
      BrowserWindow.getAllWindows()[0].webContents.send('state', fixture.patch(base));
    },
    await snapshot(),
  );
  check('pending sender is visible', (await page.locator('[data-testid="channel:approve"]').count()) === 1);
  await click('channel:approve');
  check(
    'one click authorizes the selected sender',
    (await page.locator('[data-testid="channel:revoke"]').count()) === 1 &&
      (await page.getByRole('dialog').count()) === 0,
  );
  check(
    'connected channel accepts authorized messages without a receive switch',
    (await page.locator('.channel-account').innerText()).includes(
      tr('desktop.channels.sendMessagesAuthorized'),
    ) && (await page.locator('#channel-enabled').count()) === 0,
  );
  check(
    'message preferences are directly visible outside connection credentials',
    (await page.locator('#channel-screenshot').count()) === 1 &&
      (await page.locator('#channel-screenshot').isVisible()),
  );
  await shot('telegram-connected-light');
  await click('channel:revoke');
  await click('modalYes');
  check(
    'revocation removes allowed conversation',
    (await page.locator('[data-testid="channel:revoke"]').count()) === 0,
  );
  await click('nav:channels');
  await click('nav:channel:qq');
  await click('channel:login');
  await click('modalYes');
  check(
    'QR image actually renders',
    await page.locator('.channel-qr img').evaluate((image) => image.complete && image.naturalWidth > 0),
  );
  await click('channel:disconnect');
  check('cancel removes the QR', (await page.locator('.channel-qr img').count()) === 0);
  await click('nav:channels');
  await click('nav:channel:telegram');
  await openConfig();
  await page.locator('#channel-token').fill('temporary-unsaved-fixture');
  await click('nav:channels');
  check(
    'leaving channel credentials returns to the list without a dialog',
    (await page.locator('[role="dialog"]').count()) === 0 && (await page.locator('.channel-row').count()) > 0,
  );
  await click('nav:channel:telegram');
  check(
    'returning to the channel restores its typed credentials',
    (await page.locator('#channel-token').inputValue()) === 'temporary-unsaved-fixture',
  );
  check(
    'unsubmitted credentials stay out of the saved data',
    !(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8')).includes('temporary-unsaved-fixture'),
  );
  await click('nav:history');
  await page.locator('#history-source').click();
  check(
    'history lists all channel sources',
    (await page.locator('.ui-select-content [role="option"]').count()) === 14,
  );
  await page.locator('.ui-select-content [data-value="telegram"]').click();
  await openTask(page, 'synthetic-media-task');
  await page.waitForSelector('[data-testid="attachmentPreview"]');
  check(
    'image and file appear in conversation',
    (await page.locator('[data-testid="attachmentPreview"]').count()) === 2,
  );
  await shot('media-conversation-light');
  await page.locator('[data-testid="attachmentPreview"]').first().click();
  await page.waitForSelector('.attachment-preview');
  check(
    'image preview decodes',
    await page.locator('.attachment-preview').evaluate((image) => image.complete && image.naturalWidth > 0),
  );
  await shot('image-preview');
  const destination = path.join(dataDir, 'saved-original.png');
  await app.evaluate(({ dialog }, destination) => {
    globalThis.__channelOriginalSaveDialog = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
  }, destination);
  await click('saveAttachment');
  check('native save preserves original image bytes', hash(await fs.readFile(destination)) === hash(icon));
  await app.evaluate(({ dialog }) => {
    dialog.showSaveDialog = globalThis.__channelOriginalSaveDialog;
  });
  await click('closeModal');
  const interrupted = (await snapshot()).tasks.find((entry) => entry.id === 'interrupted-delivery');
  check(
    'restart marks uncertain delivery without discarding sent parts',
    interrupted.delivery === 'unknown' &&
      interrupted.deliveryParts.text.status === 'submitted' &&
      interrupted.deliveryParts['file:fixture'].status === 'unknown',
  );
  await click('nav:history');
  await openTask(page, 'interrupted-delivery');
  await click('delivery');
  check(
    'the resend action is bound to the displayed result',
    (await page.locator('[data-testid="resend"]').getAttribute('data-id')) === 'interrupted-delivery',
  );
  await click('resend');
  check(
    'uncertain delivery asks for a receipt check before sending',
    await page.locator('[data-testid="modalYes"]').isVisible(),
  );
  await page.locator('.modal.confirm [data-testid="closeModal"]').first().click();
  await page.locator('.modal.delivery [data-testid="closeModal"]').first().click();
  stage = 'channel layout review';
  const pushLayout = async (entries = {}) => {
    const base = await snapshot();
    await app.evaluate(
      ({ BrowserWindow }, [base, entries]) => {
        const fixture = globalThis.channelLayoutFixture;
        for (const [id, value] of Object.entries(entries))
          fixture.overlays.set(id, { ...fixture.overlays.get(id), ...value });
        BrowserWindow.getAllWindows()[0].webContents.send('state', fixture.patch(base));
      },
      [base, entries],
    );
    await page.waitForTimeout(80);
  };
  const resize = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setContentSize(width, height),
      [width, height],
    );
    await page.waitForFunction(
      ([width, height]) => Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1,
      [width, height],
    );
  };
  const connectedFixtures = Object.fromEntries(
    initial.channels
      .filter((item) => item.available !== false)
      .map((item) => [
        item.id,
        {
          bound: true,
          enabled: true,
          status: 'connected',
          error: null,
          qr: null,
          account: 'Synthetic QA ' + item.name + ' account',
          screenshot: true,
          pendingPeers: [],
          peers: [{ id: 'synthetic-owner', label: 'Synthetic QA authorized conversation', group: false }],
        },
      ]),
  );
  for (const [theme, width, height] of [
    ['light', 1440, 900],
    ['dark', 860, 640],
  ]) {
    await invoke('settings.save', { theme, textScale: 100 });
    await pushLayout(connectedFixtures);
    await resize(width, height);
    for (const item of initial.channels) {
      stage = `layout ${item.id} ${theme}`;
      await click('nav:channels');
      await click(item.id === 'wechat-clawbot' ? 'nav:wechat' : `nav:channel:${item.id}`);
      await page.locator('main').evaluate((element) => {
        element.scrollTop = 0;
      });
      check(`${item.id}/${theme}: layout fits the viewport`, await noOverflow());
      if (item.available !== false) {
        check(
          `${item.id}/${theme}: preferences are visible without Advanced settings`,
          await page.locator('.channel-preferences').isVisible(),
        );
        check(
          `${item.id}/${theme}: account actions are separate from preferences and credentials`,
          await page.locator('.channel-account-actions').evaluate((el) => !el.closest('details')),
        );
        check(
          `${item.id}/${theme}: labels and switches share row edges`,
          await page.locator('.channel-preferences').evaluate((group) => {
            const rows = Array.from(group.querySelectorAll('.setting-row'));
            const bounds = group.getBoundingClientRect();
            return rows.every((row) => {
              const control = row.lastElementChild.getBoundingClientRect();
              const label = row.querySelector('label').getBoundingClientRect();
              return (
                Math.abs(control.right - (bounds.right - 17)) <= 1 &&
                Math.abs(label.left - (bounds.left + 17)) <= 1
              );
            });
          }),
        );
      }
      await shot(`${item.id}-${theme}-layout`);
    }
  }
  await invoke('settings.save', { theme: 'light', textScale: 100 });
  stage = 'managed channel reconnect status review';
  for (const id of ['feishu', 'dingtalk']) {
    await pushLayout({ [id]: { bound: true, enabled: false, status: 'reconnecting', error: null } });
    await click('nav:channels');
    check(
      `${id}: list shows reconnection progress`,
      (await page.locator(`[data-testid="nav:channel:${id}"]`).innerText()).includes(tr('common.connecting')),
    );
    await click(`nav:channel:${id}`);
    check(
      `${id}: detail shows reconnection progress`,
      (await page.locator('.channel-account').innerText()).includes(tr('common.connecting')),
    );
    check(
      `${id}: reconnecting has one cancellation action and no competing connect action`,
      (await page.locator('[data-testid="channel:disconnect"]').count()) === 1 &&
        (await page.locator('[data-testid="channel:connect"]').count()) === 0,
    );
    await shot(`${id}-reconnecting`);
    await pushLayout({ [id]: { status: 'connected', enabled: true, error: null } });
    check(
      `${id}: recovery restores the connected controls`,
      (await page.locator('.channel-permissions').isVisible()) &&
        (await page.locator('[data-testid="channel:disconnect"]').count()) === 1,
    );
    await click('channel:disconnect');
    check(
      `${id}: explicit disconnect offers reconnection`,
      await page.getByTestId('channel:connect').isVisible(),
    );
  }
  stage = 'WeChat connection status review';
  for (const status of ['connecting', 'reconnecting']) {
    await pushLayout({
      'wechat-clawbot': { bound: true, enabled: false, status, error: null },
    });
    await click('nav:channels');
    check(
      `WeChat ${status}: list reports connection in progress`,
      (await page.locator('[data-testid="nav:wechat"]').innerText()).includes(tr('common.connecting')),
    );
    await click('nav:wechat');
    check(
      `WeChat ${status}: detail reports connection in progress without a duplicate retry`,
      (await page.locator('.channel-account').innerText()).includes(tr('common.connecting')) &&
        (await page.locator('[data-testid="connectWechat"]').isDisabled()) &&
        (await page.locator('[data-testid="connectWechat"]').getAttribute('aria-busy')) === 'true',
    );
  }
  await pushLayout({
    'wechat-clawbot': { bound: true, enabled: true, status: 'connected', error: null },
  });
  await click('nav:channels');
  check(
    'restored WeChat list agrees with the connected detail',
    (await page.locator('[data-testid="nav:wechat"] .pill').innerText()) === tr('common.connected'),
  );
  await shot('channels-connected');
  await click('nav:wechat');
  check(
    'restored WeChat detail is ready for messages and removes the retry button',
    (await page.locator('.channel-account').innerText()).includes(tr('desktop.nowSendMessages')) &&
      (await page.locator('[data-testid="connectWechat"]').count()) === 0,
  );
  await pushLayout({
    'wechat-clawbot': {
      bound: true,
      enabled: false,
      status: 'failed',
      error: 'Synthetic connection failure',
    },
  });
  check(
    'failed WeChat connection remains retryable',
    await page.locator('[data-testid="connectWechat"]').isEnabled(),
  );
  await pushLayout({
    'wechat-clawbot': { bound: false, enabled: false, status: 'waiting_confirm', error: null },
  });
  await click('nav:channels');
  check(
    'scanned WeChat waiting for confirmation is still in progress',
    (await page.locator('[data-testid="nav:wechat"]').innerText()).includes(tr('common.connecting')),
  );
  await pushLayout({
    'wechat-clawbot': { bound: false, enabled: false, status: 'idle', qr: null, error: null },
  });
  stage = 'WeChat QR layout review';
  await click('nav:channels');
  await click('nav:wechat');
  const qrDialog = page.locator('.modal.qr');
  await app.evaluate(() => {
    globalThis.channelLayoutFixture.wechat.holdNext = true;
  });
  await click('bind');
  await qrDialog.waitFor();
  assert.equal((await snapshot()).wechat.loginId, null);
  await page.keyboard.press('Escape');
  await qrDialog.waitFor({ state: 'hidden' });
  check(
    'closing WeChat QR before the login snapshot cancels the pending request once',
    (await app.evaluate(() => globalThis.channelLayoutFixture.wechat.cancels)) === 1,
  );
  await click('bind');
  await page.locator('#qr-content img').waitFor();
  await app.evaluate(() => globalThis.channelLayoutFixture.wechat.release());
  check(
    'late cancellation of the previous QR keeps the replacement usable',
    (await snapshot()).wechat.loginId === 'fixture-2' &&
      (await qrDialog.locator('.notice.error').count()) === 0,
  );
  await page.keyboard.press('Escape');
  await qrDialog.waitFor({ state: 'hidden' });
  check(
    'closing a generated WeChat QR also cancels its login exactly once',
    (await snapshot()).wechat.loginId === null &&
      (await app.evaluate(() => globalThis.channelLayoutFixture.wechat.cancels)) === 2,
  );
  await click('bind');
  await page.locator('#qr-content img').waitFor();
  const qrGeometry = async (name) => {
    const geometry = await page.locator('.modal.qr').evaluate((dialog) => {
      const box = dialog.getBoundingClientRect();
      const footer = dialog.querySelector('.modal-footer');
      const buttons = Array.from(footer.querySelectorAll('button')).map((button) =>
        button.getBoundingClientRect(),
      );
      const image = dialog.querySelector('img.qr');
      return {
        inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        row: buttons.every((button) => Math.abs(button.top - buttons[0].top) <= 1),
        image:
          !!image && image.complete && image.naturalWidth > 0 && image.getBoundingClientRect().width >= 220,
        room: !image || box.width - image.getBoundingClientRect().width >= 100,
        overflow: dialog.scrollWidth > dialog.clientWidth + 1,
      };
    });
    check(
      `${name}: QR dialog, code and footer fit together`,
      geometry.inside && geometry.row && geometry.image && geometry.room && !geometry.overflow,
    );
    await shot(name);
  };
  for (const [scale, width, height] of [
    [100, 1440, 900],
    [125, 1080, 720],
    [200, 860, 640],
  ]) {
    await invoke('settings.save', { textScale: scale });
    await pushLayout();
    await resize(width, height);
    await qrGeometry(`wechat-qr-${scale}`);
  }
  await invoke('settings.save', { theme: 'dark', textScale: 100 });
  await pushLayout();
  await qrGeometry('wechat-qr-dark');
  await pushLayout({ 'wechat-clawbot': { status: 'expired', qr: null } });
  check(
    'expired WeChat code is removed and refresh stays reachable',
    (await page.locator('#qr-content img').count()) === 0 &&
      (await page.locator('[data-testid="refreshQR"]').isVisible()),
  );
  await shot('wechat-qr-expired');
  await pushLayout({ 'wechat-clawbot': { status: 'generating', qr: null, error: null } });
  check(
    'loading WeChat QR retains reachable dialog actions',
    await page.locator('.modal.qr .modal-footer').isVisible(),
  );
  await shot('wechat-qr-loading');
  await pushLayout({
    'wechat-clawbot': { status: 'error', qr: null, error: 'Synthetic QR connection failure' },
  });
  check(
    'QR failure has a refresh action without an obsolete code',
    (await page.locator('#qr-content img').count()) === 0 &&
      (await page.locator('[data-testid="refreshQR"]').isVisible()),
  );
  await shot('wechat-qr-error');
  await click('refreshQR');
  await page.locator('#qr-content img').waitFor();
  await pushLayout({ 'wechat-clawbot': { status: 'waiting_confirm', qr: null } });
  check(
    'phone confirmation state hides the already scanned code',
    (await page.locator('#qr-content img').count()) === 0,
  );
  await pushLayout({
    'wechat-clawbot': {
      status: 'connected',
      bound: true,
      enabled: true,
      qr: null,
      account: 'Synthetic QA WeChat',
    },
  });
  check(
    'connected WeChat has one completion action instead of competing cancel and refresh actions',
    (await page.locator('.modal.qr .modal-footer button').count()) === 1 &&
      (await page.locator('.modal.qr .modal-footer button').textContent()).trim() === tr('desktop.done'),
  );
  check(
    'WeChat is ready for messages as soon as it connects',
    (await page.locator('#qr-content').innerText()).includes(tr('desktop.nowSendMessages')) &&
      (await page.locator('#wx-enabled').count()) === 0,
  );
  await shot('wechat-qr-connected');
  await click('closeModal');
  await click('nav:channels');
  await click('nav:channel:wecom-app');
  await openConfig();
  await invoke('settings.save', { theme: 'dark' });
  await page.waitForTimeout(120);
  await click('nav:channels');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 720));
  await page.waitForTimeout(120);
  check('compact dark list has no horizontal overflow', await noOverflow());
  await shot('channels-compact-dark');
  await click('nav:channel:wecom-app');
  await openConfig();
  check('compact credential fields fit', await noOverflow());
  await shot('wecom-app-compact-dark');
  stage = 'credential and preference failure recovery';
  const draftSecret = 'synthetic-unsaved-credential-kept-on-failure';
  await page.locator('#channel-corpSecret').fill(draftSecret);
  await page.locator('#channel-agentId').fill('invalid-agent-id');
  await click('channel:save');
  const configError = page.locator('#channel-config-error');
  await configError.waitFor({ state: 'visible' });
  check(
    'configure validation appears beside Save',
    (await configError.textContent()).includes(tr('host.channels.invalidWecomApp')) &&
      (await configError.evaluate((element) => element.closest('form')?.id === 'channel-form')),
  );
  check(
    'configure error is focused and inside compact viewport',
    await configError.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return document.activeElement === element && box.top >= 0 && box.bottom <= innerHeight;
    }),
  );
  check(
    'configure validation retains typed credentials',
    (await page.locator('#channel-corpSecret').inputValue()) === draftSecret,
  );
  await shot('wecom-app-validation-compact-dark');
  await page.locator('#channel-agentId').fill('100001');
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('command');
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args = {}) => {
      if (
        method === 'channels.saveAndConnect' ||
        method === 'channels.screenshot' ||
        (method === 'settings.save' && 'channelKeepAwake' in args)
      )
        throw new Error('Synthetic persistence failure — retry after storage recovery');
      return original(event, method, args);
    });
  });
  await click('channel:save');
  await page.waitForFunction(() =>
    document.querySelector('#channel-config-error')?.textContent.includes('Synthetic persistence failure'),
  );
  check(
    'raw channel error is hidden in troubleshooting details',
    !(await configError.locator('pre').isVisible()),
  );
  check(
    'storage failure stays visible beside Save',
    await configError.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return (
        !element.hidden && document.activeElement === element && box.top >= 0 && box.bottom <= innerHeight
      );
    }),
  );
  check(
    'storage failure preserves typed secret',
    (await page.locator('#channel-corpSecret').inputValue()) === draftSecret,
  );
  await shot('wecom-app-save-failure-compact-dark');
  for (const id of ['channel-screenshot', 'channel-keepawake']) {
    const control = page.locator(`#${id}`);
    const saved = await control.isChecked();
    await control.click();
    await page.waitForFunction(
      ([id, saved]) => {
        const input = document.getElementById(id);
        return !input.disabled && input.checked === saved;
      },
      [id, saved],
    );
    check(`${id}: failed preference resets only its control`, (await control.isChecked()) === saved);
    check(
      `${id}: failed preference retains unsaved credential`,
      (await page.locator('#channel-corpSecret').inputValue()) === draftSecret,
    );
  }
  await shot('wecom-app-preference-failure-compact-dark');
  await click('nav:channels');
  check(
    'failed saves allow returning to the channel list without a dialog',
    (await page.locator('[role="dialog"]').count()) === 0 && (await page.locator('.channel-row').count()) > 0,
  );
  await click('nav:channel:wecom-app');
  check(
    'reopening the channel after failure restores the credential draft',
    (await page.locator('#channel-corpSecret').inputValue()) === draftSecret,
  );
  check('no renderer exceptions', errors.length === 0);
  for (const entry of [...manifest.sources, ...manifest.files])
    check(`frozen ${entry.file}`, hash(await fs.readFile(entry.file)) === entry.sha256);
  const receipt = {
    scope:
      'Real Windows Electron UI; synthetic account state and media. Real user-config encryption and original-file save; transport status is an IPC fixture. No platform login, cloud model or phone access.',
    language,
    sourceSnapshotId: manifest.sourceSnapshotId,
    executable: process.env.KAKA_ELECTRON_EXE || 'workspace Electron',
    checks,
    captures,
    errors,
    checkedAt: new Date().toISOString(),
    testSha256: createHash('sha256')
      .update(await fs.readFile('tests/acceptance/ui/channels.mjs'))
      .digest('hex'),
  };
  await fs.writeFile(path.join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(
    JSON.stringify({
      language,
      checks: checks.length,
      screenshots: captures.length,
      sourceSnapshotId: receipt.sourceSnapshotId,
      errors,
    }),
  );
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  await fs.writeFile(
    path.join(out, 'failure.json'),
    JSON.stringify({ stage, error: String(error.message), errors, checks }, null, 2),
  );
  throw error;
} finally {
  await app.close();
}
