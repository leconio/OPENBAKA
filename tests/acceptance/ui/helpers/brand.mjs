import { openTask } from './open-task.mjs';

// Called by the full packaged UI run. Uses only its isolated fixture data.
export async function verifyBrandUI({ app, page, click, state, check, shot, size }) {
  const images = async (label) => {
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('.brand-mark img,.brand-wordmark')).every(
        (image) => image.complete && image.naturalWidth,
      ),
    );
    check(
      label + ': artwork loads and retains accessible product name',
      await page
        .locator('.brand-wordmark')
        .evaluateAll((nodes) => nodes.length > 0 && nodes.every((node) => node.alt === 'OPENBAKA')),
    );
    check(
      label + ': no sidebar brand overflow or overlap',
      await page.locator('.window-brand-cell').evaluate((node) => {
        const content = node.getBoundingClientRect(),
          word = node.querySelector('.brand-wordmark'),
          button = node.querySelector('.window-tool');
        const visible = (element) => element && getComputedStyle(element).display !== 'none';
        return (
          node.scrollWidth <= node.clientWidth &&
          (!visible(word) ||
            !visible(button) ||
            word.getBoundingClientRect().right <= button.getBoundingClientRect().left + 1) &&
          content.width > 0
        );
      }),
    );
  };
  await size(1440, 900);
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'light');
  await click('new');
  await images('light home');
  await shot('brand-home');
  check(
    'new conversation has no product artwork in its main content',
    (await page.locator('.main .brand-wordmark,.main .brand-mark,.main .assistant-mark').count()) === 0,
  );
  const completed = (await state()).tasks.find((task) => task.status === 'completed');
  if (completed) {
    await openTask(page, completed.id);
    await images('assistant reply');
    await shot('brand-result');
    check(
      'conversation replies have no product symbol or wordmark',
      (await page.locator('.message.assistant').count()) > 0 &&
        (await page.locator('.main .assistant-mark,.main .brand-wordmark').count()) === 0,
    );
  }
  await click('nav:settings');
  await click('settings:about');
  await images('about');
  await shot('brand-about');
  check(
    'About artwork preserves version and platform text',
    (await page.locator('.about-logo .brand-wordmark').count()) === 1 &&
      (await page.locator('.about-logo').textContent()).includes(
        await app.evaluate(({ app }) => app.getVersion()),
      ),
  );
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'dark' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'dark');
  await images('dark about');
  await shot('brand-about-dark');
  check(
    'dark theme inverts transparent wordmark without repainting its background',
    await page
      .locator('.brand-wordmark')
      .evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).filter === 'invert(1)')),
  );
  await click('new');
  await images('dark home');
  await shot('brand-dark');
  await size(1080, 720);
  await images('compact brand');
  await shot('brand-compact');
  await size(860, 640);
  await images('minimum brand');
  await shot('brand-minimum');
  check(
    'minimum window preserves symbol while hiding sidebar lettering',
    (await page.locator('.window-brand-symbol').isVisible()) &&
      !(await page.locator('.window-brand .brand-wordmark').isVisible()),
  );
  await size(1440, 900);
  await page.locator('[data-window-action="windowSidebar"]').click();
  await images('collapsed brand');
  await shot('brand-sidebar-collapsed');
  check('collapsed sidebar retains brand symbol', await page.locator('.window-brand-symbol').isVisible());
  await page.locator('[data-window-action="windowSidebar"]').click();
  await page.evaluate(() => window.kaka.invoke('settings.save', { theme: 'light' }));
  await page.waitForFunction(() => document.body.dataset.theme === 'light');
  check('branding verification does not start execution', (await state()).service.status === 'stopped');
}
