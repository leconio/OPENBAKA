import { t as tr } from '../../../../packages/i18n/src/index.mjs';

// Isolated UI fixtures. The real host/vault/desktop-unlock path has separate unit tests.
export async function verifyDeviceDetailsUI({ app, page, state, click, shot, check, size, waitFor }) {
  const actual = await state();
  const snapshot = {
    ...actual,
    devices: [
      { serial: 'demo-A', state: 'device', model: 'Galaxy · Demo', transport: 'USB' },
      { serial: 'demo-B', state: 'device', model: 'Backup · Demo', transport: 'Wi-Fi' },
    ],
    deviceUnlocks: {},
    tasks: actual.tasks,
    serial: 'demo-A',
  };
  await app.evaluate(
    ({ ipcMain, BrowserWindow }, [snapshot, badPin]) => {
      const original = ipcMain._invokeHandlers.get('command');
      const f = (globalThis.deviceDetailFixture = {
        original,
        state: snapshot,
        saves: [],
        views: [],
        fail: false,
        checkFail: false,
        checks: 0,
        badPin,
      });
      const push = () => BrowserWindow.getAllWindows()[0].webContents.send('state', f.state);
      ipcMain.removeHandler('command');
      ipcMain.handle('command', async (event, method, args) => {
        if (method === 'device.check') {
          f.checks++;
          if (f.checkFail) throw Error('Synthetic connection error');
          return {
            serial: args.serial,
            status: { locked: true, screenOff: true, android: '17' },
            apiLevel: 37,
            size: { width: 1080, height: 2340 },
            checks: [{ ok: true }],
            inputMethod: 'Illustrative keyboard',
            displays: [0],
          };
        }
        if (method === 'device.unlock.save') {
          if (f.fail) throw Error('Synthetic persistence failure');
          if (args.mode === 'automatic' && args.kind === 'pin' && !/^\d{4,16}$/.test(args.password))
            throw Error(f.badPin);
          f.saves.push({
            serial: args.serial,
            mode: args.mode,
            kind: args.kind,
            hasPassword: !!args.password,
          });
          if (args.mode === 'manual') delete f.state.deviceUnlocks[args.serial];
          else
            f.state.deviceUnlocks[args.serial] = {
              kind: args.kind,
              mode: 'automatic',
              hasPassword: true,
              blocked: false,
            };
          push();
          return f.state.deviceUnlocks;
        }
        if (method === 'screen.preview') f.views.push(args.serial);
        if (method === 'device.focus' || method === 'device.control')
          throw Error('Viewing phone details must not prepare control');
        return original(event, method, args);
      });
      push();
    },
    [snapshot, tr('common.enter416')],
  );
  const push = async (patch) =>
    app.evaluate(({ BrowserWindow }, patch) => {
      const f = globalThis.deviceDetailFixture;
      f.state = { ...f.state, ...patch };
      BrowserWindow.getAllWindows()[0].webContents.send('state', f.state);
    }, patch);
  const open = async (serial = 'demo-A') => {
    await click('nav:devices');
    await page.locator(`.phone-card[data-serial="${serial}"]`).click({ button: 'right' });
    await page.locator('#device-technical > summary').click();
    await page.waitForFunction(() => document.getElementById('device-check-facts')?.children.length === 3);
  };
  const field = () => page.locator('#device-lock-password');
  const save = () => page.locator('[data-testid="device:save"]');
  const geometry = async (label) =>
    check(
      label + ': password controls and footer fit',
      await page.locator('.manageDevice').evaluate((modal) => {
        const body = modal.querySelector('.modal-body'),
          footer = modal.querySelector('.modal-footer').getBoundingClientRect();
        return (
          body.scrollWidth <= body.clientWidth &&
          footer.bottom <= innerHeight &&
          footer.top >= 0 &&
          Array.from(modal.querySelectorAll('button,input,select'))
            .filter((el) => el.offsetParent !== null)
            .every((el) => el.getBoundingClientRect().right <= modal.getBoundingClientRect().right)
        );
      }),
    );
  try {
    await size(1440, 900);
    await open();
    check(
      'opening phone details reads status',
      (await app.evaluate(() => globalThis.deviceDetailFixture.checks)) === 1,
    );
    check(
      'password field is in the lock-screen section',
      (await field().isVisible()) && (await field().getAttribute('type')) === 'password',
    );
    check('blank password does not enable Save', await save().isDisabled());
    await geometry('wide');
    await shot('device-overview');
    await click('checkPhone');
    check(
      'recheck reads the selected phone again',
      (await app.evaluate(() => globalThis.deviceDetailFixture.checks)) === 2,
    );
    await field().fill('12');
    await click('device:save');
    check(
      'PIN validation retains typed input',
      (await field().inputValue()) === '12' &&
        (await page.locator('#device-unlock-status').textContent()) === tr('common.enter416'),
    );
    await field().fill('739254');
    await click('device:reveal');
    check('password visibility is explicitly controlled', (await field().getAttribute('type')) === 'text');
    await click('device:reveal');
    await app.evaluate(() => (globalThis.deviceDetailFixture.fail = true));
    await click('device:save');
    check(
      'failed save retains input and offers retry without exposing raw error',
      (await field().inputValue()) === '739254' &&
        (await page.locator('#device-unlock-status').textContent()) === tr('common.unlockSettingsWerent') &&
        !(await save().isDisabled()),
    );
    await shot('device-save-error');
    await app.evaluate(() => (globalThis.deviceDetailFixture.fail = false));
    await click('device:save');
    await page.waitForFunction(() => document.getElementById('device-lock-password')?.value === '');
    check(
      'successful save clears password and restores masking',
      (await field().getAttribute('type')) === 'password' &&
        (await save().isDisabled()) &&
        (await page.locator('#device-unlock-saved').textContent()) ===
          tr('desktop.devices.autoUnlockEnabled'),
    );
    check(
      'saved credential is routed only to the selected phone',
      await app.evaluate(
        () =>
          globalThis.deviceDetailFixture.saves.length === 1 &&
          globalThis.deviceDetailFixture.saves[0].serial === 'demo-A',
      ),
    );
    await shot('device-password-saved');
    await page.keyboard.press('Escape');
    await open('demo-B');
    check(
      'another phone never receives a saved credential or input',
      (await field().inputValue()) === '' &&
        (await page.locator('#device-unlock-saved').textContent()) === tr('desktop.devices.passwordSaved'),
    );
    await field().fill('739254');
    await page.keyboard.press('Escape');
    check('close protects an unsaved password', await page.locator('#device-pending-action').isVisible());
    await click('device:stay');
    check('Keep editing retains input', (await field().inputValue()) === '739254');
    await page.keyboard.press('Escape');
    await click('device:discard');
    await page.waitForSelector('.manageDevice', { state: 'hidden' });
    await open();
    check(
      'reopening retains metadata and never fills a stored password',
      (await field().inputValue()) === '' &&
        (await field().getAttribute('placeholder')) === tr('common.encryptedPasswordSaved'),
    );
    await click('device:remove');
    check(
      'removing a saved password updates the same dialog without another confirmation',
      (await field().inputValue()) === '' &&
        (await page.locator('#device-unlock-saved').textContent()) === tr('desktop.devices.passwordSaved'),
    );
    await field().fill('739254');
    await click('device:save');
    await push({
      deviceUnlocks: { 'demo-A': { kind: 'pin', mode: 'automatic', hasPassword: true, blocked: true } },
    });
    await page.waitForFunction(() =>
      document
        .getElementById('device-unlock-saved')
        .textContent.includes(document.documentElement.lang === 'en' ? 'paused' : '暂停'),
    );
    check('blocked password asks for a replacement', await save().isDisabled());
    check(
      'blocked unlock clears obsolete save-success feedback',
      (await page.locator('#device-unlock-status').textContent()) === '',
    );
    await shot('device-unlock-paused');
    await push({
      deviceUnlocks: { 'demo-A': { kind: 'pin', mode: 'automatic', hasPassword: true, blocked: false } },
    });
    await size(1080, 720);
    await geometry('compact');
    await shot('device-compact');
    await push({ settings: { ...snapshot.settings, theme: 'dark' } });
    await page.waitForFunction(() => document.body.dataset.theme === 'dark');
    await shot('device-dark');
    await size(860, 640);
    await field().scrollIntoViewIfNeeded();
    await geometry('minimum');
    await shot('device-minimum');
    await page.keyboard.press('Tab');
    check(
      'keyboard focus remains in the device dialog',
      await page.evaluate(() => !!document.activeElement.closest('.manageDevice')),
    );
    await push({
      tasks: [
        {
          id: 'device-busy',
          status: 'running',
          devices: { deviceIds: ['demo-A'] },
          source: 'desktop',
          createdAt: new Date().toISOString(),
          prompt: 'UI fixture',
          steps: [],
          screenshots: [],
        },
        ...snapshot.tasks,
      ],
    });
    await waitFor(async () => !(await field().isDisabled()));
    await field().fill('846291');
    check(
      'active task permits password editing while keeping its phone allocation stable',
      !(await save().isDisabled()) && (await page.locator('[data-testid="toggleAvailability"]').isDisabled()),
    );
    await click('device:save');
    await waitFor(async () => (await field().inputValue()) === '');
    check('password changes are saved during a running task', await save().isDisabled());
    await shot('device-task-busy');
    await push({ tasks: snapshot.tasks, devices: [] });
    await waitFor(() => field().isDisabled());
    check(
      'disconnected phone disables password, check and view controls',
      (await page.locator('.manageDevice [data-testid="inspectPhone"]').isDisabled()) &&
        (await page.locator('.manageDevice [data-testid="checkPhone"]').isDisabled()),
    );
    await shot('device-offline');
    await push({ devices: snapshot.devices });
    await app.evaluate(() => (globalThis.deviceDetailFixture.checkFail = true));
    await click('checkPhone');
    check(
      'connection read error has retry guidance',
      (await page.locator('#device-check-message').textContent()) === tr('desktop.devices.readStatusCheck'),
    );
    await app.evaluate(() => (globalThis.deviceDetailFixture.checkFail = false));
    await click('checkPhone');
    await size(1440, 900);
    await push({ settings: snapshot.settings });
    await page.locator('.manageDevice [data-testid="inspectPhone"]').click();
    await waitFor(() => app.evaluate(() => globalThis.deviceDetailFixture.views.length > 0));
    check(
      'View requests a read-only preview of the selected phone',
      await app.evaluate(() => globalThis.deviceDetailFixture.views[0] === 'demo-A'),
    );
    await click('nav:devices');
  } finally {
    await app.evaluate(({ ipcMain, BrowserWindow }, actual) => {
      const f = globalThis.deviceDetailFixture;
      ipcMain.removeHandler('command');
      ipcMain.handle('command', f.original);
      delete globalThis.deviceDetailFixture;
      BrowserWindow.getAllWindows()[0].webContents.send('state', actual);
    }, actual);
  }
}
