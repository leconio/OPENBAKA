import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { releaseInfo } from '../../packages/shared/src/release-info.mjs';
import { officialUrl } from '../../packages/shared/src/site.mjs';

test('app release info stays in sync with the official site config', async () => {
  const config = JSON.parse(await fs.readFile('site/site.config.json', 'utf8'));
  const desktop = createRequire(import.meta.url)('../../apps/desktop/src/main/release-info.cjs');
  for (const value of [releaseInfo, desktop]) {
    assert.equal(value.origin, config.origin);
    assert.equal(value.version, config.version);
    assert.equal(value.privacyRevision, config.privacyRevision);
    assert.equal(value.supportEmail, config.supportEmail);
    assert.deepEqual(value.windows, config.windows);
    assert.deepEqual(value.mac, config.mac);
  }
});

test('official links use the site locale routes', () => {
  assert.equal(officialUrl('/support/', 'en'), releaseInfo.origin + '/support/');
  assert.equal(officialUrl('/support/', 'zh-CN'), releaseInfo.origin + '/zh/support/');
  assert.equal(officialUrl('privacy', 'zh-HK'), releaseInfo.origin + '/zh/privacy');
  assert.equal(officialUrl('/', 'en'), releaseInfo.origin + '/');
  assert.equal(officialUrl('/', 'zh-CN'), releaseInfo.origin + '/zh/');
});
