import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { createAppUpdates } = require('../../apps/desktop/src/main/app-updates.cjs');
const { releasePage, releaseList } = require('../../apps/desktop/src/main/app-identity.cjs');
const checksum = Buffer.alloc(64).toString('base64');

function release(version, platform, draft = false) {
  const tag = `v${version}`;
  const mac = platform === 'darwin';
  return {
    tag_name: tag,
    draft,
    prerelease: true,
    published_at: '2026-11-12T00:00:00Z',
    assets: [mac ? 'latest-mac.yml' : 'latest.yml', `OPENBAKA-${version}${mac ? '.zip' : '.exe'}`].map(
      (name) => ({ name, state: 'uploaded', browser_download_url: `${releasePage}/download/${tag}/${name}` }),
    ),
  };
}

test('checks the newest published update for its platform once and installs only on request', async () => {
  const updater = new EventEmitter();
  const states = [];
  let checks = 0;
  let downloads = 0;
  let install;
  updater.setFeedURL = (feed) => {
    assert.deepEqual(feed, { provider: 'generic', url: `${releasePage}/download/v0.4.2/` });
  };
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: '0.4.2', files: [{ url: 'OPENBAKA-0.4.2.zip', sha512: checksum }] },
  });
  updater.downloadUpdate = async () => {
    downloads++;
    updater.emit('download-progress', { percent: 42.8 });
  };
  updater.quitAndInstall = (...args) => {
    install = args;
  };
  const updates = createAppUpdates({
    platform: 'darwin',
    version: '0.4.1',
    edition: 'direct',
    enabled: true,
    fetch: async (url) => {
      assert.equal(url, releaseList);
      checks++;
      return {
        ok: true,
        json: async () => [
          release('0.4.4', 'darwin', true),
          release('0.4.3', 'win32'),
          release('0.4.2', 'darwin'),
          release('0.4.0', 'darwin'),
        ],
      };
    },
    loadUpdater: () => updater,
    onChange: (state) => states.push(state),
    onInstallFailure: assert.fail,
  });
  const first = updates.check();
  assert.equal(updates.check(), first);
  assert.deepEqual(await first, { status: 'ready', version: '0.4.2' });
  assert.deepEqual(
    states.find((state) => state.progress),
    { status: 'downloading', version: '0.4.2', progress: 42 },
  );
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(checks, 1);
  assert.equal(downloads, 1);
  assert.equal(install, undefined);
  assert.equal(updates.install(), true);
  assert.deepEqual(install, [true, true]);
  assert.equal(updates.install(), false);
});

test('rejects update metadata that points outside the selected GitHub release', async (t) => {
  t.mock.method(console, 'error', () => {});
  const updater = new EventEmitter();
  updater.setFeedURL = () => {};
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: {
      version: '0.4.2',
      files: [{ url: 'https://example.com/OPENBAKA-0.4.2.exe', sha512: checksum }],
    },
  });
  updater.downloadUpdate = t.mock.fn();
  const updates = createAppUpdates({
    platform: 'win32',
    version: '0.4.1',
    edition: 'direct',
    enabled: true,
    fetch: async () => ({ ok: true, json: async () => [release('0.4.2', 'win32')] }),
    loadUpdater: () => updater,
    onChange: () => {},
    onInstallFailure: assert.fail,
  });
  assert.deepEqual(await updates.check(), { status: 'error' });
  assert.equal(updater.downloadUpdate.mock.callCount(), 0);
  assert.equal(updates.install(), false);
});

test('a Store or manual build does not query the direct distribution feed', async () => {
  for (const [edition, enabled, status] of [
    ['microsoft-store', true, 'store'],
    ['direct', false, 'manual'],
  ]) {
    const updates = createAppUpdates({
      platform: 'win32',
      version: '0.4.1',
      edition,
      enabled,
      fetch: assert.fail,
      loadUpdater: assert.fail,
      onChange: assert.fail,
      onInstallFailure: assert.fail,
    });
    assert.deepEqual(await updates.check(), { status });
  }
});
