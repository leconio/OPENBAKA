import type { ConversationTurn } from './conversations.mjs';
export function isExecutionTask(task?: ConversationTurn | null): boolean;
export function activityStatus(task: ConversationTurn, manualTaskId?: string): string;
export function needsTaskAttention(task: ConversationTurn, manualTaskId?: string): boolean;
export function activitySummary(
  tasks: ConversationTurn[],
  options?: { manualTaskId?: string },
): {
  total: number;
  unfinished: number;
  running: number;
  queued: number;
  attention: number;
  stopping: number;
  ended: number;
};
export function activityEvent(task: ConversationTurn): { text: string; name?: string; time: string };
export function taskActivity<T extends ConversationTurn>(
  tasks: T[],
  options?: { manualTaskId?: string },
): T[];
