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

export const agentMethods = {
  async agentCall(task, name, args) {
    return this.serialize(async () => {
      this.assertTask(task);
      const context = await this.taskContext(task);
      this.assertTask(task);
      const visible = (item) =>
        context.source === 'desktop' ||
        (item.context?.source === context.source &&
          item.context.channelId === context.channelId &&
          item.context.conversationId === context.conversationId &&
          item.context.account === context.account);
      const exposed = (id) => this.snapshot().find((item) => item.id === id);
      if (name === 'schedule_list')
        return this.host.state.schedules.filter(visible).map((item) => exposed(item.id));
      const current =
        name !== 'schedule_create'
          ? this.host.state.schedules.find((item) => item.id === args.id && visible(item))
          : null;
      if (name !== 'schedule_create' && !current) throw Error(tr('host.automationLongerExists'));
      if (name === 'schedule_cancel') {
        await this.replace(this.host.state.schedules.filter((item) => item !== current));
        this.clearEventBaseline(current.id);
        return { id: current.id, canceled: true };
      }
      const key = createHash('sha256')
        .update(
          JSON.stringify(args, (_key, value) =>
            value && typeof value === 'object' && !Array.isArray(value)
              ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
              : value,
          ),
        )
        .digest('hex');
      const previous =
        name === 'schedule_create' &&
        this.host.state.schedules.find(
          (item) => item.createdBy?.taskId === task.id && item.createdBy.key === key,
        );
      if (previous) return exposed(previous.id);
      const rule = scheduleRule(args, this.clock(), current);
      const matched = task.devices?.deviceIds || [];
      const available = this.phones().filter((phone) =>
        task.availableDevices?.some((value) => value.id === phone.id),
      );
      const local = rule.target === 'local' || (!rule.target && !!rule.script);
      const deviceId = local
        ? null
        : args.device ||
          current?.deviceId ||
          (matched.length === 1 ? matched[0] : available.length === 1 ? available[0].id : null);
      if (
        !local &&
        (!deviceId || (deviceId !== current?.deviceId && !available.some((phone) => phone.id === deviceId)))
      )
        throw Error(tr('host.matchPhoneScheduled'));
      const files = new Map((current?.execution?.attachments || []).map((file) => [file.id, file]));
      for (const file of [
        ...(task.attachments || []),
        ...(task.mediaFiles || []),
        ...(task.outputFiles || []),
      ])
        files.set(file.id, file);
      const execution = structuredClone({
        attachments: [...files.values()],
        skillContext:
          task.skillContext?.mode === 'selected'
            ? task.skillContext
            : current?.execution?.skillContext || task.skillContext || { mode: 'none', catalog: [] },
        contextScreen:
          task.updates?.findLast((update) => update.contextScreen)?.contextScreen ||
          task.contextScreen ||
          current?.execution?.contextScreen ||
          null,
      });
      const id = await this.save(
        { ...rule, id: current?.id, deviceId },
        {
          task,
          context: current?.context || context,
          createdBy: current?.createdBy || { taskId: task.id, key },
          execution,
        },
      );
      return exposed(id);
    });
  },

  command(method, args) {
    return this.serialize(async () => {
      if (this.host.closing) throw Error(tr('common.serviceStoppingTry'));
      if (method === 'schedule.save') return this.save(args);
      const item = this.find(args.id);
      if (method === 'schedule.enable') return this.save({ ...item, enabled: args.enabled });
      if (method === 'schedule.remove') {
        await this.replace(this.host.state.schedules.filter((value) => value !== item));
        this.clearEventBaseline(item.id);
        return true;
      }
      if (method === 'schedule.run') {
        const problem = this.blocked(item);
        if (problem === 'offline') throw Error(tr('host.connectPhoneBound'));
        if (problem === 'model') throw Error(tr('host.configureModel'));
        if (problem === 'paused') throw Error(tr('host.resumeConversationQueue'));
        if (problem === 'channel') throw Error(tr('host.taskLongerHas'));
        if (problem) throw Error(tr('common.phoneBusyTry'));
        return this.dispatch(item, null);
      }
      throw Error(tr('host.unsupportedAction', { p0: method }));
    });
  },
};
