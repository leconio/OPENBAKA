import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { buildBrandAssets } from './brand-assets.mjs';
import { buildDistribution } from './distribution.mjs';
import {
  projectRoot,
  desktopOutput,
  clearOutput,
  walk,
  relative,
  writeBuildManifest,
} from '../lib/layout.mjs';
for (const part of ['apps', 'packages', 'docs']) await clearOutput(part);
await fs.mkdir(path.join(desktopOutput, 'renderer'), { recursive: true });
const result = await build({
  absWorkingDir: projectRoot,
  entryPoints: ['apps/desktop/src/renderer/app.ts'],
  outfile: path.join(desktopOutput, 'renderer/app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
  sourcemap: 'external',
  metafile: true,
  logLevel: 'warning',
  tsconfig: 'apps/desktop/tsconfig.json',
  jsx: 'automatic',
  loader: { '.tsx': 'tsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
});
await fs.writeFile(
  path.join(projectRoot, 'dist/renderer-meta.json'),
  JSON.stringify(result.metafile, null, 2) + '\n',
);
for (const file of await walk(path.join(projectRoot, 'apps/desktop/src'))) {
  if (!/\.(cjs|css|html)$/.test(file)) continue;
  const target = path.join(desktopOutput, path.relative(path.join(projectRoot, 'apps/desktop/src'), file));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(file, target);
}
for (const directory of ['packages/host/src', 'packages/i18n', 'packages/shared/src'])
  for (const file of await walk(path.join(projectRoot, directory))) {
    if (
      !file.endsWith('.mjs') &&
      relative(file) !== 'packages/host/src/remote-access/firewall.ps1' &&
      !(
        directory === 'packages/host/src' &&
        file.endsWith('SKILL.md') &&
        relative(file).startsWith('packages/host/src/builtin-skills/')
      )
    )
      continue;
    const target = path.join(projectRoot, 'dist', relative(file));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(file, target);
  }
for (const file of ['docs/help.md', 'docs/help.en.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
  const target = path.join(projectRoot, 'dist', file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(path.join(projectRoot, file), target);
}
await buildBrandAssets(projectRoot);
await buildDistribution({
  packaged: process.argv.includes('--package') || process.env.KAKA_PACKAGED === '1',
});
const manifest = await writeBuildManifest();
console.log(
  `Desktop built: ${manifest.files.length} runtime files in dist; source ${manifest.sourceSnapshotId.slice(0, 16)}`,
);
