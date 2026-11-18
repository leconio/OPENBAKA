import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, migrateState } from '../../packages/host/src/state/create-state.mjs';
import { createSnapshot } from '../../packages/host/src/state/snapshot.mjs';

test('new state keeps the existing defaults and first-run setup entry', () => {
  const state = createState(null);
  assert.equal(state.settings.language, 'system');
  assert.equal(state.settings.phoneNetworkRoute, 'direct');
  assert.equal(state.settings.screenshotDays, 30);
  assert.equal(state.models[0].id, 'ollama');
  assert.equal(state.models[0].api, 'openai-completions');
  assert.equal(state.selectedModel, 'ollama');
  assert.deepEqual(state.selectedDevices, []);
  assert.equal(state.onboardingDone, false);
  assert.deepEqual(state.onboarding, {
    version: 1,
    step: 'welcome',
    completed: [],
    skipped: false,
  });
});

test('saved state is merged without mutating the saved object', () => {
  const saved = {
    settings: { language: 'en', theme: 'dark', phoneNetworkRoute: 'native' },
    models: [
      { id: 'saved', model: 'saved-model', baseUrl: 'http://127.0.0.1/v1' },
      { id: 'explicit', api: 'anthropic-messages', model: 'saved-model', baseUrl: 'http://127.0.0.1/v1' },
    ],
    selectedModel: 'saved',
    tasks: [{ id: 'task-1' }],
    onboardingDone: undefined,
    conversationDrafts: { chat: { text: 'keep' }, bad: { text: 1 } },
    pendingAttachmentDeletes: ['11111111-1111-1111-1111-111111111111', 'not-an-id'],
  };
  const state = migrateState(createState(saved));
  assert.equal(state.settings.language, 'en');
  assert.equal(state.settings.phoneNetworkRoute, 'native');
  assert.equal(state.settings.theme, 'dark');
  assert.equal(state.settings.screenshotDays, 0);
  assert.equal(state.selectedModel, 'saved');
  assert.equal(state.models[0].api, 'openai-completions');
  assert.equal(state.models[1].api, 'anthropic-messages');
  assert.equal(saved.models[0].api, undefined);
  assert.equal(state.onboardingDone, true);
  assert.deepEqual(state.conversationDrafts, { chat: { text: 'keep' } });
  assert.deepEqual(state.pendingAttachmentDeletes, ['11111111-1111-1111-1111-111111111111']);
  assert.equal(saved.tasks[0].status, undefined);
});

test('state migration removes retired settings and tool capability fields', () => {
  const state = createState({
    settings: { maxSteps: 3, maxMinutes: 4, phoneNetworkRoute: 'bad', language: 'xx' },
    models: [
      {
        id: 'm',
        model: 'm',
        baseUrl: 'http://127.0.0.1/v1',
        tools: false,
        lastCheck: { at: '2026-11-11T00:00:00Z', tools: true },
      },
      { id: 'n', model: 'n', baseUrl: 'http://127.0.0.1/v1', tools: true, lastCheck: { tools: true } },
    ],
  });
  migrateState(state);
  assert.equal('maxSteps' in state.settings, false);
  assert.equal('maxMinutes' in state.settings, false);
  assert.equal(state.settings.phoneNetworkRoute, 'direct');
  assert.equal(state.settings.language, 'system');
  assert.equal('tools' in state.models[0], false);
  assert.deepEqual(state.models[0].lastCheck, { at: '2026-11-11T00:00:00Z' });
  assert.equal(state.models[1].lastCheck, undefined);
});

test('snapshot exposes the public state without private credentials or runtime objects', () => {
  const state = createState(null);
  state.tasks = [{ id: 'task-1', status: 'completed', prompt: 'check' }];
  const host = {
    state,
    networkProxy: null,
    distribution: { edition: 'direct' },
    dataSharing: { snapshot: () => ({ required: false }) },
    channels: { snapshot: () => ({ wechat: {} }) },
    skills: { snapshot: () => ({ items: [] }) },
    appSetup: { draftSelections: () => ({}) },
    schedules: { snapshot: () => [] },
    savingSubmissions: new Set(),
    images: { task: (task) => task },
    devices: [],
    deviceStatus: {},
    unlocks: { snapshot: () => ({}) },
    service: { status: 'stopped', error: null },
    mobile: { state: 'stopped' },
    queuePaused: false,
    queueNeedsReview: false,
    manual: false,
    remoteAccess: { snapshot: () => ({ mode: 'off' }), readiness: null },
    wireless: { publicState: () => ({}) },
    phoneNetwork: { snapshot: () => ({ available: true }) },
    wechat: { publicState: () => ({ enabled: false }) },
    logs: [],
    store: { recovery: null },
    runtime: null,
  };
  const snapshot = createSnapshot(host);
  assert.equal(snapshot.models[0].id, 'ollama');
  assert.equal(snapshot.models[0].hasKey, false);
  assert.equal(snapshot.tasks[0].id, 'task-1');
  assert.equal(snapshot.settings.networkProxy, null);
  assert.equal(snapshot.onboardingDone, false);
  assert.equal(snapshot.onboarding.step, 'welcome');
  assert.equal('runtime' in snapshot, false);
});
