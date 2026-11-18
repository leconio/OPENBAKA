import test from 'node:test';
import assert from 'node:assert/strict';
import { redactPrivate, hasPrivateBlock } from '../../packages/host/src/memory-privacy.mjs';
import { assertEngramContract } from '../../packages/host/src/engram-memory.mjs';

test('explicit private blocks redact nested, multiline and unfinished contents', () => {
  for (const [input, expected] of [
    ['public', 'public'],
    ['before<private>secret</private>after', 'before[REDACTED]after'],
    ['a<PRIVATE>one\n<private>two</private>three</PRIVATE>b', 'a[REDACTED]b'],
    ['a<private>unfinished secret', 'a[REDACTED]'],
    ['a<private unfinished secret', 'a[REDACTED]'],
  ])
    assert.equal(redactPrivate(input), expected);
  assert.equal(hasPrivateBlock('plain'), false);
  assert.equal(hasPrivateBlock('<private>'), true);
});

test('a matching tool name or version cannot substitute for required scoped capabilities', () => {
  const tools = Object.entries({
    mem_save: ['project', 'scope', 'org', 'topic_key', 'capture_prompt'],
    mem_search: ['project', 'scope', 'org', 'match_mode', 'response_format'],
    mem_delete: ['id', 'expected_project', 'hard_delete'],
  }).map(([name, fields]) => ({
    name,
    inputSchema: { properties: Object.fromEntries(fields.map((f) => [f, {}])) },
  }));
  assert.doesNotThrow(() => assertEngramContract(tools));
  for (const [name, field] of [
    ['mem_save', 'capture_prompt'],
    ['mem_search', 'org'],
    ['mem_delete', 'expected_project'],
  ]) {
    const broken = structuredClone(tools);
    delete broken.find((t) => t.name === name).inputSchema.properties[field];
    assert.throws(() => assertEngramContract(broken), /scoped memory capabilities/);
  }
});
