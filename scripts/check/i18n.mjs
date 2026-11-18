import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { catalogs } from '../../packages/i18n/src/index.mjs';

async function walk(dir) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.impeccable') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(file)));
    else if (/\.(ts|tsx|mjs|cjs)$/.test(file) && !file.endsWith('.d.mts')) files.push(file);
  }
  return files;
}
const used = new Set();
function decodeLiteral(literal) {
  if (literal[0] === '"') return JSON.parse(literal);
  return literal
    .slice(1, -1)
    .replace(/\\(u\{[0-9a-f]+\}|u[0-9a-f]{4}|x[0-9a-f]{2}|[\s\S])/gi, (_, escape) => {
      if (escape.startsWith('u{')) return String.fromCodePoint(parseInt(escape.slice(2, -1), 16));
      if (escape.startsWith('u') || escape.startsWith('x'))
        return String.fromCodePoint(parseInt(escape.slice(1), 16));
      return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[escape] ?? escape;
    });
}
const roots = ['apps', 'packages/host', 'packages/shared', 'tests/acceptance'];
for (const root of roots) {
  for (const file of await walk(root)) {
    const source = await fs.readFile(file, 'utf8');
    for (const match of source.matchAll(/\b(?:t|tr)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)) {
      const key = decodeLiteral(match[1]);
      used.add(key);
      assert.match(key, /^[a-z][\w]*(\.[\w]+)+$/, `${file}: not a semantic translation key: ${key}`);
      for (const [locale, catalog] of Object.entries(catalogs))
        assert.ok(Object.hasOwn(catalog, key), `${locale}: missing ${key} in ${file}`);
    }
  }
}
assert.ok(used.size > 1500, 'Catalog scan found too few translation keys');

const parameters = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
const keys = Object.keys(catalogs['zh-CN']).sort();
assert.deepEqual(Object.keys(catalogs.en).sort(), keys, 'Locale catalogs must define the same keys');
for (const key of keys) {
  const zh = catalogs['zh-CN'][key];
  const en = catalogs.en[key];
  assert.ok(zh.trim(), `Empty zh-CN message: ${key}`);
  assert.ok(en.trim(), `Empty English message: ${key}`);
  assert.ok(!/[㐀-鿿]/.test(en), `Untranslated English message: ${key}`);
  assert.deepEqual(parameters(en), parameters(zh), `Placeholder mismatch: ${key}`);
}
console.log(
  `Catalog coverage passed: ${used.size} keys, ${keys.length} messages, ${Object.keys(catalogs).length} languages`,
);
