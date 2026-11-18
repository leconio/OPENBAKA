import { t as tr } from '../../i18n/src/index.mjs';
import { deviceEvents } from '../../shared/src/device-events.mjs';
import { validDate } from '../../shared/src/schedule-time.mjs';
import { scriptSchema } from './workspace.mjs';

const fields = {
  target: {
    type: 'string',
    enum: ['phone', 'local'],
    description:
      'Use local for a saved Node script running on this computer without a phone. Defaults to phone, or local when a script is supplied.',
  },
  script: {
    ...scriptSchema,
    description:
      'Saved workspace Node script to execute directly on each local occurrence, without model inference. The host pins its current SHA-256; supply script again to adopt a changed entry file. File inputs and imported helpers remain live workspace files. Requires kind=task, target=local; phone events are not supported.',
  },
  kind: {
    type: 'string',
    enum: ['task', 'checkin'],
    description:
      'Use checkin for recurring or one-off app check-ins (签到); requires app and uses verified check-in outcome handling. Use task for messages, queries and other actions.',
  },
  title: { type: 'string', minLength: 1, maxLength: 60 },
  prompt: {
    type: 'string',
    minLength: 1,
    description:
      'Standalone action to execute later. Resolve people, app, exact message/content and other references from the conversation. Omit the scheduling instruction itself.',
  },
  device: {
    type: 'string',
    description: 'Target phone ID. May be omitted when only one phone is matched or available.',
  },
  app: { type: 'string', maxLength: 160, description: 'Optional target app name or package.' },
  delaySeconds: {
    type: 'number',
    exclusiveMinimum: 0,
    description:
      'Run once this many seconds from now, e.g. 600 for ten minutes. Mutually exclusive with runAt, repeat and event.',
  },
  runAt: {
    type: 'string',
    description:
      'One-time ISO 8601 timestamp with explicit timezone offset, mutually exclusive with delaySeconds, repeat and event.',
  },
  repeat: { type: 'string', enum: ['once', 'daily', 'weekdays', 'weekly'] },
  date: { type: 'string', description: 'YYYY-MM-DD, required for repeat=once.' },
  time: { type: 'string', description: 'HH:mm in timeZone, required when repeat is provided.' },
  timeZone: { type: 'string', description: 'IANA timezone; defaults to the host timezone.' },
  weekdays: {
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: 7 },
    description: 'Monday=1, Sunday=7; required for weekly.',
  },
  event: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: Object.keys(deviceEvents),
        description:
          Object.entries(deviceEvents)
            .map(([name, event]) => `${name}: ${tr(event.label)}`)
            .join('; ') +
          '. Plugging in power is power-on, not charging-start (a full battery may not charge).',
      },
      app: {
        type: 'string',
        description:
          'App to observe. Required for app-enter, app-leave and app-notification unless the top-level app supplies the target. Same-kind updates retain omitted event fields.',
      },
      threshold: { type: 'integer', minimum: 1, maximum: 100 },
      waitMinutes: { type: 'integer', minimum: 1 },
    },
    required: ['kind'],
    additionalProperties: false,
  },
};
export const scheduleTools = [
  {
    name: 'schedule_create',
    description:
      'Persist a future phone task or local workspace Node script for a delay, date/time or recurring time. Phone tasks also support ADB phone events. Save local scripts with workspace_write first, then provide target=local, kind=task and script. Works in desktop and messaging conversations. Do not run the future action now. Confirm only after this tool succeeds.',
    inputSchema: {
      type: 'object',
      properties: fields,
      required: ['title', 'prompt', 'kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'schedule_list',
    description:
      'List saved scheduled tasks and recent outcomes visible to this conversation, including IDs for updating or canceling.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'schedule_update',
    description:
      'Update a saved task by ID from schedule_list. Supply only changed fields. enabled=false pauses it; a new delay or time replaces the previous trigger.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, ...fields, enabled: { type: 'boolean' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'schedule_cancel',
    description:
      'Cancel a saved future task by ID from schedule_list; completed actions remain in conversation history.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];
export const isScheduleTool = (name) => scheduleTools.some((tool) => tool.name === name);
export const isCheckinTask = (task) => !!task.scheduled && task.scheduled.kind !== 'task';

export function scheduleRule(args, now, current) {
  const timing = ['delaySeconds', 'runAt', 'repeat', 'event'].filter((key) => args[key] != null);
  if (timing.length > 1) throw Error(tr('host.chooseOneTrigger'));
  const zone = args.timeZone || current?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let rule = {
    ...current,
    ...Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)),
    timeZone: zone,
  };
  if (args.delaySeconds != null || args.runAt != null) {
    if (
      args.delaySeconds != null &&
      (typeof args.delaySeconds !== 'number' || !Number.isFinite(args.delaySeconds) || args.delaySeconds <= 0)
    )
      throw Error(tr('host.enterValidDelay'));
    if (
      args.runAt != null &&
      (typeof args.runAt !== 'string' ||
        !/^20\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(
          args.runAt,
        ) ||
        !validDate(args.runAt.slice(0, 10)))
    )
      throw Error(tr('host.includeTimezoneRun'));
    const at = args.delaySeconds != null ? now + args.delaySeconds * 1000 : Date.parse(args.runAt);
    if (!Number.isFinite(at) || at <= now || !Number.isFinite(new Date(at).getTime()))
      throw Error(tr('host.runTimeHas'));
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(at)
        .map(({ type, value }) => [type, value]),
    );
    rule = {
      ...rule,
      repeat: 'once',
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`,
      at,
      event: null,
      weekdays: [],
    };
  } else if (args.event != null) {
    rule.at = undefined;
    const previous = current?.event?.kind === args.event.kind ? current.event : {};
    rule.event = {
      ...previous,
      ...args.event,
      waitMinutes: args.event.waitMinutes ?? previous.waitMinutes ?? 15,
    };
  } else if (['repeat', 'date', 'time', 'weekdays'].some((key) => Object.hasOwn(args, key))) {
    rule.at = undefined;
    rule.event = null;
  } else if (args.timeZone && rule.at != null) {
    // An exact instant stays exact when only its display timezone changes.
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(rule.at)
        .map(({ type, value }) => [type, value]),
    );
    rule.date = `${parts.year}-${parts.month}-${parts.day}`;
    rule.time = `${parts.hour}:${parts.minute}`;
  }
  return {
    ...rule,
    ...(args.target || args.script ? { target: args.target || 'local' } : {}),
    ...(args.target === 'phone' ? { script: null } : {}),
    kind: args.kind ?? (current ? current.kind || 'checkin' : 'task'),
    until: current?.until && (!rule.time || current.until >= rule.time) ? current.until : '23:59',
    enabled: args.enabled ?? current?.enabled ?? true,
    app: args.app ?? current?.app ?? '',
  };
}
