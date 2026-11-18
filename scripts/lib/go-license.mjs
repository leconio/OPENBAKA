import fs from 'node:fs/promises';
import path from 'node:path';

export async function goLicense(goroot) {
  // Homebrew stores LICENSE beside libexec; official distributions keep it in GOROOT.
  for (const file of [path.join(goroot, 'LICENSE'), path.join(goroot, '..', 'LICENSE')]) {
    try {
      return await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  throw Error('The installed Go toolchain license could not be found');
}
