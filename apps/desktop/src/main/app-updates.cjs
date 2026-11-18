const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('yaml');
const { releaseOwner, releaseRepository, releasePage, releaseList } = require('./app-identity.cjs');

function hasUpdateConfiguration(platform, resourcesPath) {
  try {
    const config = parse(fs.readFileSync(path.join(resourcesPath, 'app-update.yml'), 'utf8'));
    const publishers = Array.isArray(config?.publisherName) ? config.publisherName : [config?.publisherName];
    return (
      config?.provider === 'github' &&
      config.owner === releaseOwner &&
      config.repo === releaseRepository &&
      (platform === 'darwin' ||
        (platform === 'win32' &&
          publishers.length > 0 &&
          publishers.every((name) => typeof name === 'string' && name.trim())))
    );
  } catch {
    return false;
  }
}

function versionParts(tag) {
  const parts = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag)?.slice(1).map(Number);
  return parts?.every(Number.isSafeInteger) ? parts : null;
}

function findUpdate(releases, version, platform) {
  const installed = versionParts(version);
  if (!Array.isArray(releases) || !installed) throw Error('Invalid app release list or version');
  const manifest = platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
  const extension = platform === 'darwin' ? '.zip' : '.exe';
  let selected;
  let newest = installed;
  for (const release of releases) {
    if (release?.draft !== false || !release.published_at || !Array.isArray(release.assets)) continue;
    const parts = versionParts(release.tag_name);
    if (!parts || (parts.map((value, index) => value - newest[index]).find(Boolean) || 0) <= 0) continue;
    const base = `${releasePage}/download/${release.tag_name}/`;
    const assets = release.assets.filter(
      (asset) =>
        asset?.state === 'uploaded' &&
        typeof asset.name === 'string' &&
        asset.browser_download_url === base + encodeURIComponent(asset.name),
    );
    const payloads = assets.filter(({ name }) => name.toLowerCase().endsWith(extension));
    if (!payloads.length || !assets.some(({ name }) => name === manifest)) continue;
    newest = parts;
    selected = { base, version: parts.join('.'), payloads };
  }
  return selected;
}

function createAppUpdates({
  platform,
  version,
  edition,
  enabled,
  fetch,
  onChange,
  onInstallFailure,
  loadUpdater = () => require('electron-updater').autoUpdater,
}) {
  let state = { status: edition === 'microsoft-store' ? 'store' : enabled ? 'idle' : 'manual' };
  let updater;
  let checking;
  const set = (next) => {
    state = next;
    onChange(next);
    return next;
  };
  const failed = (error) => {
    console.error('App update failed:', error.message);
    const installing = state.status === 'installing';
    set({ status: 'error' });
    if (installing) onInstallFailure();
    return state;
  };

  async function checkAndDownload() {
    set({ status: 'checking' });
    try {
      const response = await fetch(releaseList, {
        headers: { Accept: 'application/vnd.github+json' },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw Error(`Could not read app releases (HTTP ${response.status})`);
      const release = findUpdate(await response.json(), version, platform);
      if (!release) return set({ status: 'current' });
      if (!updater) {
        updater = loadUpdater();
        updater.autoDownload = false;
        updater.autoInstallOnAppQuit = false;
        updater.allowDowngrade = false;
        updater.on('error', (error) => {
          if (state.status === 'installing') failed(error);
        });
        updater.on('download-progress', ({ percent }) => {
          if (state.status !== 'downloading' || !Number.isFinite(percent)) return;
          const progress = Math.max(0, Math.min(100, Math.floor(percent)));
          if (progress !== state.progress) set({ ...state, progress });
        });
      }
      updater.setFeedURL({ provider: 'generic', url: release.base });
      const result = await updater.checkForUpdates();
      const file = result?.updateInfo?.files?.[0];
      if (
        !result?.isUpdateAvailable ||
        result.updateInfo.version !== release.version ||
        result.updateInfo.files?.length !== 1 ||
        result.updateInfo.packages ||
        typeof file?.url !== 'string' ||
        !release.payloads.some(
          (asset) => new URL(file.url, release.base).href === asset.browser_download_url,
        ) ||
        !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
      ) {
        throw Error('Update metadata does not match the published release');
      }
      set({ status: 'downloading', version: release.version });
      await updater.downloadUpdate();
      return set({ status: 'ready', version: release.version });
    } catch (error) {
      return failed(error);
    }
  }

  return {
    get state() {
      return state;
    },
    check() {
      if (['store', 'manual', 'ready', 'installing'].includes(state.status)) return Promise.resolve(state);
      checking ??= checkAndDownload().finally(() => {
        checking = null;
      });
      return checking;
    },
    install() {
      if (state.status !== 'ready') return false;
      set({ ...state, status: 'installing' });
      try {
        updater.quitAndInstall(true, true);
      } catch (error) {
        failed(error);
      }
      return state.status === 'installing';
    },
  };
}

module.exports = { createAppUpdates, hasUpdateConfiguration };
