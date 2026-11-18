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
import { phoneObservation, phoneObservationForPackage } from '../../phone-observation.mjs';
import { phonePageChanged } from '../../phone-touch.mjs';

export const sessionMethods = {
  async capturePhoneImage(serial, signal, backend) {
    signal?.throwIfAborted();
    if (this.mirror.credentialEntry.has(serial)) throw Error(tr('host.phonePageChanged'));
    const capture = async (mirror) => {
      const frame = await mirror.frame(serial, signal, this.imageActionAt?.get(serial) || 0);
      if (!frame) return null;
      const data = await this.decodePhoneFrame(frame, signal);
      signal?.throwIfAborted();
      return data
        ? { data, mimeType: 'image/png', capturedAt: new Date(frame.at).toISOString(), backend: 'scrcpy' }
        : null;
    };
    if (this.decodePhoneFrame && backend !== 'adb') {
      let source = this.mirror;
      if (
        this.mirror.session?.serial !== serial ||
        this.mirror.session.connection !== this.device.connection(serial)
      ) {
        if (this.remoteAccess.blocksLocalInput) throw Error(tr('common.phoneControlledRemotely'));
        source = this.imageMirror;
        if (source.session?.serial !== serial || source.session.connection !== this.device.connection(serial))
          source.start(serial, randomUUID());
      }
      const screen = await capture(source);
      if (screen) return screen;
    }
    const screen = await this.device.screenshot(serial, signal);
    return { ...screen, backend: 'adb' };
  },

  phoneObservation(serial, signal) {
    const settings = this.state?.settings || {};
    return serial
      ? phoneObservation(settings, this.device, serial, signal)
      : { mode: phoneObservationForPackage(settings) };
  },

  invalidatePhoneImage(serial) {
    this.imageReader.forget(serial);
    this.imageActionAt ||= new Map();
    this.imageActionAt.set(serial, Date.now());
  },

  receiveScreenshot(screen, { recordTask = true } = {}) {
    const identity = this.devices.find((device) => device.serial === screen.serial)?.identity;
    if (identity && !screen.identity) screen.identity = identity;
    this.screens ||= new Map();
    this.screens.set(screen.serial, screen);
    if (screen.serial === this.state.serial) this.screen = screen;
    const bound = this.activeTask?.devices?.deviceIds || [this.activeTask?.serial];
    if (
      recordTask &&
      this.activeTask &&
      bound.includes(screen.serial) &&
      this.state.settings.saveScreenshots !== false
    ) {
      this.activeTask.screenshots ||= [];
      this.activeTask.screenshots.push(this.images.reference(screen));
      if (this.activeTask.screenshots.length > 8) this.activeTask.screenshots.shift();
    }
    this.changed();
  },

  async preparePhoneForCall(task, name, serial, { allowUnlock = true } = {}) {
    const prepared = this.preparedPhones;
    if (!serial || !prepared) return;
    const signal = this.taskAbort.signal;
    signal.throwIfAborted();
    const checkIdentity = async () => {
      this.assertTaskPhoneIdentity(task, serial);
      if (this.taskPhoneIdentities.get(task)?.has(serial)) {
        const identity = await this.device.identity(serial, signal).catch(() => null);
        signal.throwIfAborted();
        this.assertTaskPhoneIdentity(task, serial, identity);
      }
    };
    // Manual takeover must wait for any already-dispatched PIN input.
    const preparing = (async () => {
      await this.previewUnlocks.get(serial)?.catch(() => {});
      signal.throwIfAborted();
      await checkIdentity();
      let status =
        prepared.has(serial) || !allowUnlock
          ? await this.device.status(serial, { signal, lightweight: true })
          : await this.device.startControl(serial);
      if (!allowUnlock) {
        if (status.locked === true) throw phonePageChanged();
        await checkIdentity();
        return status;
      }
      if (status.screenOff === false) status = await this.device.sleepDisplay(serial, { bestEffort: true });
      signal.throwIfAborted();
      const ready =
        this.manual || status.locked !== true ? status : await this.unlockPhone(serial, status, signal);
      await checkIdentity();
      return ready;
    })();
    this.dispatchedPhoneCall = preparing;
    let status;
    try {
      status = await preparing;
    } finally {
      if (this.dispatchedPhoneCall === preparing) this.dispatchedPhoneCall = null;
    }
    signal.throwIfAborted();
    if (serial === this.state.serial) this.deviceStatus = status;
    if (!this.manual && status.locked === true) {
      this.state.serial = serial;
      this.deviceStatus = status;
      this.waitingForPhoneUnlock = serial;
      task.waitingForUnlock = serial;
      try {
        const saved = this.unlocks.snapshot()[serial];
        const automatic = saved?.hasPassword && !saved.blocked;
        await this.waitForTaskUser(
          task,
          automatic ? 'waiting_device' : 'waiting_human',
          tr(automatic ? 'host.automaticUnlockPending' : 'host.savePhonesScreen'),
          { device: serial, reason: 'unlock' },
        );
      } finally {
        if (this.waitingForPhoneUnlock === serial) this.waitingForPhoneUnlock = null;
        delete task.waitingForUnlock;
      }
    }
    await this.phoneReady(task, name);
    if (allowUnlock) prepared.add(serial);
  },

  async unlockPhone(serial, status, signal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const saved = this.unlocks.snapshot()[serial];
      if (status?.locked !== true || !saved?.hasPassword || saved.blocked) return status;
      signal?.throwIfAborted();
      if (attempt) {
        await this.device.stopControl(serial);
        signal?.throwIfAborted();
        status = await this.device.startControl(serial);
      }
      // Wake through scrcpy with the physical display off. A preparation failure
      // gets one fresh connection; a submitted incorrect password is never replayed.
      try {
        const wakeSignal = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(20000)])
          : AbortSignal.timeout(20000);
        status = await this.mirror.turnScreenOff(serial, wakeSignal);
      } catch {
        signal?.throwIfAborted();
        continue;
      }
      status = await this.unlocks.prepare(
        serial,
        status,
        signal,
        undefined,
        this.taskPhoneIdentities.get(this.activeTask)?.get(serial),
      );
      if (status?.locked !== true || this.unlocks.snapshot()[serial]?.blocked) return status;
    }
    return status;
  },

  async resumePhoneUnlock(serial) {
    if (this.resumingPhoneUnlock) return this.resumingPhoneUnlock;
    const task = this.activeTask;
    const pending = this.pendingAnswer;
    const current = () =>
      !!task &&
      this.activeTask === task &&
      this.waitingForPhoneUnlock === serial &&
      task.waitingForUnlock === serial &&
      this.pendingAnswer === pending &&
      pending?.reason === 'unlock' &&
      !pending.answered &&
      !this.taskAbort?.signal.aborted &&
      !this.takingOver &&
      !this.manualPhoneCalls;
    if (!current()) return false;
    const resuming = (async () => {
      const status = await this.device.status(serial, { lightweight: true });
      const saved = this.unlocks.snapshot()[serial];
      if (!current()) return false;
      if (status.locked !== false && (!saved?.hasPassword || saved.blocked)) return false;
      try {
        await this.continueTask(task.id);
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      if (this.resumingPhoneUnlock === resuming) this.resumingPhoneUnlock = null;
    });
    this.resumingPhoneUnlock = resuming;
    return resuming;
  },

  async selectDevice(serial) {
    if (this.state.tasks.some((t) => !ended.has(t.status))) throw new Error(tr('host.finishCurrentTask'));
    const device = this.devices.find((d) => d.serial === serial && d.state === 'device');
    if (!device) throw new Error(tr('host.deviceDisconnectedAuthorized'));
    this.state.serial = serial;
    this.state.selectedDevices = [...new Set([...this.state.selectedDevices, serial])];
    await this.persist();
    this.deviceStatus = await this.device.status(serial).catch(() => ({}));
    this.changed();
    return this.snapshot();
  },

  requireConnectedPhone(serial) {
    if (!serial) throw new Error(tr('common.connectPhoneFirst'));
    if (!this.devices.some((phone) => phone.serial === serial && phone.state === 'device'))
      throw new Error(tr('common.phoneOffline'));
    return serial;
  },

  async inspectPreviewUnlock(serial, signal) {
    if (this.previewUnlocks.has(serial)) return this.previewUnlocks.get(serial);
    const phone = this.devices.find((device) => device.serial === serial && device.state === 'device');
    const saved = phone && this.unlocks.snapshot()[serial];
    if (!phone?.identity || !saved?.hasPassword || saved.blocked) return;
    const connection = this.device.connection(serial);
    const canInput = () =>
      !signal?.aborted &&
      !this.closing &&
      !this.takingOver &&
      !this.manualPhoneCalls &&
      (!this.activeTask || (this.waitingForPhoneUnlock === serial && this.manual)) &&
      this.device.connection(serial) === connection &&
      this.devices.some(
        (device) =>
          device.serial === serial && device.identity === phone.identity && device.state === 'device',
      );
    if (!canInput()) return;
    const attempt = (async () => {
      let status = await this.device.status(serial, { lightweight: true, signal });
      if (status.locked !== true || !canInput()) return;
      if ((await this.device.credentialField(serial, signal)) !== saved.kind || !canInput()) return;
      if (status.screenOff === false) status = await this.mirror.turnScreenOff(serial, signal);
      let submitted = false;
      try {
        status = await this.unlocks.prepare(serial, status, signal, {
          identity: phone.identity,
          kind: saved.kind,
          canInput,
          onInput: () => {
            submitted = true;
            this.mirror.credentialEntry.add(serial);
          },
        });
        if (submitted && status.screenOff === false) status = await this.mirror.turnScreenOff(serial, signal);
        if (submitted && this.state.serial === serial) {
          this.deviceStatus = status;
          this.changed();
        }
        return submitted ? status : undefined;
      } finally {
        if (submitted) this.mirror.credentialEntry.delete(serial);
      }
    })().finally(() => this.previewUnlocks.delete(serial));
    this.previewUnlocks.set(serial, attempt);
    return attempt;
  },

  async prepareManualPhone(serial) {
    const initial = await this.device.startControl(serial);
    if (this.closing || !this.manual || this.state.serial !== serial) return initial;
    return this.unlockPhone(serial, initial);
  },

  async manualInput(args) {
    await this.takingOver;
    await this.pendingAnswer?.phoneReady;
    const serial = this.state.serial;
    const verify = () => {
      if (!this.manual || this.closing) throw new Error(tr('host.takeControlFirst'));
      if (this.remoteAccess.blocksLocalInput) throw Error(tr('common.phoneControlledRemotely'));
      if (this.activeTask?.status === 'stopping') throw new Error(tr('host.phoneTaskStopping'));
      if (serial !== args.serial || this.state.serial !== serial)
        throw new Error(tr('common.phoneOrientationChanged'));
    };
    verify();
    this.invalidatePhoneImage(serial);
    this.manualPhoneCalls++;
    try {
      if (this.mirror.credentialEntry.has(serial)) {
        await this.previewUnlocks.get(serial)?.catch(() => {});
        verify();
        // Do not replay a gesture captured before automatic credential entry.
        throw new Error(tr('common.refreshManualControl'));
      }
      return await this.mirror.input(serial, args);
    } finally {
      this.manualPhoneCalls--;
      if (!this.activeTask && !this.manual) queueMicrotask(() => this.pump());
    }
  },

  async manualCall(name, args, expectedSerial) {
    await this.takingOver;
    await this.pendingAnswer?.phoneReady;
    if (this.remoteAccess.blocksLocalInput) throw Error(tr('common.phoneControlledRemotely'));
    if (!this.manual) throw new Error(tr('host.takeControlFirst'));
    if (this.activeTask?.status === 'stopping') throw new Error(tr('host.phoneTaskStopping'));
    if (!ALLOWED_TOOLS.has(name)) throw new Error(tr('host.actionUnavailable'));
    const serial = this.state.serial;
    if (expectedSerial && serial !== expectedSerial) throw new Error(tr('common.phoneOrientationChanged'));
    if (ACTION_TOOLS.has(name)) this.invalidatePhoneImage(serial);
    this.manualPhoneCalls++;
    try {
      if (this.mirror.credentialEntry.has(serial)) {
        const unlocked = await this.previewUnlocks.get(serial)?.catch(() => null);
        if (unlocked?.locked === false || !this.manual || this.state.serial !== serial)
          throw new Error(tr('common.phoneOrientationChanged'));
        if (this.activeTask?.status === 'stopping') throw new Error(tr('host.phoneTaskStopping'));
      }
      const result = await this.mobile.call(
        name,
        { ...args, device: serial },
        {
          releaseAutomation: true,
          ...(name === 'mobile_type_keys'
            ? { around: (dispatch) => this.device.input.type(serial, dispatch) }
            : {}),
        },
      );
      if (result.isError)
        throw new Error(
          name === 'mobile_type_keys'
            ? tr('host.textInputFailed')
            : tr('host.phoneActionFailedInspect', { p0: name }),
        );
      if (ACTION_TOOLS.has(name)) {
        const status = await this.device.sleepDisplay(serial, { bestEffort: true });
        if (this.state.serial === serial) this.deviceStatus = status;
        this.changed();
      }
      return result;
    } finally {
      this.manualPhoneCalls--;
      if (!this.activeTask && !this.manual) queueMicrotask(() => this.pump());
    }
  },

  async capture() {
    const serial = this.state.serial;
    if (!serial) throw new Error(tr('host.selectDeviceFirst'));
    if (this.mirror.credentialEntry.has(serial)) await this.previewUnlocks.get(serial)?.catch(() => {});
    const screen = await this.device.screenshot(serial);
    this.receiveScreenshot(screen, { recordTask: false });
    return screen;
  },
};
