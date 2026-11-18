import zhCommon from '../locales/zh-CN/common.mjs';
import zhShare from '../locales/zh-CN/share.mjs';
import enCommon from '../locales/en/common.mjs';
import enShare from '../locales/en/share.mjs';
import { createI18n } from './core.mjs';

export const catalogs = {
  'zh-CN': { ...zhCommon, ...zhShare },
  en: { ...enCommon, ...enShare },
};

const i18n = createI18n(catalogs);

export const setLocale = i18n.setLocale;
export const getLocale = i18n.getLocale;
export const has = i18n.has;
export const formatNumber = i18n.formatNumber;
export const t = i18n.t;
