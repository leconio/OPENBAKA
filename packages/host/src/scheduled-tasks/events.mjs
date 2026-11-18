import {
  randomUUID,
  createHash,
  tr,
  dateInZone,
  firstOccurrence,
  occurrenceFrom,
  shiftDate,
  validDate,
  validTime,
  availablePhones,
  deviceEvents,
  eventOccurred,
  observeDeviceEvent,
  readDeviceSignals,
  ACTION_TOOLS,
  cleanError,
  scheduleRule,
  isLocalSchedule,
  isScriptSchedule,
  terminal,
  repeats,
  results,
  historyLimit,
  eventPollMs,
  observationTools,
  usesPhone,
  checkinReportTool,
  validateSchedule,
  validateEvent,
  checkinOutcome,
  checkinPrompt,
} from './context.mjs';

export const eventsMethods = {
  eventSuppressed(item, phone, now) {
    if (!phone) return false;
    const host = this.host;
    const { group } = deviceEvents[item.event.kind];
    const activeOnPhone = usesPhone(host.activeTask, phone);
    const quiet = this.eventQuietUntil.get(item.id) > now;
    if (group === 'screen' || group === 'app')
      return !!(
        activeOnPhone ||
        (host.manual && host.state.serial === phone.id) ||
        host.stoppingServices ||
        quiet
      );
    if (group === 'notifications')
      return quiet || (activeOnPhone && host.activeTask.scheduled?.packageName === item.event.packageName);
    return false;
  },

  async observeEvents() {
    const now = this.clock();
    const items = this.host.state.schedules;
    const rules = items.filter((item) => item.enabled && item.event);
    if (!rules.length || (this.lastEventPoll != null && now - this.lastEventPoll < eventPollMs)) return;
    this.lastEventPoll = now;
    const watched = new Map();
    const phones = new Map();
    for (const item of rules) {
      const phone = this.target(item);
      phones.set(item.id, phone);
      const { field } = deviceEvents[item.event.kind];
      if (!phone || field === 'online' || this.eventSuppressed(item, phone, now)) continue;
      if (!watched.has(phone.id)) watched.set(phone.id, { fields: new Set(), packages: new Set() });
      const watch = watched.get(phone.id);
      watch.fields.add(field);
      if (field === 'notifications') watch.packages.add(item.event.packageName);
    }
    const samples = new Map(
      await Promise.all(
        [...watched].map(async ([id, watch]) => [
          id,
          await readDeviceSignals(this.host.device, id, watch.fields, watch.packages),
        ]),
      ),
    );
    if (this.host.closing) return;
    const at = this.clock();
    const baselines = new Map();
    const health = new Map();
    const changes = new Map();
    for (const item of rules) {
      const phone = phones.get(item.id);
      const { field } = deviceEvents[item.event.kind];
      const excluded = this.host.state.settings.excludedDevices?.includes(item.deviceId);
      const unresolved =
        !phone &&
        this.host.devices.some(
          (device) => device.serial === item.deviceId && device.state === 'device' && !device.identity,
        );
      const samePhone = phone?.id === this.target(item)?.id;
      let signals = {};
      const suppressed = this.eventSuppressed(item, phone, at);
      if (!excluded && !unresolved && samePhone && !suppressed) {
        if (field === 'online') signals = { online: !!phone };
        else if (phone) signals = samples.get(phone.id) || {};
      }
      const value = observeDeviceEvent(item.event, signals);
      health.set(item.id, value != null || suppressed ? 'listening' : !phone ? 'offline' : 'unavailable');
      if (value == null) continue;
      baselines.set(item.id, value);
      if (!item.next && eventOccurred(item.event, this.eventBaselines.get(item.id), value)) {
        const { kind, app, threshold, waitMinutes } = item.event;
        const trigger = { kind, app: app || item.app, threshold };
        changes.set(item.id, {
          ...item,
          lastEventAt: at,
          next: { at, end: at + waitMinutes * 60_000, trigger },
        });
      }
    }
    if (changes.size) await this.replace(items.map((item) => changes.get(item.id) || item));
    const healthChanged =
      health.size !== this.eventHealth.size ||
      [...health].some(([id, value]) => this.eventHealth.get(id) !== value);
    this.eventBaselines = baselines;
    this.eventHealth = health;
    if (healthChanged) this.host.changed();
  },
};
