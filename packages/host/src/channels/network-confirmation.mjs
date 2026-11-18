import { t as tr } from '../../../i18n/src/index.mjs';

export function networkRequestCode(request) {
  const code = request?.id?.slice(0, 8);
  return /^[a-f0-9]{8}$/i.test(code || '') ? code.toLowerCase() : null;
}
export function networkChoices(request) {
  const code = networkRequestCode(request);
  if (!code) return [];
  return [
    { label: tr('common.enableNetworkSharing'), value: `kn:${code}:on` },
    { label: tr('common.notNow'), value: `kn:${code}:off` },
  ];
}
export function networkReply(text) {
  text = String(text).trim();
  const command = text.match(/^\/network\s+([a-f0-9]{8})\s+(on|off)$/i);
  if (command) return { code: command[1].toLowerCase(), allow: command[2].toLowerCase() === 'on' };
  const words = text.match(/^(启用网络共享|暂不开启网络共享|enable network|skip network)\s+([a-f0-9]{8})$/i);
  if (words)
    return { code: words[2].toLowerCase(), allow: /^(启用网络共享|enable network)$/i.test(words[1]) };
  if (/^\/network(?:\s|$)|^(?:启用网络共享|暂不开启网络共享|enable network|skip network)(?:\s|$)/i.test(text))
    return { invalid: true };
  return null;
}
