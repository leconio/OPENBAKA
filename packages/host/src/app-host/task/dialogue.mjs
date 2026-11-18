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

export const dialogueMethods = {
  async steerTask({ id, text, contextId = null, requestId = randomUUID(), preserveDraft = false }) {
    const task = this.state.tasks.find((entry) => entry.id === id);
    const pendingConversation = task?.coordination && ['queued', 'waiting_device'].includes(task.status);
    if (
      !task ||
      (!pendingConversation &&
        (task !== this.activeTask ||
          ![
            'starting',
            'selecting_devices',
            'running',
            'waiting_human',
            'waiting_confirmation',
            'waiting_input',
            'waiting_device',
          ].includes(task.status) ||
          (task.status === 'running' &&
            task.acceptingUpdates === false &&
            !['preparing', 'starting'].includes(task.updatePhase)))) ||
      (!pendingConversation && this.taskAbort?.signal.aborted)
    )
      throw new Error(tr('host.taskCannotReceive'));
    if (typeof text !== 'string' || !text.trim()) throw new Error(tr('common.enterMessageBetween'));
    task.updates ||= [];
    const previous = task.updates.find((u) => u.requestId === requestId);
    if (previous) return previous;
    const screen = contextId ? this.getContext(contextId) : null;
    if (screen && (!task.model.vision || !task.devices.deviceIds.includes(screen.serial)))
      throw new Error(tr('host.attachmentsNeedImage'));
    const update = {
      id: randomUUID(),
      requestId,
      text: text.trim(),
      createdAt: now(),
      status: 'sending',
      contextScreen: screen,
      receipt: taskReceipt('steer'),
    };
    let coordinated = this.dialogue.prepare(task, update);
    if (!coordinated && (this.manual || task.status !== 'running' || task.acceptingUpdates !== true)) {
      coordinated = true;
      update.frontend = true;
      update.status = 'queued';
      update.coordination = { phase: 'ready', action: 'steer' };
    }
    task.updates.push(update);
    try {
      await this.persist();
    } catch (error) {
      task.updates = task.updates.filter((entry) => entry !== update);
      throw error;
    }
    this.channelMessages.noteAdmission();
    this.changed();
    void this.dialogue.respond(task, update);
    if (coordinated) {
      if (!preserveDraft) {
        this.state.draft = '';
        delete this.state.conversationDrafts?.[task.sessionId || task.id];
      }
      if (contextId) this.contexts.delete(contextId);
      return update;
    }
    const result = await this.dispatchTaskUpdate(task, update, { clearDraft: !preserveDraft });
    if (contextId) this.contexts.delete(contextId);
    return result;
  },

  notification(task, notification) {
    if (notification.params?.sessionId && notification.params.sessionId !== task.sessionId) return;
    const event = notification.params?.event;
    if (!event) return;
    const type = event.type || '';
    if (type === 'host/update-ready') this.channelMessages.schedule();
    if (type === 'host/reply-text') {
      if (this.activeTask === task && task.status === 'running') {
        this.replyPreview = event.data.text;
        this.changed();
      }
      return;
    }
    if (type === 'agent/inbox/spliced')
      for (const entry of event.data?.inserted || []) {
        const update = task.updates?.find((u) => u.messageId === entry.id);
        if (update) update.status = 'read';
      }
    if (type === 'assistant/message') {
      const content = event.data?.message?.content || event.message?.content || event.content || [];
      const text = Array.isArray(content)
        ? content
            .filter((p) => p.type === 'text')
            .map((p) => p.text)
            .join('')
        : '';
      if (text) {
        task.result = text;
        if (this.replyPreview === text) this.replyPreview = '';
      }
    }
    if (/error|failed/.test(type))
      this.log('dsh', `${type}: ${cleanError(event.error || event.message || type)}`);
    this.changed();
  },

  async waitForTaskUser(task, status, question, { confirmation, networkRequest, device, reason } = {}) {
    const signal = this.taskAbort.signal;
    signal.throwIfAborted();
    if (this.pendingAnswer) throw Error(tr('host.respondCurrentRequest'));
    const { promise, resolve, reject } = Promise.withResolvers();
    const pending = {
      taskId: task.id,
      status,
      resolve,
      reject,
      confirmationId: confirmation?.id || networkRequest?.id,
      device: status === 'waiting_human' || reason === 'unlock' ? device : undefined,
      reason,
    };
    const intervention = beginIntervention(task, { kind: status, question, device, reason });
    pending.interventionId = intervention.id;
    const abort = () => reject(Error(tr('host.taskStopped')));
    const wasManual = this.manual;
    const ownershipRevision = this.ownershipRevision;
    const settlingPhone = Promise.withResolvers();
    pending.phoneReady = settlingPhone.promise;
    this.pendingAnswer = pending;
    signal.addEventListener('abort', abort, { once: true });
    promise.catch(() => {});
    task.status = status;
    task.question = question;
    if (confirmation) task.appInstallConfirmation = confirmation;
    if (networkRequest) task.phoneNetworkRequest = networkRequest;
    if (status === 'waiting_confirmation' && device) task.confirmationDevice = device;
    if (status === 'waiting_human') {
      if (device) this.state.serial = device;
      this.manual = true;
      this.mobile.touch?.interrupt(task);
    }
    try {
      await this.persist();
      signal.throwIfAborted();
      this.changed();
      const current = () =>
        this.activeTask === task &&
        this.pendingAnswer === pending &&
        task.intervention === intervention &&
        intervention.status === 'waiting' &&
        !pending.answered &&
        !signal.aborted &&
        !this.closing;
      const remote =
        status === 'waiting_human' &&
        device &&
        reason !== 'unlock' &&
        task.source &&
        task.source !== 'desktop';
      if (remote) intervention.link = 'preparing';
      // Explain the wait before draining operations or starting a remote service.
      // Actual control remains gated until every dispatched input has settled.
      const notifying = this.notifyIntervention(
        task,
        intervention,
        remote
          ? `${chatActionRequest(task)}\n${tr('host.interventionPreparingLink')}`
          : chatActionRequest(task),
        { current, networkRequest },
      ).catch((error) => this.log('channels', error));
      await this.media.cancelCaptures(task);
      await this.dispatchedPhoneCall?.catch(() => {});
      if (status === 'waiting_human') {
        await this.mirror.releaseInput();
        await this.mobile.chain?.catch(() => {});
        await this.previewUnlocks.get(device)?.catch(() => {});
        await this.device.input.restoreAll();
      }
      await this.mobile.releaseAutomation();
      settlingPhone.resolve();
      if (status === 'waiting_human') {
        signal.throwIfAborted();
        await notifying;
        if (remote && current()) {
          const sending = this.sendInterventionLink(task, intervention, current).catch((error) => {
            this.log('remote', error);
            this.changed();
          });
          await Promise.race([sending, promise]);
        }
      }
      await notifying;
      const answer = await promise;
      signal.throwIfAborted();
      intervention.status = 'resolved';
      intervention.resolvedAt = now();
      return answer;
    } catch (error) {
      if (!signal.aborted && this.ownershipRevision === ownershipRevision) this.manual = wasManual;
      throw error;
    } finally {
      settlingPhone.resolve();
      if (intervention.status === 'waiting') {
        intervention.status = signal.aborted ? 'canceled' : 'failed';
        intervention.resolvedAt = now();
      }
      signal.removeEventListener('abort', abort);
      if (this.pendingAnswer === pending) this.pendingAnswer = null;
      if (confirmation) delete task.appInstallConfirmation;
      if (networkRequest) delete task.phoneNetworkRequest;
      if (status === 'waiting_confirmation' && device) delete task.confirmationDevice;
      if (this.activeTask === task && !signal.aborted) {
        if (!this.localManual || task.status !== 'waiting_human') task.status = 'running';
        task.question = null;
        this.changed();
      }
    }
  },

  async sendInterventionLink(task, intervention, current, { replace = false } = {}) {
    // Runtime-only ownership lives outside the persisted record.
    this.interventionLinks ||= new Map();
    if (this.interventionLinks.has(intervention.id)) return this.interventionLinks.get(intervention.id);
    const work = (async () => {
      try {
        if (!current()) return;
        intervention.link = 'preparing';
        await this.persist();
        this.changed();
        if (!current()) return;
        const result = await this.remoteAccess.openAndSend(task, intervention.device, intervention.question, {
          isCurrent: current,
          interventionId: intervention.id,
          replace,
        });
        if (current()) {
          intervention.link = 'sent';
          intervention.linkExpiresAt = result?.expiresAt || null;
          await this.persist();
          this.changed();
        }
      } catch {
        if (current()) await this.interventionLinkUnavailable(task, intervention.id, 'failed');
      }
    })().finally(() => this.interventionLinks.delete(intervention.id));
    this.interventionLinks.set(intervention.id, work);
    return work;
  },

  async notifyIntervention(
    task,
    intervention,
    text,
    { current, networkRequest, field = 'notification' } = {},
  ) {
    if (!task.source || task.source === 'desktop') return;
    let attempted = false;
    try {
      if (current && !current()) return;
      this.channels.assertActive(task);
      intervention[field] = 'sending';
      await this.persist();
      if (current && !current()) return;
      this.changed();
      const channel = this.channels.forTask(task);
      const signal = AbortSignal.any([this.taskAbort.signal, AbortSignal.timeout(8000)]);
      attempted = true;
      await abortableWait(
        () =>
          networkRequest && channel.sendChoices
            ? channel.sendChoices(task.route, text, networkChoices(networkRequest))
            : channel.sendText(task.route, text),
        signal,
      );
      intervention[field] = 'sent';
    } catch {
      // A missing provider acknowledgement is uncertain, not permission to
      // resend the same request and possibly notify the user twice.
      intervention[field] = attempted ? 'unknown' : 'failed';
      this.log('channels', tr('host.interventionDeliveryUnknown'));
    }
    await this.persist();
    this.changed();
  },

  async interventionLinkUnavailable(task, id, state) {
    const intervention = task.intervention;
    if (intervention?.id !== id || intervention.status !== 'waiting' || this.activeTask !== task) return;
    if (intervention.link === state && intervention.linkNotice) return;
    intervention.link = state;
    this.changed();
    await this.persist();
    await this.notifyIntervention(
      task,
      intervention,
      tr(state === 'expired' ? 'host.interventionLinkExpired' : 'host.interventionLinkFailed'),
      {
        field: 'linkNotice',
        current: () =>
          this.activeTask === task &&
          task.intervention === intervention &&
          intervention.status === 'waiting' &&
          !this.taskAbort?.signal.aborted,
      },
    );
  },
};
