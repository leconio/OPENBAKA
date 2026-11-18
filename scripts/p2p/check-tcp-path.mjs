import fs from 'node:fs/promises';
import path from 'node:path';
import { projectRoot as root } from '../lib/layout.mjs';
const runtime = JSON.parse(await fs.readFile(path.join(root, '.kaka/p2p/runtime.json'), 'utf8'));
const response = await fetch('http://' + runtime.listen + '/api/state', {
  headers: { 'X-Kaka-Admin': runtime.adminToken },
});
if (!response.ok) throw Error('Owner state unavailable');
const state = await response.json();
const targets = (state.share?.mappings || [])
  .filter((m) => m.protocol === 'tcp' && m.state === 'mapped')
  .map((m) => ({ source: m.source, ip: m.publicIP, port: m.publicPort }));
if (!targets.length) throw Error('No current TCP mapping');
for (const t of targets)
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(t.ip) || !Number.isInteger(t.port) || t.port < 1 || t.port > 65535)
    throw Error('Invalid current mapping');
const script = `import json,socket,time\ntargets=json.loads(${JSON.stringify(JSON.stringify(targets))})\nresults=[]\nfor t in targets:\n start=time.monotonic()\n try:\n  with socket.create_connection((t['ip'],t['port']),3): pass\n  result={'connected':True}\n except OSError as e: result={'connected':False,'error':type(e).__name__}\n results.append(dict(t,**result,elapsedMs=round((time.monotonic()-start)*1000)))\nprint(json.dumps({'at':time.time(),'scope':'TCP connect only from Guangzhou; no guest ticket, media, recording or new service','results':results}))\n`;
const file = path.join(root, 'artifacts/p2p-evidence/check-tcp-path.py');
await fs.writeFile(file, script);
console.log('Prepared read-only mapped TCP connection checks.');
