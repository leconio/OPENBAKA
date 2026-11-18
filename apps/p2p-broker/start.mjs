import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createBroker, loadAssets } from './server.mjs';

const env = process.env;
const secret = (file) => (file ? readFileSync(file, 'utf8').trim() : '');
const signingKey = secret(env.KAKA_SIGNING_KEY_FILE);
if (signingKey.length < 32 || !env.KAKA_BROKER_ORIGIN || !env.KAKA_TCP_STUN)
  throw Error('The broker needs an origin, a STUN address, and a signing key.');

const web = env.KAKA_WEB_DIR || fileURLToPath(new URL('../p2p-web/dist', import.meta.url));
const build = JSON.parse(readFileSync(web + '/release.json', 'utf8')).sourceSnapshotId;
const server = createBroker({
  origin: env.KAKA_BROKER_ORIGIN,
  signingKey,
  hostKey: secret(env.KAKA_HOST_KEY_FILE),
  database: env.KAKA_DATABASE || ':memory:',
  stun: ['stun:' + env.KAKA_TCP_STUN],
  tcpStun: env.KAKA_TCP_STUN,
  assets: loadAssets(web),
  proxied: env.KAKA_LOCAL_PROXY === '1',
  build,
});
const port = Number(env.KAKA_HTTP_PORT || 18783);
server.listen(port, '127.0.0.1', () => console.log('OPENBAKA broker listening on loopback, build ' + build));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
