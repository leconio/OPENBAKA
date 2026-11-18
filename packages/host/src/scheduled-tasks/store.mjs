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

export const storeMethods = {
  serialize(action) {
    const operation = this.chain.catch(() => {}).then(action);
    this.chain = operation;
    return operation;
  },

  async replace(items) {
    const previous = this.host.state.schedules;
    const previousPending = this.host.state.pendingAttachmentDeletes;
    const fileIds = (schedules) =>
      schedules.flatMap((item) => item.execution?.attachments || []).map((file) => file.id);
    const retained = new Set(fileIds(items));
    const released = fileIds(previous).filter(
      (id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && !retained.has(id),
    );
    this.host.state.schedules = items;
    if (released.length)
      this.host.state.pendingAttachmentDeletes = [...new Set([...(previousPending || []), ...released])];
    try {
      await this.host.persist();
    } catch (error) {
      this.host.state.schedules = previous;
      this.host.state.pendingAttachmentDeletes = previousPending;
      throw error;
    }
    this.host.changed();
  },

  async save(input, { task, context, createdBy, execution } = {}) {
    const current = input.id ? this.find(input.id) : null;
    const rule = validateSchedule({
      ...input,
      target: input.target ?? current?.target,
      script: input.script === undefined ? current?.script : input.script,
    });
    const local = isLocalSchedule(rule);
    if (local) {
      if (task?.source && task.source !== 'desktop') this.host.channels.assertLocalAccess(task);
      const supplied = input.script !== undefined && input.script !== current?.script;
      rule.script =
        supplied || !current?.script
          ? await this.host.workspace.serialize(() => this.host.workspace.pinScript(rule.script))
          : current.script;
    }
    const deviceId = local ? null : input.deviceId;
    let binding = current && {
      identity: current.identity,
      deviceName: current.deviceName,
      packageName: current.packageName,
    };
    const rebind =
      !current ||
      isLocalSchedule(current) !== local ||
      current.deviceId !== deviceId ||
      current.app !== rule.app;
    if (local) binding = { identity: null, packageName: null, deviceName: tr('common.localWorkspace') };
    if (rebind && !local) {
      const phone = this.phones().find((candidate) => candidate.id === deviceId);
      if (!phone) throw Error(tr('host.chooseConnectedPhone'));
      if ((this.host.activeTask && this.host.activeTask !== task) || this.host.manual)
        throw Error(tr('host.waitPhoneBecome'));
      const connection = this.host.device.connection(deviceId);
      const [identity, packageName] = await Promise.all([
        this.host.device.identity(deviceId),
        rule.app ? this.resolveApp(deviceId, rule.app) : null,
      ]);
      if (
        connection !== this.host.device.connection(deviceId) ||
        !this.phones().some((item) => item.id === deviceId)
      )
        throw Error(tr('host.phoneConnectionChanged'));
      binding = { identity, packageName, deviceName: phone.name };
    }
    if (rule.event && deviceEvents[rule.event.kind].parameter === 'app') {
      const app = rule.event.app;
      if (!app || app === rule.app) rule.event.packageName = binding.packageName;
      else if (!rebind && current.event?.app === app && current.event.packageName)
        rule.event.packageName = current.event.packageName;
      else {
        const phone = this.target({ ...binding, deviceId });
        if (!phone) throw Error(tr('host.chooseConnectedPhone'));
        if ((this.host.activeTask && this.host.activeTask !== task) || this.host.manual)
          throw Error(tr('host.waitPhoneBecome'));
        const connection = this.host.device.connection(phone.id);
        rule.event.packageName = await this.resolveApp(phone.id, app);
        if (
          connection !== this.host.device.connection(phone.id) ||
          this.target({ ...binding, deviceId })?.id !== phone.id
        )
          throw Error(tr('host.phoneConnectionChanged'));
      }
    }
    if (this.host.closing) throw Error(tr('common.serviceStoppingTry'));
    if (task) this.assertTask(task);
    const lastDate = current?.event ? null : (current?.lastDate ?? null);
    const sameTiming =
      current &&
      !current.event &&
      ['repeat', 'date', 'time', 'until', 'timeZone', 'at'].every((key) => current[key] === rule[key]) &&
      current.weekdays.join() === rule.weekdays.join();
    const sameEvent =
      rule.event &&
      current?.event &&
      !rebind &&
      rule.enabled &&
      current.enabled &&
      ['kind', 'app', 'packageName', 'threshold', 'waitMinutes'].every(
        (key) => rule.event[key] === current.event[key],
      );
    const next = rule.event
      ? sameEvent
        ? current.next
        : null
      : !rule.enabled
        ? null
        : current?.enabled && sameTiming
          ? current.next
          : firstOccurrence(rule, this.clock(), lastDate);
    if (!rule.event && rule.enabled && !next && !(current?.enabled && sameTiming))
      throw Error(tr('host.runTimeHas'));
    const item = {
      ...rule,
      ...binding,
      id: current?.id || randomUUID(),
      deviceId,
      next,
      lastDate,
      lastEventAt: sameEvent ? current.lastEventAt : null,
      missed: current?.missed || [],
      ...(context || current?.context ? { context: context || current.context } : {}),
      ...(createdBy || current?.createdBy ? { createdBy: createdBy || current.createdBy } : {}),
      ...(execution || current?.execution ? { execution: execution || current.execution } : {}),
    };
    const items = this.host.state.schedules;
    await this.replace(current ? items.map((value) => (value === current ? item : value)) : [...items, item]);
    if (!sameEvent) this.clearEventBaseline(item.id);
    return item.id;
  },

  snapshot() {
    const host = this.host;
    const now = this.clock();
    const runsBySchedule = new Map();
    for (const task of host.state.tasks) {
      if (!task.scheduled || host.savingSubmissions.has(task.id)) continue;
      const id = task.scheduled.scheduleId;
      if (!runsBySchedule.has(id)) runsBySchedule.set(id, []);
      const runs = runsBySchedule.get(id);
      if (runs.length >= historyLimit) continue;
      runs.push({
        ...checkinOutcome(task),
        id: task.id,
        taskId: task.id,
        at: task.scheduled.at ?? Date.parse(task.createdAt),
        manual: task.scheduled.at == null,
        trigger: task.scheduled.trigger,
        timeZone: task.scheduled.timeZone,
        deviceName: task.scheduled.deviceName,
        startedAt: task.startedAt,
        endedAt: task.endedAt,
      });
    }
    return (host.state.schedules || []).map((item) => {
      const { identity, packageName, missed, context, createdBy, execution, ...value } = item;
      return {
        ...value,
        eventHealth: item.event && item.enabled ? this.eventHealth.get(item.id) || 'starting' : null,
        deviceName: isLocalSchedule(item)
          ? tr('common.localWorkspace')
          : this.target(item)?.name || item.deviceName,
        waiting: item.enabled && item.next?.at <= now && item.next?.end > now ? this.blocked(item) : null,
        runs: [...(runsBySchedule.get(item.id) || []), ...missed]
          .sort((a, b) => b.at - a.at)
          .slice(0, historyLimit),
      };
    });
  },

  find(id) {
    const item = this.host.state.schedules.find((value) => value.id === id);
    if (!item) throw Error(tr('host.automationLongerExists'));
    return item;
  },

  target(item) {
    if (!item.identity || this.host.state.settings.excludedDevices?.includes(item.deviceId)) return null;
    const connections = new Set(
      this.host.devices.filter((device) => device.identity === item.identity).map((device) => device.serial),
    );
    const phones = this.phones().filter((phone) => connections.has(phone.id));
    return phones.find((phone) => phone.id === item.deviceId) || phones[0] || null;
  },

  phones() {
    return availablePhones(this.host.devices, this.host.state.settings);
  },

  blocked(item) {
    const host = this.host;
    if (host.closing || host.stoppingServices || host.queuePaused || host.queueNeedsReview) return 'paused';
    if (
      host.manual ||
      host.activeTask ||
      host.state.tasks.some((task) => ['queued', 'waiting_device'].includes(task.status))
    )
      return 'busy';
    if (!isLocalSchedule(item) && !this.target(item)) return 'offline';
    if (item.context?.source && item.context.source !== 'desktop') {
      try {
        const adapter = host.channels.assertActive({
          ...item.context,
          origin: { conversationId: item.context.conversationId, accountId: item.context.accountId },
        });
        if (
          item.context.account !==
          (item.context.source === 'wechat' ? String(adapter.credentials?.userId) : adapter.record.accountId)
        )
          return 'channel';
      } catch {
        return 'channel';
      }
    }
    if (isScriptSchedule(item)) {
      if (item.context?.source && item.context.source !== 'desktop') {
        try {
          host.channels.assertLocalAccess({
            ...item.context,
            origin: { conversationId: item.context.conversationId, accountId: item.context.accountId },
          });
        } catch {
          return 'channel';
        }
      }
      return null;
    }
    try {
      host.selectedModel();
    } catch {
      return 'model';
    }
    return null;
  },

  assertTask(task) {
    if (this.host.activeTask !== task || terminal.has(task.status) || this.host.taskAbort?.signal.aborted)
      throw Error(tr('host.taskStoppedFurther'));
    if (task.source && task.source !== 'desktop') this.host.channels.assertActive(task);
  },

  async taskContext(task) {
    const source = task.source || 'desktop';
    if (source === 'desktop') return { source };
    const route = JSON.parse(await this.host.vault.open(task.route));
    return {
      source,
      channelId: task.channelId || (source === 'wechat' ? 'wechat-clawbot' : source),
      conversationId: task.origin?.conversationId || null,
      account: source === 'wechat' ? String(route.userId) : route.accountId,
      accountId: route.accountId || task.origin?.accountId,
      route: task.route,
    };
  },

  async resolveApp(serial, name) {
    const query = /^[\w]+(?:\.[\w]+)+$/.test(name) ? { packageName: name } : { name };
    const app = await this.host.appInfo.get(serial, query);
    if (!app.matched || !app.installed) throw Error(tr('host.enterExactApp'));
    return app.packageName;
  },

  clearEventBaseline(id) {
    this.eventBaselines.delete(id);
    this.eventHealth.delete(id);
    this.eventQuietUntil.delete(id);
    this.lastEventPoll = undefined;
  },

  notePhoneActions(task) {
    if (!task.serial && !task.devices?.deviceIds?.length) return;
    const until = this.clock() + eventPollMs;
    for (const item of this.host.state.schedules || []) {
      if (!item.event || !item.enabled || !usesPhone(task, this.target(item))) continue;
      const { group } = deviceEvents[item.event.kind];
      if (
        group === 'screen' ||
        group === 'app' ||
        (group === 'notifications' && task.scheduled?.packageName === item.event.packageName)
      ) {
        this.eventBaselines.delete(item.id);
        this.eventQuietUntil.set(item.id, until);
      }
    }
  },
};
