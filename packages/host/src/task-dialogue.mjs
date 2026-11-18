// Compatibility entry point; the conversation agent owns all foreground decisions.
export {
  ConversationAgent as TaskDialogue,
  dialogueContext,
  generateDialogue,
} from './conversation-agent.mjs';
