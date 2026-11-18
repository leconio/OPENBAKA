import { packageFile } from './dependencies.mjs';
import { t as tr, setLocale } from '../../i18n/src/index.mjs';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import {
  StateStore,
  Store,
  cleanError,
  now,
  publicTask,
  redactDiagnosticPaths,
  safeName,
} from './storage.mjs';
import { DeviceManager } from './device.mjs';
import { PhoneMirror } from './mirror.mjs';
import { RemoteAccess, remoteAccessTool } from './remote-access.mjs';
import { MobileClient, ACTION_TOOLS, ALLOWED_TOOLS } from './mobile.mjs';
import { DshRuntime } from './runtime.mjs';
import { Channels } from './channels.mjs';
import { ChannelMessages } from './channels/messages.mjs';
import { taskReceipt } from './task-receipts.mjs';
import { beginIntervention, resumableIntervention } from './task-intervention.mjs';
import { abortableWait } from './abortable-wait.mjs';
import { inputPending, recoverPendingInputs } from './channels/input.mjs';
import { ConversationAgent } from './conversation-agent.mjs';
import { TaskMemory, memoryTools } from './task-memory.mjs';
import { AppExperience } from './app-experience.mjs';
import { conversationHandoff, isStopRequest } from './conversation-context.mjs';
import { EngramMemoryIndex } from './engram-memory.mjs';
import { TaskMemoryLearning, extractTaskMemories } from './memory-learning.mjs';
import { QueuedMessages } from './queued-messages.mjs';
import { chatActionRequest, chatTaskStatus, inputRequestChanged } from './channels/task-messages.mjs';
import { networkChoices } from './channels/network-confirmation.mjs';
import { availablePhones, validatePhoneChoice } from './routing.mjs';
import { WirelessPairing } from './wireless.mjs';
import { SkillLibrary } from './skills.mjs';
import { PhoneUnlocks } from './unlock.mjs';
import { ModelProfiles, modelFingerprint } from './model-profiles.mjs';
import { conversationTurns } from '../../shared/src/conversations.mjs';
import { createState, migrateState } from './state/create-state.mjs';
import { PhoneImageReader } from './phone-image-reader.mjs';
import { PhoneTouch } from './phone-touch.mjs';
import { createSnapshot } from './state/snapshot.mjs';
import { createCommandRegistry } from './commands/registry.mjs';
import { methods as modelMethods, handle as handleModelCommand } from './commands/model.mjs';
import { methods as onboardingMethods, handle as handleOnboardingCommand } from './commands/onboarding.mjs';
import { methods as settingsMethods, handle as handleSettingsCommand } from './commands/settings.mjs';
import { methods as wechatMethods, handle as handleWechatCommand } from './commands/wechat.mjs';
import { methods as dataMethods, handle as handleDataCommand } from './commands/data.mjs';
import {
  methods as phoneNetworkMethods,
  handle as handlePhoneNetworkCommand,
} from './commands/phone-network.mjs';
import { methods as deviceMethods, handle as handleDeviceCommand } from './commands/device.mjs';
import { methods as screenMethods, handle as handleScreenCommand } from './commands/screen.mjs';
import { methods as taskMethods, handle as handleTaskCommand } from './commands/task.mjs';
import { methods as skillsMethods, handle as handleSkillsCommand } from './commands/skills.mjs';
import { methods as systemMethods, handle as handleSystemCommand } from './commands/system.mjs';
import { methods as privacyMethods, handle as handlePrivacyCommand } from './commands/privacy.mjs';
import { AttachmentStore, attachmentTools } from './attachments.mjs';
import { normalizeNetworkProxy } from './network-proxy.mjs';
import { PhoneNetwork } from './phone-network.mjs';
import { readDistribution } from '../../shared/src/distribution.mjs';
import { DataSharing } from './data-sharing.mjs';

