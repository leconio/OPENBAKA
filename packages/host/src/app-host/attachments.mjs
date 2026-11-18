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

export const attachmentsMethods = {
  referencedAttachmentIds(tasks = this.state.tasks) {
    return new Set(
      attachmentIds([...tasks, ...(this.state.schedules || []).map((item) => item.execution || {})]),
    );
  },

  attachmentCleanupOperation(action) {
    const operation = (this.attachmentCleanup || Promise.resolve()).catch(() => {}).then(action);
    this.attachmentCleanup = operation;
    return operation;
  },

  releaseAttachments(files = []) {
    if (!files.length) return Promise.resolve();
    return this.attachmentCleanupOperation(() => this.releaseUnreferencedAttachments(files));
  },

  async releaseUnreferencedAttachments(files) {
    const referenced = this.referencedAttachmentIds();
    const ids = [...new Set(files.map((file) => file.id))].filter(
      (id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && !referenced.has(id),
    );
    const pending = new Set(this.state.pendingAttachmentDeletes || []);
    for (const id of ids) pending.add(id);
    this.state.pendingAttachmentDeletes = [...pending];
    // Always confirm durability: an identical in-memory queue may come from a
    // previous failed save. StateStore can skip I/O only after a successful save.
    await this.persist();
    const candidates = await this.attachments.filesForCleanup(ids);
    for (const id of ids) pending.delete(id);
    for (const { id, file } of candidates) {
      if (this.referencedAttachmentIds().has(id)) continue;
      try {
        await fs.unlink(file);
        pending.delete(id);
      } catch (error) {
        if (error.code !== 'ENOENT') pending.add(id);
      }
    }
    const previous = this.state.pendingAttachmentDeletes || [];
    if (JSON.stringify(previous) !== JSON.stringify([...pending])) {
      this.state.pendingAttachmentDeletes = [...pending];
      await this.persist();
    }
  },

  async pruneOrphanAttachments() {
    // Startup only, before restoring channels: there are no in-flight downloads.
    // Include the recovery backup so its attachments remain recoverable.
    let backup = {};
    try {
      backup = JSON.parse(this.store.backupText || '{}');
    } catch {}
    const protectedIds = this.referencedAttachmentIds();
    for (const id of attachmentIds([
      ...(backup.tasks || []),
      ...(backup.schedules || []).map((item) => item.execution || {}),
    ]))
      protectedIds.add(id);
    const names = await fs.readdir(this.attachments.root).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const orphaned = names.filter((id) => /^[0-9a-f-]{36}$/.test(id) && !protectedIds.has(id));
    await this.releaseAttachments(orphaned.map((id) => ({ id })));
  },

  archiveCleanupPlan() {
    const removed = this.state.tasks.filter((task) => task.archived && ended.has(task.status));
    const retained = this.state.tasks.filter((task) => !removed.includes(task));
    const referenced = this.referencedAttachmentIds(retained);
    const ids = [...new Set([...this.state.pendingAttachmentDeletes, ...attachmentIds(removed)])].filter(
      (id) => !referenced.has(id),
    );
    return { removed, retained, ids };
  },

  cleanArchived() {
    return this.attachmentCleanupOperation(() => this.cleanArchivedAttachments());
  },

  async cleanArchivedAttachments() {
    const { removed, retained, ids } = this.archiveCleanupPlan();
    const previousTasks = this.state.tasks;
    const previousPending = this.state.pendingAttachmentDeletes;
    const sessions = new Set(removed.map((task) => task.sessionId));
    const retainedDraftIds = new Set(retained.map((task) => task.sessionId || task.id));
    const removedDrafts = new Map();
    for (const task of removed) {
      const id = task.sessionId || task.id;
      if (
        !retainedDraftIds.has(id) &&
        this.state.conversationDrafts &&
        Object.hasOwn(this.state.conversationDrafts, id)
      ) {
        removedDrafts.set(id, this.state.conversationDrafts[id]);
        delete this.state.conversationDrafts[id];
      }
    }
    const mappings = [];
    if (sessions.has(this.state.wechat.sessionId)) {
      mappings.push([this.state.wechat, 'sessionId', this.state.wechat.sessionId]);
      this.state.wechat.sessionId = null;
    }
    for (const account of Object.values(this.state.channelAccounts))
      for (const [id, session] of Object.entries(account.sessions || {}))
        if (sessions.has(session)) {
          mappings.push([account.sessions, id, session]);
          delete account.sessions[id];
        }
    this.state.tasks = retained;
    this.state.pendingAttachmentDeletes = ids;
    try {
      await this.store.save(this.state, { replaceBackup: true });
    } catch (error) {
      this.state.tasks = [
        ...previousTasks,
        ...this.state.tasks.filter((task) => !previousTasks.includes(task)),
      ];
      this.state.pendingAttachmentDeletes = previousPending;
      if (removedDrafts.size)
        this.state.conversationDrafts = {
          ...Object.fromEntries(removedDrafts),
          ...this.state.conversationDrafts,
        };
      for (const [mapping, id, value] of mappings) mapping[id] ??= value;
      throw error;
    }
    await this.images
      .prune([this.images.state(this.state)])
      .catch((error) => this.log('storage', cleanError(error)));
    let freedBytes = 0;
    const pending = [];
    try {
      const referenced = this.referencedAttachmentIds();
      for (const { id, file, bytes } of await this.attachments.filesForCleanup(ids)) {
        if (referenced.has(id)) continue;
        try {
          await fs.unlink(file);
          freedBytes += bytes;
        } catch (error) {
          if (error.code !== 'ENOENT') pending.push(id);
        }
      }
      this.state.pendingAttachmentDeletes = pending;
      await this.persist();
      return { freedBytes, pending: pending.length };
    } finally {
      this.changed();
    }
  },

  async diagnostics() {
    await this.refreshDevices().catch((e) => this.log('device', e));
    const components = [];
    for (const [name, command, args] of [
      ['Node', process.execPath, ['--version']],
      ['ADB', this.device.adbPath(), ['version']],
      ['scrcpy', this.device.scrcpyPath(), ['--version']],
    ]) {
      try {
        const r = await callExec(command, args, { windowsHide: true, timeout: 10000 });
        components.push({ name, ok: true, detail: r.stdout.trim().split(/\r?\n/)[0] });
      } catch (error) {
        components.push({ name, ok: false, detail: cleanError(error) });
      }
    }
    for (const [name, pkg] of [
      ['DSH', '@deepseek-ai/dsh'],
      ['Mobile MCP', '@mobilenext/mobile-mcp'],
      [tr('host.clawbotChannel'), '@xmanrui/dsh-im'],
    ]) {
      try {
        const p = JSON.parse(await fs.readFile(packageFile(pkg, 'package.json'), 'utf8'));
        components.push({ name, ok: true, detail: p.version });
      } catch (error) {
        components.push({ name, ok: false, detail: cleanError(error) });
      }
    }
    const { qr, ...wechat } = this.wechat.publicState();
    this.diagnostic = redactDiagnosticPaths({
      performance: this.state.tasks
        .filter((t) => t.performance)
        .slice(0, 5)
        .map((t) => ({ id: t.id, ...t.performance })),
      ...(this.runtimeWarmup ? { runtimeWarmup: this.runtimeWarmup } : {}),
      time: now(),
      platform: process.platform,
      components,
      service: this.service,
      device: this.deviceStatus,
      wechat,
    });
    this.changed();
    return this.diagnostic;
  },

  async usage() {
    const walk = async (dir) => {
      let bytes = 0;
      for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) bytes += await walk(p);
        else if (entry.isFile()) bytes += (await fs.stat(p)).size;
      }
      return bytes;
    };
    return {
      bytes: await walk(this.dataDir),
      tasks: this.state.tasks.length,
      screenshots: this.state.tasks.reduce((n, t) => n + t.screenshots.length, 0),
    };
  },
};
