// One policy for the native adapter and its credential-isolating relay. The
// context window includes both input and the requested output reservation.
export function modelRuntimePolicy(model) {
  const contextWindow = model.contextWindow || 131072;
  const maxTokens = model.maxTokens || 8192;
  const inputBudget = contextWindow - maxTokens;
  return {
    contextWindow,
    maxTokens,
    // Large prompts can have a long prefill before their first response byte.
    requestTimeoutMs: Math.min(900000, Math.max(180000, Math.ceil(contextWindow / 131072) * 90000)),
    streamIdleTimeoutMs: 180000,
    // The relay streams uploads with backpressure; the provider owns its quota.
    maxRequestBytes: 0,
    compaction: {
      thresholdRatio: 0.8,
      retainRatio: 0.16,
      headroomTokens: Math.min(65536, Math.max(0, Math.floor(inputBudget * 0.1))),
      // DSH's default is 65,536, which can exceed this provider's output cap.
      maxTokens: Math.min(maxTokens, 16384),
    },
  };
}
