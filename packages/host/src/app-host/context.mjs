import { packageFile } from '../dependencies.mjs';
import { t as tr, setLocale } from '../../../i18n/src/index.mjs';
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
} from '../storage.mjs';
import { DeviceManager } from '../device.mjs';
import { PhoneMirror } from '../mirror.mjs';
import { RemoteAccess, remoteAccessTool } from '../remote-access.mjs';
import { MobileClient, ACTION_TOOLS, ALLOWED_TOOLS } from '../mobile.mjs';
import { DshRuntime } from '../runtime.mjs';
import { Channels } from '../channels.mjs';
import { ChannelMessages } from '../channels/messages.mjs';
import { taskReceipt } from '../task-receipts.mjs';
import { beginIntervention, resumableIntervention } from '../task-intervention.mjs';
import { abortableWait } from '../abortable-wait.mjs';
import { inputPending, recoverPendingInputs } from '../channels/input.mjs';
import { ConversationAgent } from '../conversation-agent.mjs';
import { TaskMemory, memoryTools, memoryScope } from '../task-memory.mjs';
import { conversationHandoff, isStopRequest } from '../conversation-context.mjs';
import { EngramMemoryIndex } from '../engram-memory.mjs';
import { TaskMemoryLearning, extractTaskMemories } from '../memory-learning.mjs';
import { QueuedMessages } from '../queued-messages.mjs';
import { chatActionRequest, chatTaskStatus, inputRequestChanged } from '../channels/task-messages.mjs';
import { networkChoices } from '../channels/network-confirmation.mjs';
import { availablePhones, validatePhoneChoice } from '../routing.mjs';
import { WirelessPairing } from '../wireless.mjs';
import { SkillLibrary } from '../skills.mjs';
import { PhoneUnlocks } from '../unlock.mjs';
import { ModelProfiles, modelFingerprint } from '../model-profiles.mjs';
import { conversationTurns } from '../../../shared/src/conversations.mjs';
import { createState, migrateState } from '../state/create-state.mjs';
import { createSnapshot } from '../state/snapshot.mjs';
import { createCommandRegistry } from '../commands/registry.mjs';
import { methods as modelMethods, handle as handleModelCommand } from '../commands/model.mjs';
import { methods as onboardingMethods, handle as handleOnboardingCommand } from '../commands/onboarding.mjs';
import { methods as settingsMethods, handle as handleSettingsCommand } from '../commands/settings.mjs';
import { methods as wechatMethods, handle as handleWechatCommand } from '../commands/wechat.mjs';
import { methods as dataMethods, handle as handleDataCommand } from '../commands/data.mjs';
import {
  methods as phoneNetworkMethods,
  handle as handlePhoneNetworkCommand,
} from '../commands/phone-network.mjs';
import { methods as deviceMethods, handle as handleDeviceCommand } from '../commands/device.mjs';
import { methods as screenMethods, handle as handleScreenCommand } from '../commands/screen.mjs';
import { methods as taskMethods, handle as handleTaskCommand } from '../commands/task.mjs';
import { methods as skillsMethods, handle as handleSkillsCommand } from '../commands/skills.mjs';
import { methods as systemMethods, handle as handleSystemCommand } from '../commands/system.mjs';
import { AttachmentStore, attachmentTools } from '../attachments.mjs';
import { normalizeNetworkProxy } from '../network-proxy.mjs';
import { PhoneNetwork } from '../phone-network.mjs';
import { performance } from 'node:perf_hooks';
import {
  BATCH_TOOL,
  phoneToolDefinitions,
  validateBatch,
  validateWait,
  HOST_TOOLS,
  PHONE_ACTION_TOOLS,
} from '../phone-tools.mjs';
import { recordTiming, recordPhoneTiming, recordModelTiming, recordAgentCall } from '../performance.mjs';
import { AndroidReader } from '../android-reader.mjs';
import { validateShortcut } from '../android-shortcuts.mjs';
import { observationElements, matchingElements, normalizeHierarchy } from '../android-observation.mjs';
import { isFastRef } from '../android-reader.mjs';
import { setTimeout as pause } from 'node:timers/promises';
import { AppInfo, validateAppQuery } from '../app-info.mjs';
import { androidPageState, observePageState } from '../android-page-state.mjs';
import {
  DecisionModel,
  decisionDefaults,
  tapToolName,
  validateTap,
  decisionCandidates,
  decisionState,
  decisionSignature,
} from '../decision-model.mjs';
import { MediaService, mediaTools } from '../media.mjs';
import { AppSetup, appSetupTools, installSkillId, isAppSetupTool } from '../app-setup.mjs';
import { ScheduledTasks, checkinReportTool } from '../scheduled-tasks.mjs';
import { scheduleTools, isScheduleTool, isCheckinTask } from '../schedule-tools.mjs';
import {
  Workspace,
  workspaceTools,
  isWorkspaceTool,
  isScriptSchedule,
  isLocalSchedule,
  scriptSucceeded,
} from '../workspace.mjs';
import { terminalStatuses as ended } from '../../../shared/src/task-status.mjs';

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

export {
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
};
