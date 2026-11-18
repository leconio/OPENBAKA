import { t as tr } from '../../../i18n/src/index.mjs';
import { validPackage } from '../app-info.mjs';
import { observationElements } from '../android-observation.mjs';
import { openAppActivity } from '../android-app-permissions.mjs';
import { storeListingUri } from '../app-store-identity.mjs';

const chrome = 'com.android.chrome';

const stores = [
  ['galaxy', 'Galaxy Store', 'com.sec.android.app.samsungapps', /samsung/i],
  ['huawei', 'AppGallery', 'com.huawei.appmarket', /huawei/i],
  ['honor', 'HONOR App Market', 'com.hihonor.appmarket', /honor/i],
  ['xiaomi', 'GetApps', 'com.xiaomi.mipicks', /xiaomi|redmi|poco/i],
  ['mi-market', '小米应用商店', 'com.xiaomi.market', /xiaomi|redmi|poco/i],
  ['oppo', 'App Market', 'com.oppo.market', /oppo|realme|oneplus/i],
  ['heytap', 'App Market', 'com.heytap.market', /oppo|realme|oneplus/i],
  ['vivo', 'V-Appstore', 'com.bbk.appstore', /vivo|iqoo/i],
  ['mumu', 'MuMu 应用商店', 'com.mumu.store', /mumu|netease/i],
  ['play', 'Google Play', 'com.android.vending'],
  ['fdroid', 'F-Droid', 'org.fdroid.fdroid'],
  ['droidify', 'Droid-ify', 'com.looker.droidify'],
  ['neo-store', 'Neo Store', 'com.machiav3lli.fdroid'],
  ['aurora', 'Aurora Store', 'com.aurora.store'],
  ['tencent', '应用宝', 'com.tencent.android.qqdownloader'],
  ['coolapk', '酷安', 'com.coolapk.market'],
];

const installLabel = /^(?:install|安装|安裝|免费安装|免費安裝)$/i;

export function installationSources(manufacturer, installed) {
  const rank = ([id, , , vendor]) =>
    vendor?.test(manufacturer) || (id === 'mumu' && installed.has('com.mumu.store'))
      ? 0
      : id === 'play'
        ? 1
        : ['fdroid', 'droidify', 'neo-store'].includes(id)
          ? 2
          : 3;
  const ordered = stores
    .map((store, index) => ({ store, index }))
    .sort((a, b) => rank(a.store) - rank(b.store) || a.index - b.index)
    .map(({ store: [id, name, handler, vendor] }) => ({
      id,
      name,
      handler,
      kind: 'store',
      installed: installed.has(handler),
      category:
        vendor?.test(manufacturer) || (id === 'mumu' && installed.has(handler))
          ? 'manufacturer'
          : id === 'play'
            ? 'play'
            : 'other_store',
    }));
  return [
    ...ordered,
    ...[
      ['official-web', '官网', 'Android official website APK download'],
      ['publisher-releases', '开发者官方发布页', 'Android official developer GitHub releases APK'],
      ['apk-archive', '可信 APK 存档', 'site:apkmirror.com Android APK'],
    ].map(([id, name, query]) => ({
      id,
      name,
      query,
      handler: installed.has(chrome) ? chrome : null,
      kind: 'web',
      transport: installed.has(chrome) ? 'phone' : 'host',
      installed: true,
    })),
  ];
}

export const installSourceProperties = {
  appName: { type: 'string', minLength: 1, maxLength: 160 },
  packageName: {
    type: 'string',
    maxLength: 240,
    description:
      'Optional Android package resolved by the model from the conversation or observations. Omit if not needed yet.',
  },
};

export const sourceActionProperties = {
  appName: { type: 'string', description: 'App name inferred from current conversation or observations.' },
  text: { type: 'string' },
  x: { type: 'number' },
  y: { type: 'number' },
  question: { type: 'string' },
  action: {
    type: 'string',
    enum: [
      'observe',
      'open_listing',
      'tap',
      'type',
      'submit_search',
      'scroll',
      'back',
      'open_url',
      'read_url',
      'download',
      'install',
      'handoff',
      'check',
      'next',
    ],
  },
  ref: { type: 'string' },
  direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
  url: { type: 'string', maxLength: 2000 },
  packageName: installSourceProperties.packageName,
  publisher: { type: 'string', maxLength: 160 },
  listingName: {
    type: 'string',
    maxLength: 240,
    description: 'Exact full app title observed on the current store detail page.',
  },
  identityEvidence: {
    type: 'string',
    maxLength: 1000,
    description: 'Optional notes on the model decision. This field is not required to permit installation.',
  },
  outcome: {
    type: 'string',
    enum: ['not_found', 'unavailable', 'incompatible', 'download_failed', 'login_required', 'paid_only'],
  },
  evidence: { type: 'string', maxLength: 240 },
};

export {
  tr,
  validPackage,
  observationElements,
  openAppActivity,
  storeListingUri,
  chrome,
  stores,
  installLabel,
};
