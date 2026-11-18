import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hash } from '../../scripts/lib/layout.mjs';
import { verifyArchive, verifyToolFiles, toolPins } from '../../scripts/build/runtime-tools.mjs';

test('native tool gates reject archive and extracted payload tampering', async () => {
  const raw = Buffer.from('a trusted vendor archive');
  const pin = { bytes: raw.length, sha256: hash(raw), files: { 'tool.exe': hash(raw) } };
  verifyArchive(raw, pin);
  assert.throws(() => verifyArchive(Buffer.concat([raw, raw]), pin));
  assert.throws(() => verifyArchive(Buffer.from('b trusted vendor archive'), pin));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kaka-tool-pin-'));
  try {
    await fs.writeFile(path.join(dir, 'tool.exe'), raw);
    await verifyToolFiles(dir, pin, ['tool.exe']);
    await fs.appendFile(path.join(dir, 'tool.exe'), 'changed');
    await assert.rejects(verifyToolFiles(dir, pin, ['tool.exe']));
    await assert.rejects(verifyToolFiles(dir, pin, ['unreviewed.exe']));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
  for (const platform of ['win32-x64', 'darwin-arm64']) {
    const pins = await toolPins(platform);
    for (const [kind, item] of Object.entries(pins)) {
      assert.match(item.url, /^https:\/\/(dl\.google\.com|github\.com)\//);
      assert.match(item.sha256, /^[0-9a-f]{64}$/);
      assert.ok(item.bytes < 1024 ** 3);
      assert.ok(Object.keys(item.files).length > (kind === 'engram' ? 0 : 3));
    }
    assert.equal(pins.engram.version, '3.7.0');
    assert.deepEqual(Object.keys(pins.engram.files), [platform === 'win32-x64' ? 'engram.exe' : 'engram']);
  }
});
