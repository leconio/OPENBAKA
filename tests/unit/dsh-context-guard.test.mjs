import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverShortTruncation } from '../../packages/host/src/dsh-context-guard.mjs';
async function* stream(chunks) {
  yield* chunks;
}
const options = { provider: 'kaka-model', maxTokens: 8192 };
const truncated = (outputTokens) => [
  { type: 'text-delta', index: 0, text: 'partial' },
  { type: 'usage', usage: { inputTokens: 214963, outputTokens, totalTokens: 214963 + outputTokens } },
  { type: 'finish', reason: { kind: 'max-tokens' } },
];

test('an adapter-shortened length stop reaches native context recovery while preserving streamed data', async () => {
  const original = truncated(1);
  const result = await Array.fromAsync(recoverShortTruncation(stream(original), options));
  assert.deepEqual(result.slice(0, -1), original.slice(0, -1));
  assert.equal(result.at(-1).reason.kind, 'error');
  assert.equal(result.at(-1).reason.failure.code, 'CONTEXT_WINDOW_EXCEEDED');
});

test('a genuinely exhausted output budget remains a length failure', async () => {
  for (const [desired, actual] of [
    [8192, 8192],
    [1, 1],
  ]) {
    const original = truncated(actual);
    assert.deepEqual(
      await Array.fromAsync(recoverShortTruncation(stream(original), { ...options, maxTokens: desired })),
      original,
    );
  }
});

test('missing usage, foreign routes and cancellation never invent context-recovery claims', async () => {
  const controller = new AbortController();
  controller.abort();
  for (const current of [
    { ...options, provider: 'other' },
    { ...options, signal: controller.signal },
    { ...options, maxTokens: undefined },
  ]) {
    const original = truncated(1);
    assert.deepEqual(await Array.fromAsync(recoverShortTruncation(stream(original), current)), original);
  }
  const noUsage = [{ type: 'finish', reason: { kind: 'max-tokens' } }];
  assert.deepEqual(await Array.fromAsync(recoverShortTruncation(stream(noUsage), options)), noUsage);
});
