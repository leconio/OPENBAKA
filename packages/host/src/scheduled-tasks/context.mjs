import { randomUUID, createHash } from 'node:crypto';
import { t as tr } from '../../../i18n/src/index.mjs';
import {
  dateInZone,
  firstOccurrence,
  occurrenceFrom,
  shiftDate,
  validDate,
  validTime,
} from '../../../shared/src/schedule-time.mjs';
import { availablePhones } from '../routing.mjs';
import { deviceEvents } from '../../../shared/src/device-events.mjs';
import { eventOccurred, observeDeviceEvent, readDeviceSignals } from '../device-events.mjs';
import { ACTION_TOOLS } from '../mobile.mjs';
import { cleanError } from '../storage.mjs';
import { scheduleRule } from '../schedule-tools.mjs';
import { isLocalSchedule, isScriptSchedule } from '../workspace.mjs';

const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);

const repeats = ['once', 'daily', 'weekdays', 'weekly'];

const results = ['checked_in', 'already_done', 'unconfirmed', 'failed', 'needs_attention'];

const historyLimit = 30;

const eventPollMs = 4000;

const observationTools = new Set(['mobile_list_elements_on_screen', 'mobile_take_screenshot']);

const usesPhone = (task, phone) => !!phone && (task?.devices?.deviceIds || [task?.serial]).includes(phone.id);

export const checkinReportTool = {
  name: 'report_checkin_result',
  description:
    'Record the outcome of a scheduled check-in using the latest observed app screen. Use once at the end.',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: results },
      evidence: { type: 'string', minLength: 1 },
    },
    required: ['status', 'evidence'],
    additionalProperties: false,
  },
};

export function validateSchedule(input) {
  const { enabled } = input;
  const event = validateEvent(input.event, input.app);
  const { repeat, date, time, until } = event
    ? { repeat: 'daily', date: '', time: '08:00', until: '23:59' }
    : input;
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const app = typeof input.app === 'string' ? input.app.trim() : '';
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const kind = input.kind === 'task' ? 'task' : 'checkin';
  const target = input.target ?? (input.script ? 'local' : 'phone');
  if (!['phone', 'local'].includes(target)) throw Error(tr('common.invalidAction'));
  if (target === 'local' && (kind !== 'task' || event || app)) throw Error(tr('host.localScriptTasks'));
  if (target === 'local' && (!input.script || typeof input.script.path !== 'string'))
    throw Error(tr('host.specifySavedNode'));
  if (target !== 'local' && input.script) throw Error(tr('host.scriptsBoundLocal'));
  if (input.kind != null && !['task', 'checkin'].includes(input.kind))
    throw Error(tr('common.invalidAction'));
  if (!title || title.length > 60 || (kind === 'checkin' && !app) || app.length > 160 || !prompt)
    throw Error(
      tr(kind === 'task' ? 'host.schedules.taskNameInstructions' : 'host.schedules.taskNameTargetCheckIn'),
    );
  if (!repeats.includes(repeat) || !validTime(time) || !validTime(until) || until < time)
    throw Error(tr('host.checkTimesCatch'));
  if (repeat === 'once' && !validDate(date)) throw Error(tr('host.chooseValidRun'));
  const weekdays = repeat === 'weekly' && Array.isArray(input.weekdays) ? [...new Set(input.weekdays)] : [];
  if (
    repeat === 'weekly' &&
    (!weekdays.length || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
  )
    throw Error(tr('host.chooseLeastOne'));
  let timeZone;
  try {
    if (typeof input.timeZone !== 'string' || !input.timeZone.trim() || input.timeZone.length > 80)
      throw new RangeError();
    timeZone = new Intl.DateTimeFormat('en', { timeZone: input.timeZone.trim() }).resolvedOptions().timeZone;
  } catch {
    throw Error(tr('host.enterValidTime'));
  }
  if (typeof enabled !== 'boolean') throw Error(tr('common.invalidAction'));
  if (input.at != null && (repeat !== 'once' || event || !Number.isFinite(input.at)))
    throw Error(tr('host.enterValidRun'));
  return {
    ...(target === 'local' ? { target, script: input.script } : {}),
    ...(kind === 'task' ? { kind } : {}),
    ...(input.at != null ? { at: input.at } : {}),
    title,
    app,
    prompt,
    repeat,
    date: repeat === 'once' ? date : '',
    time,
    until,
    weekdays,
    timeZone,
    enabled,
    event,
  };
}

function validateEvent(input, executionApp) {
  if (input == null) return null;
  if (!Object.hasOwn(deviceEvents, input.kind)) throw Error(tr('host.chooseSupportedPhone'));
  const { kind, threshold, waitMinutes } = input;
  const definition = deviceEvents[kind];
  if (!Number.isInteger(waitMinutes) || waitMinutes < 1) throw Error(tr('host.wait1120'));
  if (
    definition.parameter === 'threshold' &&
    (!Number.isInteger(threshold) || threshold < 1 || threshold > 100)
  )
    throw Error(tr('host.enterBatteryThreshold'));
  const app = definition.parameter === 'app' && typeof input.app === 'string' ? input.app.trim() : '';
  if (
    app.length > 160 ||
    (definition.parameter === 'app' && !app && (typeof executionApp !== 'string' || !executionApp.trim()))
  )
    throw Error(tr('host.enterExactName'));
  return { kind, app, threshold: definition.parameter === 'threshold' ? threshold : null, waitMinutes };
}

export function checkinOutcome(task) {
  if (!terminal.has(task.status)) return { status: 'running' };
  const report = task.scheduled.report;
  if (task.scheduled.kind === 'task')
    return (
      report || {
        status: task.status === 'completed' ? 'completed' : task.status === 'canceled' ? 'stopped' : 'failed',
        evidence: (task.error || task.result || '').slice(0, 500),
      }
    );
  if (report && (task.status === 'completed' || ['needs_attention', 'missed'].includes(report.status)))
    return report;
  const mayHaveChangedApp = task.steps?.some(
    (step) => ACTION_TOOLS.has(step.name) && step.name !== 'mobile_launch_app',
  );
  const detail = task.error || report?.evidence || '';
  if (task.status === 'completed' || mayHaveChangedApp || task.status === 'interrupted')
    return { status: 'unconfirmed', evidence: detail };
  return { status: task.status === 'canceled' && !task.error ? 'stopped' : 'failed', evidence: detail };
}

export function checkinPrompt(task) {
  const { app, packageName } = task.scheduled;
  return (
    '\n\n[自动签到范围]\n' +
    '只在绑定手机的目标 App（' +
    JSON.stringify({ app, packageName }) +
    '）内执行用户保存的签到。' +
    '打开该 App 后，先检查本期签到状态和账号。如已签到，只核对结果，不再点击。' +
    '点击签到后检查实际页面或记录。提交过但结果不明时只观察，不重复提交。' +
    '登录、验证码、权限、账号选择或付款由用户处理，调用 request_takeover 后结束本轮。处理后可在任务对话发送「查看自动任务」，点「立即运行」重新核对。' +
    '操作完成后调用 report_checkin_result，按最新页面证据报告 checked_in、already_done、unconfirmed、failed 或 needs_attention。' +
    '没有可核对的成功提示或记录时报告 unconfirmed。用用户的语言简短说明结果。'
  );
}

export {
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
  validateEvent,
};
