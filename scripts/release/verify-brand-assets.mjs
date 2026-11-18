import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const version = JSON.parse(await fs.readFile('package.json', 'utf8')).version;
const directory = path.resolve(process.env.KAKA_RELEASE_DIR || `artifacts/releases/${version}`);
const executable = await fs.readFile(path.join(directory, 'win-unpacked/OPENBAKA.exe'));

// Inspect actual PE icon resources, independently of builder configuration.
function peIcons(bytes) {
  const pe = bytes.readUInt32LE(0x3c),
    sections = bytes.readUInt16LE(pe + 6),
    optional = pe + 24;
  assert.equal(bytes.toString('ascii', pe, pe + 2), 'PE');
  const data = optional + (bytes.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const resourceRva = bytes.readUInt32LE(data + 16);
  const sectionOffset = optional + bytes.readUInt16LE(pe + 20);
  const fileOffset = (rva) => {
    for (let index = 0; index < sections; index++) {
      const offset = sectionOffset + index * 40,
        virtual = bytes.readUInt32LE(offset + 12),
        size = Math.max(bytes.readUInt32LE(offset + 8), bytes.readUInt32LE(offset + 16));
      if (rva >= virtual && rva < virtual + size) return bytes.readUInt32LE(offset + 20) + rva - virtual;
    }
    throw Error('Resource RVA is outside PE sections');
  };
  const base = fileOffset(resourceRva),
    icons = [];
  function visit(offset, level, type) {
    const count = bytes.readUInt16LE(offset + 12) + bytes.readUInt16LE(offset + 14);
    for (let index = 0; index < count; index++) {
      const entry = offset + 16 + index * 8,
        id = bytes.readUInt32LE(entry),
        target = bytes.readUInt32LE(entry + 4);
      const kind = level === 0 ? id : type;
      if (level === 0 && kind !== 3) continue;
      if (target & 0x80000000) visit(base + (target & 0x7fffffff), level + 1, kind);
      else if (kind === 3) {
        const location = base + target,
          start = fileOffset(bytes.readUInt32LE(location)),
          length = bytes.readUInt32LE(location + 4);
        icons.push(bytes.subarray(start, start + length));
      }
    }
  }
  visit(base, 0, 0);
  return icons;
}
const ico = await fs.readFile('dist/apps/desktop/resources/icon.ico'),
  expected = [16, 24, 32, 48, 64, 128, 256];
assert.equal(ico.readUInt16LE(2), 1);
assert.equal(ico.readUInt16LE(4), expected.length);
const icons = [];
for (let index = 0; index < expected.length; index++) {
  const entry = 6 + index * 16,
    size = ico[entry] || 256,
    start = ico.readUInt32LE(entry + 12),
    length = ico.readUInt32LE(entry + 8),
    bytes = ico.subarray(start, start + length);
  assert.equal(size, expected[index]);
  const image = PNG.sync.read(bytes);
  assert.equal(image.width, size);
  assert.equal(image.height, size);
  assert.ok(image.alpha);
  assert.ok(image.data.some((value, index) => index % 4 === 3 && value === 0));
  icons.push({ size, sha256: sha(bytes) });
}
const resources = peIcons(executable),
  resourceHashes = resources.map(sha);
for (const icon of icons)
  assert.ok(resourceHashes.includes(icon.sha256), 'EXE icon differs at ' + icon.size + 'px');
let installerIconsMatched = null;
const installer = path.join(directory, `OPENBAKA Setup ${version}.exe`);
if (await fs.stat(installer).catch(() => false)) {
  const hashes = peIcons(await fs.readFile(installer)).map(sha);
  installerIconsMatched = icons.filter((icon) => hashes.includes(icon.sha256)).length;
  assert.equal(installerIconsMatched, icons.length, 'Installer icon differs from generated artwork');
}
const wordmark = PNG.sync.read(await fs.readFile('dist/apps/desktop/resources/wordmark.png'));
assert.ok(wordmark.width / wordmark.height > 6 && wordmark.width / wordmark.height < 8 && wordmark.alpha);
const files = [
  'assets/brand/generation.json',
  'assets/brand/source/icon.png',
  'assets/brand/source/wordmark.png',
  'dist/apps/desktop/resources/icon.png',
  'dist/apps/desktop/resources/wordmark.png',
  'dist/apps/desktop/resources/icon.ico',
  'scripts/build/brand-assets.mjs',
  'scripts/build/desktop.mjs',
];
const source = await Promise.all(files.map(async (file) => ({ file, sha256: sha(await fs.readFile(file)) })));
const out = path.resolve(process.env.KAKA_RELEASE_EVIDENCE || `artifacts/qa/${version}`);
await fs.mkdir(out, { recursive: true });
await fs.writeFile(
  path.join(out, 'brand-assets.json'),
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      version,
      scope:
        'Generated source assets, exported multi-size ICO, transparent wordmark, and actual Windows EXE icon resources',
      icons,
      peIconsMatched: icons.length,
      installerIconsMatched,
      wordmark: { width: wordmark.width, height: wordmark.height, alpha: true },
      source,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    version,
    icoSizes: expected,
    actualExeIconsMatched: icons.length,
    installerIconsMatched,
    wordmarkAlpha: true,
  }),
);
