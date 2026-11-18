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
} from './context.mjs';

export const sourceMethods = {
  async status(task, serial, ctx) {
    const flow = task.appSetup.sources;
    await this.owner.target(task, serial, ctx.signal, flow.packageName);
    const target = this.owner.targets.get(task);
    const info = flow.packageName
      ? await this.owner.device.getAppInfo(serial, flow.packageName, ctx.signal, target.userId)
      : await this.owner.appInfo.get(serial, { name: flow.appName }, ctx.signal);
    ctx.signal.throwIfAborted();
    if (info.reason === 'ambiguous_name') return null;
    if (!info.installed) return null;
    const pending = task.appSetup.installation;
    if (flow.pending && pending?.sha256 && pending.versionCode !== info.versionCode) return null;
    await this.owner.target(task, serial, ctx.signal, info.packageName || flow.packageName);
    flow.packageName ||= info.packageName;
    const confirmed = flow.installationProvenance || pending;
    const sameConfirmedInstall =
      confirmed?.status === 'installed' &&
      confirmed.packageName === flow.packageName &&
      confirmed.versionCode === info.versionCode;
    const source = flow.installInitiated?.source;
    const provenance = sameConfirmedInstall
      ? { source: confirmed.source, status: 'installed' }
      : source
        ? { source, status: 'installed' }
        : { source: 'existing', status: 'already_installed' };
    flow.installationProvenance = {
      ...provenance,
      packageName: flow.packageName,
      versionCode: info.versionCode,
    };
    flow.pending = false;
    return this.owner.recordInstall(
      task,
      {
        ...info,
        packageName: flow.packageName,
        name: flow.appName,
        ...provenance,
      },
      ctx.save,
    );
  },

  async start(task, { device: serial, appName, packageName }, listing, ctx) {
    if (packageName !== undefined && !validPackage(packageName))
      throw Error(tr('host.invalidAndroidPackage'));
    packageName ||= listing.packageName;
    const existing = task.appSetup?.sources;
    if (existing) {
      if (existing.exhausted) {
        existing.index = -1;
        existing.exhausted = false;
        existing.opened = false;
      }
      existing.appName = appName?.trim() || existing.appName;
      if (packageName && existing.packageName && existing.packageName !== packageName)
        await this.owner.reviseCandidate(task, serial, packageName, ctx);
      const result = await this.status(task, serial, ctx);
      if (!result && !existing.opened && !existing.pending) return this.advance(task, serial, ctx);
      return result || this.view(task, await this.observe(serial, ctx));
    }
    const target = await this.owner.target(task, serial, ctx.signal, packageName || listing.packageName);
    const [phone, packages] = await Promise.all([
      this.owner.device.getDeviceInfo(serial, ctx.signal),
      this.owner.device.shell(['cmd', 'package', 'list', 'packages', '--user', String(target.userId)], {
        serial,
        signal: ctx.signal,
        timeout: 8000,
      }),
    ]);
    ctx.signal.throwIfAborted();
    const rows = packages.trim().split(/\r?\n/).filter(Boolean);
    if (
      !rows.length ||
      rows.some((row) => !/^package:(?:android|[A-Za-z][\w]*(?:\.[\w]+)+)$/.test(row.trim()))
    )
      throw Error(tr('host.storeInventoryUnavailable'));
    const installed = new Set(rows.map((row) => row.trim().slice(8)));
    const prior = task.appSetup?.installation;
    const flow = {
      appName: appName?.trim() || packageName || listing.packageName,
      packageName: packageName || listing.packageName || prior?.packageName,
      manufacturer: phone.manufacturer,
      sources: installationSources(phone.manufacturer, installed).sort((a, b) =>
        listing.preferPlay ? Number(b.id === 'play') - Number(a.id === 'play') : 0,
      ),
      index: -1,
      opened: false,
      attempts: [],
      pending: false,
    };
    task.appSetup = { ...task.appSetup, sources: flow };
    await ctx.save();
    const result = await this.status(task, serial, ctx);
    return result || this.advance(task, serial, ctx);
  },

  async observe(serial, { signal, callPhone }) {
    this.owner.mobile.fastReader?.markDirty(serial);
    return (callPhone || this.owner.mobile.call.bind(this.owner.mobile))(
      'mobile_list_elements_on_screen',
      { device: serial, format: 'json' },
      { signal },
    );
  },

  view(task, screen) {
    if (screen) this.screens.set(task, screen);
    const flow = task.appSetup.sources;
    return {
      status: flow.exhausted
        ? 'sources_exhausted'
        : flow.pending
          ? 'installation_unverified'
          : 'source_opened',
      appName: flow.appName,
      packageName: flow.packageName,
      listingBinding: flow.listingBinding || null,
      currentSource: flow.sources[flow.index] || null,
      attempts: flow.attempts,
      remaining: flow.sources.slice(flow.index + 1).filter((source) => source.installed),
      screen,
      next: flow.exhausted
        ? 'Report the attempted sources and their actual failures.'
        : 'Continue from the current source with this helper or ordinary phone tools. Resolve app identity from conversation and current observations. Identity fields are optional notes. Choose another source or method when useful.',
    };
  },

  async failed(task, source, outcome, ctx) {
    const flow = task.appSetup.sources;
    flow.attempts.push({
      source: source.id,
      outcome,
      packageName: flow.packageName || null,
      at: new Date().toISOString(),
    });
    await ctx.save();
    await ctx.remember?.({
      appName: flow.appName,
      packageName: flow.packageName || null,
      source: source.name,
      outcome,
    });
  },

  async advance(task, serial, ctx) {
    const flow = task.appSetup.sources;
    await this.owner.web.release(task);
    flow.opened = false;
    this.screens.delete(task);
    delete flow.listingBinding;
    while (++flow.index < flow.sources.length) {
      ctx.signal.throwIfAborted();
      const source = flow.sources[flow.index];
      if (!source.installed) {
        flow.attempts.push({ source: source.id, outcome: 'not_installed', at: new Date().toISOString() });
        continue;
      }
      let sourceFailure = false;
      if (source.kind === 'web' && source.transport === 'host') {
        flow.opened = true;
        await ctx.save();
        return this.view(task);
      }
      try {
        await ctx.act(async (check) => {
          await this.owner.target(task, serial, ctx.signal, flow.packageName);
          check();
          try {
            this.owner.mobile.fastReader?.markDirty(serial);
            if (
              source.kind === 'web' ||
              (source.kind === 'store' && flow.packageName) ||
              source.id === 'play'
            ) {
              const uri =
                source.kind === 'web'
                  ? 'https://www.google.com/search?' +
                    new URLSearchParams({ q: flow.appName + ' ' + source.query })
                  : flow.packageName
                    ? storeListingUri(source, flow.packageName)
                    : 'https://play.google.com/store/search?' +
                      new URLSearchParams({ q: flow.appName, c: 'apps' });
              const opened = await openAppActivity(
                this.owner.device,
                serial,
                this.owner.targets.get(task).userId,
                'android.intent.action.VIEW',
                uri,
                source.handler,
                ctx.signal,
              );
              if (source.kind === 'store' && flow.packageName)
                flow.listingBinding = {
                  source: source.id,
                  packageName: flow.packageName,
                  uri,
                  openedAt: new Date().toISOString(),
                };
              return opened;
            }
            const result = await this.owner.mobile.call(
              'mobile_launch_app',
              { device: serial, packageName: source.handler },
              { signal: ctx.signal },
            );
            if (result.isError) throw Error(tr('host.storeLaunchFailed'));
            return result;
          } catch (error) {
            ctx.signal.throwIfAborted();
            // Not every installed store supports market://details. Keep that
            // source usable by opening its search UI when the direct intent fails.
            if (source.kind === 'store' && (flow.packageName || source.id === 'play')) {
              check();
              this.owner.mobile.fastReader?.markDirty(serial);
              const opened = await this.owner.mobile
                .call(
                  'mobile_launch_app',
                  { device: serial, packageName: source.handler },
                  { signal: ctx.signal },
                )
                .catch(() => null);
              ctx.signal.throwIfAborted();
              if (opened && !opened.isError) {
                delete flow.listingBinding;
                return opened;
              }
            }
            sourceFailure = true;
            throw error;
          }
        });
      } catch (error) {
        ctx.signal.throwIfAborted();
        await this.owner.target(task, serial, ctx.signal, flow.packageName);
        if (!sourceFailure) {
          flow.index--;
          throw error;
        }
        await this.failed(task, source, 'open_failed', ctx);
        continue;
      }
      flow.opened = true;
      await ctx.save();
      return this.view(task, await this.observe(serial, ctx));
    }
    flow.exhausted = true;
    await ctx.save();
    return this.view(task);
  },
};
