export const languages = ['system', 'zh-CN', 'en'];
export const supportedLocales = ['zh-CN', 'en'];

export function resolveLocale(preference = 'system', systemLocale = 'en') {
  const value = preference === 'system' ? systemLocale : preference;
  return /^zh(?:-|$)/i.test(value) ? 'zh-CN' : 'en';
}

export function interpolate(message, params = {}) {
  return String(message).replace(/\{(\w+)\}/g, (match, name) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

export function createI18n(catalogs, defaultLocale = 'zh-CN') {
  let locale = defaultLocale;

  function setLocale(preference = 'system', systemLocale = 'en') {
    locale = resolveLocale(preference, systemLocale);
    return locale;
  }

  function getLocale() {
    return locale;
  }

  function has(key, language = locale) {
    return Object.hasOwn(catalogs[resolveLocale(language)] ?? {}, key);
  }

  function t(key, params = {}, language = locale) {
    const resolved = resolveLocale(language);
    const message = catalogs[resolved]?.[key] ?? catalogs[defaultLocale]?.[key];
    if (message === undefined) return key;
    return interpolate(message, params);
  }

  function formatNumber(value, language = locale) {
    return new Intl.NumberFormat(resolveLocale(language)).format(value);
  }

  return { setLocale, getLocale, has, t, formatNumber };
}
