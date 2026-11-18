import fs from 'node:fs/promises';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from './storage.mjs';
import { nodeRuntimeEnvironment } from './runtime-environment.mjs';

const project = 'kakabaka';

export function assertEngramContract(tools) {
  const required = {
    mem_save: ['project', 'scope', 'org', 'topic_key', 'capture_prompt'],
    mem_search: ['project', 'scope', 'org', 'match_mode', 'response_format'],
    mem_delete: ['id', 'expected_project', 'hard_delete'],
  };
  for (const [name, fields] of Object.entries(required)) {
    const properties = tools.find((tool) => tool.name === name)?.inputSchema?.properties;
    if (!properties || fields.some((field) => !Object.hasOwn(properties, field)))
      throw Error('Bundled Engram lacks required scoped memory capabilities; restage the pinned runtime');
  }
}

// Engram owns the durable FTS index. The existing encrypted memory file remains
// authoritative, so an interrupted index update cannot lose an accepted lesson.
// Index only keyed search terms: SQLite/WAL/history never receive cleartext
// conversations, preferences, lessons, account names or device identifiers.
export class EngramMemoryIndex {
  constructor({ root, dataDir, vault, idleMs = 5000 }) {
    Object.assign(this, { root, vault, idleMs });
    this.directory = path.resolve(dataDir, 'memory-engram');
    this.store = new Store(dataDir, 'memory-engram-index.json');
    this.chain = Promise.resolve();
  }
  async load() {
    if (this.state) return;
    let saved;
    try {
      saved = JSON.parse(await fs.readFile(this.store.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (saved) {
      if (saved.version !== 1 || typeof saved.sealed !== 'string') throw Error('Invalid Engram index');
      const state = JSON.parse(await this.vault.open(saved.sealed));
      if (
        state.version !== 1 ||
        Buffer.from(state.key || '', 'base64').length !== 32 ||
        !state.records ||
        typeof state.records !== 'object' ||
        Array.isArray(state.records)
      )
        throw Error('Invalid Engram index state');
      this.state = state;
    } else {
      this.state = { version: 1, key: randomBytes(32).toString('base64'), records: {} };
      await this.persist();
    }
  }
  async persist() {
    await this.store.save({ version: 1, sealed: await this.vault.seal(JSON.stringify(this.state)) });
  }
  opaque(kind, value) {
    return createHmac('sha256', Buffer.from(this.state.key, 'base64'))
      .update(kind + '\0' + value)
      .digest('hex');
  }
  term(value) {
    return this.opaque('term', value).slice(0, 20);
  }
  run(action) {
    if (this.closed) return Promise.reject(Error('Memory is closed'));
    clearTimeout(this.idle);
    const operation = this.chain
      .catch(() => {})
      .then(async () => {
        clearTimeout(this.idle);
        try {
          return await action();
        } catch (error) {
          await this.disconnect();
          throw error;
        } finally {
          if (!this.closed) {
            this.idle = setTimeout(() => {
              this.chain = this.chain.catch(() => {}).then(() => this.disconnect());
            }, this.idleMs);
            this.idle.unref();
          }
        }
      });
    this.chain = operation.catch(() => {});
    return operation;
  }
  async start() {
    await this.load();
    if (this.client) return;
    const name = process.platform === 'win32' ? 'engram.exe' : 'engram';
    const relative = path.join('engram', name);
    const candidates = [
      path.resolve(this.root, 'runtime', relative),
      path.resolve(this.root, '.cache/runtime', `${process.platform}-${process.arch}`, relative),
      path.resolve(this.root, '../.cache/runtime', `${process.platform}-${process.arch}`, relative),
    ];
    let command;
    for (const candidate of candidates) {
      if (
        await fs.stat(candidate).then(
          (s) => s.isFile(),
          (e) => {
            if (e.code === 'ENOENT') return false;
            throw e;
          },
        )
      ) {
        command = candidate;
        break;
      }
    }
    if (!command) throw Error('Bundled Engram is missing; run npm run runtime:download -- --tool=engram');
    await fs.mkdir(this.directory, { recursive: true });
    // An explicit owner must be backed by Engram project configuration, not
    // only ENGRAM_PROJECT. Never infer it from a user's repository or cwd.
    const configDirectory = path.join(this.directory, '.engram');
    await fs.mkdir(configDirectory, { recursive: true });
    const configFile = path.join(configDirectory, 'config.json');
    await fs
      .writeFile(configFile, JSON.stringify({ project_name: project }), { flag: 'wx' })
      .catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
    if (config.project_name !== project || Object.keys(config).length !== 1)
      throw Error('Unexpected Engram project configuration');
    const exists = await fs.stat(path.join(this.directory, 'engram.db')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!exists) {
      this.state.records = {};
      await this.persist();
    }
    const transport = new StdioClientTransport({
      command,
      args: ['mcp'],
      cwd: this.directory,
      stderr: 'pipe',
      env: nodeRuntimeEnvironment({
        home: path.join(this.directory, 'home'),
        extra: { ENGRAM_DATA_DIR: this.directory, ENGRAM_PROJECT: project },
      }),
    });
    transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'OPENBAKA-memory', version: '1.0.0' });
    try {
      await client.connect(transport, { timeout: 10000 });
      assertEngramContract((await client.listTools({}, { timeout: 10000 })).tools);
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
    this.client = client;
    this.command = command;
  }
  async call(name, args) {
    const response = await this.client.callTool({ name, arguments: args }, undefined, { timeout: 10000 });
    if (response.isError) throw Error('Engram operation failed: ' + name);
    const text =
      response.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n') || '';
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      return { result: text };
    }
    if (result.error_code) throw Error('Engram operation failed: ' + name);
    return result;
  }
  async synchronize(entries, tokenize, check) {
    await this.start();
    check();
    const desired = new Map(
      entries.map((entry) => {
        const words = [...tokenize(entry.key + ' ' + entry.tags.join(' ') + ' ' + entry.content)].slice(
          0,
          2100,
        );
        const record = {
          org: this.opaque('scope', entry.scope),
          topic: this.opaque('record', entry.id),
          token: this.term('record:' + entry.id),
        };
        const content = record.token + ' ' + words.map((word) => this.term(word)).join(' ');
        return [entry.id, { ...record, content, digest: this.opaque('document', content) }];
      }),
    );
    const changes = [...desired].filter(([id, row]) => this.state.records[id]?.digest !== row.digest);
    const removed = Object.keys(this.state.records).filter((id) => !desired.has(id));
    if (!changes.length && !removed.length) return;
    // Journal opaque identities before dispatch. If the process dies after an
    // upsert, a later correction/forget can still find and remove that row.
    for (const [id, row] of changes) {
      this.state.records[id] = {
        ...row,
        content: undefined,
        engineId: this.state.records[id]?.engineId,
        digest: null,
      };
    }
    check();
    await this.persist();
    for (const id of removed) {
      const row = this.state.records[id];
      const ids = (
        (
          await this.call('mem_search', {
            query: row.token,
            project,
            org: row.org,
            response_format: 'compact',
          })
        ).results || []
      )
        .filter((r) => r.topic_key === row.topic)
        .map((r) => r.id);
      for (const engineId of ids) {
        check();
        await this.call('mem_delete', { id: engineId, expected_project: project, hard_delete: true });
      }
      delete this.state.records[id];
    }
    for (const [id, row] of changes) {
      check();
      const saved = await this.call('mem_save', {
        title: 'OPENBAKA ' + id,
        content: row.content,
        project,
        scope: 'project',
        org: row.org,
        topic_key: row.topic,
        type: 'learning',
        capture_prompt: false,
      });
      if (!Number.isSafeInteger(saved.id)) throw Error('Engram returned no durable memory identity');
      this.state.records[id] = { ...row, content: undefined, engineId: saved.id };
    }
    await this.persist();
  }
  sync(entries, tokenize, check = () => {}) {
    return this.run(() => this.synchronize(entries, tokenize, check));
  }
  search(entries, scope, words, tokenize) {
    return this.run(async () => {
      await this.synchronize(entries, tokenize, () => {});
      if (!words.size || !entries.some((e) => e.scope === scope)) return [];
      const result = await this.call('mem_search', {
        project,
        org: this.opaque('scope', scope),
        scope: 'project',
        query: [...words]
          .slice(0, 64)
          .map((word) => this.term(word))
          .join(' '),
        match_mode: 'any',
        response_format: 'compact',
        limit: 20,
      });
      const topics = new Set((result.results || []).map((row) => row.topic_key));
      // Scope is verified against canonical records as well as the engine
      // filter; no model-supplied project, org or raw observation ID is trusted.
      return entries
        .filter((e) => e.scope === scope && topics.has(this.opaque('record', e.id)))
        .map((e) => e.id);
    });
  }
  async disconnect() {
    clearTimeout(this.idle);
    const client = this.client;
    this.client = null;
    await client?.close().catch(() => {});
  }
  async close() {
    this.closed = true;
    clearTimeout(this.idle);
    await this.chain;
    await this.disconnect();
  }
}
