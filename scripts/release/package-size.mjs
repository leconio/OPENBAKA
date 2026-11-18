import fs from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
const artifact = process.argv[2];
if (!artifact) throw Error('Pass an MSIX file followed by an optional JSON report path');
const reportFile = path.resolve(process.argv[3] || 'artifacts/qa/windows-store/package-size.json');
const buckets = new Map(),
  packages = new Map(),
  files = [],
  types = new Map();
function add(map, name, entry) {
  const group = map.get(name) || { name, files: 0, bytes: 0, compressed: 0 };
  group.files++;
  group.bytes += entry.uncompressedSize;
  group.compressed += entry.compressedSize;
  map.set(name, group);
}
await new Promise((resolve, reject) =>
  yauzl.open(artifact, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', (entry) => {
      const name = decodeURIComponent(entry.fileName);
      const prefix = 'resources/app/node_modules/';
      let bucket = name.startsWith('resources/app/dist/runtime/')
        ? 'Phone tools'
        : name.startsWith('resources/app/dist/')
          ? 'App dist'
          : name.startsWith('locales/')
            ? 'Electron locales'
            : name.startsWith(prefix)
              ? 'Dependencies'
              : 'Electron and package metadata';
      add(buckets, bucket, entry);
      if (name.startsWith(prefix)) {
        const rest = name.slice(prefix.length).split('/');
        const pkg = rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0];
        add(packages, pkg, entry);
      }
      const type =
        name.endsWith('.d.ts') || name.endsWith('.d.mts') || name.endsWith('.d.cts')
          ? 'Type declarations'
          : /\/(?:test|tests|dist-test[^/]*|__tests__|fixtures|benchmark|benchmarks|examples|example)\//i.test(
                name,
              )
            ? 'Test/example files'
            : path.extname(name).toLowerCase() || '(no extension)';
      add(types, type, entry);
      files.push({ name, bytes: entry.uncompressedSize, compressed: entry.compressedSize });
      zip.readEntry();
    });
    zip.readEntry();
  }),
);
const sorted = (map) => [...map.values()].sort((a, b) => b.compressed - a.compressed);
const result = {
  artifact,
  bytes: (await fs.stat(artifact)).size,
  buckets: sorted(buckets),
  packages: sorted(packages),
  types: sorted(types),
  files: files.sort((a, b) => b.compressed - a.compressed),
};
await fs.mkdir(path.dirname(reportFile), { recursive: true });
await fs.writeFile(reportFile, JSON.stringify(result, null, 2));
const mb = (entries) =>
  entries.map((x) => ({
    ...x,
    bytes: +(x.bytes / 1e6).toFixed(2),
    compressed: +(x.compressed / 1e6).toFixed(2),
  }));
console.log(
  JSON.stringify(
    {
      unit: 'MB decimal',
      buckets: mb(result.buckets),
      packages: mb(result.packages.slice(0, 23)),
      types: mb(result.types.slice(0, 16)),
      largestFiles: mb(result.files.slice(0, 25)),
    },
    null,
    2,
  ),
);
