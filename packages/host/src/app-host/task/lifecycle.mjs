import {
  packageFile,
  tr,
  setLocale,
  EventEmitter,
  http,
  fs,
  path,
  randomUUID,
  execFile,
  isDeepStrictEqual,
  promisify,
  StateStore,
  Store,
  cleanError,
  now,
  publicTask,
  redactDiagnosticPaths,
  safeName,
  DeviceManager,
  PhoneMirror,
  RemoteAccess,
  remoteAccessTool,
  MobileClient,
  ACTION_TOOLS,
  ALLOWED_TOOLS,
  DshRuntime,
  Channels,
  ChannelMessages,
  taskReceipt,
  beginIntervention,
  resumableIntervention,
  abortableWait,
  inputPending,
  recoverPendingInputs,
  ConversationAgent,
  TaskMemory,
  memoryTools,
  memoryScope,
  conversationHandoff,
  isStopRequest,
  EngramMemoryIndex,
  TaskMemoryLearning,
  extractTaskMemories,
  QueuedMessages,
  chatActionRequest,
  chatTaskStatus,
  inputRequestChanged,
  networkChoices,
  availablePhones,
  validatePhoneChoice,
  WirelessPairing,
  SkillLibrary,
  PhoneUnlocks,
  ModelProfiles,
  modelFingerprint,
  conversationTurns,
  createState,
  migrateState,
  createSnapshot,
  createCommandRegistry,
  modelMethods,
  handleModelCommand,
  onboardingMethods,
  handleOnboardingCommand,
  settingsMethods,
  handleSettingsCommand,
  wechatMethods,
  handleWechatCommand,
  dataMethods,
  handleDataCommand,
  phoneNetworkMethods,
  handlePhoneNetworkCommand,
  deviceMethods,
  handleDeviceCommand,
  screenMethods,
  handleScreenCommand,
  taskMethods,
  handleTaskCommand,
  skillsMethods,
  handleSkillsCommand,
  systemMethods,
  handleSystemCommand,
  AttachmentStore,
  attachmentTools,
  normalizeNetworkProxy,
  PhoneNetwork,
  performance,
  BATCH_TOOL,
  phoneToolDefinitions,
  validateBatch,
  validateWait,
  HOST_TOOLS,
  PHONE_ACTION_TOOLS,
  recordTiming,
  recordPhoneTiming,
  recordModelTiming,
  recordAgentCall,
  AndroidReader,
  validateShortcut,
  observationElements,
  matchingElements,
  normalizeHierarchy,
  isFastRef,
  pause,
  AppInfo,
  validateAppQuery,
  androidPageState,
  observePageState,
  DecisionModel,
  decisionDefaults,
  tapToolName,
  validateTap,
  decisionCandidates,
  decisionState,
  decisionSignature,
  MediaService,
  mediaTools,
  AppSetup,
  appSetupTools,
  installSkillId,
  isAppSetupTool,
  ScheduledTasks,
  checkinReportTool,
  scheduleTools,
  isScheduleTool,
  isCheckinTask,
  Workspace,
  workspaceTools,
  isWorkspaceTool,
  isScriptSchedule,
  isLocalSchedule,
  scriptSucceeded,
  ended,
  callExec,
  mediaPhoneMethods,
  attachmentIds,
} from '../context.mjs';

