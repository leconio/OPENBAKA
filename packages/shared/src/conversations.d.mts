export interface ConversationTurn {
  id: string;
  sessionId?: string;
  createdAt: string;
  title: string;
  status: string;
  archived?: boolean;
  [key: string]: any;
}
export function conversationId(task?: ConversationTurn | null): string | undefined;
export function conversationTurns<T extends ConversationTurn>(tasks: T[], selected?: T | string | null): T[];
export function currentConversationTask<T extends ConversationTurn>(
  tasks: T[],
  selected?: T | string | null,
): T | undefined;
export function conversationEntries<T extends ConversationTurn>(
  tasks: T[],
): (T & {
  updatedAt: string;
  archived: boolean;
  turns: T[];
})[];
export const recentConversations: typeof conversationEntries;
