import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { releaseInfo } from '../../packages/shared/src/release-info.mjs';
import { officialUrl } from '../../packages/shared/src/site.mjs';

test('the Go owner page catalogs are complete and cover every used key', async () => {
  const source = await fs.readFile('packages/p2p-host/owner-i18n.js', 'utf8');
  const sandbox = {
    navigator: { language: 'zh-CN' },
    location: { search: '' },
    localStorage: { getItem: () => null },
    URLSearchParams,
    window: {},
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox);
  const { catalogs, siteOrigin, siteUrl } = sandbox.kakaI18n;
  const keys = Object.keys(catalogs['zh-CN']).sort();
  assert.deepEqual(Object.keys(catalogs.en).sort(), keys);
  assert.equal(siteOrigin, releaseInfo.origin);
  assert.equal(siteUrl('/support/'), officialUrl('/support/', 'zh-CN'));
  assert.equal(siteUrl('/guides/share/'), officialUrl('/guides/share/', 'zh-CN'));

  const parameters = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const key of keys) {
    assert.ok(catalogs['zh-CN'][key].trim(), key);
    assert.ok(catalogs.en[key].trim(), key);
    assert.ok(!/[㐀-鿿]/.test(catalogs.en[key]), `Untranslated English message: ${key}`);
    assert.deepEqual(parameters(catalogs.en[key]), parameters(catalogs['zh-CN'][key]), key);
  }

  const owner = await fs.readFile('packages/p2p-host/owner.js', 'utf8');
  const used = [...owner.matchAll(/\bt\('(owner\.[\w.]+)'/g)].map((match) => match[1]);
  for (const key of new Set(used)) assert.ok(Object.hasOwn(catalogs.en, key), `missing ${key}`);

  const start = source.indexOf('const serverKeys = {');
  const block = source.slice(start, source.indexOf('\n  };', start));
  const targets = [...block.matchAll(/: '([^']+)'/g)].map((match) => match[1]);
  for (const key of new Set(targets)) assert.ok(Object.hasOwn(catalogs.en, key), `missing ${key}`);
});
