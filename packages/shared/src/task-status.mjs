// Keep persisted interruption and live completion semantics identical everywhere.
export const terminalStatuses = new Set(['completed', 'failed', 'canceled', 'interrupted']);
