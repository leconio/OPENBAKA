import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyMemory(root, { output = path.resolve('artifacts/qa/engram-memory') } = {}) {
  const { TaskMemory } = await import(pathToFileURL(path.join(root, 'packages/host/src/task-memory.mjs')));
  const { EngramMemoryIndex } = await import(
    pathToFileURL(path.join(root, 'packages/host/src/engram-memory.mjs'))
  );
  await fs.mkdir(output, { recursive: true });
  const dir = await fs.mkdtemp(path.join(output, 'run-'));
  const key = randomBytes(32);
  const vault = {
    seal: async (value) => {
      const iv = randomBytes(12),
        cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    open: async (value) => {
      const data = Buffer.from(value, 'base64'),
        cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
    },
  };
  const checks = [];
  const checked = (name) => checks.push(name);
  let memory, index;
  const reopen = async () => {
    await memory?.close();
    index = new EngramMemoryIndex({ root, dataDir: dir, vault, idleMs: 100 });
    memory = new TaskMemory(dir, vault, { index });
  };
  const lesson = {
    key: 'install/firefox',
    kind: 'lesson',
    content:
      '在测试 Galaxy S25 上，Galaxy Store 搜不到 Firefox，Google Play 安装成功。OLD_MEMORY_MARKER_20261109。',
    tags: ['Firefox', '火狐', 'Galaxy Store', '三星商店', '安装'],
  };
  try {
    memory = new TaskMemory(dir, vault);
    const legacy = await memory.save('global', lesson, { taskId: 'older-conversation' });
    await reopen();
    assert.equal((await memory.search('global', '帮我装Firefox'))[0].id, legacy.id);
    checked('existing encrypted memories automatically indexed; original identity preserved');
    assert.equal((await memory.search('global', '那次安装火狐为什么没用三星商店'))[0].id, legacy.id);
    checked('Chinese sentence split into terms and aliases; no embedding model');
    assert.equal((await memory.search('global', '', { keywords: ['火狐', '安装'] }))[0].id, legacy.id);
    checked('model-supplied short keywords supported');
    assert.equal((await memory.search('global', 'unrelated_pasta_20261109')).length, 0);
    checked('unrelated content excluded');
    const peer = await memory.save('peer-account-a', {
      key: 'private-peer',
      kind: 'fact',
      content: 'PRIVATE_PEER_20261109',
    });
    assert.equal((await memory.search('global', 'PRIVATE_PEER_20261109')).length, 0);
    assert.equal((await memory.search('peer-account-b', 'PRIVATE_PEER_20261109')).length, 0);
    await assert.rejects(memory.forget('global', peer.id));
    await assert.rejects(memory.get('global', peer.id));
    checked('scope filters and canonical ownership prevent cross-peer recall or deletion');
    const detailed = await memory.save('global', {
      key: 'long-read',
      kind: 'lesson',
      content: '长记忆分段测试。'.repeat(70) + 'FINAL_DETAIL_20261109',
    });
    const previews = await memory.search('global', '长记忆', { compact: true });
    assert.equal(previews[0].truncated, true);
    assert.ok(!previews[0].content.includes('FINAL_DETAIL_20261109'));
    assert.match((await memory.get('global', detailed.id)).content, /FINAL_DETAIL_20261109/);
    checked('scoped previews are bounded and memory_get reads complete canonical content');
    const sanitized = await memory.save('global', {
      key: 'private-redaction',
      kind: 'lesson',
      content: '保留公开方法。<private>PRIVATE_BLOCK_20261109</private>继续保留核验条件。',
    });
    assert.ok(!(await memory.get('global', sanitized.id)).content.includes('PRIVATE_BLOCK_20261109'));
    assert.equal((await memory.search('global', 'PRIVATE_BLOCK_20261109')).length, 0);
    checked('explicit private blocks are removed before durable storage and native indexing');
    await memory.save('global', {
      key: 'reply/preference',
      kind: 'preference',
      content: '收到 steer 之后先立即反馈，再继续工作。',
    });
    assert.match(await memory.prompt('global', '其他任务'), /立即反馈/);
    checked('global preferences are recalled even without topic overlap');
    const revised = await memory.save('global', {
      ...lesson,
      content:
        '重新核验：Galaxy Store 当前已能找到 Firefox。按厂商商店、Google Play 的次序检查，不因历史失败永久禁用商店。',
    });
    assert.equal(revised.id, legacy.id);
    assert.equal((await memory.search('global', 'OLD_MEMORY_MARKER_20261109')).length, 0);
    assert.match((await memory.search('global', 'Firefox'))[0].content, /当前已能找到/);
    checked('stable-key correction replaces current rule and old terms stop matching');
    await reopen();
    assert.equal((await memory.search('global', 'Firefox'))[0].id, legacy.id);
    checked('native process restart and a new memory instance retain records');
    const call = index.call.bind(index);
    let dropped = false;
    index.call = async (name, args) => {
      const result = await call(name, args);
      if (name === 'mem_save' && !dropped) {
        dropped = true;
        throw Error('synthetic-lost-ack');
      }
      return result;
    };
    await assert.rejects(
      memory.save('global', { key: 'recovery', kind: 'lesson', content: 'RECOVERY_PROBE_20261109' }),
      /synthetic-lost-ack/,
    );
    await reopen();
    const recovered = await memory.search('global', 'RECOVERY_PROBE_20261109');
    assert.equal(recovered.length, 1);
    checked('lost upsert acknowledgement replays without losing or duplicating canonical memory');
    const deleteCall = index.call.bind(index);
    let lostDelete = false;
    index.call = async (name, args) => {
      const result = await deleteCall(name, args);
      if (name === 'mem_delete' && !lostDelete) {
        lostDelete = true;
        throw Error('synthetic-delete-ack');
      }
      return result;
    };
    await assert.rejects(memory.forget('global', recovered[0].id), /synthetic-delete-ack/);
    await reopen();
    assert.equal((await memory.search('global', 'RECOVERY_PROBE_20261109')).length, 0);
    checked('interrupted hard deletion is reconciled after restart');
    const deletedEngineId = index.state.records[legacy.id].engineId;
    await memory.forget('global', legacy.id);
    assert.equal((await memory.search('global', 'Firefox')).length, 0);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'memory-engram/engram.db'), { readOnly: true });
    try {
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM observations WHERE id = ?').get(deletedEngineId).n,
        0,
      );
    } finally {
      db.close();
    }
    checked('forget removes the native observation and excludes it from future recall');
    await memory.search('peer-account-a', 'PRIVATE_PEER_20261109');
    await delay(250);
    assert.equal(index.client, null);
    checked('idle native process closes and releases database handles');
    await reopen();
    assert.equal((await memory.search('peer-account-a', 'PRIVATE_PEER_20261109')).length, 1);
    await memory.close();
    const files = [];
    const scan = async (directory) => {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await scan(file);
        else if (entry.isFile()) {
          const data = await fs.readFile(file);
          for (const text of [
            'Galaxy Store',
            'Firefox',
            'PRIVATE_PEER_20261109',
            'PRIVATE_BLOCK_20261109',
            'FINAL_DETAIL_20261109',
            '立即反馈',
          ])
            assert.ok(!data.includes(Buffer.from(text)), `Cleartext leaked into ${path.relative(dir, file)}`);
          files.push({ file: path.relative(dir, file), bytes: data.length });
        }
      }
    };
    await scan(dir);
    checked('canonical file, encrypted index state and SQLite contain no tested cleartext content');
    const report = {
      passed: true,
      platform: process.platform,
      arch: process.arch,
      engine: 'Engram 3.7.0',
      nativeEngine: true,
      syntheticDataOnly: true,
      embeddingModelDownloaded: false,
      actualModelExtractionTest: false,
      node: process.versions.node,
      electron: process.versions.electron || null,
      runtimeRoot: path.resolve(root),
      engineExecutable: index.command,
      checks,
      files,
    };
    await fs.writeFile(
      path.join(
        output,
        `receipt-${process.platform}-${process.arch}${process.versions.electron ? '-electron' : ''}.json`,
      ),
      JSON.stringify(report, null, 2) + '\n',
    );
    return report;
  } finally {
    await memory?.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.env.KAKA_MEMORY_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
  const report = await verifyMemory(root);
  console.log(JSON.stringify({ passed: report.passed, engine: report.engine, checks: report.checks.length }));
}
