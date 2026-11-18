import { openTask } from './open-task.mjs';

// Uses only the full UI run's isolated data; never submits a model/phone task.
export async function verifyWindowChromeUI({ app, page, click, state, check, shot, size, waitFor }) {
  const back = page.locator('[data-window-action="windowBack"]');
  const forward = page.locator('[data-window-action="windowForward"]');
  const before = await state();
  const taskIds = before.tasks.map((task) => task.id).sort();
  check('Windows custom titlebar is visible', await page.locator('#window-bar').isVisible());
  check(
    'native duplicate menu bar is hidden',
    await app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isMenuBarVisible()),
  );
  check('application menus share one brand menu', (await page.locator('[data-menu="app"]').count()) === 1);
  check(
    'application menu contains only File Edit View and Help',
    await app.evaluate(
      ({ Menu }) =>
        JSON.stringify(Menu.getApplicationMenu().items.map((item) => item.id)) ===
        JSON.stringify(['file', 'edit', 'view', 'help']),
    ),
  );
  const geometry = async (label) => {
    check(
      label + ': drag region, no-drag controls and native button reserve',
      await page.evaluate(() => {
        const bar = document.getElementById('window-bar');
        const last = bar.querySelector('.window-actions').getBoundingClientRect();
        const shell = document.querySelector('.shell').getBoundingClientRect();
        const nativeBar = navigator.windowControlsOverlay.getTitlebarAreaRect();
        return (
          getComputedStyle(bar).webkitAppRegion === 'drag' &&
          getComputedStyle(bar.querySelector('button')).webkitAppRegion === 'no-drag' &&
          last.right <= bar.getBoundingClientRect().right &&
          bar.getBoundingClientRect().right <= innerWidth - 130 &&
          Math.abs(shell.top - nativeBar.height) <= 1 &&
          Math.abs(shell.top - bar.getBoundingClientRect().bottom) <= 1 &&
          document.querySelectorAll('.topbar').length === 0 &&
          shell.bottom <= innerHeight
        );
      }),
    );
  };
  await size(1440, 900);
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await click('new');
  await geometry('wide');
  await shot('chrome-home');
  await click('nav:devices');
  await click('nav:settings');
  await click('settings:general');
  await click('settings:diagnostics');
  await page
    .locator('details')
    .filter({ has: page.locator('#setting-adb') })
    .locator('summary')
    .click();
  await page.locator('#setting-adb').fill('C:\\unsaved-titlebar-check\\adb.exe');
  await page.locator('[data-detail="log-maintenance"] > summary').click();
  const savedLogDays = await page.locator('#setting-logdays').inputValue();
  await page.locator('#setting-logdays').selectOption(savedLogDays === '7' ? '14' : '7');
  await back.click();
  await page.waitForSelector('#setting-close');
  check('Back leaves diagnostics without a confirmation', (await page.getByRole('dialog').count()) === 0);
  await forward.click();
  await page.waitForSelector('#setting-adb');
  check(
    'Forward restores the uncommitted component path',
    (await page.locator('#setting-adb').inputValue()) === 'C:\\unsaved-titlebar-check\\adb.exe' &&
      (await state()).settings.adbPath === before.settings.adbPath,
  );
  await back.click();
  await click('nav:channels');
  check('new navigation clears forward history', await forward.isDisabled());
  await click('new');
  const completed = before.tasks.find((task) => task.status === 'completed');
  if (completed) {
    await openTask(page, completed.id);
    const title = await page.locator('.page-title').textContent();
    await click('nav:devices');
    await back.click();
    check('Back reopens the same conversation', (await page.locator('.page-title').textContent()) === title);
    await back.click();
    check(
      'Back restores empty composer',
      (await page.locator('.conversation.is-empty #draft').count()) === 1 &&
        (await page.locator('.message.assistant').count()) === 0,
    );
    await forward.click();
    check('Forward restores conversation title', (await page.locator('.page-title').textContent()) === title);
    await shot('chrome-conversation');
  }
  await page.keyboard.press('F10');
  check(
    'F10 focuses application menu',
    await page.locator('[data-menu="app"]').evaluate((el) => el === document.activeElement),
  );
  await page.keyboard.press('ArrowRight');
  check(
    'menu supports arrow key navigation',
    await page.locator('[data-menu="app"]').evaluate((el) => el === document.activeElement),
  );
  await app.evaluate(({ Menu }) => {
    globalThis.chromeMenuOpened = false;
    const menu = Menu.getApplicationMenu();
    menu.once('menu-will-show', () => (globalThis.chromeMenuOpened = true));
  });
  await page.keyboard.press('ArrowDown');
  await waitFor(() => app.evaluate(() => globalThis.chromeMenuOpened));
  check(
    'renderer opens the real native menu',
    (await page.locator('[data-menu="app"]').getAttribute('aria-expanded')) === 'true',
  );
  await app.evaluate(({ Menu, BrowserWindow }) =>
    Menu.getApplicationMenu().closePopup(BrowserWindow.getAllWindows()[0]),
  );
  await page.waitForFunction(
    () => document.querySelector('[data-menu="app"]').getAttribute('aria-expanded') === 'false',
  );
  check(
    'invalid menu requests are rejected',
    await page.evaluate(async () => {
      for (const args of [
        { id: 'unknown', x: 1, y: 1 },
        { id: 'devices', x: 1, y: 1 },
        { id: 'channels', x: 1, y: 1 },
        { id: 'file', x: '1', y: 1 },
      ]) {
        if (
          await window.kaka.invoke('window.menu', args).then(
            () => true,
            () => false,
          )
        )
          return false;
      }
      return window.kaka.invoke('window.theme', { theme: 'invalid' }).then(
        () => false,
        () => true,
      );
    }),
  );
  await page.keyboard.press('Alt');
  check(
    'Alt does not reveal a duplicate native menu bar',
    await app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isMenuBarVisible()),
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await geometry('dark');
  await shot('chrome-dark');
  await size(1080, 720);
  await geometry('compact');
  await shot('chrome-compact');
  await size(860, 640);
  await geometry('minimum');
  await shot('chrome-minimum');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
  await waitFor(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()));
  await geometry('maximized');
  check(
    'native maximize works',
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()),
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
  await size(1440, 900);
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await click('new');
  const after = await state();
  check(
    'titlebar navigation creates no execution records',
    JSON.stringify(after.tasks.map((task) => task.id).sort()) === JSON.stringify(taskIds),
  );
  check(
    'titlebar navigation preserves saved drafts',
    JSON.stringify(after.conversationDrafts) === JSON.stringify(before.conversationDrafts),
  );
}
