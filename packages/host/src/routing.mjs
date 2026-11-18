import { t as tr } from '../../i18n/src/index.mjs';
export function availablePhones(devices, settings = {}) {
  const online = devices.filter((d) => d.state === 'device' && !settings.excludedDevices?.includes(d.serial));
  return online.map((d) => ({
    id: d.serial,
    name:
      settings.aliases?.[d.serial] ||
      (d.model && d.model !== d.serial && devices.filter((item) => item.model === d.model).length === 1
        ? d.model
        : tr('common.phone', { p0: devices.indexOf(d) + 1 })),
    model: d.model,
    connection: d.transport,
  }));
}
export function validatePhoneChoice(task, ids, devices, settings = {}) {
  const chosen = [...new Set(ids || [])];
  if (!chosen.length || chosen.length > 16) throw new Error(tr('host.match116'));
  if (task.contextScreen && !chosen.includes(task.contextScreen.serial))
    throw new Error(tr('host.taskPhonesInclude'));
  for (const id of chosen) {
    if (!task.availableDevices?.some((d) => d.id === id) || settings.excludedDevices?.includes(id))
      throw new Error(tr('host.phoneOutsideAvailable', { p0: id }));
    if (!devices.some((d) => d.serial === id && d.state === 'device'))
      throw new Error(tr('host.phoneWentOffline', { p0: id }));
  }
  return chosen;
}
