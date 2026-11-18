export const deviceEventGroups: Record<string, string>;
export const deviceEvents: Record<
  string,
  { group: string; field: string; to?: boolean; parameter?: 'threshold' | 'app'; label: string }
>;
