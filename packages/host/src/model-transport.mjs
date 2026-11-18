import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createParser } from 'eventsource-parser';
import { fetch as relayFetch, getGlobalDispatcher } from 'undici';
import { isContextWindowExceededError, isQuotaExceededError } from '@deepseek-ai/dsh-llm';
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow';
import { endpointFor, outboundHeaders, modelHttpError } from './model-profiles.mjs';
import { modelRuntimePolicy } from './model-runtime-policy.mjs';
import { t as tr } from '../../i18n/src/index.mjs';
import { performance } from 'node:perf_hooks';

// Observe visible text for the conversation preview. DSH still consumes the original stream.
function replyDelta(api, event) {
  if (api === 'anthropic-messages') {
    if (event?.delta?.type === 'text_delta') return event.delta.text;
    if (event?.type === 'content_block_start' && event.content_block?.type === 'text')
      return event.content_block.text;
    return '';
  }
  if (api === 'openai-responses') {
    return event?.type === 'response.output_text.delta' || event?.type === 'response.refusal.delta'
      ? event.delta
      : '';
  }
  return event?.choices?.[0]?.delta?.content;
}

function observeReply(api, report) {
  let text = '';
  const maxLength = 128 * 1024;
  const decoder = new TextDecoder();
  const parser = createParser({
    maxBufferSize: 1024 * 1024,
    onEvent({ data }) {
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      const delta = replyDelta(api, event);
      if (typeof delta !== 'string' || !delta || text.length >= maxLength) return;
      text += delta.slice(0, maxLength - text.length);
      report(text);
    },
  });
  return (chunk) => parser.feed(decoder.decode(chunk, { stream: true }));
}

// Keep the native adapter's recovery classifications without reflecting an
// arbitrary provider error body (which can echo prompts or credentials).
async function providerError(upstream, progress) {
  const chunks = [];
  let bytes = 0;
  if (upstream.body)
    for await (const chunk of upstream.body) {
      progress();
      chunks.push(chunk.subarray(0, Math.max(0, 65536 - bytes)));
      bytes += chunk.length;
      if (bytes >= 65536) break;
    }
  const text = Buffer.concat(chunks).toString('utf8');
  let detail = text;
  try {
    const parsed = JSON.parse(text);
    detail = [
      parsed.error?.code,
      parsed.error?.type,
      parsed.error?.message,
      parsed.code,
      parsed.type,
      parsed.message,
    ]
      .filter((value) => typeof value === 'string')
      .join(' ');
  } catch {}
  if (![401, 403].includes(upstream.status)) {
    if (
      isContextWindowExceededError(detail) ||
      isContextOverflow({ stopReason: 'error', errorMessage: detail })
    )
      return {
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
        message: 'Input exceeds the context window of this model (context_length_exceeded).',
      };
    if (isQuotaExceededError(detail))
      return {
        type: 'insufficient_quota',
        code: 'insufficient_quota',
        message: 'Account quota exceeded (insufficient_quota).',
      };
  }
  return { type: 'provider_error', message: modelHttpError(upstream.status) };
}

function retryHeaders(headers) {
  const result = {};
  const after = headers.get('retry-after');
  if (after && Number.isFinite(Number(after)) && Number(after) >= 0)
    result['retry-after'] = String(Number(after));
  else if (after && Number.isFinite(Date.parse(after)))
    result['retry-after'] = new Date(Date.parse(after)).toUTCString();
  const milliseconds = headers.get('retry-after-ms');
  if (milliseconds && Number.isFinite(Number(milliseconds)) && Number(milliseconds) >= 0)
    result['retry-after-ms'] = String(Number(milliseconds));
  const shouldRetry = headers.get('x-should-retry');
  if (['true', 'false'].includes(shouldRetry)) result['x-should-retry'] = shouldRetry;
  return result;
}

const sizeError = {
  type: 'request_too_large',
  message: 'Request exceeds the maximum size supported by this app.',
};

