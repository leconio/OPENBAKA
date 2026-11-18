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
} from './scheduled-tasks/context.mjs';
export { checkinReportTool, validateSchedule, checkinOutcome, checkinPrompt };
import { storeMethods } from './scheduled-tasks/store.mjs';
import { schedulerMethods } from './scheduled-tasks/scheduler.mjs';
import { eventsMethods } from './scheduled-tasks/events.mjs';
import { agentMethods } from './scheduled-tasks/agent.mjs';

export class ScheduledTasks {
  constructor(host, clock = Date.now) {
    this.host = host;
    this.clock = clock;
    this.chain = Promise.resolve();
    this.connections = new WeakMap();
    this.eventBaselines = new Map();
    this.eventHealth = new Map();
    this.eventQuietUntil = new Map();
  }
}

for (const [name, method] of Object.entries({
  ...storeMethods,
  ...schedulerMethods,
  ...eventsMethods,
  ...agentMethods,
}))
  Object.defineProperty(ScheduledTasks.prototype, name, {
    value: method,
    writable: true,
    configurable: true,
  });
