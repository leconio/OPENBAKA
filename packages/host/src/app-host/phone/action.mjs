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
import { isImageRef } from '../../phone-image-reader.mjs';
import { phonePageChanged, pointTools, TAP } from '../../phone-touch.mjs';
import { replaceImageText } from '../../phone-text-input.mjs';
import { appExperienceEvidence } from './experience.mjs';

export const actionMethods = {
  async phoneCall(
    task,
    name,
    args,
    {
      automatic = false,
      batchId,
      observe = true,
      skipPassword = false,
      guard,
      beforeDispatch,
      verifyObservation,
    } = {},
  ) {
    await this.phoneReady(task, name);
    const ownership = this.ownershipRevision || 0;
    args = this.phoneArguments(task, name, args);
    const method = mediaPhoneMethods.get(name);
    if (args.observe !== undefined && typeof args.observe !== 'boolean')
      throw Error(tr('host.invalidPhoneObservation'));
    const action = PHONE_ACTION_TOOLS.has(name);
    const experienceBinding = this.appExperience?.binding(task, this.state);
    const experienceCall = Boolean(verifyObservation || beforeDispatch);
    guard?.();
    await this.preparePhoneForCall(task, name, args.device, { allowUnlock: !experienceCall });
    guard?.();
    if (!experienceCall && (await this.phoneNetwork.offerIfNeeded(task, name, args)))
      await this.phoneReady(task, name);
    if (method) return this.mediaPhoneCall(task, name, args, method);
    const shouldObserve = observe && args.observe !== false && action;
    const { observe: ignored, ...upstreamArgs } = args;
    args = upstreamArgs;
    const signal = this.taskAbort.signal;
    const replaceText = name === 'mobile_type_keys' && args.replace !== undefined;
    const route =
      ['mobile_list_elements_on_screen', 'mobile_take_screenshot', 'mobile_fill_saved_password'].includes(
        name,
      ) ||
      pointTools.has(name) ||
      replaceText
        ? await this.phoneObservation(args.device, signal)
        : null;
    if (route?.mode === 'image' || this.state.settings?.phoneObservationMode === 'manual')
      await this.phoneReady(task, name);
    if (verifyObservation) await verifyObservation(null, route);
    if (action) {
      task.actionCount++;
      if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
    }
    task.steps.push({
      time: now(),
      name,
      device: args.device || null,
      status: 'running',
      ...(automatic ? { automatic: true } : {}),
      ...(batchId ? { batchId } : {}),
    });
    const step = task.steps.at(-1);
    const startedAt = performance.now();
    this.changed();
    let result;
    try {
      if (name === 'mobile_wait_for_element') {
        result = (await this.waitForPhoneElement(task, args, { batchId })).result;
      } else {
        const options = {
          signal: this.taskAbort.signal,
          recordScreenshots: !experienceCall,
          imageBackend: experienceCall ? 'adb' : undefined,
          phoneAction: {
            task,
            ownership,
            beforeDispatch,
            check: () => {
              guard?.();
              signal.throwIfAborted();
              if (this.activeTask !== task || this.closing || task.status === 'stopping')
                throw Error(tr('host.taskStoppedFurther'));
              if (action && (this.manual || this.takingOver || ownership !== (this.ownershipRevision || 0)))
                throw Error(tr('host.phoneChangedDuringManual'));
              if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
              if (task.scheduled) this.schedules.checkConnection(task);
              if (args.device) this.assertTaskPhoneIdentity(task, args.device);
            },
          },
          onTiming: (timing) => {
            step.timing = timing;
            recordPhoneTiming(task, name, timing);
          },
          ...(name === 'mobile_type_keys'
            ? { around: (dispatch) => this.device.input.type(args.device, dispatch) }
            : {}),
        };
        let dispatch;
        if (route?.mode === 'image') {
          dispatch = this.imagePhoneCall(task, name, args, options, route);
        } else if (replaceText) {
          throw Error(tr('host.invalidPhoneTool'));
        } else if (isImageRef(args.ref)) {
          throw phonePageChanged();
        } else if (
          name === 'mobile_get_device_info' ||
          name === 'mobile_open_settings' ||
          name === 'mobile_fill_saved_password' ||
          name === 'mobile_get_app_info'
        ) {
          this.taskAbort.signal.throwIfAborted();
          const nativeAt = performance.now();
          if (name === 'mobile_open_settings') this.mobile.fastReader?.markDirty(args.device);
          dispatch = (
            name === 'mobile_fill_saved_password'
              ? this.fillSavedPhonePassword(task, args.device)
              : name === 'mobile_get_app_info'
                ? this.appInfo.get(args.device, args, this.taskAbort.signal)
                : name === 'mobile_get_device_info'
                  ? this.device.getDeviceInfo(args.device, this.taskAbort.signal)
                  : this.device.openSettings(args.device, args)
          )
            .then((value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] }))
            .finally(() =>
              options.onTiming({
                queueMs: 0,
                connectMs: 0,
                toolMs: performance.now() - nativeAt,
                backend: 'adb',
              }),
            );
        } else dispatch = this.mobile.call(name, args, options);
        this.dispatchedPhoneCall = dispatch;
        try {
          result = await dispatch;
          if (name === 'mobile_open_settings' && !result.isError)
            this.mobile.touch?.noteNativeNavigation(task, args.device, ownership, name);
          if (name === 'mobile_fill_saved_password') this.mobile.touch?.invalidate(task, args.device);
        } finally {
          if (this.dispatchedPhoneCall === dispatch) this.dispatchedPhoneCall = null;
        }
      }
      if (name === 'mobile_list_elements_on_screen') {
        if (route?.mode !== 'image') result = observePageState(result);
        if (verifyObservation) result = await verifyObservation(result, route);
      }
      if (name === 'mobile_list_elements_on_screen' && route?.mode !== 'image') {
        if (
          !skipPassword &&
          (result.content || []).some(
            (part) =>
              part.type === 'text' &&
              /password|lockPassword|button_use_credential|使用数字密码/i.test(part.text),
          )
        ) {
          const credential = await this.fillSavedPhonePassword(task, args.device);
          if (credential.submitted) {
            task.actionCount++;
            this.invalidatePhoneImage(args.device);
            this.mobile.touch?.invalidate(task, args.device);
            const fresh = await this.phoneCall(task, name, args, {
              automatic: true,
              observe: false,
              skipPassword: true,
            });
            result = {
              ...fresh,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    savedCredential: credential,
                    next: 'Saved system credential was submitted locally; verify the current page and actual outcome.',
                  }),
                },
                ...(fresh.content || []),
              ],
            };
          }
        }
        if (!verifyObservation && (await this.phoneNetwork.offerIfNeeded(task, name, args, result)))
          result = await this.phoneCall(task, name, args, { automatic: true, observe: false });
      }
      if (this.device.input.issues.has(args.device))
        await this.agentCall('request_takeover', {
          device: args.device,
          question: tr('host.textEnteredSwitch'),
        });
      if (PHONE_ACTION_TOOLS.has(name)) {
        this.invalidatePhoneImage(args.device);
        const checkingAt = performance.now();
        let status;
        try {
          status = experienceCall
            ? await this.device.status(args.device, { lightweight: true })
            : await this.device.sleepDisplay(args.device, { bestEffort: true });
        } finally {
          step.screenCheckMs = performance.now() - checkingAt;
          recordTiming(task, 'screenCheck', step.screenCheckMs);
        }
        const saved = this.unlocks.snapshot()[args.device];
        if (!experienceCall && status?.locked === true && saved?.hasPassword && !saved.blocked)
          status = await this.unlockPhone(args.device, status, this.taskAbort.signal);
        if (args.device === this.state.serial) this.deviceStatus = status;
        if (!experienceCall && status?.locked === true) {
          const question = tr('host.phoneLockedLast');
          if (isCheckinTask(task)) this.schedules.needsAttention(task, question);
          throw Object.assign(new Error(question), { code: 'PHONE_LOCKED' });
        }
      }
      step.status =
        result.structuredContent?.action?.outcome === 'unknown'
          ? 'unknown'
          : result.isError
            ? 'failed'
            : 'completed';
      step.summary = (result.content || [])
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
        .slice(0, 4000);
      if (action)
        this.appExperience?.action(
          task,
          args.device,
          ownership,
          name,
          args,
          step.status === 'completed',
          experienceBinding,
        );
      if (name === 'mobile_list_elements_on_screen') {
        const { snapshot, state } = appExperienceEvidence(this, task, args.device, result);
        this.appExperience?.observe(task, args.device, ownership, snapshot, state, experienceBinding);
      }
      if (result.isError) this.log('phone', tr('host.returnedError', { p0: name }));
      this.changed();
    } catch (error) {
      if (action && error.code !== 'PHONE_PAGE_CHANGED')
        this.appExperience?.action(task, args.device, ownership, name, args, false, experienceBinding);
      step.status = error.code === 'PHONE_PAGE_CHANGED' ? 'failed' : 'unknown';
      step.summary = cleanError(error);
      this.changed();
      if (
        error.code !== 'PHONE_PAGE_CHANGED' ||
        name !== TAP ||
        route?.mode !== 'image' ||
        !shouldObserve ||
        experienceCall
      )
        throw error;
      result = {
        isError: true,
        content: [{ type: 'text', text: step.summary }],
        structuredContent: { action: { outcome: 'not_sent' } },
      };
    } finally {
      step.endedAt = now();
      step.durationMs = performance.now() - startedAt;
    }
    const uncertain = result.structuredContent?.action?.outcome === 'unknown';
    if (
      shouldObserve &&
      !this.taskAbort.signal.aborted &&
      (!result.isError || uncertain || result.structuredContent?.action?.outcome === 'not_sent')
    )
      return this.appendPhoneObservation(task, args.device, result, batchId);
    return result;
  },

  async imagePhoneCall(task, name, args, options, route) {
    const started = performance.now();
    let inputTiming;
    let targetRefreshed = false;
    try {
      options.phoneAction?.check();
      if (name === 'mobile_list_elements_on_screen') {
        try {
          return await this.imageReader.read(
            task.id,
            args.device,
            args.format,
            options.signal,
            route.focus?.key,
            { backend: options.imageBackend },
          );
        } catch (error) {
          options.signal.throwIfAborted();
          return {
            isError: true,
            content: [{ type: 'text', text: tr('host.phoneVisualReadFailed') }],
            structuredContent: { uiSnapshot: { backend: 'image' } },
          };
        }
      }
      if (name === 'mobile_take_screenshot') {
        if (task.model?.vision === false)
          return { isError: true, content: [{ type: 'text', text: tr('host.phoneVisualNeedsModel') }] };
        const screen = await this.imageReader.screenshot(
          task.id,
          args.device,
          options.signal,
          route.focus?.key,
        );
        this.receiveScreenshot({
          serial: args.device,
          data: screen.data,
          mimeType: screen.mimeType,
          capturedAt: screen.capturedAt,
        });
        return {
          content: [
            {
              type: 'text',
              text: `Screenshot is ${screen.width}x${screen.height}. Screen coordinates are ${screen.inputWidth}x${screen.inputHeight}. Multiply screenshot x by ${screen.inputWidth / screen.width} and y by ${screen.inputHeight / screen.height} for taps.`,
            },
            { type: 'image', data: screen.data, mimeType: screen.mimeType },
          ],
        };
      }
      if (name === 'mobile_fill_saved_password')
        return { isError: true, content: [{ type: 'text', text: tr('host.phoneImageCredentialManual') }] };
      if (name === 'mobile_type_keys' && args.replace !== undefined)
        return await replaceImageText(
          this.device,
          this.mobile,
          this.imageReader,
          args,
          {
            ...options,
            onTiming: (timing) => {
              inputTiming = timing;
            },
          },
          route.focus?.key,
        );
      if (!pointTools.has(name) || (args.ref !== undefined && !isImageRef(args.ref)))
        throw phonePageChanged();
      const refresh =
        name === TAP && !options.phoneAction?.beforeDispatch
          ? {
              onRefresh: () => {
                targetRefreshed = true;
              },
            }
          : undefined;
      const resolvePoint = async () => {
        const point =
          args.ref === undefined
            ? await this.imageReader.resolveCoordinates(
                task.id,
                args.device,
                args.x,
                args.y,
                options.signal,
                route.focus?.key,
                refresh,
              )
            : await this.imageReader.resolve(
                task.id,
                args.device,
                args.ref,
                options.signal,
                route.focus?.key,
                refresh,
              );
        options.phoneAction?.check();
        if (this.activeTask !== task || this.manual || this.takingOver || options.signal.aborted)
          throw Error(tr('host.phoneChangedDuringManual'));
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
        this.imageReader.forget(args.device);
        return point;
      };
      if (options.phoneAction && this.mobile.touch?.state(task, args.device, options.phoneAction.ownership))
        return await this.mobile.call(name, args, {
          ...options,
          onTiming: (timing) => {
            inputTiming = timing;
          },
          resolvePoint,
          visualPage: async () => {
            const frame = await this.imageReader.frame(args.device, options.signal, 'adb', route.focus?.key);
            return frame.hash;
          },
        });
      const { ref, ...input } = args;
      return await this.mobile.call(
        name,
        { ...input, ...(await resolvePoint()) },
        {
          ...options,
          onTiming: (timing) => {
            inputTiming = timing;
          },
        },
      );
    } finally {
      options.onTiming({
        ...inputTiming,
        backend: 'image',
        toolMs: performance.now() - started,
        ...(targetRefreshed && { targetRefreshed }),
      });
    }
  },

  async appendPhoneObservation(task, device, result, batchId) {
    const startedAt = performance.now();
    const uncertain = result.structuredContent?.action?.outcome === 'unknown';
    try {
      const observation = await this.phoneCall(
        task,
        'mobile_list_elements_on_screen',
        { device },
        { automatic: true, batchId, observe: false, skipPassword: uncertain },
      );
      return {
        ...result,
        structuredContent: {
          ...result.structuredContent,
          ...(observation.structuredContent?.uiSnapshot
            ? { uiSnapshot: observation.structuredContent.uiSnapshot }
            : {}),
          ...(observation.structuredContent?.pageState
            ? { pageState: observation.structuredContent.pageState }
            : {}),
        },
        content: [
          ...(result.content || []),
          {
            type: 'text',
            text: observation.isError
              ? tr(uncertain ? 'host.phoneActionOutcomeUnknown' : 'host.actionCompletedResult')
              : `[Current UI: device=${device}, capturedAt=${now()}]`,
          },
          ...(observation.content || []),
        ],
      };
    } catch (error) {
      if (this.taskAbort.signal.aborted || this.activeTask !== task) throw error;
      // The gesture is already done. A read failure must never invite replay
      // of a send/purchase/toggle that may have succeeded.
      return {
        ...result,
        content: uncertain
          ? result.content
          : [...(result.content || []), { type: 'text', text: tr('host.actionCompletedResult') }],
      };
    } finally {
      recordTiming(task, 'postActionObservation', performance.now() - startedAt);
    }
  },

  async tapTarget(task, args) {
    const ownership = this.ownershipRevision || 0;
    args = this.phoneArguments(task, tapToolName, args);
    validateTap(args);
    if (args.target) validateWait({ target: args.target });
    const read = () =>
      this.phoneCall(task, 'mobile_list_elements_on_screen', { device: args.device }, { automatic: true });
    const first = await read();
    if (first.isError) return first;
    const elements = observationElements(first);
    const fallback = (reason, result = first) => ({
      ...result,
      content: [{ type: 'text', text: tr('host.tapPerformedMain') }, ...(result.content || [])],
      structuredContent: { decision: { source: 'main', reason, acted: false } },
    });
    const exact =
      args.target && args.target.exact !== false
        ? matchingElements(elements, args.target, { actionable: true })
        : [];
    const image = first.structuredContent?.uiSnapshot?.backend === 'image';
    if (image && (exact.length !== 1 || exact[0].confidence < 80)) return fallback('visual_target_uncertain');
    if (image) {
      if (ownership !== (this.ownershipRevision || 0)) return fallback('page_changed', first);
      const result = await this.phoneCall(task, 'mobile_click_on_screen_at_coordinates', {
        device: args.device,
        ref: exact[0].ref,
      });
      return {
        ...result,
        structuredContent: {
          ...result.structuredContent,
          decision: { source: 'rules', acted: !result.isError },
        },
      };
    }
    let selected, selection;
    if (exact.length === 1) {
      selected = exact[0];
      selection = { source: 'rules' };
    } else {
      if (!task.decisionModel?.enabled) return fallback('disabled');
      const candidates = decisionCandidates(
        args.target ? matchingElements(elements, args.target, { actionable: true }) : elements,
      );
      if (!candidates.length) return fallback('no_candidates');
      const state = decisionState(elements, candidates, args.goal);
      const criteria = Object.fromEntries(state.controls.map((c) => [c.id, JSON.stringify(c)]));
      criteria.none = 'No suitable visible control, uncertain identity, or another step is required';
      const started = performance.now();
      try {
        this.dataSharing.assert(task.model, task.decisionModel);
        selection = await this.decisionModel.choose(task.decisionModel, state, criteria, {
          signal: this.taskAbort.signal,
        });
      } finally {
        recordTiming(task, 'decisionModel', performance.now() - started);
      }
      await this.phoneReady(task, tapToolName);
      if (selection.source !== 'decision') return fallback(selection.reason, await read());
      selected = candidates[Number(selection.choice.slice(1))];
      if (!selected) return fallback('invalid_answer');
    }
    // Re-read after inference, under the same phone transaction. Never dispatch
    // a coordinate chosen from a page which changed while the service was busy.
    const fresh = await read();
    if (fresh.isError) return fallback('observation_failed', fresh);
    if (first.structuredContent?.uiSnapshot?.backend !== fresh.structuredContent?.uiSnapshot?.backend)
      return fallback('page_changed', fresh);
    const current = observationElements(fresh);
    if (decisionSignature(elements) !== decisionSignature(current)) return fallback('page_changed', fresh);
    selected = current[elements.indexOf(selected)];
    await this.phoneReady(task, tapToolName);
    const status = await this.device.sleepDisplay(args.device, { bestEffort: true });
    if (ownership !== (this.ownershipRevision || 0)) return fallback('page_changed', fresh);
    if (status?.locked !== false) return fallback('device_unready', fresh);
    const target = isFastRef(selected.ref)
      ? { ref: selected.ref }
      : {
          x: Math.round(selected.rect.x + selected.rect.width / 2),
          y: Math.round(selected.rect.y + selected.rect.height / 2),
        };
    const result = await this.phoneCall(task, 'mobile_click_on_screen_at_coordinates', {
      device: args.device,
      ...target,
    });
    return {
      ...result,
      structuredContent: { ...result.structuredContent, decision: { ...selection, acted: !result.isError } },
    };
  },

  async batchPhoneCall(task, args) {
    const ownership = this.ownershipRevision || 0;
    args = this.phoneArguments(task, BATCH_TOOL, args);
    const steps = validateBatch(args, args.device);
    const batch = {
      time: now(),
      name: BATCH_TOOL,
      device: args.device,
      status: 'running',
      batchId: randomUUID(),
    };
    task.steps.push(batch);
    const startedAt = performance.now();
    let completed = 0,
      latestObservation = null,
      needsObservation = true;
    try {
      for (const step of steps) {
        if (ownership !== (this.ownershipRevision || 0)) throw phonePageChanged();
        let actionArgs = step.arguments;
        if (step.target) {
          const found = await this.waitForPhoneElement(
            task,
            { device: args.device, target: step.target, timeoutMs: step.timeoutMs },
            { actionable: true, batchId: batch.batchId },
          );
          latestObservation = found.result;
          if (!found.element) {
            needsObservation = false;
            throw Error(
              found.result.structuredContent?.pageState?.kind === 'blocked'
                ? tr('host.systemDialogBlocks')
                : tr('host.timedWaitingTarget'),
            );
          }
          const element = found.element;
          actionArgs =
            isFastRef(element.ref) || isImageRef(element.ref)
              ? { ...actionArgs, ref: element.ref }
              : {
                  ...actionArgs,
                  x: Math.round(element.rect.x + element.rect.width / 2),
                  y: Math.round(element.rect.y + element.rect.height / 2),
                };
        }
        if (ownership !== (this.ownershipRevision || 0)) throw phonePageChanged();
        const result = await this.phoneCall(task, step.name, actionArgs, {
          batchId: batch.batchId,
          observe: false,
        });
        if (result.structuredContent?.action?.outcome === 'unknown')
          throw Object.assign(Error(tr('host.phoneActionOutcomeUnknown')), { code: 'PHONE_ACTION_UNKNOWN' });
        if (result.isError) throw Error(tr('host.phoneActionFailed'));
        completed++;
      }
      if (args.waitFor) {
        const found = await this.waitForPhoneElement(
          task,
          { device: args.device, target: args.waitFor, timeoutMs: args.timeoutMs },
          { batchId: batch.batchId },
        );
        batch.status = found.element ? 'completed' : 'unknown';
        batch.summary = found.element
          ? tr('host.completedActions', { p0: completed, p1: steps.length })
          : tr('host.actionsCompletedDestination');
        return {
          ...found.result,
          isError: !found.element,
          content: [{ type: 'text', text: batch.summary }, ...(found.result.content || [])],
          structuredContent: {
            ...found.result.structuredContent,
            batch: { completed, total: steps.length, postcondition: !!found.element },
          },
        };
      }
      batch.status = 'completed';
      batch.summary = tr('host.completedActions', { p0: completed, p1: steps.length });
      const result = {
        content: [{ type: 'text', text: batch.summary }],
        structuredContent: { batch: { completed, total: steps.length } },
      };
      if (args.listElementsAtEnd !== false && !this.taskAbort.signal.aborted)
        return await this.appendPhoneObservation(task, args.device, result, batch.batchId);
      return result;
    } catch (error) {
      batch.status = 'unknown';
      batch.summary = tr('host.completedActionsCurrent', { p0: completed, p1: steps.length });
      if (this.taskAbort.signal.aborted || this.activeTask !== task) throw error;
      if (error.code === 'PHONE_LOCKED') {
        needsObservation = false;
        latestObservation = null;
      }
      if (needsObservation) {
        try {
          latestObservation = await this.phoneCall(
            task,
            'mobile_list_elements_on_screen',
            { device: args.device },
            { automatic: true, batchId: batch.batchId, skipPassword: error.code === 'PHONE_ACTION_UNKNOWN' },
          );
        } catch (readError) {
          if (this.taskAbort.signal.aborted || this.activeTask !== task) throw readError;
          latestObservation = null;
        }
      }
      return {
        isError: true,
        content: [
          { type: 'text', text: batch.summary },
          { type: 'text', text: cleanError(error) },
          ...(latestObservation?.content || []),
        ],
        structuredContent: {
          batch: {
            completed,
            total: steps.length,
            postcondition: false,
            ...(error.code === 'PHONE_ACTION_UNKNOWN' ? { uncertainStep: completed + 1 } : {}),
          },
          ...(latestObservation?.structuredContent?.pageState
            ? { pageState: latestObservation.structuredContent.pageState }
            : {}),
        },
      };
    } finally {
      batch.endedAt = now();
      batch.durationMs = performance.now() - startedAt;
      this.changed();
    }
  },

  async waitForPhoneElement(task, args, { actionable = false, batchId } = {}) {
    validateWait(args);
    const started = performance.now();
    const initialPause = task.performance?.stages.manualWait?.totalMs || 0;
    const activeElapsed = () =>
      Math.max(
        0,
        performance.now() - started - ((task.performance?.stages.manualWait?.totalMs || 0) - initialPause),
      );
    let previous = null,
      last,
      count = 0;
    try {
      for (let attempts = 0; attempts < 32; attempts++) {
        await this.phoneReady(task, 'mobile_list_elements_on_screen');
        last = await this.phoneCall(
          task,
          'mobile_list_elements_on_screen',
          { device: args.device },
          { automatic: true, batchId, observe: false },
        );
        if (last.isError) throw Error(tr('host.cannotReadPage'));
        const elements = observationElements(last);
        const image = last.structuredContent?.uiSnapshot?.backend === 'image';
        const matches = matchingElements(elements, args.target, { actionable }).filter(
          (element) => !image || !actionable || element.confidence >= 80,
        );
        count = matches.length;
        if (actionable && count > 1) throw Error(tr('host.severalControlsMatch'));
        const pageState = last.structuredContent?.pageState || androidPageState(elements);
        if (!count && pageState.kind === 'blocked')
          return {
            element: null,
            result: {
              ...last,
              structuredContent: {
                ...last.structuredContent,
                matched: false,
                matchCount: 0,
                elapsedMs: activeElapsed(),
                reason: 'blocked',
                pageState,
              },
            },
          };
        const signature = matches.length
          ? JSON.stringify(
              matches.map(({ identifier, text, label, type, rect }) => ({
                identifier,
                text,
                label,
                type,
                rect,
              })),
            )
          : null;
        const trustedSettled =
          last.structuredContent?.uiSnapshot?.backend === 'android-rpc' &&
          last.structuredContent.uiSnapshot.settled === true &&
          matches.every((e) => isFastRef(e.ref));
        const uniqueVisualMatch = image && count === 1 && matches[0].confidence >= 80;
        if (signature && (signature === previous || trustedSettled || uniqueVisualMatch)) {
          return {
            element: matches[0],
            result: {
              content: [{ type: 'text', text: tr('host.targetReady') }, ...(last.content || [])],
              structuredContent: {
                ...last.structuredContent,
                matched: true,
                matchCount: count,
                elapsedMs: activeElapsed(),
              },
            },
          };
        }
        previous = signature;
        if (activeElapsed() >= (args.timeoutMs || 2000)) break;
        await pause(Math.min(60, Math.max(1, (args.timeoutMs || 2000) - activeElapsed())), undefined, {
          signal: this.taskAbort.signal,
        });
      }
      return {
        element: null,
        result: {
          content: [{ type: 'text', text: tr('host.timedWaitingTarget') }, ...(last?.content || [])],
          structuredContent: { matched: false, matchCount: count, elapsedMs: activeElapsed() },
        },
      };
    } finally {
      recordTiming(task, 'conditionWait', activeElapsed());
    }
  },
};
