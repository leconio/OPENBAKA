import {
  tr,
  validPackage,
  observationElements,
  openAppActivity,
  storeListingUri,
  chrome,
  stores,
  installLabel,
  installationSources,
  installSourceProperties,
  sourceActionProperties,
} from './app-install-sources/context.mjs';
export { installationSources, installSourceProperties, sourceActionProperties };
import { sourceMethods } from './app-install-sources/source.mjs';
import { actionMethods } from './app-install-sources/action.mjs';

export class InstallSources {
  constructor(owner) {
    this.owner = owner;
    this.screens = new WeakMap();
  }
}

for (const [name, method] of Object.entries({
  ...sourceMethods,
  ...actionMethods,
}))
  Object.defineProperty(InstallSources.prototype, name, {
    value: method,
    writable: true,
    configurable: true,
  });
