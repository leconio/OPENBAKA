import test from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateOnboardingDone,
  modelReadiness,
  nextOnboardingStep,
  normalizeOnboarding,
  onboardingSummary,
  phoneReadiness,
  previousOnboardingStep,
} from '../../packages/shared/src/onboarding.mjs';

test('onboarding progress normalizes unknown steps and duplicates', () => {
  assert.deepEqual(normalizeOnboarding(undefined), {
    version: 1,
    step: 'welcome',
    completed: [],
    skipped: false,
  });
  assert.deepEqual(
    normalizeOnboarding({ step: 'unknown', completed: ['model', 'model', 'wechat'], skipped: true }),
    { version: 1, step: 'welcome', completed: ['model'], skipped: true },
  );
  assert.equal(normalizeOnboarding({ step: 'phone' }).step, 'phone');
});

test('states written before onboarding do not show setup to existing users', () => {
  assert.equal(migrateOnboardingDone(undefined), false);
  assert.equal(migrateOnboardingDone({ onboardingDone: false }), false);
  assert.equal(migrateOnboardingDone({ onboardingDone: true }), true);
  assert.equal(migrateOnboardingDone({ tasks: [{ id: 't' }] }), true);
  assert.equal(migrateOnboardingDone({ sessions: [{ id: 's' }] }), true);
  assert.equal(migrateOnboardingDone({ serial: 'PHONE-A' }), true);
  assert.equal(migrateOnboardingDone({ selectedDevices: ['PHONE-A'] }), true);
  assert.equal(migrateOnboardingDone({ settings: { language: 'zh-CN' } }), false);
});

test('model readiness distinguishes saved, verified and missing profiles', () => {
  const state = (model) => ({
    models: model ? [{ id: 'm', model: 'm', baseUrl: 'http://127.0.0.1/v1', ...model }] : [],
    selectedModel: model ? 'm' : null,
  });
  assert.equal(modelReadiness(state(null)).status, 'missing');
  assert.equal(modelReadiness(state({})).status, 'unverified');
  assert.equal(modelReadiness(state({ lastCheck: { at: '2026-11-11T00:00:00Z' } })).status, 'ready');
  assert.equal(modelReadiness(state({ lastCheck: {} })).status, 'unverified');
  assert.equal(modelReadiness(state({ tools: false })).status, 'unverified');
});

test('phone readiness requires an authorized connected phone that is not excluded', () => {
  const state = (devices, excludedDevices = []) => ({
    devices,
    settings: { excludedDevices },
  });
  assert.equal(phoneReadiness(state([])).status, 'missing');
  assert.equal(phoneReadiness(state([{ serial: 'A', state: 'unauthorized' }])).status, 'unauthorized');
  assert.equal(phoneReadiness(state([{ serial: 'A', state: 'offline' }])).status, 'offline');
  assert.equal(phoneReadiness(state([{ serial: 'A', state: 'device' }])).status, 'ready');
  assert.equal(phoneReadiness(state([{ serial: 'A', state: 'device' }], ['A'])).status, 'excluded');
});

test('summary and step navigation use the same readiness rules', () => {
  const state = {
    models: [
      { id: 'm', model: 'm', baseUrl: 'http://127.0.0.1/v1', lastCheck: { at: '2026-11-11T00:00:00Z' } },
    ],
    selectedModel: 'm',
    devices: [{ serial: 'A', state: 'device' }],
    settings: { excludedDevices: [] },
  };
  const result = onboardingSummary(state);
  assert.equal(result.model.status, 'ready');
  assert.equal(result.phone.status, 'ready');
  assert.equal(nextOnboardingStep('welcome'), 'model');
  assert.equal(nextOnboardingStep('phone'), 'done');
  assert.equal(nextOnboardingStep('done'), 'done');
  assert.equal(previousOnboardingStep('welcome'), 'welcome');
  assert.equal(previousOnboardingStep('done'), 'phone');
});
