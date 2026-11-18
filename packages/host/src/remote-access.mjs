// All credentials and routing stay in the Host. Nothing in this service is persisted
// in task history or sent to a model, renderer snapshot or diagnostic log.
import {
  fs,
  path,
  spawn,
  randomUUID,
  delay,
  tr,
  abortableWait,
  remoteAccessTool,
  existing,
} from './remote-access/context.mjs';
export { remoteAccessTool };
import { configMethods } from './remote-access/config.mjs';
import { controlMethods } from './remote-access/control.mjs';
import { linkNetworkMethods } from './remote-access/network.mjs';

export class RemoteAccess {
  constructor(host, { launch = spawn, fetchImpl = fetch, env = process.env } = {}) {
    Object.assign(this, { host, launch, fetchImpl, env });
    this.mode = 'view';
    this.opening = Promise.resolve();
    this.readiness = { ready: false, configured: false, components: false, broker: '' };
  }

  get blocksLocalInput() {
    return Boolean(this.stoppingInput || (this.current && (this.claiming || this.mode === 'control')));
  }
}

for (const [name, method] of Object.entries({
  ...configMethods,
  ...controlMethods,
  ...linkNetworkMethods,
}))
  Object.defineProperty(RemoteAccess.prototype, name, { value: method, writable: true, configurable: true });