import { performance } from 'node:perf_hooks';
import {
  BATCH_TOOL,
  phoneToolDefinitions,
  validateBatch,
  validateWait,
  HOST_TOOLS,
  PHONE_ACTION_TOOLS,
} from './phone-tools.mjs';
import { recordTiming, recordPhoneTiming, recordModelTiming, recordAgentCall } from './performance.mjs';
import { AndroidReader } from './android-reader.mjs';
import { validateShortcut } from './android-shortcuts.mjs';
import { observationElements, matchingElements, normalizeHierarchy } from './android-observation.mjs';
import { isFastRef } from './android-reader.mjs';
import { setTimeout as pause } from 'node:timers/promises';
import { AppInfo, validateAppQuery } from './app-info.mjs';
import { androidPageState, observePageState } from './android-page-state.mjs';
import {
  DecisionModel,
  decisionDefaults,
  tapToolName,
  validateTap,
  decisionCandidates,
  decisionState,
  decisionSignature,
} from './decision-model.mjs';
import { MediaService, mediaTools } from './media.mjs';
import { AppSetup, appSetupTools, installSkillId, isAppSetupTool } from './app-setup.mjs';
import { ScheduledTasks, checkinReportTool } from './scheduled-tasks.mjs';
import { scheduleTools, isScheduleTool, isCheckinTask } from './schedule-tools.mjs';
import {
  Workspace,
  workspaceTools,
  isWorkspaceTool,
  isScriptSchedule,
  isLocalSchedule,
  scriptSucceeded,
} from './workspace.mjs';

import { terminalStatuses as ended } from '../../shared/src/task-status.mjs';
const callExec = promisify(execFile);
const mediaPhoneMethods = new Map([
  ['media_import_device', 'importDevice'],
  ['media_capture_start', 'start'],
  ['media_capture_stop', 'stop'],
]);
const attachmentIds = (tasks) =>
  tasks.flatMap((task) =>
    [
      ...(task.attachments || []),
      ...(task.mediaFiles || []),
      ...(task.outputFiles || []),
      ...(task.updates || []).flatMap((update) => update.attachments || []),
    ]
      .map((file) => file.id)
      .filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)),
  );
