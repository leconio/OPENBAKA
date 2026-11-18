import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import yauzl from 'yauzl';
import { hash, readBuildManifest } from '../lib/layout.mjs';

const directory = path.resolve(process.argv[2] || '');
const receipt = JSON.parse(await fs.readFile(path.join(directory, 'store-package-receipt.json'), 'utf8'));
const build = await readBuildManifest();
assert.equal(
  receipt.sourceSnapshotId,
  build.sourceSnapshotId,
  'Select the MSIX for the current frozen build',
);
assert.equal(hash(await fs.readFile(receipt.artifact)), receipt.sha256);
const expected = new Map(build.files.map(({ file, sha256 }) => [`resources/app/${file}`, sha256]));
expected.set('AppxManifest.xml', receipt.manifestSha256);
const names = new Set();
let matched = 0;
await new Promise((resolve, reject) => {
  yauzl.open(receipt.artifact, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', (entry) => {
      try {
        // MSIX is an OPC archive: MakeAppx URI-escapes names such as @scope.
        const name = decodeURIComponent(entry.fileName);
        assert.ok(!names.has(name), `Duplicate entry ${name}`);
        assert.ok(!name.split('/').includes('..') && !name.startsWith('/'));
        assert.ok(!name.includes('/@whiskeysockets/baileys/'), 'WhatsApp dependency leaked into MSIX');
        assert.ok(
          !/^resources\/app\/(?:\.kaka|\.cache|artifacts|reference)\//.test(name),
          'Local state leaked into MSIX',
        );
        names.add(name);
        if (!expected.has(name) && name !== 'AppxBlockMap.xml') return zip.readEntry();
        zip.openReadStream(entry, (error, stream) => {
          if (error) return reject(error);
          const chunks = [];
          stream.on('error', reject);
          stream.on('data', (chunk) => chunks.push(chunk));
          stream.on('end', () => {
            try {
              const bytes = Buffer.concat(chunks);
              if (name === 'AppxBlockMap.xml')
                assert.match(
                  bytes.toString('utf8'),
                  /HashMethod="http:\/\/www.w3.org\/2001\/04\/xmlenc#sha256"/,
                );
              else {
                assert.equal(hash(bytes), expected.get(name), `MSIX content differs: ${name}`);
                matched++;
              }
              zip.readEntry();
            } catch (error) {
              zip.close();
              reject(error);
            }
          });
        });
      } catch (error) {
        zip.close();
        reject(error);
      }
    });
    zip.readEntry();
  });
});
for (const name of expected.keys()) assert.ok(names.has(name), `Missing ${name}`);
assert.ok(names.has('OPENBAKA.exe'));
assert.ok(names.has('AppxBlockMap.xml'));
assert.ok(!names.has('AppxSignature.p7x'), 'Expected an unsigned Store upload artifact');
const report = {
  sourceSnapshotId: build.sourceSnapshotId,
  artifact: receipt.artifact,
  sha256: receipt.sha256,
  entries: names.size,
  matchedBuildFiles: matched - 1,
  manifestMatched: true,
  blockMapSha256: true,
  signature: 'unsigned',
  installedPackageTest: false,
  storeCertification: false,
};
await fs.writeFile(
  path.join(directory, 'msix-content-verification.json'),
  JSON.stringify(report, null, 2) + '\n',
);
console.log(JSON.stringify(report, null, 2));
