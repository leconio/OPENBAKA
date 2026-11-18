import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);

// Resolve from the module location, independently of the process/build root.
export function packageDirectory(name) {
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name)) throw Error('Invalid dependency name');
  try {
    const file = require.resolve(name + '/package.json');
    const metadata = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (metadata.name && metadata.version) return path.dirname(file);
  } catch {}
  for (const directory of require.resolve.paths(name) || []) {
    const target = path.join(directory, name);
    if (fs.existsSync(path.join(target, 'package.json'))) return target;
  }
  throw Error('Missing dependency: ' + name);
}
export const packageFile = (name, file) => path.join(packageDirectory(name), file);
