import { t as tr } from '../../../i18n/src/index.mjs';

export const methods = [
  'model.list',
  'model.test',
  'model.checkSaved',
  'model.save',
  'decision.test',
  'decision.save',
  'model.select',
  'model.delete',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'model.list':
      return host.modelProfiles.discover(
        args.model || { baseUrl: args.baseUrl || host.selectedModel().baseUrl },
      );
    case 'model.test':
      return host.testModel(args.model);
    case 'model.checkSaved': {
      const model = host.state.models.find((value) => value.id === args.id);
      if (!model) throw new Error(tr('host.modelConfigurationFound'));
      const result = await host.testModel({ id: model.id });
      if (host.state.models.includes(model)) {
        if (result.verified) model.lastCheck = { at: result.checkedAt };
        else delete model.lastCheck;
        await host.persist();
        host.changed();
      }
      return result;
    }
    case 'model.save':
      return host.saveModel(args);
    case 'decision.test':
      return host.decisionModel.probe(args, host.state.decisionModel);
    case 'decision.save': {
      const previous = host.state.decisionModel;
      host.state.decisionModel = await host.decisionModel.prepare(args, previous);
      try {
        await host.persist();
      } catch (error) {
        host.state.decisionModel = previous;
        throw error;
      }
      host.changed();
      return host.snapshot();
    }
    case 'model.select': {
      const model = host.state.models.find((m) => m.id === args.id);
      if (!model) throw new Error(tr('host.modelConfigurationFound'));
      host.state.selectedModel = args.id;
      await host.persist();
      host.changed();
      return host.snapshot();
    }
    case 'model.delete':
      if (host.activeTask?.modelId === args.id) throw new Error(tr('host.modelUse'));
      host.state.models = host.state.models.filter((m) => m.id !== args.id);
      if (host.state.selectedModel === args.id) host.state.selectedModel = null;
      await host.persist();
      host.changed();
      return host.snapshot();
  }
}
