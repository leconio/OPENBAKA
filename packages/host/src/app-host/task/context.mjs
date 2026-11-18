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

export const contextMethods = {
  async returnIdleControlFor(task) {
    const revision = this.idleControlSubmissions.get(task);
    if (revision === undefined) return;
    this.idleControlSubmissions.delete(task);
    // Only a desktop task submitted under this idle owner can return control.
    const current = () =>
      this.manual &&
      !this.activeTask &&
      !this.closing &&
      (this.ownershipRevision || 0) === revision &&
      this.state.tasks.includes(task) &&
      !ended.has(task.status);
    if (!current()) return;
    await this.takingOver;
    if (!current()) return;
    await this.mirror.releaseInput();
    if (current()) this.manual = this.localManual = false;
  },

  getContext(id) {
    const screen = this.contexts.get(id);
    if (!screen || Date.now() - Date.parse(screen.capturedAt) > 300000) {
      this.contexts.delete(id);
      throw new Error(tr('common.screenExpiredCapture'));
    }
    return screen;
  },

  async captureContext(viewedSerial) {
    const candidates = availablePhones(this.devices, this.state.settings),
      serial = viewedSerial || this.state.serial || (candidates.length === 1 ? candidates[0].id : null);
    if (!serial) throw new Error(tr('host.choosePhonePreview'));
    if (!candidates.some((d) => d.id === serial)) throw new Error(tr('host.phoneOfflinePaused'));
    if (this.activeTask && !this.activeTask.devices?.deviceIds?.includes(serial))
      throw new Error(tr('host.phoneAssignedCurrent'));
    const status = await this.device.status(serial, { lightweight: true });
    if (status.locked === true) throw new Error(tr('host.unlockPhoneFirst'));
    if (status.locked === null) throw new Error(tr('common.cantAttachScreen'));
    const screen = await this.device.screenshot(serial);
    const id = randomUUID();
    this.contexts.set(id, screen);
    while (this.contexts.size > 4) this.contexts.delete(this.contexts.keys().next().value);
    this.changed();
    return { id, ...screen };
  },
};
