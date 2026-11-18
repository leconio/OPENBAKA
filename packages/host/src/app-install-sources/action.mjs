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

export const actionMethods = {
  async action(task, { device: serial, action, ...args }, ctx) {
    if (!task.appSetup?.sources)
      return this.owner.installApp(
        task,
        { device: serial, appName: args.appName, packageName: args.packageName },
        ctx,
      );
    const flow = task.appSetup.sources;
    if (args.appName) flow.appName = args.appName.trim();
    if (args.packageName) await this.owner.reviseCandidate(task, serial, args.packageName, ctx);
    const installed = await this.status(task, serial, ctx);
    if (installed && ['observe', 'check', 'install'].includes(action)) return installed;
    if (action === 'next') {
      flow.pending = false;
      delete flow.installInitiated;
      const source = flow.sources[flow.index];
      if (source) await this.failed(task, source, args.outcome || 'model_selected_next_source', ctx);
      return this.advance(task, serial, ctx);
    }
    if (!flow.opened && !flow.exhausted) return this.advance(task, serial, ctx);
    const source = flow.sources[flow.index];
    if (!source) return this.view(task);
    if (action === 'open_listing') return this.openListing(task, serial, ctx);
    if (
      ['read_url', 'download'].includes(action) ||
      (source.kind === 'web' && source.transport === 'host' && ['observe', 'check'].includes(action))
    )
      return this.webAction(task, serial, action, args, ctx);
    const screen =
      !['observe', 'check'].includes(action) && (args.ref || args.x !== undefined)
        ? this.screens.get(task) || { content: [] }
        : await this.observe(serial, ctx);
    if (action === 'observe' || action === 'check') return this.view(task, screen);
    if (action === 'handoff') {
      delete flow.installInitiated;
      await ctx.handoff(args.question || '请完成当前需要本人处理的步骤后继续。');
      return this.view(task, await this.observe(serial, ctx));
    }
    let actionResult;
    const dispatch = (name, input) =>
      ctx.act(async (check) => {
        check();
        actionResult = await (ctx.callPhone || this.owner.mobile.call.bind(this.owner.mobile))(
          name,
          { device: serial, ...input },
          { signal: ctx.signal },
        );
        return actionResult;
      });
    if (action === 'type') await dispatch('mobile_type_keys', { text: args.text ?? flow.appName });
    else if (action === 'submit_search') await dispatch('mobile_press_button', { button: 'ENTER' });
    else if (action === 'scroll')
      await dispatch('mobile_swipe_on_screen', { direction: args.direction || 'down' });
    else if (action === 'back') await dispatch('mobile_press_button', { button: 'BACK' });
    else if (action === 'open_url') await dispatch('mobile_open_url', { url: args.url });
    else if (action === 'tap' || action === 'install') {
      let ref = args.ref;
      if (!ref && args.x === undefined) {
        const buttons = observationElements(screen).filter(
          (item) =>
            item.enabled !== false &&
            [item.text, item.label].some((label) => installLabel.test(label?.trim() || '')),
        );
        if (buttons.length !== 1)
          return {
            ...this.view(task, screen),
            next: 'Select the intended control from this observation and pass its ref, or continue with ordinary phone tools.',
          };
        ref = buttons[0].ref;
      }
      if (action === 'install') {
        flow.pending = true;
        flow.identity = {
          requestedName: flow.appName,
          listingName: args.listingName || flow.appName,
          packageName: flow.packageName,
          publisher: args.publisher || null,
          evidence:
            args.identityEvidence || 'Selected by the model from conversation and current observations.',
          source: source.id,
          checkedAt: new Date().toISOString(),
        };
        await ctx.save();
      }
      await dispatch('mobile_click_on_screen_at_coordinates', ref ? { ref } : { x: args.x, y: args.y });
      if (action === 'install' && !actionResult?.isError)
        flow.installInitiated = { source: source.id, at: new Date().toISOString() };
    } else throw Error(tr('host.installActionUnknown'));
    return (
      (await this.status(task, serial, ctx)) || {
        ...this.view(task, await this.observe(serial, ctx)),
        actionResult,
      }
    );
  },

  async openListing(task, serial, ctx) {
    const flow = task.appSetup.sources,
      source = flow.sources[flow.index];
    if (!flow.packageName) return this.view(task, await this.observe(serial, ctx));
    const uri = storeListingUri(source, flow.packageName);
    delete flow.listingBinding;
    let sourceFailed = false;
    try {
      await ctx.act(async (check) => {
        await this.owner.target(task, serial, ctx.signal, flow.packageName);
        check();
        try {
          return await openAppActivity(
            this.owner.device,
            serial,
            this.owner.targets.get(task).userId,
            'android.intent.action.VIEW',
            uri,
            source.handler,
            ctx.signal,
          );
        } catch (error) {
          sourceFailed = true;
          throw error;
        }
      });
    } catch (error) {
      ctx.signal.throwIfAborted();
      await this.owner.target(task, serial, ctx.signal, flow.packageName);
      if (!sourceFailed) throw error;
      return {
        ...this.view(task, await this.observe(serial, ctx)),
        next: 'This store does not support that direct listing link. Search within this store or continue using ordinary phone tools; the source has not been discarded.',
      };
    }
    flow.listingBinding = {
      source: source.id,
      packageName: flow.packageName,
      uri,
      openedAt: new Date().toISOString(),
    };
    await ctx.save();
    return {
      ...this.view(task, await this.observe(serial, ctx)),
      status: 'listing_opened',
      next: 'The package listing is open. Read the current page and continue with the appropriate controls or ordinary phone tools.',
    };
  },

  async webAction(task, serial, action, args, ctx) {
    const flow = task.appSetup.sources;
    if (action === 'observe' || action === 'check') return this.view(task, this.screens.get(task));
    if (action === 'next') {
      flow.pending = false;
      await this.failed(task, flow.sources[flow.index], args.outcome || 'model_selected_next_source', ctx);
      return this.advance(task, serial, ctx);
    }
    if (action === 'download') {
      try {
        const result = await this.owner.web.download(task, args.url, ctx.signal, (source) =>
          this.owner.installDownloaded(task, serial, source, ctx),
        );
        flow.pending = result.status === 'unverified';
        await ctx.save();
        return result;
      } catch (error) {
        ctx.signal.throwIfAborted();
        return this.view(task, {
          structuredContent: { hostWeb: true },
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                url: args.url,
                error: error.message,
                next: 'Choose another link, change source, or continue with ordinary phone tools. This error does not terminate the task.',
              }),
            },
          ],
        });
      }
    }
    if (!['read_url', 'open_url'].includes(action)) return this.view(task, this.screens.get(task));
    let page;
    try {
      page = { untrusted: true, ...(await this.owner.web.read(task, args.url, ctx.signal)) };
    } catch (error) {
      ctx.signal.throwIfAborted();
      page = { url: args.url, error: error.message };
    }
    return this.view(task, {
      structuredContent: { hostWeb: true },
      content: [{ type: 'text', text: JSON.stringify(page) }],
    });
  },
};
