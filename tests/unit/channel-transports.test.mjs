import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createPollingTransport } from '../../packages/host/src/channels/transport-polling.mjs';
import { createSocketTransport } from '../../packages/host/src/channels/transport-sockets.mjs';
import { createSdkTransport } from '../../packages/host/src/channels/transport-sdks.mjs';
import { createWecomAppTransport } from '../../packages/host/src/channels/transport-wecom-app.mjs';
import { upstream } from '../../packages/host/src/channels/transport-utils.mjs';
import { attachmentBytes } from '../../packages/host/src/attachments.mjs';
import {
  createWhatsappTransport,
  encryptedWhatsappAuth,
} from '../../packages/host/src/channels/transport-whatsapp.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=',
  'base64',
);
const image = { bytes: png, fileName: 'fixture.png', mimeType: 'image/png', kind: 'image' };
function context() {
  const controller = new AbortController(),
    messages = [],
    states = [];
  let received;
  const incoming = new Promise((resolve) => {
    received = resolve;
  });
  return {
    controller,
    messages,
    states,
    incoming,
    value: {
      signal: controller.signal,
      accountId: 'synthetic-account',
      receive: async (message) => {
        messages.push(message);
        received(message);
      },
      status: (status, detail) => states.push({ status, ...detail }),
      qr: () => {},
      logger: { info() {}, debug() {}, error() {}, warn() {} },
    },
  };
}
test('Telegram image-only updates download via the authenticated Bot API and upload native media', async (t) => {
  const ctx = context(),
    requests = [],
    { TelegramApi } = await upstream('telegram/telegram-api.mjs');
  let polls = 0;
  const api = new TelegramApi({
    token: '123456789:synthetic_test_fixture_token',
    fetchImpl: async (url, options) => {
      const method = new URL(url).pathname.split('/').at(-1);
      requests.push({ method, options });
      if (String(url).includes('/file/bot'))
        return new Response(png, { headers: { 'content-type': 'image/png' } });
      const data =
        method === 'getMe'
          ? { id: 10, username: 'fixture_bot' }
          : method === 'getWebhookInfo'
            ? { url: '' }
            : method === 'getFile'
              ? { file_path: 'fixtures/photo.png' }
              : method === 'getUpdates'
                ? ++polls === 1
                  ? []
                  : polls === 2
                    ? [
                        {
                          update_id: 2,
                          message: {
                            message_id: 2,
                            chat: { id: 3, type: 'private' },
                            from: { id: 4, first_name: 'Fixture' },
                            photo: [{ file_id: 'photo_fixture', file_size: png.length }],
                          },
                        },
                      ]
                    : []
                : { message_id: 5 };
      return Response.json({ ok: true, result: data });
    },
  });
  const transport = await createPollingTransport('telegram', {}, ctx.value, { api });
  t.after(async () => {
    ctx.controller.abort();
    await transport.stop();
  });
  await transport.start();
  const message = await ctx.incoming;
  assert.equal(message.text, '');
  assert.equal(message.attachments.length, 1);
  const bytes = await attachmentBytes(await message.attachments[0].load({ signal: ctx.value.signal }));
  assert.deepEqual(bytes, png);
  await transport.sendFile(message.route, image);
  assert.ok(requests.some((request) => request.method === 'sendPhoto'));
});

