// Only lifecycle changes invalidate a generated reply. Ordinary tool progress
// keeps its observation timestamp and must not cause an endless regeneration.

// Independent foreground lanes, inspired by OpenClaw's per-session admission.
// Every accepted message keeps custody; no latest-wins cancellation may drop an
// unforwarded instruction. Host-owned revisions fence late async decisions.
import {
  randomUUID,
  delay,
  MODEL_APIS,
  endpointFor,
  modelCompatibility,
  modelFetch,
  modelJson,
  outboundHeaders,
  mediaResponse,
  redactPrivate,
  memoryScope,
  terminalStatuses,
  tr,
  conversationKey,
  isStopRequest,
  abortableWait,
  inputPending,
  resumableIntervention,
  deliveryFailure,
  modelRuntimePolicy,
  queuedTaskBlocker,
  clip,
  dialogueContext,
  lifecycle,
  parseDialogueJson,
  generateDialogue,
} from './conversation-agent/context.mjs';
export { dialogueContext, generateDialogue };
export { conversationKey, isStopRequest } from './conversation-agent/context.mjs';
import { queueMethods } from './conversation-agent/queue.mjs';
import { deliveryMethods } from './conversation-agent/delivery.mjs';
import { lifecycleMethods } from './conversation-agent/lifecycle.mjs';

export class ConversationAgent {
  constructor(
    host,
    {
      generate = generateDialogue,
      debounceMs = 100,
      timeoutMs,
      memoryTimeoutMs = 2000,
      sendTimeoutMs = 8000,
    } = {},
  ) {
    Object.assign(this, { host, generate, debounceMs, timeoutMs, memoryTimeoutMs, sendTimeoutMs });
    this.pending = new Map();
    this.seen = new WeakMap();
    this.deliveries = new Set();
    this.deliveryLanes = new Map();
    this.publishing = new WeakSet();
    this.endDeliveries = new WeakMap();
    this.active = 0;
  }
}

for (const [name, method] of Object.entries({
  ...queueMethods,
  ...deliveryMethods,
  ...lifecycleMethods,
}))
  Object.defineProperty(ConversationAgent.prototype, name, {
    value: method,
    writable: true,
    configurable: true,
  });
