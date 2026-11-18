import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yazl from 'yazl';

const root = path.resolve(import.meta.dirname, '../..');
const built = path.join(root, 'site/dist');
const option = (name) => {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  if (!process.argv[index + 1] || process.argv[index + 1].startsWith('--'))
    throw Error(`Missing value for ${name}`);
  return process.argv[index + 1];
};
const evidence = path.resolve(root, option('--evidence-dir') || 'artifacts/qa/website');
const verificationPath = option('--verification');
const verification = verificationPath
  ? JSON.parse(await fs.readFile(path.resolve(root, verificationPath), 'utf8'))
  : { staticChecks: 'not-recorded', visualReview: 'not-recorded' };
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
async function walk(dir, skip = new Set()) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries
        .filter((e) => !skip.has(e.name))
        .map((e) => (e.isDirectory() ? walk(path.join(dir, e.name), skip) : path.join(dir, e.name))),
    )
  ).flat();
}
async function records(files) {
  return Promise.all(
    files.sort().map(async (file) => {
      const bytes = await fs.readFile(file);
      return {
        path: path.relative(root, file).replaceAll('\\', '/'),
        bytes: bytes.length,
        sha256: hash(bytes),
      };
    }),
  );
}
const files = await walk(built);
const outputs = await records(files);
const inputs = await records([
  ...(await walk(path.join(root, 'site'), new Set(['dist', 'review']))),
  path.join(root, 'packages/shared/src/privacy-policy.mjs'),
  path.join(root, 'assets/brand/source/icon.png'),
  path.join(root, 'package.json'),
  path.join(root, 'package-lock.json'),
]);
await fs.mkdir(evidence, { recursive: true });
const archive = path.join(evidence, 'site.zip');
await new Promise((resolve, reject) => {
  const zip = new yazl.ZipFile();
  const stream = createWriteStream(archive);
  zip.outputStream.on('error', reject).pipe(stream).on('error', reject).on('close', resolve);
  for (const file of files.sort())
    zip.addFile(file, path.relative(built, file).replaceAll('\\', '/'), {
      mtime: new Date('2026-11-08T00:00:00Z'),
    });
  zip.end();
});
const manifest = {
  createdAt: new Date().toISOString(),
  sourceSha256: hash(JSON.stringify(inputs)),
  artifactSha256: hash(JSON.stringify(outputs)),
  archiveSha256: hash(await fs.readFile(archive)),
  inputs,
  outputs,
  verification,
};
await fs.writeFile(path.join(evidence, 'website-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  JSON.stringify(
    {
      sourceSha256: manifest.sourceSha256,
      artifactSha256: manifest.artifactSha256,
      archiveSha256: manifest.archiveSha256,
      files: files.length,
      archiveBytes: (await fs.stat(archive)).size,
    },
    null,
    2,
  ),
);
