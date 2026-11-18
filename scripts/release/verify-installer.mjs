import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { packageInfo, releaseDirectory, evidenceDirectory, readBuildManifest, hash } from '../lib/layout.mjs';
const exec = promisify(execFile),
  pkg = await packageInfo(),
  release = releaseDirectory(pkg.version),
  out = evidenceDirectory(pkg.version);
assert.ok(process.env.KAKA_7ZIP, 'Set KAKA_7ZIP to an existing 7za/7z executable');
const installer = path.join(release, `OPENBAKA Setup ${pkg.version}.exe`),
  manifest = await readBuildManifest();
const source = [...manifest.files, { file: 'package.json', sha256: hash(await fs.readFile('package.json')) }];
await fs.mkdir(out, { recursive: true });
const directory = await fs.mkdtemp(path.join(out, 'installer-payload-'));
const list = path.join(directory, 'files.txt');
await fs.writeFile(
  list,
  [
    'OPENBAKA.exe',
    'resources/app/dist/build-manifest.json',
    ...source.map((entry) => 'resources/app/' + entry.file),
  ].join('\n'),
);
try {
  await exec(process.env.KAKA_7ZIP, ['x', '-y', '-bso0', '-bsp0', '-o' + directory, installer, '@' + list], {
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
} catch (error) {
  if (error.code !== 1 || !/data after the end of archive/i.test(error.stdout + error.stderr)) throw error;
}
for (const entry of manifest.files)
  assert.equal(
    hash(await fs.readFile(path.join(directory, 'resources/app', entry.file))),
    entry.sha256,
    entry.file,
  );
assert.deepEqual(
  JSON.parse(await fs.readFile(path.join(directory, 'resources/app/dist/build-manifest.json'), 'utf8')),
  manifest,
  'Installer source/build manifest differs from the verified build',
);
const metadata = JSON.parse(await fs.readFile(path.join(directory, 'resources/app/package.json'), 'utf8'));
assert.equal(metadata.version, pkg.version);
assert.equal(metadata.main, pkg.main);
// electron-builder sanitizes metadata, so compare package semantics, not source formatting.
source[source.length - 1].sha256 = hash(
  await fs.readFile(path.join(directory, 'resources/app/package.json')),
);
const executableSha256 = hash(await fs.readFile(path.join(release, 'win-unpacked/OPENBAKA.exe')));
assert.equal(hash(await fs.readFile(path.join(directory, 'OPENBAKA.exe'))), executableSha256);
const receipt = {
  checkedAt: new Date().toISOString(),
  version: pkg.version,
  sourceSnapshotId: manifest.sourceSnapshotId,
  scope: 'Files extracted directly from the NSIS installer; installation wizard not executed',
  installerSha256: hash(await fs.readFile(installer)),
  executableSha256,
  directory,
  source,
};
await fs.writeFile(path.join(out, 'installer-payload.json'), JSON.stringify(receipt, null, 2));
console.log(
  JSON.stringify({ extractedFilesMatched: source.length, installerSha256: receipt.installerSha256 }),
);
