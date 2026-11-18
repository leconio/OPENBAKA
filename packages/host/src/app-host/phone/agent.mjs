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
import { validateTextReplacement } from '../../phone-tools.mjs';
import { isImageRef } from '../../phone-image-reader.mjs';
import { phonePageChanged, pointTools } from '../../phone-touch.mjs';
import {
  appExperienceTools,
  appExperienceListTool,
  manageAppExperienceTool,
  reportAppExperienceTool,
  reuseAppExperienceTool,
} from '../../app-experience.mjs';
import { validObservationPackage } from '../../phone-observation.mjs';

export const agentMethods = {
  async startGate() {
    this.server = http.createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json; charset=utf-8');
      if (req.headers.authorization !== `Bearer ${this.gateToken}`) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      // Capture ownership before reading an asynchronous request body. A call
      // from a canceled activity must never acquire the next task's authority.
      const requestTask = this.activeTask;
      const requestSignal = this.taskAbort?.signal;
      try {
        if (req.url === '/tools' && req.method === 'GET') {
          const tools = await this.mobile.start();
          const special = ['request_input', 'request_takeover', 'request_confirmation'].map((name) => ({
            name,
            description:
              name === 'request_input'
                ? tr('host.askTaskDetails')
                : name === 'request_confirmation'
                  ? tr('host.askLocalUser')
                  : tr('host.askUserOperate'),
            inputSchema: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                ...(name !== 'request_input' ? { device: { type: 'string' } } : {}),
              },
              required: ['question'],
            },
          }));
          special.push(...attachmentTools, ...workspaceTools, ...memoryTools, ...appExperienceTools);
          // DSH caches this MCP catalog when the service starts. Keep it stable
          // across prewarming, task origins and configuration changes; the
          // remote service checks current configuration and authority on use.
          special.push(remoteAccessTool);
          special.push(...mediaTools);
          special.push(...appSetupTools, checkinReportTool, ...scheduleTools);
          special.push({
            name: 'select_phones',
            description: tr('host.matchPhonesHosts'),
            inputSchema: {
              type: 'object',
              properties: {
                deviceIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 16 },
                reason: { type: 'string' },
              },
              required: ['deviceIds', 'reason'],
            },
          });
          special.push(
            {
              name: 'skill_list',
              description: tr('host.listSkillsAvailable'),
              inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 200 } } },
            },
            {
              name: 'skill_read',
              description: tr('host.readTasksFixed'),
              inputSchema: {
                type: 'object',
                properties: { id: { type: 'string' }, file: { type: 'string' } },
                required: ['id'],
              },
            },
          );
          res.end(JSON.stringify([...phoneToolDefinitions(tools), ...special]));
          return;
        }
        if (req.url !== '/call' || req.method !== 'POST') {
          res.writeHead(404);
          res.end('{}');
          return;
        }
        let bytes = 0,
          body = '';
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 1024 * 1024) throw new Error(tr('host.toolArgumentsLarge'));
          body += chunk;
        }
        const data = JSON.parse(body);
        if (
          !requestTask ||
          requestTask !== this.activeTask ||
          requestSignal !== this.taskAbort?.signal ||
          requestSignal?.aborted ||
          ended.has(requestTask.status)
        )
          throw new Error(tr('host.taskStoppedFurther'));
        let result;
        try {
          result = await this.agentCall(data.name, data.arguments || {});
        } catch (error) {
          if (this.activeTask === requestTask && !requestSignal?.aborted && !ended.has(requestTask.status))
            this.memoryLearning.observe(
              requestTask,
              data.name,
              { isError: true, content: [{ type: 'text', text: cleanError(error) }] },
              data.arguments || {},
            );
          throw error;
        }
        if (this.activeTask === requestTask && !requestSignal?.aborted)
          this.memoryLearning.observe(requestTask, data.name, result, data.arguments || {});
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(409);
        res.end(JSON.stringify({ error: cleanError(error) }));
      }
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.gateUrl = `http://127.0.0.1:${this.server.address().port}`;
  },

  async rememberTask(task, result) {
    if (task.memoryLearning) return task.memoryLearning;
    const input = this.memoryLearning.input(task);
    if (!input) {
      this.memoryLearning.clear(task);
      return { status: 'skipped', saved: 0 };
    }
    const scope = memoryScope(task, this.state);
    const signal = this.taskAbort?.signal;
    const check = () => {
      signal?.throwIfAborted();
      if (
        this.activeTask !== task ||
        this.taskAbort?.signal !== signal ||
        ended.has(task.status) ||
        this.closing ||
        memoryScope(task, this.state) !== scope
      )
        throw Error(tr('host.taskStopped'));
      if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
    };
    task.memoryLearning = { status: 'running', saved: 0 };
    const started = performance.now();
    try {
      check();
      const existing = await this.memory.search(scope, task.prompt, { includePreferences: true });
      const resolved = await this.modelProfiles.resolve(task.model);
      check();
      this.dataSharing.assert(task.model, task.decisionModel);
      const extracted = await extractTaskMemories({
        resolved,
        input,
        existing,
        response: result.finalResponse,
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(30000)]),
      });
      check();
      for (const args of extracted.memories) {
        check();
        await this.memory.save(scope, args, { taskId: task.id, check });
        task.memoryLearning.saved++;
        task.steps.push({ time: now(), name: 'memory_save', status: 'completed', summary: args.key });
      }
      check();
      task.memoryLearning.status = 'completed';
      task.memoryLearning.usage = extracted.usage;
      if (task.memoryLearning.saved > 0)
        task.result = [
          task.result || result.finalResponse,
          tr('host.memorySavedAfterTask', { p0: task.memoryLearning.saved }),
        ]
          .filter(Boolean)
          .join('\n\n');
    } catch (error) {
      task.memoryLearning.status = signal?.aborted ? 'canceled' : 'failed';
      task.memoryLearning.error = cleanError(error);
      this.log('memory', error);
    } finally {
      this.memoryLearning.clear(task);
      task.memoryLearning.elapsedMs = Math.round(performance.now() - started);
      this.changed();
    }
    return task.memoryLearning;
  },

  async agentCall(name, args) {
    const task = this.activeTask;
    if (!task || ended.has(task.status) || this.taskAbort?.signal.aborted)
      throw new Error(tr('host.taskStoppedFurther'));
    if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
    recordAgentCall(task);
    if (name === appExperienceListTool.name || name === manageAppExperienceTool.name) {
      const signal = this.taskAbort.signal;
      const binding = this.appExperience.binding(task, this.state);
      const scope = binding.scope;
      const check = () => {
        signal.throwIfAborted();
        if (
          this.activeTask !== task ||
          ended.has(task.status) ||
          !this.appExperience.sameBinding(binding, this.appExperience.binding(task, this.state))
        )
          throw Error(tr('host.taskStopped'));
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
      };
      if (args.packageName !== undefined && !validObservationPackage(args.packageName))
        throw Error(tr('host.invalidPhoneTool'));
      const value =
        name === appExperienceListTool.name
          ? await this.appExperience.list(scope, args.packageName)
          : await this.appExperience.manage(scope, args.id, args.action, check);
      check();
      this.changed();
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    }
    if (isAppSetupTool(name) || mediaPhoneMethods.has(name) || name === 'node_run')
      this.appExperience?.exclude(task);
    if (memoryTools.some((tool) => tool.name === name)) {
      const signal = this.taskAbort.signal;
      const scope = memoryScope(task, this.state);
      const check = () => {
        signal.throwIfAborted();
        if (this.activeTask !== task || ended.has(task.status) || memoryScope(task, this.state) !== scope)
          throw Error(tr('host.taskStopped'));
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
      };
      check();
      const result =
        name === 'memory_search'
          ? await this.memory.search(scope, args.query || '', {
              keywords: args.keywords || [],
              compact: true,
              limit: 8,
            })
          : name === 'memory_get'
            ? await this.memory.get(scope, args.id)
            : name === 'memory_save'
              ? await this.memory.save(scope, args, { taskId: task.id, check })
              : await this.memory.forget(scope, args.id, check);
      check();
      task.steps.push({
        time: now(),
        name,
        status: 'completed',
        summary: name === 'memory_save' ? args.key : '',
      });
      this.changed();
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    if (isWorkspaceTool(name)) {
      if (task.source && task.source !== 'desktop') this.channels.assertLocalAccess(task);
      const signal = this.taskAbort.signal;
      const check = () => {
        signal.throwIfAborted();
        if (this.activeTask !== task || ended.has(task.status)) throw Error(tr('host.taskStopped'));
        if (task.source && task.source !== 'desktop') this.channels.assertLocalAccess(task);
      };
      const step = { time: now(), name, status: 'running', summary: args.path || '' };
      task.steps.push(step);
      this.changed();
      try {
        const result = await this.workspace.call(name, args, { task, signal, check });
        if (name === 'node_run') step.result = result;
        check();
        const failed = name === 'node_run' && !scriptSucceeded(result);
        Object.assign(step, {
          status: failed ? 'failed' : 'completed',
          ...(name === 'node_run' ? { result } : {}),
        });
        await this.persist();
        this.changed();
        return {
          ...(failed ? { isError: true } : {}),
          content: [{ type: 'text', text: JSON.stringify(result) }],
        };
      } catch (error) {
        step.status = signal.aborted ? 'canceled' : 'failed';
        step.summary = cleanError(error);
        this.changed();
        throw error;
      }
    }
    if (isScheduleTool(name)) {
      const result = await this.schedules.agentCall(task, name, args);
      task.steps.push({ time: now(), name, status: 'completed', summary: result.title || args.id || '' });
      await this.persist();
      this.changed();
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    if (name === 'media_read' || name === 'attachment_read') {
      const file = this.attachments.find(task, args.id);
      if (
        name === 'attachment_read' &&
        file.kind !== 'audio' &&
        file.kind !== 'video' &&
        !(file.kind === 'image' && file.size > 5 * 1024 * 1024)
      )
        return this.attachments.read(task, args.id, { ...args, signal: this.taskAbort.signal });
      return this.media.run(task, async () => {
        this.dataSharing.assert(task.model, task.decisionModel);
        const result = await this.media.read(task, args, this.taskAbort.signal);
        this.taskAbort.signal.throwIfAborted();
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
        task.steps.push({
          time: now(),
          name: 'media_read',
          status: 'completed',
          summary: `${file.name} · ${task.model.model}`,
        });
        this.changed();
        return result;
      });
    }
    if (name === 'result_file') {
      const file = await this.attachments.createResult(task, args.filename, args.content);
      await this.persist();
      this.changed();
      return { content: [{ type: 'text', text: JSON.stringify(file) }] };
    }
    if (name === 'return_attachment') {
      const file = this.attachments.find(task, args.id);
      task.outputFiles ||= [];
      if (!task.outputFiles.some((item) => item.id === file.id)) task.outputFiles.push(file);
      await this.persist();
      this.changed();
      return { content: [{ type: 'text', text: tr('host.attachmentQueuedTasks') }] };
    }
    if (name === 'skill_list') {
      if (args.query !== undefined && (typeof args.query !== 'string' || args.query.length > 200))
        throw Error(tr('host.invalidSkillSearch'));
      const query = (args.query || '').toLowerCase();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              skills: (task.skillContext?.catalog || []).filter((item) =>
                `${item.title} ${item.description}`.toLowerCase().includes(query),
              ),
            }),
          },
        ],
      };
    }
    if (name === 'skill_read') {
      const skill = await this.skills.readBound(task.skillContext, args.id, args.file || 'SKILL.md');
      this.taskAbort?.signal.throwIfAborted();
      task.skillsUsed ||= [];
      if (
        skill.file === 'SKILL.md' &&
        !task.skillsUsed.some((item) => item.id === skill.id && item.revision === skill.revision)
      )
        task.skillsUsed.push({ id: skill.id, title: skill.title, revision: skill.revision });
      task.steps.push({
        time: now(),
        name: 'skill_read',
        status: 'completed',
        summary: `${skill.title} · ${skill.file}`,
      });
      await this.persist();
      this.changed();
      return { content: [{ type: 'text', text: JSON.stringify(skill) }] };
    }
    if (name === remoteAccessTool.name) {
      if (!(task.devices?.deviceIds || []).includes(args.device)) throw Error(tr('host.choosePhoneDescribe'));
      const result = await this.remoteAccess.openAndSend(task, args.device);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
    if (name === 'request_input' || name === 'request_takeover' || name === 'request_confirmation') {
      const confirming = name === 'request_confirmation';
      const phones = task.devices?.deviceIds || [];
      const targeting = confirming || name === 'request_takeover';
      const target = targeting ? args.device || (phones.length === 1 ? phones[0] : null) : null;
      if (targeting && (!target || !phones.includes(target) || !String(args.question || '').trim()))
        throw Error(tr('host.choosePhoneDescribe'));
      const status =
        name === 'request_input'
          ? 'waiting_input'
          : name === 'request_confirmation'
            ? 'waiting_confirmation'
            : 'waiting_human';
      const question = String(args.question || tr('host.openViewPhone'));
      let answer = await this.waitForTaskUser(task, status, question, {
        device: target,
        reason: name === 'request_takeover' ? 'manual-request' : undefined,
      });
      if (typeof answer === 'boolean') answer = tr('host.userHasFinished');
      if (name === 'request_input' && task.skillsUsed?.some((skill) => skill.id === installSkillId))
        this.appSetup.recordUserAnswer(task, typeof answer === 'string' ? answer : answer.text);
      if (typeof answer === 'string') return { content: [{ type: 'text', text: answer }] };
      const { text, attachments, contextScreen } = answer;
      const content = attachments.length
        ? await this.attachments.promptBlocks({ ...task, attachments }, text)
        : [{ type: 'text', text }];
      if (contextScreen) {
        const { mimeType, data } = contextScreen;
        content.push({ type: 'image', mimeType, data });
      }
      return { content };
    }
    if (task.routingMode === 'auto' && name === 'mobile_list_available_devices')
      return { content: [{ type: 'text', text: JSON.stringify({ devices: task.availableDevices }) }] };
    // The transaction owns the action AND its following observation. A parallel
    // model call must not mutate the page between those two operations.
    const queuedAt = performance.now();
    const ownership = this.ownershipRevision || 0;
    const run = async () => {
      recordTiming(task, 'hostQueue', performance.now() - queuedAt);
      await this.phoneReady(task, name);
      if (
        ownership !== (this.ownershipRevision || 0) &&
        (PHONE_ACTION_TOOLS.has(name) || name === BATCH_TOOL || name === tapToolName)
      )
        throw Error(tr('host.phoneChangedDuringManual'));
      if (name === checkinReportTool.name) {
        if (!isCheckinTask(task)) throw Error(tr('common.invalidAction'));
        if (['checked_in', 'already_done'].includes(args.status))
          await this.schedules.verifyForeground(task, this.taskAbort.signal);
        return this.schedules.report(task, args);
      }
      if (name === 'select_phones') return this.choosePhones(task, args.deviceIds, args.reason);
      if (isAppSetupTool(name)) return this.appSetupCall(task, name, args);
      if (name === reportAppExperienceTool.name || name === reuseAppExperienceTool.name)
        return this.appExperienceCall(task, name, args, ownership);
      return name === tapToolName
        ? this.tapTarget(task, args)
        : name === BATCH_TOOL
          ? this.batchPhoneCall(task, args)
          : this.phoneCall(task, name, args);
    };
    const result = (this.phoneChain || Promise.resolve()).catch(() => {}).then(run);
    this.phoneChain = result.catch(() => {});
    return result;
  },

  async appSetupCall(task, name, args) {
    const phones = task.devices?.deviceIds || [];
    const serial = args.device || (phones.length === 1 ? phones[0] : task.serial);
    if (!serial || !phones.includes(serial)) throw Error(tr('host.choosePhoneDescribe'));
    this.requireConnectedPhone(serial);
    await this.preparePhoneForCall(task, name, serial);
    const signal = this.taskAbort.signal;
    const step = { time: now(), name, device: serial, status: 'running' };
    task.steps.push(step);
    this.changed();
    const save = async () => {
      await this.persist();
      this.changed();
    };
    const act = async (dispatch) => {
      await this.phoneReady(task, name);
      await this.device.sleepDisplay(serial, { bestEffort: true });
      await this.phoneReady(task, name);
      signal.throwIfAborted();
      const check = () => {
        signal.throwIfAborted();
        if (this.activeTask !== task || this.manual || task.status !== 'running')
          throw Error(tr('host.respondCurrentTask'));
      };
      const action = Promise.resolve().then(() => dispatch(check));
      this.dispatchedPhoneCall = action;
      task.actionCount++;
      try {
        return await action;
      } finally {
        if (this.dispatchedPhoneCall === action) this.dispatchedPhoneCall = null;
        const restored = await this.device.sleepDisplay(serial).catch(() => null);
        if (restored && serial === this.state.serial) this.deviceStatus = restored;
      }
    };
    const handoff = (question) => this.waitForTaskUser(task, 'waiting_human', question, { device: serial });
    const callPhone = async (tool, input, options) => {
      const ownership = this.ownershipRevision || 0;
      const check = () => {
        signal.throwIfAborted();
        if (
          this.activeTask !== task ||
          this.manual ||
          this.takingOver ||
          this.closing ||
          task.status !== 'running' ||
          ownership !== (this.ownershipRevision || 0)
        )
          throw phonePageChanged();
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
        this.assertTaskPhoneIdentity(task, serial);
      };
      const route = await this.phoneObservation(serial, signal);
      check();
      const dispatch = () => {
        if (route.mode === 'image' && (tool === 'mobile_list_elements_on_screen' || pointTools.has(tool)))
          return this.imagePhoneCall(
            task,
            tool,
            input,
            { signal, phoneAction: { task, ownership, check }, onTiming: () => {} },
            route,
          );
        if (isImageRef(input.ref)) throw phonePageChanged();
        return this.mobile.call(tool, input, options);
      };
      try {
        return await dispatch();
      } finally {
        if (ACTION_TOOLS.has(tool)) this.invalidatePhoneImage(serial);
      }
    };
    const scope = memoryScope(task, this.state);
    const remember = async ({ appName, packageName, source, outcome, solution = '' }) => {
      try {
        await this.memory.save(
          scope,
          {
            key: `install:${packageName || appName}:${source}`.slice(0, 120),
            kind: 'lesson',
            content: `${new Date().toISOString()}: ${appName}, candidate package ${packageName || 'unverified'}, installation source ${source} returned ${outcome} on ${task.appSetup.sources.manufacturer}. ${solution} Check current availability and app identity before reuse, verify installed state and continue the next source instead of repeating a failed route. This observation does not prove a permanent restriction.`,
            tags: ['installation', appName.slice(0, 60), source.slice(0, 60)],
          },
          {
            taskId: task.id,
            check: () => {
              signal.throwIfAborted();
              if (this.activeTask !== task || memoryScope(task, this.state) !== scope)
                throw Error(tr('host.taskStopped'));
              if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
            },
          },
        );
        this.memoryLearning.observe(task, 'memory_save', null);
      } catch (error) {
        this.log('memory', error);
      }
    };
    try {
      const value = await this.appSetup.run(task, name, args, {
        signal,
        act,
        save,
        handoff,
        remember,
        callPhone,
      });
      signal.throwIfAborted();
      if (value.status === 'installed' && task.appSetup?.sources) {
        const flow = task.appSetup.sources;
        for (const attempt of flow.attempts.filter(
          (entry) =>
            entry.outcome !== 'not_installed' &&
            (!entry.packageName || entry.packageName === flow.packageName),
        ))
          await remember({
            appName: flow.appName,
            packageName: flow.packageName,
            source: flow.sources.find((source) => source.id === attempt.source)?.name || attempt.source,
            outcome: attempt.outcome,
            solution: `Verified solution: ${value.source} installed ${value.packageName}, version ${value.versionName || value.versionCode}.`,
          });
      }
      step.status = 'completed';
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (error) {
      step.status = 'failed';
      step.summary = cleanError(error);
      throw error;
    } finally {
      await save();
    }
  },

  async waitForTaskPhone(task, name) {
    if (task.routingMode !== 'auto' || task.targetState === 'selected' || task.availableDevices?.length)
      return;
    // A phone may have arrived while the model was still deciding what to do,
    // before there was a waiting tool call for refreshDevices to resume.
    const current = availablePhones(this.devices, this.state.settings);
    if (current.length) {
      task.availableDevices = current;
      this.rememberTaskPhones(
        task,
        current.map((phone) => phone.id),
      );
      if (name !== 'select_phones' && current.length === 1)
        await this.choosePhones(task, [current[0].id], tr('host.availablePhoneMatched'));
      return;
    }
    const signal = this.taskAbort.signal;
    signal.throwIfAborted();
    const ready = Promise.withResolvers();
    ready.promise.catch(() => {});
    const waiting = { task, resolve: ready.resolve };
    const abort = () => ready.reject(Error(tr('host.taskStopped')));
    this.deviceArrival = waiting;
    signal.addEventListener('abort', abort, { once: true });
    task.status = 'waiting_device';
    task.question = tr('host.connectPhoneContinue');
    const intervention = beginIntervention(task, { kind: 'waiting_device', question: task.question });
    const isWaiting = () =>
      this.activeTask === task &&
      this.deviceArrival === waiting &&
      task.status === 'waiting_device' &&
      !task.availableDevices?.length &&
      !signal.aborted &&
      !this.closing;
    try {
      await this.persist();
      this.changed();
      void this.notifyIntervention(task, intervention, chatTaskStatus(task), { current: isWaiting }).catch(
        (error) => this.log('channels', error),
      );
      await ready.promise;
      signal.throwIfAborted();
      intervention.status = 'resolved';
      intervention.resolvedAt = now();
      task.question = null;
      if (task.status === 'waiting_device') task.status = 'running';
      if (name !== 'select_phones' && task.availableDevices.length === 1)
        await this.choosePhones(task, [task.availableDevices[0].id], tr('host.availablePhoneMatched'));
    } finally {
      if (intervention.status === 'waiting') {
        intervention.status = signal.aborted ? 'canceled' : 'failed';
        intervention.resolvedAt = now();
      }
      if (this.deviceArrival === waiting) this.deviceArrival = null;
      signal.removeEventListener('abort', abort);
    }
  },

  async phoneReady(task, name) {
    const check = () => {
      if (this.activeTask !== task || ended.has(task.status) || this.taskAbort?.signal.aborted)
        throw new Error(tr('host.taskStoppedFurther'));
      if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
      if (task.scheduled) {
        if (task.scheduled.report) throw Error(tr('host.checkHasEnded'));
        this.schedules.checkConnection(task);
      }
    };
    check();
    await this.waitForTaskPhone(task, name);
    check();
    let waitedForManual = false;
    if (this.manual && name !== 'mobile_list_available_devices') {
      waitedForManual = true;
      const pausedAt = performance.now();
      const signal = this.taskAbort.signal;
      try {
        await new Promise((resolve, reject) => {
          const finish = (fn, value) => {
            signal.removeEventListener('abort', abort);
            fn(value);
          };
          const abort = () => finish(reject, new Error(tr('host.taskStopped')));
          this.resumeGate = {
            resolve: () => finish(resolve),
            reject: (error) => finish(reject, error),
          };
          signal.addEventListener('abort', abort, { once: true });
        });
      } finally {
        recordTiming(task, 'manualWait', performance.now() - pausedAt);
      }
    }
    check();
    if (
      waitedForManual &&
      (PHONE_ACTION_TOOLS.has(name) ||
        name === BATCH_TOOL ||
        name === tapToolName ||
        isAppSetupTool(name) ||
        mediaPhoneMethods.has(name))
    )
      throw Error(tr('host.phoneChangedDuringManual'));
  },

  phoneArguments(task, name, args) {
    if (
      !ALLOWED_TOOLS.has(name) &&
      !HOST_TOOLS.has(name) &&
      !mediaPhoneMethods.has(name) &&
      name !== BATCH_TOOL &&
      name !== tapToolName
    )
      throw new Error(tr('host.toolOutsideSupported'));
    const bound = task.devices?.deviceIds || [task.serial];
    if (!bound.length) throw new Error(tr('host.callSelectPhones'));
    if (args.device && !bound.includes(args.device)) throw new Error(tr('host.targetPhoneOutside'));
    if (name !== 'mobile_list_available_devices' && bound.length > 1 && !args.device)
      throw new Error(tr('host.taskUsesMultiple'));
    if (name !== 'mobile_list_available_devices') {
      args = { ...args, device: args.device || task.serial };
      this.assertTaskPhoneIdentity(task, args.device);
    }
    try {
      validateShortcut(name, args);
      validateTextReplacement(name, args);
    } catch {
      throw Error(tr('host.invalidPhoneTool'));
    }
    if (name === 'mobile_wait_for_element') validateWait(args);
    if (name === 'mobile_get_app_info') validateAppQuery(args);
    return args;
  },

  async mediaPhoneCall(task, name, args, method) {
    if (
      name === 'media_capture_start' &&
      args.playAt &&
      (!Number.isFinite(args.playAt.x) ||
        !Number.isFinite(args.playAt.y) ||
        args.playAt.x < 0 ||
        args.playAt.y < 0)
    )
      throw Error(tr('host.playButtonNeeds'));
    return this.media.run(task, async () => {
      const execute = async () => {
        this.taskAbort.signal.throwIfAborted();
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
        const result = await this.media[method](task, args, this.taskAbort.signal);
        this.taskAbort.signal.throwIfAborted();
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
        task.steps.push({ time: now(), name, device: args.device, status: 'completed' });
        await this.persist();
        this.changed();
        return result;
      };
      const result = await this.mobile.exclusive(execute);
      if (name === 'media_capture_start' && args.playAt) {
        try {
          const captureId = JSON.parse(result.content[0].text).id;
          const recording = this.media.captures.get(captureId);
          if (
            !recording ||
            recording.taskId !== task.id ||
            recording.device !== args.device ||
            recording.finished ||
            recording.aborted
          )
            throw Error(tr('host.recordingHasAlready'));
          // The caller already owns the phone queue. Reuse the action checks without requeuing.
          recordAgentCall(task);
          const playback = await this.phoneCall(
            task,
            'mobile_click_on_screen_at_coordinates',
            { device: args.device, x: args.playAt.x, y: args.playAt.y },
            { observe: false },
          );
          if (playback.isError) throw Error(tr('host.playbackStartSuccessfully'));
          result.content.push({
            type: 'text',
            text: 'The observed Play button was pressed after recording became ready. Do not press it again; inspect and finish with media_capture_stop.',
          });
        } catch (error) {
          await this.media.cancelCaptures(task);
          throw error;
        }
      }
      return result;
    });
  },

  async fillSavedPhonePassword(task, serial) {
    const signal = this.taskAbort.signal;
    if ((await this.phoneObservation(serial, signal)).mode === 'image')
      return { handled: false, status: 'unavailable' };
    const canInput = () => {
      if (
        this.activeTask !== task ||
        this.manual ||
        this.closing ||
        signal.aborted ||
        task.status !== 'running' ||
        !(task.devices?.deviceIds || []).includes(serial)
      )
        return false;
      if (task.source && task.source !== 'desktop') {
        try {
          this.channels.assertActive(task);
        } catch {
          return false;
        }
      }
      return true;
    };
    if (!canInput() || !this.device.authenticateCredential || !this.unlocks.snapshot()[serial]?.hasPassword)
      return { handled: false, status: 'unavailable' };
    try {
      await this.device.sleepDisplay(serial, { bestEffort: true });
      if (!canInput()) return { handled: false, status: 'canceled' };
      const result = await this.unlocks.confirmCredential(serial, {
        signal,
        expectedIdentity: this.devices.find((phone) => phone.serial === serial)?.identity,
        canInput,
      });
      if (result.submitted) this.mobile.fastReader?.markDirty(serial);
      return result;
    } catch {
      signal.throwIfAborted();
      return { handled: false, status: 'credential_unavailable' };
    }
  },
};
