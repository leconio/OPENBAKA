// Payload-free timings. Never accept tool arguments, model bodies or UI content.
const rounded = (ms) => Math.round(Math.max(0, ms) * 10) / 10;
const stats = (task) =>
  (task.performance ||= { version: 1, stages: {}, tools: {}, modelRequests: 0, modelFailures: 0 });
function accumulate(bucket, key, ms) {
  if (!Number.isFinite(ms)) return;
  const item = (bucket[key] ||= { count: 0, totalMs: 0, maxMs: 0 });
  item.count++;
  item.totalMs = rounded(item.totalMs + ms);
  item.maxMs = Math.max(item.maxMs, rounded(ms));
}
export function recordTiming(task, phase, ms) {
  if (task) accumulate(stats(task).stages, phase, ms);
}
export function recordAgentCall(task) {
  const value = stats(task);
  value.agentCalls = (value.agentCalls || 0) + 1;
}
export function recordPhoneTiming(task, name, timing) {
  if (!task) return;
  accumulate(stats(task).tools, name, timing.toolMs);
  for (const [key, phase] of [
    ['queueMs', 'mobileQueue'],
    ['connectMs', 'mobileConnect'],
    ['toolMs', 'mobileTool'],
    ['inputGuardMs', 'inputGuard'],
    ['fetchMs', 'uiFetch'],
    ['settleMs', 'uiSettle'],
    ['refValidationMs', 'refValidation'],
    ['bindingMs', 'uiBinding'],
    ['actionWaitMs', 'actionWait'],
    ['touchHoldMs', 'touchHold'],
    ['doubleTapGapMs', 'doubleTapGap'],
  ])
    if (timing[key] !== undefined) recordTiming(task, phase, timing[key]);
  if (timing.backend === 'android-rpc') {
    const observation = (stats(task).observations ||= {
      count: 0,
      nativeSnapshots: 0,
      rawBytes: 0,
      outputBytes: 0,
      omittedNodes: 0,
    });
    observation.count++;
    for (const [source, target] of [
      ['readSnapshots', 'nativeSnapshots'],
      ['rawBytes', 'rawBytes'],
      ['outputBytes', 'outputBytes'],
      ['omittedNodes', 'omittedNodes'],
    ])
      if (Number.isFinite(timing[source])) observation[target] += timing[source];
  }
}
export function recordModelTiming(task, timing) {
  if (!task) return;
  const value = stats(task);
  value.modelRequests++;
  if (!timing.ok) value.modelFailures++;
  recordTiming(task, 'modelResponse', timing.durationMs);
  if (timing.firstByteMs !== null) recordTiming(task, 'modelFirstByte', timing.firstByteMs);
}
