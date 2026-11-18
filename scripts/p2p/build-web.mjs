import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { projectRoot as root } from '../lib/layout.mjs';
import { sourceManifest, hash, walk, relative } from '../lib/layout.mjs';
const destination = path.join(root, 'apps/p2p-web/dist');
const stat = await fs.stat(destination).catch(() => null);
if (stat?.isFile()) await fs.unlink(destination);
await fs.mkdir(destination, { recursive: true });
const tsc = path.join(
  path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin/tsc',
);
const p = spawnSync(
  process.execPath,
  [
    tsc,
    '--ignoreConfig',
    'apps/p2p-web/app.ts',
    '--noEmit',
    '--target',
    'ES2022',
    '--module',
    'ES2022',
    '--moduleResolution',
    'bundler',
    '--jsx',
    'react-jsx',
    '--lib',
    'DOM,ES2022',
    '--skipLibCheck',
  ],
  { cwd: root, stdio: 'inherit', windowsHide: true },
);
if (p.status !== 0) process.exit(p.status || 1);
await build({
  entryPoints: [path.join(root, 'apps/p2p-web/main.tsx')],
  outfile: path.join(destination, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
  jsx: 'automatic',
  loader: { '.tsx': 'tsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const css = await fs.readFile(path.join(root, 'apps/p2p-web/styles.css'));
await fs.writeFile(path.join(destination, 'styles.css'), css);
const js = await fs.readFile(path.join(destination, 'app.js'));
const stamp = (b) => createHash('sha256').update(b).digest('hex').slice(0, 12);
const html = (await fs.readFile(path.join(root, 'apps/p2p-web/index.html'), 'utf8'))
  .replace('src="/app.js"', `src="/p2p/app.js?v=${stamp(js)}"`)
  .replace('href="/styles.css"', `href="/p2p/styles.css?v=${stamp(css)}"`);
await fs.writeFile(path.join(destination, 'index.html'), html);
const files = await Promise.all(
  (await walk(destination))
    .filter((file) => !file.endsWith('release.json'))
    .map(async (file) => ({ file: relative(file), sha256: hash(await fs.readFile(file)) })),
);
await fs.writeFile(
  path.join(destination, 'release.json'),
  JSON.stringify(
    { protocolVersion: 2, sourceSnapshotId: hash(JSON.stringify(await sourceManifest())), files },
    null,
    2,
  ) + '\n',
);
console.log('P2P H5 compiled.');
