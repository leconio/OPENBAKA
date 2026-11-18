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

export const schedulerMethods = {
  start() {
    this.timer = setInterval(() => this.poll(), 2000);
    this.timer.unref();
  },

  async close() {
    clearInterval(this.timer);
    await this.chain.catch(() => {});
  },

  poll() {
    if (
      this.ticking ||
      this.host.closing ||
      !this.host.state.schedules.some((item) => item.enabled && (item.next || item.event))
    )
      return;
    this.ticking = true;
    this.serialize(() => this.tick())
      .catch((error) => this.host.log('schedule', error))
      .finally(() => (this.ticking = false));
  },

  async tick() {
    if (this.host.closing) return;
    await this.observeEvents();
    if (this.host.closing) return;
    const now = this.clock();
    const missed = [];
    const items = this.host.state.schedules.map((item) => {
      if (!item.enabled || !item.next || item.next.end > now) return item;
      const updated = { ...item, missed: [...item.missed] };
      if (item.event) {
        const { at, end, trigger } = item.next;
        updated.missed.unshift({
          id: String(at),
          status: 'missed',
          at,
          trigger,
          endedAt: new Date(end).toISOString(),
          deviceName: item.deviceName,
          timeZone: item.timeZone,
        });
        updated.missed = updated.missed.slice(0, historyLimit);
        updated.next = null;
        missed.push({ id: item.id, status: 'missed' });
        return updated;
      }
      // Only the recent missed occurrences are kept after a long shutdown.
      const recent = shiftDate(dateInZone(now, item.timeZone), -historyLimit * 7);
      if (item.repeat !== 'once' && updated.next.date < recent) updated.next = occurrenceFrom(item, recent);
      while (updated.next && updated.next.end <= now) {
        const { date, at, end } = updated.next;
        updated.missed.unshift({
          id: date,
          status: 'missed',
          at,
          endedAt: new Date(end).toISOString(),
          deviceName: item.deviceName,
          timeZone: item.timeZone,
        });
        updated.lastDate = date;
        updated.next = occurrenceFrom(item, shiftDate(date, 1));
      }
      updated.missed = updated.missed.slice(0, historyLimit);
      missed.push({ id: item.id, status: 'missed' });
      return updated;
    });
    if (missed.length) {
      await this.replace(items);
      for (const notice of missed) this.host.emit('scheduleAttention', notice);
    }
    const dueItems = this.host.state.schedules
      .filter((item) => item.enabled && item.next && item.next.at <= now && item.next.end > this.clock())
      .sort((a, b) => a.next.at - b.next.at);
    for (const item of dueItems) {
      if (isLocalSchedule(item)) {
        if (!this.blocked(item) && item.next.end > this.clock()) {
          await this.dispatch(item, item.next);
          break;
        }
        continue;
      }
      const phone = this.target(item);
      if (!phone || this.blocked(item)) continue;
      if (!this.blocked(item) && this.target(item)?.id === phone.id && item.next.end > this.clock()) {
        await this.dispatch(item, item.next);
        break;
      }
    }
    const waitingKey = dueItems.map((item) => item.id + ':' + (this.blocked(item) || '')).join();
    if (waitingKey !== this.waitingKey) {
      this.waitingKey = waitingKey;
      this.host.changed();
    }
  },

  async dispatch(item, occurrence) {
    const phone = isLocalSchedule(item) ? null : this.target(item);
    if (!phone && !isLocalSchedule(item)) throw Error(tr('host.connectPhoneBound'));
    const context = item.context;
    const route = context?.route ? JSON.parse(await this.host.vault.open(context.route)) : null;
    if (context?.source === 'wechat') await this.host.wechat.openRoute(route);
    return this.host.enqueue({
      prompt: item.prompt,
      source: context?.source || 'desktop',
      channelId: context?.channelId || null,
      conversationId: context?.conversationId || null,
      route,
      attachments: structuredClone(item.execution?.attachments || []),
      skillSelection: { mode: 'none' },
      scheduleRun: { item, occurrence, deviceId: phone?.id || null },
    });
  },

  reserve({ item, occurrence }) {
    if (!occurrence) return () => {};
    const previous = this.host.state.schedules;
    const next = item.event ? null : occurrenceFrom(item, shiftDate(occurrence.date, 1));
    this.host.state.schedules = previous.map((value) =>
      value === item ? { ...item, next, lastDate: occurrence.date ?? item.lastDate } : value,
    );
    return () => (this.host.state.schedules = previous);
  },

  async prepare(task, signal) {
    const item = task.scheduled;
    if (item.end != null && item.end <= this.clock()) {
      item.report = { status: 'missed' };
      throw Error(tr('host.windowRunHas'));
    }
    if (isLocalSchedule(item)) return;
    const serial = task.serial;
    if (!this.phones().some((phone) => phone.id === serial)) throw Error(tr('host.connectPhoneBound'));
    const connection = this.host.device.connection(serial);
    const identity = await this.host.device.identity(serial);
    signal.throwIfAborted();
    if (identity !== item.identity || connection !== this.host.device.connection(serial)) {
      const question = tr('host.boundPhoneVerified');
      this.needsAttention(task, question);
      throw Error(question);
    }
    this.connections.set(task, connection);
  },

  checkConnection(task) {
    if (this.connections.get(task) === this.host.device.connection(task.serial)) return;
    const question = tr('host.phoneConnectionChanged');
    this.needsAttention(task, question);
    throw Error(question);
  },

  async verifyForeground(task, signal) {
    const result = await this.host.mobile.call(
      'mobile_get_foreground_app',
      { device: task.serial },
      { signal },
    );
    signal.throwIfAborted();
    this.checkConnection(task);
    const foreground = result.content?.[0]?.text?.match(
      /^Foreground app: .+ \(([^()]+)\)(?:, activity:.*)?$/,
    )?.[1];
    if (!result.isError && foreground === task.scheduled.packageName) return;
    const question = tr('host.targetAppLonger');
    this.needsAttention(task, question);
    throw Error(question);
  },

  needsAttention(task, question) {
    task.scheduled.report ||= { status: 'needs_attention', evidence: cleanError(question).slice(0, 500) };
  },

  report(task, { status, evidence }) {
    if (!results.includes(status) || typeof evidence !== 'string' || !evidence.trim())
      throw Error(tr('host.provideValidCheck'));
    if (status === 'checked_in' || status === 'already_done') {
      const action = task.steps.findLastIndex((step) => ACTION_TOOLS.has(step.name));
      const observed = task.steps
        .slice(action + 1)
        .some((step) => observationTools.has(step.name) && step.status === 'completed');
      if (!observed) throw Error(tr('host.inspectTargetApp'));
    }
    task.scheduled.report = { status, evidence: cleanError(evidence.trim()).slice(0, 500) };
    return { content: [{ type: 'text', text: tr('host.checkResultHas') }] };
  },

  notify(task) {
    const { status } = checkinOutcome(task);
    if (['unconfirmed', 'failed', 'needs_attention', 'missed'].includes(status))
      this.host.emit('scheduleAttention', { id: task.scheduled.scheduleId, status, taskId: task.id });
  },
};
