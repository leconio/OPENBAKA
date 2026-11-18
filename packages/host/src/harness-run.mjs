import { t as tr } from '../../i18n/src/index.mjs';
import { validatedSessionEvent } from '@deepseek-ai/dsh-sdk-client';

/** Own a complete session activity, including user updates accepted at the idle boundary. */
export async function runWithUpdates(client, task, blocks, notify = () => {}, register = () => {}) {
  const subscription = client.subscribeSessionTree(task.sessionId),
    notifications = [],
    events = [],
    seen = new Set();
  let done = false,
    rejectStream;
  const failure = new Promise((_, reject) => (rejectStream = reject));
  failure.catch(() => {});
  const context = {
    open: false,
    pending: [],
    async submit(content) {
      if (!context.open)
        throw Object.assign(new Error(tr('host.taskFinishingSend')), { code: 'TASK_FINISHING' });
      const promise = client.prompt(task.sessionId, content);
      context.pending.push(promise);
      const messageId = await promise;
      return {
        messageId,
        get read() {
          return seen.has(messageId);
        },
      };
    },
  };
  const fold = (n) => {
    notifications.push(n);
    if (n.params?.event && n.params.sessionId === task.sessionId) {
      const e = validatedSessionEvent(n.params.event);
      events.push(e);
      if (e.type === 'agent/inbox/spliced') for (const m of e.data?.inserted || []) seen.add(m.id);
    }
    notify(n);
  };
  const collecting = (async () => {
    try {
      for await (const n of subscription) fold(n);
    } catch (error) {
      if (!done) rejectStream(error);
    }
  })();
  const wait = () =>
    Promise.race([client.request('session/wait', { sessionId: task.sessionId }, 86400000), failure]);
  register(context);
  try {
    task.acceptingUpdates = false;
    task.updatePhase = 'starting';
    const initialMessageId = await client.prompt(task.sessionId, blocks);
    context.open = true;
    task.acceptingUpdates = true;
    task.updatePhase = 'open';
    notify({ params: { event: { type: 'host/update-ready' } } });
    await wait();
    context.open = false;
    task.acceptingUpdates = false;
    task.updatePhase = 'closing';
    // A prompt request can be in flight when the first wait resolves. Await
    // its durable acknowledgement, then wait for all accepted work once more.
    if (context.pending.length) {
      await Promise.allSettled(context.pending);
      await wait();
    }
    let n;
    while ((n = subscription.tryNext()) !== undefined) fold(n);
    done = true;
    subscription.close();
    await collecting;
    const last = events.findLast((e) => e.type === 'assistant/message');
    return {
      sessionId: task.sessionId,
      initialMessageId,
      finalResponse:
        last?.data.message.content
          .filter((p) => p.type === 'text')
          .map((p) => p.text)
          .join('') || '',
      events,
      notifications,
    };
  } finally {
    context.open = false;
    task.acceptingUpdates = false;
    task.updatePhase = 'closed';
    done = true;
    subscription.close();
    await collecting;
    register(null);
  }
}
