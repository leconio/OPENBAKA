import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRoot, runtimeCache, hash, writeBuildManifest } from '../lib/layout.mjs';
import { toolPins, verifyToolFiles } from './runtime-tools.mjs';

export async function engramRuntime() {
  const source = path.join(runtimeCache, 'engram');
  const pin = (await toolPins()).engram;
  const names = Object.keys(pin.files);
  await verifyToolFiles(source, pin, names);
  return ['engram', source, names];
}
export async function copyMemoryNotices() {
  const target = path.join(buildRoot, 'runtime/engram');
  for (const [input, output] of [
    ['engram.LICENSE', 'LICENSE'],
    ['engram.THIRD_PARTY_LICENSES.txt', 'THIRD_PARTY_LICENSES.txt'],
  ])
    await fs.copyFile(new URL('../../config/' + input, import.meta.url), path.join(target, output));
}
export async function stageMemory() {
  const [, source, names] = await engramRuntime();
  const target = path.resolve(buildRoot, 'runtime/engram');
  for (const directory of [buildRoot, path.join(buildRoot, 'runtime'), target]) {
    const stat = await fs.lstat(directory).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat?.isSymbolicLink()) throw Error('Memory runtime output must not be a link');
  }
  await fs.mkdir(target, { recursive: true });
  for (const name of names) {
    const destination = path.join(target, name);
    const existing = await fs.lstat(destination).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing?.isSymbolicLink()) throw Error('Memory runtime must not be a link');
    const input = await fs.readFile(path.join(source, name));
    if (!existing || hash(await fs.readFile(destination)) !== hash(input))
      await fs.copyFile(path.join(source, name), destination);
  }
  await copyMemoryNotices();
  await writeBuildManifest();
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await fs.access(path.join(buildRoot, 'build-manifest.json'));
  await stageMemory();
  console.log('Verified and staged Engram 3.7.0 and its licenses.');
}
