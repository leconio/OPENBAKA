export function normalizeSettingsSection(value: string) {
  return value === 'tasks' ? 'data' : value === 'environment' ? 'diagnostics' : value;
}
