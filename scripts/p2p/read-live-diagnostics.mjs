import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot as root } from '../lib/layout.mjs';
const runtime = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8'));
const cfg = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/host-config.json'), 'utf8'));
const local = 'http://' + runtime.listen;
const stateResponse = await fetch(local + '/api/state', { headers: { 'X-Kaka-Admin': runtime.adminToken } });
if (!stateResponse.ok) throw Error('Owner diagnostics unavailable');
const state = await stateResponse.json();
if (!state.share) throw Error('No current room');
const room = new URL(state.share.url).pathname.split('/').pop();
const responses = await Promise.all([
  fetch(local + '/api/ice-debug', { headers: { 'X-Kaka-Admin': runtime.adminToken } }),
  fetch(cfg.broker + '/api/rooms/' + room + '/diagnostics', {
    headers: { Authorization: 'Bearer ' + cfg.apiKey },
  }),
]);
if (responses.some((r) => !r.ok)) throw Error('Connection diagnostic request failed');
const [native, cloud] = await Promise.all(responses.map((r) => r.json()));
const receipt = {
  at: new Date().toISOString(),
  pc: state.share.connectionState,
  ice: state.share.iceConnectionState,
  state: state.share.state,
  frames: state.share.frames,
  controls: state.share.controls,
  networkEvents: state.share.networkEvents,
  ingress: native.ingress,
  cloud,
};
await fs.writeFile(
  path.join(root, 'artifacts/p2p-evidence/live-signal-diagnostics.json'),
  JSON.stringify(receipt, null, 2),
);
console.log(JSON.stringify(receipt, null, 2));
