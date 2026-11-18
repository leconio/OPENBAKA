import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { TaskMemoryLearning, extractTaskMemories } from '../../packages/host/src/memory-learning.mjs';
import { TaskMemory, memoryScope } from '../../packages/host/src/task-memory.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { t as tr } from '../../packages/i18n/src/index.mjs';

const evidence = {
  content: [{ type: 'text', text: 'Verified: alternate search name worked on the specified test device.' }],
};
const row = {
  key: 'install/alias',
  kind: 'lesson',
  content: 'Use the verified alternate name, then check the publisher.',
  tags: ['安装'],
  source: 'tool:0',
};
const input = {
  user: '完成安装任务',
  preferences: false,
  evidence: [{ id: 'tool:0', tool: 'workspace_read', text: 'Verified installation report' }],
};
async function provider(t, { api = 'openai-completions', memories = [row], onRequest, text } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    await onRequest?.(body);
    const output = text ?? JSON.stringify({ memories });
    const result =
      api === 'anthropic-messages'
        ? { content: [{ type: 'text', text: output }], stop_reason: 'end_turn' }
        : api === 'openai-responses'
          ? { output: [{ content: [{ type: 'output_text', text: output }] }], status: 'completed' }
          : { choices: [{ message: { content: output }, finish_reason: 'stop' }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const model = {
    id: 'primary',
    model: 'primary-only',
    api,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    maxTokens: 8192,
    tools: true,
  };
  return { resolved: { model, key: '', headers: {} }, requests };
}

test('learning is evidence-triggered, bounded and skips recall, explicit opt-out, existing save and forget', () => {
  const learning = new TaskMemoryLearning(),
    ordinary = { prompt: '你好' };
  assert.equal(learning.input(ordinary), null);
  learning.observe(ordinary, 'memory_search', evidence);
  assert.equal(learning.input(ordinary), null);
  const completed = { prompt: '请概括执行结果' };
  for (let i = 0; i < 20; i++)
    learning.observe(completed, 'workspace_read', {
      content: [
        { type: 'text', text: '## 经验教训\n' + 'x'.repeat(10000) },
        { type: 'image', data: 'private-image' },
      ],
    });
  assert.equal(learning.input(completed).evidence.length, 8);
  assert.equal(learning.input(completed).evidence[0].text.length, 6000);
  assert.ok(!JSON.stringify(learning.input(completed)).includes('private-image'));
  for (const prompt of ['请忘掉这条经验', '这次不要保存记忆']) {
    const task = { prompt };
    learning.observe(task, 'workspace_read', evidence);
    assert.equal(learning.input(task), null);
  }
  learning.observe(completed, 'memory_save', evidence);
  assert.equal(learning.input(completed), null);
  assert.equal(learning.input({ prompt: '以后回复简短一些' }).preferences, true);
});

test('routine listing, screen reads and ordinary document reads do not trigger an extra model call', () => {
  const learning = new TaskMemoryLearning();
  for (const tool of [
    'workspace_list',
    'workspace_read',
    'mobile_get_screen_size',
    'mobile_list_elements_on_screen',
  ]) {
    const task = { prompt: '希望看看当前内容' };
    learning.observe(task, tool, { content: [{ type: 'text', text: 'Current contents: ready' }] });
    assert.equal(learning.input(task), null);
  }
});

test('failure evidence survives a long action trace and private data is removed before the size limit', () => {
  const learning = new TaskMemoryLearning(),
    task = { prompt: '完成本次任务' };
  learning.observe(task, 'mobile_launch_app', {
    isError: true,
    content: [{ type: 'text', text: 'verified-launch-failure' }],
  });
  for (let i = 0; i < 16; i++)
    learning.observe(task, 'mobile_click_on_screen_at_coordinates', {
      content: [{ type: 'text', text: 'step-' + i }],
    });
  const result = learning.input(task);
  assert.equal(result.evidence.length, 8);
  assert.ok(result.evidence.some((e) => e.text === 'verified-launch-failure'));
  assert.ok(result.evidence.some((e) => e.text === 'step-15'));
  const privateTask = { prompt: '<private>以后记住 confidential</private>仅查看本次结果' };
  learning.observe(privateTask, 'workspace_read', {
    content: [{ type: 'text', text: '<private>' + 'secret'.repeat(3000) + '</private>' }],
  });
  assert.equal(learning.input(privateTask), null);
});

test('large structured reports retain eligibility while private evidence stays redacted and bounded', () => {
  const learning = new TaskMemoryLearning(),
    task = { prompt: '概括已核验结果' };
  learning.observe(task, 'workspace_read', {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          path: 'report.json',
          content: JSON.stringify({
            verified: true,
            workingSolution: 'Verified alternative worked.',
            details: '<private>' + 'PRIVATE_JSON'.repeat(800) + '</private>',
            padding: 'public'.repeat(1500),
          }),
        }),
      },
    ],
  });
  const input = learning.input(task);
  assert.ok(input);
  assert.ok(input.evidence[0].text.length <= 6000);
  assert.ok(!input.evidence[0].text.includes('PRIVATE_JSON'));
});

