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

export const queueMethods = {
  async enqueue(
    {
      prompt,
      requestId,
      source = 'desktop',
      channelId = null,
      conversationId = null,
      route = null,
      sessionId = null,
      contextId = null,
      skillSelection = null,
      attachments = [],
      apkId = null,
      scheduleRun = null,
      signal = null,
      preserveDraft = false,
      receipt = null,
      forceExecution = false,
      inputPreparation = null,
    },
    { acceptedContinuation = false } = {},
  ) {
    signal?.throwIfAborted();
    if (source !== 'desktop') {
      channelId ||= source === 'wechat' ? 'wechat-clawbot' : source;
      if (channelId !== (source === 'wechat' ? 'wechat-clawbot' : source))
        throw new Error(tr('host.invalidChannelTask'));
      this.channels.assertActive({ source, channelId, origin: { conversationId } });
      if (source === 'wechat') await this.wechat.openRoute(route);
      if (source !== 'wechat') {
        const adapter = this.channels.get(channelId);
        if (!route || route.accountId !== adapter.record.accountId || route.conversationId !== conversationId)
          throw new Error(tr('host.invalidChannelTask'));
      }
    } else if (channelId || conversationId || route) throw new Error(tr('host.invalidChannelTask'));
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error(tr('common.enterMessageBetween'));
    if (requestId !== undefined) {
      if (typeof requestId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId))
        throw new Error(tr('common.invalidAction'));
      if (this.savingSubmissions.has(requestId)) throw new Error(tr('common.sending'));
      const previous = this.state.tasks.find((task) => task.id === requestId);
      if (previous) {
        if (
          previous.source !== source ||
          previous.prompt !== prompt.trim() ||
          (previous.apk?.id || null) !== (apkId || null) ||
          (sessionId && previous.sessionId !== sessionId)
        )
          throw new Error(tr('common.invalidAction'));
        return publicTask(previous);
      }
    }
    if (this.stoppingServices || this.closing) throw new Error(tr('common.serviceStoppingTry'));
    if (this.queueNeedsReview) throw new Error(tr('common.saveConversationCheck'));
    if (!isScriptSchedule(scheduleRun?.item))
      this.dataSharing.assert(this.selectedModel(), this.state.decisionModel);
    const schedule = scheduleRun?.item;
    const idleControlRevision =
      source === 'desktop' && !schedule && !acceptedContinuation && !this.activeTask && this.manual
        ? this.ownershipRevision || 0
        : null;
    const candidates = availablePhones(this.devices, this.state.settings).filter(
      (phone) => !scheduleRun || phone.id === scheduleRun.deviceId,
    );
    if (schedule && !isLocalSchedule(schedule) && !candidates.length)
      throw Error(tr('host.connectPhoneBound'));
    const defaultSerial = scheduleRun?.deviceId || null;
    const deviceIds = defaultSerial ? [defaultSerial] : [];
    const contextScreen = isScriptSchedule(schedule)
      ? null
      : schedule?.execution?.contextScreen
        ? structuredClone(schedule.execution.contextScreen)
        : contextId
          ? this.getContext(contextId)
          : null;
    if (contextScreen && !this.selectedModel().vision) throw new Error(tr('host.imageInputEnabled'));
    if (contextScreen && !schedule && !candidates.some((d) => d.id === contextScreen.serial))
      throw new Error(tr('host.attachedScreensPhone'));
    const sid = sessionId || randomUUID();
    const draftId = sessionId || '';
    const skillContext = schedule?.execution?.skillContext
      ? structuredClone(schedule.execution.skillContext)
      : this.skills.bind(
          skillSelection || (source === 'desktop' ? this.state.draftSkill : null) || { mode: 'auto' },
        );
    if (apkId && (source !== 'desktop' || apkId !== this.appSetup.selection(draftId)?.id))
      throw Error(tr('host.chooseApkEnable'));
    let session = this.state.sessions.find((s) => s.id === sid);
    const newSession = !session;
    if (!session) {
      session = { id: sid, deviceIds: [...deviceIds], createdAt: now() };
      this.state.sessions.push(session);
    } else session.deviceIds = [...new Set([...session.deviceIds, ...deviceIds])];
    const previous = this.state.tasks.find((task) => (task.sessionId || task.id) === sid);
    session.title ||=
      schedule?.title ||
      conversationTurns(this.state.tasks, previous)[0]?.title ||
      prompt.trim().slice(0, 50);
    if (schedule) session.lastDeviceIds = deviceIds;
    const task = {
      id: requestId || randomUUID(),
      sessionId: sid,
      devices: { deviceIds, defaultDeviceId: defaultSerial },
      channelId,
      origin: {
        kind: source === 'desktop' ? 'desktop' : 'channel',
        ...(source !== 'desktop'
          ? {
              accountId:
                route?.accountId ||
                (source === 'wechat'
                  ? this.state.wechat.accountId
                  : this.channels.get(channelId).record.accountId),
            }
          : {}),
        ...(channelId ? { channelId, ...(conversationId ? { conversationId } : {}) } : {}),
      },
      prompt: prompt.trim(),
      receipt:
        receipt ||
        taskReceipt(
          this.activeTask ||
            this.queuePaused ||
            this.manual ||
            this.state.tasks.some((entry) => ['queued', 'waiting_device'].includes(entry.status))
            ? 'queued'
            : 'new',
        ),
      attachments,
      ...(inputPreparation ? { inputPreparation } : {}),
      outputFiles: [],
      mediaFiles: [],
      skillContext,
      skillsUsed: [],
      title: session.title,
      source,
      route: route ? await this.vault.seal(JSON.stringify(route)) : null,
      serial: defaultSerial,
      routingMode: schedule ? 'fixed' : 'auto',
      availableDevices: candidates,
      targetState: schedule ? 'selected' : 'pending',
      contextScreen,
      updates: [],
      modelId: isScriptSchedule(schedule) ? null : this.state.selectedModel,
      model: isScriptSchedule(schedule) ? null : structuredClone(this.selectedModel()),
      decisionModel: structuredClone(this.state.decisionModel || decisionDefaults()),
      status: 'queued',
      createdAt: now(),
      actionCount: 0,
      steps: [],
      screenshots: [],
      result: '',
      error: null,
      archived: false,
      delivery: source === 'desktop' ? null : 'pending',
      ...(schedule
        ? {
            scheduled: {
              scheduleId: schedule.id,
              ...(isLocalSchedule(schedule)
                ? { target: 'local', script: structuredClone(schedule.script) }
                : {}),
              ...(schedule.kind ? { kind: schedule.kind } : {}),
              identity: schedule.identity,
              packageName: schedule.packageName,
              app: schedule.app,
              timeZone: schedule.timeZone,
              trigger: scheduleRun.occurrence?.trigger ?? null,
              deviceName: isLocalSchedule(schedule) ? tr('common.localWorkspace') : candidates[0].name,
              at: scheduleRun.occurrence?.at ?? null,
              end: scheduleRun.occurrence?.end ?? null,
            },
          }
        : {}),
    };
    if (channelId) {
      this.channels.assertActive(task);
      if (source !== 'wechat' && route.accountId !== this.channels.get(channelId).record.accountId)
        throw new Error(tr('host.invalidChannelTask'));
    }
    signal?.throwIfAborted();
    if (this.stoppingServices || this.closing) throw new Error(tr('common.serviceStoppingTry'));
    const savedDraft = this.state.conversationDrafts?.[draftId];
    const legacyDraft = this.state.draft;
    const legacySkill = this.state.draftSkill;
    if (apkId) this.appSetup.claim(task, apkId, draftId);
    if (!acceptedContinuation)
      this.dialogue.prepare(task, null, { force: forceExecution ? 'execute' : undefined });
    this.savingSubmissions.add(task.id);
    this.rememberTaskPhones(
      task,
      candidates.map((phone) => phone.id),
    );
    this.state.tasks.unshift(task);
    if (source === 'desktop' && !schedule && !preserveDraft) {
      this.state.draft = '';
      this.state.draftSkill = { mode: 'auto' };
      delete this.state.conversationDrafts?.[draftId];
    }
    const undoSchedule = scheduleRun && this.schedules.reserve(scheduleRun);
    try {
      await this.persist();
    } catch (error) {
      undoSchedule?.();
      if (apkId) this.appSetup.restoreClaim(task, draftId);
      this.state.tasks = this.state.tasks.filter((item) => item !== task);
      if (newSession && !this.state.tasks.some((item) => item.sessionId === sid))
        this.state.sessions = this.state.sessions.filter((item) => item !== session);
      if (source === 'desktop' && !schedule && !preserveDraft) {
        if (savedDraft) (this.state.conversationDrafts ||= {})[draftId] ??= savedDraft;
        if (!this.state.draft) {
          this.state.draft = legacyDraft;
          this.state.draftSkill = legacySkill;
        }
      }
      throw error;
    } finally {
      this.savingSubmissions.delete(task.id);
    }
    if (contextId) this.contexts.delete(contextId);
    if (!acceptedContinuation) this.channelMessages.noteAdmission();
    if (idleControlRevision !== null) this.idleControlSubmissions.set(task, idleControlRevision);
    if (!task.coordination) await this.returnIdleControlFor(task);
    this.changed();
    this.pump();
    if (!acceptedContinuation) void this.dialogue.respond(task);
    return publicTask(task);
  },

  async pump() {
    if (
      this.activeTask ||
      this.queuedMessages.busy ||
      this.manual ||
      this.manualPhoneCalls ||
      this.takingOver ||
      this.queuePaused ||
      this.stoppingServices ||
      this.closing
    )
      return;
    const task = [...this.state.tasks]
      .reverse()
      .find(
        (t) =>
          ['queued', 'waiting_device'].includes(t.status) && !t.queueEditing && !this.dialogue.blocked(t),
      );
    if (!task || this.savingSubmissions.has(task.id)) return;
    this.activeTask = task;
    this.appExperience.begin(task, this.ownershipRevision || 0, this.appExperience.binding(task, this.state));
    this.replyPreview = '';
    this.taskAbort = new AbortController();
    this.preparedPhones = new Set();
    task.status = 'starting';
    task.updatePhase = 'preparing';
    task.startedAt = now();
    const preparingAt = performance.now();
    const releasePhone = () =>
      Promise.resolve(this.phoneChain)
        .catch(() => {})
        .then(() => this.mobile.releaseAutomation())
        .catch((error) => this.log('mobile', error));
    this.changed();
    try {
      if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
      if (task.scheduled) await this.schedules.prepare(task, this.taskAbort.signal);
      if (isScriptSchedule(task.scheduled)) {
        task.status = 'running';
        recordTiming(task, 'taskPreparation', performance.now() - preparingAt);
        const reply = await this.agentCall('node_run', task.scheduled.script);
        const result = JSON.parse(reply.content[0].text);
        task.scriptResult = result;
        task.status = scriptSucceeded(result) ? 'completed' : 'failed';
        task.error = scriptSucceeded(result)
          ? null
          : result.timedOut
            ? tr('host.scriptTimedStopped')
            : tr('host.scriptFailedCheck');
        task.result = [task.error || tr('host.scriptCompletedSuccessfully'), result.stdout, result.stderr]
          .filter(Boolean)
          .join('\n');
        return;
      }
      this.dataSharing.assert(task.model, task.decisionModel);
      await this.startServices({ model: task.model, signal: this.taskAbort.signal });
      this.taskAbort.signal.throwIfAborted();
      if (task.routingMode === 'auto') {
        task.status = 'selecting_devices';
        this.changed();
        if (task.availableDevices.length === 1)
          await this.choosePhones(task, [task.availableDevices[0].id], tr('host.availablePhoneMatched'));
      }
      if (this.taskAbort.signal.aborted) throw new Error(tr('host.taskStopped'));
      task.status = 'running';
      task.acceptingUpdates = false;
      recordTiming(task, 'taskPreparation', performance.now() - preparingAt);
      this.changed();
      const result = await this.runtime.run(task, (n) => this.notification(task, n));
      task.result = result.finalResponse || task.result;
      const reason = result.events?.findLast((e) => e.type === 'turn/end')?.data?.reason;
      if (reason?.kind === 'completed' && result.finalResponse && !this.taskAbort.signal.aborted) {
        task.acceptingUpdates = false;
        this.changed();
        await this.phoneChain?.catch(() => {});
        if (!task.executionFailure) await this.finishAppExperience(task);
        await releasePhone();
        await this.rememberTask(task, result);
      }
      if (task.executionFailure) {
        task.status = 'failed';
        task.error = task.result = task.executionFailure;
      } else if (task.status === 'stopping' || this.taskAbort.signal.aborted) task.status = 'canceled';
      else if (reason?.kind === 'error') {
        task.status = 'failed';
        task.error = cleanError(reason.error?.message || reason.error || tr('host.modelRequestFailed'));
        this.log('model', task.error);
      } else if (reason?.kind === 'max-tokens') {
        task.status = 'failed';
        task.error = tr('host.modelReachedOutput');
      } else if (reason?.kind === 'aborted') {
        task.status = 'failed';
        task.error = tr('host.modelRunInterrupted');
      } else task.status = result.finalResponse ? 'completed' : 'failed';
      if (!result.finalResponse && task.status === 'failed') task.error ||= tr('host.runEndedWithout');
    } catch (error) {
      task.status = task.executionFailure ? 'failed' : this.taskAbort.signal.aborted ? 'canceled' : 'failed';
      if (task.executionFailure) task.error = task.result = task.executionFailure;
      task.error ||= cleanError(error);
      this.log('task', error);
    } finally {
      if (['canceled', 'interrupted'].includes(task.status)) this.dialogue.cancel(task);
      this.memoryLearning.clear(task);
      this.appExperience.clear(task);
      // A runtime/turn failure can outlive its already-dispatched MCP call.
      // Stop that task's Node tools before publishing a terminal outcome.
      if (task.status === 'failed') this.taskAbort.abort();
      const terminalStatus = task.status;
      if (this.taskAbort.signal.aborted) {
        task.status = 'stopping';
        this.changed();
      }
      const releaseAutomation = releasePhone();
      await this.workspace.chain.catch(() => {});
      await this.media.closeTask(task).catch((error) => {
        task.error ||= cleanError(error);
        if (task.status === 'completed') task.status = 'failed';
      });
      await releaseAutomation;
      if (this.taskAbort.signal.aborted) {
        await this.cancelingTask?.catch(() => {});
        task.status = terminalStatus;
      }
      task.endedAt = now();
      this.images.compact(task);
      if (task.status === 'canceled' && this.replyPreview.trim()) task.result = this.replyPreview;
      this.replyPreview = '';
      if (task.performance)
        task.performance.elapsedMs = Date.parse(task.endedAt) - Date.parse(task.startedAt);
      await this.channelMessages.finish(task).catch((error) => this.log('channels', error));
      task.question = null;
      this.pendingAnswer = null;
      this.resumeGate = null;
      if (this.remoteAccess.controlled?.task === task) await this.remoteAccess.releaseControl();
      this.manual = this.localManual;
      this.preparedPhones = null;
      await this.imageMirror.stop();
      this.imageReader.forget();
      this.imageActionAt?.clear();
      delete task.waitingForUnlock;
      const saved = await this.checkpointQueue();
      this.schedules.notePhoneActions(task);
      this.activeTask = null;
      await this.appSetup.release(task).catch((error) => this.log('install', error));
      this.changed();
      if (saved && task.scheduled) this.schedules.notify(task);
      this.dialogue.backgroundEnded(task, { persisted: saved });
      this.emit('taskEnded', publicTask(task));
      this.scheduleRuntimePrewarm();
      if (!this.queuePaused) queueMicrotask(() => this.pump());
    }
  },

  async checkpointQueue() {
    try {
      await this.persist();
      return true;
    } catch (error) {
      this.queuePaused = true;
      this.queueNeedsReview = true;
      this.service = { status: 'failed', error: tr('common.saveConversationCheck') };
      this.log('storage', error);
      return false;
    }
  },

  async dispatchTaskUpdate(task, update, { clearDraft = true, resumeId } = {}) {
    let attempted = false;
    try {
      update.status = 'sending';
      await this.persist();
      const pausedResume = resumeId && resumableIntervention(task, this) === resumeId;
      if (
        this.activeTask !== task ||
        (!pausedResume && (task.status !== 'running' || task.acceptingUpdates === false || this.manual)) ||
        this.taskAbort?.signal.aborted
      )
        throw Object.assign(new Error('Task is not accepting updates'), { code: 'TASK_FINISHING' });
      attempted = true;
      const receipt = await this.runtime.steer(
        task,
        update.text,
        update.contextScreen,
        update.attachments,
        update.conversationHandoff,
      );
      update.messageId = receipt.messageId;
      update.status = receipt.read ? 'read' : 'submitted';
      if (clearDraft) {
        this.state.draft = '';
        if (this.state.conversationDrafts) delete this.state.conversationDrafts[task.sessionId || task.id];
      }
      this.changed();
      await this.persist();
      return update;
    } catch (error) {
      const code = error.code || (!attempted ? 'UPDATE_NOT_SUBMITTED' : undefined);
      update.status = ['TASK_FINISHING', 'UPDATE_NOT_SUBMITTED'].includes(code)
        ? update.channel
          ? this.taskAbort?.signal.aborted || ['stopping', 'canceled'].includes(task.status)
            ? 'canceled'
            : 'queued'
          : 'rejected'
        : 'unknown';
      this.changed();
      await this.persist();
      throw Object.assign(
        new Error(
          ['TASK_FINISHING', 'UPDATE_NOT_SUBMITTED'].includes(code)
            ? tr('host.taskFinishingUpdate')
            : tr('common.updateSubmissionUnconfirmed'),
        ),
        { code },
      );
    }
  },

  routeConversationWork(task, update) {
    if (this.dialogue.isPublishing(update || task)) return;
    const action = (update || task).coordination?.action;
    if (update && action === 'send_link') {
      const intervention = task.intervention;
      const current = () => resumableIntervention(task, this) === update.coordination.resumeId;
      if (current())
        void this.sendInterventionLink(task, intervention, current).catch((error) =>
          this.log('remote', error),
        );
      return;
    }
    if (update && action === 'resume') {
      const resumeId = update.coordination.resumeId;
      void this.continueTask(task.id, { interventionId: resumeId, automatic: true, update })
        .then(() => {
          if (update.status === 'queued' && update.coordination.action === 'resume') {
            update.coordination.action = 'steer';
            this.changed();
            this.channelMessages.schedule();
          }
        })
        .catch(async (error) => {
          this.log('conversation', error);
          if (
            this.activeTask === task &&
            task.intervention?.id === resumeId &&
            task.intervention.status === 'waiting' &&
            !this.taskAbort?.signal.aborted
          ) {
            task.intervention.resume = 'failed';
            await this.notifyIntervention(task, task.intervention, tr('host.interventionResumeFailed'), {
              field: 'resumeNotice',
              current: () => resumableIntervention(task, this) === resumeId,
            });
          }
        })
        .catch((error) => this.log('conversation', error));
      return;
    }
    if (update && action === 'steer') {
      if (ended.has(task.status))
        void this.channelMessages.finish(task).catch((error) => this.log('conversation', error));
      else this.channelMessages.schedule();
    }
    if (['queued', 'waiting_device'].includes(task.status) && (!update ? action === 'execute' : true)) {
      void (async () => {
        await this.returnIdleControlFor(task);
        this.changed();
        await this.pump();
      })().catch((error) => this.log('conversation', error));
    }
  },

  async applyConversationDecision(task, update, decision, check) {
    check();
    const owner = update || task;
    if (owner.coordination?.phase !== 'pending') throw Error('Conversation message was already settled');
    if (
      !(update ? ['answer', 'steer', 'resume', 'send_link'] : ['answer', 'execute']).includes(
        decision.action,
      ) ||
      (['resume', 'send_link'].includes(decision.action) &&
        (!decision.resumeId || resumableIntervention(task, this) !== decision.resumeId)) ||
      (decision.action === 'send_link' && (task.source === 'desktop' || !task.intervention?.device)) ||
      (owner.coordination.force && decision.action !== owner.coordination.force) ||
      (decision.action === 'answer' &&
        (inputPending(owner) || owner.attachments?.length || owner.contextScreen || (!update && task.apk)))
    )
      throw Error('Conversation action is not allowed for this accepted message');
    const prior = {
      coordination: owner.coordination,
      status: owner.status,
      result: task.result,
      endedAt: task.endedAt,
      executionMode: task.executionMode,
      hidden: task.receipt?.hidden,
      conversationHandoff: owner.conversationHandoff,
    };
    const next = {
      ...owner.coordination,
      phase: 'ready',
      action: decision.action,
      ...(['resume', 'send_link'].includes(decision.action) ? { resumeId: decision.resumeId } : {}),
      ...(!update && decision.action === 'execute' && decision.appExperienceId
        ? { appExperienceId: decision.appExperienceId }
        : {}),
      ...(decision.fallback ? { fallback: true } : {}),
    };
    owner.coordination = next;
    if (['execute', 'steer', 'resume'].includes(decision.action))
      owner.conversationHandoff = decision.fallback
        ? { ...conversationHandoff(task, update, this), delegatedUnclassified: true }
        : conversationHandoff(task, update, this);
    if (update) {
      update.status = ['answer', 'send_link'].includes(decision.action) ? 'responded' : 'queued';
    } else if (decision.action === 'answer') {
      task.status = 'completed';
      task.endedAt = now();
      task.executionMode = 'conversation';
      task.result = decision.text || '';
      task.receipt.hidden = true;
    }
    try {
      await this.persist();
    } catch (error) {
      if (owner.coordination === next && !['stopping', 'canceled', 'interrupted'].includes(task.status)) {
        owner.coordination = prior.coordination;
        owner.conversationHandoff = prior.conversationHandoff;
        owner.status = prior.status;
        task.result = prior.result;
        task.endedAt = prior.endedAt;
        task.executionMode = prior.executionMode;
        if (task.receipt) task.receipt.hidden = prior.hidden;
      }
      this.queuePaused = true;
      this.queueNeedsReview = true;
      this.service = { status: 'failed', error: tr('common.saveConversationCheck') };
      error.code = 'CONVERSATION_PERSIST_FAILED';
      throw error;
    }
    check();
    this.changed();
  },
};
