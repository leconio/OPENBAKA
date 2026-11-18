import { randomUUID, createHash } from 'node:crypto';
import { t as tr } from '../../i18n/src/index.mjs';

export const DEFAULT_MODEL_API = 'openai-completions';
export const MODEL_APIS = [DEFAULT_MODEL_API, 'openai-responses', 'anthropic-messages'];
export const MEDIA_INPUTS = ['none', 'openai-audio', 'gemini'];
const managedHeaders = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
]);
export function assertStoreModelEndpoint(url) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(hostname))
    throw Error(tr('host.storeModelHttps'));
}

export function modelBase(input, api = 'openai-completions') {
  let url;
  try {
    url = new URL(String(input || '').trim());
  } catch {
    throw Error(tr('host.enterValidModel'));
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw Error(tr('host.useHttpHttpsBase'));
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses|messages)$/, '');
  if (!url.pathname || url.pathname === '/')
    url.pathname = ['api.openai.com', 'api.anthropic.com'].includes(url.hostname) ? '/v1' : '';
  return url.href.replace(/\/+$/, '');
}
export function endpointFor(model, kind = 'generate') {
  const base = modelBase(model.baseUrl, model.api);
  if (model.api === 'anthropic-messages')
    return base.replace(/\/v1$/, '') + (kind === 'models' ? '/v1/models' : '/v1/messages');
  return (
    base +
    (kind === 'models' ? '/models' : model.api === 'openai-responses' ? '/responses' : '/chat/completions')
  );
}
export function publicModel(model = {}, credentialState = false) {
  const { encryptedKey, headers, tools, ...visible } = model || {};
  if (visible.lastCheck) visible.lastCheck = { at: visible.lastCheck.at };
  return {
    ...visible,
    ...(headers
      ? {
          headers: headers.map(({ id, name, enabled, encryptedValue }) => ({
            id,
            name,
            enabled: enabled !== false,
            hasValue: !!encryptedValue,
          })),
        }
      : {}),
    ...(credentialState ? { hasKey: !!encryptedKey } : {}),
  };
}
export function modelFingerprint({ model, key, headers }) {
  const { name, id, ...requestModel } = model;
  return createHash('sha256')
    .update(
      JSON.stringify([requestModel, key, Object.entries(headers).sort(([a], [b]) => a.localeCompare(b))]),
    )
    .digest('hex');
}
export function outboundHeaders(api, key, custom = {}, inherited = {}) {
  const headers = new Headers({ 'content-type': 'application/json', ...inherited });
  if (api === 'anthropic-messages') {
    if (!headers.has('anthropic-version')) headers.set('anthropic-version', '2023-06-01');
    if (key) headers.set('x-api-key', key);
  } else if (key) headers.set('authorization', 'Bearer ' + key);
  for (const [name, value] of Object.entries(custom)) headers.set(name, value);
  return headers;
}
export function modelCompatibility(model) {
  if (model.api !== 'openai-completions') return undefined;
  const hostname = new URL(model.baseUrl).hostname;
  const official = hostname === 'api.openai.com';
  return {
    maxTokensField:
      official || /^(o\d|gpt-[5-9])/i.test(model.model) ? 'max_completion_tokens' : 'max_tokens',
    supportsStore: official,
    supportsDeveloperRole: official,
    supportsReasoningEffort: official,
    requiresReasoningContentOnAssistantMessages: hostname.endsWith('deepseek.com'),
  };
}
export function modelHttpError(status) {
  if (status === 401 || status === 403) return tr('host.authenticationFailedHttp', { p0: status });
  if (status === 404) return tr('host.endpointModelFound');
  if (status === 429) return tr('host.rateQuotaLimit');
  if (status >= 300 && status < 400) return tr('host.endpointRedirectsEnter');
  return tr('host.modelServiceReturned', { p0: status });
}
export async function modelFetch(url, options) {
  let response;
  try {
    response = await fetch(url, { ...options, redirect: 'manual' });
  } catch (error) {
    throw Error(
      error.name === 'AbortError' || error.name === 'TimeoutError'
        ? tr('host.modelRequestTimed')
        : tr('host.reachModelService'),
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Error(modelHttpError(response.status));
  }
  return response;
}
export async function modelJson(response) {
  const chunks = [];
  for await (const chunk of response.body) {
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw Error(tr('host.serviceReturnValid'));
  }
}
function metadata(item, fallback) {
  const id = String(item.id || item.name || fallback || '');
  if (!id || id.length > 240) return null;
  const modalities = item.input_modalities || item.inputModalities || item.modalities?.input || item.input;
  const caps = item.capabilities;
  const vision =
    typeof item.vision === 'boolean'
      ? item.vision
      : Array.isArray(modalities)
        ? modalities.includes('image')
        : Array.isArray(caps)
          ? caps.includes('vision')
          : typeof caps?.image_input?.supported === 'boolean'
            ? caps.image_input.supported
            : null;
  const limit = Number(
    item.context_window || item.contextWindow || item.max_input_tokens || item.limit?.context,
  );
  return {
    id,
    name: String(item.display_name || item.name || id),
    vision,
    contextWindow: limit > 0 ? limit : null,
  };
}
export class ModelProfiles {
  constructor({ vault, read, storeEdition = false }) {
    Object.assign(this, { vault, read, storeEdition });
  }
  async resolve(input, { requireModel = true } = {}) {
    const previous = this.read().find((model) => model.id === input?.id),
      raw = { ...previous, ...input };
    const api = raw.api || DEFAULT_MODEL_API;
    if (!MODEL_APIS.includes(api)) throw Error(tr('host.chooseSupportedApi'));
    const mediaInput = raw.mediaInput || 'none';
    if (!MEDIA_INPUTS.includes(mediaInput) || (mediaInput !== 'none' && api !== 'openai-completions'))
      throw Error(tr('host.originalAudioVideo'));
    if (requireModel && !String(raw.model || '').trim()) throw Error(tr('host.enterModelId'));
    const contextWindow = Number(raw.contextWindow ?? 131072),
      maxTokens = Number(raw.maxTokens ?? 8192);
    if (
      !Number.isInteger(contextWindow) ||
      contextWindow < 1024 ||
      contextWindow > 4000000 ||
      !Number.isInteger(maxTokens) ||
      maxTokens < 1 ||
      maxTokens >= contextWindow
    )
      throw Error(tr('host.enterValidInteger'));
    const model = {
      id: previous?.id || input?.id,
      name: String(raw.name || '')
        .trim()
        .slice(0, 80),
      api,
      baseUrl: modelBase(raw.baseUrl, api),
      model: String(raw.model || '').trim(),
      vision: !!raw.vision,
      mediaInput,
      contextWindow,
      maxTokens,
    };
    if (this.storeEdition) assertStoreModelEndpoint(model.baseUrl);
    let key = input?.clearKey
      ? ''
      : input?.key || (previous?.encryptedKey ? await this.vault.open(previous.encryptedKey) : '');
    if (typeof key !== 'string' || /[^\x21-\x7e]/.test(key) || key.length > 16384)
      throw Error(tr('host.apiKeyFormat'));
    const rows = input?.headers ?? previous?.headers ?? [],
      entries = [],
      headers = {},
      names = new Set();
    if (!Array.isArray(rows) || rows.length > 20) throw Error(tr('common.add20Headers'));
    let total = 0;
    for (const row of rows) {
      if (!row.name && !row.value && !row.hasValue && !row.encryptedValue) continue;
      const name = String(row.name || '').trim(),
        lower = name.toLowerCase();
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || name.length > 128 || managedHeaders.has(lower))
        throw Error(tr('host.headerNameInvalid'));
      if (names.has(lower)) throw Error(tr('host.headerNamesUnique'));
      names.add(lower);
      const saved = previous?.headers?.find((header) => header.id === row.id);
      const value = row.value || (saved?.encryptedValue ? await this.vault.open(saved.encryptedValue) : '');
      if (typeof value !== 'string' || !value || /[\r\n]/.test(value) || value.length > 4096)
        throw Error(tr('host.enterValidHeader'));
      try {
        new Headers({ [name]: value });
      } catch {
        throw Error(tr('host.headerValueContains'));
      }
      total += name.length + value.length;
      if (total > 16384) throw Error(tr('host.headersTotal16'));
      entries.push({
        id: saved?.id || randomUUID(),
        name,
        value,
        enabled: row.enabled !== false,
        encryptedValue: saved?.encryptedValue,
        unchanged: saved && !row.value,
      });
      if (row.enabled !== false) headers[lower] = value;
    }
    return { model, key, headers, entries, previous };
  }
  async store(input, resolved) {
    const { model, key, entries, previous } = resolved;
    const stored = { ...model, id: previous?.id || randomUUID() };
    if (key)
      stored.encryptedKey =
        input.key || !previous?.encryptedKey ? await this.vault.seal(key) : previous.encryptedKey;
    stored.headers = await Promise.all(
      entries.map(async (entry) => ({
        id: entry.id,
        name: entry.name,
        enabled: entry.enabled,
        encryptedValue: entry.unchanged ? entry.encryptedValue : await this.vault.seal(entry.value),
      })),
    );
    return stored;
  }
  async discover(input) {
    const resolved = await this.resolve(input, { requireModel: false }),
      { model, key, headers } = resolved;
    const found = new Map();
    let url = endpointFor(model, 'models');
    for (let page = 0; page < 10; page++) {
      const response = await modelFetch(url, {
        headers: outboundHeaders(model.api, key, headers),
        signal: AbortSignal.timeout(15000),
      });
      const body = await modelJson(response);
      const list = Array.isArray(body.data)
        ? body.data
        : Array.isArray(body.models)
          ? body.models
          : body.models && typeof body.models === 'object'
            ? Object.entries(body.models).map(([id, info]) => ({ ...info, id }))
            : null;
      if (!list) throw Error(tr('host.endpointExposeReadable'));
      for (const item of list) {
        const parsed = metadata(item);
        if (parsed) found.set(parsed.id, parsed);
      }
      if (model.api !== 'anthropic-messages' || !body.has_more || !body.last_id) break;
      url = endpointFor(model, 'models') + '?limit=100&after_id=' + encodeURIComponent(body.last_id);
    }
    return { models: [...found.values()], source: 'endpoint' };
  }
  async probe(input) {
    const resolved = await this.resolve(input),
      { model, key, headers } = resolved,
      code = randomUUID(),
      tokenLimit = Math.min(model.maxTokens, 2048);
    const name = 'kaka_connection_check',
      schema = {
        type: 'object',
        properties: { code: { type: 'string' } },
        required: ['code'],
        additionalProperties: false,
      };
    const prompt = tr('host.callCodeConnection', { p0: name, p1: code });
    let body;
    if (model.api === 'anthropic-messages')
      body = {
        model: model.model,
        max_tokens: tokenLimit,
        messages: [{ role: 'user', content: prompt }],
        tools: [{ name, description: 'Connection check', input_schema: schema }],
        tool_choice: { type: 'tool', name },
      };
    else if (model.api === 'openai-responses')
      body = {
        model: model.model,
        input: prompt,
        max_output_tokens: tokenLimit,
        store: false,
        tools: [
          { type: 'function', name, description: 'Connection check', parameters: schema, strict: true },
        ],
        tool_choice: { type: 'function', name },
      };
    else
      body = {
        model: model.model,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: tokenLimit,
        stream: false,
        tools: [
          { type: 'function', function: { name, description: 'Connection check', parameters: schema } },
        ],
        tool_choice: { type: 'function', function: { name } },
      };
    if (
      model.api === 'openai-completions' &&
      modelCompatibility(model).maxTokensField === 'max_completion_tokens'
    ) {
      body.max_completion_tokens = body.max_tokens;
      delete body.max_tokens;
    }
    const response = await modelFetch(endpointFor(model), {
      method: 'POST',
      headers: outboundHeaders(model.api, key, headers),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    const result = await modelJson(response);
    let call, text;
    if (model.api === 'anthropic-messages') {
      call = result.content?.find((item) => item.type === 'tool_use' && item.name === name);
      text = result.content
        ?.filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('');
    } else if (model.api === 'openai-responses') {
      call = result.output?.find((item) => item.type === 'function_call' && item.name === name);
      text = result.output
        ?.flatMap((item) => item.content || [])
        .filter((item) => item.type === 'output_text')
        .map((item) => item.text)
        .join('');
    } else {
      const message = result.choices?.[0]?.message;
      call = message?.tool_calls?.find((item) => item.function?.name === name);
      text = typeof message?.content === 'string' ? message.content : '';
    }
    let args = call?.input || call?.arguments || call?.function?.arguments;
    try {
      if (typeof args === 'string') args = JSON.parse(args);
    } catch {
      args = null;
    }
    if (!call && !text) throw Error(tr('host.endpointRespondedWithout'));
    let safeText = String(text || '').slice(0, 400);
    for (const secret of [key, ...Object.values(headers)])
      if (secret) safeText = safeText.replaceAll(secret, '[redacted]');
    return {
      ok: true,
      response: safeText,
      verified: args?.code === code,
      usage: result.usage || null,
      fingerprint: modelFingerprint(resolved),
    };
  }
}
