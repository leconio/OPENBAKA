import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTaskResult } from '../../packages/host/src/channels/task-messages.mjs';

test('a failed task reports the actual failure even when no model final response exists', () => {
  const text = chatTaskResult({ status: 'failed', result: '', error: 'Provider request timed out' });
  assert.match(text, /Provider request timed out/);
});

test('partial assistant text does not hide a later task failure', () => {
  const text = chatTaskResult({
    status: 'failed',
    result: '我先核对文件。',
    error: 'Report directory is read-only',
  });
  assert.match(text, /Report directory is read-only/);
  assert.match(text, /我先核对文件/);
});

test('the same failure is not repeated when it is already the task result', () => {
  const error = 'Report directory is read-only';
  const text = chatTaskResult({ status: 'failed', result: error, error });
  assert.equal(text.split(error).length - 1, 1);
});
