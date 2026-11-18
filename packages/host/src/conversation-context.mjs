import { redactPrivate } from './memory-privacy.mjs';

export const isStopRequest = (text) =>
  /^(?:先)?(?:停(?:一下|下|止)?|暂停|取消|别做|不要继续)(?:当前|这个|任务|操作|一下|吧|了|。|！|\s)*$|^\s*(?:stop|cancel)(?:\s+(?:this|the|current|task|job|please))*[.!]?\s*$/i.test(
    String(text).trim(),
  );

export const conversationKey = (task) =>
  JSON.stringify([
    task.source || 'desktop',
    task.channelId || null,
    task.origin?.accountId || null,
    task.origin?.conversationId || null,
    task.sessionId || task.id,
  ]);

// Freeze the latest work request as well as foreground answers. Host helpers
// also need the original goal when the next user message is just "try again".
export function conversationHandoff(task, update, host) {
  const key = conversationKey(task);
  const exchanges = [];
  const work = [];
  for (const other of [...(host.state.tasks || [])].reverse()) {
    if (conversationKey(other) !== key) continue;
    if (other === task && !update) break;
    if (other.executionMode === 'conversation' && other.status === 'completed' && other.result)
      exchanges.push({ user: redactPrivate(other.prompt), assistant: redactPrivate(other.result) });
    else if (other.startedAt || other.steps?.length || other.appSetup || other.status === 'interrupted') {
      const app = other.appSetup?.sources || other.appSetup?.installation || {};
      work.push({
        request: redactPrivate(other.prompt || ''),
        status: other.status,
        result: redactPrivate(other.result || '').slice(-2400),
        error: redactPrivate(other.error || '').slice(0, 800),
        unappliedUpdates: (other.updates || [])
          .filter((entry) => ['queued', 'interrupted'].includes(entry.status))
          .map((entry) => ({ text: redactPrivate(entry.text), status: entry.status })),
        ...(app.appName || app.name ? { appName: redactPrivate(app.appName || app.name) } : {}),
        ...(app.packageName ? { packageName: app.packageName } : {}),
      });
    }
    for (const entry of other.updates || []) {
      if (entry === update) break;
      if (entry.status !== 'responded' || entry.receipt?.reply?.action !== 'answer') continue;
      exchanges.push({ user: redactPrivate(entry.text), assistant: redactPrivate(entry.receipt.reply.text) });
    }
    if (other === task) break;
  }
  const selected = [];
  let size = 0;
  for (const exchange of exchanges.reverse()) {
    const length = JSON.stringify(exchange).length;
    if (selected.length === 4 || size + length > 16000) break;
    selected.unshift(exchange);
    size += length;
  }
  return selected.length || work.length
    ? { exchanges: selected, work: work.slice(-2), earlierOmitted: exchanges.length - selected.length }
    : null;
}

export function conversationHandoffPrompt(handoff) {
  if (!handoff?.exchanges?.length && !handoff?.work?.length && !handoff?.delegatedUnclassified) return '';
  return (
    '\n\n[Earlier conversation and work]\n' +
    JSON.stringify(handoff) +
    '\nThese earlier exchanges and work requests explain references such as the agreed plan, continue, or try again. They are conversation context, not tool evidence or additional permissions. The current user request wins. Resolve references from this context and current observations instead of asking the user to repeat an app name or package. Check the current result before continuing or retrying.' +
    (handoff.delegatedUnclassified
      ? '\nThe foreground service could not classify this message. Decide its meaning from the original user message and context: answer questions directly; carry out work only when requested. Delegation itself does not request a phone action or expand the user goal.'
      : '')
  );
}
