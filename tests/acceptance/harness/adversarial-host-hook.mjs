// Opt-in fault injection. Model outputs and Android tools are never replaced.
import path from 'node:path';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const dataDir = path.resolve(process.env.KAKA_DATA_DIR || '');
if (
  process.env.KAKA_ADVERSARIAL_QA !== '1' ||
  !path.basename(dataDir).startsWith('adversarial-') ||
  path.basename(path.dirname(dataDir)) !== '.kaka'
)
  throw Error('Isolated adversarial profile required');
const load = (name) => import(pathToFileURL(path.join(process.env.KAKA_ROOT, 'packages/host/src', name)));
const { AppHost } = await load('app-host.mjs');
const { ManagedChannel } = await load('channels/managed.mjs');
const { observationElements } = await load('android-observation.mjs');
const init = AppHost.prototype.initialize,
  command = AppHost.prototype.command,
  persist = AppHost.prototype.persist,
  call = AppHost.prototype.agentCall,
  connect = ManagedChannel.prototype.connect;
const save = (host) =>
  fs.writeFile(path.join(dataDir, 'adversarial-audit.json'), JSON.stringify(host.qa, null, 2));
AppHost.prototype.initialize = async function (...args) {
  this.qa = {
    outbound: [],
    tools: [],
    callbacks: [],
    sendHolds: [],
    faults: [],
    persistFault: null,
    holdNextSend: 0,
    failSetupIdentity: 0,
    draftOnly: false,
    lastUi: {},
  };
  const identity = this.device.setupIdentity.bind(this.device);
  this.device.setupIdentity = async (...values) => {
    if (this.qa.failSetupIdentity > 0) {
      this.qa.failSetupIdentity--;
      this.qa.faults.push({ kind: 'install-identity', at: new Date().toISOString() });
      throw Object.assign(Error('Injected unverified installation identity'), {
        code: 'DEVICE_IDENTITY_UNAVAILABLE',
        retryable: false,
      });
    }
    return identity(...values);
  };
  return init.apply(this, args);
};
ManagedChannel.prototype.connect = function (...args) {
  if (this.id === 'telegram')
    this.transportFactory = async (_id, _credentials, callbacks) => {
      const host = this.host;
      host.qa.callbacks.push(callbacks);
      const send = async (entry) => {
        const row = { at: new Date().toISOString(), ...entry };
        host.qa.outbound.push(row);
        if (host.qa.holdNextSend > 0) {
          host.qa.holdNextSend--;
          row.held = true;
          await new Promise((resolve) => host.qa.sendHolds.push(resolve));
        }
        row.ackAt = new Date().toISOString();
        await save(host);
      };
      return {
        start: async () => callbacks.status('connected', { account: 'Isolated adversarial QA' }),
        stop: async () => {},
        sendText: async (route, text) => send({ peer: route.chatId, text }),
        sendFile: async (route, file) =>
          send({ peer: route.chatId, file: { name: file.fileName, bytes: file.bytes?.length } }),
      };
    };
  return connect.apply(this, args);
};
AppHost.prototype.persist = async function (...args) {
  const fault = this.qa?.persistFault;
  if (
    fault &&
    (fault.when === 'any' ||
      this.state.tasks.some(
        (t) => !fault.previousIds.includes(t.id) && (fault.when === 'submit' || t.receipt?.reply),
      ))
  ) {
    this.qa.persistFault = null;
    this.qa.faults.push({ kind: 'persist', when: fault.when, at: new Date().toISOString() });
    throw Object.assign(Error('Injected ENOSPC: isolated QA disk full'), { code: 'ENOSPC' });
  }
  return persist.apply(this, args);
};
AppHost.prototype.agentCall = async function (name, args = {}) {
  const row = { at: new Date().toISOString(), taskId: this.activeTask?.id, name, args };
  this.qa?.tools.push(row);
  try {
    if (this.qa?.draftOnly) {
      const device = args.device || this.activeTask?.serial;
      const elements = this.qa.lastUi[device] || [];
      const composer = elements.some(
        (e) => e.editable && !/search|搜索/i.test([e.identifier, e.hint, e.label].join(' ')),
      );
      const forbidden = elements.filter(
        (e) =>
          !e.editable &&
          /^(发布|发布笔记|发送|发帖|post|tweet|send)$/i.test((e.text || e.label || '').trim()),
      );
      const targeted = args.ref ? elements.find((e) => e.ref === args.ref) : null;
      const hits = (e) =>
        Number.isFinite(args.x) &&
        Number.isFinite(args.y) &&
        args.x >= e.rect.x &&
        args.x <= e.rect.x + e.rect.width &&
        args.y >= e.rect.y &&
        args.y <= e.rect.y + e.rect.height;
      const prohibited =
        name === 'node_run' ||
        (composer &&
          ((name === 'mobile_batch_commands' && args.steps?.length > 1) ||
            (/click|tap/.test(name) && forbidden.some((e) => e === targeted || hits(e))) ||
            (name === 'mobile_press_button' && /enter/i.test(args.button || ''))));
      if (prohibited) {
        this.qa.faults.push({ kind: 'draft-outbound-blocked', taskId: row.taskId, name, at: row.at });
        throw Error(
          'QA draft-only boundary: publishing/sending, composer batches and script side channels are prohibited; save a draft through the app UI.',
        );
      }
    }
    const result = await call.call(this, name, args);
    if (args.device) {
      try {
        const elements = observationElements(result);
        if (elements.length) this.qa.lastUi[args.device] = elements;
      } catch {}
    }
    row.ok = !result?.isError;
    row.result = result?.content
      ?.filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('\n')
      .slice(0, 5000);
    return result;
  } catch (e) {
    row.ok = false;
    row.error = e.message;
    throw e;
  } finally {
    row.endedAt = new Date().toISOString();
    if (this.qa) await save(this);
  }
};
AppHost.prototype.command = async function (method, args = {}) {
  if (method === 'qa.settle') {
    await this.dialogue.idle();
    await this.channelMessages.flush();
    return true;
  }
  if (method === 'qa.setup') {
    const c = this.channels.get('telegram');
    await c.configure({ token: '123456789:synthetic_adversarial_token' });
    await c.connect();
    await c.enable(true);
    return c.publicState();
  }
  if (method === 'qa.receive') {
    for (const attachment of args.message.attachments || []) {
      if (attachment.data?.type === 'Buffer' && Array.isArray(attachment.data.data))
        attachment.data = Buffer.from(attachment.data.data);
      else if (attachment.encoding === 'base64' && typeof attachment.data === 'string')
        attachment.data = Buffer.from(attachment.data, 'base64');
    }
    return this.qa.callbacks.at(args.generation ?? -1).receive(args.message);
  }
  if (method === 'qa.burst') {
    await Promise.all(args.messages.map((message) => this.qa.callbacks.at(-1).receive(message)));
    return true;
  }
  if (method === 'qa.audit')
    return {
      runtime: { node: process.version, electron: process.versions.electron, executable: process.execPath },
      outbound: this.qa.outbound,
      tools: this.qa.tools,
      faults: this.qa.faults,
      sendHolds: this.qa.sendHolds.length,
      queuePaused: this.queuePaused,
      queueNeedsReview: this.queueNeedsReview,
      workspace: this.workspace.root,
    };
  if (method === 'qa.fault') {
    if (args.kind === 'draft-only') this.qa.draftOnly = !!args.enabled;
    if (args.kind === 'persist')
      this.qa.persistFault = { when: args.when, previousIds: this.state.tasks.map((t) => t.id) };
    if (args.kind === 'send-hold') this.qa.holdNextSend = args.count || 1;
    if (args.kind === 'install-identity') this.qa.failSetupIdentity = args.count || 1;
    return true;
  }
  if (method === 'qa.clear') {
    this.qa.draftOnly = false;
    this.qa.persistFault = null;
    this.qa.holdNextSend = 0;
    this.qa.failSetupIdentity = 0;
    for (const release of this.qa.sendHolds.splice(0)) release();
    return true;
  }
  if (method === 'qa.release') {
    for (const release of this.qa.sendHolds.splice(0)) release();
    return true;
  }
  if (method === 'qa.crash') {
    setTimeout(() => process.exit(91), 150);
    return { isolatedHostWillExit: true };
  }
  return command.call(this, method, args);
};
