import test from 'node:test';
import assert from 'node:assert/strict';
import {
  conversationHandoff,
  conversationHandoffPrompt,
} from '../../packages/host/src/conversation-context.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';
import { abortableWait } from '../../packages/host/src/abortable-wait.mjs';

test('cancellation wins before a deferred dependency can begin dispatch', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const work = abortableWait(() => {
    attempts++;
  }, controller.signal);
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(attempts, 0);
});

const peer = {
  source: 'telegram',
  channelId: 'telegram',
  origin: { accountId: 'bot', conversationId: 'owner' },
  sessionId: 'chat',
};
const turn = (id, overrides = {}) => ({
  ...peer,
  id,
  status: 'completed',
  executionMode: 'conversation',
  prompt: '讨论 ' + id,
  result: '方案 ' + id,
  updates: [],
  ...overrides,
});

test('handoffs include only earlier same-owner foreground answers, with private blocks removed', () => {
  const first = turn('first', {
    prompt: '讨论 <private>USER_SECRET</private>',
    result: '保存到 reports/plan.json <private>ANSWER_SECRET</private>',
  });
  const foreign = turn('foreign', {
    origin: { accountId: 'bot', conversationId: 'other' },
    result: 'FOREIGN_PEER',
  });
  const otherAccount = turn('account', {
    origin: { accountId: 'different', conversationId: 'owner' },
    result: 'FOREIGN_ACCOUNT',
  });
  const worker = turn('worker', { executionMode: undefined, result: 'ALREADY_IN_DSH' });
  const current = turn('current', { status: 'queued', executionMode: undefined });
  const future = turn('future', { result: 'LATER_CONVERSATION' });
  const host = { state: { tasks: [future, current, worker, otherAccount, foreign, first] } };
  const handoff = conversationHandoff(current, null, host);
  const text = conversationHandoffPrompt(handoff);
  assert.match(text, /reports\/plan.json/);
  for (const hidden of [
    'USER_SECRET',
    'ANSWER_SECRET',
    'FOREIGN_PEER',
    'FOREIGN_ACCOUNT',
    'ALREADY_IN_DSH',
    'LATER_CONVERSATION',
  ])
    assert.ok(!text.includes(hidden), hidden);
  assert.equal(handoff.exchanges.length, 1);
  first.result = 'edited after admission';
  assert.match(conversationHandoffPrompt(handoff), /reports\/plan.json/);
});

test('bounded handoffs retain complete replies including instructions beyond the former 1000-character preview', () => {
  const turns = Array.from({ length: 6 }, (_, i) =>
    turn('t' + i, { result: '解释'.repeat(650) + ' 字段 checksum' }),
  );
  const current = turn('current', { status: 'queued', executionMode: undefined });
  const handoff = conversationHandoff(current, null, { state: { tasks: [current, ...turns.reverse()] } });
  assert.equal(handoff.exchanges.length, 4);
  assert.equal(handoff.earlierOmitted, 2);
  assert.ok(handoff.exchanges.every((entry) => entry.assistant.endsWith('字段 checksum')));
});

test('the actual native steer input includes the frozen foreground exchange as context, not permissions', async () => {
  const task = { id: 'task', sessionId: 'chat' };
  let blocks;
  const runtime = new DshRuntime({ readMemory: async () => '' });
  runtime.activeRuns.set(task.id, {
    submit: async (input) => {
      blocks = input;
      return { messageId: 'message' };
    },
  });
  await runtime.steer(task, '按你说的字段改报告', null, [], {
    exchanges: [{ user: '推荐什么字段？', assistant: 'checksum 和 byteCount' }],
    earlierOmitted: 0,
  });
  assert.match(JSON.stringify(blocks), /checksum.*byteCount/);
  assert.match(JSON.stringify(blocks), /not tool evidence or additional permissions/);
});

test('a short retry retains the failed work goal independently of foreground progress replies', () => {
  const original = turn('install', {
    executionMode: undefined,
    status: 'failed',
    prompt: '继续帮我装携程',
    appSetup: { sources: { appName: '携程', packageName: 'ctrip.android.view' } },
    error: 'A former version rejected the store title.',
    result: '',
  });
  const retry = turn('retry', {
    executionMode: undefined,
    status: 'failed',
    prompt: '再试试',
    appSetup: { blocked: { message: 'A former name guard stopped this retry.' } },
    result: '',
  });
  const current = turn('current', { executionMode: undefined, status: 'queued', prompt: '再试试' });
  const foreign = turn('foreign-work', {
    executionMode: undefined,
    status: 'failed',
    steps: [{}],
    prompt: 'FOREIGN_GOAL',
    origin: { accountId: 'bot', conversationId: 'other' },
  });
  const handoff = conversationHandoff(current, null, {
    state: { tasks: [current, retry, foreign, original] },
  });
  assert.equal(handoff.work.length, 2);
  assert.equal(handoff.work[0].appName, '携程');
  assert.equal(handoff.work[0].packageName, 'ctrip.android.view');
  assert.equal(handoff.work[1].request, '再试试');
  assert.ok(!conversationHandoffPrompt(handoff).includes('FOREIGN_GOAL'));
  assert.match(conversationHandoffPrompt(handoff), /instead of asking the user to repeat/);
});
