import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { t as tr } from '../../i18n/src/index.mjs';
import { ATTACHMENT_MAX_BYTES } from './attachments.mjs';

const textLimit = 512 * 1024;
const outputLimit = 64 * 1024;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const object = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const filePath = {
  type: 'string',
  minLength: 1,
  description: 'Relative workspace path or an absolute local path; normal filesystem links are supported.',
};
export const scriptSchema = object(
  {
    path: filePath,
    args: { type: 'array', items: { type: 'string' } },
    timeoutMs: {
      type: 'integer',
      minimum: 0,
      description:
        'Optional timeout; 0 (default) has no fixed time limit. User cancellation still stops the run.',
    },
    outputs: {
      type: 'array',
      items: filePath,
      description: 'Workspace files to return as task attachments after a successful run.',
    },
  },
  ['path'],
);
export const workspaceTools = [
  {
    name: 'workspace_list',
    description:
      'List a persistent workspace directory, with bounded pagination. Defaults to the workspace root.',
    inputSchema: object({
      path: filePath,
      offset: { type: 'integer', minimum: 0 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    }),
  },
  {
    name: 'workspace_read',
    description: 'Read a UTF-8 workspace file up to 512 KiB. Use node_run to process larger or binary files.',
    inputSchema: object({ path: filePath }, ['path']),
  },
  {
    name: 'workspace_write',
    description:
      'Save UTF-8 content in the persistent workspace; parent directories are created. Existing files are replaced by default; use overwrite=false to keep them. Save reusable Node scripts as .mjs or .cjs.',
    inputSchema: object({ path: filePath, content: { type: 'string' }, overwrite: { type: 'boolean' } }, [
      'path',
      'content',
    ]),
  },
  {
    name: 'workspace_import_attachment',
    description:
      'Copy a task-owned original attachment into the workspace for local file processing. Does not read arbitrary host paths.',
    inputSchema: object({ id: { type: 'string' }, path: filePath, overwrite: { type: 'boolean' } }, [
      'id',
      'path',
    ]),
  },
  {
    name: 'workspace_return_file',
    description:
      'Return a workspace file up to 32 MiB as an attachment to this task and its originating channel.',
    inputSchema: object({ path: filePath }, ['path']),
  },
  {
    name: 'node_run',
    description:
      'Run an existing .mjs/.cjs/.js workspace script with the app built-in Node, cwd=workspace. Scripts can access requested local files, spawn programs, invoke installed shells or package managers, and use the network. There is no fixed default timeout; timeoutMs is optional. Returns exit code, bounded stdout/stderr and optional output attachments. Saving a script does not run it. For future repetitions save its path using schedule_create with target=local and script.',
    inputSchema: scriptSchema,
  },
];
export const isWorkspaceTool = (name) => workspaceTools.some((tool) => tool.name === name);
export const isLocalSchedule = (item) => item?.target === 'local';
export const isScriptSchedule = (item) => isLocalSchedule(item) && !!item.script;

export class Workspace {
  constructor({ dataDir, attachments, nodePath = process.execPath, electron = !!process.versions.electron }) {
    this.root = path.resolve(dataDir, 'workspace');
    Object.assign(this, { attachments, nodePath, electron });
    this.chain = Promise.resolve();
  }
  serialize(action) {
    const pending = this.chain.catch(() => {}).then(action);
    this.chain = pending;
    return pending;
  }
  relative(value, { root = false } = {}) {
    if (root && (value == null || value === '.')) return '.';
    if (typeof value !== 'string' || !value || value.includes('\0')) throw Error('Provide a file path.');
    return path.normalize(value);
  }
  async initialize() {
    await fs.mkdir(this.root, { recursive: true });
    this.root = await fs.realpath(this.root);
    return this.root;
  }
  async resolve(value, { root = false, parents = false, missing = false } = {}) {
    const relative = this.relative(value, { root });
    await this.initialize();
    const file = path.resolve(this.root, relative);
    if (parents) await fs.mkdir(path.dirname(file), { recursive: true });
    if (!missing)
      await fs.access(file).catch((error) => {
        if (error.code === 'ENOENT') throw Error(tr('host.workspaceFileDirectory'));
        throw error;
      });
    return { file, relative };
  }
  async bytes(value, max = Infinity) {
    const resolved = await this.resolve(value);
    const handle = await fs.open(resolved.file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > max) throw Error(tr('host.workspaceFileType'));
      const parts = [];
      let size = 0;
      // Allocate for actual bytes, rather than the maximum allowed file size.
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > max) throw Error(tr('host.workspaceFileType'));
        parts.push(chunk);
      }
      return { ...resolved, bytes: Buffer.concat(parts, size) };
    } finally {
      await handle.close();
    }
  }
  async write(value, bytes, overwrite = true, check = () => {}) {
    if (typeof overwrite !== 'boolean') throw Error(tr('host.invalidWorkspaceTool'));
    const { file, relative } = await this.resolve(value, { parents: true, missing: true });
    check();
    if (!overwrite)
      await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 }).catch((error) => {
        if (error.code === 'EEXIST') throw Error(tr('host.fileAlreadyExists'));
        throw error;
      });
    else await writeFileAtomic(file, bytes, { mode: 0o600 });
    return { path: relative, size: bytes.length, sha256: hash(bytes) };
  }
  script(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error(tr('host.invalidNodeScript'));
    const relative = this.relative(value.path);
    const args = value.args ?? [];
    const outputs = value.outputs ?? [];
    const timeoutMs = value.timeoutMs ?? 0;
    if (
      !/\.(mjs|cjs|js)$/.test(relative) ||
      !Array.isArray(args) ||
      args.some((arg) => typeof arg !== 'string' || arg.includes('\0')) ||
      !Array.isArray(outputs) ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 0
    )
      throw Error(tr('host.invalidNodeScript'));
    return {
      path: relative,
      args: [...args],
      timeoutMs,
      outputs: [...new Set(outputs.map((file) => this.relative(file)))],
    };
  }
  async pinScript(value) {
    const script = this.script(value);
    const { bytes } = await this.bytes(script.path);
    return { ...script, sha256: hash(bytes) };
  }
  async returnFile(task, value, check = () => {}) {
    const { relative, bytes } = await this.bytes(value, ATTACHMENT_MAX_BYTES);
    check();
    const file = await this.attachments.write(bytes, path.posix.basename(relative));
    check();
    (task.outputFiles ||= []).push(file);
    return { ...file, path: relative };
  }
  async run(value, { signal, task, check = () => {} } = {}) {
    const script = this.script(value);
    const { file, bytes } = await this.bytes(script.path);
    let sha256 = hash(bytes);
    check();
    signal?.throwIfAborted();
    // Do not inherit model keys, vault/channel tokens, NODE_OPTIONS, NODE_PATH or IPC.
    const env = {
      KAKA_WORKSPACE: this.root,
      KAKA_SCRIPT_SHA256: sha256,
      KAKA_SCRIPT_CHANGED_MESSAGE: tr('host.scriptChangedSave'),
      ...(this.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    };
    const preload = await fs.realpath(fileURLToPath(new URL('./workspace-node-runner.mjs', import.meta.url)));
    for (const key of [
      'SystemRoot',
      'WINDIR',
      'LANG',
      'LC_ALL',
      'TZ',
      'PATH',
      'PATHEXT',
      'USERPROFILE',
      'HOME',
      'TEMP',
      'TMP',
      'APPDATA',
      'LOCALAPPDATA',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'ANDROID_HOME',
      'ANDROID_SDK_ROOT',
      'JAVA_HOME',
    ])
      if (process.env[key]) env[key] = process.env[key];
    const started = performance.now();
    const logDirectory = path.join(this.root, 'runs', randomUUID());
    await fs.mkdir(logDirectory, { recursive: true });
    check();
    signal?.throwIfAborted();
    const stdoutPath = path.join(logDirectory, 'stdout.log');
    const stderrPath = path.join(logDirectory, 'stderr.log');
    const result = await new Promise((resolve, reject) => {
      let size = 0,
        truncated = false,
        timedOut = false,
        canceled = false,
        killTimer;
      const stdout = [],
        stderr = [];
      const child = spawn(
        this.nodePath,
        ['--import', pathToFileURL(preload).href, '--', file, ...script.args],
        {
          cwd: this.root,
          env,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );
      let stopping = false;
      const stop = () => {
        if (stopping || child.exitCode !== null || child.signalCode !== null) return;
        stopping = true;
        if (process.platform === 'win32') {
          const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('error', () => child.kill());
          killer.unref();
        } else {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            child.kill();
          }
        }
        killTimer ??= setTimeout(() => {
          if (process.platform !== 'win32') {
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {}
          }
          child.kill('SIGKILL');
        }, 2000);
        killTimer.unref();
      };
      const abort = () => {
        canceled = true;
        stop();
      };
      const timeout = script.timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            stop();
          }, script.timeoutMs)
        : null;
      const cleanup = () => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', abort);
      };
      const collect = (parts, chunk) => {
        const available = Math.max(0, outputLimit - size);
        if (chunk.length > available) truncated = true;
        if (available) parts.push(chunk.subarray(0, available));
        size += Math.min(chunk.length, available);
      };
      const stdoutLog = createWriteStream(stdoutPath, { flags: 'wx', mode: 0o600 });
      const stderrLog = createWriteStream(stderrPath, { flags: 'wx', mode: 0o600 });
      const logs = Promise.all([finished(stdoutLog), finished(stderrLog)]);
      // Keep model-facing previews compact while preserving every output byte
      // on disk. Pipe backpressure prevents a noisy child growing a RAM queue.
      child.stdout.pipe(stdoutLog);
      child.stderr.pipe(stderrLog);
      void logs.catch(stop);
      child.on('message', (message) => {
        if (message?.type === 'kaka-script-source' && /^[a-f0-9]{64}$/.test(message.sha256))
          sha256 = message.sha256;
      });
      child.stdout.on('data', (chunk) => collect(stdout, chunk));
      child.stderr.on('data', (chunk) => collect(stderr, chunk));
      child.once('error', async (error) => {
        cleanup();
        stdoutLog.end();
        stderrLog.end();
        await logs.catch(() => {});
        reject(error);
      });
      child.once('close', async (exitCode, exitSignal) => {
        cleanup();
        try {
          await logs;
        } catch (error) {
          reject(error);
          return;
        }
        resolve({
          path: script.path,
          sha256,
          args: script.args,
          exitCode,
          signal: exitSignal,
          timedOut,
          canceled,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          outputTruncated: truncated,
          stdoutPath,
          stderrPath,
          durationMs: Math.round(performance.now() - started),
        });
      });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    if (result.exitCode === 0 && !result.timedOut && !result.canceled) {
      check();
      result.outputs = [];
      for (const output of script.outputs) {
        try {
          result.outputs.push(await this.returnFile(task, output, check));
        } catch (error) {
          result.outputError = String(error.message);
          break;
        }
      }
    }
    return result;
  }
  call(name, args, { task, signal, check = () => {} }) {
    return this.serialize(async () => {
      check();
      signal?.throwIfAborted();
      if (name === 'workspace_write') {
        if (typeof args.content !== 'string') throw Error(tr('host.workspaceTextUtf'));
        return this.write(args.path, Buffer.from(args.content), args.overwrite, check);
      }
      if (name === 'workspace_import_attachment') {
        const file = await this.attachments.materialize(task, args.id);
        return this.write(args.path, file.bytes, args.overwrite, check);
      }
      if (name === 'workspace_return_file') return this.returnFile(task, args.path, check);
      if (name === 'node_run') return this.run(args, { task, signal, check });
      if (name === 'workspace_read') {
        const { relative, bytes } = await this.bytes(args.path);
        let content;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          throw Error(tr('host.workspaceTextUtf'));
        }
        return {
          path: relative,
          size: bytes.length,
          sha256: hash(bytes),
          content: content.slice(0, textLimit),
          truncated: content.length > textLimit,
        };
      }
      if (name === 'workspace_list') {
        const { file, relative } = await this.resolve(args.path, { root: true });
        const offset = args.offset ?? 0,
          limit = args.limit ?? 100;
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200)
          throw Error(tr('host.invalidWorkspaceTool'));
        const entries = (await fs.readdir(file, { withFileTypes: true })).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
        return {
          path: relative,
          total: entries.length,
          entries: entries.slice(offset, offset + limit).map((entry) => ({
            name: entry.name,
            type: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : 'file',
          })),
          nextOffset: offset + limit < entries.length ? offset + limit : null,
        };
      }
      throw Error(tr('host.invalidWorkspaceTool'));
    });
  }
}

export function scriptSucceeded(result) {
  return result.exitCode === 0 && !result.timedOut && !result.canceled && !result.outputError;
}
