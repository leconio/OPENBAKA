import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { projectRoot } from '../lib/layout.mjs';
import { buildP2P } from './p2p-host.mjs';

const webSource = path.join(projectRoot, 'apps/p2p-web');
const webOutput = path.join(webSource, 'dist');
await fs.mkdir(webOutput, { recursive: true });
// scripts/p2p/build-web.mjs owns release metadata for deployment.
await fs.rm(path.join(webOutput, 'release.json'), { force: true });
await build({
  absWorkingDir: projectRoot,
  entryPoints: ['apps/p2p-web/main.tsx'],
  outfile: path.join(webOutput, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
  logLevel: 'warning',
  jsx: 'automatic',
  loader: { '.tsx': 'tsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
const css = await fs.readFile(path.join(webSource, 'styles.css'));
await fs.writeFile(path.join(webOutput, 'styles.css'), css);
const js = await fs.readFile(path.join(webOutput, 'app.js'));
const stamp = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 12);
const html = (await fs.readFile(path.join(webSource, 'index.html'), 'utf8'))
  .replace('src="/app.js"', `src="/p2p/app.js?v=${stamp(js)}"`)
  .replace('href="/styles.css"', `href="/p2p/styles.css?v=${stamp(css)}"`);
await fs.writeFile(path.join(webOutput, 'index.html'), html);
console.log('Built P2P H5 viewer.');

await buildP2P();