export const lifecycleMethods = {
  async stopTask(id) {
    const task = this.state.tasks.find((t) => t.id === id);
    if (!task) return;
    if (ended.has(task.status) || task.status === 'stopping') {
      this.dialogue.cancel(task);
      return;
    }
    if (this.activeTask === task && task.channelId)
      this.channelMessages.cancel(task.channelId, task.origin?.conversationId);
    else this.channelMessages.cancelTask(task);
    if (task.status === 'queued' || (task.status === 'waiting_device' && this.activeTask !== task)) {
      task.status = 'canceled';
      task.endedAt = now();
      task.question = null;
    } else if (this.activeTask?.id === id) {
      this.queuedMessages.stopConversation(task);
      task.status = 'stopping';
      for (const turn of conversationTurns(this.state.tasks, task)) {
        if (turn.status !== 'queued' && turn.status !== 'waiting_device') continue;
        this.channelMessages.cancelTask(turn);
        turn.status = 'canceled';
        turn.endedAt = now();
        turn.question = null;
      }
      this.changed();
      this.taskAbort?.abort();
      const runtime = this.runtime;
      const canceling = (async () => {
        await this.remoteAccess.releaseControl();
        if (this.pendingAnswer?.taskId === id) {
          this.pendingAnswer.reject(new Error(tr('host.taskStopped')));
          this.pendingAnswer = null;
        }
        if (!isScriptSchedule(task.scheduled) && runtime)
          await runtime.cancel(task.sessionId).catch(async () => runtime.close().catch(() => {}));
      })();
      this.cancelingTask = canceling;
      try {
        await canceling;
        await this.workspace.chain.catch(() => {});
      } finally {
        if (this.cancelingTask === canceling) this.cancelingTask = null;
      }
    }
    this.changed();
    await this.persist();
    await this.appSetup.release(task).catch((error) => this.log('install', error));
    return publicTask(task);
  },

  async replyToInput({ id, answer, contextId, requestId, interventionId, preserveDraft = false }) {
    if (typeof answer !== 'string' || !answer.trim()) throw Error(tr('common.enterMessageBetween'));
    const text = answer.trim();
    const task = this.activeTask;
    const pending = this.pendingAnswer;
    const previous =
      requestId &&
      this.state.tasks
        .find((entry) => entry.id === id)
        ?.updates?.find((entry) => entry.requestId === requestId);
    if (previous) {
      if (pending?.answerUpdate === previous) throw Error(tr('common.sending'));
      if (
        previous.status === 'answered' &&
        previous.receipt?.mode === 'answer' &&
        previous.text === text &&
        (previous.contextScreen?.id || null) === (contextId || null) &&
        (!interventionId || !previous.interventionId || previous.interventionId === interventionId)
      )
        return;
      throw Error(tr('common.invalidAction'));
    }
    if (
      !task ||
      task.id !== id ||
      task.status !== 'waiting_input' ||
      pending?.taskId !== id ||
      pending.status !== 'waiting_input' ||
      pending.answered ||
      pending.answering
    )
      throw Error(tr('host.taskWaitingAnswer'));
    if (isStopRequest(answer))
      return this.steerTask({ id, text: answer, contextId, requestId, preserveDraft });
    if (interventionId && pending.interventionId !== interventionId) throw inputRequestChanged();
    const contextScreen = contextId ? this.getContext(contextId) : null;
    if (contextScreen && (!task.model.vision || !task.devices?.deviceIds?.includes(contextScreen.serial)))
      throw Error(tr('host.attachmentsNeedImage'));
    const draftId = task.sessionId || task.id;
    const savedDraft = this.state.conversationDrafts?.[draftId];
    const legacyDraft = this.state.draft;
    task.updates ||= [];
    const update = {
      id: randomUUID(),
      requestId,
      interventionId: pending.interventionId,
      text,
      createdAt: now(),
      status: 'sending',
      contextScreen,
      receipt: taskReceipt('answer'),
    };
    task.updates.push(update);
    try {
      await this.answerTask(id, text, [], contextScreen, { expectedPending: pending, update });
    } catch (error) {
      task.updates = task.updates.filter((entry) => entry !== update);
      await this.checkpointQueue();
      this.changed();
      throw error;
    }
    if (!preserveDraft) {
      if (this.state.draft === legacyDraft) this.state.draft = '';
      if (this.state.conversationDrafts?.[draftId] === savedDraft)
        delete this.state.conversationDrafts?.[draftId];
    }
    if (contextId) this.contexts.delete(contextId);
    await this.checkpointQueue();
    void this.dialogue.respond(task, update);
  },

  async answerTask(id, answer, attachments = [], contextScreen = null, { expectedPending, update } = {}) {
    const pending = this.pendingAnswer;
    const task = this.activeTask;
    const matches = () =>
      this.pendingAnswer === pending &&
      this.activeTask === task &&
      !this.taskAbort?.signal.aborted &&
      (!expectedPending || (pending === expectedPending && task?.status === 'waiting_input'));
    const changed = () => (expectedPending ? inputRequestChanged() : Error(tr('host.taskWaitingAnswer')));
    if (
      !task ||
      task.id !== id ||
      !pending ||
      pending.taskId !== id ||
      pending.answered ||
      pending.answering ||
      !matches()
    )
      throw changed();
    if (update && !task.updates?.includes(update)) throw new Error(tr('host.taskWaitingAnswer'));
    if (pending.confirmationId || pending.device) throw Error(tr('host.respondTaskCard'));
    pending.answering = true;
    pending.answerUpdate = update;
    const text = String(answer || tr('host.userHasFinished'));
    const added = [];
    if (attachments.length) {
      task.attachments ||= [];
      const ids = new Set(task.attachments.map((file) => file.id));
      for (const file of attachments) {
        if (ids.has(file.id)) continue;
        task.attachments.push(file);
        added.push(file);
        ids.add(file.id);
      }
    }
    const previousStatus = update?.status;
    if (update) update.status = 'answered';
    try {
      // Save the accepted answer before waking the worker. A failed write must
      // leave the question pending so a retry cannot execute the answer twice.
      await this.persist();
      if (!matches()) throw changed();
      pending.answered = true;
      pending.resolve(attachments.length || contextScreen ? { text, attachments, contextScreen } : text);
    } catch (error) {
      if (update?.status === 'answered') update.status = previousStatus;
      if (added.length) task.attachments = task.attachments.filter((file) => !added.includes(file));
      throw error;
    } finally {
      pending.answering = false;
      delete pending.answerUpdate;
    }
    this.changed();
  },

  async takeover(serial, { remote = false } = {}) {
    if (this.takingOver) {
      if (this.takeoverRequest.serial !== serial || this.takeoverRequest.remote !== remote)
        throw Error(tr('host.phoneTakeoverBusy'));
      await this.takingOver;
      return this.snapshot();
    }
    const verify = () => {
      const task = this.activeTask;
      if (task && (task.status === 'stopping' || this.taskAbort?.signal.aborted))
        throw Error(tr('host.phoneTaskStopping'));
      if (task && ended.has(task.status)) throw Error(tr('host.phoneTaskFinishing'));
      if (this.pendingAnswer?.confirmationId)
        throw Error(
          task?.phoneNetworkRequest ? tr('host.firstConfirmWhether') : tr('host.respondInstallConfirmation'),
        );
      if (serial) {
        this.requireConnectedPhone(serial);
        if (task && !(task.devices?.deviceIds || [task.serial]).includes(serial))
          throw Error(tr('host.phoneAssignedActive'));
      }
      return task;
    };
    verify();
    this.ownershipRevision = (this.ownershipRevision || 0) + 1;
    this.mobile.touch?.interrupt(this.activeTask);
    this.imageReader.forget();
    this.takeoverRequest = { serial, remote };
    // Claim the operation before releasing remote input or waiting on any phone work.
    this.takingOver = Promise.resolve().then(async () => {
      if (!remote) await this.remoteAccess.releaseControl();
      const task = verify();
      if (serial) this.state.serial = serial;
      const wasManual = this.manual;
      const wasLocalManual = this.localManual;
      this.manual = true;
      this.localManual = !remote;
      if (task?.waitingForUnlock) {
        delete task.waitingForUnlock;
        this.waitingForPhoneUnlock = null;
        if (this.pendingAnswer?.reason === 'unlock') {
          this.pendingAnswer.reason = 'manual';
          this.pendingAnswer.status = 'waiting_human';
        }
      }
      if (task) task.status = 'waiting_human';
      if (task && task.intervention?.status !== 'waiting')
        beginIntervention(task, {
          kind: 'waiting_human',
          question: task.question,
          device: serial,
          reason: 'manual',
        });
      try {
        if (task) await this.media.cancelCaptures(task);
        await this.mirror.releaseInput();
        await this.dispatchedPhoneCall?.catch(() => {});
        await this.mobile.chain?.catch(() => {});
        await this.previewUnlocks.get(this.state.serial)?.catch(() => {});
        await this.device.input.restoreAll();
        await this.mobile.releaseAutomation();
        if (serial && !this.closing && this.state.serial === serial) {
          const status = await this.prepareManualPhone(serial);
          if (this.state.serial === serial) this.deviceStatus = status;
        }
      } catch (error) {
        if (!task) {
          this.manual = wasManual;
          this.localManual = wasLocalManual;
        }
        throw error;
      }
    });
    try {
      await this.takingOver;
    } finally {
      this.takingOver = null;
      this.takeoverRequest = null;
      this.changed();
      if (!this.activeTask && !this.manual && !this.closing) queueMicrotask(() => this.pump());
    }
    return this.snapshot();
  },

  continueTask(id, options = {}) {
    const task = this.activeTask;
    if (
      task &&
      (!id || id === task.id) &&
      task.status === 'running' &&
      !this.manual &&
      (!options.interventionId ||
        (task.intervention?.id === options.interventionId && task.intervention.status === 'resolved'))
    )
      return Promise.resolve(this.snapshot());
    if (
      this.continuing &&
      this.continuing.task === this.activeTask &&
      this.continuing.pending === this.pendingAnswer &&
      (!id || id === this.activeTask?.id) &&
      (!options.interventionId || options.interventionId === this.activeTask?.intervention?.id)
    )
      return this.continuing.work;
    const entry = { task: this.activeTask, pending: this.pendingAnswer };
    entry.work = this.resumeTask(id, options).finally(() => {
      if (this.continuing === entry) this.continuing = null;
    });
    this.continuing = entry;
    return entry.work;
  },

  async resumeTask(id, { interventionId, automatic = false, update } = {}) {
    if (this.pendingAnswer?.confirmationId)
      throw Error(
        this.activeTask?.phoneNetworkRequest
          ? tr('host.firstConfirmWhether')
          : tr('host.respondInstallConfirmation'),
      );
    const task = this.activeTask;
    const expectedPending = this.pendingAnswer;
    const intervention = task?.intervention;
    const ownershipRevision = this.ownershipRevision || 0;
    const updateRevision = update?.coordination?.revision;
    const verify = () => {
      if (
        (id && task?.id !== id) ||
        this.activeTask !== task ||
        this.pendingAnswer !== expectedPending ||
        (this.ownershipRevision || 0) !== ownershipRevision ||
        (update &&
          (!task?.updates?.includes(update) ||
            update.coordination?.revision !== updateRevision ||
            update.coordination?.phase !== 'ready' ||
            update.status === 'canceled')) ||
        (interventionId &&
          (task?.intervention !== intervention ||
            intervention?.id !== interventionId ||
            intervention.status !== 'waiting')) ||
        (task && (task.status === 'stopping' || ended.has(task.status) || this.taskAbort?.signal.aborted))
      )
        throw new Error(tr('common.conversationHasMessage'));
    };
    verify();
    await this.remoteAccess.releaseControl();
    verify();
    await this.takingOver;
    await expectedPending?.phoneReady;
    await this.device.input.restoreAll();
    verify();
    const appHandoff =
      !automatic &&
      !!this.pendingAnswer?.device &&
      !['unlock', 'manual-request'].includes(this.pendingAnswer.reason);
    const serials = this.waitingForPhoneUnlock
      ? [this.waitingForPhoneUnlock]
      : this.activeTask?.devices?.deviceIds || [this.state.serial];
    for (const serial of serials) {
      if (this.device.input.issues.has(serial)) throw new Error(tr('common.switchBackUsual'));
      await this.previewUnlocks.get(serial)?.catch(() => {});
      verify();
      let status = await this.device.sleepDisplay(serial, { bestEffort: !appHandoff });
      if (task && status?.locked === true)
        status = await this.unlockPhone(serial, status, this.taskAbort?.signal);
      verify();
      if (serial === this.state.serial) this.deviceStatus = status;
      if (appHandoff && (status?.screenOff !== true || status.locked !== false))
        throw Error(tr('host.unlockPhoneConfirm'));
      if (this.activeTask && status?.locked === true) throw Error(tr('host.savePhonesScreen'));
    }
    await this.mirror.releaseInput();
    verify();
    const pending = this.pendingAnswer;
    const answersIntervention =
      (pending?.status === 'waiting_human' || pending?.reason === 'unlock') && !pending.answered;
    if (automatic && update) {
      // Return the accepted correction with the blocked tool itself. Sending a
      // separate inbox update after unpausing lets the worker re-read an old
      // goal first and ask for the very same intervention again.
      if (answersIntervention) {
        update.status = 'submitted';
        update.deliveryVia = 'intervention';
        update.interventionId = intervention?.id;
        await this.persist();
      } else await this.dispatchTaskUpdate(task, update, { clearDraft: false, resumeId: interventionId });
      verify();
    }
    this.manual = this.localManual = false;
    if (intervention?.status === 'waiting') {
      intervention.resolution = automatic ? 'automatic' : 'human';
      intervention.status = 'resolved';
      intervention.resolvedAt = now();
    }
    if (answersIntervention) {
      if (pending.device || automatic) {
        pending.answered = true;
        pending.resolve(
          automatic
            ? tr('host.automationResumed') +
                (update ? `\n\n${tr('host.latestUserInstruction')}\n${update.text}` : '')
            : true,
        );
      } else await this.answerTask(pending.taskId, tr('host.localUserHas'));
    }
    this.resumeGate?.resolve();
    this.resumeGate = null;
    if (this.activeTask) this.activeTask.status = pending && !pending.answered ? pending.status : 'running';
    else queueMicrotask(() => this.pump());
    this.changed();
    if (task) await this.persist();
  },
};
