import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { projectRoot, walk, hash, packageInfo, evidenceDirectory, relative } from '../lib/layout.mjs';
const pkg = await packageInfo(),
  files = [];
for (const directory of ['apps', 'packages', 'scripts', 'tests', 'docs', 'assets', 'config', '.github'])
  files.push(...(await walk(path.join(projectRoot, directory))));
for (const file of await fs.readdir(projectRoot))
  if (
    /\.(md|json)$/.test(file) ||
    ['.gitignore', '.gitattributes', '.editorconfig', '.prettierignore', '.nvmrc', 'LICENSE'].includes(file)
  )
    files.push(path.join(projectRoot, file));
const entries = await Promise.all(
  [...new Set(files)]
    .sort()
    .map(async (file) => ({ file: relative(file), sha256: hash(await fs.readFile(file)) })),
);
const result = {
  schema: 1,
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
  sourceSnapshotId: hash(JSON.stringify(entries)),
  scope:
    'Primary checkout source, including uncommitted content; generated output, user state and SDK caches excluded',
  entries,
};
const out = evidenceDirectory(pkg.version);
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'source-manifest.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ sourceSnapshotId: result.sourceSnapshotId, files: entries.length }));
