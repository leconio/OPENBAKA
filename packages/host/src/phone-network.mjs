import {
  fs,
  path,
  spawn,
  randomBytes,
  randomUUID,
  createHash,
  createInterface,
  delay,
  tr,
  needsPhoneNetwork,
  phoneShowsOffline,
  defaultPhoneNetwork,
  phoneNetworkPackage,
  activity,
  phoneNetworkRoute,
  phoneNetworkUDP,
} from './phone-network/context.mjs';
export { phoneNetworkPackage, phoneNetworkRoute, phoneNetworkUDP };
import { configMethods } from './phone-network/config.mjs';
import { relayMethods } from './phone-network/relay.mjs';
import { taskMethods } from './phone-network/task.mjs';

export class PhoneNetwork {
  constructor(
    host,
    {
      spawnRelay = spawn,
      apkDigest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    } = {},
  ) {
    this.host = host;
    this.spawnRelay = spawnRelay;
    this.apkDigest = apkDigest;
    this.sessions = new Map();
    this.operations = new Map();
    this.installed = new Map();
    this.wirelessServices = new Map();
    this.closing = false;
  }
}

for (const [name, method] of Object.entries({
  ...configMethods,
  ...relayMethods,
  ...taskMethods,
}))
  Object.defineProperty(PhoneNetwork.prototype, name, { value: method, writable: true, configurable: true });
