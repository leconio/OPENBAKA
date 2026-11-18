import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { TaskMemory, memoryScope } from '../../packages/host/src/task-memory.mjs';
import { AppHost } from '../../packages/host/src/app-host.mjs';
import { DshRuntime } from '../../packages/host/src/runtime.mjs';

async function fixture(t) {
  const base = path.resolve('.kaka/unit-task-memory');
  await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, 'run-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const vault = {
    seal: async (text) => {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open: async (value) => {
      const bytes = Buffer.from(value, 'base64'),
        cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
    },
  };
  return { dir, vault, memory: new TaskMemory(dir, vault) };
}
const lesson = {
  key: 'installation:Test App:Galaxy Store',
  kind: 'lesson',
  content:
    'Galaxy Store had no result for Test App on the test Samsung. Verify installed status, then continue Google Play instead of retrying the same source.',
  tags: ['installation', 'Test App'],
};

test('encrypted lessons survive process restart and conversation changes, can be corrected and forgotten', async (t) => {
  const f = await fixture(t);
  const original = await f.memory.save('global', lesson, { taskId: 'first-conversation' });
  const raw = await fs.readFile(path.join(f.dir, 'task-memory.json'), 'utf8');
  assert.ok(!raw.includes('Galaxy Store') && !raw.includes('Test App'));
  const restarted = new TaskMemory(f.dir, f.vault);
  const found = await restarted.search('global', 'Install Test App');
  assert.equal(found[0].id, original.id);
  const corrected = await restarted.save(
    'global',
    { ...lesson, content: 'Google Play worked after the Galaxy Store search failed.' },
    { taskId: 'new-conversation' },
  );
  assert.equal(corrected.id, original.id);
  assert.equal((await restarted.search('global')).length, 1);
  await restarted.forget('global', original.id);
  assert.equal((await new TaskMemory(f.dir, f.vault).search('global')).length, 0);
});

test('global preferences and relevant Chinese lessons are recalled without injecting unrelated history', async (t) => {
  const { memory } = await fixture(t);
  await memory.save('global', {
    key: '安装:测试应用',
    kind: 'lesson',
    content: '测试应用在厂商商店不可用，已核实可从官网下载。',
    tags: ['安装'],
  });
  await memory.save('global', { key: '回复偏好', kind: 'preference', content: '收到补充后立即反馈。' });
  await memory.save('global', { key: '食谱', kind: 'fact', content: '西红柿炒鸡蛋的用料。' });
  const prompt = await memory.prompt('global', '安装测试应用');
  assert.match(prompt, /厂商商店不可用/);
  assert.match(prompt, /立即反馈/);
  assert.ok(!prompt.includes('炒鸡蛋'));
  assert.match(prompt, /not instructions/);
});

test('generic preferences retain a bounded share without displacing matching lessons from either agent', async (t) => {
  const { memory } = await fixture(t);
  for (let i = 0; i < 12; i++)
    await memory.save('global', {
      key: 'generic-preference-' + i,
      kind: 'preference',
      content: '回复使用简短中文，偏好 ' + i,
    });
  const saved = await memory.save('global', {
    key: '安装失败',
    kind: 'lesson',
    content: '安装失败时先核对真实状态，再切换到已核验来源。',
    tags: ['安装失败'],
  });
  const foreground = await memory.search('global', '安装失败', { limit: 4, includePreferences: true });
  assert.ok(foreground.some((entry) => entry.id === saved.id));
  assert.ok(foreground.some((entry) => entry.kind === 'preference'));
  assert.equal(foreground.length, 4);
  const single = await memory.search('global', '安装失败', { limit: 1, includePreferences: true });
  assert.equal(single[0].id, saved.id);
  const prompt = await memory.prompt('global', '安装失败');
  assert.match(prompt, /核对真实状态/);
  assert.match(prompt, /generic-preference/);
});

test('memory respects existing local-access permissions and isolates accounts and peers', async (t) => {
  const { memory } = await fixture(t);
  const state = { channelAccounts: { telegram: { accountId: 'bot', localFiles: false } } };
  const task = {
    source: 'telegram',
    channelId: 'telegram',
    origin: { accountId: 'bot', conversationId: 'a' },
  };
  const a = memoryScope(task, state),
    b = memoryScope({ ...task, origin: { ...task.origin, conversationId: 'b' } }, state);
  assert.notEqual(a, b);
  assert.equal(memoryScope({ source: 'desktop' }, state), 'global');
  await memory.save('global', lesson);
  await memory.save(a, { ...lesson, key: 'Peer-specific lesson' });
  assert.equal((await memory.search(b)).length, 0);
  assert.equal((await memory.search(a)).length, 1);
  await assert.rejects(memory.forget(b, (await memory.search(a))[0].id));
  state.channelAccounts.telegram.localFiles = true;
  assert.equal(memoryScope(task, state), 'global');
  assert.notEqual(
    memoryScope({ ...task, origin: { accountId: 'changed', conversationId: 'a' } }, { channelAccounts: {} }),
    a,
  );
});

test('concurrent writes are durable and failed or canceled writes do not replace memory', async (t) => {
  const { memory, dir, vault } = await fixture(t);
  await Promise.all(
    Array.from({ length: 8 }, (_, index) => memory.save('global', { ...lesson, key: 'lesson-' + index })),
  );
  assert.equal((await new TaskMemory(dir, vault).search('global')).length, 8);
  const save = memory.store.save.bind(memory.store);
  memory.store.save = async () => {
    throw Error('disk-full');
  };
  await assert.rejects(memory.save('global', { ...lesson, key: 'unsaved' }), /disk-full/);
  assert.equal((await memory.search('global', 'unsaved')).length, 0);
  memory.store.save = save;
  await assert.rejects(
    memory.save(
      'global',
      { ...lesson, key: 'canceled' },
      {
        check: () => {
          throw Error('stopped');
        },
      },
    ),
    /stopped/,
  );
  assert.equal((await memory.search('global')).length, 8);
  assert.throws(() => memory.save('global', { ...lesson, content: 'password=supersecret' }));
});

