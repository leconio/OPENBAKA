import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const { omittedProfiles } = createRequire(import.meta.url)('../../config/dsh-dependencies.cjs');
const storePackagePolicy = createRequire(import.meta.url)('../../config/store-package-policy.cjs');
const redistribution = createRequire(import.meta.url)('../../config/redistribution-policy.cjs');
import {
  packageInfo,
  releaseDirectory,
  evidenceDirectory,
  readBuildManifest,
  verifyPackagedFiles,
  hash,
} from '../lib/layout.mjs';
const pkg = await packageInfo();
const release = releaseDirectory(pkg.version);
const app = path.join(release, 'win-unpacked/resources/app');
const matches = await verifyPackagedFiles(app);
const manifest = await readBuildManifest();
assert.deepEqual(
  JSON.parse(await fs.readFile(path.join(app, 'dist/build-manifest.json'), 'utf8')),
  manifest,
  'Packaged source/build manifest differs from the verified build',
);
const metadata = JSON.parse(await fs.readFile(path.join(app, 'package.json'), 'utf8'));
assert.equal(metadata.version, pkg.version);
assert.equal(metadata.main, pkg.main);
for (const directory of [
  'apps',
  'packages',
  'scripts',
  'tests',
  'assets',
  '.kaka',
  '.cache',
  'reference',
  'docs',
  'config',
])
  assert.ok(
    !(await fs.stat(path.join(app, directory)).catch(() => false)),
    `Source/local directory leaked into package: ${directory}`,
  );
const runtimeRoot = path.join(app, 'dist');
const edition = JSON.parse(await fs.readFile(path.join(runtimeRoot, 'distribution.json'), 'utf8')).edition;
await assert.rejects(fs.access(path.join(runtimeRoot, 'runtime/node')), { code: 'ENOENT' });
const { packageFile } = await import(
  pathToFileURL(path.join(runtimeRoot, 'packages/host/src/dependencies.mjs'))
);
const dependencies = {};
const dependencyRoot = path.join(app, 'node_modules');
for (const name of [
  '@deepseek-ai/dsh',
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-sdk-client',
  '@mobilenext/mobile-mcp',
  '@xmanrui/dsh-im',
  '@modelcontextprotocol/sdk',
  'yaml',
  'yazl',
  'qrcode',
]) {
  const file = packageFile(name, 'package.json');
  assert.ok(file.startsWith(dependencyRoot + path.sep), `Dependency fell back to development: ${name}`);
  dependencies[name] = JSON.parse(await fs.readFile(file, 'utf8')).version;
}
const installed = [];
async function collect(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = path.join(directory, entry.name);
    if (entry.name.startsWith('@')) {
      await collect(folder);
      continue;
    }
    const file = path.join(folder, 'package.json');
    const meta = await fs
      .readFile(file, 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (meta) installed.push({ file, meta });
    await collect(path.join(folder, 'node_modules'));
  }
}
await collect(dependencyRoot);
for (const { meta } of installed)
  assert.ok(!redistribution.dependencies.includes(meta.name), `Restricted dependency ${meta.name}`);
let resolvedDependencies = 0;
for (const { file, meta } of installed)
  for (const name of Object.keys(meta.dependencies || {})) {
    if (meta.optionalDependencies?.[name]) continue;
    if (redistribution.dependencies.includes(name)) continue;
    if (edition === 'microsoft-store' && storePackagePolicy.omittedFor(meta.name).includes(name)) {
      await assert.rejects(fs.access(path.join(dependencyRoot, name)), { code: 'ENOENT' });
      continue;
    }
    // Only these CLI profiles are deliberately omitted from the SDK package.
    // Validate their absence rather than weakening checks for other packages.
    if (meta.name === '@deepseek-ai/dsh' && meta.version === '0.2.1-rc.5' && omittedProfiles.includes(name)) {
      await assert.rejects(fs.access(path.join(dependencyRoot, name)), { code: 'ENOENT' });
      continue;
    }
    let resolved;
    for (const directory of createRequire(file).resolve.paths(name) || []) {
      const candidate = path.join(directory, name, 'package.json');
      if (await fs.stat(candidate).catch(() => null)) {
        resolved = candidate;
        break;
      }
    }
    assert.ok(
      resolved?.startsWith(dependencyRoot + path.sep),
      `Unbundled dependency ${name} required by ${meta.name}`,
    );
    resolvedDependencies++;
  }
await fs.access(packageFile('@deepseek-ai/dsh', 'lib/bin.js'));
await fs.access(packageFile('@deepseek-ai/dsh-base', 'cordis.patch.yml'));
const { AppHost } = await import(pathToFileURL(path.join(runtimeRoot, 'packages/host/src/app-host.mjs')));
const host = new AppHost({ root: runtimeRoot, dataDir: '.kaka/package-import-check', vault: {} });
assert.ok((await host.command('data.licenses')).includes('@deepseek-ai/dsh'));
const tools = {};
const executable = path.join(release, 'win-unpacked/OPENBAKA.exe');
const { node, electron } = JSON.parse(
  execFileSync(
    executable,
    ['-p', 'JSON.stringify({ node: process.versions.node, electron: process.versions.electron })'],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', windowsHide: true },
  ),
);
assert.equal(electron, pkg.devDependencies.electron);
tools.node = `v${node}`;
for (const [name, file, args] of [
  ['adb', 'platform-tools/adb.exe', ['version']],
  ['scrcpy', 'scrcpy/scrcpy.exe', ['--version']],
])
  tools[name] = execFileSync(path.join(runtimeRoot, 'runtime', file), args, {
    encoding: 'utf8',
    windowsHide: true,
  })
    .trim()
    .split(/\r?\n/)[0];
const result = {
  version: pkg.version,
  sourceSnapshotId: manifest.sourceSnapshotId,
  matchedFiles: matches.length,
  dependencies,
  dependencyPackages: installed.length,
  resolvedDependencies,
  tools,
  executableSha256: hash(await fs.readFile(executable)),
  scope:
    'Packaged generated payload, dependency resolution, license lookup and tool version probes; no phone/model execution',
};
const out = evidenceDirectory(pkg.version);
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'package.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
