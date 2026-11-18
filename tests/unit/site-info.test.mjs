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
    assert.equal(value.repository, config.repository);
    assert.equal(value.version, config.version);
    assert.equal(value.privacyRevision, config.privacyRevision);
    assert.equal(value.supportEmail, config.supportEmail);
    assert.deepEqual(value.windows, config.windows);
    assert.deepEqual(value.mac, config.mac);
  }
});

test('official links use the site locale routes', () => {
  const info = { ...releaseInfo, origin: 'https://site.example.test' };
  assert.equal(officialUrl('/support/', 'en', info), info.origin + '/support/');
  assert.equal(officialUrl('/support/', 'zh-CN', info), info.origin + '/zh/support/');
  assert.equal(officialUrl('privacy', 'zh-HK', info), info.origin + '/zh/privacy');
  assert.equal(officialUrl('/', 'en', info), info.origin + '/');
  assert.equal(officialUrl('/', 'zh-CN', info), info.origin + '/zh/');
});

test('an unpublished website uses usable repository support, documentation and release links', () => {
  const info = { origin: '', repository: 'owner/repo' };
  assert.equal(officialUrl('/support/', 'zh-CN', info), 'https://github.com/owner/repo/issues');
  assert.equal(officialUrl('/docs/', 'zh-CN', info), 'https://github.com/owner/repo/blob/main/docs/help.md');
  assert.equal(officialUrl('/download/', 'en', info), 'https://github.com/owner/repo/releases');
});
