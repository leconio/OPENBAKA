import { languages } from '../../../i18n/src/index.mjs';
import { migrateOnboardingDone, normalizeOnboarding } from '../../../shared/src/onboarding.mjs';
import { decisionDefaults } from '../decision-model.mjs';
import { DEFAULT_MODEL_API } from '../model-profiles.mjs';
import { normalizePhoneObservationMode, phoneAppModes } from '../phone-observation.mjs';

export function createState(saved) {
  const models = saved?.models || [
    {
      id: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'deepseek-v4.1-flash:1017-cloud',
      vision: true,
    },
  ];
  return {
    settings: {
      language: 'system',
      theme: 'system',
      autoStart: true,
      closeBehavior: 'background',
      sendMode: 'enter',
      followUpBehavior: 'steer',
      notifications: true,
      keepAwake: true,
      logDays: 14,
      screenshotDays: saved ? 0 : 30,
      aliases: {},
      phoneNetworkRoute: 'direct',
      ...saved?.settings,
      mirrorLinksEnabled: saved?.settings?.mirrorLinksEnabled !== false,
      phoneObservationMode: normalizePhoneObservationMode(saved?.settings?.phoneObservationMode),
      phoneAppModes: phoneAppModes(saved?.settings?.phoneAppModes),
    },
    models: models.map((model) => ({ ...model, api: model.api || DEFAULT_MODEL_API })),
    selectedModel: saved?.selectedModel === undefined ? 'ollama' : saved.selectedModel,
    decisionModel: saved?.decisionModel || decisionDefaults(),
    dataSharing: saved?.dataSharing || { grants: {} },
    serial: saved?.serial || null,
    selectedDevices: saved?.selectedDevices || (saved?.serial ? [saved.serial] : []),
    sessions: saved?.sessions || [],
    draft: saved?.draft || '',
    conversationDrafts:
      saved?.conversationDrafts && typeof saved.conversationDrafts === 'object'
        ? Object.fromEntries(
            Object.entries(saved.conversationDrafts).filter(([, draft]) => typeof draft?.text === 'string'),
          )
        : undefined,
    tasks: saved?.tasks || [],
    schedules: saved?.schedules || [],
    wechat: { screenshot: true, seen: [], ...saved?.wechat },
    channelAccounts: saved?.channelAccounts || {},
    remoteAccessConfig: saved?.remoteAccessConfig,
    onboardingDone: migrateOnboardingDone(saved),
    onboarding: normalizeOnboarding(saved?.onboarding),
    draftSkill: saved?.draftSkill || { mode: 'auto' },
    deviceUnlocks: saved?.deviceUnlocks || {},
    pendingAttachmentDeletes: Array.isArray(saved?.pendingAttachmentDeletes)
      ? saved.pendingAttachmentDeletes.filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id))
      : [],
  };
}

export function migrateState(state) {
  delete state.settings.maxSteps;
  delete state.settings.maxMinutes;
  for (const model of state.models) {
    delete model.tools;
    if (model.lastCheck) {
      if (model.lastCheck.at) model.lastCheck = { at: model.lastCheck.at };
      else delete model.lastCheck;
    }
  }
  if (!['native', 'direct', 'app-proxy'].includes(state.settings.phoneNetworkRoute))
    state.settings.phoneNetworkRoute = 'direct';
  if (!languages.includes(state.settings.language)) state.settings.language = 'system';
  return state;
}
