import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { t as tr } from '../../i18n/src/index.mjs';
import { validPackage } from './app-info.mjs';

const execute = promisify(execFile);
const executable = (name) => (process.platform === 'win32' ? name + '.exe' : name);

export async function selectApk(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error(tr('host.chooseRegularApk'));
  const stat = await fs.lstat(file).catch(() => null);
  if (path.extname(file).toLowerCase() !== '.apk' || !stat?.isFile() || stat.isSymbolicLink())
    throw Error(tr('host.chooseRegularApk'));
  if (!stat.size) throw Error(tr('host.chooseRegularApk'));
  return { file, id: randomUUID(), name: path.basename(file), size: stat.size };
}

export async function apkDigest(file, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

export async function withStagedApk(source, signal, run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kakabaka-apk-'));
  const file = path.join(directory, 'install.apk');
  try {
    try {
      await pipeline(createReadStream(source.file), createWriteStream(file, { flags: 'wx', mode: 0o600 }), {
        signal,
      });
      if ((await fs.stat(file)).size !== source.size) throw Error('file-size-changed');
    } catch {
      signal.throwIfAborted();
      throw Error(tr('host.readApkChoose'));
    }
    return await run(file);
  } finally {
    await fs.rm(file, { force: true }).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
}

async function buildTools(adbPath) {
  const sdkRoots = [
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_HOME,
    path.isAbsolute(adbPath) ? path.dirname(path.dirname(adbPath)) : null,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    path.join(os.homedir(), 'Library', 'Android', 'sdk'),
  ].filter(Boolean);
  for (const sdk of new Set(sdkRoots)) {
    const root = path.join(sdk, 'build-tools');
    const versions = await fs.readdir(root).catch(() => []);
    for (const version of versions
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      const aapt = path.join(root, version, executable('aapt2'));
      const signer = path.join(root, version, 'lib', 'apksigner.jar');
      const available = await Promise.all([fs.access(aapt), fs.access(signer)]).then(
        () => true,
        () => false,
      );
      if (available) return { aapt, signer };
    }
  }
  throw Error(tr('host.localApksRequire'));
}

export function parseApkBadging(output) {
  const header = output.match(/^package: (.+)$/m)?.[1] || '';
  const field = (key) => header.match(new RegExp('(?:^| )' + key + "='([^']*)'"))?.[1];
  const packageName = field('name');
  const versionCode = field('versionCode');
  if (!validPackage(packageName) || !/^\d+$/.test(versionCode || '')) throw Error(tr('host.readApksPackage'));
  if (field('split') || /^uses-split:|^split-required:|^split='/m.test(output))
    throw Error(tr('host.chooseOneApk'));
  return {
    packageName,
    versionCode,
    versionName: field('versionName')?.slice(0, 120) || null,
    name:
      (
        output.match(/^application-label:'(.*)'\r?$/m)?.[1] ||
        output.match(/^application: label='(.*)' icon=/m)?.[1]
      )?.slice(0, 120) || packageName,
    minSdk: Number(output.match(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m)?.[1]) || null,
    abis: [...(output.match(/^native-code:(.+)$/m)?.[1] || '').matchAll(/'([^']+)'/g)].map(
      (match) => match[1],
    ),
    requestedPermissions: [
      ...new Set(
        [...output.matchAll(/^uses-permission(?:-sdk-\d+)?: name='([^']+)'/gm)].map((match) => match[1]),
      ),
    ],
  };
}

export async function inspectApk(file, adbPath, apiLevel, signal) {
  const { aapt, signer } = await buildTools(adbPath);
  const options = { signal, windowsHide: true, timeout: 45000, maxBuffer: 4 * 1024 * 1024 };
  let badging;
  try {
    badging = (await execute(aapt, ['dump', 'badging', file], options)).stdout;
  } catch {
    signal.throwIfAborted();
    throw Error(tr('host.readApkCheck'));
  }
  const info = parseApkBadging(badging);
  if (info.minSdk > apiLevel) throw Error(tr('host.apkRequiresNewer'));
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', executable('java')) : 'java';
  let signature;
  try {
    signature = (
      await execute(
        java,
        [
          '-jar',
          signer,
          'verify',
          '--print-certs',
          '--min-sdk-version',
          String(apiLevel),
          '--max-sdk-version',
          String(apiLevel),
          file,
        ],
        options,
      )
    ).stdout;
  } catch (error) {
    signal.throwIfAborted();
    throw Error(
      error.code === 'ENOENT' || /UnsupportedClassVersionError/.test(error.stderr || '')
        ? tr('host.apkVerificationNeeds')
        : tr('host.verifyApkSignature'),
    );
  }
  const signers = [
    ...signature.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})\s*$/gim),
  ].map((match) => match[1].toLowerCase());
  if (!signers.length) throw Error(tr('host.verifyApkSignature'));
  return { ...info, sha256: await apkDigest(file, signal), signers };
}
