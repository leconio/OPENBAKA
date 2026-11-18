import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot as root } from '../lib/layout.mjs';
const runtime = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8'));
const owner = () =>
  fetch('http://' + runtime.listen + '/api/state', { headers: { 'X-Kaka-Admin': runtime.adminToken } }).then(
    (r) => r.json(),
  );
let state = await owner();
if (!state.share) throw Error('Create a sharing session before WAN acceptance.');
if (state.share.connectionState)
  throw Error('An actual viewer is negotiating or connected; leave its slot undisturbed.');
for (
  let i = 0;
  i < 24 &&
  (!state.share.mappings.some((x) => x.source === 'natmap-tcp' && x.state === 'mapped') ||
    !state.share.mappings.some((x) => x.source === 'upnp'));
  i++
) {
  await new Promise((resolve) => setTimeout(resolve, 200));
  state = await owner();
  if (!state.share) throw Error('Share ended during preparation.');
}
const room = new URL(state.share.url).pathname.split('/').pop();
const response = await fetch(runtime.broker + '/api/rooms/' + room + '/join', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: state.share.password }),
});
const grant = await response.json();
if (!response.ok || !grant.ticket) throw Error('Temporary guest grant failed.');
const tcp = state.share.mappings.find((x) => x.source === 'natmap-tcp' && x.state === 'mapped');
const tcps = Object.fromEntries(
  state.share.mappings
    .filter((x) => x.protocol === 'tcp' && x.state === 'mapped')
    .map((x) => [x.source, x.publicIP + ':' + x.publicPort]),
);
const udpOnly = process.argv.includes('--natmap-udp-only') || process.argv.includes('--upnp-udp-only');
const source = process.argv.includes('--upnp-udp-only') ? 'upnp' : 'natmap-udp';
const udp = state.share.mappings.find(
  (x) => x.source === source && x.protocol === 'udp' && x.state === 'mapped',
);
if (udpOnly && !udp) throw Error('Requested UDP mapping is not available');
await fs.writeFile(
  path.join(root, '.kaka/p2p/probe-config.json'),
  JSON.stringify({
    Broker: runtime.broker,
    Room: room,
    Ticket: grant.ticket,
    TCPs: tcps,
    RemoteUDP: udpOnly ? udp.publicIP + ':' + udp.publicPort : '',
  }),
  { mode: 0o600 },
);
await fs.writeFile(
  path.join(root, 'artifacts/p2p-evidence/native-mapping-evidence.json'),
  JSON.stringify({ at: new Date().toISOString(), mappings: state.share.mappings }, null, 2),
);
console.log(JSON.stringify({ privateConfigurationPrepared: true, natmapTCPMapped: !!tcp }));
