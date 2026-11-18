import { releaseInfo } from './release-info.mjs';

export function officialUrl(pathname = '/', locale = 'en') {
  const prefix = /^zh/i.test(locale) ? '/zh' : '';
  const clean = pathname.startsWith('/') ? pathname : '/' + pathname;
  return releaseInfo.origin + prefix + clean;
}
