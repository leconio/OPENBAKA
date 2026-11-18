import { t as tr } from '../../../i18n/src/index.mjs';

export const methods = [
  'skills.list',
  'skills.get',
  'skills.file',
  'skills.folder',
  'skills.export',
  'skills.refresh',
  'skills.save',
  'skills.import',
  'skills.enabled',
  'skills.remove',
];

export async function handle(host, method, args) {
  let result;
  switch (method) {
    case 'skills.list':
      return host.skills.snapshot();
    case 'skills.get':
      return host.skills.details(args.id);
    case 'skills.file':
      return host.skills.readBound({ catalog: [host.skills.get(args.id)] }, args.id, args.file);
    case 'skills.folder':
      return args.id ? host.skills.folder(host.skills.get(args.id).id) : host.skills.directory;
    case 'skills.export':
      return host.skills.exportTo(args.id, args.directory);
    case 'skills.refresh':
      result = await host.skills.refresh();
      break;
    case 'skills.save':
      result = await host.skills.save(args);
      break;
    case 'skills.import':
      result = await host.skills.importFile(args.file);
      break;
    case 'skills.enabled':
      result = await host.skills.setEnabled(args.id, args.enabled);
      break;
    case 'skills.remove':
      result = await host.skills.remove(args.id);
      break;
    default:
      throw Error(tr('host.unsupportedAction', { p0: method }));
  }
  if (
    host.state.draftSkill?.mode === 'selected' &&
    !host.skills.entries.get(host.state.draftSkill.id)?.enabled
  )
    host.state.draftSkill = { mode: 'auto' };
  await host.persist();
  host.changed();
  return result;
}
