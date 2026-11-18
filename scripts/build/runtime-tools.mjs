import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { projectRoot, hash, runtimeCache } from '../lib/layout.mjs';

export async function toolPins(platform = `${process.platform}-${process.arch}`) {
  const manifest = JSON.parse(await fs.readFile(path.join(projectRoot, 'config/runtime-tools.json'), 'utf8'));
  assert.equal(manifest.schema, 1);
  const pins = manifest.platforms[platform];
  assert.ok(pins, `Unsupported native tool platform: ${platform}`);
  return pins;
}

export function verifyArchive(bytes, pin) {
  assert.equal(bytes.length, pin.bytes, 'Native tool archive size differs from the pinned release');
  assert.equal(hash(bytes), pin.sha256, 'Native tool archive SHA-256 differs from the pinned release');
}

export async function verifyToolFiles(directory, pin, names) {
  for (const name of names) {
    assert.ok(pin.files[name], `Unpinned native tool file: ${name}`);
    assert.equal(
      hash(await fs.readFile(path.join(directory, name))),
      pin.files[name],
      `Native tool file differs: ${name}`,
    );
  }
}

export async function downloadTools({ only } = {}) {
  const pins = await toolPins();
  if (only && !pins[only]) throw Error('Unknown native tool: ' + only);
  const archives = path.join(projectRoot, '.cache/downloads');
  await fs.mkdir(archives, { recursive: true });
  for (const [kind, pin] of Object.entries(pins)) {
    if (only && only !== kind) continue;
    assert.match(kind, /^[a-z][a-z0-9-]+$/);
    const archive = path.join(archives, pin.sha256 + (pin.url.endsWith('.zip') ? '.zip' : '.tar.gz'));
    let bytes = await fs.readFile(archive).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!bytes) {
      const response = await fetch(pin.url, { signal: AbortSignal.timeout(120000) });
      assert.ok(response.ok, `Native tool download failed: ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
      verifyArchive(bytes, pin);
      await fs.writeFile(archive, bytes, { flag: 'wx' });
    }
    verifyArchive(bytes, pin);
    const temp = path.join(runtimeCache, '.extract-' + randomUUID());
    const target = path.join(runtimeCache, kind);
    assert.equal(path.dirname(path.resolve(target)), path.resolve(runtimeCache));
    await fs.mkdir(temp, { recursive: true });
    try {
      if (process.platform === 'win32' && archive.endsWith('.zip')) {
        execFileSync(
          'pwsh.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            'Expand-Archive -LiteralPath $env:KAKA_TOOL_ARCHIVE -DestinationPath $env:KAKA_TOOL_OUTPUT',
          ],
          {
            windowsHide: true,
            env: { ...process.env, KAKA_TOOL_ARCHIVE: archive, KAKA_TOOL_OUTPUT: temp },
            stdio: 'inherit',
          },
        );
      } else if (archive.endsWith('.zip')) execFileSync('/usr/bin/unzip', ['-q', archive, '-d', temp]);
      else execFileSync('tar', ['xzf', archive, '-C', temp], { windowsHide: true });
      const extracted = path.join(temp, pin.folder);
      await verifyToolFiles(extracted, pin, Object.keys(pin.files));
      // Replace only this owned tool cache after the complete archive and extracted files pass.
      const old = await fs.lstat(target).catch(() => null);
      assert.ok(!old?.isSymbolicLink(), 'Native tool cache must not be a link');
      await fs.rm(target, { recursive: true, force: true });
      await fs.rename(extracted, target);
      console.log(`Verified ${kind}: ${pin.sha256}`);
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
}
