export const ONBOARDING_STEPS = ['welcome', 'model', 'phone', 'done'];
export const ONBOARDING_COMPLETIONS = ['model', 'phone'];

export function normalizeOnboarding(value) {
  const step = ONBOARDING_STEPS.includes(value?.step) ? value.step : 'welcome';
  const completed = Array.isArray(value?.completed)
    ? value.completed.filter(
        (item, index, all) => ONBOARDING_COMPLETIONS.includes(item) && all.indexOf(item) === index,
      )
    : [];
  return { version: 1, step, completed, skipped: value?.skipped === true };
}

// A state file written before onboarding existed has no onboardingDone field.
// Treat any sign of prior use as completed so an update never shows first-use setup.
export function migrateOnboardingDone(saved) {
  if (saved?.onboardingDone !== undefined) return saved.onboardingDone === true;
  return !!(
    saved?.tasks?.length ||
    saved?.sessions?.length ||
    saved?.serial ||
    saved?.selectedDevices?.length
  );
}

export function modelReadiness(state = {}) {
  const model = (state.models || []).find((item) => item.id === state.selectedModel) || null;
  if (!model) return { status: 'missing', model: null };
  if (model.lastCheck?.at) return { status: 'ready', model };
  return { status: 'unverified', model };
}

export function phoneReadiness(state = {}) {
  const excluded = new Set(state.settings?.excludedDevices || []);
  const devices = state.devices || [];
  const connected = devices.filter((device) => device.state === 'device' && !excluded.has(device.serial));
  if (connected.length) return { status: 'ready', devices: connected };
  if (devices.some((device) => device.state === 'device')) return { status: 'excluded', devices: [] };
  if (devices.some((device) => device.state === 'unauthorized'))
    return { status: 'unauthorized', devices: [] };
  if (devices.some((device) => device.state === 'offline')) return { status: 'offline', devices: [] };
  return { status: 'missing', devices: [] };
}

export function onboardingSummary(state = {}) {
  return { model: modelReadiness(state), phone: phoneReadiness(state) };
}

export function nextOnboardingStep(step) {
  const index = ONBOARDING_STEPS.indexOf(step);
  if (index < 0) return 'welcome';
  return ONBOARDING_STEPS[Math.min(index + 1, ONBOARDING_STEPS.length - 1)];
}

export function previousOnboardingStep(step) {
  const index = ONBOARDING_STEPS.indexOf(step);
  if (index <= 0) return 'welcome';
  return ONBOARDING_STEPS[index - 1];
}
