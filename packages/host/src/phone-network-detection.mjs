import { observationElements } from './android-observation.mjs';

export function needsPhoneNetwork(task, name, args = {}) {
  if (name === 'mobile_open_url') return /^https?:\/\//i.test(args.url || '');
  if (name !== 'mobile_launch_app') return false;
  return /https?:\/\/|浏览网页|上网|联网|搜索|下载|在线视频|查.{0,8}天气|\b(?:browse|search|download|online|website)\b/i.test(
    task.prompt || '',
  );
}

export function phoneShowsOffline(result) {
  if (!result || result.isError) return false;
  let elements;
  try {
    elements = observationElements(result);
  } catch {
    return false;
  }
  return elements.some((element) => {
    const text = String(element.text || element.label || '').trim();
    return (
      text.length < 200 &&
      /^(?:无网络连接|未连接到互联网|网络未连接|请检查(?:你的|您的)?网络(?:连接)?|无法连接(?:到)?网络|您目前处于离线状态|没有网络连接|网络连接不可用|you(?:'|’)?re offline|no internet(?: connection)?|no network connection|check your internet connection|ERR_INTERNET_DISCONNECTED)[。.!！]?$/i.test(
        text,
      )
    );
  });
}

// Absence of Android's default network is positive offline evidence. Missing
// validation alone may be a blocked probe or captive portal, so it is unknown.
export function defaultPhoneNetwork(dump) {
  const value = dump.match(/^\s*Active default network:\s*(\S+)/im)?.[1]?.toLowerCase();
  if (value === 'none' || value === 'null' || value === '-1') return 'offline';
  if (value && /^\d+$/.test(value)) return 'present';
  return 'unknown';
}
