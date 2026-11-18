import test from 'node:test';
import assert from 'node:assert/strict';
import { publicTask } from '../../packages/host/src/storage.mjs';

test('explicitly queued and scheduled work stays in task activity before and after cancellation', () => {
  const tasks = [
    {
      id: 'forced',
      status: 'queued',
      createdAt: '2026-11-10T09:00:00Z',
      coordination: { phase: 'pending', force: 'execute' },
    },
    {
      id: 'canceled',
      status: 'canceled',
      createdAt: '2026-11-10T09:00:00Z',
      coordination: { phase: 'canceled', action: 'execute' },
    },
    {
      id: 'scheduled',
      status: 'queued',
      createdAt: '2026-11-10T09:00:00Z',
      scheduled: { target: 'local' },
      coordination: { phase: 'pending' },
    },
  ];
  assert.ok(tasks.every(isExecutionTask));
  assert.equal(taskActivity(tasks).length, 3);
});

test('stopped or restart-interrupted unclassified messages do not become execution jobs', () => {
  const tasks = ['canceled', 'interrupted'].map((status) => ({
    id: status,
    status,
    createdAt: '2026-11-10T09:00:00Z',
    coordination: { phase: 'canceled' },
  }));
  assert.equal(taskActivity(tasks).length, 0);
});

test('public local schedule metadata identifies the computer without exposing scripts', () => {
  const task = publicTask({
    id: 'scheduled',
    scheduled: { scheduleId: 'one', app: 'CSV', target: 'local', script: { path: 'private-script.mjs' } },
  });
  assert.equal(task.scheduled.target, 'local');
  assert.equal(task.scheduled.script, undefined);
  assert.equal(isExecutionTask({ executionMode: 'conversation', coordination: { force: 'execute' } }), true);
  assert.equal(
    isExecutionTask({ startedAt: '2026-11-10T09:00:00Z', coordination: { action: 'answer' } }),
    false,
  );
  assert.equal(
    activityStatus({ id: 'unlock', status: 'starting', waitingForUnlock: true }, 'unlock'),
    'waiting_input',
  );
  assert.equal(
    activityStatus({ id: 'confirm', status: 'waiting_confirmation' }, 'confirm'),
    'waiting_confirmation',
  );
});
import {
  activityEvent,
  activityStatus,
  activitySummary,
  isExecutionTask,
  needsTaskAttention,
  taskActivity,
} from '../../packages/shared/src/task-activity.mjs';

const job = (id, status, extra = {}) => ({
  id,
  status,
  createdAt: '2026-11-10T09:00:00Z',
  steps: [],
  ...extra,
});

test('activity summary separates execution, queue, attention and stopping without double counting', () => {
  const counts = activitySummary(
    [
      job('running', 'running'),
      job('queued', 'queued'),
      job('input', 'waiting_input'),
      job('manual', 'running'),
      job('stopping', 'stopping'),
      job('done', 'completed'),
      job('chat', 'completed', { executionMode: 'conversation' }),
      job('archived', 'completed', { archived: true }),
      job('front', 'queued', { coordination: { phase: 'pending' } }),
    ],
    { manualTaskId: 'manual' },
  );
  assert.deepEqual(counts, {
    total: 6,
    unfinished: 5,
    running: 1,
    queued: 1,
    attention: 2,
    stopping: 1,
    ended: 1,
  });
  assert.equal(counts.unfinished, counts.running + counts.queued + counts.attention + counts.stopping);
});

test('unlock, device and confirmation waits are attention rather than executing work', () => {
  const counts = activitySummary(
    [
      job('unlock', 'starting', { waitingForUnlock: true }),
      job('device', 'waiting_device'),
      job('confirm', 'waiting_confirmation'),
      job('finished', 'completed'),
    ],
    { manualTaskId: 'unlock' },
  );
  assert.equal(counts.running, 0);
  assert.equal(counts.attention, 3);
  assert.equal(counts.ended, 1);
});

test('activity excludes foreground questions and unclassified messages but keeps admitted and legacy jobs', () => {
  assert.equal(isExecutionTask(job('pending', 'queued', { coordination: { phase: 'thinking' } })), false);
  assert.equal(
    isExecutionTask(
      job('chat', 'completed', { executionMode: 'conversation', startedAt: '2026-11-10T09:00:00Z' }),
    ),
    false,
  );
  assert.equal(
    isExecutionTask(job('answer', 'completed', { coordination: { phase: 'ready', action: 'answer' } })),
    false,
  );
  assert.equal(
    isExecutionTask(job('work', 'queued', { coordination: { phase: 'ready', action: 'execute' } })),
    true,
  );
  assert.equal(
    isExecutionTask(
      job('started', 'running', { startedAt: '2026-11-10T09:00:00Z', coordination: { phase: 'thinking' } }),
    ),
    true,
  );
  assert.equal(isExecutionTask(job('legacy', 'completed')), true);
  assert.equal(isExecutionTask(job('schedule', 'queued', { scheduled: { target: 'local' } })), true);
});

test('activity keeps independent jobs in one conversation while updates never become extra jobs', () => {
  const tasks = [
    job('first', 'running', { sessionId: 'one', updates: [{ id: 'steer', status: 'queued' }] }),
    job('second', 'queued', { sessionId: 'one' }),
  ];
  assert.deepEqual(
    taskActivity(tasks).map((item) => item.id),
    ['first', 'second'],
  );
});

test('attention and current work precede FIFO queued jobs and recently ended results', () => {
  const tasks = [
    job('late', 'queued', { createdAt: '2026-11-10T09:01:00Z' }),
    job('done', 'completed', { endedAt: '2026-11-10T09:20:00Z' }),
    job('running', 'running'),
    job('early', 'queued'),
    job('question', 'waiting_input'),
    job('archived', 'completed', { archived: true }),
  ];
  assert.deepEqual(
    taskActivity(tasks).map((item) => item.id),
    ['question', 'running', 'early', 'late', 'done'],
  );
  assert.equal(tasks[0].id, 'late');
});

test('manual control is attached only to its owner and cannot override terminal or stopping state', () => {
  assert.equal(activityStatus(job('one', 'running'), 'one'), 'waiting_human');
  assert.equal(activityStatus(job('two', 'running'), 'one'), 'running');
  assert.equal(needsTaskAttention(job('one', 'running'), 'one'), true);
  assert.equal(activityStatus(job('one', 'completed'), 'one'), 'completed');
  assert.equal(activityStatus(job('one', 'stopping'), 'one'), 'stopping');
  assert.equal(needsTaskAttention(job('unlock', 'starting', { waitingForUnlock: true })), true);
});

test('progress retains the actual observation time and completion replaces stale progress', () => {
  const running = job('job', 'running', {
    steps: [{ name: 'download', summary: 'Downloaded 20%', time: '2026-11-10T09:03:00Z' }],
  });
  assert.deepEqual(activityEvent(running), {
    text: 'Downloaded 20%',
    name: 'download',
    time: '2026-11-10T09:03:00Z',
  });
  assert.deepEqual(
    activityEvent({
      ...running,
      status: 'failed',
      error: 'Download failed',
      endedAt: '2026-11-10T09:04:00Z',
    }),
    { text: 'Download failed', time: '2026-11-10T09:04:00Z' },
  );
  assert.equal(
    activityEvent({
      ...running,
      status: 'waiting_human',
      question: 'Please sign in',
      intervention: { createdAt: '2026-11-10T09:05:00Z' },
    }).time,
    '2026-11-10T09:05:00Z',
  );
});
