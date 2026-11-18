export const methods = ['phone.network.start', 'phone.network.stop'];

export async function handle(host, method, args) {
  switch (method) {
    case 'phone.network.start':
      host.phoneNetwork.assertControl(args.serial);
      return host.phoneNetworkOperation(() => host.phoneNetwork.start(args.serial), [args.serial]);
    case 'phone.network.stop':
      return host.phoneNetwork.stop(args.serial);
  }
}
