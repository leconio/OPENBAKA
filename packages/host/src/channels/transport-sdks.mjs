import { setTimeout as delay } from 'node:timers/promises';
import { upstream, chunks, timeout, peerLabel } from './transport-utils.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';
import { hostedAttachment, normalizedAttachments } from './media.mjs';

export async function createSdkTransport(id, credentials, context, dependencies = {}) {
  const signal = context.signal,
    load = dependencies.upstream || upstream;
  const fail = (error) => {
    if (!signal.aborted) context.status('failed', { error });
  };
  if (id === 'whatsapp') {
    const { createWhatsappTransport } = await import('./transport-whatsapp.mjs');
    return createWhatsappTransport(credentials, context, dependencies);
  }
  if (id === 'wecom-app') {
    const { createWecomAppTransport } = await import('./transport-wecom-app.mjs');
    return createWecomAppTransport(credentials, context, dependencies);
  }
  if (id === 'qq') {
    const sdk = dependencies.sdk || (await import('@tencent-connect/qqbot-nodejs'));
    const bot = new sdk.QQBot({
      ...credentials,
      accountId: context.accountId,
      logger: context.logger,
      transport: 'websocket',
      tokenPrefetch: 'sync',
      markdownSupport: false,
    });
    let started;
    return {
      async start() {
        const ready = new Promise((resolve, reject) => {
          const connected = () => {
            context.status('connected', { account: peerLabel('QQ', credentials.appId) });
            resolve();
          };
          bot.on('ready', connected);
          bot.on('resumed', connected);
          bot.on('error', (error) => {
            reject(error);
            fail(error);
          });
          bot.on('message', (_ctx, message) => {
            if (signal.aborted || !message || message.senderIsBot || !['c2c', 'group'].includes(message.kind))
              return;
            if (
              message.kind === 'group' &&
              message.rawEventType !== 'GROUP_AT_MESSAGE_CREATE' &&
              !message.mentions?.some((mention) => mention.is_you)
            )
              return;
            const target = message.replyTarget;
            if (!target?.targetId) return;
            void context.receive({
              id: String(message.messageId),
              peerId: `${target.scope}:${target.targetId}`,
              senderId: message.senderId,
              text: [
                String(message.content || '')
                  .replace(/<@!?[^>]+>/g, '')
                  .trim(),
                ...(message.attachments || []).map((file) => file.asr_refer_text).filter(Boolean),
              ]
                .filter(Boolean)
                .join('\n'),
              group: message.kind === 'group',
              label: message.senderName || peerLabel('QQ', message.senderId),
              route: { target },
              attachments: (message.attachments || []).map((file) =>
                hostedAttachment(file, ['.qq.com', '.qq.com.cn', '.qpic.cn', '.gtimg.cn', '.idqqimg.com']),
              ),
            });
          });
          started = Promise.resolve().then(() => bot.start(signal));
          started.catch((error) => {
            reject(error);
            fail(error);
          });
        });
        await timeout(ready, signal);
      },
      async sendText(route, text) {
        for (const part of chunks(text, 1800)) await bot.sendText(route.target, part);
      },
      sendFile: (route, file) =>
        file.kind === 'image'
          ? bot.sendImage(route.target, { buffer: file.bytes })
          : bot.sendFile(route.target, { buffer: file.bytes }, { fileName: file.fileName }),
      async stop() {
        await bot.stop();
        await started?.catch(() => {});
      },
    };
  }
  if (id === 'wecom') {
    const sdk = dependencies.sdk || (await import('@wecom/aibot-node-sdk'));
    const client = new sdk.WSClient({
      botId: credentials.botId,
      secret: credentials.secret,
      logger: context.logger,
      maxReconnectAttempts: 10,
    });
    const { wecomInboundMessage } = await load('wecom/wecom-bridge.mjs');
    return {
      async start() {
        const ready = new Promise((resolve, reject) => {
          client.on('authenticated', () => {
            context.status('connected', { account: peerLabel(tr('host.channels.wecom'), credentials.botId) });
            resolve();
          });
          client.on('disconnected', () => context.status('reconnecting'));
          client.on('reconnecting', () => context.status('reconnecting'));
          client.on('error', (error) => {
            reject(error);
            fail(error);
          });
          client.on('message', (frame) => {
            const body = frame?.body;
            if (signal.aborted || !body?.from?.userid) return;
            const inbound = wecomInboundMessage(frame, client);
            const attachments = normalizedAttachments(inbound);
            for (const [kind, type] of [
              ['voice', 'audio/ogg'],
              ['video', 'video/mp4'],
            ])
              if (body[kind]?.url)
                attachments.push({
                  name: `${kind}.${kind === 'video' ? 'mp4' : 'ogg'}`,
                  mimeType: type,
                  size: body[kind].size,
                  load: () => client.downloadFile(body[kind].url, body[kind].aeskey),
                });
            const sender = body.from.userid,
              group = body.chattype === 'group';
            void context.receive({
              id: String(body.msgid || frame.headers?.req_id || ''),
              peerId: group ? body.chatid : sender,
              senderId: sender,
              text: inbound.content || body.voice?.content || '',
              group,
              label: peerLabel(tr('host.channels.wecom'), sender),
              route: { chatId: group ? body.chatid : sender },
              attachments,
            });
          });
          client.connect();
        });
        await timeout(ready, signal);
      },
      async sendText(route, text) {
        for (const content of chunks(text, 1800))
          await client.sendMessage(route.chatId, { msgtype: 'markdown', markdown: { content } });
      },
      async sendFile(route, file) {
        const type = file.kind === 'image' ? 'image' : 'file';
        const uploaded = await client.uploadMedia(file.bytes, { type, filename: file.fileName });
        const result = await client.sendMediaMessage(route.chatId, type, uploaded.media_id);
        if (result?.body?.errcode) throw new Error(tr('host.channels.platformRejectedAttachment'));
      },
      async stop() {
        await client.disconnect();
      },
    };
  }
  if (id === 'dingtalk') {
    const sdk = dependencies.sdk || (await import('dingtalk-stream'));
    const { createDingtalkApi } = await load('dingtalk/dingtalk-api.mjs');
    const api = dependencies.api || createDingtalkApi({ logger: context.logger });
    const client = new sdk.DWClient({ ...credentials, keepAlive: true, debug: false });
    let stopped = false,
      stateWatch,
      lastState;
    const publishState = () => {
      if (stopped || signal.aborted) return;
      const state = client.connected && client.registered ? 'connected' : 'reconnecting';
      if (state === lastState) return;
      lastState = state;
      context.status(
        state,
        state === 'connected'
          ? { account: peerLabel(tr('host.channels.dingtalk'), credentials.clientId) }
          : {},
      );
    };
    const stopWatching = () => clearInterval(stateWatch);
    return {
      async start() {
        client.registerCallbackListener(sdk.TOPIC_ROBOT || '/v1.0/im/bot/messages/get', (response) => {
          if (signal.aborted) return;
          publishState();
          if (response.headers?.messageId)
            client.socketCallBackResponse(response.headers.messageId, { success: true });
          let message;
          try {
            message = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
          } catch {
            return;
          }
          if (!message) return;
          let body = message.content;
          try {
            if (typeof body === 'string') body = JSON.parse(body);
          } catch {
            body = {};
          }
          body ||= {};
          const sender = message.senderStaffId || message.senderId,
            group = String(message.conversationType) === '2';
          if (!sender || (group && message.isInAtList === false)) return;
          const target = group
            ? {
                type: 'group',
                openConversationId: message.conversationId,
                robotCode: message.robotCode || credentials.clientId,
              }
            : { type: 'user', userId: sender, robotCode: message.robotCode || credentials.clientId };
          const media = [
            body,
            ...(Array.isArray(body.richText)
              ? body.richText.filter((item) => item.downloadCode || item.pictureDownloadCode)
              : []),
          ];
          const attachments = media
            .filter((item) => item.downloadCode || item.pictureDownloadCode)
            .map((item) => ({
              name:
                item.fileName ||
                item.file_name ||
                (message.msgtype === 'picture'
                  ? 'image.jpg'
                  : message.msgtype === 'audio'
                    ? 'audio.ogg'
                    : message.msgtype === 'video'
                      ? 'video.mp4'
                      : 'attachment'),
              size: item.fileSize,
              load: ({ signal, maxBytes }) =>
                message.msgtype === 'picture' || item.pictureDownloadCode
                  ? api.downloadImage({
                      ...credentials,
                      robotCode: target.robotCode,
                      downloadCode: item.downloadCode || item.pictureDownloadCode,
                      signal,
                      maxBytes,
                    })
                  : api.downloadFile({
                      ...credentials,
                      robotCode: target.robotCode,
                      downloadCode: item.downloadCode,
                      signal,
                    }),
            }));
          void context.receive({
            id: String(message.msgId || response.headers?.messageId || ''),
            peerId: message.conversationId || sender,
            senderId: sender,
            group,
            text:
              message.text?.content ||
              body.recognition ||
              body.text ||
              (body.richText || []).map((item) => item.text || '').join('') ||
              '',
            label: message.senderNick || peerLabel(tr('host.channels.dingtalk'), sender),
            route: { target },
            attachments,
          });
        });
        await timeout(
          (async () => {
            await client.connect();
            while (!client.connected || !client.registered) await delay(100, undefined, { signal });
          })(),
          signal,
        );
        publishState();
        stateWatch = setInterval(publishState, dependencies.statusIntervalMs || 500);
        stateWatch.unref?.();
        signal.addEventListener('abort', stopWatching, { once: true });
      },
      async sendText(route, text) {
        for (const part of chunks(text, 3500))
          await api.sendRobotText({ ...credentials, target: route.target, text: part, signal });
      },
      sendFile: (route, file) =>
        (file.kind === 'image' ? api.sendImage : api.sendFile)({
          ...credentials,
          target: route.target,
          file,
          signal,
        }),
      async stop() {
        stopped = true;
        stopWatching();
        signal.removeEventListener('abort', stopWatching);
        await client.disconnect();
      },
    };
  }
  if (id === 'feishu') {
    const sdk = dependencies.sdk || (await import('@larksuiteoapi/node-sdk'));
    const client = new sdk.Client({
      ...credentials,
      appType: sdk.AppType.SelfBuild,
      logger: context.logger,
      loggerLevel: sdk.LoggerLevel.error,
    });
    let stopped = false,
      botAccount;
    const publishState = (state, detail = {}) => {
      if (!stopped && !signal.aborted) context.status(state, detail);
    };
    const ws = new sdk.WSClient({
      ...credentials,
      logger: context.logger,
      loggerLevel: sdk.LoggerLevel.error,
      onReconnecting: () => publishState('reconnecting'),
      onReconnected: () => publishState('connected', { account: botAccount }),
      onError: (error) => publishState('failed', { error }),
    });
    let botOpenId, started;
    return {
      async start() {
        const info = await client.request({ method: 'GET', url: '/open-apis/bot/v3/info/' });
        if (info.code) throw new Error(tr('host.channels.feishuRejectedBot'));
        botOpenId = info.bot?.open_id || info.data?.bot?.open_id;
        botAccount = info.bot?.app_name || peerLabel(tr('host.channels.feishu'), credentials.appId);
        const dispatcher = new sdk.EventDispatcher({}).register({
          'im.message.receive_v1': async ({ sender, message }) => {
            if (signal.aborted || sender?.sender_type !== 'user' || !message) return;
            const senderId = sender.sender_id?.open_id;
            if (!senderId || !message.chat_id) return;
            const group = message.chat_type !== 'p2p';
            if (group && !message.mentions?.some((mention) => botOpenId && mention.id?.open_id === botOpenId))
              return;
            let content;
            try {
              content = JSON.parse(message.content);
            } catch {
              return;
            }
            let text = content.text || content.recognition || '';
            const resources = [];
            if (content.image_key)
              resources.push({ key: content.image_key, type: 'image', name: 'image.jpg' });
            if (content.file_key)
              resources.push({
                key: content.file_key,
                type: 'file',
                name:
                  content.file_name ||
                  (message.message_type === 'audio'
                    ? 'audio.ogg'
                    : message.message_type === 'media'
                      ? 'video.mp4'
                      : 'attachment'),
              });
            const post = content.zh_cn || content.en_us || content;
            if (Array.isArray(post.content))
              for (const row of post.content)
                for (const part of row) {
                  if (part.text) text += part.text;
                  if (part.image_key)
                    resources.push({ key: part.image_key, type: 'image', name: 'image.jpg' });
                }
            for (const mention of message.mentions || [])
              if (mention.key) text = text.replaceAll(mention.key, '');
            await context.receive({
              id: String(message.message_id),
              peerId: message.chat_id,
              senderId,
              text: text.trim(),
              group,
              label: peerLabel(tr('host.channels.feishu'), senderId),
              route: { chatId: message.chat_id },
              attachments: resources.map((file) => ({
                name: file.name,
                mimeType: file.type === 'image' ? 'image/jpeg' : undefined,
                load: async () => {
                  const result = await client.im.messageResource.get({
                    path: { message_id: message.message_id, file_key: file.key },
                    params: { type: file.type },
                  });
                  return { stream: result.getReadableStream() };
                },
              })),
            });
          },
        });
        started = ws.start({ eventDispatcher: dispatcher });
        await timeout(
          (async () => {
            await started;
            while (ws.getConnectionStatus().state !== 'connected') {
              if (ws.getConnectionStatus().state === 'failed')
                throw new Error(tr('host.channels.channelDisconnectedReconnect'));
              await delay(100, undefined, { signal });
            }
          })(),
          signal,
        );
        publishState('connected', { account: botAccount });
      },
      async sendText(route, text) {
        for (const part of chunks(text, 3500)) {
          const result = await client.im.message.create({
            params: { receive_id_type: 'chat_id' },
            data: { receive_id: route.chatId, msg_type: 'text', content: JSON.stringify({ text: part }) },
          });
          if (result.code) throw new Error(tr('host.channels.feishuRejectedReply'));
        }
      },
      async sendFile(route, file) {
        const image = file.kind === 'image';
        const uploaded = image
          ? await client.im.image.create({ data: { image_type: 'message', image: file.bytes } })
          : await client.im.file.create({
              data: { file_type: 'stream', file_name: file.fileName, file: file.bytes },
            });
        if (uploaded.code) throw new Error(tr('host.channels.platformRejectedAttachment'));
        const key = image ? uploaded.data?.image_key : uploaded.data?.file_key;
        if (!key) throw new Error(tr('host.channels.platformReturnAttachment'));
        const result = await client.im.message.create({
          params: { receive_id_type: 'chat_id' },
          data: {
            receive_id: route.chatId,
            msg_type: image ? 'image' : 'file',
            content: JSON.stringify(image ? { image_key: key } : { file_key: key }),
          },
        });
        if (result.code) throw new Error(tr('host.channels.platformRejectedAttachment'));
      },
      async stop() {
        stopped = true;
        await ws.close({ force: true });
        await started?.catch(() => {});
      },
    };
  }
  throw new Error(tr('common.channelFound'));
}
