import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  conversationEntries,
  conversationTurns,
  currentConversationTask,
  recentConversations,
} from '../../packages/shared/src/conversations.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';

const turn = (id, sessionId, overrides = {}) => ({
  id,
  sessionId,
  title: id,
  prompt: id,
  result: 'reply ' + id,
  status: 'completed',
  createdAt: '2026-11-04T12:00:00.000Z',
  archived: false,
  ...overrides,
});

test('three continuous replies form one conversation entry with its original title', () => {
  const tasks = [turn('third', 's'), turn('second', 's'), turn('first', 's')];
  const entries = conversationEntries(tasks);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, 'third');
  assert.equal(entries[0].title, 'first');
  assert.deepEqual(
    entries[0].turns.map((t) => t.id),
    ['first', 'second', 'third'],
  );
  assert.deepEqual(
    conversationTurns(tasks, 'first').map((t) => t.result),
    ['reply first', 'reply second', 'reply third'],
  );
  assert.equal(currentConversationTask(tasks, 'first').id, 'third');
});

test('identical prompts and legacy records do not merge unrelated conversations', () => {
  const tasks = [turn('new', 'other'), turn('legacy', undefined), turn('first', 's')];
  assert.equal(conversationEntries(tasks).length, 3);
  tasks.unshift(turn('continued-legacy', 'legacy'));
  assert.equal(conversationEntries(tasks).length, 3);
  assert.deepEqual(
    conversationTurns(tasks, 'legacy').map((t) => t.id),
    ['legacy', 'continued-legacy'],
  );
});

test('current conversation keeps running and stopping controls ahead of queued messages', () => {
  const tasks = [
    turn('next', 's', { status: 'queued' }),
    turn('running', 's', { status: 'stopping' }),
    turn('first', 's'),
  ];
  assert.equal(currentConversationTask(tasks, 'first').id, 'running');
  assert.equal(conversationEntries(tasks)[0].status, 'stopping');
  tasks[1].status = 'canceled';
  assert.equal(currentConversationTask(tasks, 'first').id, 'next');
});

test('conversation archive and recency use all turns without mutating stored order', () => {
  const tasks = [
    turn('s2', 's', { createdAt: '2026-11-04T12:02:00Z', archived: true }),
    turn('other', 'o', { createdAt: '2026-11-04T12:01:00Z' }),
    turn('s1', 's'),
  ];
  const entries = conversationEntries(tasks);
  assert.equal(entries[0].title, 's1');
  assert.equal(entries[0].archived, false);
  assert.equal(entries[1].id, 'other');
  assert.deepEqual(
    tasks.map((t) => t.id),
    ['s2', 'other', 's1'],
  );
});

test('recents include human conversations before classification and after execution', () => {
  const tasks = [
    turn('archived', 'archived', { archived: true }),
    turn('scheduled', 'scheduled', { source: 'desktop', scheduled: { scheduleId: 'one' } }),
    turn('pending', 'pending', { status: 'queued', coordination: { phase: 'pending' } }),
    turn('legacy', undefined),
    turn('desktop', 'desktop', { source: 'desktop', coordination: { action: 'execute' } }),
    turn('answer', 'wechat', { source: 'wechat', executionMode: 'conversation' }),
    turn('wechat-job', 'wechat', {
      source: 'wechat',
      coordination: { action: 'execute' },
      createdAt: '2026-11-04T10:00:00Z',
      updates: [{ createdAt: '2026-11-04T13:00:00Z' }, { createdAt: '2026-11-04T11:00:00Z' }],
    }),
  ];
  const recent = recentConversations(tasks);
  assert.deepEqual(
    recent.map((entry) => entry.id),
    ['answer', 'pending', 'legacy', 'desktop'],
  );
  assert.equal(recent[0].title, 'wechat-job');
  assert.equal(recent[0].turns.length, 2);
  assert.equal(recent[0].updatedAt, '2026-11-04T13:00:00Z');
});

function fixture() {
  const host = new AppHost({ root: process.cwd(), dataDir: '.kaka/conversation-unit', vault: {} });
  host.state = {
    settings: { queueLimit: 20 },
    models: [{ id: 'model' }],
    selectedModel: 'model',
    sessions: [],
    tasks: [],
    wechat: {},
  };
  host.persist = async () => {};
  host.changed = () => {};
  host.snapshot = () => ({ tasks: host.state.tasks, sessions: host.state.sessions });
  host.queuePaused = true;
  return host;
}

