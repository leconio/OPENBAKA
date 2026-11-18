import fs from 'node:fs/promises';
import path from 'node:path';
import { t as tr, languages, setLocale } from '../../../i18n/src/index.mjs';
import { normalizeNetworkProxy } from '../network-proxy.mjs';
import { phoneNetworkRoute } from '../phone-network.mjs';
import { cleanError } from '../storage.mjs';
import { phoneObservationModes, validObservationPackage } from '../phone-observation.mjs';

export const methods = [
  'settings.network.save',
  'settings.network.mirror.check',
  'settings.network.mirror.set',
  'settings.network.mirror.save',
  'settings.network.mirror.firewall',
  'settings.network.mirror.session',
  'settings.paths.save',
  'settings.phone.apps',
  'settings.phone.appMode',
  'settings.save',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'settings.phone.apps': {
      const serial = host.requireConnectedPhone(args.serial);
      return host.appInfo.installed(serial);
    }
    case 'settings.phone.appMode': {
      const { packageName, mode } = args;
      if (!validObservationPackage(packageName) || !['accessibility', 'image'].includes(mode))
        throw Error(tr('common.invalidAction'));
      const settings = host.state.settings;
      const before = settings.phoneAppModes;
      const next = { ...before };
      if (mode === 'image') next[packageName] = mode;
      else delete next[packageName];
      settings.phoneAppModes = next;
      try {
        await host.persist();
      } catch (error) {
        if (settings.phoneAppModes === next) settings.phoneAppModes = before;
        throw error;
      }
      host.imageReader?.forget();
      host.changed();
      return true;
    }
    case 'settings.network.mirror.check':
      return host.remoteAccess.checkNetwork();
    case 'settings.network.mirror.set':
      if (typeof args.enabled !== 'boolean') throw Error(tr('common.invalidAction'));
      return host.remoteAccess.setEnabled(args.enabled);
    case 'settings.network.mirror.save': {
      const broker = typeof args.broker === 'string' ? args.broker.trim() : '';
      if (!broker) throw Error(tr('host.remoteAccessConfiguration'));
      const stun = typeof args.stun === 'string' ? args.stun.trim() : '';
      await host.remoteAccess.saveConfiguration({ broker, stun });
      return host.remoteAccess.checkNetwork();
    }
    case 'settings.network.mirror.firewall':
      return host.remoteAccess.allowFirewall();
    case 'settings.network.mirror.session':
      return host.remoteAccess.sessionNetwork();
    case 'settings.paths.save': {
      const paths = {};
      for (const key of ['adbPath', 'scrcpyPath']) {
        if (args[key] === undefined) continue;
        const value = String(args[key]).trim();
        if (value && (!path.isAbsolute(value) || !(await fs.stat(value).catch(() => null))?.isFile()))
          throw new Error(tr('host.componentPathMissing', { p0: key === 'adbPath' ? 'ADB' : 'scrcpy' }));
        paths[key] = value;
      }
      return handle(host, 'settings.save', paths);
    }
    case 'settings.network.save': {
      const previous = { proxy: host.networkProxy, route: host.state.settings.phoneNetworkRoute };
      const saveProxy = args.proxy !== undefined;
      const proxy = saveProxy ? normalizeNetworkProxy(args.proxy) : previous.proxy;
      const route = phoneNetworkRoute(args.phoneRoute ?? host.state.settings.phoneNetworkRoute);
      if (route === 'app-proxy' && !proxy) throw Error(tr('common.configureAppProxy'));
      host.phoneNetwork.assertReconfigureAllowed(route, proxy);
      if (saveProxy) {
        await host.networkStore.save(proxy);
        host.applyNetworkProxy(proxy);
        host.networkProxy = proxy;
      }
      host.state.settings.phoneNetworkRoute = route;
      try {
        await host.persist();
      } catch (error) {
        host.state.settings.phoneNetworkRoute = previous.route;
        if (saveProxy) {
          host.networkProxy = previous.proxy;
          host.applyNetworkProxy(previous.proxy);
          await host.networkStore.save(previous.proxy);
        }
        throw error;
      }
      const changingPhones = host.phoneNetwork.reconfigurationSerials();
      if (route === 'native') await host.phoneNetwork.reconfigure();
      else if (changingPhones.length)
        await host.phoneNetworkOperation(() => host.phoneNetwork.reconfigure(), changingPhones);
      host.changed();
      return host.snapshot();
    }
    case 'settings.save': {
      if (
        args.phoneObservationMode !== undefined &&
        !phoneObservationModes.includes(args.phoneObservationMode)
      )
        throw Error(tr('common.invalidAction'));
      if (args.screenshotDays !== undefined && ![0, 1, 7, 30, 90].includes(args.screenshotDays))
        throw new Error(tr('common.invalidAction'));
      if (args.language !== undefined && !languages.includes(args.language))
        throw new Error(tr('host.unsupportedLanguage'));
      if (args.textScale !== undefined && ![100, 125, 150, 200].includes(args.textScale))
        throw new Error(tr('host.unsupportedTextSize'));
      if (args.sendMode !== undefined && !['enter', 'multiline', 'modifier'].includes(args.sendMode))
        throw new Error(tr('common.invalidAction'));
      if (args.followUpBehavior !== undefined && !['steer', 'queue'].includes(args.followUpBehavior))
        throw new Error(tr('common.invalidAction'));
      const allowed = [
        'language',
        'theme',
        'autoStart',
        'closeBehavior',
        'textScale',
        'sendMode',
        'followUpBehavior',
        'notifications',
        'keepAwake',
        'wechatKeepAwake',
        'channelKeepAwake',
        'logDays',
        'screenshotDays',
        'phoneObservationMode',
        'adbPath',
        'scrcpyPath',
        'acceptQueue',
        'saveScreenshots',
      ];
      const before = { ...host.state.settings };
      for (const k of allowed) if (args[k] !== undefined) host.state.settings[k] = args[k];
      setLocale(
        host.state.settings.language,
        process.env.KAKA_SYSTEM_LOCALE || Intl.DateTimeFormat().resolvedOptions().locale,
      );
      try {
        await host.persist();
      } catch (error) {
        for (const key of allowed)
          if (args[key] !== undefined && host.state.settings[key] === args[key])
            host.state.settings[key] = before[key];
        setLocale(
          host.state.settings.language,
          process.env.KAKA_SYSTEM_LOCALE || Intl.DateTimeFormat().resolvedOptions().locale,
        );
        throw error;
      }
      if (args.screenshotDays !== undefined) {
        await host.screenshotCleanup?.catch(() => {});
        await host.pruneScreenshots().catch((error) => host.log('storage', cleanError(error)));
      }
      if (args.phoneObservationMode !== undefined) host.imageReader?.forget();
      host.changed();
      return host.snapshot();
    }
  }
}
