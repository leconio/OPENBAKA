import { t as tr } from '../../../i18n/src/index.mjs';

export const methods = [
  'wechat.login',
  'wechat.cancelLogin',
  'wechat.verify',
  'wechat.localFiles',
  'wechat.connect',
  'wechat.disconnect',
  'wechat.remove',
  'wechat.screenshot',
  'wechat.remoteConfig',
  'wechat.remoteCheck',
  'wechat.resend',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'wechat.login':
      return host.wechat.login();
    case 'wechat.cancelLogin':
      return host.wechat.cancelLogin();
    case 'wechat.verify':
      return host.wechat.verify(args.code, args.loginId);
    case 'wechat.localFiles':
      return host.channels.setLocalAccess('wechat-clawbot', args.enabled);
    case 'wechat.connect':
      return host.wechat.connect();
    case 'wechat.disconnect':
      return host.wechat.disconnect();
    case 'wechat.remove':
      return host.wechat.remove();
    case 'wechat.screenshot':
      host.state.wechat.screenshot = !!args.enabled;
      await host.persist();
      host.changed();
      return host.snapshot();
    case 'wechat.remoteConfig':
      await host.remoteAccess.saveConfiguration(args);
      return host.snapshot();
    case 'wechat.remoteCheck':
      await host.remoteAccess.refreshConfiguration();
      return host.snapshot();
    case 'wechat.resend': {
      const task = host.state.tasks.find((t) => t.id === args.id);
      if (!task?.route) throw new Error(tr('host.taskHasWechat'));
      if (task.delivery === 'sending') throw new Error(tr('common.resultSentSubmit'));
      if (
        (task.delivery === 'unknown' ||
          Object.values(task.deliveryParts || {}).some((p) => p.status === 'unknown')) &&
        !args.confirmed
      )
        throw new Error(tr('host.resultAlreadyHave'));
      return host.wechat.deliver(task);
    }
  }
}
