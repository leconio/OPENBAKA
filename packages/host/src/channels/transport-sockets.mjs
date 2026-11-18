import { upstream, chunks, timeout, peerLabel } from './transport-utils.mjs';
import { t as tr } from '../../../i18n/src/index.mjs';
import { hostedAttachment } from './media.mjs';

export async function createSocketTransport(id, credentials, context, dependencies = {}) {
  const load = dependencies.upstream || upstream,
    signal = context.signal;
  const makeSocket = dependencies.createWebSocket || ((url) => new WebSocket(url));
  let socket,
    heartbeat,
    stopped = false,
    api;
  const fail = (error = new Error(tr('host.channels.channelDisconnectedReconnect'))) => {
    if (!stopped && !signal.aborted) context.status('failed', { error });
  };
  const send = (packet) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(packet));
  };
  const stop = async () => {
    stopped = true;
    clearInterval(heartbeat);
    socket?.close();
  };
  if (id === 'slack') {
    const { SlackApi } = await load('slack/slack-api.mjs');
    api = dependencies.api || new SlackApi(credentials);
    let identity;
    return {
      async start() {
        identity = await api.authTest({ signal });
        const connection = await api.openConnection({ signal });
        signal.throwIfAborted();
        const ready = new Promise((resolve, reject) => {
          socket = makeSocket(connection.url);
          socket.addEventListener('error', () => {
            const error = new Error(tr('host.channels.slackConnectionFailed'));
            reject(error);
            fail(error);
          });
          socket.addEventListener('close', () => {
            reject(new Error(tr('host.channels.channelDisconnectedReconnect')));
            fail();
          });
          socket.addEventListener('message', ({ data }) => {
            if (stopped || signal.aborted) return;
            let packet;
            try {
              packet = JSON.parse(String(data));
            } catch {
              return;
            }
            if (packet.envelope_id) send({ envelope_id: packet.envelope_id });
            if (packet.type === 'hello') {
              context.status('connected', { account: identity.team || identity.user });
              resolve();
              return;
            }
            if (packet.type === 'disconnect') {
              socket.close();
              return;
            }
            if (packet.type !== 'events_api') return;
            const event = packet.payload?.event;
            if (
              !event ||
              event.bot_id ||
              event.app_id ||
              event.user === identity.user_id ||
              !event.user ||
              !event.channel ||
              (event.subtype && event.subtype !== 'file_share')
            )
              return;
            event.text ||= '';
            const group = event.channel_type !== 'im';
            if (group && event.type !== 'app_mention' && !event.text.includes(`<@${identity.user_id}>`))
              return;
            if (!['message', 'app_mention'].includes(event.type)) return;
            const threadTs = group ? event.thread_ts || event.ts : event.thread_ts;
            void context.receive({
              id: String(packet.payload.event_id || `${event.channel}:${event.ts}`),
              peerId: group ? `${event.channel}:${threadTs}` : event.channel,
              senderId: event.user,
              text: event.text.replaceAll(`<@${identity.user_id}>`, '').trim(),
              group,
              label: peerLabel('Slack', event.user),
              route: { channelId: event.channel, threadTs },
              attachments: (event.files || []).map((file) => ({
                name: file.name,
                mimeType: file.mimetype,
                size: file.size,
                load: ({ signal }) =>
                  api.downloadFileStream({ url: file.url_private_download || file.url_private, signal }),
              })),
            });
          });
        });
        await timeout(ready, signal);
      },
      async sendText(route, text) {
        for (const part of chunks(text, 3500))
          await api.postMessage({ ...route, text: part, format: 'literal', signal });
      },
      sendFile: (route, file) => api.uploadFile({ ...route, file, signal }),
      stop,
    };
  }
  if (id === 'discord') {
    const { DiscordApi } = await load('discord/discord-api.mjs');
    api = dependencies.api || new DiscordApi({ token: credentials.token });
    let identity,
      sequence = null,
      acknowledged = true;
    return {
      async start() {
        identity = await api.getCurrentUser({ signal });
        const gateway = await api.getGatewayBot({ signal });
        signal.throwIfAborted();
        const url = new URL(gateway.url);
        url.searchParams.set('v', '10');
        url.searchParams.set('encoding', 'json');
        const ready = new Promise((resolve, reject) => {
          socket = makeSocket(url.href);
          socket.addEventListener('error', () => {
            const error = new Error(tr('host.channels.discordConnectionFailed'));
            reject(error);
            fail(error);
          });
          socket.addEventListener('close', () => {
            clearInterval(heartbeat);
            reject(new Error(tr('host.channels.channelDisconnectedReconnect')));
            fail();
          });
          socket.addEventListener('message', ({ data }) => {
            if (stopped || signal.aborted) return;
            let packet;
            try {
              packet = JSON.parse(String(data));
            } catch {
              return;
            }
            if (packet.s !== undefined && packet.s !== null) sequence = packet.s;
            if (packet.op === 10) {
              const interval = Number(packet.d?.heartbeat_interval);
              if (!(interval >= 1000 && interval <= 120000)) {
                reject(new Error(tr('host.channels.discordReturnedInvalid')));
                socket.close();
                return;
              }
              clearInterval(heartbeat);
              heartbeat = setInterval(() => {
                if (!acknowledged) {
                  socket.close();
                  return;
                }
                acknowledged = false;
                send({ op: 1, d: sequence });
              }, interval);
              heartbeat.unref?.();
              send({
                op: 2,
                d: {
                  token: credentials.token,
                  intents: 37377,
                  properties: { os: process.platform, browser: 'OPENBAKA', device: 'OPENBAKA' },
                },
              });
              return;
            }
            if (packet.op === 11) {
              acknowledged = true;
              return;
            }
            if (packet.op === 1) {
              send({ op: 1, d: sequence });
              return;
            }
            if ([7, 9].includes(packet.op)) {
              socket.close();
              return;
            }
            if (packet.op !== 0) return;
            if (packet.t === 'READY') {
              context.status('connected', { account: identity.username });
              resolve();
              return;
            }
            if (packet.t !== 'MESSAGE_CREATE') return;
            const message = packet.d;
            if (message.author?.bot || !message.author?.id) return;
            message.content ||= '';
            const group = !!message.guild_id;
            const addressed =
              message.mentions?.some((user) => user.id === identity.id) ||
              message.referenced_message?.author?.id === identity.id;
            if (group && !addressed) return;
            void context.receive({
              id: String(message.id),
              peerId: message.channel_id,
              senderId: message.author.id,
              group,
              label:
                message.author.global_name ||
                message.author.username ||
                peerLabel('Discord', message.author.id),
              text: message.content.replace(new RegExp(`<@!?${identity.id}>`, 'g'), '').trim(),
              route: { channelId: message.channel_id, replyToMessageId: message.id },
              attachments: (message.attachments || []).map((file) =>
                hostedAttachment(file, ['cdn.discordapp.com', 'media.discordapp.net', '.discordapp.net']),
              ),
            });
          });
        });
        await timeout(ready, signal);
      },
      async sendText(route, text) {
        for (const part of chunks(text, 1850)) await api.createMessage({ ...route, content: part, signal });
      },
      sendFile: (route, file) => api.createFileMessage({ ...route, file, signal }),
      stop,
    };
  }
  throw new Error(tr('common.channelFound'));
}
