export const catalogs: Record<string, Record<string, string>>;
export function setLocale(preference?: string, systemLocale?: string): 'zh-CN' | 'en';
export function getLocale(): 'zh-CN' | 'en';
export function has(key: string, language?: string): boolean;
export function t(key: string, params?: Record<string, unknown>, language?: string): string;
export function formatNumber(value: number, language?: string): string;