import { taskMethodBindings } from './app-host/task.mjs';
import { phoneMethods } from './app-host/phone.mjs';
import { runtimeMethods } from './app-host/runtime.mjs';
import { attachmentsMethods } from './app-host/attachments.mjs';
const hostCommands = createCommandRegistry([
  { methods: modelMethods, handle: handleModelCommand },
  { methods: onboardingMethods, handle: handleOnboardingCommand },
  { methods: settingsMethods, handle: handleSettingsCommand },
  { methods: wechatMethods, handle: handleWechatCommand },
  { methods: dataMethods, handle: handleDataCommand },
  { methods: phoneNetworkMethods, handle: handlePhoneNetworkCommand },
  { methods: deviceMethods, handle: handleDeviceCommand },
  { methods: screenMethods, handle: handleScreenCommand },
  { methods: taskMethods, handle: handleTaskCommand },
  { methods: skillsMethods, handle: handleSkillsCommand },
  { methods: systemMethods, handle: handleSystemCommand },
  { methods: privacyMethods, handle: handlePrivacyCommand },
]);
export class AppHost extends EventEmitter {
  constructor({ root, dataDir, vault, applyNetworkProxy = () => {}, decodePhoneFrame }) {
    super();
    Object.assign(this, { root, dataDir, vault, applyNetworkProxy });
    this.distribution = readDistribution(root);
    this.dataSharing = new DataSharing(this);
    this.store = new StateStore(dataDir);
    this.images = this.store.images;
    this.networkStore = new Store(dataDir, 'network.json');
    this.attachments = new AttachmentStore(dataDir);
    const storeEdition = this.distribution.edition === 'microsoft-store';
    this.workspace = new Workspace({ dataDir, attachments: this.attachments });
    this.memory = new TaskMemory(dataDir, vault, { index: new EngramMemoryIndex({ root, dataDir, vault }) });
    this.memoryLearning = new TaskMemoryLearning();
    this.appExperience = new AppExperience(dataDir, vault);
    this.dialogue = new ConversationAgent(this);
    this.skills = new SkillLibrary(
      dataDir,
      new Map([[installSkillId, path.join(import.meta.dirname, 'builtin-skills', 'install-app')]]),
    );
    this.modelProfiles = new ModelProfiles({ vault, read: () => this.state.models, storeEdition });
    this.decisionModel = new DecisionModel({ vault, storeEdition });
    this.schedules = new ScheduledTasks(this);
    this.modelChecks = new Map();
    this.logs = [];
    this.devices = [];
    this.remoteAccess = new RemoteAccess(this);
    this.queuePaused = false;
    this.savingSubmissions = new Set();
    this.channelMessages = new ChannelMessages(this);
    this.queuedMessages = new QueuedMessages(this);
    this.service = { status: 'stopped', error: null };
    this.gateToken = randomUUID();
    this.device = new DeviceManager({
      root,
      dataDir,
      config: () => this.state.settings,
      log: (...args) => this.log(...args),
    });
    this.phoneNetwork = new PhoneNetwork(this);
    this.previewUnlocks = new Map();
    this.manualPhoneCalls = 0;
    this.localManual = false;
    this.idleControlSubmissions = new WeakMap();
    this.mirror = new PhoneMirror(
      this.device,
      (frame) => this.emit('mirror', frame),
      (serial, signal) => this.inspectPreviewUnlock(serial, signal),
    );
    this.imageMirror = new PhoneMirror(this.device, () => {});
    this.decodePhoneFrame = decodePhoneFrame;
    this.imageReader = new PhoneImageReader(this.device, (...args) => this.capturePhoneImage(...args));
    this.mobile = new MobileClient({
      dataDir,
      device: this.device,
      adbPath: () => this.device.adbPath(),
      log: (...args) => this.log(...args),
      onScreenshot: (screen) => this.receiveScreenshot(screen),
      touch: process.env.KAKA_PHONE_TOUCH_PACING === '1' ? new PhoneTouch(this.device) : null,
      fastReader: new AndroidReader({
        device: this.device,
        enabled: () =>
          process.env.KAKA_PHONE_FAST_READ !== '0' && this.state?.settings.phoneFastRead !== false,
      }),
    });
    this.device.credentialReader = async (serial, signal) => {
      try {
        const read = await this.mobile.fastReader?.read(serial, 'raw', { signal });
        if (!read) return null;
        const raw = JSON.parse(read.result.content.find((part) => part.type === 'text').text);
        return normalizeHierarchy(raw).elements;
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    };
    this.appInfo = new AppInfo({
      device: this.device,
      inventory: (device, signal) =>
        this.mobile.call('mobile_list_apps', { device }, { signal, releaseAutomation: true }),
    });
    this.appSetup = new AppSetup({
      device: this.device,
      appInfo: this.appInfo,
      mobile: this.mobile,
      dataDir: this.dataDir,
    });
    this.servicesWanted = false;
    this.serviceEpoch = 0;
    this.media = new MediaService({ dataDir, attachments: this.attachments, device: this.device, vault });
    this.contexts = new Map();
    this.taskPhoneIdentities = new WeakMap();
    this.unlocks = new PhoneUnlocks({
      device: this.device,
      devices: () => this.devices,
      vault,
      read: () => this.state.deviceUnlocks || {},
      write: async (next) => {
        const previous = this.state.deviceUnlocks;
        this.state.deviceUnlocks = next;
        try {
          await this.persist();
        } catch (error) {
          this.state.deviceUnlocks = previous;
          throw error;
        }
        this.changed();
      },
    });
    this.wireless = new WirelessPairing({
      device: this.device,
      changed: () => this.changed(),
      connected: () => this.refreshDevices(),
    });
  }
  async initialize() {
    const saved = await this.store.load();
    await this.workspace.initialize();
    await this.appSetup.initialize().catch((error) => this.log('install', error));
    await this.appExperience.initialize().catch((error) => this.log('experience', error));
    this.state = createState(saved);
    migrateState(this.state);
    setLocale(
      this.state.settings.language,
      process.env.KAKA_SYSTEM_LOCALE || Intl.DateTimeFormat().resolvedOptions().locale,
    );
    const network = await this.networkStore.load();
    try {
      this.networkProxy = normalizeNetworkProxy(network);
    } catch (error) {
      this.networkProxy = null;
      this.log('network', cleanError(error));
    }
    this.applyNetworkProxy(this.networkProxy);
    await this.skills.initialize().catch((error) => {
      this.skills.issues = [{ id: 'skills', error: cleanError(error) }];
    });
    try {
      this.skills.bind(this.state.draftSkill);
    } catch {
      this.state.draftSkill = { mode: 'auto' };
    }
    const interrupted = [];
    for (const task of this.state.tasks) {
      recoverPendingInputs(task);
      delete task.maxSteps;
      delete task.maxMinutes;
      delete task.confirmationDevice;
      delete task.appInstallConfirmation;
      delete task.phoneNetworkRequest;
      if (task.delivery === 'sending') task.delivery = 'unknown';
      for (const part of Object.values(task.deliveryParts || {})) {
        if (part?.status !== 'sending') continue;
        part.status = 'unknown';
        if (task.delivery !== 'partial') task.delivery = 'unknown';
      }
      for (const update of task.updates || []) if (update.status === 'sending') update.status = 'unknown';
      if (ended.has(task.status)) continue;
      task.status = 'interrupted';
      task.endedAt ||= now();
      if (task.intervention?.status === 'waiting') {
        task.intervention.status = 'interrupted';
        task.intervention.resolvedAt = task.endedAt;
      }
      task.question = null;
      task.error = tr('common.lastOperationInterrupted');
      if (task.source && task.source !== 'desktop' && task.route) interrupted.push(task);
    }
    this.channels = new Channels(this);
    this.wechat = this.channels.get('wechat-clawbot');
    await fs.mkdir(path.join(this.dataDir, 'logs'), { recursive: true });
    if (this.store.blocked) return this.snapshot();
    await this.pruneLogs();
    await this.startGate();
    await this.refreshDevices().catch((e) => this.log('device', cleanError(e)));
    await this.device.input.recover();
    this.deviceWatch = setInterval(() => {
      if (!this.closing && !this.refreshing) {
        this.refreshing = true;
        this.refreshDevices({ ifChanged: true })
          .catch(() => {})
          .finally(() => (this.refreshing = false));
      }
    }, 2500);
    this.deviceWatch.unref();
    this.schedules.start();
    await this.persist();
    for (const task of this.state.tasks) this.images.compact(task);
    await this.pruneScreenshots();
    await this.pruneOrphanAttachments().catch((error) => this.log('storage', cleanError(error)));
    await this.remoteAccess.refreshConfiguration();
    this.screenshotWatch = setInterval(() => {
      if (!this.closing)
        this.pruneScreenshots()
          .then(() => this.changed())
          .catch((error) => this.log('storage', cleanError(error)));
    }, 6 * 3600000);
    this.screenshotWatch.unref();
    this.restoreChannels(interrupted).catch((error) => this.log('channels', error));
    return this.snapshot();
  }
  async restoreChannels(interrupted = []) {
    await this.channels.restore();
    if (this.closing) return;
    for (const task of interrupted) this.dialogue.backgroundEnded(task);
  }
  snapshot() {
    return createSnapshot(this);
  }
  changed() {
    this.channelMessages.schedule();
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      this.emit('state', this.snapshot());
    }, 35);
  }
  persist() {
    return this.store.save(this.state);
  }
  readScreenshot(screen) {
    return this.images.read(screen);
  }
  pruneScreenshots() {
    this.screenshotCleanup ||= this.cleanExpiredScreenshots().finally(() => {
      this.screenshotCleanup = null;
    });
    return this.screenshotCleanup;
  }
  async cleanExpiredScreenshots() {
    const days = this.state.settings.screenshotDays || 0;
    const cutoff = Date.now() - days * 86400000;
    const changes = [];
    const replace = (target, key, value) => {
      changes.push({ target, key, before: target[key], value });
      target[key] = value;
    };
    if (days)
      for (const task of this.state.tasks) {
        if (!ended.has(task.status)) continue;
        const expired = (screen) => screen && Date.parse(screen.capturedAt || task.endedAt) < cutoff;
        const retained = (task.screenshots || []).filter((screen) => !expired(screen));
        const removed = (task.screenshots || []).length - retained.length;
        if (removed) {
          replace(task, 'screenshots', retained);
          replace(task, 'expiredScreenshots', (task.expiredScreenshots || 0) + removed);
        }
        if (expired(task.contextScreen)) {
          replace(task, 'contextScreen', null);
        }
        for (const update of task.updates || [])
          if (expired(update.contextScreen)) {
            replace(update, 'contextScreen', null);
          }
      }
    if (changes.length)
      try {
        await this.store.save(this.state, { replaceBackup: true });
      } catch (error) {
        for (const change of changes)
          if (change.target[change.key] === change.value) change.target[change.key] = change.before;
        throw error;
      }
    let backup = {};
    try {
      backup = JSON.parse(this.store.backupText || '{}');
    } catch {}
    await this.images.prune([this.images.state(this.state), backup]);
  }
  log(component, message) {
    const entry = { time: now(), component, message: redactDiagnosticPaths(cleanError(message)) };
    this.logs.push(entry);
    if (this.logs.length > 800) this.logs.shift();
    this.logWrites = (this.logWrites || Promise.resolve())
      .catch(() => {})
      .then(() =>
        fs.appendFile(
          path.join(this.dataDir, 'logs', `diagnostic-${entry.time.slice(0, 10)}.jsonl`),
          JSON.stringify(entry) + '\n',
        ),
      )
      .catch(() => {});
    this.changed();
  }
  async pruneLogs() {
    const directory = path.join(this.dataDir, 'logs');
    const cutoff = Date.now() - this.state.settings.logDays * 86400000;
    for (const name of await fs.readdir(directory).catch(() => []))
      if (/^diagnostic-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && Date.parse(name.slice(11, 21)) < cutoff)
        await fs.unlink(path.join(directory, name));
    for (const name of await fs.readdir(this.dataDir).catch(() => [])) {
      if (!/^host-launch\.log(?:\.[12])?$/.test(name)) continue;
      const file = path.join(this.dataDir, name);
      const stat = await fs.lstat(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (stat?.isFile() && stat.mtimeMs < cutoff)
        await fs.unlink(file).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
    }
  }

  async command(method, args = {}) {
    if (this.store.blocked) {
      if (method === 'state') return this.snapshot();
      if (method === 'data.restoreBackup') return this.store.restore(args.file);
      throw new Error(tr('host.restoreLocalData'));
    }
    if (method.startsWith('channels.')) return this.channels.command(method, args);
    if (method.startsWith('schedule.')) return this.schedules.command(method, args);
    if (method === 'appExperience.list') return this.appExperience.desktopList();
    if (method === 'appExperience.manage') {
      const row = this.appExperience.desktopRecord(args.id);
      if (!row) throw Error(tr('host.appExperienceUnavailable'));
      const result = await this.appExperience.manage(row.scope, row.id, args.action, () => {
        if (this.closing) throw Error(tr('host.appExperienceUnavailable'));
      });
      this.changed();
      return result;
    }
    const command = hostCommands.get(method);
    if (command) return command(this, args);
    throw new Error(tr('host.unsupportedAction', { p0: method }));
  }

  async close({ onlyWhenIdle = false } = {}) {
    if (
      onlyWhenIdle &&
      (this.closing ||
        this.store.blocked ||
        this.manual ||
        this.activeTask ||
        this.savingSubmissions.size ||
        this.state.tasks.some((task) => !ended.has(task.status)))
    )
      return false;
    this.closing = true;
    await this.dialogue.close();
    await this.phoneNetwork.close();
    await this.remoteAccess.close();
    if (this.store.blocked) {
      await this.appSetup.close().catch((error) => this.log('install', error));
      await this.memory.close();
      return;
    }
    clearTimeout(this.wakeTimer);
    clearTimeout(this.changeTimer);
    clearInterval(this.deviceWatch);
    clearInterval(this.screenshotWatch);
    await this.screenshotCleanup?.catch(() => {});
    await this.schedules.close();
    this.wireless.cancel();
    this.contexts.clear();
    await this.channels.disconnectAll();
    await this.mirror.stop();
    await Promise.allSettled(this.previewUnlocks.values());
    await this.device.stopPreviews();
    await this.stopServices();
    await this.appExperience.chain;
    await this.appSetup.close().catch((error) => this.log('install', error));
    await this.memory.close();
    await this.attachmentCleanup?.catch(() => {});
    await this.persist();
    await this.logWrites;
    await new Promise((resolve) => this.server.close(resolve));
  }
}

for (const [name, method] of Object.entries({
  ...taskMethodBindings,
  ...phoneMethods,
  ...runtimeMethods,
  ...attachmentsMethods,
}))
  Object.defineProperty(AppHost.prototype, name, { value: method, writable: true, configurable: true });
