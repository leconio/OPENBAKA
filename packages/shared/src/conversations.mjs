const terminal = new Set(['completed', 'failed', 'canceled', 'interrupted']);

export const conversationId = (task) => task?.sessionId || task?.id;

// Existing storage is newest-first. Reverse first so equal timestamps keep
// insertion order, including several messages submitted in one millisecond.
export function conversationTurns(tasks, selected) {
  const task = typeof selected === 'string' ? tasks.find((item) => item.id === selected) : selected;
  if (!task) return [];
  const id = conversationId(task);
  return tasks
    .filter((item) => conversationId(item) === id)
    .reverse()
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export function currentConversationTask(tasks, selected) {
  const turns = conversationTurns(tasks, selected);
  return (
    turns.find((task) => !terminal.has(task.status) && !['queued', 'waiting_device'].includes(task.status)) ||
    turns.find((task) => !terminal.has(task.status)) ||
    turns.at(-1)
  );
}

export function conversationEntries(tasks) {
  const groups = new Map();
  for (const task of tasks) {
    const id = conversationId(task);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(task);
  }
  return [...groups.values()]
    .map((group) => {
      const turns = conversationTurns(group, group[0]),
        current = currentConversationTask(group, group[0]),
        first = turns[0],
        latest = turns.at(-1);
      let updatedAt = latest.createdAt;
      let updatedTime = Date.parse(updatedAt);
      for (const turn of turns) {
        for (const update of turn.updates || []) {
          const time = Date.parse(update.createdAt);
          if (time > updatedTime) {
            updatedAt = update.createdAt;
            updatedTime = time;
          }
        }
      }
      return {
        ...current,
        title: first.title,
        createdAt: first.createdAt,
        updatedAt,
        archived: turns.every((task) => task.archived),
        turns,
      };
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function recentConversations(tasks) {
  return conversationEntries(tasks).filter(
    (conversation) => !conversation.archived && conversation.turns.some((turn) => !turn.scheduled),
  );
}
