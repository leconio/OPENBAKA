import zhCommon from '../locales/zh-CN/common.mjs';
import zhDesktop from '../locales/zh-CN/desktop.mjs';
import zhHost from '../locales/zh-CN/host.mjs';
import zhShared from '../locales/zh-CN/shared.mjs';
import zhShare from '../locales/zh-CN/share.mjs';
import zhStore from '../locales/zh-CN/store.mjs';
import enCommon from '../locales/en/common.mjs';
import enDesktop from '../locales/en/desktop.mjs';
import enHost from '../locales/en/host.mjs';
import enShared from '../locales/en/shared.mjs';
import enShare from '../locales/en/share.mjs';
import enStore from '../locales/en/store.mjs';
import { createI18n, languages, resolveLocale, interpolate, supportedLocales } from './core.mjs';

export { languages, resolveLocale, interpolate, supportedLocales };

export const catalogs = {
  'zh-CN': { ...zhCommon, ...zhShared, ...zhShare, ...zhDesktop, ...zhHost, ...zhStore },
  en: { ...enCommon, ...enShared, ...enShare, ...enDesktop, ...enHost, ...enStore },
};

const i18n = createI18n(catalogs);

export const setLocale = i18n.setLocale;
export const getLocale = i18n.getLocale;
export const has = i18n.has;
export const formatNumber = i18n.formatNumber;
export const t = i18n.t;
