export const methods = ['privacy.accept', 'privacy.revoke'];

export async function handle(host, method, args) {
  switch (method) {
    case 'privacy.accept':
      return host.dataSharing.accept(args.token);
    case 'privacy.revoke':
      return host.dataSharing.revoke();
  }
}
