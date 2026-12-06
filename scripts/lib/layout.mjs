import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const buildRoot = path.join(projectRoot, 'dist');
export const desktopOutput = path.join(buildRoot, 'apps/desktop');
export const runtimeCache = path.join(projectRoot, '.cache/runtime', `${process.platform}-${process.arch}`);
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const relative = (file) => path.relative(projectRoot, file).replaceAll('\\', '/');
export const packageInfo = async () =>
  JSON.parse(await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8'));
export const releaseDirectory = (version) =>
  path.resolve(process.env.KAKA_RELEASE_DIR || path.join(projectRoot, 'artifacts/releases', version));
export const evidenceDirectory = (version) =>
  path.resolve(process.env.KAKA_RELEASE_EVIDENCE || path.join(projectRoot, 'artifacts/qa', version));

export async function walk(directory, { skipDependencies = false } = {}) {
  const result = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })) {
    if (skipDependencies && entry.name === 'node_modules') continue;
    const file = path.join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), `Unexpected link in owned build/source directory: ${file}`);
    if (entry.isDirectory()) result.push(...(await walk(file, { skipDependencies })));
    else if (entry.isFile()) result.push(file);
  }
  return result.sort();
}

export async function clearOutput(part = '') {
  assert.ok(['', 'apps', 'packages', 'docs', 'runtime'].includes(part));
  const target = path.resolve(buildRoot, part);
  const expected = path.resolve(projectRoot, 'dist');
  assert.ok(target === expected || target.startsWith(expected + path.sep));
  for (const component of [expected, target]) {
    const stat = await fs.lstat(component).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat) {
      assert.ok(!stat.isSymbolicLink(), `Refuse to clear linked output: ${component}`);
      assert.equal(await fs.realpath(component), component);
    }
  }
  await fs.rm(target, { recursive: true, force: true });
}

export async function sourceManifest() {
  const sourceFiles = [];
  for (const directory of [
    'apps/desktop/src',
    'apps/p2p-broker',
    'ops/p2p-broker',
    'packages/host/src',
    'packages/p2p-host',
    'packages/network-host',
    'apps/android/app/src',
    'apps/android/network-probe/src',
    'apps/android/gradle',
    'packages/i18n',
    'packages/shared/src',
    'assets/brand',
    'config',
    'scripts/build',
    'scripts/lib',
    'scripts/p2p',
    'scripts/package',
    'scripts/release',
  ]) {
    sourceFiles.push(...(await walk(path.join(projectRoot, directory), { skipDependencies: true })));
  }
  sourceFiles.push(
    ...[
      'package.json',
      'package-lock.json',
      'docs/help.md',
      'docs/help.en.md',
      'LICENSE',
      'NOTICE',
      'THIRD_PARTY_NOTICES.md',
      '.github/workflows/ci.yml',
      'apps/p2p-web/app.ts',
      'apps/p2p-web/controller.ts',
      'apps/p2p-web/direct-tcp.ts',
      'apps/p2p-web/index.html',
      'apps/p2p-web/main.tsx',
      'apps/p2p-web/store.ts',
      'apps/p2p-web/styles.css',
      'apps/android/settings.gradle.kts',
      'apps/android/build.gradle.kts',
      'apps/android/gradle.properties',
      'apps/android/gradlew',
      'apps/android/gradlew.bat',
      'apps/android/app/build.gradle.kts',
      'apps/android/network-probe/build.gradle.kts',
      'apps/android/app/proguard-rules.pro',
    ].map((file) => path.join(projectRoot, file)),
  );
  return Promise.all(
    [...new Set(sourceFiles)]
      .sort()
      .map(async (file) => ({ file: relative(file), sha256: hash(await fs.readFile(file)) })),
  );
}

export async function androidSourceId() {
  return hash(
    JSON.stringify((await sourceManifest()).filter(({ file }) => file.startsWith('apps/android/'))),
  );
}

export async function writeBuildManifest() {
  const pkg = await packageInfo();
  const sources = await sourceManifest();
  const files = await Promise.all(
    (await walk(buildRoot))
      .filter(
        (file) =>
          !file.endsWith('.map') &&
          !['build-manifest.json', 'renderer-meta.json'].includes(path.basename(file)),
      )
      .map(async (file) => ({ file: relative(file), sha256: hash(await fs.readFile(file)) })),
  );
  const manifest = {
    schema: 1,
    version: pkg.version,
    sources,
    files,
    sourceSnapshotId: hash(JSON.stringify(sources)),
  };
  await fs.writeFile(path.join(buildRoot, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

export const readBuildManifest = async () =>
  JSON.parse(await fs.readFile(path.join(buildRoot, 'build-manifest.json'), 'utf8'));
export async function verificationFiles() {
  const manifest = await readBuildManifest();
  return [...new Set([...manifest.sources, ...manifest.files].map((entry) => entry.file))].sort();
}
export async function verifyPackagedFiles(appDirectory, { signedFiles = [] } = {}) {
  const manifest = await readBuildManifest();
  for (const entry of manifest.files) {
    assert.equal(
      hash(await fs.readFile(path.join(projectRoot, entry.file))),
      entry.sha256,
      `Build changed: ${entry.file}`,
    );
    if (signedFiles.includes(entry.file)) {
      await fs.access(path.join(appDirectory, entry.file));
      continue;
    }
    assert.equal(
      hash(await fs.readFile(path.join(appDirectory, entry.file))),
      entry.sha256,
      `Package differs: ${entry.file}`,
    );
  }
  return manifest.files.map((entry) => entry.file);
}
