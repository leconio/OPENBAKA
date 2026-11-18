import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  packageInfo,
  evidenceDirectory,
  readBuildManifest,
  verifyPackagedFiles,
  releaseDirectory,
  hash,
} from '../lib/layout.mjs';
const pkg = await packageInfo(),
  out = evidenceDirectory(pkg.version),
  release = releaseDirectory(pkg.version),
  manifest = await readBuildManifest();
const ui = [];
for (const language of ['zh-CN', 'en']) {
  const receipt = JSON.parse(await fs.readFile(path.join(out, language, 'packaged-receipt.json'), 'utf8'));
  assert.equal(receipt.errors.length, 0);
  assert.ok(receipt.bundledNode && receipt.checks.length > 100);
  for (const entry of receipt.source)
    assert.equal(hash(await fs.readFile(entry.file)), entry.sha256, entry.file);
  for (const capture of receipt.captures)
    assert.equal(hash(await fs.readFile(capture.file)), capture.sha256, capture.file);
  ui.push({ language, checks: receipt.checks.length, captures: receipt.captures.length });
}
const packagedMatches = await verifyPackagedFiles(path.join(release, 'win-unpacked/resources/app'));
for (const entry of manifest.sources)
  assert.equal(hash(await fs.readFile(entry.file)), entry.sha256, entry.file);
const packageReceipt = JSON.parse(await fs.readFile(path.join(out, 'package.json'), 'utf8'));
const installer = JSON.parse(await fs.readFile(path.join(out, 'installer-payload.json'), 'utf8'));
const brand = JSON.parse(await fs.readFile(path.join(out, 'brand-assets.json'), 'utf8'));
assert.equal(packageReceipt.version, pkg.version);
assert.equal(installer.version, pkg.version);
assert.equal(packageReceipt.sourceSnapshotId, manifest.sourceSnapshotId);
assert.equal(installer.sourceSnapshotId, manifest.sourceSnapshotId);
assert.deepEqual(installer.source.slice(0, manifest.files.length), manifest.files);
for (const entry of brand.source) assert.equal(hash(await fs.readFile(entry.file)), entry.sha256, entry.file);
assert.equal(brand.peIconsMatched, 7);
assert.equal(brand.installerIconsMatched, 7);
assert.equal(
  hash(await fs.readFile(path.join(release, `OPENBAKA Setup ${pkg.version}.exe`))),
  installer.installerSha256,
);
const tests = (await fs.readdir('tests/unit'))
  .filter((file) => file.endsWith('.test.mjs'))
  .map((file) => 'tests/unit/' + file);
const tested = await promisify(execFile)(process.execPath, ['--test', '--test-reporter=tap', ...tests], {
  windowsHide: true,
  maxBuffer: 2 * 1024 * 1024,
});
await fs.writeFile(path.join(out, 'unit-tests-final.tap'), tested.stdout);
const testCount = Number(tested.stdout.match(/# tests (\d+)/)?.[1]);
assert.ok(testCount >= 107);
assert.match(tested.stdout, /# fail 0\b/);
const result = {
  checkedAt: new Date().toISOString(),
  version: pkg.version,
  sourceSnapshotId: manifest.sourceSnapshotId,
  tests: testCount,
  ui,
  packagedMatches: packagedMatches.length,
  installerSha256: installer.installerSha256,
  scope:
    'Windows source/build/package reorganization; isolated UI and local fixtures, no new real-device, cloud-provider, channel delivery or macOS acceptance',
};
await fs.writeFile(path.join(out, 'final-receipt.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