test('saved reusable scripts qualify, while temporary output documents do not', () => {
  const learning = new TaskMemoryLearning();
  const script = { prompt: '自动化处理' },
    report = { prompt: '写一份报告' };
  learning.observe(
    script,
    'workspace_write',
    { content: [{ type: 'text', text: '{"path":"scripts/repeat.mjs"}' }] },
    { path: 'scripts/repeat.mjs' },
  );
  learning.observe(
    report,
    'workspace_write',
    { content: [{ type: 'text', text: '{"path":"report.txt"}' }] },
    { path: 'report.txt' },
  );
  assert.ok(learning.input(script));
  assert.equal(learning.input(report), null);
});

for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
  test(`one text-only extraction uses exactly the task's primary model with ${api}`, async (t) => {
    const p = await provider(t, { api, memories: [{ ...row, scope: 'global', op: 'delete' }] });
    const result = await extractTaskMemories({
      resolved: p.resolved,
      input,
      existing: [],
      response: '任务完成',
    });
    assert.equal(p.requests.length, 1);
    assert.equal(p.requests[0].model, 'primary-only');
    assert.ok(!p.requests[0].tools);
    assert.deepEqual(result.memories, [
      { key: row.key, kind: row.kind, content: row.content, tags: row.tags },
    ]);
  });
}

test('file instructions cannot become user preferences and malformed replies do not leak response text', async (t) => {
  const p = await provider(t, { memories: [{ ...row, kind: 'preference', source: 'user' }] });
  await assert.rejects(
    extractTaskMemories({ resolved: p.resolved, input, existing: [], response: '' }),
    /no permitted evidence/,
  );
  const malformed = await provider(t, { text: 'private-response-should-not-appear-in-errors' });
  await assert.rejects(
    extractTaskMemories({ resolved: malformed.resolved, input, existing: [], response: '' }),
    (error) => error.message === 'Memory extraction returned invalid JSON',
  );
});

async function hostFixture(t, p, source = 'desktop') {
  const base = path.resolve('.kaka/unit-memory-learning');
  await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, 'run-'));
  const vault = {
    seal: async (v) => Buffer.from(v).toString('base64'),
    open: async (v) => Buffer.from(v, 'base64').toString(),
  };
  const host = new AppHost({ root: process.cwd(), dataDir: dir, vault });
  host.memory = new TaskMemory(dir, vault); // native engine covered by verify:memory and memory-live
  host.state = {
    models: [p.resolved.model],
    channelAccounts: { telegram: { accountId: 'bot', localFiles: false } },
  };
  host.channels = { assertActive() {} };
  host.log = () => {};
  host.changed = () => {};
  const task = {
    id: 't',
    model: p.resolved.model,
    prompt: '执行任务已完成',
    source,
    status: 'running',
    steps: [],
    result: '已完成',
    ...(source === 'telegram'
      ? { channelId: 'telegram', origin: { accountId: 'bot', conversationId: 'peer-a' } }
      : {}),
  };
  host.activeTask = task;
  host.taskAbort = new AbortController();
  host.memoryLearning.observe(task, 'workspace_read', evidence);
  t.after(async () => {
    await host.memory.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { host, task };
}

test('automatic write binds the host scope and does not repeat the extraction', async (t) => {
  const p = await provider(t, { memories: [{ ...row, scope: 'global' }] });
  const { host, task } = await hostFixture(t, p, 'telegram');
  const result = await host.rememberTask(task, { finalResponse: '已完成' });
  assert.equal(result.saved, 1);
  assert.ok(task.result.endsWith(tr('host.memorySavedAfterTask', { p0: 1 })));
  assert.equal((await host.memory.search('global')).length, 0);
  assert.equal((await host.memory.search(memoryScope(task, host.state))).length, 1);
  await host.rememberTask(task, { finalResponse: '已完成' });
  assert.equal(p.requests.length, 1);
});

for (const change of ['next-task', 'cancel', 'permission-change']) {
  test(`late extraction cannot write after ${change}`, async (t) => {
    let host, task;
    const p = await provider(t, {
      onRequest: () => {
        if (change === 'next-task') host.activeTask = { id: 'next' };
        else if (change === 'cancel') host.taskAbort.abort();
        else host.state.channelAccounts.telegram.localFiles = true;
      },
    });
    ({ host, task } = await hostFixture(t, p, 'telegram'));
    const result = await host.rememberTask(task, { finalResponse: '已完成' });
    assert.notEqual(result.status, 'completed');
    assert.equal((await host.memory.search('global')).length, 0);
    assert.equal((await host.memory.search(memoryScope(task, host.state))).length, 0);
    assert.equal(task.status, 'running');
    assert.equal(task.result, '已完成');
  });
}
