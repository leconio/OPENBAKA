import assert from 'node:assert/strict';
import { t } from '../../../../packages/i18n/src/index.mjs';

// Test-only interception in a disposable Electron process. This verifies
// mouse-to-IPC behavior, not physical phone gestures or Mobile MCP outcomes.
export async function verifyManualGestures(app, page, fixture, snapshot, push, shot) {
  await app.evaluate(({ ipcMain }, image) => {
    const handlers = ipcMain._invokeHandlers,
      original = handlers?.get('command');
    if (typeof original !== 'function') throw new Error('Cannot install isolated gesture trace');
    globalThis.__kakaGestureOriginal = original;
    globalThis.__kakaGestureTrace = [];
    ipcMain.removeHandler('command');
    ipcMain.handle('command', async (event, method, args) => {
      if (method === 'screen.manual') {
        if (globalThis.__kakaGestureReject) throw new Error(globalThis.__kakaGestureReject);
        globalThis.__kakaGestureTrace.push(JSON.parse(JSON.stringify(args)));
        return { content: [] };
      }
      if (method === 'screen.preview')
        return {
          ...image,
          serial: args.serial,
          capturedAt: new Date(Date.now() - (globalThis.__kakaGestureStaleFrame ? 16000 : 0)).toISOString(),
        };
      return original(event, method, args);
    });
  }, fixture);
  const checks = [],
    trace = () => app.evaluate(() => globalThis.__kakaGestureTrace);
  try {
    await push(snapshot);
    await page.waitForFunction(() => document.querySelector('#phone-image')?.naturalWidth > 0);
    await page.waitForFunction(
      () => document.querySelector('.phone-frame')?.getAttribute('aria-busy') !== 'true',
    );
    if (await page.locator('.preview-paused').count()) await page.locator('[data-testid="preview"]').click();
    await page.waitForFunction(
      () =>
        !document.querySelector('.preview-paused') &&
        document.querySelector('.phone-frame')?.getAttribute('aria-busy') !== 'true',
    );
    const image = page.locator('#phone-image');
    await image.click();
    await page.waitForTimeout(450);
    assert.deepEqual(
      (await trace()).map((x) => x.name),
      ['mobile_click_on_screen_at_coordinates'],
    );
    checks.push('Mock IPC: one click dispatches one tap');
    await image.dblclick({ delay: 40 });
    await page.waitForTimeout(450);
    assert.deepEqual(
      (await trace()).map((x) => x.name),
      ['mobile_click_on_screen_at_coordinates', 'mobile_double_tap_on_screen'],
    );
    checks.push('Mock IPC: double click does not dispatch intermediate single taps');
    let box = await image.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(650);
    await page.mouse.up();
    await page.waitForTimeout(120);
    assert.equal((await trace()).at(-1).name, 'mobile_long_press_on_screen_at_coordinates');
    checks.push('Mock IPC: hold dispatches a long press');
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(300);
    const wheel = (await trace()).at(-1);
    assert.equal(wheel.name, 'mobile_swipe_on_screen');
    assert.equal(wheel.arguments.direction, 'up');
    checks.push('Mock IPC: wheel scroll maps to the intended swipe');
    await app.evaluate(
      ({}, message) => (globalThis.__kakaGestureReject = message),
      t('host.phoneActionFailedInspect', { p0: 'mobile_click_on_screen_at_coordinates' }),
    );
    await image.click();
    const toast = page.locator('#toast.visible');
    await toast.waitFor();
    assert.equal(await toast.innerText(), t('desktop.feedback.tapDidntFinish'));
    assert.equal(await page.locator('.action-problem').count(), 0);
    assert.equal(await toast.evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
    await shot('phone-tap-toast');
    await toast.waitFor({ state: 'hidden', timeout: 6000 });
    await app.evaluate(() => (globalThis.__kakaGestureReject = false));
    checks.push('Mock IPC: a failed tap shows a short, nonblocking toast that dismisses itself');
    const before = (await trace()).length;
    await page.mouse.down();
    await push({ ...snapshot, serial: 'demo-B' });
    await page.mouse.up();
    await page.waitForTimeout(450);
    assert.equal((await trace()).length, before);
    checks.push('Mock IPC: phone switching cancels an in-flight pointer');
    await app.evaluate(() => (globalThis.__kakaGestureStaleFrame = true));
    await push(snapshot);
    await page.waitForFunction(() => {
      const frame = document.querySelector('#phone-image');
      return frame?.naturalWidth > 0 && !frame.classList.contains('manual-cursor');
    });
    await page.locator('#phone-image').click();
    await page.waitForTimeout(450);
    assert.equal((await trace()).length, before);
    checks.push('Mock IPC: stale screen rejects manual dispatch');
    return checks;
  } finally {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('command');
      ipcMain.handle('command', globalThis.__kakaGestureOriginal);
      delete globalThis.__kakaGestureOriginal;
      delete globalThis.__kakaGestureTrace;
      delete globalThis.__kakaGestureReject;
      delete globalThis.__kakaGestureStaleFrame;
    });
    await push(snapshot);
  }
}