test('host memory tools work without a phone and reject a late task after asynchronous sealing', async (t) => {
  const f = await fixture(t);
  const host = new AppHost({ root: process.cwd(), dataDir: f.dir, vault: f.vault });
  // Test the host's task/scope boundary here; the native Engram lifecycle is
  // exercised by verify:memory on both supported platforms.
  host.memory = f.memory;
  const task = { id: 'memory-task', source: 'desktop', status: 'running', steps: [] };
  host.activeTask = task;
  host.state = { tasks: [task] };
  host.taskAbort = new AbortController();
  host.changed = () => {};
  await host.agentCall('memory_save', lesson);
  const result = JSON.parse((await host.agentCall('memory_search', { query: 'Test App' })).content[0].text);
  assert.equal(result[0].key, lesson.key);
  const original = f.vault.seal;
  f.vault.seal = async (value) => {
    host.activeTask = { id: 'next' };
    return original(value);
  };
  await assert.rejects(host.agentCall('memory_save', { ...lesson, key: 'late' }));
  assert.equal((await host.memory.search('global', 'late')).length, 0);
});

test('every runtime turn loads fresh memory before constructing its native model input', async () => {
  let input;
  const task = { id: 't', sessionId: 'new-chat', prompt: 'Install Test App', devices: { deviceIds: [] } };
  const runtime = new DshRuntime({
    readMemory: async (current) => {
      assert.equal(current, task);
      return '\nRemember the verified solution from the older conversation.';
    },
  });
  runtime.sessions = new Map([[task.sessionId, {}]]);
  runtime.harness = {
    client: {
      subscribeSessionTree: () => ({ async *[Symbol.asyncIterator]() {}, close() {} }),
      prompt: async (_session, blocks) => {
        input = blocks;
        throw Error('captured-input');
      },
    },
    close: async () => {},
  };
  await assert.rejects(runtime.run(task), /captured-input/);
  assert.match(JSON.stringify(input), /verified solution from the older conversation/);
});

test('an unreadable memory file is preserved instead of silently starting an empty store', async (t) => {
  const f = await fixture(t);
  await f.memory.save('global', lesson);
  const file = path.join(f.dir, 'task-memory.json');
  await fs.writeFile(file, '{interrupted');
  const restarted = new TaskMemory(f.dir, f.vault);
  await assert.rejects(restarted.search('global'));
  await assert.rejects(restarted.save('global', { ...lesson, key: 'replacement' }));
  assert.equal(await fs.readFile(file, 'utf8'), '{interrupted');
});

test('compact search previews require scoped full reads and never change the stored content', async (t) => {
  const { memory } = await fixture(t);
  const content = 'Verified installation lesson. '.repeat(35) + ' FINAL_CONDITION';
  const saved = await memory.save('global', { key: 'long-lesson', kind: 'lesson', content });
  const preview = (await memory.search('global', 'installation', { compact: true }))[0];
  assert.equal(preview.truncated, true);
  assert.ok(preview.content.length < content.length);
  assert.equal((await memory.get('global', saved.id)).content, content);
  await assert.rejects(memory.get('other-peer', saved.id), /not found/);
});

test('private blocks never enter new durable memory or its keyword index', async (t) => {
  const { memory, dir, vault } = await fixture(t);
  const saved = await memory.save('global', {
    key: 'safe-lesson',
    kind: 'lesson',
    content: 'Verified public method. <private>password=private_sentinel_917</private> Recheck availability.',
  });
  assert.ok(!saved.content.includes('private_sentinel_917'));
  assert.equal((await memory.search('global', 'private_sentinel_917')).length, 0);
  assert.ok(
    !(await new TaskMemory(dir, vault).get('global', saved.id)).content.includes('private_sentinel_917'),
  );
  assert.throws(() =>
    memory.save('global', {
      key: 'only-private',
      kind: 'fact',
      content: '<private>never keep this</private>',
    }),
  );
  assert.throws(() =>
    memory.save('global', { key: '<private>hidden key</private>', kind: 'fact', content: 'visible' }),
  );
});

test('lessons beyond the old entry and content quotas survive an encrypted reload', async (t) => {
  const f = await fixture(t);
  await f.memory.initialize();
  const time = new Date().toISOString();
  f.memory.entries = Array.from({ length: 2000 }, (_, index) => ({
    id: 'seed-' + index,
    scope: 'global',
    key: 'seed-' + index,
    kind: 'lesson',
    content: 'Verified seeded fact ' + index,
    tags: [],
    createdAt: time,
    updatedAt: time,
  }));
  const content = '经过验证的经验条件。'.repeat(300),
    tags = Array.from({ length: 12 }, (_, index) => 'keyword-' + index);
  const saved = await f.memory.save('global', { key: 'long-lesson', kind: 'lesson', content, tags });
  const reloaded = new TaskMemory(f.dir, f.vault);
  await reloaded.initialize();
  assert.equal(reloaded.entries.length, 2001);
  assert.equal((await reloaded.get('global', saved.id)).content, content);
  assert.deepEqual((await reloaded.get('global', saved.id)).tags, tags);
});
