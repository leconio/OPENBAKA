import { CONTEXT_WINDOW_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm';
import { isRecoverableLength } from '@earendil-works/pi-ai/utils/overflow';

export const name = 'kaka-context-guard';
export const inject = ['llm'];

// pi-ai can shrink maxTokens using its own text estimate, independently of
// DSH's usage-backed meter. Route a premature length stop through DSH's bounded
// native compaction recovery instead of accepting a one-token/partial answer.
export async function* recoverShortTruncation(stream, options) {
  let usage;
  for await (const chunk of stream) {
    if (chunk.type === 'usage') usage = chunk.usage;
    if (
      options.provider === 'kaka-model' &&
      !options.signal?.aborted &&
      chunk.type === 'finish' &&
      chunk.reason.kind === 'max-tokens' &&
      usage &&
      isRecoverableLength({ stopReason: 'length', usage: { output: usage.outputTokens } }, options.maxTokens)
    ) {
      yield {
        ...chunk,
        reason: {
          kind: 'error',
          failure: {
            code: CONTEXT_WINDOW_EXCEEDED_CODE,
            message:
              'The adapter truncated below the requested output budget; compact the context before retrying.',
          },
        },
      };
    } else yield chunk;
  }
}

export function apply(ctx) {
  ctx.on('llm/stream', (options, next) => recoverShortTruncation(next(), options));
}
