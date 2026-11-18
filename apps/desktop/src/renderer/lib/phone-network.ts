import { t as tr } from '../../../../../packages/i18n/src/index.mjs';

export function phoneNetworkRouteLabel(route: string): string {
  if (route === 'native') return tr('desktop.phoneNetworkNative');
  if (route === 'app-proxy') return tr('desktop.phoneNetworkConfiguredProxy');
  return tr('desktop.phoneNetworkComputer');
}

export function udpDescription(route: string, proxyType?: string): string {
  if (route === 'native') return tr('desktop.phoneNetworkNativeHelp');
  if (route === 'direct') return tr('desktop.settings.udpForwardedThrough');
  if (proxyType === 'http') return tr('desktop.settings.httpProxiesSupport');
  if (proxyType === 'socks5') return tr('desktop.settings.udpRequiresSupport');
  return tr('common.configureAppProxy');
}

export function phoneNetworkStatus(session: any): string {
  switch (session?.phase) {
    case 'preparing':
      return tr('desktop.settings.preparingNetworkSharing');
    case 'waiting_permission':
      return tr('desktop.settings.confirmVpnConnection');
    case 'connected':
      if (session.transport === 'USB') return tr('desktop.phoneNetworkSharingUsb');
      if (session.transport === 'Wi-Fi') return tr('desktop.phoneNetworkSharingWifi');
      return tr('desktop.settings.sharing');
    case 'reconnecting':
      return tr('desktop.settings.disconnectedReconnecting');
    case 'stopping':
      return tr('desktop.settings.stoppingSharing');
    case 'error':
      return session.error || tr('desktop.settings.networkSharingConnection');
    default:
      return tr('desktop.settings.off');
  }
}
