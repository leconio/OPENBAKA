import fs from 'node:fs/promises';
import path from 'node:path';
import { t as tr } from '../../../../packages/i18n/src/index.mjs';
import { openTask } from './open-task.mjs';

// Uses the real library store and native-dialog bridge in an isolated app.
// Dialog responses select fixture paths. The desktop harness supplies a local
// model fixture for phone-arrival waits; it never dispatches to a real phone.
export async function verifySkillsUI({ app, page, dataDir, click, state, check, shot, waitFor, size }) {
  await click('nav:skills');
  const builtin = (await state()).skills.items.find((item) => item.slug === 'install-app');
  check('app setup ships as an enabled built-in workflow', !!builtin?.builtin && builtin.enabled);
  check(
    'the enabled built-in keeps its switch and omits the Use shortcut',
    (await page.locator(`[data-skill-toggle="${builtin.id}"]`).isChecked()) &&
      (await page.locator(`.skill-row[data-skill="${builtin.id}"] [data-testid="skill:use"]`).count()) === 0,
  );
  await shot('skills-builtin');
  await page.locator(`.skill-main[data-skill="${builtin.id}"]`).click();
  check(
    'built-in instructions open without Edit or Use shortcuts',
    (await page.locator('.skill-document').innerText()).includes('mobile_install_local_apk') &&
      (await page
        .locator('[role="dialog"] [data-testid="skill:edit"], [role="dialog"] [data-testid="skill:use"]')
        .count()) === 0,
  );
  await page.keyboard.press('Escape');
  const apk = path.join(dataDir, 'fixture.apk');
  await fs.writeFile(apk, 'local picker fixture only');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, apk);
  await click('new');
  await click('chooseApk');
  await waitFor(async () => (await state()).conversationDrafts?.['']?.skillSelection?.id === builtin.id);
  const picked = await state();
  check(
    'APK picker binds only file metadata and the built-in skill to the draft',
    picked.draftApks?.['']?.name === 'fixture.apk' && picked.draftApks[''].file === undefined,
  );
  const message = '每天早上 8 点打开 Example 签到';
  await page.locator('#draft').fill(message);
  await page.locator('#draft').press('Enter');
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device', 45000);
  const apkTask = (await state()).tasks[0];
  check(
    'an APK draft with a schedule-like message is submitted as a regular task once',
    apkTask.prompt === message &&
      apkTask.apk.id === picked.draftApks[''].id &&
      !(await state()).draftApks?.[''] &&
      (await page.locator('#schedule-form').count()) === 0,
  );
  await click('stop');
  await page.evaluate(() => window.kaka.invoke('service.stop'));
  await click('nav:skills');
  await click('skill:new');
  await click('skill:save');
  check('skill editor validates empty fields', !!(await page.locator('.modal-error').textContent()));
  await page.locator('#skill-title').fill('多个 App 比价');
  await page.locator('#skill-description').fill('Compare the same product across apps.');
  const body =
    '# Compare\nConfirm the item and compare the total price.\n<img src=x onerror="window.skillXss=1">';
  await page.locator('#skill-body').fill(body);
  await shot('skill-editor');
  await page.keyboard.press('Escape');
  check(
    'unsaved skill stays in the editor',
    (await page.locator('#skill-discard').isVisible()) &&
      (await page.locator('#skill-body').inputValue()) === body,
  );
  await click('skill:keepEditing');
  await click('skill:save');
  await waitFor(async () => (await state()).skills.items.some((item) => !item.builtin));
  const first = (await state()).skills.items.find((item) => !item.builtin);
  await shot('skills-list');
  await page.locator('#skill-search').fill('missing-value');
  check('skill search filters by user content', (await page.locator('.skill-main').count()) === 0);
  await page.locator('#skill-search').fill('比价');
  check(
    'skill search preserves CJK names in either locale',
    (await page.locator('.skill-main').count()) === 1,
  );
  await page.locator('#skill-search').fill('');
  await page.locator(`.skill-main[data-skill="${first.id}"]`).click();
  await shot('skill-detail');
  check(
    'skill document HTML is displayed as text',
    (await page.locator('.skill-document img').count()) === 0 &&
      !(await page.evaluate(() => window.skillXss)),
  );
  const exportRoot = path.join(dataDir, 'exports');
  await fs.mkdir(exportRoot, { recursive: true });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, exportRoot);
  await page.locator('[role="dialog"] [data-testid="skill:export"]').click();
  const exported = path.join(exportRoot, first.slug + '-' + first.id.slice(0, 8), 'SKILL.md');
  await waitFor(async () => !!(await fs.stat(exported).catch(() => null)));
  check(
    'native export writes the actual skill package',
    (await fs.readFile(exported, 'utf8')).includes('Confirm the item'),
  );
  await page.keyboard.press('Escape');
  const toggle = page.locator(`[data-skill-toggle="${first.id}"]`);
  await toggle.uncheck();
  await waitFor(async () => !(await state()).skills.items.find((item) => item.id === first.id).enabled);
  await page.locator(`[data-skill-toggle="${builtin.id}"]`).uncheck();
  await waitFor(async () => !(await state()).skills.items.find((item) => item.id === builtin.id).enabled);
  await click('new');
  check(
    'the composer hides the picker when no flows are enabled',
    (await page.locator('[data-testid="skill:picker"]').count()) === 0,
  );
  await click('nav:skills');
  await page.locator(`[data-skill-toggle="${builtin.id}"]`).check();
  await page.locator(`[data-skill-toggle="${first.id}"]`).check();
  await waitFor(async () => (await state()).skills.items.find((item) => item.id === first.id).enabled);
  const source = path.join(dataDir, 'import-fixture');
  await fs.mkdir(path.join(source, 'references'), { recursive: true });
  await fs.mkdir(path.join(source, 'scripts'), { recursive: true });
  await fs.writeFile(
    path.join(source, 'SKILL.md'),
    '---\nname: flight-search\ntitle: 查机票\ndescription: Find flights for given dates.\ncustom: retained\n---\n\nAsk for departure, destination and dates. Read references/rules.md.',
  );
  await fs.writeFile(path.join(source, 'references/rules.md'), 'Compare baggage and taxes.');
  await fs.writeFile(
    path.join(source, 'scripts/reference.js'),
    'throw new Error("REFERENCE_ONLY_NOT_EXECUTED");',
  );
  await app.evaluate(
    ({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    },
    path.join(source, 'SKILL.md'),
  );
  await click('skill:import');
  await shot('skill-imported');
  const imported = (await state()).skills.items.find((item) => item.slug === 'flight-search');
  check(
    'native import stores the package and resources',
    !!imported && imported.files.includes('scripts/reference.js'),
  );
  await page.locator('#skill-resource').selectOption('scripts/reference.js');
  await waitFor(
    async () =>
      await page
        .locator('.skill-document pre')
        .textContent()
        .then((text) => text.includes('REFERENCE_ONLY')),
  );
  check(
    'attached script is read as reference text',
    await page
      .locator('.skill-document pre')
      .textContent()
      .then((text) => text.includes('throw new Error')),
  );
  await shot('skill-script-reference');
  await page.keyboard.press('Escape');
  await page.locator(`[data-testid="skill:use"][data-skill="${first.id}"]`).click();
  check(
    'Use skill prepares a draft without starting execution',
    (await page
      .locator('.skill-chip')
      .innerText()
      .then((text) => text.includes(first.title))) && (await state()).service.status === 'stopped',
  );
  await shot('skill-draft');
  await page.locator('#draft').fill('Skill binding UI verification');
  await page.locator('#draft').press('Enter');
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device', 45000);
  const queued = (await state()).tasks[0];
  check(
    'task submit carries the selected skill',
    queued.skillSelection.id === first.id && queued.skillSelection.mode === 'selected',
  );
  await shot('skill-task-waiting');
  await click('nav:skills');
  const menu = page.locator(`.skill-row[data-skill="${first.id}"] .menu`);
  await menu.locator('summary').click();
  await menu.locator('[data-testid="skill:edit"]').click();
  await page.locator('#skill-body').fill('Updated instructions for future tasks.');
  await click('skill:save');
  const stored = JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8')).tasks.find(
    (item) => item.id === queued.id,
  );
  check(
    'editing a skill leaves the queued task revision fixed',
    stored.skillContext.catalog[0].revision === first.revision,
  );
  await openTask(page, queued.id);
  await click('stop');
  await click('new');
  await click('skill:picker');
  await page.locator('[data-testid="skill:choose"][data-mode="none"]').click();
  await page.locator('#draft').fill('No skill UI verification');
  await page.locator('#draft').press('Enter');
  await waitFor(async () => (await state()).tasks[0]?.status === 'waiting_device', 45000);
  check('per-task no-skill choice is retained', (await state()).tasks[0].skillSelection.mode === 'none');
  await click('stop');
  await click('nav:skills');
  for (const [width, height, name] of [
    [1080, 720, 'skills-compact'],
    [860, 640, 'skills-minimum'],
  ]) {
    await size(width, height);
    await shot(name);
  }
  await size(1440, 900);
  await click('nav:settings');
  await click('settings:general');
  await page.locator('#setting-theme').selectOption('dark');
  await click('nav:skills');
  await shot('skills-dark');
  await click('nav:settings');
  await click('settings:general');
  await page.locator('#setting-theme').selectOption('light');
  await click('nav:skills');
  const deleteMenu = page.locator(`.skill-row[data-skill="${first.id}"] .menu`);
  await deleteMenu.locator('summary').click();
  await deleteMenu.locator('[data-testid="skill:delete"]').click();
  await click('modalYes');
  check(
    'delete removes only the selected library item',
    !(await state()).skills.items.some((item) => item.id === first.id) &&
      (await state()).skills.items.some((item) => item.id === imported.id),
  );
  const controls = await page.locator('[data-testid="skill:new"]').innerText();
  check(
    'skill actions follow the selected interface language',
    controls.includes(tr('desktop.skills.newWorkflow')),
  );
  await click('new');
}
