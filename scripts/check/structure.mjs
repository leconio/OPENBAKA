import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import './entrypoints.mjs';
import { projectRoot, walk, readBuildManifest, hash } from '../lib/layout.mjs';
const files = await walk(path.join(projectRoot, 'apps/desktop/src'));
assert.ok(files.length >= 15);
assert.ok(
  !files.some((file) => /\.(js|map|png|ico)$/.test(file)),
  'Generated files must not live alongside desktop sources',
);
assert.ok(
  !(await fs.stat(path.join(projectRoot, 'apps/desktop/renderer')).catch(() => false)),
  'Legacy mixed source/output folder remains',
);
const config = JSON.parse(await fs.readFile('apps/desktop/tsconfig.json', 'utf8'));
assert.equal(config.compilerOptions.noEmit, true);
const manifest = await readBuildManifest();
if (await fs.stat(path.join(projectRoot, '.git')).catch(() => null)) {
  let ignored = '';
  try {
    ignored = execFileSync('git', ['check-ignore', '--no-index', '--stdin'], {
      cwd: projectRoot,
      encoding: 'utf8',
      windowsHide: true,
      input: manifest.sources.map((entry) => entry.file).join('\n') + '\n',
    }).trim();
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  assert.equal(ignored, '', `Source files are excluded from Git: ${ignored}`);
}
assert.equal(manifest.version, JSON.parse(await fs.readFile('package.json', 'utf8')).version);
for (const entry of [...manifest.sources, ...manifest.files])
  assert.equal(hash(await fs.readFile(path.join(projectRoot, entry.file))), entry.sha256, entry.file);
assert.ok(manifest.files.some((entry) => entry.file === 'dist/apps/desktop/main/index.cjs'));
assert.ok(manifest.files.some((entry) => entry.file === 'dist/apps/desktop/renderer/app.js'));
assert.ok(!manifest.files.some((entry) => /\.ts$|\.map$/.test(entry.file)));
const html = await fs.readFile('dist/apps/desktop/renderer/index.html', 'utf8');
for (const entry of manifest.files.filter((entry) => /\.(mjs|cjs|js)$/.test(entry.file))) {
  const code = await fs.readFile(entry.file, 'utf8');
  for (const match of code.matchAll(/(?:\bfrom\s*|\bimport\s*|\bimport\(\s*)['"](\.[^'"]+)['"]/g)) {
    const target = path.resolve(path.dirname(entry.file), match[1]);
    assert.ok(
      target.startsWith(path.resolve('dist') + path.sep),
      `Runtime import escapes dist: ${entry.file} -> ${match[1]}`,
    );
    await fs.access(target);
  }
}
for (const match of html.matchAll(/(?:src|href)="(\.[^"]+)"/g))
  await fs.access(path.resolve('dist/apps/desktop/renderer', match[1]));
for (const match of (await fs.readFile('apps/desktop/src/renderer/app.ts', 'utf8')).matchAll(
  /src="(\.\.\/resources\/[^"]+)"/g,
))
  await fs.access(path.resolve('dist/apps/desktop/renderer', match[1]));
console.log(
  `Project structure passed: ${files.length} desktop source files, ${manifest.files.length} isolated runtime files.`,
);
