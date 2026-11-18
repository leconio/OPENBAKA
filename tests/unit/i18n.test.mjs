import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogs, resolveLocale, setLocale, getLocale, t } from '../../packages/i18n/src/index.mjs';
import { catalogs as shareCatalogs, has as shareHas, t as shareT } from '../../packages/i18n/src/share.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

test('both catalogs contain complete messages and matching named parameters', () => {
  assert.deepEqual(Object.keys(catalogs.en).sort(), Object.keys(catalogs['zh-CN']).sort());
  const parameters = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const [key, value] of Object.entries(catalogs.en)) {
    assert.ok(value.trim(), key);
    assert.ok(!/\p{Script=Han}/u.test(value), 'Untranslated English message: ' + key);
    assert.deepEqual(parameters(value), parameters(catalogs['zh-CN'][key]), key);
  }
});

test('translation keys resolve in both languages and unknown keys stay visible', () => {
  assert.equal(
    t('desktop.connection.androidPhone', { p0: '新任务 <test> {p1}' }, 'en'),
    'Android phone · 新任务 <test> {p1}',
  );
  assert.equal(t('desktop.connection.androidPhone', { p0: 'Pixel' }, 'zh-CN'), 'Android 手机 · Pixel');
  assert.equal(t('missing.translation.key', {}, 'en'), 'missing.translation.key');
});

test('system language resolves Chinese variants and falls back to English', () => {
  assert.equal(resolveLocale('system', 'zh-HK'), 'zh-CN');
  assert.equal(resolveLocale('system', 'en-GB'), 'en');
  assert.equal(resolveLocale('system', 'de-DE'), 'en');
  assert.equal(resolveLocale('zh-CN', 'en-US'), 'zh-CN');
  assert.equal(resolveLocale('en', 'zh-CN'), 'en');
});

test('interpolation preserves user content and never recursively translates it', () => {
  assert.equal(t('desktop.connection.androidPhone', { p0: '$&' }, 'en'), 'Android phone · $&');
  assert.equal(t('desktop.connection.androidPhone', { p0: '{p1}' }, 'en'), 'Android phone · {p1}');
});

test('the share runtime bundles common and share copy without desktop messages', () => {
  assert.deepEqual(Object.keys(shareCatalogs.en).sort(), Object.keys(shareCatalogs['zh-CN']).sort());
  assert.ok(shareHas('common.cancel'));
  assert.ok(shareHas('share.pageTitle'));
  assert.equal(shareT('share.status.expiryLeft', { p0: '7:30' }, 'zh-CN'), '剩余 7:30');
  assert.equal(shareT('share.pageTitle', {}, 'en'), 'Temporary phone sharing · OPENBAKA');
  assert.ok(!shareHas('desktop.schedules.taskName'));
  for (const key of Object.keys(shareCatalogs.en))
    assert.ok(Object.hasOwn(catalogs.en, key), `full catalog missing ${key}`);
});

test('language setting is persisted and invalid choices cannot mutate settings', async () => {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/i18n-unit-unused', vault: {} });
  host.state = { settings: { language: 'zh-CN' } };
  let saved;
  host.persist = async () => {
    saved = structuredClone(host.state);
  };
  host.changed = () => {};
  host.snapshot = () => structuredClone(host.state);
  try {
    await host.command('settings.save', { language: 'en' });
    assert.equal(saved.settings.language, 'en');
    assert.equal(getLocale(), 'en');
    await assert.rejects(
      host.command('settings.save', { language: 'fr', theme: 'dark' }),
      /Unsupported language/,
    );
    assert.equal(host.state.settings.language, 'en');
    assert.equal(host.state.settings.theme, undefined);
  } finally {
    setLocale('zh-CN');
  }
});
