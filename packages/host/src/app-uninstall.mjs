import { t as tr } from '../../i18n/src/index.mjs';
import { validPackage } from './app-info.mjs';
import { openAppActivity } from './android-app-permissions.mjs';
import { observationElements } from './android-observation.mjs';

// Convenience operations, not a separate permission system. The model can use
// these helpers or normal phone controls according to the current user task.
export class AppUninstall {
  constructor(owner) {
    this.owner = owner;
  }
  async observe(_task, serial, ctx) {
    this.owner.mobile.fastReader?.markDirty(serial);
    return (ctx.callPhone || this.owner.mobile.call.bind(this.owner.mobile))(
      'mobile_list_elements_on_screen',
      { device: serial, format: 'json' },
      { signal: ctx.signal },
    );
  }
  view(task, screen) {
    return {
      ...task.appSetup.uninstallation,
      screen,
      next: 'Continue from the current state using these helpers or ordinary phone tools. Check native absence before reporting removal.',
    };
  }
  async check(task, serial, ctx) {
    const flow = task.appSetup.uninstallation;
    const target = await this.owner.target(task, serial, ctx.signal);
    const info = await this.owner.device.getAppInfo(serial, flow.packageName, ctx.signal, target.userId);
    ctx.signal.throwIfAborted();
    if (info.installed) return null;
    flow.status = 'uninstalled';
    flow.verifiedAt = new Date().toISOString();
    this.owner.appInfo.cache?.delete(serial);
    if (
      task.appSetup.sources?.packageName === flow.packageName ||
      task.appSetup.installation?.packageName === flow.packageName
    ) {
      delete task.appSetup.sources;
      delete task.appSetup.installation;
      await this.owner.web.release(task);
    }
    await ctx.save();
    return this.view(task);
  }
  async start(task, { device: serial, packageName, appName, mode = 'direct' }, ctx) {
    const target = await this.owner.target(task, serial, ctx.signal);
    if (packageName && !validPackage(packageName)) throw Error(tr('host.invalidAndroidPackage'));
    const known = await this.owner.appInfo.get(
      serial,
      packageName ? { packageName } : { name: appName },
      ctx.signal,
    );
    packageName ||= known.packageName;
    if (!packageName)
      return {
        ...known,
        status: 'app_lookup',
        next: 'Use current app inventory, conversation or phone observations to resolve a package. Ask the user only if the intended choice remains unclear.',
      };
    task.appSetup = {
      ...task.appSetup,
      uninstallation: { packageName, name: known.name || appName || packageName, status: 'ready' },
    };
    const complete = await this.check(task, serial, ctx);
    if (complete) return complete;
    if (mode === 'direct' && this.owner.device.adb) {
      const output = await ctx.act((check) => {
        check();
        return this.owner.device.adb(
          ['shell', 'pm', 'uninstall', '--user', String(target.userId), packageName],
          { serial, signal: ctx.signal, timeout: 30000 },
        );
      });
      task.appSetup.uninstallation.output = String(output).slice(0, 2000);
      task.appSetup.uninstallation.status = 'verification_required';
      await ctx.save();
      return (await this.check(task, serial, ctx)) || this.view(task);
    }
    await ctx.act((check) => {
      check();
      return openAppActivity(
        this.owner.device,
        serial,
        target.userId,
        'android.settings.APPLICATION_DETAILS_SETTINGS',
        'package:' + packageName,
        'com.android.settings',
        ctx.signal,
      );
    });
    await ctx.save();
    return this.view(task, await this.observe(task, serial, ctx));
  }
  async action(task, { device: serial, action, ref }, ctx) {
    const flow = task.appSetup?.uninstallation;
    if (!flow)
      return {
        status: 'app_lookup',
        next: 'Call mobile_uninstall_app with the resolved app, or use ordinary phone tools.',
      };
    const complete = await this.check(task, serial, ctx);
    if (complete) return complete;
    const screen =
      ref && !['observe', 'check'].includes(action) ? null : await this.observe(task, serial, ctx);
    if (action === 'observe' || action === 'check') return this.view(task, screen);
    if (!ref) {
      const controls = observationElements(screen).filter(
        (item) =>
          item.enabled !== false &&
          [item.text, item.label].some((label) =>
            /^(?:uninstall|卸载|卸載|ok|确定|確定)$/i.test(label?.trim() || ''),
          ),
      );
      if (controls.length !== 1) return this.view(task, screen);
      ref = controls[0].ref;
    }
    const result = await ctx.act((check) => {
      check();
      return (ctx.callPhone || this.owner.mobile.call.bind(this.owner.mobile))(
        'mobile_click_on_screen_at_coordinates',
        { device: serial, ref },
        { signal: ctx.signal },
      );
    });
    flow.status = action === 'uninstall' ? 'confirming' : 'verification_required';
    await ctx.save();
    return (
      (await this.check(task, serial, ctx)) || {
        ...this.view(task, await this.observe(task, serial, ctx)),
        actionResult: result,
      }
    );
  }
}