test('follow-ups retain the session and title; explicit new submissions create another entry', async () => {
  const host = fixture(),
    first = await host.enqueue({ prompt: 'First goal' });
  const second = await host.enqueue({ prompt: 'A follow-up', sessionId: first.sessionId });
  const separate = await host.enqueue({ prompt: 'First goal' });
  assert.notEqual(first.id, second.id); // Per-run cancellation and phone boundaries remain independent.
  assert.equal(first.sessionId, second.sessionId);
  assert.equal(second.title, first.title);
  assert.notEqual(separate.sessionId, first.sessionId);
  assert.equal(conversationEntries(host.state.tasks).length, 2);
});

test('a send can be stopped before its save completes and retrying its receipt does not enqueue again', async () => {
  const host = fixture();
  const requestId = randomUUID();
  let finishSave;
  host.persist = () => {
    if (finishSave) return Promise.resolve();
    return new Promise((resolve) => (finishSave = resolve));
  };
  const args = { requestId, prompt: 'Cancel before starting' };
  const sending = host.command('task.submit', args);
  host.queuePaused = false;
  await host.pump();
  assert.equal(host.state.tasks[0].status, 'queued');
  await host.command('task.stop', { id: requestId });
  finishSave();
  assert.equal((await sending).status, 'canceled');
  assert.equal((await host.command('task.submit', args)).id, requestId);
  assert.equal(host.state.tasks.length, 1);
});

test('a failed submission save restores the draft and releases the same request for retry', async () => {
  const host = fixture();
  const draft = { text: 'Keep my message', skillSelection: { mode: 'auto' } };
  host.state.conversationDrafts = { '': draft };
  host.persist = async () => {
    throw new Error('fixture storage failure');
  };
  const args = { requestId: randomUUID(), prompt: draft.text };
  await assert.rejects(host.command('task.submit', args), /fixture storage failure/);
  assert.equal(host.state.conversationDrafts[''], draft);
  assert.deepEqual(host.state.tasks, []);
  assert.deepEqual(host.state.sessions, []);
  host.persist = async () => {};
  assert.equal((await host.command('task.submit', args)).id, args.requestId);
  assert.equal(host.state.conversationDrafts[''], undefined);
});

test('a conversation accepts another message after two interrupted runs', { timeout: 3000 }, async () => {
  const host = fixture();
  host.queuePaused = false;
  host.state.models[0] = { id: 'model', model: 'fixture', baseUrl: 'http://127.0.0.1:1/v1' };
  host.devices = [{ serial: 'fixture-phone', state: 'device' }];
  host.startServices = async () => {};
  host.choosePhones = async () => {};
  const calls = [];
  let finish;
  host.runtime = {
    start: async () => {},
    run: (turn, notify) => {
      calls.push(turn.sessionId);
      if (calls.length === 3) return Promise.resolve({ finalResponse: 'Continued' });
      notify({
        params: {
          sessionId: turn.sessionId,
          event: { type: 'host/reply-text', data: { text: 'Partial answer' } },
        },
      });
      return new Promise((resolve) => {
        finish = resolve;
        host.emit('fixture-running');
      });
    },
    cancel: async () => finish({}),
  };
  let sessionId;
  for (const prompt of ['First message', 'Second message']) {
    const running = once(host, 'fixture-running');
    const message = await host.command('task.submit', { prompt, sessionId });
    sessionId ??= message.sessionId;
    await running;
    const ended = once(host, 'taskEnded');
    await host.command('task.stop', { id: message.id });
    const [stopped] = await ended;
    assert.equal(stopped.status, 'canceled');
    assert.equal(stopped.result, 'Partial answer');
  }
  const ended = once(host, 'taskEnded');
  await host.command('task.submit', { prompt: 'Continue', sessionId });
  const [last] = await ended;
  assert.equal(last.status, 'completed');
  assert.equal(last.result, 'Continued');
  assert.deepEqual(calls, [sessionId, sessionId, sessionId]);
  assert.equal(conversationEntries(host.state.tasks).length, 1);
});

test('rename and archive apply to the whole conversation and reject unfinished siblings', async () => {
  const host = fixture(),
    first = await host.enqueue({ prompt: 'Original title' });
  const second = await host.enqueue({ prompt: 'Continue', sessionId: first.sessionId });
  host.state.tasks.forEach((t) => (t.status = 'completed'));
  await host.command('task.rename', { id: second.id, title: 'Renamed conversation' });
  assert.ok(host.state.tasks.every((t) => t.title === 'Renamed conversation'));
  const third = await host.enqueue({ prompt: 'Continue after rename', sessionId: first.sessionId });
  assert.equal(third.title, 'Renamed conversation');
  await assert.rejects(host.command('task.archive', { id: first.id }), /已结束/);
  host.state.tasks[0].status = 'completed';
  await host.command('task.archive', { id: second.id });
  assert.ok(host.state.tasks.every((t) => t.archived));
  await host.command('task.archive', { id: first.id });
  assert.ok(host.state.tasks.every((t) => !t.archived));
});
