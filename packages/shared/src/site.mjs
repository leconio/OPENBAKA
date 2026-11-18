import { releaseInfo } from './release-info.mjs';

export function officialUrl(pathname = '/', locale = 'en', info = releaseInfo) {
  const chinese = /^zh/i.test(locale);
  const clean = pathname.startsWith('/') ? pathname : '/' + pathname;
  if (info.origin) return info.origin + (chinese ? '/zh' : '') + clean;

  const repository = `https://github.com/${info.repository}`;
  switch (clean.replace(/\/+$/, '')) {
    case '/download':
      return `${repository}/releases`;
    case '/support':
      return `${repository}/issues`;
    case '/guides/remote':
    case '/docs/remote':
      return `${repository}/blob/main/docs/remote-access.md`;
    case '/guides/share':
      return `${repository}/blob/main/docs/phone-network-sharing.md`;
    case '/guides':
    case '/docs':
      return `${repository}/blob/main/docs/${chinese ? 'help.md' : 'help.en.md'}`;
    default:
      return repository;
  }
}
