import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { projectRoot, walk } from '../lib/layout.mjs';
let imports = 0;
for (const directory of ['apps/desktop/src', 'packages', 'scripts', 'tests'])
  for (const file of await walk(path.join(projectRoot, directory))) {
    if (!/\.(ts|tsx|mjs|cjs)$/.test(file)) continue;
    const source = await fs.readFile(file, 'utf8');
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*|\bimport\(\s*)['"](\.[^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), match[1]);
      const candidates = [target, target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx')];
      assert.ok(
        (await Promise.all(candidates.map((candidate) => fs.stat(candidate).catch(() => null)))).some(
          Boolean,
        ),
        `Broken relative import ${match[1]} in ${file}`,
      );
      imports++;
    }
  }
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
for (const command of Object.values(pkg.scripts))
  for (const match of command.matchAll(/\bnode\s+((?:scripts|tests)\/[^\s]+)/g))
    await fs.access(path.join(projectRoot, match[1]));
console.log(`Entry points passed: ${imports} local imports and npm command paths.`);
