import { publicModel } from '../model-profiles.mjs';
import { publicDecision } from '../decision-model.mjs';
import { publicTask } from '../storage.mjs';

export function createSnapshot(host) {
  const state = host.state;
  return {
    systemLocale: process.env.KAKA_SYSTEM_LOCALE || Intl.DateTimeFormat().resolvedOptions().locale,
    settings: { ...state.settings, networkProxy: host.networkProxy },
    models: state.models.map((model) => publicModel(model, true)),
    selectedModel: state.selectedModel,
    decisionModel: publicDecision(state.decisionModel),
    distribution: host.distribution,
    dataSharing: host.dataSharing.snapshot(),
    serial: state.serial,
    selectedDevices: state.selectedDevices,
    sessions: state.sessions,
    channels: host.channels.snapshot(),
    skills: host.skills.snapshot(),
    draftSkill: state.draftSkill || { mode: 'auto' },
    draftApks: host.appSetup.draftSelections(),
    draft: state.draft,
    conversationDrafts: state.conversationDrafts,
    schedules: host.schedules.snapshot(),
    appExperienceRevision: host.appExperience?.revision ?? 0,
    tasks: state.tasks
      .filter((task) => !host.savingSubmissions.has(task.id))
      .map((task) => ({
        ...publicTask(host.images.task(task)),
        ...(task.appExperience
          ? { appExperienceRecord: host.appExperience?.summary(task.appExperience.id) ?? null }
          : {}),
        ...(task === host.activeTask && host.replyPreview ? { replyPreview: host.replyPreview } : {}),
      })),
    devices: host.devices,
    deviceStatus: host.deviceStatus || {},
    deviceUnlocks: host.unlocks.snapshot(),
    screen: host.screens?.get(state.serial) || null,
    service: { ...host.service, dsh: host.runtime?.state || 'stopped', mobile: host.mobile.state },
    queuePaused: host.queuePaused,
    queueNeedsReview: !!host.queueNeedsReview,
    manual: !!host.manual,
    remoteAccess: host.remoteAccess.snapshot(),
    remoteAccessSettings: host.remoteAccess.readiness,
    wireless: host.wireless.publicState(),
    phoneNetwork: host.phoneNetwork.snapshot(),
    wechat: host.wechat?.publicState() || {},
    logs: host.logs.slice(-160),
    onboardingDone: state.onboardingDone,
    onboarding: state.onboarding,
    dataRecovery: host.store.recovery,
  };
}
