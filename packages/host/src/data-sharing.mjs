import { createHash } from 'node:crypto';
import { t as tr } from '../../i18n/src/index.mjs';
import { assertStoreModelEndpoint } from './model-profiles.mjs';
import { terminalStatuses } from '../../shared/src/task-status.mjs';

function destination(model, decision = false) {
  const url = new URL(decision ? model.endpoint : model.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw Error(tr('host.modelServiceAddressInvalid'));
  return {
    endpoint: url.href.replace(/\/+$/, ''),
    model: model.model || '',
    api: decision ? '' : model.api || 'openai-completions',
  };
}

export class DataSharing {
  constructor(host) {
    this.host = host;
    this.pending = new Set();
    this.epoch = 0;
    this.requests = new AbortController();
  }
  get required() {
    return this.host.distribution.edition === 'microsoft-store';
  }
  get signal() {
    return this.requests.signal;
  }
  description(model = this.host.selectedModel(), decision = this.host.state.decisionModel) {
    const services = [{ role: 'main', ...destination(model) }];
    if (decision?.enabled) services.push({ role: 'decision', ...destination(decision, true) });
    if (this.required) for (const { endpoint } of services) assertStoreModelEndpoint(endpoint);
    const revision = this.host.distribution.privacyRevision;
    const token = createHash('sha256').update(JSON.stringify({ revision, services })).digest('hex');
    return { token, services };
  }
  allowed(token) {
    return !this.required || (!this.pending.has(token) && !!this.host.state.dataSharing?.grants?.[token]);
  }
  snapshot() {
    if (!this.required) return { required: false };
    const hasGrants = Object.keys(this.host.state.dataSharing?.grants || {}).length > 0;
    let details;
    try {
      details = this.description();
    } catch {
      return { required: true, accepted: false, services: [], hasGrants };
    }
    return { required: true, ...details, accepted: this.allowed(details.token), hasGrants };
  }
  assert(model, decision) {
    if (this.required && !this.allowed(this.description(model, decision).token))
      throw Error(tr('host.confirmDataSharingFirst'));
  }
  async accept(token) {
    if (!this.required || token !== this.description().token) throw Error(tr('host.dataSharingChanged'));
    const previous = this.host.state.dataSharing;
    const epoch = this.epoch;
    this.pending.add(token);
    this.host.state.dataSharing = { grants: { ...previous?.grants, [token]: new Date().toISOString() } };
    try {
      await this.host.persist();
    } catch (error) {
      if (epoch === this.epoch) this.host.state.dataSharing = previous;
      throw error;
    } finally {
      this.pending.delete(token);
      this.host.changed();
    }
    return this.snapshot();
  }
  async revoke() {
    this.epoch++;
    this.host.state.dataSharing = { grants: {} };
    this.requests.abort();
    this.requests = new AbortController();
    const saving = this.host.persist().then(
      () => null,
      (error) => error,
    );
    try {
      const tasks = new Set([this.host.activeTask, ...(this.host.state.tasks || [])]);
      for (const task of tasks) {
        if (!task?.model || terminalStatuses.has(task.status)) continue;
        this.host.dialogue?.cancel(task);
        await this.host.stopTask(task.id);
      }
    } finally {
      // Keep the current process blocked even when a disk write fails.
      const error = await saving;
      this.host.changed();
      if (error) throw error;
    }
    return this.snapshot();
  }
}