test('Telegram network choices use native buttons and authenticate the clicking sender and topic', async (t) => {
  const ctx = context(),
    requests = [],
    { TelegramApi } = await upstream('telegram/telegram-api.mjs');
  let polls = 0;
  const api = new TelegramApi({
    token: '123456789:synthetic_test_fixture_token',
    fetchImpl: async (url, options) => {
      const method = new URL(url).pathname.split('/').at(-1);
      const body = JSON.parse(options.body);
      requests.push({ method, body });
      const result =
        method === 'getMe'
          ? { id: 10, username: 'fixture_bot' }
          : method === 'getWebhookInfo'
            ? { url: '' }
            : method === 'getUpdates'
              ? ++polls === 2
                ? [
                    {
                      update_id: 5,
                      callback_query: {
                        id: 'choice-5',
                        from: { id: 4, first_name: 'Clicker' },
                        data: 'kn:abc12345:on',
                        message: {
                          message_id: 8,
                          message_thread_id: 7,
                          from: { id: 10, is_bot: true },
                          chat: { id: 3, type: 'supergroup' },
                        },
                      },
                    },
                  ]
                : []
              : true;
      return Response.json({ ok: true, result });
    },
  });
  const transport = await createPollingTransport('telegram', {}, ctx.value, { api });
  t.after(async () => {
    ctx.controller.abort();
    await transport.stop();
  });
  await transport.start();
  const message = await ctx.incoming;
  assert.equal(message.text, '/network abc12345 on');
  assert.equal(message.senderId, '4');
  assert.equal(message.peerId, '3:7');
  await transport.sendChoices(message.route, 'Network question', [
    { label: 'Enable', value: 'kn:abc12345:on' },
    { label: 'Not now', value: 'kn:abc12345:off' },
  ]);
  const sent = requests.find((item) => item.method === 'sendMessage');
  assert.equal(sent.body.reply_markup.inline_keyboard[0][0].callback_data, 'kn:abc12345:on');
  assert.equal(sent.body.message_thread_id, 7);
  assert.ok(
    requests.some(
      (item) => item.method === 'answerCallbackQuery' && item.body.callback_query_id === 'choice-5',
    ),
  );
});
test('Matrix ignores historical and encrypted messages, receives current files and returns native attachments', async (t) => {
  const ctx = context(),
    calls = [];
  let polls = 0;
  const api = {
    whoami: async () => ({ user_id: '@bot:fixture.test' }),
    sync: async () =>
      ++polls === 1
        ? { next_batch: 'old' }
        : {
            next_batch: 'new',
            rooms: {
              join: {
                '!room:fixture.test': {
                  summary: { 'm.joined_member_count': 2 },
                  timeline: {
                    events: [
                      {
                        event_id: 'encrypted',
                        type: 'm.room.encrypted',
                        sender: '@owner:fixture.test',
                        content: {},
                      },
                      {
                        event_id: 'image',
                        type: 'm.room.message',
                        sender: '@owner:fixture.test',
                        content: {
                          msgtype: 'm.image',
                          body: 'fixture.png',
                          url: 'mxc://fixture.test/picture',
                          info: { mimetype: 'image/png', size: png.length },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
    downloadContent: async () => png,
    uploadMedia: async () => ({ content_uri: 'mxc://fixture.test/result' }),
    sendEvent: async (...args) => calls.push(args),
  };
  const transport = await createPollingTransport(
    'matrix',
    { homeserver: 'https://fixture.test', accessToken: 'synthetic' },
    ctx.value,
    { api },
  );
  t.after(async () => {
    ctx.controller.abort();
    await transport.stop();
  });
  await transport.start();
  const message = await ctx.incoming;
  assert.equal(message.id, 'image');
  assert.equal(message.attachments.length, 1);
  assert.deepEqual(await message.attachments[0].load({}), png);
  await transport.sendFile(message.route, image);
  assert.equal(calls[0][2].msgtype, 'm.image');
});
class Socket extends EventTarget {
  readyState = 1;
  packets = [];
  packet(value) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
  }
  send(value) {
    const packet = JSON.parse(value);
    this.packets.push(packet);
    if (packet.op === 2) queueMicrotask(() => this.packet({ op: 0, t: 'READY', d: {} }));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}
for (const id of ['slack', 'discord'])
  test(`${id}: socket authentication, native file input and result upload`, async (t) => {
    const ctx = context(),
      uploads = [];
    let socket;
    const api =
      id === 'slack'
        ? {
            authTest: async () => ({ user_id: 'bot', user: 'Fixture' }),
            openConnection: async () => ({ url: 'wss://fixture.test' }),
            uploadFile: async (value) => uploads.push(value),
            downloadFileStream: async () => ({ stream: Readable.from([png]) }),
          }
        : {
            getCurrentUser: async () => ({ id: 'bot', username: 'Fixture' }),
            getGatewayBot: async () => ({ url: 'wss://fixture.test' }),
            createFileMessage: async (value) => uploads.push(value),
          };
    const transport = await createSocketTransport(id, {}, ctx.value, {
      api,
      createWebSocket: () => {
        socket = new Socket();
        queueMicrotask(() =>
          socket.packet(id === 'slack' ? { type: 'hello' } : { op: 10, d: { heartbeat_interval: 60000 } }),
        );
        return socket;
      },
    });
    t.after(async () => {
      ctx.controller.abort();
      await transport.stop();
    });
    await transport.start();
    if (id === 'slack')
      socket.packet({
        type: 'events_api',
        envelope_id: 'ack-me',
        payload: {
          event_id: 'evt',
          event: {
            type: 'message',
            subtype: 'file_share',
            channel_type: 'im',
            channel: 'chat',
            user: 'owner',
            ts: '1.0',
            files: [
              {
                id: 'f',
                name: 'fixture.png',
                mimetype: 'image/png',
                url_private: 'https://files.slack.com/fixture',
              },
            ],
          },
        },
      });
    else
      socket.packet({
        op: 0,
        t: 'MESSAGE_CREATE',
        d: {
          id: 'evt',
          channel_id: 'chat',
          author: { id: 'owner', username: 'Fixture' },
          attachments: [
            {
              filename: 'fixture.png',
              url: 'https://cdn.discordapp.com/fixture.png',
              content_type: 'image/png',
            },
          ],
        },
      });
    const message = await ctx.incoming;
    assert.equal(message.attachments.length, 1);
    await transport.sendFile(message.route, image);
    assert.equal(uploads.length, 1);
    assert.deepEqual(uploads[0].file.bytes, png);
    if (id === 'slack') assert.ok(socket.packets.some((packet) => packet.envelope_id === 'ack-me'));
    else assert.equal(socket.packets[0].op, 2);
  });
test('QQ preserves platform speech transcripts, native attachments and reply targets', async () => {
  const ctx = context(),
    uploaded = [];
  let bot;
  class QQBot extends EventEmitter {
    constructor() {
      super();
      bot = this;
    }
    async start() {
      this.emit('ready', {});
    }
    async stop() {}
    async sendFile(...args) {
      uploaded.push(args);
    }
    async sendImage(...args) {
      uploaded.push(args);
    }
  }
  const transport = await createSdkTransport('qq', { appId: 'fixture', appSecret: 'synthetic' }, ctx.value, {
    sdk: { QQBot },
  });
  await transport.start();
  const target = { scope: 'c2c', targetId: 'owner', msgId: 'evt' };
  bot.emit(
    'message',
    {},
    {
      kind: 'c2c',
      messageId: 'evt',
      senderId: 'owner',
      content: '',
      replyTarget: target,
      attachments: [
        {
          content_type: 'audio/wav',
          url: 'https://multimedia.nt.qq.com.cn/fixture',
          asr_refer_text: 'Platform speech transcript',
        },
      ],
    },
  );
  const message = await ctx.incoming;
  assert.equal(message.text, 'Platform speech transcript');
  assert.equal(message.attachments.length, 1);
  await transport.sendFile(message.route, image);
  assert.deepEqual(uploaded[0][0], target);
  ctx.controller.abort();
  await transport.stop();
});
test('WeCom decryptable image references and upload receipts use the official SDK surface', async () => {
  const ctx = context(),
    sent = [];
  let client;
  class WSClient extends EventEmitter {
    constructor() {
      super();
      client = this;
    }
    connect() {
      this.emit('authenticated');
    }
    disconnect() {}
    async downloadFile() {
      return { buffer: png };
    }
    async uploadMedia(_bytes, options) {
      sent.push(options);
      return { media_id: 'media' };
    }
    async sendMediaMessage(...args) {
      sent.push(args);
      return { body: { errcode: 0 } };
    }
  }
  const transport = await createSdkTransport('wecom', { botId: 'fixture', secret: 'synthetic' }, ctx.value, {
    sdk: { WSClient },
  });
  await transport.start();
  client.emit('message', {
    body: {
      msgid: 'image',
      msgtype: 'image',
      from: { userid: 'owner' },
      image: { url: 'https://wecom.test/fixture', aeskey: 'synthetic' },
    },
  });
  const message = await ctx.incoming;
  assert.equal(message.attachments.length, 1);
  assert.deepEqual(await attachmentBytes(await message.attachments[0].load({ maxBytes: 1000 })), png);
  await transport.sendFile(message.route, image);
  assert.equal(sent[0].type, 'image');
  ctx.controller.abort();
  await transport.stop();
});
test('DingTalk acknowledges callbacks and uses stable robot targets for file results', async () => {
  const ctx = context(),
    calls = [];
  let callback;
  class DWClient {
    registerCallbackListener(_topic, fn) {
      callback = fn;
    }
    async connect() {
      this.connected = true;
      this.registered = true;
    }
    disconnect() {}
    socketCallBackResponse(...args) {
      calls.push({ ack: args });
    }
  }
  const api = {
    sendFile: async (value) => calls.push(value),
    sendImage: async (value) => calls.push(value),
    downloadFile: async () => ({ data: Buffer.from('fixture text') }),
  };
  const transport = await createSdkTransport(
    'dingtalk',
    { clientId: 'fixture', clientSecret: 'synthetic' },
    ctx.value,
    { sdk: { DWClient }, api },
  );
  await transport.start();
  callback({
    headers: { messageId: 'ack' },
    data: JSON.stringify({
      msgId: 'evt',
      msgtype: 'file',
      senderStaffId: 'owner',
      conversationType: '1',
      content: { fileName: 'fixture.txt', downloadCode: 'download-fixture' },
    }),
  });
  const message = await ctx.incoming;
  assert.equal(message.attachments.length, 1);
  await transport.sendFile(message.route, { ...image, kind: 'file' });
  assert.equal(calls[0].ack[0], 'ack');
  assert.equal(calls[1].target.userId, 'owner');
  ctx.controller.abort();
  await transport.stop();
});
test('Feishu accepts image-only events, obtains message resources and sends image keys', async () => {
  const ctx = context(),
    calls = [];
  let handlers;
  class Client {
    async request() {
      return { code: 0, bot: { open_id: 'bot' } };
    }
    im = {
      messageResource: {
        get: async (input) => {
          calls.push(input);
          return { getReadableStream: () => Readable.from([png]) };
        },
      },
      image: {
        create: async (input) => {
          calls.push(input);
          return { code: 0, data: { image_key: 'uploaded-image' } };
        },
      },
      message: {
        create: async (input) => {
          calls.push(input);
          return { code: 0 };
        },
      },
    };
  }
  class WSClient {
    async start({ eventDispatcher }) {
      handlers = eventDispatcher.handlers;
    }
    getConnectionStatus() {
      return { state: 'connected' };
    }
    close() {}
  }
  class EventDispatcher {
    register(value) {
      this.handlers = value;
      return this;
    }
  }
  const transport = await createSdkTransport(
    'feishu',
    { appId: 'fixture', appSecret: 'synthetic' },
    ctx.value,
    { sdk: { Client, WSClient, EventDispatcher, AppType: { SelfBuild: 0 }, LoggerLevel: { error: 0 } } },
  );
  await transport.start();
  await handlers['im.message.receive_v1']({
    sender: { sender_type: 'user', sender_id: { open_id: 'owner' } },
    message: {
      message_id: 'evt',
      message_type: 'image',
      chat_id: 'chat',
      chat_type: 'p2p',
      content: JSON.stringify({ image_key: 'original-image' }),
    },
  });
  const message = await ctx.incoming;
  assert.equal(message.attachments.length, 1);
  assert.deepEqual(await attachmentBytes(await message.attachments[0].load({})), png);
  await transport.sendFile(message.route, image);
  assert.ok(calls.some((call) => call.data?.msg_type === 'image'));
  ctx.controller.abort();
  await transport.stop();
});
test('Feishu publishes reconnect, recovery and terminal failure events and ignores callbacks after stop', async () => {
  const ctx = context();
  let ws;
  class Client {
    async request() {
      return { bot: { open_id: 'bot', app_name: 'Synthetic bot' } };
    }
  }
  class EventDispatcher {
    register() {
      return this;
    }
  }
  class WSClient {
    constructor(options) {
      this.options = options;
      ws = this;
    }
    async start() {}
    getConnectionStatus() {
      return { state: 'connected' };
    }
    async close() {}
  }
  const transport = await createSdkTransport('feishu', {}, ctx.value, {
    sdk: { Client, WSClient, EventDispatcher, AppType: { SelfBuild: 0 }, LoggerLevel: { error: 0 } },
  });
  await transport.start();
  ws.options.onReconnecting();
  assert.equal(ctx.states.at(-1).status, 'reconnecting');
  ws.options.onReconnected();
  assert.equal(ctx.states.at(-1).status, 'connected');
  ws.options.onError(new Error('Synthetic exhausted retries'));
  assert.equal(ctx.states.at(-1).status, 'failed');
  ws.options.onReconnected();
  assert.equal(ctx.states.at(-1).status, 'connected');
  await transport.stop();
  const count = ctx.states.length;
  ws.options.onReconnecting();
  ws.options.onError(new Error('Synthetic stale callback'));
  assert.equal(ctx.states.length, count);
  ctx.controller.abort();
});

test('Feishu rejects an initial terminal SDK failure without waiting for the connection timeout', async () => {
  const ctx = context();
  class Client {
    async request() {
      return { bot: {} };
    }
  }
  class EventDispatcher {
    register() {
      return this;
    }
  }
  class WSClient {
    async start() {}
    getConnectionStatus() {
      return { state: 'failed' };
    }
    async close() {}
  }
  const transport = await createSdkTransport('feishu', {}, ctx.value, {
    sdk: { Client, WSClient, EventDispatcher, AppType: { SelfBuild: 0 }, LoggerLevel: { error: 0 } },
  });
  await assert.rejects(transport.start());
  ctx.controller.abort();
  await transport.stop();
});

test('DingTalk waits for registration and publishes disconnect and recovery while connected', async () => {
  const ctx = context();
  let client;
  class DWClient {
    constructor() {
      client = this;
    }
    registerCallbackListener() {}
    async connect() {
      this.connected = true;
      this.registered = false;
    }
    disconnect() {
      this.connected = false;
      this.registered = false;
    }
  }
  const transport = await createSdkTransport('dingtalk', {}, ctx.value, {
    sdk: { DWClient },
    api: {},
    statusIntervalMs: 10,
  });
  const starting = transport.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(ctx.states.length, 0, 'socket open is not the subscription-ready state');
  client.registered = true;
  await starting;
  assert.equal(ctx.states.at(-1).status, 'connected');
  const waitFor = async (status) => {
    const end = Date.now() + 1500;
    while (ctx.states.at(-1)?.status !== status) {
      if (Date.now() > end) throw new Error('DingTalk state was not published');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  client.connected = client.registered = false;
  await waitFor('reconnecting');
  client.connected = client.registered = true;
  await waitFor('connected');
  await transport.stop();
  const count = ctx.states.length;
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(ctx.states.length, count);
  ctx.controller.abort();
});

test('iMessage refuses missing local permissions and cannot run on Windows', async () => {
  const ctx = context();
  await assert.rejects(createPollingTransport('imessage', {}, ctx.value, { platform: 'win32' }));
  const transport = await createPollingTransport('imessage', {}, ctx.value, {
    platform: 'darwin',
    api: { getPermissions: async () => ({ database: 'required', automation: 'granted' }) },
  });
  await assert.rejects(transport.start());
  ctx.controller.abort();
});
test('WhatsApp receives image streams, returns media and ignores its own media captions', async () => {
  const ctx = context(),
    sent = [];
  let callbacks;
  const socket = {
    user: { id: '12345@s.whatsapp.net' },
    sendMessage: async (...args) => {
      sent.push(args);
      return { key: { id: 'out' } };
    },
    updateMediaMessage: async () => {},
  };
  const transport = await createWhatsappTransport({}, ctx.value, {
    sdk: { jidNormalizedUser: (id) => id, downloadMediaMessage: async () => Readable.from([png]) },
    upstream: async () => ({
      createWhatsappWebSession: async (options) => {
        callbacks = options;
        return {
          ready: Promise.resolve({ accountJid: socket.user.id, name: 'Fixture' }),
          socket,
          close: async () => {},
        };
      },
    }),
  });
  await transport.start();
  await callbacks.onMessage({
    key: { remoteJid: '67890@s.whatsapp.net', id: 'incoming' },
    message: { imageMessage: { mimetype: 'image/png' } },
  });
  const message = await ctx.incoming;
  assert.deepEqual(await attachmentBytes(await message.attachments[0].load({})), png);
  await transport.sendFile(message.route, image);
  assert.deepEqual(sent[0][1].image, png);
  await callbacks.onMessage({
    key: { remoteJid: socket.user.id, fromMe: true, id: 'echo' },
    message: { imageMessage: { caption: '🤖 OPENBAKA', mimetype: 'image/png' } },
  });
  assert.equal(ctx.messages.length, 1);
  ctx.controller.abort();
  await transport.stop();
});
test('WhatsApp group media mentions and replies use the media context without accepting unrelated group files', async () => {
  const ctx = context(),
    sent = [];
  let callbacks;
  const bot = '12345@s.whatsapp.net',
    lid = '99999@lid';
  const transport = await createWhatsappTransport({}, ctx.value, {
    sdk: { jidNormalizedUser: (id) => id, downloadMediaMessage: async () => Readable.from([png]) },
    upstream: async () => ({
      createWhatsappWebSession: async (options) => {
        callbacks = options;
        return {
          ready: Promise.resolve({ accountJid: bot }),
          socket: {
            user: { id: bot, lid },
            sendMessage: async (_jid, message) => sent.push(message),
          },
          close: async () => {},
        };
      },
    }),
  });
  await transport.start();
  for (const [index, kind] of [
    'imageMessage',
    'documentMessage',
    'audioMessage',
    'videoMessage',
    'stickerMessage',
  ].entries()) {
    await callbacks.onMessage({
      key: { remoteJid: 'synthetic@g.us', participant: 'owner@s.whatsapp.net', id: kind },
      message: { [kind]: { mimetype: 'image/png', contextInfo: { mentionedJid: [index % 2 ? lid : bot] } } },
    });
    assert.equal(ctx.messages.length, index + 1, kind);
    assert.equal(ctx.messages.at(-1).group, true);
    assert.deepEqual(await attachmentBytes(await ctx.messages.at(-1).attachments[0].load({})), png);
  }
  await callbacks.onMessage({
    key: { remoteJid: 'synthetic@g.us', participant: 'owner@s.whatsapp.net', id: 'reply' },
    message: {
      imageMessage: {
        contextInfo: { quotedMessage: { imageMessage: { caption: '🤖 OPENBAKA\nPrevious result' } } },
      },
    },
  });
  assert.equal(ctx.messages.length, 6);
  for (const kind of ['imageMessage', 'documentMessage']) {
    await transport.sendFile(
      { jid: 'synthetic@g.us' },
      kind === 'imageMessage' ? image : { ...image, kind: 'file', fileName: 'result.txt' },
    );
    await callbacks.onMessage({
      key: { remoteJid: 'synthetic@g.us', participant: 'owner@s.whatsapp.net', id: `reply-${kind}` },
      message: {
        imageMessage: { contextInfo: { quotedMessage: { [kind]: { caption: sent.at(-1).caption } } } },
      },
    });
    assert.equal(ctx.messages.at(-1).id, `synthetic@g.us:reply-${kind}`);
  }
  assert.equal(ctx.messages.length, 8);
  for (const mentionedJid of [[], ['someone-else@s.whatsapp.net']])
    await callbacks.onMessage({
      key: { remoteJid: 'synthetic@g.us', participant: 'owner@s.whatsapp.net', id: 'unrelated' },
      message: { imageMessage: { contextInfo: { mentionedJid } } },
    });
  assert.equal(ctx.messages.length, 8);
  ctx.controller.abort();
  await transport.stop();
});

test('WhatsApp linked-device keys are encrypted by the host vault and survive reopening', async (t) => {
  const root = path.resolve('.kaka/whatsapp-auth-tests');
  await fs.mkdir(root, { recursive: true });
  const dataDir = await fs.mkdtemp(path.join(root, 'run-'));
  t.after(async () => {
    assert.ok(dataDir.startsWith(root + path.sep));
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const key = randomBytes(32),
    vault = {
      async seal(text) {
        const iv = randomBytes(12),
          c = createCipheriv('aes-256-gcm', key, iv),
          bytes = Buffer.concat([c.update(text, 'utf8'), c.final()]);
        return Buffer.concat([iv, c.getAuthTag(), bytes]).toString('base64');
      },
      async open(value) {
        const bytes = Buffer.from(value, 'base64'),
          c = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        c.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([c.update(bytes.subarray(28)), c.final()]).toString();
      },
    };
  const sdk = {
    ...(await import('@whiskeysockets/baileys')),
    initAuthCreds: () => ({ fixture: 'synthetic-private-link-credentials' }),
  };
  const auth = await encryptedWhatsappAuth(sdk, { dataDir, vault });
  await auth.state.keys.set({ session: { peer: Buffer.from('synthetic-session-key') } });
  await auth.saveCreds();
  const file = await fs.readFile(path.join(dataDir, 'state.json'), 'utf8');
  assert.ok(!file.includes('synthetic-private-link-credentials'));
  assert.ok(!file.includes('synthetic-session-key'));
  const restored = await encryptedWhatsappAuth(sdk, { dataDir, vault });
  assert.equal(restored.state.creds.fixture, 'synthetic-private-link-credentials');
  assert.deepEqual(
    (await restored.state.keys.get('session', ['peer'])).peer,
    Buffer.from('synthetic-session-key'),
  );
});
test('WeCom app callback verifies real signatures and rejects forged inbound messages', async (t) => {
  const ctx = context(),
    { WecomAppCallbackServer } = await upstream('wecom-app/callback-server.mjs'),
    { createUserCrypto } = await upstream('wecom-app/wecom-app-api.mjs');
  const server = new WecomAppCallbackServer({ port: 0, logger: ctx.value.logger });
  const credentials = {
    corpId: 'fixture-corp',
    agentId: '100001',
    corpSecret: 'synthetic',
    token: 'fixture-token',
    encodingAESKey: Buffer.alloc(32, 7).toString('base64').replace(/=+$/, ''),
  };
  const transport = await createWecomAppTransport(credentials, ctx.value, {
    server,
    api: { health: async () => true },
  });
  t.after(async () => {
    ctx.controller.abort();
    await transport.stop();
  });
  await transport.start();
  const base = `http://127.0.0.1:${server.actualPort}${server.routePath({ botId: 'kakabaka', callbackSecret: ctx.value.accountId })}`;
  const stamp = String(Math.floor(Date.now() / 1000)),
    nonce = 'fixture-nonce',
    crypto = createUserCrypto(credentials);
  const packet = crypto.encrypt(
    JSON.stringify({
      msgid: 'evt',
      msgtype: 'text',
      from: { userid: 'owner' },
      text: { content: 'Signed fixture message' },
    }),
    stamp,
    nonce,
  );
  const url = new URL(base);
  url.searchParams.set('timestamp', stamp);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('msg_signature', 'invalid');
  const invalid = await fetch(url, { method: 'POST', body: JSON.stringify({ encrypt: packet.encrypt }) });
  assert.equal(invalid.status, 401);
  assert.equal(ctx.messages.length, 0);
  url.searchParams.set('msg_signature', packet.signature);
  const valid = await fetch(url, { method: 'POST', body: JSON.stringify({ encrypt: packet.encrypt }) });
  assert.equal(valid.status, 200);
  const message = await ctx.incoming;
  assert.equal(message.text, 'Signed fixture message');
});
