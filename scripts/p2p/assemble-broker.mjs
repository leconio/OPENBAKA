import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { hash, projectRoot, sourceManifest } from '../lib/layout.mjs';

const broker = path.join(projectRoot, 'apps/p2p-broker');
const assets = path.join(projectRoot, 'apps/p2p-web/dist');
const ops = path.join(projectRoot, 'ops/p2p-broker');
const release = JSON.parse(await fs.readFile(path.join(assets, 'release.json'), 'utf8'));
assert.equal(release.sourceSnapshotId, hash(JSON.stringify(await sourceManifest())));
assert.equal(release.protocolVersion, 2);
const target = path.join(projectRoot, 'artifacts/p2p-broker', release.sourceSnapshotId);
await fs.mkdir(path.join(target, 'app'), { recursive: true });
await fs.mkdir(path.join(target, 'web'), { recursive: true });
for (const asset of release.files) {
  const data = await fs.readFile(path.join(projectRoot, asset.file));
  assert.equal(hash(data), asset.sha256, asset.file);
}
for (const filename of ['app.js', 'index.html', 'release.json', 'styles.css'])
  await fs.copyFile(path.join(assets, filename), path.join(target, 'web', filename));
for (const filename of [
  'package.json',
  'package-lock.json',
  'start.mjs',
  'server.mjs',
  'rooms.mjs',
  'signals.mjs',
])
  await fs.copyFile(path.join(broker, filename), path.join(target, 'app', filename));
for (const filename of [
  'Dockerfile',
  'Caddyfile',
  'compose.yaml',
  'nftables.conf',
  'kakabaka-stun-firewall.service',
  '.dockerignore',
])
  await fs.copyFile(path.join(ops, filename), path.join(target, filename));
console.log(JSON.stringify({ sourceSnapshotId: release.sourceSnapshotId, target }));
