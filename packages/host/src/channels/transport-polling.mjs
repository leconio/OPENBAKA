import { upstream, chunks, poll, peerLabel } from './transport-utils.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';
import { telegramAttachments } from './media.mjs';

export async function createPollingTransport(id, credentials, context, dependencies = {}) {
  const load = dependencies.upstream || upstream,
    signal = context.signal;
  let stopPolling = async () => {},
    api;
  if (id === 'telegram') {
    const { TelegramApi } = await load('telegram/telegram-api.mjs');
    api = dependencies.api || new TelegramApi({ token: credentials.token });
    let offset = 0,
      username;
    return {
      async start() {
        const bot = await api.getMe({ signal });
        username = bot.username;
        const webhook = await api.getWebhookInfo({ signal });
        if (webhook.url) throw new Error(tr('host.channels.botAlreadyHas'));
        const backlog = await api.getUpdates({ offset: -1, timeout: 0, signal });
        offset = backlog.length ? backlog.at(-1).update_id + 1 : 0;
        context.status('connected', { account: `@${username || bot.id}` });
        stopPolling = poll(
          async () => {
            const updates = await api.getUpdates({ offset, timeout: 25, signal });
            context.status('connected');
            for (const update of updates) {
              offset = Math.max(offset, update.update_id + 1);
              const callback = update.callback_query;
              const choice = callback?.data?.match(/^kn:([a-f0-9]{8}):(on|off)$/i);
              if (
                choice &&
                callback.from &&
                !callback.from.is_bot &&
                callback.message?.chat &&
                callback.message.from?.id === bot.id
              ) {
                await api.answerCallbackQuery({ callbackQueryId: callback.id, signal }).catch(() => {});
                const message = callback.message;
                await context.receive({
                  id: String(update.update_id),
                  peerId: `${message.chat.id}:${message.message_thread_id || ''}`,
                  senderId: String(callback.from.id),
                  text: `/network ${choice[1]} ${choice[2]}`,
                  group: message.chat.type !== 'private',
                  label: callback.from.first_name || peerLabel('Telegram', callback.from.id),
                  route: {
                    chatId: message.chat.id,
                    messageThreadId: message.message_thread_id,
                    replyToMessageId: message.message_id,
                  },
                  attachments: [],
                });
                continue;
              }
              const message = update.message;
              if (!message?.from || message.from.is_bot) continue;
              const content = message.text || message.caption || '';
              const attachments = telegramAttachments(message, api);
              if (!content && !attachments.length) continue;
              const group = message.chat.type !== 'private';
              const mention = username && content.toLowerCase().includes(`@${username.toLowerCase()}`);
              const reply = message.reply_to_message?.from?.id === bot.id;
              if (group && !mention && !reply) continue;
              const text = username
                ? content.replace(new RegExp(`@${username}\\b`, 'ig'), '').trim()
                : content;
              await context.receive({
                id: String(update.update_id),
                peerId: `${message.chat.id}:${message.message_thread_id || ''}`,
                senderId: String(message.from.id),
                text,
                group,
                label: group
                  ? `${String(message.chat.title || 'Telegram').slice(0, 50)} · ${message.from.first_name || peerLabel('Telegram', message.from.id)}`
                  : String(message.from.first_name || peerLabel('Telegram', message.from.id)),
                route: {
                  chatId: message.chat.id,
                  messageThreadId: message.message_thread_id,
                  replyToMessageId: message.message_id,
                },
                attachments,
              });
            }
          },
          context,
          100,
        );
      },
      async sendText(route, text) {
        for (const part of chunks(text, 3800)) await api.sendMessage({ ...route, text: part, signal });
      },
      async sendChoices(route, text, choices) {
        await api.sendMessage({
          ...route,
          text,
          signal,
          replyMarkup: {
            inline_keyboard: [choices.map((choice) => ({ text: choice.label, callback_data: choice.value }))],
          },
        });
      },
      sendFile: (route, file) =>
        file.kind === 'image' && file.mimeType !== 'image/gif'
          ? api.sendPhoto({ ...route, file, signal })
          : api.sendDocument({ ...route, file, signal }),
      stop: () => stopPolling(),
    };
  }
  if (id === 'matrix') {
    const { MatrixApi } = await load('matrix/matrix-api.mjs');
    api = dependencies.api || new MatrixApi(credentials);
    let userId, since;
    return {
      async start() {
        const identity = await api.whoami({ signal });
        userId = identity.user_id;
        since = (await api.sync({ timeout: 0, signal })).next_batch;
        context.status('connected', { account: userId });
        stopPolling = poll(
          async () => {
            const result = await api.sync({ since, timeout: 25000, signal });
            since = result.next_batch;
            context.status('connected');
            for (const [roomId, room] of Object.entries(result.rooms?.join || {}))
              for (const event of room.timeline?.events || []) {
                if (
                  event.type !== 'm.room.message' ||
                  !['m.text', 'm.image', 'm.file', 'm.audio', 'm.video'].includes(event.content?.msgtype) ||
                  event.sender === userId ||
                  event.content?.['m.relates_to']?.rel_type === 'm.replace'
                )
                  continue;
                const body = event.content.body || '';
                const direct =
                  (room.summary?.['m.joined_member_count'] ??
                    (await api.getJoinedMemberCount(roomId, { signal }))) === 2;
                if (!direct && !body?.includes(userId)) continue;
                const attachments =
                  event.content.msgtype !== 'm.text' && event.content.url?.startsWith('mxc://')
                    ? [
                        {
                          name: event.content.filename || body || 'attachment',
                          mimeType: event.content.info?.mimetype,
                          size: event.content.info?.size,
                          load: ({ signal, maxBytes }) =>
                            api.downloadContent(event.content.url, { signal, maxBytes }),
                        },
                      ]
                    : [];
                await context.receive({
                  id: event.event_id,
                  peerId: roomId,
                  senderId: event.sender,
                  text: event.content.msgtype === 'm.text' ? String(body).replaceAll(userId, '').trim() : '',
                  group: !direct,
                  label: peerLabel('Matrix', event.sender),
                  route: { roomId },
                  attachments,
                });
              }
          },
          context,
          100,
        );
      },
      async sendText(route, text) {
        for (const part of chunks(text, 3500))
          await api.sendEvent(route.roomId, 'm.room.message', { msgtype: 'm.text', body: part }, { signal });
      },
      async sendFile(route, file) {
        const result = await api.uploadMedia(
          file.bytes,
          { filename: file.fileName, mediaType: file.mimeType },
          { signal },
        );
        await api.sendEvent(
          route.roomId,
          'm.room.message',
          {
            msgtype:
              file.kind === 'image'
                ? 'm.image'
                : file.kind === 'audio'
                  ? 'm.audio'
                  : file.kind === 'video'
                    ? 'm.video'
                    : 'm.file',
            body: file.fileName,
            url: result.content_uri,
            info: { mimetype: file.mimeType, size: file.bytes.length },
          },
          { signal },
        );
      },
      stop: () => stopPolling(),
    };
  }
  if (id === 'imessage') {
    if ((dependencies.platform || process.platform) !== 'darwin')
      throw new Error(tr('host.channels.channelAvailableMacos'));
    const { MacOSMessagesApi, normalizeIMessage } = await load('imessage/imessage-api.mjs');
    api = dependencies.api || new MacOSMessagesApi();
    let after;
    return {
      async start() {
        const permissions = await api.getPermissions();
        if (permissions.database !== 'granted' || permissions.automation !== 'granted')
          throw new Error(tr('host.channels.allowFullDisk'));
        after = await api.getLatestMessageRowId();
        context.status('connected', { account: 'Messages.app' });
        stopPolling = poll(
          async () => {
            const result = await api.listMessages({ after });
            const messages = Array.isArray(result) ? result : result.messages || [];
            for (const row of messages) {
              after = Math.max(Number(after), Number(row.rowId || row.rowid || 0));
              if (row.group || row.chatGuid?.includes(';+;')) continue;
              const message = normalizeIMessage(row);
              if (!message) continue;
              await context.receive({
                id: message.messageId,
                peerId: message.conversationId,
                senderId: message.senderId,
                text: message.content,
                label: peerLabel('iMessage', message.senderId),
                route: message.replyTarget,
              });
            }
            context.status('connected');
          },
          context,
          1500,
        );
      },
      sendText: (route, text) => api.sendText({ ...route, text, signal }),
      stop: () => stopPolling(),
    };
  }
  throw new Error(tr('common.channelFound'));
}
