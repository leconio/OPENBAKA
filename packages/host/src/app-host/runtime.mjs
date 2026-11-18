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
} from './context.mjs';

export const runtimeMethods = {
  selectedModel() {
    const model = this.state.models.find((m) => m.id === this.state.selectedModel);
    if (!model) throw new Error(tr('common.configureModelFirst'));
    return model;
  },

  async startServices({ prewarm = false, model: taskModel, sessionId: taskSessionId, signal } = {}) {
    const epoch = this.serviceEpoch;
    if (this.stoppingServices) await this.stoppingServices;
    signal?.throwIfAborted();
    if (prewarm && (!this.servicesWanted || this.closing)) return this.snapshot();
    if (!prewarm) this.servicesWanted = true;
    // A manual start during a task also belongs to that task's frozen model.
    const model = taskModel || this.activeTask?.model;
    const sessionId = taskSessionId || this.activeTask?.sessionId;
    if (this.starting) {
      if (
        (!model || isDeepStrictEqual(model, this.startingModel)) &&
        (!sessionId || !this.startingSessionId || sessionId === this.startingSessionId)
      )
        return this.starting;
      // A different model may be prewarming already. Settle its ownership
      // before activating this task; failure of that default is not our failure.
      await this.starting.catch(() => {});
      signal?.throwIfAborted();
      if (epoch !== this.serviceEpoch || this.closing) return this.snapshot();
      return this.startServices({ prewarm, model, sessionId, signal });
    }
    this.starting = (async () => {
      this.service = { status: 'starting', error: null };
      this.changed();
      try {
        this.startingModel = model || this.selectedModel();
        this.startingSessionId = sessionId;
        await this.mobile.start();
        signal?.throwIfAborted();
        this.runtime ||= new DshRuntime({
          root: this.root,
          dataDir: this.dataDir,
          gateUrl: this.gateUrl,
          gateToken: this.gateToken,
          log: (...args) => this.log(...args),
          onModelTiming: (timing, task) => recordModelTiming(task, timing),
          readScreenshot: (screen) => this.readScreenshot(screen),
          storeEdition: this.dataSharing.required,
          beforeModelRequest: (model) =>
            this.dataSharing.assert(
              model,
              this.runtime?.currentTask?.decisionModel || this.state.decisionModel,
            ),
          readMemory: async (task) => {
            try {
              return await this.memory.prompt(memoryScope(task, this.state), task.prompt);
            } catch (error) {
              this.log('memory', error);
              return '\n\n[Persistent memory unavailable]\nContinue using the current task only. Do not claim to recall or save past experience without a successful memory tool result.';
            }
          },
          readAppExperience: async (task) => {
            try {
              if (
                task.scheduled ||
                task.apk ||
                task.contextScreen ||
                task.attachments?.length ||
                task.skillContext?.mode === 'selected'
              )
                return [];
              const binding = this.appExperience.binding(task, this.state);
              const candidates = await this.appExperience.candidates(binding.scope, task.prompt);
              return this.appExperience.sameBinding(binding, this.appExperience.binding(task, this.state))
                ? candidates
                : [];
            } catch {
              return [];
            }
          },
        });
        const profiles = model
          ? new ModelProfiles({
              vault: this.vault,
              read: () => [model],
              storeEdition: this.dataSharing.required,
            })
          : this.modelProfiles;
        const resolved = await profiles.resolve({ id: this.startingModel.id });
        signal?.throwIfAborted();
        await this.runtime.start(resolved.model, resolved.key, resolved.headers, { sessionId });
        this.service = { status: 'ready', error: null };
        this.log('runtime', tr('host.dshMobileMcp'));
      } catch (error) {
        this.service = { status: 'failed', error: cleanError(error) };
        this.log('runtime', error);
        throw error;
      } finally {
        this.changed();
      }
      return this.snapshot();
    })().finally(() => {
      this.starting = null;
      this.startingModel = null;
      this.startingSessionId = null;
    });
    return this.starting;
  },

  stopServices() {
    this.stoppingServices ||= this.finishStoppingServices().finally(() => {
      this.stoppingServices = null;
    });
    return this.stoppingServices;
  },

  async finishStoppingServices() {
    this.servicesWanted = false;
    this.serviceEpoch++;
    clearTimeout(this.prewarmTimer);
    const settled = this.activeTask
      ? new Promise((resolve) => this.once('taskEnded', resolve))
      : Promise.resolve();
    for (const task of this.state.tasks.filter((t) => !ended.has(t.status))) await this.stopTask(task.id);
    let settleTimer;
    await Promise.race([
      settled,
      new Promise((resolve) => {
        settleTimer = setTimeout(resolve, 12000);
        settleTimer.unref?.();
      }),
    ]);
    clearTimeout(settleTimer);
    await this.starting?.catch(() => {});
    await this.takingOver?.catch(() => {});
    await this.runtime?.close().catch((e) => this.log('runtime', e));
    await this.phoneChain?.catch(() => {});
    await this.imageMirror.stop();
    await this.imageReader.close();
    await this.mobile.chain?.catch(() => {});
    await this.device.input.restoreAll();
    await this.mobile.close().catch((e) => this.log('mobile', e));
    await this.device.stopControl();
    this.service = { status: 'stopped', error: null };
    this.changed();
    return this.snapshot();
  },

  scheduleRuntimePrewarm(delayMs = 150) {
    clearTimeout(this.prewarmTimer);
    if (
      !this.servicesWanted ||
      this.closing ||
      this.activeTask ||
      this.cancelingTask ||
      this.manual ||
      this.runtime?.state === 'ready' ||
      process.env.KAKA_RUNTIME_PREWARM === '0'
    )
      return;
    const epoch = this.serviceEpoch;
    this.prewarmTimer = setTimeout(() => {
      if (
        epoch !== this.serviceEpoch ||
        !this.servicesWanted ||
        this.closing ||
        this.activeTask ||
        this.cancelingTask ||
        this.manual
      )
        return;
      const started = performance.now();
      this.prewarming = this.startServices({ prewarm: true })
        .then(() => {
          this.runtimeWarmup = {
            ok: this.runtime?.state === 'ready',
            durationMs: Math.round(performance.now() - started),
          };
        })
        .catch(() => {
          this.runtimeWarmup = { ok: false, durationMs: Math.round(performance.now() - started) };
        })
        .finally(() => {
          this.prewarming = null;
        });
    }, delayMs);
    this.prewarmTimer.unref?.();
  },

  async refreshDevices({ ifChanged = false } = {}) {
    const devices = await this.device.list();
    await this.phoneNetwork.reconcile(devices);
    if (this.waitingForPhoneUnlock) void this.resumePhoneUnlock(this.waitingForPhoneUnlock).catch(() => {});
    if (ifChanged && !this.deviceArrival && isDeepStrictEqual(devices, this.devices)) return this.devices;
    this.devices = devices;
    const serial = this.state.serial;
    const status = devices.some((device) => device.serial === serial && device.state === 'device')
      ? await this.device.status(serial).catch(() => ({}))
      : {};
    if (this.state.serial === serial) this.deviceStatus = status;
    const candidates = availablePhones(this.devices, this.state.settings);
    if (candidates.length && this.deviceArrival && this.deviceArrival.task === this.activeTask) {
      this.activeTask.availableDevices = candidates;
      this.rememberTaskPhones(
        this.activeTask,
        candidates.map((phone) => phone.id),
      );
      this.deviceArrival.resolve();
    }
    for (const task of this.state.tasks.filter(
      (t) =>
        t !== this.activeTask && ['queued', 'waiting_device'].includes(t.status) && t.routingMode === 'auto',
    )) {
      task.availableDevices = candidates;
      this.rememberTaskPhones(
        task,
        candidates.map((phone) => phone.id),
      );
      if (candidates.length && task.status === 'waiting_device') {
        task.status = 'queued';
        task.question = null;
      }
    }
    this.changed();
    if (candidates.length && this.state.tasks.some((t) => t.status === 'queued'))
      queueMicrotask(() => this.pump());
    return this.devices;
  },

  rememberTaskPhones(task, ids) {
    this.taskPhoneIdentities.set(
      task,
      new Map(
        ids.flatMap((serial) => {
          const identity = this.devices.find((phone) => phone.serial === serial)?.identity;
          return identity ? [[serial, identity]] : [];
        }),
      ),
    );
  },

  assertTaskPhoneIdentity(task, serial, identity) {
    const expected = this.taskPhoneIdentities.get(task)?.get(serial);
    if (
      expected &&
      (identity === undefined
        ? this.devices.find((phone) => phone.serial === serial && phone.state === 'device')?.identity
        : identity) !== expected
    )
      throw Error(tr('host.deviceIdentityChanged'));
  },

  async choosePhones(task, ids, reason) {
    const chosen = validatePhoneChoice(task, ids, this.devices, this.state.settings);
    for (const serial of chosen) this.assertTaskPhoneIdentity(task, serial);
    if (task.targetState === 'selected') {
      if (
        chosen.length !== task.devices.deviceIds.length ||
        chosen.some((id) => !task.devices.deviceIds.includes(id))
      )
        throw new Error(tr('host.taskPhonesAlready'));
      return {
        content: [{ type: 'text', text: JSON.stringify({ selected: chosen, reason: task.targetReason }) }],
      };
    }
    this.rememberTaskPhones(task, chosen);
    task.devices = { deviceIds: chosen, defaultDeviceId: chosen[0] };
    task.serial = chosen[0];
    task.targetState = 'selected';
    task.targetReason = String(reason || tr('host.matchAvailablePhones')).slice(0, 240);
    this.state.serial = chosen[0];
    const session = this.state.sessions?.find((s) => s.id === task.sessionId);
    if (session) {
      session.deviceIds = [...new Set([...session.deviceIds, ...chosen])];
      session.lastDeviceIds = chosen;
    }
    task.steps.push({
      time: now(),
      name: 'select_phones',
      device: chosen.join(', '),
      status: 'completed',
      summary: task.targetReason,
    });
    this.changed();
    await this.persist();
    return {
      content: [{ type: 'text', text: JSON.stringify({ selected: chosen, reason: task.targetReason }) }],
    };
  },

  async testModel(input) {
    input = input || { id: this.state.selectedModel };
    const result = await this.modelProfiles.probe(input);
    const checkToken = randomUUID(),
      at = now();
    this.modelChecks.set(checkToken, {
      fingerprint: result.fingerprint,
      at,
      verified: result.verified === true,
    });
    while (this.modelChecks.size > 20) this.modelChecks.delete(this.modelChecks.keys().next().value);
    const { fingerprint, ...visible } = result;
    return { ...visible, checkToken, checkedAt: at };
  },

  async saveModel(input) {
    if (!input.name?.trim()) throw Error(tr('host.enterProfileName'));
    const resolved = await this.modelProfiles.resolve(input),
      value = await this.modelProfiles.store(input, resolved);
    const check = this.modelChecks.get(input.checkToken);
    if (
      check &&
      check.verified === true &&
      Date.now() - Date.parse(check.at) < 600000 &&
      check.fingerprint === modelFingerprint(resolved)
    )
      value.lastCheck = { at: check.at };
    else if (
      resolved.previous?.lastCheck?.at &&
      modelFingerprint(await this.modelProfiles.resolve({ id: resolved.previous.id })) ===
        modelFingerprint(resolved)
    )
      value.lastCheck = { at: resolved.previous.lastCheck.at };
    const previousModels = this.state.models,
      previousSelected = this.state.selectedModel;
    this.state.models = resolved.previous
      ? this.state.models.map((model) => (model.id === value.id ? value : model))
      : [...this.state.models, value];
    if (!this.state.selectedModel || input.makeDefault) this.state.selectedModel = value.id;
    try {
      await this.persist();
    } catch (error) {
      this.state.models = previousModels;
      this.state.selectedModel = previousSelected;
      throw error;
    }
    this.changed();
    return this.snapshot();
  },

  phoneNetworkOperation(operation, serials) {
    const bound = this.activeTask?.devices?.deviceIds || [this.activeTask?.serial];
    // Manual takeover already settled Agent input. That queue may be waiting
    // for the same user to finish, so manual work must not wait on it.
    if (this.manual || (this.activeTask && serials?.every((serial) => !bound.includes(serial))))
      return operation();
    const result = (this.phoneChain || Promise.resolve()).catch(() => {}).then(operation);
    this.phoneChain = result.catch(() => {});
    return result;
  },
};