// Long-lived keys and custom header values never enter a DSH patch or child env.
export class ModelTransport {
  constructor({
    model,
    key,
    headers,
    onTiming,
    getTimingReporter,
    getReplyReporter,
    beforeRequest = () => {},
    policy = modelRuntimePolicy(model),
  }) {
    Object.assign(this, {
      model,
      key,
      headers,
      onTiming,
      getTimingReporter,
      getReplyReporter,
      beforeRequest,
    });
    this.policy = policy;
    this.token = randomUUID();
    this.requests = new Set();
  }
  async start() {
    this.server = http.createServer((request, response) => this.forward(request, response));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.url = 'http://127.0.0.1:' + this.server.address().port;
    return this;
  }
  async forward(request, response) {
    const expected =
      this.model.api === 'anthropic-messages'
        ? '/v1/messages'
        : this.model.api === 'openai-responses'
          ? '/v1/responses'
          : '/v1/chat/completions';
    if (
      request.headers.authorization !== `Bearer ${this.token}` &&
      request.headers['x-api-key'] !== this.token
    ) {
      response.writeHead(401);
      response.end();
      return;
    }
    if (request.method !== 'POST' || request.url.split('?')[0] !== expected) {
      response.writeHead(404);
      response.end();
      return;
    }
    if (
      this.policy.maxRequestBytes > 0 &&
      Number(request.headers['content-length']) > this.policy.maxRequestBytes
    ) {
      request.resume();
      response.writeHead(413, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: sizeError }));
      return;
    }
    try {
      this.beforeRequest();
    } catch {
      request.resume();
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: tr('host.confirmDataSharingFirst') } }));
      return;
    }
    const controller = new AbortController();
    const startedAt = performance.now();
    const reportTiming = this.getTimingReporter?.() || this.onTiming;
    const reportReply = this.getReplyReporter?.();
    let firstByteMs = null,
      ok = false;
    this.requests.add(controller);
    response.on('close', () => {
      if (!response.writableFinished) controller.abort();
    });
    let timer,
      settled = false;
    const progress = () => {
      if (!settled) timer.refresh();
    };
    const arm = (timeout) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), timeout);
      timer.unref();
    };
    arm(this.policy.requestTimeoutMs);
    const abortUpload = () => {
      if (!request.complete) request.destroy();
    };
    const abortRequest = () => controller.abort();
    controller.signal.addEventListener('abort', abortUpload);
    request.once('aborted', abortRequest);
    let overLimit = false;
    try {
      // Stream the exact JSON bytes; retaining a concatenated copy doubles
      // temporary memory for long contexts and multimodal histories.
      const policy = this.policy;
      async function* incoming() {
        let size = 0;
        for await (const chunk of request) {
          controller.signal.throwIfAborted();
          size += chunk.length;
          if (policy.maxRequestBytes > 0 && size > policy.maxRequestBytes) {
            overLimit = true;
            throw Error('request-size');
          }
          progress();
          yield chunk;
        }
        progress();
      }
      const inherited = {};
      for (const name of ['accept', 'content-type', 'anthropic-version', 'anthropic-beta', 'openai-beta'])
        if (request.headers[name]) inherited[name] = request.headers[name];
      const query = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
      const upstream = await relayFetch(endpointFor(this.model) + query, {
        method: 'POST',
        headers: outboundHeaders(this.model.api, this.key, this.headers, inherited),
        body: incoming(),
        duplex: 'half',
        redirect: 'manual',
        signal: controller.signal,
        // Retain the configured proxy dispatcher, while overriding fetch's
        // otherwise fixed five-minute header timeout for large-model prefill.
        dispatcher: {
          dispatch: (options, handler) =>
            getGlobalDispatcher().dispatch(
              {
                ...options,
                headersTimeout: policy.requestTimeoutMs,
                bodyTimeout: policy.streamIdleTimeoutMs,
              },
              handler,
            ),
        },
      });
      arm(policy.streamIdleTimeoutMs);
      if (!upstream.ok) {
        const error = await providerError(upstream, progress);
        response.writeHead(upstream.status, {
          'content-type': 'application/json',
          ...retryHeaders(upstream.headers),
        });
        response.end(JSON.stringify({ error }));
        return;
      }
      const contentType = upstream.headers.get('content-type') || 'application/json';
      response.writeHead(200, {
        'content-type': contentType,
        'cache-control': 'no-store',
      });
      if (upstream.body) {
        let observe =
          reportReply && /^text\/event-stream\b/i.test(contentType)
            ? observeReply(this.model.api, reportReply)
            : null;
        if (observe) reportReply('');
        const timing = new Transform({
          transform(chunk, _encoding, callback) {
            progress();
            firstByteMs ??= performance.now() - startedAt;
            try {
              observe?.(chunk);
            } catch {
              observe = null;
            }
            callback(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(upstream.body), timing, response, { signal: controller.signal });
      } else response.end();
      ok = true;
    } catch {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(overLimit ? 413 : 502, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: overLimit ? sizeError : { message: tr('host.modelConnectionFailed') },
          }),
        );
      } else response.destroy();
    } finally {
      settled = true;
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', abortUpload);
      request.off('aborted', abortRequest);
      this.requests.delete(controller);
      reportTiming?.({ durationMs: performance.now() - startedAt, firstByteMs, ok });
    }
  }
  async close() {
    for (const request of this.requests) request.abort();
    this.server?.closeAllConnections();
    if (this.server) await new Promise((resolve) => this.server.close(resolve));
    this.key = '';
    this.headers = {};
  }
}
