import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot as root } from '../lib/layout.mjs';
const token = await fetch(
  'https://auth.docker.io/token?service=registry.docker.io&scope=repository:coturn/coturn:pull',
).then((r) => r.json());
const headers = {
  Authorization: 'Bearer ' + token.token,
  Accept:
    'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json',
};
const base = 'https://registry-1.docker.io/v2/coturn/coturn/manifests/';
const indexResponse = await fetch(base + 'latest', { headers });
if (!indexResponse.ok) throw Error('Official coturn manifest lookup failed: ' + indexResponse.status);
const index = await indexResponse.json();
const platform = index.manifests?.find(
  (x) => x.platform?.os === 'linux' && x.platform?.architecture === 'amd64',
);
const digest = platform?.digest || indexResponse.headers.get('docker-content-digest');
if (!digest?.startsWith('sha256:')) throw Error('No immutable official image digest');
const manifest = platform ? await fetch(base + digest, { headers }).then((r) => r.json()) : index;
const bytes = manifest.layers.reduce((sum, x) => sum + x.size, 0);
if (bytes > 1_000_000_000)
  throw Error('Image exceeds 1 GB; explicit verified RFCJP download route required before pulling.');
const receipt = {
  source: 'docker.io/coturn/coturn:latest',
  digest,
  image: 'coturn/coturn@' + digest,
  mirrorImage: 'docker.m.daocloud.io/coturn/coturn@' + digest,
  compressedBytes: bytes,
  platform: 'linux/amd64',
  verifiedAt: new Date().toISOString(),
};
await fs.writeFile(
  path.join(root, 'artifacts/p2p-evidence/stun-image.json'),
  JSON.stringify(receipt, null, 2),
);
console.log(JSON.stringify(receipt, null, 2));
