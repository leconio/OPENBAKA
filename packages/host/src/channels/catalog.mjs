import { t as tr } from '../../../i18n/src/index.mjs';

const field = (id, label, secret = false, optional = false) => ({ id, label, secret, optional });
// All credentials belong to the person connecting the channel. No shared vendor
// application, OAuth client secret or developer account is built into the app.
export const CHANNELS = [
  {
    id: 'qq',
    name: 'shared.channels.qq.name',
    help: 'shared.channels.qq.help',
    qrLogin: true,
    fields: [
      field('appId', 'shared.channels.fields.appId'),
      field('appSecret', 'shared.channels.fields.appSecret', true),
    ],
  },
  {
    id: 'feishu',
    name: 'shared.channels.feishu.name',
    help: 'shared.channels.feishu.help',
    fields: [
      field('appId', 'shared.channels.fields.appIdSpaced'),
      field('appSecret', 'shared.channels.fields.appSecretSpaced', true),
    ],
  },
  {
    id: 'dingtalk',
    name: 'shared.channels.dingtalk.name',
    help: 'shared.channels.dingtalk.help',
    fields: [
      field('clientId', 'shared.channels.fields.clientId'),
      field('clientSecret', 'shared.channels.fields.clientSecret', true),
    ],
  },
  {
    id: 'wecom',
    name: 'shared.channels.wecom.name',
    help: 'shared.channels.wecom.help',
    qrLogin: true,
    fields: [
      field('botId', 'shared.channels.fields.botId'),
      field('secret', 'shared.channels.fields.secret', true),
    ],
  },
  {
    id: 'telegram',
    name: 'shared.channels.telegram.name',
    help: 'shared.channels.telegram.help',
    fields: [field('token', 'shared.channels.fields.botToken', true)],
  },
  {
    id: 'discord',
    name: 'shared.channels.discord.name',
    help: 'shared.channels.discord.help',
    fields: [field('token', 'shared.channels.fields.botToken', true)],
  },
  {
    id: 'slack',
    name: 'shared.channels.slack.name',
    help: 'shared.channels.slack.help',
    fields: [
      field('botToken', 'shared.channels.fields.botToken', true),
      field('appToken', 'shared.channels.fields.appToken', true),
    ],
  },
  {
    id: 'whatsapp',
    name: 'shared.channels.whatsapp.name',
    help: 'shared.channels.whatsapp.help',
    qrLogin: true,
    fields: [],
  },
  {
    id: 'matrix',
    name: 'shared.channels.matrix.name',
    help: 'shared.channels.matrix.help',
    experimental: true,
    fields: [
      field('homeserver', 'shared.channels.fields.homeserver'),
      field('accessToken', 'shared.channels.fields.accessToken', true),
    ],
  },
  {
    id: 'wecom-app',
    name: 'shared.channels.wecomApp.name',
    help: 'shared.channels.wecomApp.help',
    fields: [
      field('corpId', 'shared.channels.fields.corpId'),
      field('agentId', 'shared.channels.fields.agentId'),
      field('corpSecret', 'shared.channels.fields.corpSecret', true),
      field('token', 'shared.channels.fields.token', true),
      field('encodingAESKey', 'shared.channels.fields.encodingAESKey', true),
      field('callbackBase', 'shared.channels.fields.callbackBase', false, true),
      field('callbackPort', 'shared.channels.fields.callbackPort', false, true),
    ],
  },
  {
    id: 'imessage',
    name: 'shared.channels.imessage.name',
    help: 'shared.channels.imessage.help',
    platform: 'darwin',
    fields: [],
  },
];

export function channelDescription(definition, platform = process.platform) {
  return {
    ...definition,
    name: tr(definition.name),
    help: tr(definition.help),
    fields: definition.fields.map((item) => ({ ...item, label: tr(item.label) })),
    available: !definition.platform || definition.platform === platform,
  };
}

export function validateCredentials(definition, input, previous = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error(tr('host.channels.invalidChannelConfiguration'));
  const result = {};
  for (const item of definition.fields) {
    let value = input[item.id];
    if (typeof value !== 'string' && value !== undefined)
      throw new Error(tr('host.channels.invalidChannelConfiguration'));
    value = value?.trim() || (item.secret ? previous[item.id] : '') || '';
    if (!value && !item.optional) throw new Error(tr('host.channels.enter', { p0: tr(item.label) }));
    if (value.length > 4096 || /[\x00-\x1f]/.test(value))
      throw new Error(tr('host.channels.invalidChannelConfiguration'));
    if (value) result[item.id] = value;
  }
  if (definition.id === 'telegram' && !/^\d{5,20}:[A-Za-z0-9_-]{20,}$/.test(result.token))
    throw new Error(tr('host.channels.invalidBotToken'));
  if (
    definition.id === 'slack' &&
    (!result.botToken.startsWith('xoxb-') || !result.appToken.startsWith('xapp-'))
  )
    throw new Error(tr('host.channels.invalidSlackToken'));
  if (definition.id === 'matrix' || result.callbackBase) {
    const name = definition.id === 'matrix' ? 'homeserver' : 'callbackBase';
    let url;
    try {
      url = new URL(result[name]);
    } catch {
      throw new Error(tr('host.channels.enterValidHttp'));
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error(tr('host.channels.enterValidHttp'));
    result[name] = url.href.replace(/\/$/, '');
  }
  if (definition.id === 'wecom-app') {
    if (!/^\d+$/.test(result.agentId) || !/^[A-Za-z0-9+/]{43}$/.test(result.encodingAESKey))
      throw new Error(tr('host.channels.invalidWecomApp'));
    const port = Number(result.callbackPort || 30987);
    if (!Number.isInteger(port) || port < 1024 || port > 65535)
      throw new Error(tr('host.channels.localCallbackPort'));
    result.callbackPort = String(port);
  }
  return result;
}
