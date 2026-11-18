import { t as tr } from '../../../i18n/src/index.mjs';
import { parseAppList } from '../app-info.mjs';

export const methods = [
  'screen.read',
  'screen.capture',
  'screen.preview',
  'screen.mirror.start',
  'screen.mirror.stop',
  'screen.context',
  'screen.context.release',
  'screen.manual',
  'screen.input',
  'screen.apps',
  'screen.takeover',
  'screen.continue',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'screen.read': {
      const references = host.images.state(host.state);
      if (!host.images.ids(references).has(args.id)) throw Error(tr('common.screenSave'));
      let reference;
      for (const task of references.tasks) {
        reference ||= [
          ...task.screenshots,
          task.contextScreen,
          ...(task.updates || []).map((update) => update.contextScreen),
        ].find((screen) => screen?.imageId === args.id);
      }
      reference ||= references.schedules
        .map((item) => item.execution?.contextScreen)
        .find((screen) => screen?.imageId === args.id);
      return host.readScreenshot(reference || { imageId: args.id });
    }
    case 'screen.capture':
      return host.capture();
    case 'screen.preview': {
      const serial = host.requireConnectedPhone(args.serial);
      const identity = host.devices.find((device) => device.serial === serial)?.identity;
      const unlock =
        args.autoUnlock === true
          ? host.inspectPreviewUnlock(serial, AbortSignal.timeout(20000))
          : host.previewUnlocks.get(serial);
      await unlock?.catch(() => {});
      return { ...(await host.device.screenshot(serial)), ...(identity ? { identity } : {}) };
    }
    case 'screen.mirror.start':
      if (host.closing || typeof args.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(args.id))
        throw Error(tr('common.invalidAction'));
      host.mirror.start(host.requireConnectedPhone(args.serial), args.id);
      return true;
    case 'screen.mirror.stop':
      await host.mirror.stop(args.id);
      return true;
    case 'screen.context':
      return host.captureContext(args.serial);
    case 'screen.context.release':
      host.contexts.delete(args.id);
      return true;
    case 'screen.manual':
      return host.manualCall(args.name, args.arguments || {}, args.serial);
    case 'screen.input':
      return host.manualInput(args);
    case 'screen.apps':
      return parseAppList(await host.manualCall('mobile_list_apps', {}, args.serial));
    case 'screen.takeover':
      return host.takeover(args.serial);
    case 'screen.continue':
      return host.continueTask(args.id, {
        interventionId: args.interventionId || undefined,
        automatic: true,
      });
  }
}
